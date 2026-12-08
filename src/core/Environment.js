import { ATMO, transmittance, skyRadiance } from './AtmosphereModel.js';

/**
 * Derives the complete lighting state of the environment from the
 * celestial state, once per frame, with zero allocations:
 *  - sun / moon direct light colour (attenuated by the atmosphere)
 *  - sky radiance at the zenith and four horizon directions -> ambient
 *  - ground bounce
 *  - exposure (deterministic, function of illuminance – no histogram)
 *  - artificial lighting level, star visibility
 */

const DEG = Math.PI / 180;

// four horizon probe directions at 10° elevation, scene frame: right, left, back, forward
const PROBE_EL = 10 * DEG;
const PC = Math.cos( PROBE_EL ), PS = Math.sin( PROBE_EL );
const PROBES = [
	Float64Array.of( PC, PS, 0 ), Float64Array.of( - PC, PS, 0 ), Float64Array.of( 0, PS, PC ), Float64Array.of( 0, PS, - PC )
];

const PHASES = [
	// [start hour, label]
	[ 0.0, 'Midnight' ], [ 0.75, 'Late night' ], [ 4.25, 'Pre-dawn' ], [ 5.5, 'Sunrise' ],
	[ 7.0, 'Morning' ], [ 11.0, 'Midday' ], [ 13.5, 'Afternoon' ], [ 16.5, 'Golden hour' ],
	[ 17.6, 'Sunset' ], [ 18.5, 'Twilight' ], [ 20.25, 'Night' ], [ 23.25, 'Midnight' ]
];

const PHASE_START = Float64Array.from( PHASES, ( p ) => p[ 0 ] );
const ZENITH = Float64Array.of( 0, 1, 0 );

export class EnvironmentState {

	constructor() {

		this.sunColor = new Float64Array( 3 ); // directional irradiance
		this.moonColor = new Float64Array( 3 );
		this.sunTransmittance = new Float64Array( 3 );
		this.moonTransmittance = new Float64Array( 3 );
		this.zenith = new Float64Array( 3 ); // radiance
		this.horizon = new Float64Array( 12 ); // 4 probes * rgb radiance
		this.skyIrradiance = new Float64Array( 3 ); // on an upward surface
		this.groundBounce = new Float64Array( 3 );
		this.exposure = 1;
		this.nightLights = 0; // artificial lighting 0..1
		this.starVisibility = 0;
		this.sunDiskVisibility = 0;
		this.moonDiskVisibility = 0;
		this.phaseIndex = 0;
		this.phaseLabel = PHASES[ 0 ][ 1 ];
		this._tmp = new Float64Array( 3 );
		this._sunLight = new Float64Array( 4 ); // direction + illuminance
		this._moonLight = new Float64Array( 4 );
		this._smoothedExposure = - 1;

	}

	update( cel, clock ) {

		const hours = clock.cyclePhase * 24;

		const s = cel.sunV, m = cel.moonV; // Float64Array xyz (scene frame)
		const Es = ATMO.sunIlluminance;
		const Em = Es * ATMO.moonIlluminanceScale * ( 0.15 + 0.85 * cel.moonIllumination );
		const sl = this._sunLight, ml = this._moonLight;
		sl[ 0 ] = s[ 0 ]; sl[ 1 ] = s[ 1 ]; sl[ 2 ] = s[ 2 ]; sl[ 3 ] = Es;
		ml[ 0 ] = m[ 0 ]; ml[ 1 ] = m[ 1 ]; ml[ 2 ] = m[ 2 ]; ml[ 3 ] = Em;

		// --- direct light (transmittance includes the earth shadow)
		transmittance( s, this.sunTransmittance );
		transmittance( m, this.moonTransmittance );

		// fraction of the solar disc above the (sea) horizon – 0.27° radius, horizon dip 0.49°
		const dipLo = ( - 0.49 - 0.3 ) * DEG, dipW = 0.6 * DEG;
		let u = Math.min( 1, Math.max( 0, ( cel.sunElevation - dipLo ) / dipW ) );
		const sunAbove = u * u * ( 3 - 2 * u );
		u = Math.min( 1, Math.max( 0, ( cel.moonElevation - dipLo ) / dipW ) );
		const moonAbove = u * u * ( 3 - 2 * u );
		this.sunDiskVisibility = sunAbove;
		this.moonDiskVisibility = moonAbove;

		for ( let c = 0; c < 3; c ++ ) {

			this.sunColor[ c ] = Es * this.sunTransmittance[ c ] * sunAbove;
			this.moonColor[ c ] = Em * this.moonTransmittance[ c ] * moonAbove;

		}

		// slight Purkinje shift: moonlight reads cooler to the eye
		this.moonColor[ 0 ] *= 0.78; this.moonColor[ 1 ] *= 0.92; this.moonColor[ 2 ] *= 1.15;

		// --- sky radiance probes
		const moonUp = m[ 1 ] > - 0.2;
		const z = this.zenith;
		z[ 0 ] = z[ 1 ] = z[ 2 ] = 0;
		skyRadiance( ZENITH, sl, z );
		if ( moonUp ) skyRadiance( ZENITH, ml, z );

		const h = this.horizon;

		for ( let i = 0; i < 4; i ++ ) {

			const t = this._tmp;
			t[ 0 ] = t[ 1 ] = t[ 2 ] = 0;
			const p = PROBES[ i ];
			skyRadiance( p, sl, t );
			if ( moonUp ) skyRadiance( p, ml, t );
			h[ i * 3 ] = t[ 0 ]; h[ i * 3 + 1 ] = t[ 1 ]; h[ i * 3 + 2 ] = t[ 2 ];

		}

		// night airglow / light pollution floor so the scene never goes pitch black
		const airglowR = 0.0016, airglowG = 0.0026, airglowB = 0.0052;
		z[ 0 ] += airglowR; z[ 1 ] += airglowG; z[ 2 ] += airglowB;

		for ( let i = 0; i < 4; i ++ ) {

			h[ i * 3 ] += airglowR * 1.3; h[ i * 3 + 1 ] += airglowG * 1.3; h[ i * 3 + 2 ] += airglowB * 1.2;

		}

		// irradiance on an upward-facing surface (cosine-weighted hemisphere approx.)
		for ( let c = 0; c < 3; c ++ ) {

			const hAvg = 0.25 * ( h[ c ] + h[ 3 + c ] + h[ 6 + c ] + h[ 9 + c ] );
			this.skyIrradiance[ c ] = Math.PI * ( 0.45 * z[ c ] + 0.55 * hAvg );

		}

		// bounce light from sunlit whitewash, rock and sea (albedo ~0.35 average)
		const sunY = Math.max( s[ 1 ], 0 ), moonY = Math.max( m[ 1 ], 0 );

		for ( let c = 0; c < 3; c ++ ) {

			const groundIrr = this.sunColor[ c ] * sunY + this.moonColor[ c ] * moonY + this.skyIrradiance[ c ];
			this.groundBounce[ c ] = groundIrr * 0.32 / Math.PI;

		}

		// --- artificial light schedule (dusk ~18:10 → dawn ~05:50, coordinated with the sun)
		const elev = cel.sunElevation / DEG;
		u = Math.min( 1, Math.max( 0, ( elev - 3 ) / - 10 ) );
		this.nightLights = u * u * ( 3 - 2 * u );

		// stars fade in during nautical twilight
		u = Math.min( 1, Math.max( 0, ( elev + 5 ) / - 10 ) );
		this.starVisibility = u * u * ( 3 - 2 * u );

		// --- exposure from a scene illuminance estimate (photographic auto-exposure, deterministic)
		const sc = this.sunColor, mc = this.moonColor, si = this.skyIrradiance;
		const Ysun = ( 0.2126 * sc[ 0 ] + 0.7152 * sc[ 1 ] + 0.0722 * sc[ 2 ] ) * ( 0.25 + 0.75 * sunY );
		const Ymoon = ( 0.2126 * mc[ 0 ] + 0.7152 * mc[ 1 ] + 0.0722 * mc[ 2 ] ) * ( 0.25 + 0.75 * moonY );
		const Ysky = 0.2126 * si[ 0 ] + 0.7152 * si[ 1 ] + 0.0722 * si[ 2 ];
		const Y = Ysun + Ymoon + Ysky + 0.004 + this.nightLights * 0.004;
		// partial adaptation (exponent < 1) keeps nights darker than days, like the eye / a camera
		const target = Math.min( 40, Math.max( 0.35, 1.35 / Math.pow( Y / 8, 0.78 ) ) );
		this.exposure = target;

		// --- phase label
		let idx = 0;

		for ( let i = 0; i < PHASE_START.length; i ++ ) {

			if ( hours >= PHASE_START[ i ] ) idx = i;

		}

		this.phaseIndex = idx;
		this.phaseLabel = PHASES[ idx ][ 1 ];

		return this;

	}

}

export const PHASE_LABELS = PHASES.map( ( p ) => p[ 1 ] );
