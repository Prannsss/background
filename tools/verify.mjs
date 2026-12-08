// Automated verification.
//   node tools/verify.mjs            -> analytic tests (Node) + browser tests (WebGPU backend, allocation audit)
//   node tools/verify.mjs --node     -> analytic tests only
//
// A. Simulation clock: 24 h == exactly `cycleSeconds` of wall clock, FPS independence,
//    speed change / pause / cycle-freeze / smooth transition semantics.
// B. Celestial: sunrise 06:00 E, noon S at 90°-latitude, sunset 18:00 W, moonrise delay, synodic month.
// C. Browser (headless Chromium + WebGPU): backend is WebGPU (no WebGL fallback), and the
//    application-owned per-frame code path allocates 0 bytes (V8 sampling heap profiler,
//    including objects already collected by minor/major GC).
import { createRequire } from 'node:module';
import { SimulationClock } from '../src/core/SimulationClock.js';
import { CelestialState, LATITUDE, CAMERA_HEADING } from '../src/core/Celestial.js';

let failures = 0;
const results = [];
function check( name, ok, detail = '' ) {

	results.push( ( ok ? 'PASS ' : 'FAIL ' ) + name + ( detail ? '  — ' + detail : '' ) );
	if ( ! ok ) failures ++;

}

const near = ( a, b, eps ) => Math.abs( a - b ) <= eps;
const fmtH = ( h ) => String( Math.floor( h ) ).padStart( 2, '0' ) + ':' + String( Math.round( ( h % 1 ) * 60 ) ).padStart( 2, '0' );

// ------------------------------------------------------------------ A. clock
{

	const T0 = 1000;
	const c = new SimulationClock( 0, 300 );
	c.update( T0 );
	const expected = [ [ 0, 0 ], [ 75, 6 ], [ 150, 12 ], [ 225, 18 ], [ 300, 0 ], [ 375, 6 ] ];
	let ok = true, detail = [];
	for ( const [ s, h ] of expected ) {

		c.update( T0 + s );
		const hh = c.hours;
		if ( ! near( hh, h, 1e-9 ) ) ok = false;
		detail.push( `${s}s→${fmtH( hh )}` );

	}

	check( 'Cycle: 24 h in exactly 300 s (00:00/06:00/12:00/18:00 at 0/75/150/225 s)', ok, detail.join( ' ' ) );
	check( 'Cycle: day counter increments after 300 s', c.cycleCount === 1, `cycleCount=${c.cycleCount}` );

	// FPS independence: 30 fps, 144 fps and an irregular frame pacing give the same phase
	const run = ( stepFn ) => {

		const k = new SimulationClock( 0.3, 300 );
		let t = 50; k.update( t );
		while ( t < 50 + 123.456 ) {

			t = Math.min( 50 + 123.456, t + stepFn() );
			k.update( t );

		}

		return k.totalPhase;

	};

	let seed = 7;
	const rnd = () => ( ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647 );
	const p30 = run( () => 1 / 30 ), p144 = run( () => 1 / 144 ), pJit = run( () => 0.002 + rnd() * 0.25 );
	check( 'Cycle: FPS independent (30 fps vs 144 fps vs jittered 4–250 ms)', near( p30, p144, 1e-12 ) && near( p30, pJit, 1e-12 ),
		`Δ=${Math.max( Math.abs( p30 - p144 ), Math.abs( p30 - pJit ) ).toExponential( 1 )} days` );

	// speed change preserves the time of day, then runs at the new rate
	const s = new SimulationClock( 0.5, 300 ); s.update( 0 ); s.update( 30 );
	const before = s.totalPhase; s.setCycleSeconds( 60 ); s.update( 30 );
	const kept = near( s.totalPhase, before, 1e-12 );
	s.update( 45 );
	check( 'Speed change keeps current time, new rate applies (5 min → 1 min)', kept && near( s.totalPhase - before, 0.25, 1e-12 ), `+15 s at 1 min/day → +${( ( s.totalPhase - before ) * 24 ).toFixed( 3 )} h` );

	// pause freezes phase and animation time
	const p = new SimulationClock( 0.2, 300 ); p.update( 0 ); p.update( 10 );
	const ph = p.totalPhase, at = p.animTime;
	p.setPaused( true ); p.update( 10 ); p.update( 40 ); p.update( 70 );
	const frozen = near( p.totalPhase, ph, 1e-12 ) && p.animTime === at && p.dt === 0;
	p.setPaused( false ); p.update( 70 ); p.update( 100 );
	check( 'Pause freezes everything; resume continues without a jump', frozen && near( p.totalPhase - ph, 30 / 300, 1e-12 ) );

	// cycle off: time of day frozen, world animation continues
	const f = new SimulationClock( 0.2, 300 ); f.update( 0 ); f.update( 10 );
	const fp = f.totalPhase, fa = f.animTime;
	f.setCycleEnabled( false );
	for ( let t = 10; t <= 20; t += 0.05 ) f.update( t );
	check( 'Cycle off freezes time of day only (waves/wind keep animating)', near( f.totalPhase, fp, 1e-12 ) && f.animTime > fa + 9.9 );

	// smooth manual transition (shortest path, eased, ends exactly at target)
	const m = new SimulationClock( 0.5, 300 ); m.setCycleEnabled( false ); m.update( 0 );
	m.transitionTo( 0.75 );
	let monotonic = true, last = m.cyclePhase;
	for ( let t = 0; t <= 3; t += 1 / 60 ) {

		m.update( t );
		if ( m.cyclePhase < last - 1e-12 ) monotonic = false;
		last = m.cyclePhase;

	}

	check( 'Manual time selection: smooth monotonic transition 12:00 → 18:00 in 2.5 s', monotonic && near( m.cyclePhase, 0.75, 1e-9 ) );
	const w = new SimulationClock( 23 / 24, 300 ); w.setCycleEnabled( false ); w.update( 0 ); w.transitionTo( 1 / 24 );
	let maxStep = 0, prev = w.totalPhase;
	for ( let t = 0; t <= 3; t += 1 / 60 ) {

		w.update( t ); maxStep = Math.max( maxStep, Math.abs( w.totalPhase - prev ) ); prev = w.totalPhase;

	}

	check( 'Manual transition takes the shortest path across midnight (23:00 → 01:00)', near( w.cyclePhase, 1 / 24, 1e-9 ) && maxStep < 0.01, `max step ${( maxStep * 1440 ).toFixed( 2 )} min/frame` );

}

// ------------------------------------------------------------------ B. celestial
{

	const cel = new CelestialState();
	const bearing = ( d ) => ( ( CAMERA_HEADING * 180 / Math.PI + Math.atan2( d[ 0 ], - d[ 2 ] ) * 180 / Math.PI ) % 360 + 360 ) % 360;
	const crossings = ( dayStart, key ) => {

		const out = [];
		let prev = null;
		for ( let i = 0; i <= 1440 * 4; i ++ ) {

			const tp = dayStart + i / ( 1440 * 4 );
			cel.update( { totalPhase: tp } );
			const e = cel[ key ];
			if ( prev !== null && Math.sign( e ) !== Math.sign( prev.e ) ) out.push( { t: tp, rising: e > 0, b: bearing( key === 'sunElevation' ? cel.sunV : cel.moonV ) } );
			prev = { e };

		}

		return out;

	};

	const sun = crossings( 0, 'sunElevation' );
	const rise = sun.find( ( c ) => c.rising ), set = sun.find( ( c ) => ! c.rising );
	check( 'Sunrise at 06:00, due east', rise && near( rise.t * 24, 6, 0.02 ) && near( rise.b, 90, 1 ), rise && `${fmtH( rise.t * 24 )} az ${rise.b.toFixed( 1 )}°` );
	check( 'Sunset at 18:00, due west', set && near( set.t * 24, 18, 0.02 ) && near( set.b, 270, 1 ), set && `${fmtH( set.t * 24 )} az ${set.b.toFixed( 1 )}°` );
	cel.update( { totalPhase: 0.5 } );
	const noonEl = cel.sunElevation * 180 / Math.PI;
	check( 'Solar noon: due south at 90° − latitude', near( noonEl, 90 - LATITUDE * 180 / Math.PI, 0.05 ) && near( bearing( cel.sunV ), 180, 0.5 ), `elev ${noonEl.toFixed( 2 )}° az ${bearing( cel.sunV ).toFixed( 1 )}°` );
	cel.update( { totalPhase: 0 } );
	check( 'Midnight: sun below the horizon (night)', cel.sunElevation < - 0.5 );

	// moon: rises ~50 min later each day, synodic month ~29.5 days
	const rises = [];
	for ( let d = 0; d < 30; d ++ ) {

		const r = crossings( d, 'moonElevation' ).find( ( c ) => c.rising );
		if ( r ) rises.push( r.t );

	}

	let sumDelay = 0, n = 0;
	for ( let i = 1; i < rises.length; i ++ ) {

		const dd = ( rises[ i ] - rises[ i - 1 ] - 1 ) * 1440;
		if ( dd > 20 && dd < 90 ) { sumDelay += dd; n ++; }

	}

	const meanDelay = sumDelay / Math.max( n, 1 );
	check( 'Moonrise retards ≈ 50 min per day', meanDelay > 35 && meanDelay < 65, `${meanDelay.toFixed( 1 )} min/day over ${n} days` );
	let full = - 1, firstNew = - 1;
	for ( let d = 0; d < 60; d += 0.01 ) {

		cel.update( { totalPhase: d } );
		if ( full < 0 && cel.moonIllumination > 0.9999 ) full = d;
		if ( full >= 0 && cel.moonIllumination < 1e-4 ) { firstNew = d; break; }

	}

	check( 'Moon phases: full → new in half a synodic month (≈14.8 days)', firstNew > 0 && near( firstNew - full, 14.77, 0.3 ), `${( firstNew - full ).toFixed( 2 )} days` );

}

// ------------------------------------------------------------------ C. browser
if ( ! process.argv.includes( '--node' ) ) {

	const { createServer } = await import( 'vite' );
	const { chromium } = createRequire( import.meta.url )( 'playwright' );
	const server = await createServer( { root: process.cwd(), logLevel: 'error', server: { hmr: false, watch: null, port: 5800 + Math.floor( Math.random() * 300 ) } } );
	await server.listen();
	const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--disable-gpu-watchdog' ] } );
	try {

		const page = await browser.newPage( { viewport: { width: 640, height: 360 } } );
		const errs = [];
		page.on( 'pageerror', ( e ) => errs.push( e.message ) );
		await page.goto( server.resolvedUrls.local[ 0 ] + '?capture=320x180&t=12:00&skip=render,compile,lut' );
		await page.waitForFunction( () => ( window.__app && window.__app.frameCount > 0 ) || ! document.getElementById( 'unsupported' ).hidden, null, { timeout: 1200000, polling: 500 } );
		const info = await page.evaluate( () => {

			const a = window.__app;
			return a ? { webgpu: a.renderer.backend.isWebGPUBackend === true, name: a.renderer.backend.constructor.name, coord: a.renderer.coordinateSystem } : { webgpu: false, unsupported: document.querySelector( '#unsupported .reason' )?.textContent };

		} );
		check( 'Renderer backend is WebGPU (no WebGL fallback)', info.webgpu, JSON.stringify( info ) );
		check( 'No uncaught page errors during init + first frame', errs.length === 0, errs.slice( 0, 2 ).join( ' | ' ) );

		// allocation audit of the application-owned per-frame path:
		// clock + celestial + environment + uniforms + lights + every system's update + HUD/stats.
		// GPU submissions (renderer.compute / render) are three.js internals and are stubbed out here.
		await page.evaluate( () => {

			document.getElementById( 'btn-stats' ).click(); // include the stats path
			window.__auditLoop = function __auditLoop( n ) {

				const a = window.__app;
				const r = a.renderer;
				const compute = r.compute;
				r.compute = function () {};
				let now = a.clock.realNow;
				for ( let i = 0; i < n; i ++ ) {

					now += 1 / 60;
					a.updateEnvironment( now );
					const s = a.systems;
					for ( let j = 0; j < s.length; j ++ ) s[ j ].update( a );
					a.onFrame( a );

				}

				r.compute = compute;

			};

			window.__auditLoop( 20000 ); // warm-up: let V8 tier up to its optimizing compiler (≈5.5 min of frames)

		} );
		const cdp = await page.context().newCDPSession( page );
		await cdp.send( 'HeapProfiler.enable' );
		// Two sampling windows of different length: a recurring per-frame allocation grows
		// with the frame count, a one-off event (lazy IC / feedback allocation) does not.
		const measure = async ( n ) => {

			await cdp.send( 'HeapProfiler.collectGarbage' );
			await cdp.send( 'HeapProfiler.startSampling', { samplingInterval: 16, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true } );
			await page.evaluate( ( k ) => window.__auditLoop( k ), n );
			const { profile } = await cdp.send( 'HeapProfiler.stopSampling' );
			let bytes = 0;
			const sites = new Map();
			const walk = ( node, inLoop ) => {

				const isHarness = node.callFrame.functionName === '__auditLoop';
				const here = inLoop || isHarness;
				// the harness's own frame is excluded (it boxes its synthetic timestamp argument;
				// the real loop receives requestAnimationFrame's timestamp object)
				if ( here && ! isHarness && node.selfSize > 0 ) {

					bytes += node.selfSize;
					const k = node.callFrame.functionName + ' ' + node.callFrame.url.replace( /^.*\/src\//, 'src/' ).split( '?' )[ 0 ] + ':' + ( node.callFrame.lineNumber + 1 );
					sites.set( k, ( sites.get( k ) || 0 ) + node.selfSize );

				}

				for ( const c of node.children ) walk( c, here );

			};

			walk( profile.head, false );
			return { bytes, sites };

		};

		const A = await measure( 2000 ), B = await measure( 10000 );
		const rate = Math.max( 0, B.bytes - A.bytes ) / 8000;
		const top = [ ...B.sites.entries() ].sort( ( a, b ) => b[ 1 ] - a[ 1 ] ).slice( 0, 4 ).map( ( [ k, v ] ) => `${k} ${v} B` );
		check( 'Zero recurring allocation: app per-frame path (2 000 vs 10 000 frames)', B.bytes <= A.bytes + 256,
			`${A.bytes} B over 2 000 frames, ${B.bytes} B over 10 000 frames → ${rate.toFixed( 3 )} B/frame recurring` + ( top.length ? '; sites: ' + top.join( '; ' ) : '' ) );

	} finally {

		await browser.close();
		await server.close();

	}

}

console.log( results.join( '\n' ) );
console.log( failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed.' );
process.exit( failures ? 1 : 0 );
