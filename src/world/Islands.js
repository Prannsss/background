import * as THREE from 'three/webgpu';
import {
	Fn, vec3, float, positionWorld, normalWorld, mx_fractal_noise_float, mx_noise_float, mix, smoothstep, clamp, max, step
} from 'three/tsl';
import { ISLANDS, bearingToXZ } from './Layout.js';
import { fbm2, ridged2 } from '../util/noise.js';
import { calderaRockColor, rockNormal } from './Terrain.js';

/**
 * Volcanic islands of the caldera. Each is a procedural heightfield:
 *  - 'lava'   : Nea/Palea Kameni – low, chaotic, blocky black-brown lava fields with cones
 *  - 'cliff'  : Therasia / Akrotiri / Oia – steep stratified caldera walls facing the
 *               viewer, gentle farmland slopes behind, tiny white villages on the rim
 *  - 'pumice' : Aspronisi – the small white pumice islet
 */

function islandHeight( isl, u, v ) {

	const sd = isl.seed * 17.3;
	const warp = fbm2( u * 1.3 + sd, v * 1.3 - sd, 3 ) * 0.28;
	const r = Math.sqrt( u * u * 0.95 + v * v ) + warp;
	const mask = smoothstepJS( 1.0, 0.55, r );

	let h;

	if ( isl.tone === 'lava' ) {

		const cones = Math.max( 0, 1 - Math.hypot( u - 0.15, v + 0.05 ) / 0.35 ) ** 1.4 * 0.6 + Math.max( 0, 1 - Math.hypot( u + 0.4, v - 0.2 ) / 0.3 ) ** 1.5 * 0.35;
		const chaos = ridged2( u * 4 + sd, v * 4, 5 ) * 0.55 + fbm2( u * 12 + sd, v * 12, 3 ) * 0.12;
		h = isl.height * ( mask * ( 0.25 + chaos * 0.6 ) + cones * mask );

	} else if ( isl.tone === 'cliff' ) {

		// caldera wall on the near side (v = -1), long back slope
		const wall = smoothstepJS( - 0.95, - 0.55, v + warp * 0.6 );
		const back = 1 - Math.max( 0, v + 0.55 ) * 0.45;
		const ridgeN = fbm2( u * 3 + sd, v * 3, 4 ) * 0.18 + ridged2( u * 6 + sd, v * 2, 4 ) * 0.15;
		const ends = smoothstepJS( 1.0, 0.7, Math.abs( u ) + warp * 0.5 );
		h = isl.height * wall * back * ends * ( 0.85 + ridgeN ) * smoothstepJS( 1.05, 0.8, Math.abs( v ) );

	} else {

		h = isl.height * Math.pow( mask, 0.6 ) * ( 0.85 + fbm2( u * 5, v * 5, 3 ) * 0.2 );

	}

	// underwater skirt
	return h - ( 1 - mask ) * 25 - 3;

}

function smoothstepJS( a, b, x ) {

	const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) );
	return t * t * ( 3 - 2 * t );

}

function islandMaterial( tone ) {

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.95, metalness: 0 } );
	mat.roughnessNode = float( 0.95 );

	if ( tone === 'lava' ) {

		mat.colorNode = Fn( () => {

			const P = positionWorld;
			const n = mx_fractal_noise_float( P.mul( 0.02 ), 4, 2.0, 0.5 );
			const black = vec3( 0.045, 0.04, 0.038 );
			const brown = vec3( 0.13, 0.075, 0.05 );
			const rust = vec3( 0.22, 0.09, 0.04 );
			const c = mix( black, brown, smoothstep( - 0.2, 0.5, n ) ).toVar();
			c.assign( mix( c, rust, smoothstep( 0.35, 0.6, mx_noise_float( P.mul( 0.008 ).add( 4.0 ) ) ).mul( 0.5 ) ) );
			// sparse dusty patches on flats
			c.assign( mix( c, vec3( 0.22, 0.19, 0.16 ), smoothstep( 0.85, 0.97, normalWorld.y ).mul( 0.35 ) ) );
			return c;

		} )();
		mat.normalNode = rockNormal( 0.45, 0.05 );

	} else if ( tone === 'cliff' ) {

		const rock = calderaRockColor();
		mat.colorNode = Fn( () => {

			const P = positionWorld;
			const flat = smoothstep( 0.78, 0.93, normalWorld.y );
			const fields = mix( vec3( 0.30, 0.26, 0.18 ), vec3( 0.16, 0.17, 0.08 ), smoothstep( - 0.1, 0.4, mx_fractal_noise_float( P.mul( 0.004 ), 3, 2.0, 0.5 ) ) );
			const c = mix( rock, fields, flat.mul( smoothstep( 60, 140, P.y ) ) ).toVar();
			// tiny whitewashed villages along the rim
			const village = step( 0.55, mx_noise_float( P.mul( 0.012 ).add( 9.0 ) ) ).mul( step( 0.15, mx_noise_float( P.mul( 0.25 ) ) ) );
			const rim = smoothstep( 0.62, 0.9, P.y.div( 300 ) ).mul( flat.mul( 0.7 ).add( 0.3 ) );
			c.assign( mix( c, vec3( 0.78, 0.76, 0.72 ), village.mul( rim ).mul( 0.85 ) ) );
			return c;

		} )();
		mat.normalNode = rockNormal( 0.3, 0.04 );

	} else {

		mat.colorNode = Fn( () => {

			const n = mx_fractal_noise_float( positionWorld.mul( 0.05 ), 3, 2.0, 0.5 );
			return mix( vec3( 0.62, 0.58, 0.52 ), vec3( 0.42, 0.36, 0.30 ), smoothstep( 0.0, 0.6, n ) ).mul( clamp( positionWorld.y.div( 20 ), 0.6, 1 ) );

		} )();

	}

	return mat;

}

export function createIslands() {

	const group = new THREE.Group();
	group.name = 'Islands';
	const mats = { lava: islandMaterial( 'lava' ), cliff: islandMaterial( 'cliff' ), pumice: islandMaterial( 'pumice' ) };
	const c = { x: 0, z: 0 };

	for ( const isl of ISLANDS ) {

		const nu = 160, nv = 100;
		const W = isl.w * 0.65, Dp = isl.dpt * 0.65;
		const geo = new THREE.PlaneGeometry( W * 2, Dp * 2, nu, nv );
		geo.rotateX( - Math.PI / 2 );
		const pos = geo.attributes.position;

		for ( let i = 0; i < pos.count; i ++ ) {

			const u = pos.getX( i ) / W / 0.75;
			const v = pos.getZ( i ) / Dp / 0.75;
			pos.setY( i, islandHeight( isl, u, v ) );

		}

		geo.computeVertexNormals();
		const mesh = new THREE.Mesh( geo, mats[ isl.tone ] );
		bearingToXZ( isl.bearing, isl.dist, c );
		mesh.position.set( c.x, 0, c.z );
		// local -z (near side, v = -1) faces the camera
		mesh.rotation.y = Math.PI - isl.bearing * Math.PI / 180;
		mesh.name = isl.name;
		mesh.receiveShadow = false;
		mesh.castShadow = false;
		group.add( mesh );

	}

	return group;

}
