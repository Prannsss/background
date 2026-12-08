/**
 * Procedural growth of the foreground bougainvillea (pure JS, no three.js:
 * it runs in the browser at load time and in Node for composition checks).
 *
 * Botany it follows:
 *  - woody canes hang from an overhead pergola (above the frame) and
 *    carry long pendulous flowering shoots;
 *  - at each node (≈3.5 cm, 137.5° phyllotaxis) a shoot bears a leaf and,
 *    toward its outer part, an axillary inflorescence: a tight clump of
 *    flower "triplets" (3 papery bracts around 3 tubular florets);
 *  - shoots end in a larger terminal clump, which forms the hanging sprays.
 *
 * Placement is authored in screen space (the camera is fixed), so the plant
 * frames the image edges and keeps the caldera clear; organs are only
 * emitted where they can be seen. Each organ gets a baked ambient-occlusion
 * term from the local organ density, so the inside of a mass is darker than
 * its sunlit outer skin, as in a photograph.
 */

import { mulberry32 } from '../util/noise.js';

// ---------------------------------------------------------------- tiny vec helpers (arrays)

const add = ( a, b ) => [ a[ 0 ] + b[ 0 ], a[ 1 ] + b[ 1 ], a[ 2 ] + b[ 2 ] ];
const sub = ( a, b ) => [ a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ], a[ 2 ] - b[ 2 ] ];
const mul = ( a, s ) => [ a[ 0 ] * s, a[ 1 ] * s, a[ 2 ] * s ];
const dot = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];
const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
const len = ( a ) => Math.hypot( a[ 0 ], a[ 1 ], a[ 2 ] );
const norm = ( a ) => {

	const l = len( a ) || 1;
	return [ a[ 0 ] / l, a[ 1 ] / l, a[ 2 ] / l ];

};

/** quaternion of the rotation whose matrix columns are x, y, z */
function quatFromBasis( x, y, z ) {

	const m00 = x[ 0 ], m10 = x[ 1 ], m20 = x[ 2 ];
	const m01 = y[ 0 ], m11 = y[ 1 ], m21 = y[ 2 ];
	const m02 = z[ 0 ], m12 = z[ 1 ], m22 = z[ 2 ];
	const tr = m00 + m11 + m22;
	let s;

	if ( tr > 0 ) {

		s = 0.5 / Math.sqrt( tr + 1 );
		return [ ( m21 - m12 ) * s, ( m02 - m20 ) * s, ( m10 - m01 ) * s, 0.25 / s ];

	} else if ( m00 > m11 && m00 > m22 ) {

		s = 2 * Math.sqrt( 1 + m00 - m11 - m22 );
		return [ 0.25 * s, ( m01 + m10 ) / s, ( m02 + m20 ) / s, ( m21 - m12 ) / s ];

	} else if ( m11 > m22 ) {

		s = 2 * Math.sqrt( 1 + m11 - m00 - m22 );
		return [ ( m01 + m10 ) / s, 0.25 * s, ( m12 + m21 ) / s, ( m02 - m20 ) / s ];

	}

	s = 2 * Math.sqrt( 1 + m22 - m00 - m11 );
	return [ ( m02 + m20 ) / s, ( m12 + m21 ) / s, 0.25 * s, ( m10 - m01 ) / s ];

}

/** any unit vector perpendicular to a */
const perp = ( a ) => norm( cross( a, Math.abs( a[ 1 ] ) < 0.9 ? [ 0, 1, 0 ] : [ 1, 0, 0 ] ) );

// ---------------------------------------------------------------- camera / screen mapping

/**
 * @param {object} cam { base:[x,y,z], pitch (rad), fov (deg, vertical), aspect }
 */
export function makeScreen( cam ) {

	const TV = Math.tan( cam.fov * Math.PI / 360 );
	const TH = TV * cam.aspect;
	const cp = Math.cos( cam.pitch ), sp = Math.sin( cam.pitch );
	const B = cam.base;

	return {
		TV, TH,
		/** world point at screen (sx, sy) ∈ [-1,1]² and view depth d */
		toWorld( sx, sy, d ) {

			const x = sx * TH * d, y = sy * TV * d, z = - d;
			return [ B[ 0 ] + x, B[ 1 ] + y * cp - z * sp, B[ 2 ] + y * sp + z * cp ];

		},
		/** [sx, sy, d] of a world point */
		toScreen( p ) {

			const vx = p[ 0 ] - B[ 0 ], vy = p[ 1 ] - B[ 1 ], vz = p[ 2 ] - B[ 2 ];
			const y = vy * cp + vz * sp, z = - vy * sp + vz * cp;
			const d = - z;
			return [ vx / ( TH * d ), y / ( TV * d ), d ];

		}
	};

}

// ---------------------------------------------------------------- growth

class Plant {

	constructor( rnd, screen ) {

		this.rnd = rnd;
		this.screen = screen;
		this.branches = []; // { pts: [[x,y,z,r,flex]], wood: 0..1 }
		this.leaves = []; // { p, q, size, flex, hue, young }
		this.flowers = []; // { p, q, size, flex, hue, stretch, age }

	}

	visible( p, margin = 0.1 ) {

		const [ sx, sy, d ] = this.screen.toScreen( p );
		return d > 0.25 && sy < 1.0 + margin && sy > - 1.0 - margin && Math.abs( sx ) < 1.28;

	}

	rv( s = 1 ) {

		const r = this.rnd;
		return [ ( r() - 0.5 ) * s, ( r() - 0.5 ) * s, ( r() - 0.5 ) * s ];

	}

	/** woody cane, no organs (connects a shoot to the pergola above) */
	cane( from, to, radius, sag ) {

		const pts = [];
		const n = Math.max( 4, Math.ceil( len( sub( to, from ) ) / 0.08 ) );
		const bow = this.rv( sag );

		for ( let i = 0; i <= n; i ++ ) {

			const t = i / n;
			const p = add( add( from, mul( sub( to, from ), t ) ), mul( bow, Math.sin( Math.PI * t ) ) );
			p[ 1 ] -= Math.sin( Math.PI * t ) * sag * 0.6;
			pts.push( [ p[ 0 ], p[ 1 ], p[ 2 ], radius * ( 1 - 0.3 * t ), 0.15 + t * 0.4 ] );

		}

		this.branches.push( { pts, wood: 1 } );

	}

	/** a cluster of flower triplets around c, opening toward `out` */
	cluster( c, out, n, flex, hue ) {

		const rnd = this.rnd;
		n = Math.max( 1, Math.round( n * this.density ) );
		const spread = 0.018 + Math.sqrt( n ) * 0.011;

		// bract-subtending leaves: one or two small leaves tucked under the clump
		for ( let l = rnd() < 0.7 * this.density ? ( rnd() < 0.4 ? 2 : 1 ) : 0; l > 0; l -- ) {

			const z = norm( add( out, this.rv( 1.2 ) ) );
			let y = norm( add( [ 0, 1, 0 ], this.rv( 1.0 ) ) );
			y = norm( sub( y, mul( z, dot( y, z ) ) ) );
			this.leaves.push( { p: c, q: quatFromBasis( cross( y, z ), y, z ), size: 0.03 + rnd() * 0.025, flex, hue, young: 0.3 + rnd() * 0.7 } );

		}

		for ( let k = 0; k < n; k ++ ) {

			// points on a squashed hemisphere facing `out`
			const r = this.rv( 2 );
			const lr = len( r );
			if ( lr > 1 ) { k --; continue; }
			let o = mul( r, spread );
			if ( dot( o, out ) < 0 ) o = sub( o, mul( out, 1.6 * dot( o, out ) ) );
			const p = add( c, o );
			const axis = norm( add( add( mul( norm( o ), 0.9 ), mul( out, 0.8 ) ), this.rv( 0.7 ) ) );
			const x = norm( cross( axis, this.rv( 2 ) ) );
			const q = quatFromBasis( x, axis, cross( x, axis ) );
			this.flowers.push( {
				p, q, flex: flex + 0.03,
				size: 0.031 + rnd() * 0.016,
				hue: Math.min( 1, Math.max( 0, hue + ( rnd() - 0.5 ) * 0.22 ) ),
				stretch: 0.8 + rnd() * 0.45,
				age: rnd() < 0.06 ? 0.5 + rnd() * 0.5 : rnd() * 0.15
			} );

		}

	}

	/**
	 * flowering shoot: droops under gravity, alternate leaves, axillary
	 * inflorescences on the outer part, side shoots, terminal clump.
	 */
	shoot( start, dir, length, radius, flex0, depth, droop, o ) {

		const rnd = this.rnd;
		const pts = [];
		let p = start.slice();
		let d = norm( dir );
		const step = 0.035;
		const n = Math.max( 3, Math.floor( length / step ) );
		let flex = flex0;
		let phyl = rnd() * 6.28;

		for ( let i = 0; i <= n; i ++ ) {

			const t = i / n;
			pts.push( [ p[ 0 ], p[ 1 ], p[ 2 ], radius * ( 1 - t * 0.7 ), flex ] );

			phyl += 2.39996;
			const e1 = perp( d ), e2 = cross( d, e1 );
			const out = norm( add( mul( e1, Math.cos( phyl ) ), mul( e2, Math.sin( phyl ) ) ) );
			const vis = this.visible( p );

			if ( vis && i > 0 && rnd() < o.leafRate * ( 1 - 0.45 * t ) * ( 0.4 + 0.6 * this.density ) ) {

				// leaf: petiole leaves the stem at ~50°, blade turned toward the sky
				const z = norm( add( add( mul( out, 0.85 ), mul( d, 0.45 ) ), [ 0, 0.2, 0 ] ) );
				let y = add( [ 0, 1, 0 ], add( mul( out, 0.35 ), this.rv( 0.9 ) ) );
				y = norm( sub( y, mul( z, dot( y, z ) ) ) );
				const q = quatFromBasis( cross( y, z ), y, z );
				this.leaves.push( { p: add( p, mul( out, radius ) ), q, size: 0.04 + rnd() * 0.035, flex, hue: o.hue, young: t > 0.7 ? rnd() : rnd() * 0.3 } );

			}

			if ( vis && t >= o.flowerStart && rnd() < o.flowerRate ) {

				const k = o.cMin + Math.floor( rnd() * ( o.cMax - o.cMin + 1 ) );
				this.cluster( add( p, mul( out, 0.022 ) ), out, k, flex, o.hue );

			}

			if ( depth < o.maxDepth && i > 2 && i < n - 2 && rnd() < o.sideRate ) {

				const sd = norm( add( add( d, mul( out, 1.3 ) ), this.rv( 0.4 ) ) );
				this.shoot( p.slice(), sd, length * ( 0.25 + rnd() * 0.35 ), radius * 0.65, flex, depth + 1, droop * 1.15, o );

			}

			// gravity + meander
			d = norm( add( add( d, [ 0, - droop * step, 0 ] ), this.rv( 0.09 ) ) );
			p = add( p, mul( d, step ) );
			flex += step;

		}

		if ( o.terminal && this.visible( p ) ) this.cluster( p, norm( add( d, this.rv( 0.6 ) ) ), o.tMin + Math.floor( rnd() * ( o.tMax - o.tMin + 1 ) ), flex, o.hue );

		this.branches.push( { pts, wood: depth === 0 ? 0.6 : 0.2 } );

	}

}

// ---------------------------------------------------------------- composition

const SHOOT = {
	leafRate: 0.95, flowerRate: 0.5, flowerStart: 0.0, cMin: 2, cMax: 5,
	sideRate: 0.09, maxDepth: 2, terminal: true, tMin: 5, tMax: 10, hue: 0.5
};

/**
 * @param {object} cam   see makeScreen
 * @param {object} site  { floorY, beamY, potRight:[x,y,z] }
 */
export function growBougainvillea( cam, site, seed = 4242, density = 1 ) {

	const rnd = mulberry32( seed );
	const screen = makeScreen( cam );
	const P = new Plant( rnd, screen );
	P.density = Math.sqrt( density ); // cluster / leaf thinning
	const keep = Math.sqrt( density ); // fraction of shoots kept (whole shoots, never bare stems)
	const R = ( a, b ) => a + rnd() * ( b - a );
	const beamY = site.beamY;

	/**
	 * Hanging spray seen at screen column sx, depth d, whose tip reaches
	 * screen height syBot. It hangs from a pergola beam above the frame.
	 */
	const hanging = ( sx, d, syBot, o ) => {

		if ( rnd() > keep ) return;
		const tip = screen.toWorld( sx, syBot, d );
		const top = [ tip[ 0 ] + R( - 0.25, 0.25 ), beamY - R( 0, 0.15 ), tip[ 2 ] + R( - 0.25, 0.25 ) ];
		const drop = top[ 1 ] - tip[ 1 ];
		// arching start: out toward the camera / sideways, then gravity
		const dir = [ R( - 0.6, 0.6 ) + ( tip[ 0 ] - top[ 0 ] ) * 1.5, - 0.35, R( 0.0, 0.7 ) + ( tip[ 2 ] - top[ 2 ] ) * 1.5 ];
		P.shoot( top, dir, drop * R( 1.05, 1.25 ), 0.0065, 0.2, 0, 2.6, o );

	};

	/** filler: a short flowering branch that emerges inside a visible mass */
	const filler = ( sx, sy, d, o ) => {

		if ( rnd() > keep ) return;
		const p = screen.toWorld( sx, sy, d );
		P.cane( [ p[ 0 ] + R( - 0.3, 0.3 ), beamY, p[ 2 ] + R( - 0.3, 0.3 ) ], p, 0.006, 0.15 );
		const dir = [ R( - 1, 1 ), R( - 0.4, 0.5 ), R( - 0.2, 1 ) ];
		P.shoot( p, dir, R( 0.18, 0.45 ), 0.004, 0.6, 1, 1.8, o );

	};

	// 1) top-left mass: the densest part, mounded, reaching lower near the edge
	for ( let i = 0; i < 34; i ++ ) {

		const sx = R( - 1.28, - 0.5 );
		const edge = ( - 0.5 - sx ) / 0.78; // 0 inner .. 1 at the frame edge
		hanging( sx, R( 1.5, 2.4 ), R( 0.78, 0.92 ) - edge * R( 0.25, 0.6 ), { ...SHOOT, hue: R( 0.35, 0.6 ) } );

	}

	for ( let i = 0; i < 34; i ++ ) {

		const sx = R( - 1.28, - 0.55 );
		const edge = ( - 0.55 - sx ) / 0.73;
		filler( sx, R( 0.62 - edge * 0.35, 1.05 ), R( 1.45, 2.3 ), { ...SHOOT, hue: R( 0.35, 0.6 ), sideRate: 0.06, flowerRate: 0.6 } );

	}

	// 2) cascade down the left edge, thinning toward the bottom
	for ( let i = 0; i < 9; i ++ ) {

		hanging( R( - 1.28, - 1.0 ), R( 1.3, 1.9 ), R( - 0.45, 0.25 ), { ...SHOOT, hue: R( 0.4, 0.65 ), flowerRate: 0.35, cMax: 4, sideRate: 0.06 } );

	}

	// 3) fringe along the top edge (short), with a few longer sprays
	for ( let i = 0; i < 24; i ++ ) {

		const sx = R( - 0.55, 0.75 );
		const long = rnd() < 0.12;
		// thinner toward the middle-right so the sky stays open
		const fade = ( sx + 0.55 ) / 1.3;
		hanging( sx, R( 1.9, 2.9 ), long ? R( 0.5, 0.7 ) : R( 0.8, 0.97 ) + fade * 0.05, { ...SHOOT, hue: R( 0.35, 0.65 ), sideRate: 0.07, flowerRate: 0.55 - fade * 0.2 } );

	}

	// 4) top-right corner bunch with hanging sprays
	for ( let i = 0; i < 18; i ++ ) {

		const sx = R( 0.72, 1.28 );
		const edge = ( sx - 0.72 ) / 0.56;
		hanging( sx, R( 1.7, 2.5 ), R( 0.72, 0.9 ) - edge * R( 0.1, 0.5 ), { ...SHOOT, hue: R( 0.4, 0.7 ) } );

	}

	for ( let i = 0; i < 14; i ++ ) {

		filler( R( 0.8, 1.28 ), R( 0.75, 1.05 ), R( 1.6, 2.4 ), { ...SHOOT, hue: R( 0.4, 0.7 ), sideRate: 0.05 } );

	}

	// 5) bottom-right: a plant in a pot on the parapet (just off frame) spilling
	//    left along the parapet top and over its front face
	const pot = site.potRight;
	for ( let i = 0; i < 10; i ++ ) {

		const s = [ pot[ 0 ] + R( - 0.15, 0.3 ), pot[ 1 ] + R( 0.15, 0.35 ), pot[ 2 ] + R( - 0.15, 0.15 ) ];
		const dir = [ R( - 0.9, - 0.4 ), R( 0.1, 0.4 ), R( - 0.8, - 0.2 ) ];
		P.shoot( s, dir, R( 0.5, 1.0 ), 0.006, 0.1, 0, 3.0, { ...SHOOT, hue: R( 0.4, 0.65 ), flowerStart: 0.2 } );

	}

	// 6) bush on the terrace wall in the middle ground
	const tw = site.terraceWall;
	for ( let i = 0; i < 12; i ++ ) {

		const s = [ tw[ 0 ] + R( - 0.4, 0.4 ), tw[ 1 ] + R( 0, 0.3 ), tw[ 2 ] + R( - 1.2, 1.2 ) ];
		P.shoot( s, [ R( 0.4, 1.0 ), R( 0.4, 0.9 ), R( - 0.4, 0.4 ) ], R( 0.9, 1.8 ), 0.008, 0.1, 0, 1.0, { ...SHOOT, hue: R( 0.4, 0.6 ), flowerRate: 0.9, cMax: 7 } );

	}

	bakeOcclusion( P, cam.base );
	return { branches: P.branches, leaves: P.leaves, flowers: P.flowers, screen };

}

// ---------------------------------------------------------------- baked ambient occlusion

/**
 * shade = f(local organ density, outward exposure toward the camera/sky).
 * Spatial hash, radius 9 cm.
 */
function bakeOcclusion( P, camPos ) {

	const all = P.flowers.concat( P.leaves );
	const R = 0.09, cell = R;
	const grid = new Map();
	const key = ( x, y, z ) => ( x * 73856093 ) ^ ( y * 19349663 ) ^ ( z * 83492791 );

	for ( const it of all ) {

		const k = key( Math.floor( it.p[ 0 ] / cell ), Math.floor( it.p[ 1 ] / cell ), Math.floor( it.p[ 2 ] / cell ) );
		let a = grid.get( k );
		if ( ! a ) grid.set( k, a = [] );
		a.push( it );

	}

	for ( const it of all ) {

		const cx = Math.floor( it.p[ 0 ] / cell ), cy = Math.floor( it.p[ 1 ] / cell ), cz = Math.floor( it.p[ 2 ] / cell );
		let w = 0, mx = 0, my = 0, mz = 0;

		for ( let dx = - 1; dx <= 1; dx ++ ) for ( let dy = - 1; dy <= 1; dy ++ ) for ( let dz = - 1; dz <= 1; dz ++ ) {

			const a = grid.get( key( cx + dx, cy + dy, cz + dz ) );
			if ( ! a ) continue;

			for ( const o of a ) {

				if ( o === it ) continue;
				const ex = o.p[ 0 ] - it.p[ 0 ], ey = o.p[ 1 ] - it.p[ 1 ], ez = o.p[ 2 ] - it.p[ 2 ];
				const dd = Math.hypot( ex, ey, ez );
				if ( dd >= R ) continue;
				const f = 1 - dd / R;
				w += f; mx += ex * f; my += ey * f; mz += ez * f;

			}

		}

		// exposure: is the item on the side of its neighbourhood that faces the camera / sky?
		const toCam = norm( sub( camPos, it.p ) );
		const toCentroid = w > 0 ? norm( [ mx, my, mz ] ) : [ 0, 0, 0 ];
		const exposed = - ( dot( toCentroid, toCam ) * 0.6 + toCentroid[ 1 ] * 0.4 ); // -1 buried .. 1 outer skin
		const dens = Math.min( w / 14, 1 );
		it.ao = Math.max( 0.28, Math.min( 1.1, 1.08 - dens * ( 0.62 - 0.3 * exposed ) ) );

	}

}
