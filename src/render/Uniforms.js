import * as THREE from 'three/webgpu';
import { uniform, uniformArray } from 'three/tsl';

/**
 * Global GPU uniforms shared by every environmental shader. They are written
 * once per frame from the central simulation clock / environment state with
 * in-place `.value.set()` calls – no objects are ever created at runtime.
 */
// Per-frame scalars are packed into vec4 uniforms. Writing a number into a scalar
// uniform's `.value` (a field that elsewhere holds objects) makes V8 box the double
// on every store; Vector4 components are plain double fields updated in place.
// CPU side: U.f0.value.x = …   GPU side: U.time, U.exposure … (swizzle nodes).
const f0 = uniform( new THREE.Vector4( 0, 1, 0, 0 ) ); // time, exposure, night, starVis
const f1 = uniform( new THREE.Vector4( 0, 0, 0.5, 0 ) ); // sunDisk, moonDisk, moonIllum, moonE
const f2 = uniform( new THREE.Vector4( 1, 0, 1, 1 ) ); // windStrength, gust, atmoEnabled, hazeDensity

export const U = {
	f0, f1, f2,
	time: f0.x, // animation time (s)
	sunDir: uniform( new THREE.Vector3( 0, - 1, 0 ) ),
	moonDir: uniform( new THREE.Vector3( 0, - 1, 0 ) ),
	sunColor: uniform( new THREE.Color( 0, 0, 0 ) ), // direct irradiance
	moonColor: uniform( new THREE.Color( 0, 0, 0 ) ),
	sunE: uniform( 22 ), // sun illuminance (atmosphere units) – constant
	moonE: f1.w,
	sunDisk: f1.x, // fraction of disk above the horizon
	moonDisk: f1.y,
	moonIllum: f1.z,
	zenith: uniform( new THREE.Color() ),
	skyIrr: uniform( new THREE.Color() ),
	groundBounce: uniform( new THREE.Color() ),
	horizon: uniformArray( [ new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color() ], 'color' ),
	exposure: f0.y,
	night: f0.z, // artificial lights 0..1
	starVis: f0.w,
	// columns of the equatorial -> scene rotation (sidereal rotation of the star field)
	starX: uniform( new THREE.Vector3( 1, 0, 0 ) ),
	starY: uniform( new THREE.Vector3( 0, 1, 0 ) ),
	starZ: uniform( new THREE.Vector3( 0, 0, 1 ) ),
	windDir: uniform( new THREE.Vector2( 1, 0 ) ),
	windStrength: f2.x,
	gust: f2.y,
	atmoEnabled: f2.z, // UI toggle for atmospheric effects (clouds / haze)
	hazeDensity: f2.w
};
