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

// ---------------------------------------------------------------- scratch
const _T = new Float64Array( 3 );
const _L = new Float64Array( 3 );
const _od = new Float64Array( 3 );

function rayleighPhase( mu ) {

	return ( 3 / ( 16 * Math.PI ) ) * ( 1 + mu * mu );

}

function miePhase( mu, g ) {

	// Cornette–Shanks
	const g2 = g * g;
	const k = 3 / ( 8 * Math.PI ) * ( 1 - g2 ) / ( 2 + g2 );
	return k * ( 1 + mu * mu ) / Math.pow( 1 + g2 - 2 * g * mu, 1.5 );

}

/** distance to the far intersection of a ray starting inside a sphere centred at origin */
function raySphereFar( px, py, pz, dx, dy, dz, r ) {

	const b = px * dx + py * dy + pz * dz;
	const c = px * px + py * py + pz * pz - r * r;
	const d = b * b - c;
	if ( d < 0 ) return - 1;
	return - b + Math.sqrt( d );

}

/** distance to the near ground intersection (or -1) */
function rayGround( px, py, pz, dx, dy, dz ) {

	const b = px * dx + py * dy + pz * dz;
	const c = px * px + py * py + pz * pz - R_E * R_E;
	const d = b * b - c;
	if ( d < 0 ) return - 1;
	const t = - b - Math.sqrt( d );
	return t > 0 ? t : - 1;

}

/** optical depth along a light ray (writes rgb extinction-weighted depth into _od) – returns earth shadow factor */
function lightOpticalDepth( px, py, pz, lx, ly, lz ) {

	const tMax = raySphereFar( px, py, pz, lx, ly, lz, R_A );
	_od[ 0 ] = 0; _od[ 1 ] = 0; _od[ 2 ] = 0;
	if ( tMax <= 0 ) return 1;

	// soft earth shadow: closest approach of the light ray to the earth centre
	const b = px * lx + py * ly + pz * lz;
	let shadow = 1;

	if ( b < 0 ) {

		const r2 = px * px + py * py + pz * pz - b * b;
		const rc = Math.sqrt( Math.max( r2, 0 ) );
		shadow = smoothstep( R_E - 2.0, R_E + 1.0, rc );

	}

	const steps = ATMO.lightSteps;
	const dt = tMax / steps;
	let odR = 0, odM = 0, odO = 0;

	for ( let i = 0; i < steps; i ++ ) {

		const t = ( i + 0.5 ) * dt;
		const x = px + lx * t, y = py + ly * t, z = pz + lz * t;
		const h = Math.sqrt( x * x + y * y + z * z ) - R_E;
		odR += Math.exp( - h / ATMO.rayleighScaleHeight ) * dt;
		odM += Math.exp( - h / ATMO.mieScaleHeight ) * dt;
		odO += Math.max( 0, 1 - Math.abs( h - ATMO.ozoneCenter ) / ATMO.ozoneWidth ) * dt;

	}

	for ( let c = 0; c < 3; c ++ ) {

		_od[ c ] = ATMO.rayleighScattering[ c ] * odR + ATMO.mieExtinction * odM + ATMO.ozoneAbsorption[ c ] * odO;

	}

	return shadow;

}

export function smoothstep( a, b, x ) {

	const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) );
	return t * t * ( 3 - 2 * t );

}

/**
 * Transmittance from the viewer toward direction (dx,dy,dz) – writes into out[0..2].
 * Includes the earth shadow (0 when the direction is well below the horizon).
 */
export function transmittance( dx, dy, dz, out ) {

	const py = R_E + ATMO.viewerAltitude;
	const shadow = lightOpticalDepth( 0, py, 0, dx, dy, dz );
	out[ 0 ] = Math.exp( - _od[ 0 ] ) * shadow;
	out[ 1 ] = Math.exp( - _od[ 1 ] ) * shadow;
	out[ 2 ] = Math.exp( - _od[ 2 ] ) * shadow;
	return out;

}

/**
 * Sky radiance seen from the viewer in direction (dx,dy,dz) lit by a single
 * light of direction (lx,ly,lz) and illuminance `E` (scalar). Adds into out[0..2].
 */
export function skyRadiance( dx, dy, dz, lx, ly, lz, E, out ) {

	const py = R_E + ATMO.viewerAltitude;
	let tMax = raySphereFar( 0, py, 0, dx, dy, dz, R_A );
	const tg = rayGround( 0, py, 0, dx, dy, dz );
	if ( tg > 0 ) tMax = tg;
	if ( tMax <= 0 ) return out;

	const mu = dx * lx + dy * ly + dz * lz;
	const pR = rayleighPhase( mu );
	const pM = miePhase( mu, ATMO.mieG );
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
		const dR = Math.exp( - h / ATMO.rayleighScaleHeight );
		const dM = Math.exp( - h / ATMO.mieScaleHeight );
		const dO = Math.max( 0, 1 - Math.abs( h - ATMO.ozoneCenter ) / ATMO.ozoneWidth );

		const shadow = lightOpticalDepth( x, y, z, lx, ly, lz );

		for ( let c = 0; c < 3; c ++ ) {

			const sR = ATMO.rayleighScattering[ c ] * dR;
			const sM = ATMO.mieScattering * dM;
			const ext = sR + ATMO.mieExtinction * dM + ATMO.ozoneAbsorption[ c ] * dO;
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
