import { detectWebGPU, showUnsupported } from './core/webgpu.js';

/**
 * Entry point. WebGPU support is verified *before* any renderer is created;
 * there is no WebGL fallback path.
 *
 * URL parameters (optional):
 *   ?t=HH:MM     start at a given simulated time (default 00:00, per the timeline)
 *   ?speed=300   full cycle duration in seconds
 *   ?ui=0        hide the interface
 *   ?dpr=1       force a pixel ratio
 */
async function main() {

	const support = await detectWebGPU();

	if ( ! support.ok ) {

		showUnsupported( support.reason );
		return;

	}

	const params = new URLSearchParams( location.search );
	let startPhase = 0;
	const t = params.get( 't' );

	if ( t ) {

		const [ hh, mm ] = t.split( ':' );
		startPhase = ( ( parseFloat( hh ) || 0 ) + ( parseFloat( mm ) || 0 ) / 60 ) / 24;

	}

	const { App } = await import( './App.js' );
	const app = new App( document.getElementById( 'app' ), {
		startPhase,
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
