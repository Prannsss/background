import { ATMO, transmittance, skyRadiance, smoothstep } from './AtmosphereModel.js';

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
	[ PC, PS, 0 ], [ - PC, PS, 0 ], [ 0, PS, PC ], [ 0, PS, - PC ]
];

const PHASES = [
	// [start hour, label]
	[ 0.0, 'Midnight' ], [ 0.75, 'Late night' ], [ 4.25, 'Pre-dawn' ], [ 5.5, 'Sunrise' ],
	[ 7.0, 'Morning' ], [ 11.0, 'Midday' ], [ 13.5, 'Afternoon' ], [ 16.5, 'Golden hour' ],
	[ 17.6, 'Sunset' ], [ 18.5, 'Twilight' ], [ 20.25, 'Night' ], [ 23.25, 'Midnight' ]
];

function lum( r, g, b ) {

	return 0.2126 * r + 0.7152 * g + 0.0722 * b;

}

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
		this._smoothedExposure = - 1;

	}

	update( cel, hours ) {

		const s = cel.sunDir, m = cel.moonDir;
		const Es = ATMO.sunIlluminance;
		const Em = Es * ATMO.moonIlluminanceScale * ( 0.15 + 0.85 * cel.moonIllumination );

		// --- direct light (transmittance includes the earth shadow)
		transmittance( s.x, s.y, s.z, this.sunTransmittance );
		transmittance( m.x, m.y, m.z, this.moonTransmittance );

		// fraction of the solar disc above the (sea) horizon – 0.27° radius, horizon dip 0.49°
		const dip = - 0.49 * DEG;
		const sunAbove = smoothstep( dip - 0.3 * DEG, dip + 0.3 * DEG, cel.sunElevation );
		const moonAbove = smoothstep( dip - 0.3 * DEG, dip + 0.3 * DEG, cel.moonElevation );
		this.sunDiskVisibility = sunAbove;
		this.moonDiskVisibility = moonAbove;

		for ( let c = 0; c < 3; c ++ ) {

			this.sunColor[ c ] = Es * this.sunTransmittance[ c ] * sunAbove;
			this.moonColor[ c ] = Em * this.moonTransmittance[ c ] * moonAbove;

		}

		// slight Purkinje shift: moonlight reads cooler to the eye
		this.moonColor[ 0 ] *= 0.78; this.moonColor[ 1 ] *= 0.92; this.moonColor[ 2 ] *= 1.15;

		// --- sky radiance probes
		const z = this.zenith;
		z[ 0 ] = z[ 1 ] = z[ 2 ] = 0;
		skyRadiance( 0, 1, 0, s.x, s.y, s.z, Es, z );
		if ( m.y > - 0.2 ) skyRadiance( 0, 1, 0, m.x, m.y, m.z, Em, z );

		const h = this.horizon;

		for ( let i = 0; i < 4; i ++ ) {

			const t = this._tmp;
			t[ 0 ] = t[ 1 ] = t[ 2 ] = 0;
			const p = PROBES[ i ];
			skyRadiance( p[ 0 ], p[ 1 ], p[ 2 ], s.x, s.y, s.z, Es, t );
			if ( m.y > - 0.2 ) skyRadiance( p[ 0 ], p[ 1 ], p[ 2 ], m.x, m.y, m.z, Em, t );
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
		const sunY = Math.max( s.y, 0 ), moonY = Math.max( m.y, 0 );

		for ( let c = 0; c < 3; c ++ ) {

			const groundIrr = this.sunColor[ c ] * sunY + this.moonColor[ c ] * moonY + this.skyIrradiance[ c ];
			this.groundBounce[ c ] = groundIrr * 0.32 / Math.PI;

		}

		// --- artificial light schedule (dusk ~18:10 → dawn ~05:50, coordinated with the sun)
		const elev = cel.sunElevation / DEG;
		this.nightLights = smoothstep( 3, - 7, elev );

		// stars fade in during nautical twilight
		this.starVisibility = smoothstep( - 5, - 15, elev );

		// --- exposure from a scene illuminance estimate (photographic auto-exposure, deterministic)
		const Ysun = lum( this.sunColor[ 0 ], this.sunColor[ 1 ], this.sunColor[ 2 ] ) * ( 0.25 + 0.75 * sunY );
		const Ymoon = lum( this.moonColor[ 0 ], this.moonColor[ 1 ], this.moonColor[ 2 ] ) * ( 0.25 + 0.75 * moonY );
		const Ysky = lum( this.skyIrradiance[ 0 ], this.skyIrradiance[ 1 ], this.skyIrradiance[ 2 ] );
		const Y = Ysun + Ymoon + Ysky + 0.004 + this.nightLights * 0.004;
		// partial adaptation (exponent < 1) keeps nights darker than days, like the eye / a camera
		const target = Math.min( 40, Math.max( 0.35, 1.35 / Math.pow( Y / 8, 0.78 ) ) );
		this.exposure = target;

		// --- phase label
		let idx = 0;

		for ( let i = 0; i < PHASES.length; i ++ ) {

			if ( hours >= PHASES[ i ][ 0 ] ) idx = i;

		}

		this.phaseIndex = idx;
		this.phaseLabel = PHASES[ idx ][ 1 ];

		return this;

	}

}

export const PHASE_LABELS = PHASES.map( ( p ) => p[ 1 ] );
