import { createRequire } from 'node:module';
import { createServer } from 'vite';
const { chromium } = createRequire( import.meta.url )( 'playwright' );
const server = await createServer( { root: process.cwd(), logLevel: 'error', server: { hmr: false, watch: null, port: 6100 + Math.floor( Math.random() * 300 ) } } );
await server.listen();
const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist' ] } );
const page = await browser.newPage( { viewport: { width: 960, height: 540 } } );
page.on( 'pageerror', ( e ) => console.log( 'pageerror', e.message ) );
await page.goto( server.resolvedUrls.local[ 0 ] + '?ui=0&capture=960x540&t=12:00&skip=render,compile,lut' );
await page.waitForFunction( () => window.__app && window.__app.frameCount > 0, null, { timeout: 300000 } );
const pts = JSON.parse( process.argv[ 2 ] );
const res = await page.evaluate( async ( pts ) => {
	const THREE = await import( '/node_modules/.vite/deps/three_webgpu.js' ).catch( () => null );
	const a = window.__app; const cam = a.camera; a.scene.updateMatrixWorld( true ); cam.updateMatrixWorld( true ); cam.updateProjectionMatrix();
	const R = new ( THREE ? THREE.Raycaster : a.camera.constructor )();
	const out = [];
	for ( const [ x, y ] of pts ) {
		R.setFromCamera( { x: x / 960 * 2 - 1, y: - ( y / 540 * 2 - 1 ) }, cam );
		const hits = R.intersectObjects( a.scene.children, true ).filter( h => h.object.visible && ! /Sky|Ocean|Petals|Bougainvillea/.test( h.object.name ) ).slice( 0, 2 );
		out.push( [ x, y, hits.map( h => `${h.object.name || h.object.type}/${h.object.parent?.name}#${h.instanceId ?? ''} d=${h.distance.toFixed( 1 )} p=${h.point.x.toFixed( 1 )},${h.point.y.toFixed( 1 )},${h.point.z.toFixed( 1 )}` ).join( ' | ' ) ] );
	}
	return out;
}, pts );
for ( const r of res ) console.log( r.join( '  ' ) );
await browser.close(); await server.close();
