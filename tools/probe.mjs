// Quick headless probe: renders N frames at a tiny size and prints the mean
// colour / NaN-ish black fraction of the capture for each ?skip= variant.
// Usage: Q="&webgl=1" node tools/probe.mjs "12:00" W H frames "skipA|skipB,skipC|..."
import { createRequire } from 'node:module';
import { createServer } from 'vite';
const { chromium } = createRequire( import.meta.url )( 'playwright' );
const [ , , time = '12:00', W = '160', H = '90', frames = '2', skips = '' ] = process.argv;
const server = await createServer( { root: process.cwd(), logLevel: 'error', server: { hmr: false, watch: null, port: 5200 + Math.floor( Math.random() * 600 ) } } );
await server.listen();
const url = server.resolvedUrls.local[ 0 ];
const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-gpu-watchdog' ] } );
for ( const skip of skips.split( '|' ) ) {
	const page = await browser.newPage( { viewport: { width: + W, height: + H } } );
	let n = 0;
	page.on( 'pageerror', ( e ) => { if ( n ++ < 4 ) console.log( '  pageerror: ' + e.message.slice( 0, 300 ) ); } );
	page.on( 'console', ( m ) => { const t = m.text(); if ( ( m.type() === 'error' || m.type() === 'warning' ) && ! t.includes( 'GPU stall' ) && n ++ < 8 ) console.log( '  ' + m.type() + ': ' + t.slice( 0, 400 ) ); } );
	const t0 = Date.now();
	await page.goto( `${url}?ui=0&capture=${W}x${H}&t=${time}` + ( skip ? '&skip=' + skip : '' ) + ( process.env.Q || '' ) );
	await page.waitForFunction( () => ( window.__app && window.__app.frameCount > 0 ) || ! document.getElementById( 'unsupported' ).hidden, null, { timeout: 900000, polling: 500 } );
	const res = await page.evaluate( async ( frames ) => {
		const a = window.__app; a.clock.setCycleEnabled( false );
		const target = a.frameCount + frames;
		while ( a.frameCount < target ) await new Promise( r => setTimeout( r, 100 ) );
		const r = await a.readCapture(); const d = r.data;
		let s = [ 0, 0, 0 ], black = 0;
		for ( let i = 0; i < d.length; i += 4 ) { s[ 0 ] += d[ i ]; s[ 1 ] += d[ i + 1 ]; s[ 2 ] += d[ i + 2 ]; if ( d[ i ] + d[ i + 1 ] + d[ i + 2 ] === 0 ) black ++; }
		const px = d.length / 4;
		return { mean: s.map( v => ( v / px ).toFixed( 1 ) ).join( ',' ), black: ( black / px * 100 ).toFixed( 1 ) + '%', backend: a.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl' };
	}, + frames );
	console.log( `skip=[${skip}] ${res.backend} mean=${res.mean} black=${res.black} (${( ( Date.now() - t0 ) / 1000 ).toFixed( 0 )} s)` );
	await page.close();
}
await browser.close();
await server.close();
