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
import { Q } from './core/Quality.js';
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


/** Copy rgb from a Float64Array (at offset) into a THREE.Color without Color.setRGB (inlining-independent). */
function copyRGB( color, arr, o ) {

	color.r = arr[ o ]; color.g = arr[ o + 1 ]; color.b = arr[ o + 2 ];

}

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
		this.exposureBias = 1; // artistic exposure compensation (EV multiplier)
		this.U = U; // global uniforms, exposed for tooling / live tuning
		this.onFrame = null; // optional hook (UI), must not allocate
		this.captureTarget = null; // RenderTarget used by tools/verify (headless browsers cannot present WebGPU canvases)

	}

	async init() {

		// WebGPU by default; WebGL 2 only when main.js found no usable WebGPU adapter.
		// Without EXT_clip_control WebGL cannot reverse depth: use a logarithmic depth
		// buffer instead (the scene spans 8 cm .. 100 km).
		const webgl = this.options.webgl === true;
		const reversed = ! webgl || this.options.clipControl === true;
		const renderer = new THREE.WebGPURenderer( {
			antialias: false,
			powerPreference: 'high-performance',
			forceWebGL: webgl,
			reversedDepthBuffer: reversed,
			logarithmicDepthBuffer: ! reversed
		} );

		// device lost (driver watchdog reset, e.g. DXGI_ERROR_DEVICE_HUNG): let main.js recover
		renderer.onDeviceLost = ( info ) => {

			renderer._onDeviceLost( info );
			if ( this.options.onDeviceLost ) this.options.onDeviceLost( info );

		};

		await renderer.init();

		if ( ! webgl && renderer.backend.isWebGPUBackend !== true ) {

			throw new Error( 'WebGPU backend could not be initialised.' );

		}

		this.isWebGL = renderer.backend.isWebGPUBackend !== true;

		this._scaleMax = Math.min( window.devicePixelRatio || 1, Q.scaleMax );
		const dpr = this.options.pixelRatio ?? this._scaleMax;
		this._dr = new Float64Array( [ 0, 0, dpr, 0 ] ); // dynamic resolution: ms sum, frames, scale, good seconds
		this.dynRes = this.options.dynRes === true;
		this.quality = Q;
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
		this.atmosphere = new Atmosphere( { webgl: this.isWebGL } );
		setLUT( this.atmosphere.lutTexture );
		if ( ! SKIP.has( 'sky' ) ) scene.add( this.atmosphere.skyDome );
		if ( ! SKIP.has( 'fog' ) ) scene.fogNode = createAerialPerspective();
		if ( ! SKIP.has( 'env' ) ) scene.environmentNode = createSkyEnvironmentNode();

		// lights
		const sun = new THREE.DirectionalLight( 0xffffff, 1 );
		sun.castShadow = true;
		sun.shadow.mapSize.set( Q.sunShadow, Q.sunShadow );
		sun.shadow.bias = - 0.0004;
		sun.shadow.normalBias = 0.05;
		const sc = sun.shadow.camera;
		sc.left = - 190; sc.right = 190; sc.top = 190; sc.bottom = - 190; sc.near = 10; sc.far = 3000;
		if ( ! SKIP.has( 'lights' ) ) scene.add( sun, sun.target );
		this.sunLight = sun;

		const moon = new THREE.DirectionalLight( 0xffffff, 1 );
		moon.castShadow = Q.moonShadow > 0;
		moon.shadow.mapSize.set( Q.moonShadow || 512, Q.moonShadow || 512 );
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

		U.f2.value.z = on ? 1 : 0;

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

		// Zero-allocation notes (V8): doubles are never passed as call arguments to
		// non-inlined functions, nor written to fields that also hold objects (both box
		// a HeapNumber). Values are read from the source objects inside callees and
		// written component-wise into existing Vector/Color fields.
		const clock = this.clock;
		clock.update( nowSeconds );

		const cel = this.celestial.update( clock );
		const env = this.env.update( cel, clock );

		const f0 = U.f0.value, f1 = U.f1.value;
		f0.x = clock.animTime;
		f0.y = env.exposure * this.exposureBias;
		f0.z = env.nightLights;
		f0.w = env.starVisibility;
		f1.x = env.sunDiskVisibility;
		f1.y = env.moonDiskVisibility;
		f1.z = cel.moonIllumination;
		f1.w = 22 * 0.0045 * ( 0.15 + 0.85 * cel.moonIllumination );

		const sv = cel.sunV, mv = cel.moonV;
		const sd = U.sunDir.value, md = U.moonDir.value;
		sd.x = sv[ 0 ]; sd.y = sv[ 1 ]; sd.z = sv[ 2 ];
		md.x = mv[ 0 ]; md.y = mv[ 1 ]; md.z = mv[ 2 ];
		copyRGB( U.sunColor.value, env.sunColor, 0 );
		copyRGB( U.moonColor.value, env.moonColor, 0 );
		copyRGB( U.zenith.value, env.zenith, 0 );
		copyRGB( U.skyIrr.value, env.skyIrradiance, 0 );
		copyRGB( U.groundBounce.value, env.groundBounce, 0 );
		const H = U.horizon.array;
		for ( let i = 0; i < 4; i ++ ) copyRGB( H[ i ], env.horizon, i * 3 );

		const R = computeStarRotation( cel, this._starRot );
		const sx = U.starX.value, sy = U.starY.value, sz = U.starZ.value;
		sx.x = R[ 0 ]; sx.y = R[ 1 ]; sx.z = R[ 2 ];
		sy.x = R[ 3 ]; sy.y = R[ 4 ]; sy.z = R[ 5 ];
		sz.x = R[ 6 ]; sz.y = R[ 7 ]; sz.z = R[ 8 ];

		// directional lights (sun + moon), shadows only while above the horizon
		this._placeLight( this.sunLight, sv, env.sunColor );
		this._placeLight( this.moonLight, mv, env.moonColor );

	}

	_placeLight( light, dir, col ) {

		const f = this.shadowFocus;
		const t = light.target.position, p = light.position, c = light.color;
		t.x = f.x; t.y = f.y; t.z = f.z;
		p.x = f.x + dir[ 0 ] * 1200; p.y = f.y + dir[ 1 ] * 1200; p.z = f.z + dir[ 2 ] * 1200;
		c.r = col[ 0 ]; c.g = col[ 1 ]; c.b = col[ 2 ];
		const active = dir[ 1 ] > - 0.01 && col[ 0 ] + col[ 1 ] + col[ 2 ] > 1e-4;
		light.intensity = active ? 1 : 0;
		light.shadow.autoUpdate = active;

	}

	frame( timestampMs ) {

		const now = ( timestampMs !== undefined ? timestampMs : performance.now() ) / 1000;
		this.updateEnvironment( now );

		const systems = this.systems;
		for ( let i = 0; i < systems.length; i ++ ) systems[ i ].update( this );

		// the sun moves ~1.2°/s at the default speed: the sky LUT need not be rebuilt every frame on slow GPUs
		if ( ! this.skip.has( 'lut' ) && this.frameCount % Q.lutEvery === 0 ) this.atmosphere.update( this.renderer );
		// capture mode (automated verification): render the identical pipeline offscreen
		if ( this.captureTarget !== null ) this.renderer.setRenderTarget( this.captureTarget );
		if ( this.skip.has( 'render' ) ) { /* nothing */ } else if ( this.skip.has( 'post' ) ) this.renderer.render( this.scene, this.camera ); else this.post.render();
		if ( this.captureTarget !== null ) this.renderer.setRenderTarget( null );
		this.frameCount ++;

		if ( this.dynRes && this.captureTarget === null ) this._dynamicResolution();
		if ( this.onFrame !== null ) this.onFrame( this );

	}

	/**
	 * Dynamic resolution: at most one decision per second. Drops the render scale
	 * when the average frame is slower than ~45 fps, raises it after 3 s at the
	 * display's refresh rate. Resizing allocates, but only when the scale changes.
	 */
	_dynamicResolution() {

		const d = this._dr;
		const raw = this.clock.rawDt;
		if ( raw > 0.5 ) return; // tab switch / stall: not representative
		d[ 0 ] += raw * 1000;
		d[ 1 ] += 1;
		if ( d[ 0 ] < 1000 ) return;

		const avg = d[ 0 ] / d[ 1 ];
		d[ 0 ] = 0; d[ 1 ] = 0;
		let s = d[ 2 ];

		if ( avg > 22 ) {

			s = Math.max( Q.scaleMin, s * ( avg > 40 ? 0.8 : 0.9 ) );
			d[ 3 ] = 0;

		} else if ( avg < 17.6 ) {

			d[ 3 ] += 1;
			if ( d[ 3 ] >= 3 ) { s = Math.min( this._scaleMax, s * 1.08 ); d[ 3 ] = 0; }

		}

		if ( Math.abs( s - d[ 2 ] ) > 0.01 ) {

			d[ 2 ] = s;
			this.renderer.setPixelRatio( s );

		}

	}

}
