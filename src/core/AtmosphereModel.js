/**
 * Physically based single-scattering atmosphere (Rayleigh + Mie + ozone
 * absorption, with a cheap isotropic multiple-scattering term). Units: km.
 *
 * The very same model is implemented twice:
 *   - here, on the CPU, with scalar math and preallocated scratch memory, to
 *     derive light colours / ambient irradiance / exposure each frame
 *     (a handful of rays, ~1k density evaluations, zero allocations);
 *   - in TSL on the GPU (src/render/Atmosphere.js), where a compute shader
 *     fills the sky-view LUT used by the sky dome, the ocean reflections,
 *     aerial perspective and the image-based ambient light.
 */

export const ATMO = {
	earthRadius: 6360.0,
	atmosphereRadius: 6460.0,
	viewerAltitude: 0.23, // km — terrace height above the caldera
	rayleighScattering: [ 5.802e-3, 13.558e-3, 33.1e-3 ],
	rayleighScaleHeight: 8.0,
	// Mediterranean summer haze: ~2x the standard Mie density
	mieScattering: 3.996e-3 * 2.2,
	mieExtinction: 4.40e-3 * 2.2,
	mieScaleHeight: 1.2,
	mieG: 0.78,
	ozoneAbsorption: [ 0.650e-3, 1.881e-3, 0.085e-3 ],
	ozoneCenter: 25.0,
	ozoneWidth: 15.0,
	multiScattering: 0.12, // isotropic MS approximation strength
	sunIlluminance: 22.0, // arbitrary scene units (HDR)
	moonIlluminanceScale: 0.0045, // artistic (physically ~2.5e-6) – night exposure compensates
	primarySteps: 16,
	lightSteps: 6
};

const R_E = ATMO.earthRadius;
const R_A = ATMO.atmosphereRadius;
// hot constants as typed arrays / module scalars (unboxed loads in the inner loops)
const RAY = Float64Array.from( ATMO.rayleighScattering );
const OZO = Float64Array.from( ATMO.ozoneAbsorption );
const MIE_SCA = ATMO.mieScattering, MIE_EXT = ATMO.mieExtinction, MIE_G = ATMO.mieG;
const INV_HR = 1 / ATMO.rayleighScaleHeight, INV_HM = 1 / ATMO.mieScaleHeight;
const OZ_C = ATMO.ozoneCenter, INV_OZ_W = 1 / ATMO.ozoneWidth;

// ---------------------------------------------------------------- scratch
const _T = new Float64Array( 3 );
const _L = new Float64Array( 3 );
const _od = new Float64Array( 4 ); // rgb optical depth + [3] earth-shadow factor
const _p = new Float64Array( 6 ); // sample position argument (doubles passed as call arguments get boxed)
const _r = new Float64Array( 2 ); // ray-intersection results (avoid boxed double returns)

/** distance to the far intersection of a ray starting inside a sphere centred at origin */
function raySphereFar() {

	const px = _p[ 0 ], py = _p[ 1 ], pz = _p[ 2 ], dx = _p[ 3 ], dy = _p[ 4 ], dz = _p[ 5 ], r = R_A;

	const b = px * dx + py * dy + pz * dz;
	const c = px * px + py * py + pz * pz - r * r;
	const d = b * b - c;
	_r[ 0 ] = d < 0 ? - 1 : - b + Math.sqrt( d );

}

/** distance to the near ground intersection (or -1) */
function rayGround() {

	const px = _p[ 0 ], py = _p[ 1 ], pz = _p[ 2 ], dx = _p[ 3 ], dy = _p[ 4 ], dz = _p[ 5 ];

	const b = px * dx + py * dy + pz * dz;
	const c = px * px + py * py + pz * pz - R_E * R_E;
	const d = b * b - c;
	const t = d < 0 ? - 1 : - b - Math.sqrt( d );
	_r[ 1 ] = t > 0 ? t : - 1;

}

/** optical depth along a light ray (writes rgb extinction-weighted depth into _od) – returns earth shadow factor */
function lightOpticalDepth() {

	const px = _p[ 0 ], py = _p[ 1 ], pz = _p[ 2 ], lx = _p[ 3 ], ly = _p[ 4 ], lz = _p[ 5 ];

	raySphereFar();
	const tMax = _r[ 0 ];
	_od[ 0 ] = 0; _od[ 1 ] = 0; _od[ 2 ] = 0; _od[ 3 ] = 1;
	if ( tMax <= 0 ) return;

	// soft earth shadow: closest approach of the light ray to the earth centre
	const b = px * lx + py * ly + pz * lz;
	let shadow = 1;

	if ( b < 0 ) {

		const r2 = px * px + py * py + pz * pz - b * b;
		const rc = Math.sqrt( Math.max( r2, 0 ) );
		const u = Math.min( 1, Math.max( 0, ( rc - ( R_E - 2.0 ) ) / 3.0 ) );
		shadow = u * u * ( 3 - 2 * u );

	}

	const steps = ATMO.lightSteps;
	const dt = tMax / steps;
	let odR = 0, odM = 0, odO = 0;

	for ( let i = 0; i < steps; i ++ ) {

		const t = ( i + 0.5 ) * dt;
		const x = px + lx * t, y = py + ly * t, z = pz + lz * t;
		const h = Math.sqrt( x * x + y * y + z * z ) - R_E;
		odR += Math.exp( - h * INV_HR ) * dt;
		odM += Math.exp( - h * INV_HM ) * dt;
		odO += Math.max( 0, 1 - Math.abs( h - OZ_C ) * INV_OZ_W ) * dt;

	}

	for ( let c = 0; c < 3; c ++ ) {

		_od[ c ] = RAY[ c ] * odR + MIE_EXT * odM + OZO[ c ] * odO;

	}

	_od[ 3 ] = shadow;

}

export function smoothstep( a, b, x ) {

	const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) );
	return t * t * ( 3 - 2 * t );

}

/**
 * Transmittance from the viewer toward direction dir (Float64Array xyz) – writes into out[0..2].
 * Includes the earth shadow (0 when the direction is well below the horizon).
 */
export function transmittance( dir, out ) {

	const dx = dir[ 0 ], dy = dir[ 1 ], dz = dir[ 2 ];

	const py = R_E + ATMO.viewerAltitude;
	_p[ 0 ] = 0; _p[ 1 ] = py; _p[ 2 ] = 0; _p[ 3 ] = dx; _p[ 4 ] = dy; _p[ 5 ] = dz;
	lightOpticalDepth();
	const shadow = _od[ 3 ];
	out[ 0 ] = Math.exp( - _od[ 0 ] ) * shadow;
	out[ 1 ] = Math.exp( - _od[ 1 ] ) * shadow;
	out[ 2 ] = Math.exp( - _od[ 2 ] ) * shadow;
	return out;

}

/**
 * Sky radiance seen from the viewer in direction `dir` lit by a single light
 * `light` = [direction xyz, illuminance]. Adds into out[0..2].
 */
export function skyRadiance( dir, light, out ) {

	// dir, light: Float64Array – light = [lx, ly, lz, illuminance]. Doubles are passed in
	// typed arrays rather than as arguments: V8 boxes freshly computed double arguments.
	const dx = dir[ 0 ], dy = dir[ 1 ], dz = dir[ 2 ];
	const lx = light[ 0 ], ly = light[ 1 ], lz = light[ 2 ], E = light[ 3 ];

	const py = R_E + ATMO.viewerAltitude;
	_p[ 0 ] = 0; _p[ 1 ] = py; _p[ 2 ] = 0; _p[ 3 ] = dx; _p[ 4 ] = dy; _p[ 5 ] = dz;
	raySphereFar();
	rayGround();
	let tMax = _r[ 0 ];
	const tg = _r[ 1 ];
	if ( tg > 0 ) tMax = tg;
	if ( tMax <= 0 ) return out;

	const mu = dx * lx + dy * ly + dz * lz;
	const pR = ( 3 / ( 16 * Math.PI ) ) * ( 1 + mu * mu );
	const g = MIE_G, g2 = g * g;
	const pM = 3 / ( 8 * Math.PI ) * ( 1 - g2 ) / ( 2 + g2 ) * ( 1 + mu * mu ) / Math.pow( 1 + g2 - 2 * g * mu, 1.5 );
	const ms = ATMO.multiScattering / ( 4 * Math.PI );

	const steps = ATMO.primarySteps;
	_T[ 0 ] = 1; _T[ 1 ] = 1; _T[ 2 ] = 1;
	_L[ 0 ] = 0; _L[ 1 ] = 0; _L[ 2 ] = 0;

	let tPrev = 0;

	for ( let i = 0; i < steps; i ++ ) {

		// quadratic distribution: more samples near the viewer
		const f = ( i + 1 ) / steps;
		const t = tMax * f * f;
		const dt = t - tPrev;
		const tm = 0.5 * ( t + tPrev );
		tPrev = t;

		const x = dx * tm, y = py + dy * tm, z = dz * tm;
		const h = Math.sqrt( x * x + y * y + z * z ) - R_E;
		const dR = Math.exp( - h * INV_HR );
		const dM = Math.exp( - h * INV_HM );
		const dO = Math.max( 0, 1 - Math.abs( h - OZ_C ) * INV_OZ_W );

		_p[ 0 ] = x; _p[ 1 ] = y; _p[ 2 ] = z; _p[ 3 ] = lx; _p[ 4 ] = ly; _p[ 5 ] = lz;
		lightOpticalDepth();
		const shadow = _od[ 3 ];

		for ( let c = 0; c < 3; c ++ ) {

			const sR = RAY[ c ] * dR;
			const sM = MIE_SCA * dM;
			const ext = sR + MIE_EXT * dM + OZO[ c ] * dO;
			const Tl = Math.exp( - _od[ c ] ) * shadow;
			const scatter = ( sR * ( pR * Tl + ms * Math.sqrt( Tl ) ) + sM * ( pM * Tl + ms * Math.sqrt( Tl ) ) ) * E;
			const stepT = Math.exp( - ext * dt );
			// energy-conserving integration (Hillaire 2015)
			const integ = ext > 0 ? ( scatter - scatter * stepT ) / ext : scatter * dt;
			_L[ c ] += _T[ c ] * integ;
			_T[ c ] *= stepT;

		}

	}

	out[ 0 ] += _L[ 0 ];
	out[ 1 ] += _L[ 1 ];
	out[ 2 ] += _L[ 2 ];
	return out;

}
