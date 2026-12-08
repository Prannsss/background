/**
 * Deterministic CPU noise + RNG used at scene-construction time only.
 */

export function mulberry32( seed ) {

	let a = seed >>> 0;
	return function () {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

// 2D simplex noise (Stefan Gustavson, public domain), seeded permutation
const F2 = 0.5 * ( Math.sqrt( 3 ) - 1 );
const G2 = ( 3 - Math.sqrt( 3 ) ) / 6;
const grad2 = new Float32Array( [ 1, 1, - 1, 1, 1, - 1, - 1, - 1, 1, 0, - 1, 0, 0, 1, 0, - 1 ] );

const perm = new Uint8Array( 512 );
( function () {

	const rnd = mulberry32( 1337 );
	const p = new Uint8Array( 256 );
	for ( let i = 0; i < 256; i ++ ) p[ i ] = i;
	for ( let i = 255; i > 0; i -- ) {

		const j = Math.floor( rnd() * ( i + 1 ) );
		const t = p[ i ]; p[ i ] = p[ j ]; p[ j ] = t;

	}

	for ( let i = 0; i < 512; i ++ ) perm[ i ] = p[ i & 255 ];

} )();

export function simplex2( x, y ) {

	const s = ( x + y ) * F2;
	const i = Math.floor( x + s ), j = Math.floor( y + s );
	const t = ( i + j ) * G2;
	const x0 = x - ( i - t ), y0 = y - ( j - t );
	const i1 = x0 > y0 ? 1 : 0, j1 = x0 > y0 ? 0 : 1;
	const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
	const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
	const ii = i & 255, jj = j & 255;
	let n = 0;
	let t0 = 0.5 - x0 * x0 - y0 * y0;
	if ( t0 > 0 ) {

		const g = ( perm[ ii + perm[ jj ] ] & 7 ) * 2;
		t0 *= t0; n += t0 * t0 * ( grad2[ g ] * x0 + grad2[ g + 1 ] * y0 );

	}

	let t1 = 0.5 - x1 * x1 - y1 * y1;
	if ( t1 > 0 ) {

		const g = ( perm[ ii + i1 + perm[ jj + j1 ] ] & 7 ) * 2;
		t1 *= t1; n += t1 * t1 * ( grad2[ g ] * x1 + grad2[ g + 1 ] * y1 );

	}

	let t2 = 0.5 - x2 * x2 - y2 * y2;
	if ( t2 > 0 ) {

		const g = ( perm[ ii + 1 + perm[ jj + 1 ] ] & 7 ) * 2;
		t2 *= t2; n += t2 * t2 * ( grad2[ g ] * x2 + grad2[ g + 1 ] * y2 );

	}

	return 70 * n; // -1..1

}

export function fbm2( x, y, octaves = 5, lac = 2.0, gain = 0.5 ) {

	let a = 1, f = 1, sum = 0, norm = 0;
	for ( let o = 0; o < octaves; o ++ ) {

		sum += a * simplex2( x * f, y * f );
		norm += a; a *= gain; f *= lac;

	}

	return sum / norm;

}

export function ridged2( x, y, octaves = 5 ) {

	let a = 0.5, f = 1, sum = 0;
	for ( let o = 0; o < octaves; o ++ ) {

		const n = 1 - Math.abs( simplex2( x * f, y * f ) );
		sum += a * n * n; a *= 0.5; f *= 2.03;

	}

	return sum;

}
