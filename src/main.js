import { detectWebGPU, detectWebGL2, showNotice, showUnsupported } from './core/webgpu.js';
import { selectQuality } from './core/Quality.js';

/**
 * Entry point. WebGPU support is verified *before* any renderer is created.
 * Without a usable WebGPU adapter the same renderer runs on its WebGL 2
 * backend (visible notice, never silent); with neither, a message explains why.
 *
 * URL parameters (optional):
 *   ?t=HH:MM     start at a given simulated time (default 00:00, per the timeline)
 *   ?speed=300   full cycle duration in seconds
 *   ?ui=0        hide the interface
 *   ?dpr=1       force a pixel ratio
 *   ?webgl=1     force the WebGL 2 fallback (testing)
 *   ?quality=low|medium|high   override the automatic quality tier
 *   ?dynres=0    disable dynamic resolution
 */
/** show the first renderer / shader error on screen (no DevTools needed) */
function watchErrors() {

	const orig = console.error;
	let shown = false;
	console.error = function ( ...args ) {

		orig.apply( console, args );
		if ( shown ) return;
		shown = true;
		const msg = args.map( ( a ) => ( a && a.message ) ? a.message : String( a ) ).join( ' ' ).slice( 0, 400 );
		showNotice( 'Rendering error: ' + msg, 30000 );

	};
	window.addEventListener( 'error', ( e ) => console.error( e.message ) );
	window.addEventListener( 'unhandledrejection', ( e ) => console.error( e.reason ) );

}

async function main() {

	watchErrors();

	const params = new URLSearchParams( location.search );
	// a WebGPU device that was lost on this browser before (GPU watchdog reset) is not retried;
	// ?webgpu=1 clears that memory and tries again
	const LOST_KEY = 'santorini.webgpuLost';
	if ( params.get( 'webgpu' ) === '1' ) localStorage.removeItem( LOST_KEY );
	const lostBefore = localStorage.getItem( LOST_KEY ) !== null && ! params.has( 'capture' );
	const forceGL = params.get( 'webgl' ) === '1' || lostBefore;
	let support = forceGL ? { ok: false, reason: lostBefore ? 'The WebGPU device crashed on this browser before (GPU reset); add ?webgpu=1 to retry it.' : 'WebGL 2 forced with ?webgl=1.' } : await detectWebGPU();
	let webgl = false, clipControl = false;

	if ( ! support.ok ) {

		const gl = detectWebGL2();

		if ( ! gl.ok ) {

			showUnsupported( support.reason + ' WebGL 2 is not available either.' );
			return;

		}

		if ( gl.software && params.get( 'software' ) !== '1' ) {

			const q = new URLSearchParams( location.search );
			q.set( 'webgl', '1' );
			q.set( 'software', '1' );
			showUnsupported( support.reason + ' WebGL 2 is available, but only through a software renderer (' + gl.adapterInfo.description +
				'): the browser is not using your GPU, so each frame would take seconds to minutes.', '?' + q.toString() );
			return;

		}

		console.warn( 'WebGPU unavailable (' + support.reason + ') – using the WebGL 2 fallback.' );
		showNotice( 'WebGPU is not available on this device, so the scene runs on WebGL 2 instead (may run slower). (' + support.reason + ')' );
		webgl = true;
		clipControl = gl.clipControl;
		support = { ok: true, adapterInfo: gl.adapterInfo };

	}

	let startPhase = 0;
	const t = params.get( 't' );

	if ( t ) {

		const [ hh, mm ] = t.split( ':' );
		startPhase = ( ( parseFloat( hh ) || 0 ) + ( parseFloat( mm ) || 0 ) / 60 ) / 24;

	}

	const quality = selectQuality( params, webgl, support.adapterInfo );
	console.info( 'Quality tier: ' + quality.name + ( webgl ? ' (WebGL 2)' : ' (WebGPU)' ) );

	const { App } = await import( './App.js' );
	const app = new App( document.getElementById( 'app' ), {
		startPhase,
		webgl,
		clipControl,
		dynRes: params.get( 'dynres' ) !== '0' && ! params.has( 'dpr' ),
		onDeviceLost: () => {

			// WebGPU device reset by the driver: remember it and restart on WebGL 2
			if ( webgl || params.has( 'capture' ) ) return;
			localStorage.setItem( LOST_KEY, String( Date.now() ) );
			showNotice( 'The GPU reset the WebGPU device – restarting with WebGL 2…', 4000 );
			setTimeout( () => location.reload(), 1200 );

		},
		pixelRatio: params.has( 'dpr' ) ? parseFloat( params.get( 'dpr' ) ) : undefined
	} );

	try {

		await app.init();

	} catch ( e ) {

		console.error( e );
		showUnsupported( e && e.message ? e.message : String( e ) );
		return;

	}

	if ( params.has( 'speed' ) ) app.clock.setCycleSeconds( parseFloat( params.get( 'speed' ) ) );

	const { UI } = await import( './ui/UI.js' );
	const ui = new UI( app, support.adapterInfo );
	if ( params.get( 'ui' ) === '0' ) ui.hide();

	window.__app = app; // exposed for automated verification (tools/verify.mjs)

	// ?capture=WxH : offscreen rendering for headless verification (see tools/)
	if ( params.has( 'capture' ) ) {

		const [ cw, ch ] = params.get( 'capture' ).split( 'x' ).map( Number );
		app.enableCapture( cw, ch );

	}

	app.start();

	// keep the loading screen until the first frame has actually been rendered
	const loading = document.getElementById( 'loading' );
	const sub = loading.querySelector( '.loading-sub' );
	const t0 = performance.now();
	await new Promise( ( resolve ) => {

		const poll = () => {

			if ( app.frameCount > 1 ) return resolve();
			if ( performance.now() - t0 > 15000 && sub ) sub.textContent = 'still rendering the first frame… (very slow GPU or software rendering)';
			setTimeout( poll, 250 );

		};

		poll();

	} );

	loading.classList.add( 'fade' );
	setTimeout( () => {

		loading.hidden = true;

	}, 1300 );

}

main();
