import * as THREE from 'three/webgpu';
import {
	Fn, vec2, vec3, vec4, float, positionGeometry, positionWorld, cameraPosition, normalize, dot, max, min, pow, exp,
	cos, sin, sqrt, mix, smoothstep, clamp, reflect, abs, fwidth, length, mx_noise_float, mx_fractal_noise_float, select, varying
} from 'three/tsl';
import { U } from '../render/Uniforms.js';
import { skyLUT } from '../render/Atmosphere.js';
import { COAST, INLAND, ORIGIN } from './Layout.js';
import { lampWaterReflection } from './Lamps.js';

/**
 * GPU ocean.
 *  - Geometry: polar grid centred under the camera, geometrically spaced rings
 *    out to 52 km with earth-curvature drop (the mesh edge sits exactly on the
 *    true sea horizon for a 230 m viewpoint).
 *  - Vertex stage: 6 Gerstner swells (horizontal + vertical displacement).
 *  - Fragment stage: the same swells + 16 shorter wind waves contribute an
 *    analytic normal; each wave fades out when it falls below the pixel
 *    footprint (fwidth) and its slope variance is folded into the GGX
 *    roughness (LEAN-style) – no aliasing, natural glitter at distance.
 *  - Shading: Schlick Fresnel (F0 = 0.02), sky reflection from the atmosphere
 *    LUT, GGX sun AND moon glitter paths, depth/coast dependent body colour
 *    with sun-lit subsurface scattering, foam lines along the cliffs, boat wakes,
 *    and warm reflections of the village lights at night.
 */

const G = 9.81;

// [direction (deg, scene frame), wavelength m, amplitude m, steepness]
export const SWELLS = [
	[ - 28, 64, 0.42, 0.55 ],
	[ - 5, 41, 0.28, 0.6 ],
	[ - 47, 27, 0.17, 0.6 ],
	[ 12, 17, 0.10, 0.6 ],
	[ - 70, 11, 0.06, 0.55 ],
	[ - 18, 7.3, 0.035, 0.5 ]
];

const RIPPLES = [];
( function () {

	// deterministic wind-wave spectrum (Phillips-like falloff)
	let a = 0.7;
	for ( let i = 0; i < 16; i ++ ) {

		const lambda = 5.2 * Math.pow( 0.78, i );
		const dir = - 25 + Math.sin( i * 2.39996 ) * 65;
		const amp = lambda * 0.0075 * ( 0.8 + 0.4 * Math.sin( i * 7.1 ) );
		RIPPLES.push( [ dir, lambda, amp, 0 ] );
		a *= 0.9;

	}

} )();

/** CPU evaluation of the Gerstner displacement at (x, z) – used for the boats (zero alloc). */
export function sampleWaves( x, z, t, out ) {

	let dx = 0, dy = 0, dz = 0, sx = 0, sz = 0;

	for ( let i = 0; i < SWELLS.length; i ++ ) {

		const w = SWELLS[ i ];
		const ang = w[ 0 ] * Math.PI / 180;
		const Dx = Math.sin( ang ), Dz = - Math.cos( ang );
		const k = 2 * Math.PI / w[ 1 ];
		const om = Math.sqrt( G * k );
		const ph = k * ( Dx * x + Dz * z ) - om * t;
		const c = Math.cos( ph ), s = Math.sin( ph );
		const QA = w[ 3 ] * w[ 2 ];
		dx += QA * Dx * c;
		dz += QA * Dz * c;
		dy += w[ 2 ] * s;
		sx += Dx * k * w[ 2 ] * c;
		sz += Dz * k * w[ 2 ] * c;

	}

	out.x = dx; out.y = dy; out.z = dz;
	out.slopeX = sx; out.slopeZ = sz;
	return out;

}

function waveConst( w ) {

	const ang = w[ 0 ] * Math.PI / 180;
	const k = 2 * Math.PI / w[ 1 ];
	return { Dx: Math.sin( ang ), Dz: - Math.cos( ang ), k, om: Math.sqrt( G * k ), A: w[ 2 ], Q: w[ 3 ], lambda: w[ 1 ] };

}

const SW = SWELLS.map( waveConst );
const RP = RIPPLES.map( waveConst );

function buildGeometry() {

	const segs = 448;
	const radii = [];
	let r = 6;
	while ( r < 52000 ) {

		radii.push( r );
		r = r < 120 ? r + 8 : r * 1.032;

	}

	radii.push( 52000 );
	const nr = radii.length;
	const pos = new Float32Array( ( nr * segs + 1 ) * 3 );
	let k = 3; // vertex 0 = centre

	for ( let j = 0; j < nr; j ++ ) {

		for ( let i = 0; i < segs; i ++ ) {

			const a = ( i / segs ) * Math.PI * 2;
			pos[ k ++ ] = Math.cos( a ) * radii[ j ];
			pos[ k ++ ] = 0;
			pos[ k ++ ] = Math.sin( a ) * radii[ j ];

		}

	}

	const idx = [];
	for ( let i = 0; i < segs; i ++ ) idx.push( 0, 1 + ( ( i + 1 ) % segs ), 1 + i );

	for ( let j = 0; j < nr - 1; j ++ ) {

		for ( let i = 0; i < segs; i ++ ) {

			const a = 1 + j * segs + i;
			const b = 1 + j * segs + ( ( i + 1 ) % segs );
			const c = a + segs, d = b + segs;
			idx.push( a, b, c, b, d, c );

		}

	}

	const geo = new THREE.BufferGeometry();
	geo.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
	geo.setIndex( new THREE.BufferAttribute( new Uint32Array( idx ), 1 ) );
	geo.boundingSphere = new THREE.Sphere( new THREE.Vector3(), 60000 );
	return geo;

}

export function createOcean( boats ) {

	const geo = buildGeometry();
	const mat = new THREE.MeshBasicNodeMaterial();

	// --------------------------------------------------------- vertex
	mat.positionNode = Fn( () => {

		const p = positionGeometry;
		const t = U.time;
		const disp = vec3( 0 ).toVar();
		const r = length( p.xz );
		const fade = smoothstep( 9000, 1500, r ); // swells are invisible at the horizon

		for ( const w of SW ) {

			const ph = p.x.mul( w.k * w.Dx ).add( p.z.mul( w.k * w.Dz ) ).sub( t.mul( w.om ) );
			const c = cos( ph );
			disp.addAssign( vec3( c.mul( w.Q * w.A * w.Dx ), sin( ph ).mul( w.A ), c.mul( w.Q * w.A * w.Dz ) ) );

		}

		const curvature = r.mul( r ).div( 2 * 6371000 );
		return p.add( disp.mul( fade ) ).sub( vec3( 0, curvature, 0 ) );

	} )();

	// --------------------------------------------------------- fragment
	mat.colorNode = Fn( () => {

		const base = positionGeometry.xz;
		const t = U.time;
		const P = positionWorld;
		const toCam = cameraPosition.sub( P );
		const dist = length( toCam );
		const V = toCam.div( dist );
		const footprint = length( fwidth( base ) ).max( 1e-3 );

		const slope = vec2( 0 ).toVar();
		const variance = float( 0 ).toVar();

		const addWave = ( w ) => {

			const ph = base.x.mul( w.k * w.Dx ).add( base.y.mul( w.k * w.Dz ) ).sub( t.mul( w.om ) );
			const fade = smoothstep( w.lambda * 0.45, w.lambda * 0.12, footprint );
			const kA = w.k * w.A;
			slope.addAssign( vec2( w.Dx, w.Dz ).mul( cos( ph ).mul( kA ).mul( fade ) ) );
			variance.addAssign( fade.oneMinus().mul( kA * kA * 0.5 ) );

		};

		for ( const w of SW ) addWave( w );
		for ( const w of RP ) addWave( w );

		// non-periodic micro detail (breaks visible tiling of the sine sum)
		const nUV = vec3( base.mul( 0.9 ), t.mul( 0.35 ) );
		const micro = vec2( mx_noise_float( nUV ), mx_noise_float( nUV.add( 17.3 ) ) ).mul( 0.07 ).mul( smoothstep( 0.6, 0.08, footprint ) );
		slope.addAssign( micro );
		variance.addAssign( smoothstep( 0.08, 0.6, footprint ).mul( 0.0025 ) );

		// gusty wind patches ("cat's paws") modulate roughness across the bay
		const patches = mx_fractal_noise_float( vec3( base.mul( 0.0035 ).add( U.windDir.mul( t.mul( 0.02 ) ) ), t.mul( 0.01 ) ), 3, 2.0, 0.5 ).mul( 0.5 ).add( 0.5 );
		const patchMul = mix( 0.55, 1.45, patches );
		slope.mulAssign( patchMul );
		variance.mulAssign( patchMul.mul( patchMul ) );

		// at grazing angles the slopes are sub-pixel: blend the normal toward +Y (the
		// variance term already carries the lost energy as roughness). Avoids the
		// dark, aliased band that raw normals produce near the horizon.
		const graze = smoothstep( 0.16, 0.01, V.y );
		slope.mulAssign( float( 1 ).sub( graze.mul( 0.6 ) ) );
		variance.addAssign( graze.mul( 0.004 ) );
		const N = normalize( vec3( slope.x.negate(), 1, slope.y.negate() ) ).toVar();
		const NdotV = max( dot( N, V ), 0.001 );
		const alpha = clamp( sqrt( variance.mul( 2 ).add( 0.0015 ) ), 0.025, 0.6 ).toVar();

		// Fresnel (Schlick, water IOR 1.333)
		const F = float( 0.02 ).add( pow( float( 1 ).sub( NdotV ), 5 ).mul( 0.98 ) ).toVar();

		// sky reflection
		const R = reflect( V.negate(), N ).toVar();
		R.y.assign( abs( R.y ) );
		const skyRefl = skyLUT( normalize( R ) );

		// GGX specular for a directional light
		const ggx = ( L, col ) => {

			const H = normalize( L.add( V ) );
			const NdotL = max( dot( N, L ), 0 );
			const NdotH = max( dot( N, H ), 0 );
			const a2 = alpha.mul( alpha );
			const d = NdotH.mul( NdotH ).mul( a2.sub( 1 ) ).add( 1 );
			const D = a2.div( d.mul( d ).mul( Math.PI ) );
			const k = alpha.mul( 0.5 );
			const Gv = NdotV.div( NdotV.mul( float( 1 ).sub( k ) ).add( k ) );
			const Gl = NdotL.div( NdotL.mul( float( 1 ).sub( k ) ).add( k ) );
			const VdotH = max( dot( V, H ), 0 );
			const Fh = float( 0.02 ).add( pow( float( 1 ).sub( VdotH ), 5 ).mul( 0.98 ) );
			return col.mul( D.mul( Gv ).mul( Gl ).mul( Fh ).div( NdotV.mul( 4 ) ) );

		};

		const sunSpec = ggx( U.sunDir, U.sunColor );
		const moonSpec = ggx( U.moonDir, U.moonColor );

		// ---- body colour: deep Aegean blue, turquoise over shallow ledges near the cliffs
		const rel = P.xz.sub( vec2( ORIGIN.x, ORIGIN.z ) );
		const sCo = dot( rel, vec2( COAST.x, COAST.z ) );
		const dRaw = dot( rel, vec2( INLAND.x, INLAND.z ) );
		const bendS = sin( sCo.div( 520 ).add( 0.6 ) ).mul( 34 ).add( sin( sCo.div( 213 ).add( 2.1 ) ).mul( 18 ) )
			.add( max( sCo.sub( 2500 ).div( 4000 ), 0 ).pow( 2 ).mul( 600 ) );
		const dCoast = dRaw.sub( bendS ).negate(); // metres offshore
		const shallow = smoothstep( 70, 2, dCoast ).mul( select( sCo.greaterThan( - 400 ), float( 1 ), float( 0 ) ) );

		const deep = vec3( 0.004, 0.026, 0.075 );
		const turquoise = vec3( 0.02, 0.17, 0.2 );
		const bodyAlbedo = mix( deep, turquoise, shallow.mul( 0.8 ) );
		const sunUp = max( U.sunDir.y, 0 );
		const inLight = U.sunColor.mul( sunUp.mul( 0.8 ).add( 0.2 ) ).add( U.moonColor.mul( max( U.moonDir.y, 0 ) ) ).add( U.skyIrr );
		// forward subsurface glow through wave crests when looking toward the sun
		const sss = pow( max( dot( V.negate(), U.sunDir ), 0 ), 4 ).mul( max( slope.x.mul( U.sunDir.x ).add( slope.y.mul( U.sunDir.z ) ), 0 ).mul( 3 ).add( 0.15 ) );
		const body = bodyAlbedo.mul( inLight ).div( Math.PI ).add( vec3( 0.0, 0.07, 0.06 ).mul( U.sunColor ).mul( sss ).mul( 0.25 ) );

		const col = mix( body, skyRefl, F ).add( sunSpec ).add( moonSpec ).toVar();

		// ---- foam along the cliff foot
		const foamN = mx_fractal_noise_float( vec3( base.mul( 0.08 ), t.mul( 0.15 ) ), 3, 2.0, 0.5 ).mul( 0.5 ).add( 0.5 );
		const surge = sin( t.mul( 0.9 ).add( sCo.mul( 0.05 ) ) ).mul( 0.5 ).add( 0.5 );
		const foamBand = smoothstep( 9, 0, dCoast.add( surge.mul( 3 ) ).sub( foamN.mul( 6 ) ) );
		const foam = foamBand.mul( smoothstep( 0.35, 0.7, foamN ) ).mul( select( sCo.greaterThan( - 400 ), float( 1 ), float( 0 ) ) );

		// ---- boat wakes
		const wake = ( boats && boats.wakeNode( base, t ) ) || float( 0 );
		const foamTotal = clamp( foam.add( wake ), 0, 1 );
		const foamLight = U.sunColor.mul( max( U.sunDir.y, 0 ).mul( 0.7 ).add( 0.3 ) ).add( U.skyIrr ).add( U.moonColor.mul( 0.5 ) ).mul( 0.75 / Math.PI );
		col.assign( mix( col, foamLight, foamTotal.mul( 0.85 ) ) );

		// ---- warm reflections of village lamps at night
		col.addAssign( lampWaterReflection( P, V, N, alpha ).mul( U.night ) );

		return col;

	} )();

	const mesh = new THREE.Mesh( geo, mat );
	mesh.name = 'Ocean';
	mesh.frustumCulled = false;
	mesh.renderOrder = - 10;
	return mesh;

}
