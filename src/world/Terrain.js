import * as THREE from 'three/webgpu';
import {
	Fn, vec3, float, positionWorld, normalWorld, mx_fractal_noise_float, mx_noise_float, mix, smoothstep,
	fract, abs, clamp, max, transformNormalToView, normalize, mx_noise_vec3
} from 'three/tsl';
import { fromCoast, terrainHeightSD } from './Layout.js';

/**
 * The caldera cliff: a non-uniform heightfield in coast coordinates – dense
 * near the camera and across the cliff band, coarse toward the horizon.
 * Shading reproduces Santorini's stratified volcanic layers (white pumice
 * cap, rust-red scoria, black/grey lava, ochre tuff) with dusty scrub on
 * gentler slopes.
 */

function buildAxis( min, max, focus, base, growth ) {

	const out = [];
	let v = min;

	while ( v < max ) {

		out.push( v );
		v += base + Math.abs( v - focus ) * growth;

	}

	out.push( max );
	return out;

}

export function createTerrain() {

	const S = buildAxis( - 500, 9500, 60, 1.6, 0.011 );
	const D = buildAxis( - 220, 1600, 150, 1.6, 0.011 );
	const ns = S.length, nd = D.length;

	const pos = new Float32Array( ns * nd * 3 );
	const p = { x: 0, z: 0 };
	let k = 0;

	for ( let j = 0; j < nd; j ++ ) {

		for ( let i = 0; i < ns; i ++ ) {

			const s = S[ i ], d = D[ j ];
			fromCoast( s, d, p );
			pos[ k ++ ] = p.x;
			pos[ k ++ ] = terrainHeightSD( s, d );
			pos[ k ++ ] = p.z;

		}

	}

	const idx = new Uint32Array( ( ns - 1 ) * ( nd - 1 ) * 6 );
	k = 0;

	for ( let j = 0; j < nd - 1; j ++ ) {

		for ( let i = 0; i < ns - 1; i ++ ) {

			const a = j * ns + i, b = a + 1, c = a + ns, e = c + 1;
			idx[ k ++ ] = a; idx[ k ++ ] = c; idx[ k ++ ] = b;
			idx[ k ++ ] = b; idx[ k ++ ] = c; idx[ k ++ ] = e;

		}

	}

	const geo = new THREE.BufferGeometry();
	geo.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
	geo.setIndex( new THREE.BufferAttribute( idx, 1 ) );
	geo.computeVertexNormals();
	// make sure winding faces up
	const n = geo.attributes.normal;
	if ( n.getY( Math.floor( n.count / 2 ) ) < 0 ) {

		for ( let i = 0; i < idx.length; i += 3 ) {

			const t = idx[ i + 1 ]; idx[ i + 1 ] = idx[ i + 2 ]; idx[ i + 2 ] = t;

		}

		geo.computeVertexNormals();

	}

	geo.computeBoundingSphere();

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.95, metalness: 0 } );
	mat.colorNode = calderaRockColor();
	mat.roughnessNode = float( 0.93 );
	mat.normalNode = rockNormal( 0.35, 0.9 );

	const mesh = new THREE.Mesh( geo, mat );
	mesh.name = 'Caldera';
	mesh.receiveShadow = true;
	mesh.castShadow = true;
	return mesh;

}

/** perturbed view-space normal for rocky surfaces */
export function rockNormal( strength, scale ) {

	return Fn( () => {

		const p = positionWorld.mul( scale );
		const nz = mx_noise_vec3( p ).add( mx_noise_vec3( p.mul( 3.1 ) ).mul( 0.5 ) );
		const nw = normalize( normalWorld.add( nz.mul( strength ) ) );
		return transformNormalToView( nw );

	} )();

}

/** stratified caldera wall colours */
export function calderaRockColor() {

	return Fn( () => {

		const P = positionWorld;
		const warp = mx_fractal_noise_float( P.mul( 0.012 ), 3, 2.0, 0.5 ).mul( 22 );
		const h = P.y.add( warp );

		// strata palette (linear sRGB)
		const pumice = vec3( 0.62, 0.56, 0.47 );
		const rust = vec3( 0.36, 0.13, 0.06 );
		const scoria = vec3( 0.20, 0.10, 0.07 );
		const lava = vec3( 0.07, 0.065, 0.065 );
		const ash = vec3( 0.33, 0.30, 0.27 );
		const ochre = vec3( 0.45, 0.30, 0.15 );

		const t = fract( h.div( 46 ) );
		const band = mix( mix( lava, scoria, smoothstep( 0.1, 0.3, t ) ), mix( rust, ash, smoothstep( 0.55, 0.75, t ) ), smoothstep( 0.35, 0.5, t ) ).toVar();
		band.assign( mix( band, ochre, smoothstep( 0.82, 0.95, t ).mul( 0.6 ) ) );
		// white pumice cap near the rim
		band.assign( mix( band, pumice, smoothstep( 175, 215, h ) ) );
		// base scree near the sea: dark grey
		band.assign( mix( band, mix( lava, ash, 0.35 ), smoothstep( 30, 4, h ) ) );

		// gentle slopes collect dust and dry scrub
		const slope = clamp( normalWorld.y, 0, 1 );
		const flat = smoothstep( 0.72, 0.92, slope );
		const scrubN = mx_fractal_noise_float( P.mul( 0.08 ), 3, 2.0, 0.5 );
		const dust = vec3( 0.42, 0.36, 0.28 );
		const scrub = vec3( 0.16, 0.16, 0.07 );
		const ground = mix( dust, scrub, smoothstep( 0.0, 0.4, scrubN ).mul( 0.7 ) );
		band.assign( mix( band, ground, flat.mul( 0.85 ) ) );

		// fine detail + cavity darkening
		const detail = mx_noise_float( P.mul( 0.9 ) ).mul( 0.12 ).add( mx_noise_float( P.mul( 4.0 ) ).mul( 0.06 ) ).add( 1.0 );
		const streaks = abs( mx_noise_float( vec3( P.x.mul( 0.25 ), P.y.mul( 0.02 ), P.z.mul( 0.25 ) ) ) ).mul( 0.25 ).oneMinus();
		return max( band.mul( detail ).mul( streaks ), vec3( 0.01 ) );

	} )();

}
