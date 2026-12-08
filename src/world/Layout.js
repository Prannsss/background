import { fbm2, ridged2 } from '../util/noise.js';

/**
 * Geographic layout of the scene (metres, sea level y = 0, camera above origin).
 *
 * The caldera rim runs from just right of the camera diagonally away to the
 * left (forward-left), land on its left, the caldera sea on its right –
 * reproducing the reference photograph: architecture on the left,
 * open sea on the right, volcanic islands in the middle distance.
 *
 * Coast frame: s = distance along the coast (forward-left), d = distance
 * inland from the shoreline.
 */

const DEG = Math.PI / 180;

export const COAST_ANGLE = - 22 * DEG; // coast direction relative to camera forward (negative = toward the left)
export const COAST = { x: Math.sin( COAST_ANGLE ), z: - Math.cos( COAST_ANGLE ) };
export const INLAND = { x: COAST.z, z: - COAST.x }; // left-hand normal
export const CAM_D = 300; // camera distance inland from the shoreline

// shoreline origin (s = 0, d = 0)
export const ORIGIN = { x: - INLAND.x * CAM_D, z: - INLAND.z * CAM_D };

export function toCoast( x, z, out ) {

	const px = x - ORIGIN.x, pz = z - ORIGIN.z;
	out.s = px * COAST.x + pz * COAST.z;
	out.d = px * INLAND.x + pz * INLAND.z;
	return out;

}

export function fromCoast( s, d, out ) {

	out.x = ORIGIN.x + COAST.x * s + INLAND.x * d;
	out.z = ORIGIN.z + COAST.z * s + INLAND.z * d;
	return out;

}

/** gentle meander of the rim so the coast is not a straight line (m) */
export function bend( s ) {

	return 34 * Math.sin( s / 520 + 0.6 ) + 18 * Math.sin( s / 213 + 2.1 ) + 60 * Math.max( 0, ( s - 2500 ) / 4000 ) ** 2 * 10;

}

// cliff profile: (d, h) control points – sea floor, scree, cliff, village slope, rim plateau
const PROFILE = [
	[ - 400, - 320 ], [ - 120, - 150 ], [ - 30, - 40 ], [ 0, 0 ], [ 25, 38 ], [ 60, 82 ], [ 105, 120 ],
	[ 160, 150 ], [ 220, 176 ], [ 280, 197 ], [ 340, 213 ], [ 410, 228 ], [ 500, 238 ], [ 650, 246 ], [ 2000, 260 ]
];

function catmull( p0, p1, p2, p3, t ) {

	const t2 = t * t, t3 = t2 * t;
	return 0.5 * ( 2 * p1 + ( - p0 + p2 ) * t + ( 2 * p0 - 5 * p1 + 4 * p2 - p3 ) * t2 + ( - p0 + 3 * p1 - 3 * p2 + p3 ) * t3 );

}

export function profile( d ) {

	const P = PROFILE;
	if ( d <= P[ 0 ][ 0 ] ) return P[ 0 ][ 1 ];
	if ( d >= P[ P.length - 1 ][ 0 ] ) return P[ P.length - 1 ][ 1 ];
	let i = 0;
	while ( d > P[ i + 1 ][ 0 ] ) i ++;
	const p0 = P[ Math.max( i - 1, 0 ) ][ 1 ], p1 = P[ i ][ 1 ], p2 = P[ i + 1 ][ 1 ], p3 = P[ Math.min( i + 2, P.length - 1 ) ][ 1 ];
	const t = ( d - P[ i ][ 0 ] ) / ( P[ i + 1 ][ 0 ] - P[ i ][ 0 ] );
	return catmull( p0, p1, p2, p3, t );

}

/** terrain height at coast coordinates (s, d) – no village cut */
export function terrainHeightSD( s, d ) {

	const dd = d - bend( s );
	let h = profile( dd );
	// cliff relief: gullies and ridges strongest on the steep band
	const cliffW = Math.exp( - ( ( ( dd - 70 ) / 90 ) ** 2 ) );
	h += ( ridged2( s * 0.012, dd * 0.02 ) - 0.35 ) * 38 * cliffW;
	h += fbm2( s * 0.004 + 3.1, dd * 0.006, 4 ) * 14;
	h += fbm2( s * 0.03, dd * 0.03, 3 ) * 3.0 * ( 0.4 + cliffW );
	return h;

}

const _c = { s: 0, d: 0 };

export function terrainHeight( x, z ) {

	toCoast( x, z, _c );
	return terrainHeightSD( _c.s, _c.d );

}

/** height used for the village (smoother – buildings sit on terraced ground) */
export function villageGround( s, d ) {

	const dd = d - bend( s );
	return profile( dd ) + fbm2( s * 0.004 + 3.1, dd * 0.006, 4 ) * 14;

}

export const CAMERA = {
	position: { x: 0, y: 0, z: 0 }, // y filled in at runtime from the terrain
	eyeAboveGround: 1.65,
	pitch: - 9.5 * DEG,
	fov: 50
};

/** Islands of the caldera – bearing relative to camera forward (deg, + right), distance (m) */
export const ISLANDS = [
	{ name: 'Nea Kameni', bearing: 17, dist: 3700, w: 2900, dpt: 1700, height: 128, seed: 1, rough: 1.0, tone: 'lava' },
	{ name: 'Palea Kameni', bearing: - 4, dist: 6200, w: 1500, dpt: 900, height: 98, seed: 2, rough: 0.8, tone: 'lava' },
	{ name: 'Therasia', bearing: - 26, dist: 7600, w: 5200, dpt: 1600, height: 290, seed: 3, rough: 0.6, tone: 'cliff' },
	{ name: 'Aspronisi', bearing: 30, dist: 9800, w: 500, dpt: 300, height: 62, seed: 4, rough: 0.4, tone: 'pumice' },
	{ name: 'Akrotiri', bearing: 47, dist: 10500, w: 5200, dpt: 2600, height: 230, seed: 5, rough: 0.6, tone: 'cliff' },
	{ name: 'Oia rim', bearing: - 47, dist: 11500, w: 3800, dpt: 1500, height: 260, seed: 6, rough: 0.5, tone: 'cliff' }
];

export function bearingToXZ( bearingDeg, dist, out ) {

	const b = bearingDeg * DEG;
	out.x = Math.sin( b ) * dist;
	out.z = - Math.cos( b ) * dist;
	return out;

}
