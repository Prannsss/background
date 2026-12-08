/**
 * Celestial mechanics for the Santorini caldera (lat 36.42°N).
 *
 * Sun:
 *   The season is locked to the equinox (declination 0°, right ascension 0h),
 *   which makes the timeline match the brief exactly: sunrise 06:00, noon
 *   culmination 53.6°, sunset 18:00. The local hour angle is
 *   H = (hours - 12) * 15°, converted to horizontal coordinates with the
 *   standard equatorial -> alt/az transform.
 *
 * Moon:
 *   The moon has its own ecliptic longitude  λm = λsun + E  where the
 *   elongation E advances 12.19°/day (synodic month 29.53 days) and keeps
 *   advancing smoothly *during* each day. Ecliptic latitude follows the 5.14°
 *   inclined orbit. (λ, β) -> (RA, Dec) -> hour angle via local sidereal time
 *   (LST = H_sun + RA_sun). This produces genuine moonrise/moonset times that
 *   drift ~50 min later every simulated day and a phase that cycles through
 *   new / crescent / quarter / gibbous / full across successive cycles.
 *
 * Scene frame:
 *   The camera looks toward azimuth CAMERA_HEADING (west-north-west, across
 *   the caldera toward Nea Kameni). Scene axes: +X = right, +Y = up,
 *   -Z = camera forward.
 *
 * All functions write into preallocated objects – zero allocations per call.
 */

const DEG = Math.PI / 180;

export const LATITUDE = 36.42 * DEG;
export const CAMERA_HEADING = 285 * DEG; // azimuth (from north, clockwise) of the scene's -Z axis
const OBLIQUITY = 23.44 * DEG;
const MOON_INCLINATION = 5.14 * DEG;
const SYNODIC_RATE = ( 360 / 29.530589 ) * DEG; // elongation gain per day
const MOON_NODE = 40 * DEG; // longitude of ascending node (fixed for the scene)
export const INITIAL_ELONGATION = 150 * DEG; // waxing gibbous at first load

const sinLat = Math.sin( LATITUDE );
const cosLat = Math.cos( LATITUDE );

const fwdE = Math.sin( CAMERA_HEADING ), fwdN = Math.cos( CAMERA_HEADING );
const rightE = Math.sin( CAMERA_HEADING + Math.PI / 2 ), rightN = Math.cos( CAMERA_HEADING + Math.PI / 2 );

/** Convert an ENU (east, north, up) unit vector into scene coordinates. */
function enuToScene( e, n, u, out ) {

	out.x = e * rightE + n * rightN;
	out.y = u;
	out.z = - ( e * fwdE + n * fwdN );
	return out;

}

/**
 * Hour angle H and declination dec -> ENU unit vector -> scene vector.
 */
function equatorialToScene( H, dec, out ) {

	const cd = Math.cos( dec ), sd = Math.sin( dec );
	const ch = Math.cos( H ), sh = Math.sin( H );
	const e = - cd * sh;
	const n = sd * cosLat - cd * ch * sinLat;
	const u = sd * sinLat + cd * ch * cosLat;
	return enuToScene( e, n, u, out );

}

export class CelestialState {

	constructor() {

		this.sunDir = { x: 0, y: - 1, z: 0 };
		this.moonDir = { x: 0, y: - 1, z: 0 };
		this.sunElevation = 0; // radians
		this.moonElevation = 0;
		this.moonIllumination = 0; // 0..1 lit fraction
		this.moonElongation = 0; // radians 0..2π (0 new, π full)
		this.lst = 0; // local sidereal angle (radians), used to rotate the star field

	}

	/**
	 * @param {number} totalPhase continuous days (integer part = completed cycles)
	 */
	update( totalPhase ) {

		const dayFrac = totalPhase - Math.floor( totalPhase );
		const hours = dayFrac * 24;

		// --- Sun (equinox: RA = 0, dec = 0)
		const Hs = ( hours - 12 ) * 15 * DEG;
		equatorialToScene( Hs, 0, this.sunDir );
		this.sunElevation = Math.asin( Math.max( - 1, Math.min( 1, this.sunDir.y ) ) );

		// local sidereal time = hour angle of the vernal equinox = H_sun + RA_sun
		const lst = Hs;
		this.lst = lst;

		// --- Moon
		let E = INITIAL_ELONGATION + SYNODIC_RATE * totalPhase;
		E = E - Math.floor( E / ( 2 * Math.PI ) ) * 2 * Math.PI;
		this.moonElongation = E;

		const lambda = E; // λsun = 0 at the equinox
		const beta = MOON_INCLINATION * Math.sin( lambda - MOON_NODE );

		const sb = Math.sin( beta ), cb = Math.cos( beta );
		const sl = Math.sin( lambda ), cl = Math.cos( lambda );
		const se = Math.sin( OBLIQUITY ), ce = Math.cos( OBLIQUITY );

		const dec = Math.asin( sb * ce + cb * se * sl );
		const ra = Math.atan2( sl * ce - ( sb / cb ) * se, cl );

		const Hm = lst - ra;
		equatorialToScene( Hm, dec, this.moonDir );
		this.moonElevation = Math.asin( Math.max( - 1, Math.min( 1, this.moonDir.y ) ) );

		this.moonIllumination = 0.5 * ( 1 - Math.cos( E ) );

		return this;

	}

}

/** Equatorial unit vector (for the star field) -> scene frame, as a 3x3 matrix (column major for Matrix3.fromArray). */
export function computeStarRotation( lst, outArray9 ) {

	// Columns are the scene-space images of the equatorial basis vectors.
	// Equatorial basis: X -> (RA 0, dec 0), Y -> (RA 90°, dec 0), Z -> north celestial pole.
	// A star at RA α has hour angle H = lst - α.
	const tmp = _tmp;
	equatorialToScene( lst, 0, tmp ); // RA 0
	outArray9[ 0 ] = tmp.x; outArray9[ 1 ] = tmp.y; outArray9[ 2 ] = tmp.z;
	equatorialToScene( lst - Math.PI / 2, 0, tmp ); // RA 90°
	outArray9[ 3 ] = tmp.x; outArray9[ 4 ] = tmp.y; outArray9[ 5 ] = tmp.z;
	equatorialToScene( 0, Math.PI / 2, tmp ); // pole
	outArray9[ 6 ] = tmp.x; outArray9[ 7 ] = tmp.y; outArray9[ 8 ] = tmp.z;
	return outArray9;

}

const _tmp = { x: 0, y: 0, z: 0 };
