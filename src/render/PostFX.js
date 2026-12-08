import * as THREE from 'three/webgpu';
import {
	pass, renderOutput, Fn, vec2, vec3, vec4, float, uniform, uv, screenUV, mix, dot, clamp, smoothstep, length,
	pow, max, hash, time, saturate
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { U } from './Uniforms.js';
import { Q } from '../core/Quality.js';

/**
 * Post-processing chain (all GPU, built once):
 *   scene pass (4x MSAA, HDR half-float)
 *   -> exposure (driven by the environment model)
 *   -> physically shaped near-field depth of field (only the foreground
 *      bougainvillea / petals blur; the caldera stays sharp)
 *   -> bloom (sun, glitter, lamps)
 *   -> ACES filmic tone mapping + sRGB
 *   -> cinematic grade: gentle S-curve, warm highlights / cool shadows,
 *      vignette, very light film grain (temporal, sub-LSB dithering)
 */
export class PostFX {

	constructor( renderer, scene, camera ) {

		this.renderer = renderer;
		this.pipeline = new THREE.RenderPipeline( renderer );
		this.pipeline.outputColorTransform = false;

		this.enabledDOF = uniform( 1 );
		this.bloomStrength = uniform( 0.22 );

		const scenePass = pass( scene, camera, { samples: Q.msaa } );
		this.scenePass = scenePass;
		const color = scenePass.getTextureNode( 'output' );
		const viewZ = scenePass.getViewZNode();

		const exposed = color.mul( U.exposure );

		// near-field circle of confusion ∝ (1/d − 1/F) – fed to the DOF node as a pseudo depth
		const FOCUS = 160.0, APERTURE = 0.85;
		const pseudoZ = Fn( () => {

			const d = viewZ.negate().max( 0.05 );
			return saturate( float( 1 ).div( d ).sub( 1 / FOCUS ).mul( APERTURE ) ).mul( this.enabledDOF );

		} )();

		const focused = Q.dof ? dof( exposed, pseudoZ, 0.0, 1.0, 1.6 ) : exposed;

		// threshold in exposed HDR units: only genuinely bright sources bloom (sun, specular
		// glints, lamps) – sunlit whitewash (~2–4) must not veil the whole frame
		let hdr = focused;
		this.bloomPass = null;

		if ( Q.bloom ) {

			const bloomPass = bloom( focused, 1, 0.55, 6.0 );
			bloomPass.strength = this.bloomStrength;
			bloomPass.smoothWidth.value = 4.0; // soft knee
			this.bloomPass = bloomPass;
			hdr = focused.add( bloomPass );

		}

		const toneMapped = renderOutput( hdr, THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace );

		const graded = Fn( () => {

			const c = toneMapped.rgb.toVar();
			// gentle S-curve in display space
			const s = c.mul( c ).mul( c.mul( - 2 ).add( 3 ) );
			c.assign( mix( c, s, 0.18 ) );
			// split toning: cool shadows, warm highlights
			const l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ).toVar();
			c.assign( c.add( mix( vec3( - 0.006, 0.0, 0.014 ), vec3( 0.012, 0.004, - 0.01 ), smoothstep( 0.2, 0.8, l ) ) ) );
			// saturation touch
			c.assign( mix( vec3( l ), c, 1.06 ) );
			// vignette
			const p = screenUV.sub( 0.5 ).mul( vec2( 1.0, 0.8 ) );
			const v = smoothstep( 0.85, 0.25, length( p ) );
			c.mulAssign( mix( 0.78, 1.0, v ) );
			// film grain / dithering
			const g = hash( screenUV.mul( vec2( 1913.7, 2711.3 ) ).add( time.mul( 61.7 ) ).dot( vec2( 12.9898, 78.233 ) ) ).sub( 0.5 );
			c.addAssign( g.mul( 0.012 ) );
			return vec4( saturate( c ), 1 );

		} )();

		this.pipeline.outputNode = graded;

	}

	render() {

		this.pipeline.render();

	}

}
