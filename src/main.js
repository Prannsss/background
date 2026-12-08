import { detectWebGPU, detectWebGL2, showNotice, showUnsupported } from './core/webgpu.js';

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
 */
async function main() {

	const params = new URLSearchParams( location.search );
	const forceGL = params.get( 'webgl' ) === '1';
	let support = forceGL ? { ok: false, reason: 'WebGL 2 forced with ?webgl=1.' } : await detectWebGPU();
	let webgl = false, clipControl = false;

	if ( ! support.ok ) {

		const gl = detectWebGL2();

		if ( ! gl.ok ) {

			showUnsupported( support.reason + ' WebGL 2 is not available either.' );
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

	const { App } = await import( './App.js' );
	const app = new App( document.getElementById( 'app' ), {
		startPhase,
		webgl,
		clipControl,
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

	const loading = document.getElementById( 'loading' );
	loading.classList.add( 'fade' );
	setTimeout( () => {

		loading.hidden = true;

	}, 1300 );

}

main();
