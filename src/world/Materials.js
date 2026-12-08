import * as THREE from 'three/webgpu';
import {
	Fn, vec3, vec4, float, attribute, positionWorld, normalWorld, mx_fractal_noise_float, mx_noise_float, mix,
	smoothstep, clamp, max, abs, fract, sin, step, instancedBufferAttribute, uv, transformNormalToView, normalize,
	mx_noise_vec3, select, positionLocal, dot, cameraPosition, length, mx_worley_noise_vec2
} from 'three/tsl';
import { lampIrradiance } from './Lamps.js';
import { U } from '../render/Uniforms.js';

/**
 * Physically based, procedurally detailed materials.
 * All detail (plaster blotches, grime at the base of walls, rain streaks,
 * hairline imperfections, roughness variation) is computed in the shader
 * from world position – no textures to download, no tiling.
 */

const params = attribute( 'params', 'vec4' );
const vcol = attribute( 'color', 'vec3' );

let _plaster = null;

/** shared singleton (one pipeline for all whitewashed geometry) */
export function getPlasterMaterial() {

	if ( _plaster === null ) _plaster = createPlasterMaterial();
	return _plaster;

}

/** Lime-wash plaster / painted masonry / stone paving / metal, selected per vertex by params.w */
export function createPlasterMaterial() {

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.85, metalness: 0 } );

	const albedo = Fn( () => {

		const P = positionWorld;
		const base = vcol;
		const flag = params.w;
		const hb = params.y;
		const ao = params.z;

		// large blotches of uneven lime wash + fine grain
		const blotch = mx_fractal_noise_float( P.mul( 0.45 ), 3, 2.0, 0.5 );
		const grain = mx_noise_float( P.mul( 7.0 ) );
		const tint = float( 1 ).add( blotch.mul( 0.045 ) ).add( grain.mul( 0.02 ) );

		// grime / splash zone at the foot of walls
		const grimeN = mx_noise_float( P.mul( vec3( 1.7, 3.5, 1.7 ) ) ).mul( 0.5 ).add( 0.5 );
		const grime = smoothstep( 1.4, 0.0, hb ).mul( grimeN.mul( 0.22 ).add( 0.06 ) );
		// rain streaks below edges
		const streak = smoothstep( 0.55, 0.95, mx_noise_float( vec3( P.x.mul( 1.6 ), P.y.mul( 0.09 ), P.z.mul( 1.6 ) ) ) ).mul( 0.07 );
		// hairline cracks / patches of older wash
		const patches = smoothstep( 0.62, 0.7, mx_noise_float( P.mul( 0.9 ).add( 13.0 ) ) ).mul( 0.04 );

		const dirt = vec3( 0.55, 0.47, 0.36 );
		const isPaint = step( 0.5, flag ).mul( step( flag, 1.5 ) );
		const weathering = grime.add( streak ).add( patches ).mul( float( 1 ).sub( isPaint.mul( 0.6 ) ) );
		const c = mix( base.mul( tint ), base.mul( dirt ), weathering ).toVar();

		// flag 2: natural stone paving / steps (irregular slabs with lime mortar)
		const isStone = step( 1.5, flag ).mul( step( flag, 2.5 ) );
		const cells = mx_worley_noise_vec2( P.mul( vec3( 1.6, 2.2, 1.6 ) ) );
		const joint = smoothstep( 0.02, 0.09, cells.y.sub( cells.x ) );
		const slabVar = mx_noise_float( P.mul( 1.3 ).floor().add( 0.5 ) ).mul( 0.12 ).add( mx_noise_float( P.mul( 11.0 ) ).mul( 0.05 ) ).add( 1.0 );
		const stoneCol = mix( vec3( 0.78, 0.74, 0.66 ), base.mul( slabVar ), joint );
		c.assign( mix( c, stoneCol, isStone ) );
		return c.mul( ao );

	} )();

	mat.colorNode = albedo;

	mat.roughnessNode = Fn( () => {

		const n = mx_noise_float( positionWorld.mul( 3.0 ) ).mul( 0.06 );
		return clamp( params.x.add( n ), 0.05, 1 );

	} )();

	// flag 3: metal fittings (crosses, rails, heaters)
	mat.metalnessNode = step( 2.5, params.w ).mul( 0.85 );

	// subtle hand-trowelled surface undulation
	mat.normalNode = Fn( () => {

		const P = positionWorld;
		const nz = mx_noise_vec3( P.mul( 1.3 ) ).mul( 0.05 ).add( mx_noise_vec3( P.mul( 9.0 ) ).mul( 0.025 ) );
		return transformNormalToView( normalize( normalWorld.add( nz ) ) );

	} )();

	// village lamps at night (cheap many-light evaluation, see Lamps.js)
	mat.emissiveNode = Fn( () => {

		return albedo.mul( lampIrradiance( positionWorld, normalWorld ) ).mul( 1 / Math.PI );

	} )();

	return mat;

}

/**
 * Windows & doors (instanced). Geometry parts (attribute `part`):
 *   0 painted frame / door leaf, 1 glass, 2 sill / reveal (plaster), 3 shutter.
 * Instance data: iColor (rgb + seed), iInfo (type 0 window / 1 door, shutters, unused, unused).
 */
export function createWindowMaterial( iColor, iInfo ) {

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.6, metalness: 0 } );
	const part = attribute( 'part', 'float' );
	const ic = instancedBufferAttribute( iColor );
	const info = instancedBufferAttribute( iInfo );

	const seed = ic.w;
	const isDoor = info.x;
	const isGlass = step( 0.5, part ).mul( step( part, 1.5 ) );
	const isFrame = step( part, 0.5 );
	const isPlaster = step( 1.5, part ).mul( step( part, 2.5 ) );
	const isShutter = step( 2.5, part );

	const lit = Fn( () => {

		// each window has its own switch-on time; ~30% stay dark all night
		const on = smoothstep( seed.mul( 0.55 ), seed.mul( 0.55 ).add( 0.12 ), U.night );
		const occupied = step( fract( seed.mul( 13.7 ) ), 0.72 );
		return on.mul( occupied );

	} )();

	mat.colorNode = Fn( () => {

		const paint = ic.xyz;
		const lv = positionLocal; // unit window space
		const planks = abs( sin( lv.x.mul( 38.0 ) ) ).mul( 0.12 ).oneMinus();
		const slats = abs( sin( lv.y.mul( 90.0 ) ) ).mul( 0.25 ).oneMinus();
		const peel = smoothstep( 0.55, 0.75, mx_noise_float( positionWorld.mul( 4.0 ) ) ).mul( 0.25 );
		const paintW = mix( paint, vec3( 0.75, 0.72, 0.66 ), peel );
		const glassCol = mix( vec3( 0.012, 0.016, 0.02 ), paintW.mul( planks ), isDoor );
		return paintW.mul( isFrame ).add( glassCol.mul( isGlass ) ).add( vec3( 0.86, 0.84, 0.8 ).mul( isPlaster ) ).add( paintW.mul( slats ).mul( isShutter ) );

	} )();

	mat.roughnessNode = mix( float( 0.55 ), mix( float( 0.06 ), float( 0.55 ), isDoor ), isGlass ).add( isPlaster.mul( 0.3 ) );

	mat.emissiveNode = Fn( () => {

		const lv = positionLocal;
		// interior: warm lamp light, brighter toward the top, curtain pattern
		const tone = mix( vec3( 1.0, 0.55, 0.22 ), vec3( 1.0, 0.72, 0.42 ), fract( seed.mul( 7.13 ) ) );
		const grad = smoothstep( 0.0, 1.0, lv.y ).mul( 0.6 ).add( 0.4 );
		const curtain = abs( sin( lv.x.mul( 22.0 ).add( seed.mul( 40 ) ) ) ).mul( 0.35 ).add( 0.65 );
		const glow = tone.mul( grad ).mul( curtain ).mul( lit ).mul( isGlass ).mul( float( 1 ).sub( isDoor.mul( 0.85 ) ) );
		return glow.mul( 0.55 );

	} )();

	return mat;

}

/** simple PBR materials for props */
export function createPropMaterial( opts = {} ) {

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: opts.roughness ?? 0.7, metalness: opts.metalness ?? 0 } );

	if ( opts.instanceColor ) {

		const ic = instancedBufferAttribute( opts.instanceColor );
		mat.colorNode = ic.xyz;

	} else if ( opts.color ) {

		mat.colorNode = vec3( opts.color[ 0 ], opts.color[ 1 ], opts.color[ 2 ] );

	}

	if ( opts.lamps !== false ) {

		const base = mat.colorNode || vec3( 0.5 );
		mat.emissiveNode = base.mul( lampIrradiance( positionWorld, normalWorld ) ).mul( 1 / Math.PI );

	}

	return mat;

}
