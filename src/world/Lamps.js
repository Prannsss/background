import * as THREE from 'three/webgpu';
import { Fn, Loop, vec3, float, uniformArray, dot, max, normalize, smoothstep, pow, clamp, sqrt, inverseSqrt } from 'three/tsl';
import { U } from '../render/Uniforms.js';

/**
 * Artificial lighting system.
 *
 * Instead of dozens of real point lights (each one adding a full lighting
 * pass to every shader), the village's lamps live in a single uniform array
 * that is evaluated in the plaster / terrace / water shaders:
 *   xyz = position, w = switch-on threshold (0..0.6).
 * A lamp is lit when U.night rises past its threshold, so restaurants,
 * stair lamps and terraces come on progressively at dusk and switch off
 * progressively before sunrise – driven entirely by the central clock.
 */

export const MAX_LAMPS = 64;
export const LAMP_COLOR = new THREE.Color( 1.0, 0.6, 0.28 ); // ~2700 K

const _init = [];
for ( let i = 0; i < MAX_LAMPS; i ++ ) _init.push( new THREE.Vector4( 0, - 1e5, 0, 2 ) );
export const lampArray = uniformArray( _init, 'vec4' );

export const lampList = [];

/** register lamp positions at build time (before the first frame) */
export function addLamp( x, y, z, threshold ) {

	if ( lampList.length >= MAX_LAMPS ) return false;
	const v = lampArray.array[ lampList.length ];
	v.set( x, y, z, threshold );
	lampList.push( v );
	return true;

}

const warm = vec3( LAMP_COLOR.r, LAMP_COLOR.g, LAMP_COLOR.b );

/** per-lamp on/off level */
export const lampOn = ( threshold ) => smoothstep( threshold, threshold.add( 0.2 ), U.night );

/** Diffuse irradiance from all village lamps at world position P with normal N. */
export const lampIrradiance = /*@__PURE__*/ Fn( ( [ P, N ] ) => {

	const sum = float( 0 ).toVar();

	Loop( MAX_LAMPS, ( { i } ) => {

		const l = lampArray.element( i );
		const Lv = l.xyz.sub( P );
		const d2 = dot( Lv, Lv );
		const R = float( 22 );
		const win = clamp( float( 1 ).sub( d2.div( R.mul( R ) ) ), 0, 1 );
		const ndl = max( dot( N, Lv.mul( inverseSqrt( d2.max( 1e-4 ) ) ) ), 0 ).mul( 0.85 ).add( 0.15 );
		sum.addAssign( ndl.mul( win ).mul( win ).mul( lampOn( l.w ) ).div( d2.add( 0.6 ) ) );

	} );

	return warm.mul( sum ).mul( 1.6 );

} );

/** Specular reflection of the lamps on the sea (elongated glitter streaks). */
export const lampWaterReflection = /*@__PURE__*/ Fn( ( [ P, V, N, alpha ] ) => {

	const sum = float( 0 ).toVar();
	const a = alpha.add( 0.035 );
	const a2 = a.mul( a );

	Loop( MAX_LAMPS, ( { i } ) => {

		const l = lampArray.element( i );
		const Lv = l.xyz.sub( P );
		const d2 = dot( Lv, Lv );
		const L = Lv.mul( inverseSqrt( d2 ) );
		const H = normalize( L.add( V ) );
		const NdotH = max( dot( N, H ), 0 );
		const d = NdotH.mul( NdotH ).mul( a2.sub( 1 ) ).add( 1 );
		const D = a2.div( d.mul( d ).mul( Math.PI ) );
		sum.addAssign( D.mul( lampOn( l.w ) ).div( d2.add( 1 ) ) );

	} );

	// lamps are far from the water: boost to a perceptually plausible level
	return warm.mul( sum ).mul( 2600.0 );

} );
