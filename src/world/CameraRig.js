import { CAMERA } from './Layout.js';

/**
 * Static cinematic viewpoint with an almost imperceptible "breathing"
 * hand-held drift (fractions of a degree, a few millimetres) so the image
 * feels photographed rather than rendered. Zero allocations.
 */
export class CameraRig {

	constructor( camera, base ) {

		this.camera = camera;
		this.base = base;
		this.enabled = true;

	}

	update( app ) {

		const t = app.clock.animTime;
		const c = this.camera;
		const k = this.enabled ? 1 : 0;
		const yaw = ( Math.sin( t * 0.071 ) * 0.0016 + Math.sin( t * 0.163 + 1.0 ) * 0.0006 ) * k;
		const pitch = ( Math.sin( t * 0.093 + 0.5 ) * 0.0010 + Math.sin( t * 0.21 + 2.0 ) * 0.0004 ) * k;
		c.rotation.y = yaw;
		c.rotation.x = CAMERA.pitch + pitch;
		c.rotation.z = Math.sin( t * 0.05 + 0.3 ) * 0.0006 * k;
		c.position.set( this.base.x + Math.sin( t * 0.11 ) * 0.004 * k, this.base.y + Math.sin( t * 0.17 + 0.7 ) * 0.003 * k, this.base.z );

	}

}
