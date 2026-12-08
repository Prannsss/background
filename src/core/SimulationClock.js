/**
 * Centralised simulation clock — the single source of truth for every
 * environmental system (sun, moon, sky, lights, ocean, petals...).
 *
 * Two independent timelines are produced:
 *
 *  - `cyclePhase` (0..1): normalised time of day. 0 = midnight, 0.25 = 06:00,
 *    0.5 = noon, 0.75 = 18:00. It is computed *analytically* from an anchor:
 *
 *        phase = anchorPhase + (now - anchorReal) / cycleDuration
 *
 *    so it never accumulates frame-time error and does not depend on FPS:
 *    at 1x a full cycle takes exactly `cycleDuration` (300 s) of wall-clock
 *    time. Changing the speed re-anchors at the current phase, so the
 *    simulated time of day is preserved.
 *
 *  - `animTime` (seconds): real time used by waves, wind, petals, boats.
 *    It advances with real time but stops when the whole animation is paused.
 *
 * "Pause" freezes everything. "Cycle enabled = false" freezes only the time
 * of day (world stays alive: waves, wind, petals keep moving).
 *
 * The class allocates nothing after construction.
 */

export const DEFAULT_CYCLE_SECONDS = 300;

const TRANSITION_SECONDS = 2.5;

function wrap01( x ) {

	return x - Math.floor( x );

}

function easeInOutCubic( u ) {

	return u < 0.5 ? 4 * u * u * u : 1 - Math.pow( - 2 * u + 2, 3 ) * 0.5;

}

export class SimulationClock {

	constructor( startPhase = 0, cycleSeconds = DEFAULT_CYCLE_SECONDS ) {

		this.cycleSeconds = cycleSeconds;

		// analytic anchor (wall clock seconds, phase in cycles; may exceed 1 – we keep the integer part as day count)
		this.anchorReal = 0;
		this.anchorPhase = startPhase;

		this.paused = false; // freezes everything
		this.cycleEnabled = true; // freezes only time of day when false

		// outputs (read by the rest of the app every frame)
		this.realNow = 0; // seconds
		this.cyclePhase = wrap01( startPhase ); // 0..1
		this.cycleCount = Math.floor( startPhase ); // completed days (moon phase progression)
		this.totalPhase = startPhase; // continuous (cycleCount + cyclePhase)
		this.animTime = 0; // seconds
		this.dt = 0; // animation delta (s), 0 when paused
		this.rawDt = 0;

		// smooth manual time transition
		this.transitionActive = false;
		this.transitionStartReal = 0;
		this.transitionFrom = 0;
		this.transitionDelta = 0;

		this._started = false;

	}

	/** True when the time of day is currently advancing on its own. */
	get cycleRunning() {

		return ! this.paused && this.cycleEnabled;

	}

	_rate() {

		return this.cycleRunning ? 1 / this.cycleSeconds : 0;

	}

	/** Continuous phase (days) at wall-clock time t, ignoring transitions. */
	_phaseAt( t ) {

		return this.anchorPhase + ( t - this.anchorReal ) * this._rate();

	}

	/** Re-anchor at the current instant so rate changes preserve the phase. */
	_reanchor( t ) {

		this.anchorPhase = this._phaseAt( t );
		this.anchorReal = t;

	}

	/**
	 * Advance the clock. `nowSeconds` is a monotonic wall clock (performance.now()/1000).
	 */
	update( nowSeconds ) {

		if ( this._started === false ) {

			this._started = true;
			this.anchorReal = nowSeconds;
			this.realNow = nowSeconds;

		}

		const raw = nowSeconds - this.realNow;
		this.realNow = nowSeconds;
		this.rawDt = raw;

		// animation time: clamp large gaps (tab switch) so particles do not explode
		const dt = this.paused ? 0 : Math.min( Math.max( raw, 0 ), 0.1 );
		this.dt = dt;
		this.animTime += dt;

		let total;

		if ( this.transitionActive ) {

			const u = ( nowSeconds - this.transitionStartReal ) / TRANSITION_SECONDS;

			if ( u >= 1 ) {

				this.transitionActive = false;
				this.anchorPhase = this.transitionFrom + this.transitionDelta;
				this.anchorReal = nowSeconds;
				total = this.anchorPhase;

			} else {

				total = this.transitionFrom + this.transitionDelta * easeInOutCubic( u );

			}

		} else {

			total = this._phaseAt( nowSeconds );

		}

		this.totalPhase = total;
		this.cycleCount = Math.floor( total );
		this.cyclePhase = total - this.cycleCount;

	}

	/** Change the full-cycle duration (seconds) keeping the current time of day. */
	setCycleSeconds( seconds ) {

		this._reanchor( this.realNow );
		this.cycleSeconds = seconds;

	}

	setPaused( paused ) {

		if ( paused === this.paused ) return;
		this._reanchor( this.realNow );
		this.paused = paused;

	}

	setCycleEnabled( enabled ) {

		if ( enabled === this.cycleEnabled ) return;
		this._reanchor( this.realNow );
		this.cycleEnabled = enabled;

	}

	/**
	 * Smoothly move to a given time of day (phase 0..1) along the shortest path.
	 */
	transitionTo( targetPhase ) {

		const from = this.transitionActive ? this.totalPhase : this._phaseAt( this.realNow );
		let delta = wrap01( targetPhase ) - wrap01( from );
		if ( delta > 0.5 ) delta -= 1;
		if ( delta < - 0.5 ) delta += 1;

		this.transitionFrom = from;
		this.transitionDelta = delta;
		this.transitionStartReal = this.realNow;
		this.transitionActive = true;

	}

	/** Instantly jump (used by tests / URL parameters). */
	jumpTo( targetPhase ) {

		this.transitionActive = false;
		this.anchorPhase = Math.floor( this.totalPhase ) + wrap01( targetPhase );
		this.anchorReal = this.realNow;
		this.update( this.realNow );

	}

	/** Simulated local hours (0..24). */
	get hours() {

		return this.cyclePhase * 24;

	}

}
