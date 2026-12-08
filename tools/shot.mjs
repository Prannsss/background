// Usage: node tools/shot.mjs out.png "12:00[,18:00,...]" [width height frames]
// Renders the real app headlessly with WebGPU (SwiftShader adapter in CI) in offscreen
// capture mode and saves PNGs. Extra URL params can be passed with Q="&skip=..." env.
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { writePNG } from './png.mjs';
const { chromium } = createRequire( import.meta.url )( 'playwright' );

const [ , , out = 'tools/out/shot.png', times = '12:00', W = '960', H = '540', frames = '4' ] = process.argv;
const server = await createServer( { root: process.cwd(), logLevel: 'error', server: { hmr: false, watch: null, port: 5200 + Math.floor( Math.random() * 600 ) } } );
await server.listen();
const url = server.resolvedUrls.local[ 0 ];
const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--disable-gpu-watchdog' ] } );
const page = await browser.newPage( { viewport: { width: + W, height: + H } } ); // same aspect as the capture (the plant layout reads it)
let errors = 0;
page.on( 'pageerror', ( e ) => { if ( errors ++ < 6 ) console.log( 'pageerror: ' + e.message ); } );
page.on( 'console', ( m ) => { if ( ( m.type() === 'error' || m.type() === 'warning' ) && errors ++ < 12 ) console.log( m.type() + ': ' + m.text().slice( 0, 800 ) ); } );
const t0 = Date.now();
const [ hh0, mm0 ] = times.split( ',' )[ 0 ].split( ':' ).map( Number );
await page.goto( `${url}?ui=0&capture=${W}x${H}&t=${hh0}:${mm0 || 0}` + ( process.env.Q || '' ) );
await page.waitForFunction( () => ( window.__app && window.__app.frameCount > 0 ) || ! document.getElementById( 'unsupported' ).hidden, null, { timeout: 900000, polling: 500 } );
console.log( 'init + first frame', ( Date.now() - t0 ) / 1000, 's' );
for ( const t of times.split( ',' ) ) {
	const [ hh, mm ] = t.split( ':' ).map( Number );
	await page.evaluate( ( p ) => { const a = window.__app; a.clock.setCycleEnabled( false ); a.clock.jumpTo( p ); }, ( hh + ( mm || 0 ) / 60 ) / 24 );
	// VARIANTS='["a.exposureBias=0.7", "a.post.bloomStrength.value=0.1"]' : one capture per snippet (a = app)
	const variants = process.env.VARIANTS ? JSON.parse( process.env.VARIANTS ) : [ '' ];
	for ( let vi = 0; vi < variants.length; vi ++ ) {
	const tv = Date.now();
	await page.evaluate( ( code ) => { const a = window.__app; ( 0, eval )( '(a) => {' + code + '}' )( a ); }, variants[ vi ] );
	const target = await page.evaluate( () => window.__app.frameCount ) + +frames;
	await page.waitForFunction( ( n ) => window.__app.frameCount >= n, target, { timeout: 900000, polling: 200 } );
	const cap = await page.evaluate( async () => {
		const r = await window.__app.readCapture();
		let s = ''; const d = r.data;
		for ( let i = 0; i < d.length; i += 32768 ) s += String.fromCharCode.apply( null, d.subarray( i, i + 32768 ) );
		return { w: r.width, h: r.height, b64: btoa( s ) };
	} );
	let file = times.includes( ',' ) ? out.replace( '.png', '_' + t.replace( ':', '' ) + '.png' ) : out;
	if ( variants.length > 1 ) file = file.replace( '.png', '_v' + vi + '.png' );
	writePNG( file, cap.w, cap.h, Buffer.from( cap.b64, 'base64' ), process.env.FLIP === '1' );
	console.log( 'saved', file, ( Date.now() - t0 ) / 1000, 's', '(' + ( Date.now() - tv ) / 1000 + ' s)', variants[ vi ] );
	}
}
await browser.close();
await server.close();
