/**
 * HUD + control panel.
 *
 * Per-frame work (onFrame) is allocation-free: every string the HUD can show
 * is precomputed at start-up (1440 "HH:MM" labels, number tables for the
 * stats), and DOM text is only touched when the displayed value changes.
 */

const SPEEDS = [ 60, 180, 300, 600, 1200, 86400 ];

const TIME_STR = new Array( 1440 );
for ( let m = 0; m < 1440; m ++ ) TIME_STR[ m ] = String( Math.floor( m / 60 ) ).padStart( 2, '0' ) + ':' + String( m % 60 ).padStart( 2, '0' );

const INT_STR = new Array( 10000 );
for ( let i = 0; i < 10000; i ++ ) INT_STR[ i ] = String( i );

const TENTH_STR = new Array( 2000 ); // 0.0 .. 199.9
for ( let i = 0; i < 2000; i ++ ) TENTH_STR[ i ] = ( i / 10 ).toFixed( 1 );

const SIGNED_STR = new Array( 181 ); // -90 .. 90
for ( let i = 0; i <= 180; i ++ ) SIGNED_STR[ i ] = ( i - 90 > 0 ? '+' : '' ) + String( i - 90 ) + '°';

function intStr( v ) {

	v = Math.round( v );
	return v < 0 ? '0' : v < 10000 ? INT_STR[ v ] : '9999+';

}

function tenthStr( v ) {

	const i = Math.round( v * 10 );
	return i < 0 ? '0.0' : i < 2000 ? TENTH_STR[ i ] : '200+';

}

function kStr( v ) {

	return v < 10000 ? intStr( v ) : intStr( v / 1000 ) + 'k';

}

export class UI {

	constructor( app, adapterInfo ) {

		this.app = app;
		this.hud = document.getElementById( 'hud' );
		this.timeEl = document.getElementById( 'hud-time' );
		this.phaseEl = document.getElementById( 'hud-phase' );
		this.btnPause = document.getElementById( 'btn-pause' );
		this.btnCycle = document.getElementById( 'btn-cycle' );
		this.btnAtmo = document.getElementById( 'btn-atmo' );
		this.btnStats = document.getElementById( 'btn-stats' );
		this.speed = document.getElementById( 'speed' );
		this.tod = document.getElementById( 'tod' );
		this.statsEl = document.getElementById( 'stats' );

		this.lastMinute = - 1;
		this.lastPhase = null;
		this.dragging = false;
		this.atmo = true;
		this.statsVisible = false;
		this.statsTimer = 0;
		this.fpsEMA = 60;
		this.msEMA = 16.7;

		this.hud.hidden = false;
		this.speed.value = String( this._nearestSpeed( app.clock.cycleSeconds ) );

		this._bind();
		this._buildStats( adapterInfo );
		this._syncButtons();

		app.onFrame = this.onFrame.bind( this );

	}

	_nearestSpeed( s ) {

		let best = SPEEDS[ 0 ];
		for ( const v of SPEEDS ) if ( Math.abs( v - s ) < Math.abs( best - s ) ) best = v;
		return best;

	}

	_bind() {

		const clock = this.app.clock;

		this.btnPause.addEventListener( 'click', () => this.togglePause() );
		this.btnCycle.addEventListener( 'click', () => this.toggleCycle() );
		this.btnAtmo.addEventListener( 'click', () => this.toggleAtmosphere() );
		this.btnStats.addEventListener( 'click', () => this.toggleStats() );

		this.speed.addEventListener( 'change', () => clock.setCycleSeconds( parseFloat( this.speed.value ) ) );

		// time slider: smooth (eased, shortest path) transition toward the chosen time
		const startDrag = () => {

			this.dragging = true;

		};

		const endDrag = () => {

			this.dragging = false;

		};

		this.tod.addEventListener( 'pointerdown', startDrag );
		this.tod.addEventListener( 'pointerup', endDrag );
		this.tod.addEventListener( 'pointercancel', endDrag );
		this.tod.addEventListener( 'input', () => clock.transitionTo( parseInt( this.tod.value, 10 ) / 1440 ) );
		this.tod.addEventListener( 'change', endDrag );

		for ( const b of document.querySelectorAll( '[data-t]' ) )
			b.addEventListener( 'click', () => clock.transitionTo( parseFloat( b.dataset.t ) / 24 ) );

		window.addEventListener( 'keydown', ( e ) => {

			if ( e.target && ( e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' ) && e.key !== ' ' ) return;
			switch ( e.key ) {

				case ' ': e.preventDefault(); this.togglePause(); break;
				case 'c': case 'C': this.toggleCycle(); break;
				case 'a': case 'A': this.toggleAtmosphere(); break;
				case 's': case 'S': this.toggleStats(); break;
				case 'h': case 'H': this.hud.hidden = ! this.hud.hidden; break;
				case 'ArrowRight': clock.transitionTo( clock.cyclePhase + 1 / 24 ); break;
				case 'ArrowLeft': clock.transitionTo( clock.cyclePhase - 1 / 24 ); break;
				default: {

					const n = parseInt( e.key, 10 );
					if ( n >= 1 && n <= SPEEDS.length ) {

						this.speed.value = String( SPEEDS[ n - 1 ] );
						clock.setCycleSeconds( SPEEDS[ n - 1 ] );

					}

				}

			}

		} );

	}

	togglePause() {

		this.app.clock.setPaused( ! this.app.clock.paused );
		this._syncButtons();

	}

	toggleCycle() {

		this.app.clock.setCycleEnabled( ! this.app.clock.cycleEnabled );
		this._syncButtons();

	}

	toggleAtmosphere() {

		this.atmo = ! this.atmo;
		this.app.setAtmosphereEnabled( this.atmo );
		this._syncButtons();

	}

	toggleStats() {

		this.statsVisible = ! this.statsVisible;
		this.statsEl.hidden = ! this.statsVisible;
		this._syncButtons();

	}

	_syncButtons() {

		const c = this.app.clock;
		this.btnPause.textContent = c.paused ? 'Resume' : 'Pause';
		this.btnPause.classList.toggle( 'active', c.paused );
		this.btnCycle.textContent = c.cycleEnabled ? 'Cycle on' : 'Cycle off';
		this.btnCycle.classList.toggle( 'active', ! c.cycleEnabled );
		this.btnAtmo.textContent = this.atmo ? 'Atmosphere on' : 'Atmosphere off';
		this.btnAtmo.classList.toggle( 'active', ! this.atmo );
		this.btnStats.classList.toggle( 'active', this.statsVisible );

	}

	_buildStats( info ) {

		const el = this.statsEl;
		el.textContent = '';
		const row = ( label ) => {

			const line = document.createElement( 'div' );
			const l = document.createElement( 'span' );
			l.className = 'k';
			l.textContent = label;
			const v = document.createElement( 'span' );
			v.className = 'v';
			line.append( l, v );
			el.append( line );
			return v;

		};

		const r = this.app.renderer;
		this.sFps = row( 'FPS' );
		this.sMs = row( 'Frame ms' );
		this.sCalls = row( 'Draw calls' );
		this.sTris = row( 'Triangles' );
		this.sCompute = row( 'Compute' );
		this.sTime = row( 'Sim time' );
		this.sDay = row( 'Day #' );
		this.sSun = row( 'Sun elev.' );
		this.sMoon = row( 'Moon illum.' );
		this.sExp = row( 'Exposure' );
		row( 'Backend' ).textContent = r.backend.isWebGPUBackend ? 'WebGPU' : 'unknown';
		row( 'Adapter' ).textContent = info ? ( [ info.vendor, info.architecture, info.description ].filter( Boolean ).join( ' ' ) || 'n/a' ) : 'n/a';
		this.sRes = row( 'Resolution' );
		this._last = { fps: - 1, ms: - 1, calls: - 1, tris: - 1, comp: - 1, min: - 1, day: - 1, sun: - 999, moon: - 1, exp: - 1, w: - 1, h: - 1 };

	}

	hide() {

		this.hud.hidden = true;
		this.statsEl.hidden = true;

	}

	onFrame( app ) {

		const clock = app.clock;
		const minute = Math.floor( clock.cyclePhase * 1440 ) % 1440;

		if ( minute !== this.lastMinute ) {

			this.lastMinute = minute;
			this.timeEl.textContent = TIME_STR[ minute ];
			if ( ! this.dragging ) this.tod.value = INT_STR[ minute ];

		}

		const label = app.env.phaseLabel;
		if ( label !== this.lastPhase ) {

			this.lastPhase = label;
			this.phaseEl.textContent = label;

		}

		// smoothed frame time from the real (unclamped) delta
		const raw = clock.rawDt;
		if ( raw > 0 && raw < 1 ) {

			this.msEMA += ( raw * 1000 - this.msEMA ) * 0.05;
			this.fpsEMA = 1000 / this.msEMA;

		}

		if ( ! this.statsVisible ) return;
		this.statsTimer += raw;
		if ( this.statsTimer < 0.25 ) return;
		this.statsTimer = 0;

		const L = this._last;
		const info = app.renderer.info;
		const fps = Math.round( this.fpsEMA );
		if ( fps !== L.fps ) { L.fps = fps; this.sFps.textContent = intStr( fps ); }
		const ms = Math.round( this.msEMA * 10 );
		if ( ms !== L.ms ) { L.ms = ms; this.sMs.textContent = tenthStr( this.msEMA ); }
		const calls = info.render.drawCalls;
		if ( calls !== L.calls ) { L.calls = calls; this.sCalls.textContent = intStr( calls ); }
		const tris = Math.round( info.render.triangles / 1000 ) * 1000;
		if ( tris !== L.tris ) { L.tris = tris; this.sTris.textContent = kStr( tris ); }
		const comp = info.compute.frameCalls;
		if ( comp !== L.comp ) { L.comp = comp; this.sCompute.textContent = intStr( comp ); }
		if ( minute !== L.min ) { L.min = minute; this.sTime.textContent = TIME_STR[ minute ]; }
		if ( clock.cycleCount !== L.day ) { L.day = clock.cycleCount; this.sDay.textContent = intStr( clock.cycleCount + 1 ); }
		const sun = Math.round( app.celestial.sunElevation * 180 / Math.PI );
		if ( sun !== L.sun ) { L.sun = sun; this.sSun.textContent = SIGNED_STR[ Math.max( 0, Math.min( 180, sun + 90 ) ) ]; }
		const moon = Math.round( app.celestial.moonIllumination * 100 );
		if ( moon !== L.moon ) { L.moon = moon; this.sMoon.textContent = intStr( moon ); }
		const ex = Math.round( app.env.exposure * 10 );
		if ( ex !== L.exp ) { L.exp = ex; this.sExp.textContent = tenthStr( app.env.exposure ); }
		const c = app.renderer.domElement;
		if ( c.width !== L.w || c.height !== L.h ) {

			L.w = c.width; L.h = c.height;
			this.sRes.textContent = intStr( c.width ) + ' × ' + intStr( c.height );

		}

	}

}
