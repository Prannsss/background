import * as THREE from 'three/webgpu';
import { uniform, uniformArray } from 'three/tsl';

/**
 * Global GPU uniforms shared by every environmental shader. They are written
 * once per frame from the central simulation clock / environment state with
 * in-place `.value.set()` calls – no objects are ever created at runtime.
 */
export const U = {
	time: uniform( 0 ), // animation time (s)
	sunDir: uniform( new THREE.Vector3( 0, - 1, 0 ) ),
	moonDir: uniform( new THREE.Vector3( 0, - 1, 0 ) ),
	sunColor: uniform( new THREE.Color( 0, 0, 0 ) ), // direct irradiance
	moonColor: uniform( new THREE.Color( 0, 0, 0 ) ),
	sunE: uniform( 22 ), // sun illuminance (atmosphere units)
	moonE: uniform( 0.0 ),
	sunDisk: uniform( 0 ), // fraction of disk above the horizon
	moonDisk: uniform( 0 ),
	moonIllum: uniform( 0.5 ),
	zenith: uniform( new THREE.Color() ),
	skyIrr: uniform( new THREE.Color() ),
	groundBounce: uniform( new THREE.Color() ),
	horizon: uniformArray( [ new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color() ], 'color' ),
	exposure: uniform( 1 ),
	night: uniform( 0 ), // artificial lights 0..1
	starVis: uniform( 0 ),
	// columns of the equatorial -> scene rotation (sidereal rotation of the star field)
	starX: uniform( new THREE.Vector3( 1, 0, 0 ) ),
	starY: uniform( new THREE.Vector3( 0, 1, 0 ) ),
	starZ: uniform( new THREE.Vector3( 0, 0, 1 ) ),
	windDir: uniform( new THREE.Vector2( 1, 0 ) ),
	windStrength: uniform( 1 ),
	gust: uniform( 0 ),
	atmoEnabled: uniform( 1 ), // UI toggle for atmospheric effects (clouds / haze)
	hazeDensity: uniform( 1 )
};
