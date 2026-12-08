import * as THREE from 'three/webgpu';
import { SimulationClock } from './core/SimulationClock.js';
import { CelestialState, computeStarRotation } from './core/Celestial.js';
import { EnvironmentState } from './core/Environment.js';
import { U } from './render/Uniforms.js';
import { Atmosphere, setLUT, createAerialPerspective, createSkyEnvironmentNode } from './render/Atmosphere.js';
import { PostFX } from './render/PostFX.js';
import { createTerrain } from './world/Terrain.js';
import { createIslands } from './world/Islands.js';
import { createOcean } from './world/Ocean.js';
import { CAMERA, CAM_D, villageGround } from './world/Layout.js';
import { Wind } from './world/Wind.js';
import { CameraRig } from './world/CameraRig.js';

/**
 * Application root: owns the renderer, scene and all systems.
 * Initialisation (allocating) is strictly separated from `frame()`
 * (non-allocating). Every system derives its state from `this.clock`.
 */

// ?skip=a,b – debugging aid to isolate systems:
// sky, terrain, islands, village, ocean, fg, flowers, petals, post, lut, render, shadows, fog, env, lights, compile
const SKIP = new Set( ( new URLSearchParams( globalThis.location ? location.search : '' ).get( 'skip' ) || '' ).split( ',' ) );

export class App {

	constructor( container, options = {} ) {

		this.container = container;
		this.options = options;
		this.clock = new SimulationClock( options.startPhase ?? 0 );
		this.celestial = new CelestialState();
		this.env = new EnvironmentState();
		this.systems = []; // { update(app) } – called every frame
		this._starRot = new Float64Array( 9 );
		this.frameCount = 0;
		this.onFrame = null; // optional hook (UI), must not allocate
		this.captureTarget = null; // RenderTarget used by tools/verify (headless browsers cannot present WebGPU canvases)

	}

	async init() {

		const renderer = new THREE.WebGPURenderer( {
			antialias: false,
			powerPreference: 'high-performance',
			reversedDepthBuffer: true
		} );

		await renderer.init();

		if ( renderer.backend.isWebGPUBackend !== true ) {

			throw new Error( 'WebGPU backend could not be initialised (refusing to fall back to WebGL).' );

		}

		const dpr = this.options.pixelRatio ?? Math.min( window.devicePixelRatio, 1.5 );
		renderer.setPixelRatio( dpr );
		renderer.setSize( window.innerWidth, window.innerHeight );
		renderer.shadowMap.enabled = ! SKIP.has( 'shadows' );
		renderer.shadowMap.type = THREE.PCFShadowMap;
		renderer.toneMapping = THREE.NoToneMapping;
		this.container.appendChild( renderer.domElement );
		this.renderer = renderer;

		// ------------------------------------------------ scene
		const scene = new THREE.Scene();
		this.scene = scene;

		const camera = new THREE.PerspectiveCamera( CAMERA.fov, window.innerWidth / window.innerHeight, 0.08, 100000 );
		camera.rotation.order = 'YXZ';
		const groundY = villageGround( 0, CAM_D );
		this.cameraBase = new THREE.Vector3( 0, groundY + 5.2 + CAMERA.eyeAboveGround, 0 );
		camera.position.copy( this.cameraBase );
		camera.rotation.x = CAMERA.pitch;
		this.camera = camera;

		// atmosphere
		this.atmosphere = new Atmosphere();
		setLUT( this.atmosphere.lutTexture );
		if ( ! SKIP.has( 'sky' ) ) scene.add( this.atmosphere.skyDome );
		if ( ! SKIP.has( 'fog' ) ) scene.fogNode = createAerialPerspective();
		if ( ! SKIP.has( 'env' ) ) scene.environmentNode = createSkyEnvironmentNode();

		// lights
		const sun = new THREE.DirectionalLight( 0xffffff, 1 );
		sun.castShadow = true;
		sun.shadow.mapSize.set( 4096, 4096 );
		sun.shadow.bias = - 0.0004;
		sun.shadow.normalBias = 0.05;
		const sc = sun.shadow.camera;
		sc.left = - 190; sc.right = 190; sc.top = 190; sc.bottom = - 190; sc.near = 10; sc.far = 3000;
		if ( ! SKIP.has( 'lights' ) ) scene.add( sun, sun.target );
		this.sunLight = sun;

		const moon = new THREE.DirectionalLight( 0xffffff, 1 );
		moon.castShadow = true;
		moon.shadow.mapSize.set( 2048, 2048 );
		moon.shadow.bias = - 0.0006;
		moon.shadow.normalBias = 0.08;
		const mc = moon.shadow.camera;
		mc.left = - 150; mc.right = 150; mc.top = 150; mc.bottom = - 150; mc.near = 10; mc.far = 3000;
		if ( ! SKIP.has( 'lights' ) ) scene.add( moon, moon.target );
		this.moonLight = moon;

		// focus of the shadow frustum: the village just ahead of the camera
		this.shadowFocus = new THREE.Vector3( - 45, groundY - 25, - 95 );

		// ------------------------------------------------ world
		const skip = SKIP;
		this.skip = skip;
		this.wind = new Wind();
		this.systems.push( this.wind );

		if ( ! skip.has( 'terrain' ) ) scene.add( createTerrain() );
		if ( ! skip.has( 'islands' ) ) scene.add( createIslands() );

		const { createVillage } = await import( './world/Village.js' );
		const village = createVillage( this );
		if ( ! skip.has( 'village' ) ) scene.add( village.group );
		if ( village.update ) this.systems.push( village );

		const { Boats } = await import( './world/Boats.js' );
		this.boats = new Boats();
		if ( ! skip.has( 'boats' ) ) {

			scene.add( this.boats.group );
			this.systems.push( this.boats );

		}

		if ( ! skip.has( 'ocean' ) ) scene.add( createOcean( this.boats ) );

		const { Foreground } = await import( './world/Foreground.js' );
		this.foreground = new Foreground( this );
		if ( ! skip.has( 'fg' ) ) scene.add( this.foreground.group );

		const { Bougainvillea } = await import( './world/Bougainvillea.js' );
		this.bougainvillea = new Bougainvillea( this );
		if ( ! skip.has( 'flowers' ) ) scene.add( this.bougainvillea.group );

		const { Petals } = await import( './world/Petals.js' );
		this.petals = new Petals( this );
		if ( ! skip.has( 'petals' ) ) {

			scene.add( this.petals.mesh );
			this.systems.push( this.petals );

		}

		this.cameraRig = new CameraRig( camera, this.cameraBase );
		this.systems.push( this.cameraRig );

		// ------------------------------------------------ post
		this.post = new PostFX( renderer, scene, camera );

		this._onResize = this.onResize.bind( this );
		window.addEventListener( 'resize', this._onResize );

		this._frame = this.frame.bind( this );

		// first environment evaluation so the very first frame is correct
		this.updateEnvironment( performance.now() / 1000 );

		// compile all pipelines up-front (avoid hitches later)
		if ( ! SKIP.has( 'compile' ) ) await renderer.compileAsync( scene, camera );

	}

	/** Enable offscreen capture mode (used by the automated verification tools). */
	enableCapture( width, height ) {

		this.captureTarget = new THREE.RenderTarget( width, height, { type: THREE.UnsignedByteType, depthBuffer: false } );
		this.renderer.setSize( width, height, false );
		this.camera.aspect = width / height;
		this.camera.updateProjectionMatrix();

	}

	/** Read the last captured frame (RGBA8, sRGB encoded) – verification only. */
	async readCapture() {

		const t = this.captureTarget;
		const px = await this.renderer.readRenderTargetPixelsAsync( t, 0, 0, t.width, t.height );
		return { width: t.width, height: t.height, data: px };

	}

	/** UI toggle: clouds + haze / aerial perspective (the physically based sky stays). */
	setAtmosphereEnabled( on ) {

		U.atmoEnabled.value = on ? 1 : 0;

	}

	start() {

		this.renderer.setAnimationLoop( this._frame );

	}

	onResize() {

		const w = window.innerWidth, h = window.innerHeight;
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.renderer.setSize( w, h );

	}

	/**
	 * Simulation update: clock → celestial → environment → uniforms → systems.
	 * Zero allocations: only scalar math, typed arrays and in-place setters.
	 */
	updateEnvironment( nowSeconds ) {

		const clock = this.clock;
		clock.update( nowSeconds );

		const cel = this.celestial.update( clock.totalPhase );
		const env = this.env.update( cel, clock.hours );

		U.time.value = clock.animTime;
		U.sunDir.value.set( cel.sunDir.x, cel.sunDir.y, cel.sunDir.z );
		U.moonDir.value.set( cel.moonDir.x, cel.moonDir.y, cel.moonDir.z );
		U.sunColor.value.setRGB( env.sunColor[ 0 ], env.sunColor[ 1 ], env.sunColor[ 2 ] );
		U.moonColor.value.setRGB( env.moonColor[ 0 ], env.moonColor[ 1 ], env.moonColor[ 2 ] );
		U.moonE.value = 22 * 0.0045 * ( 0.15 + 0.85 * cel.moonIllumination );
		U.sunDisk.value = env.sunDiskVisibility;
		U.moonDisk.value = env.moonDiskVisibility;
		U.moonIllum.value = cel.moonIllumination;
		U.zenith.value.setRGB( env.zenith[ 0 ], env.zenith[ 1 ], env.zenith[ 2 ] );
		U.skyIrr.value.setRGB( env.skyIrradiance[ 0 ], env.skyIrradiance[ 1 ], env.skyIrradiance[ 2 ] );
		U.groundBounce.value.setRGB( env.groundBounce[ 0 ], env.groundBounce[ 1 ], env.groundBounce[ 2 ] );
		const H = U.horizon.array;

		for ( let i = 0; i < 4; i ++ ) {

			H[ i ].setRGB( env.horizon[ i * 3 ], env.horizon[ i * 3 + 1 ], env.horizon[ i * 3 + 2 ] );

		}

		U.exposure.value = env.exposure;
		U.night.value = env.nightLights;
		U.starVis.value = env.starVisibility;

		const R = computeStarRotation( cel.lst, this._starRot );
		U.starX.value.set( R[ 0 ], R[ 1 ], R[ 2 ] );
		U.starY.value.set( R[ 3 ], R[ 4 ], R[ 5 ] );
		U.starZ.value.set( R[ 6 ], R[ 7 ], R[ 8 ] );

		// directional lights (sun + moon), shadows only while above the horizon
		this._placeLight( this.sunLight, cel.sunDir, env.sunColor );
		this._placeLight( this.moonLight, cel.moonDir, env.moonColor );

	}

	_placeLight( light, dir, col ) {

		const f = this.shadowFocus;
		light.target.position.copy( f );
		light.position.set( f.x + dir.x * 1200, f.y + dir.y * 1200, f.z + dir.z * 1200 );
		light.color.setRGB( col[ 0 ], col[ 1 ], col[ 2 ] );
		const lum = col[ 0 ] + col[ 1 ] + col[ 2 ];
		const active = dir.y > - 0.01 && lum > 1e-4;
		light.intensity = active ? 1 : 0;
		light.shadow.autoUpdate = active;

	}

	frame( timestampMs ) {

		const now = ( timestampMs !== undefined ? timestampMs : performance.now() ) / 1000;
		this.updateEnvironment( now );

		const systems = this.systems;
		for ( let i = 0; i < systems.length; i ++ ) systems[ i ].update( this );

		if ( ! this.skip.has( 'lut' ) ) this.atmosphere.update( this.renderer );
		// capture mode (automated verification): render the identical pipeline offscreen
		if ( this.captureTarget !== null ) this.renderer.setRenderTarget( this.captureTarget );
		if ( this.skip.has( 'render' ) ) { /* nothing */ } else if ( this.skip.has( 'post' ) ) this.renderer.render( this.scene, this.camera ); else this.post.render();
		if ( this.captureTarget !== null ) this.renderer.setRenderTarget( null );
		this.frameCount ++;

		if ( this.onFrame !== null ) this.onFrame( this );

	}

}
