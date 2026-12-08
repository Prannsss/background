import * as THREE from 'three/webgpu';
import { GeoBuilder } from '../util/GeoBuilder.js';
import { mulberry32, fbm2 } from '../util/noise.js';
import { COAST, INLAND, fromCoast, villageGround, bend, CAM_D } from './Layout.js';
import { getPlasterMaterial, createWindowMaterial } from './Materials.js';
import { addLamp } from './Lamps.js';
import { Props } from './Props.js';

/**
 * Procedural Santorini village (Fira / Firostefani style).
 *
 * Buildings are packed in terraces that follow the caldera slope: each row
 * sits a few metres lower than the one behind it, so every roof becomes a
 * terrace for the row above – the characteristic cascade of the reference.
 * Variety comes from: footprint, storeys, setbacks, flat roofs with parapets,
 * barrel-vaulted cave houses, blue- and cream-domed churches with bell
 * towers, roof pools, restaurant terraces, stair alleys, chimneys, and a
 * palette of whitewash, cream, ochre and the occasional pastel facade.
 *
 * Near the camera everything is bevelled and detailed; beyond ~650 m the
 * village switches to a cheaper LOD (plain boxes, fewer openings, no props).
 * All geometry is merged per material: a handful of draw calls in total.
 */

// linear-space palette
const WHITE = [ 0.86, 0.85, 0.82 ];
const WHITE2 = [ 0.83, 0.82, 0.79 ];
const CREAM = [ 0.80, 0.70, 0.52 ];
const SAND = [ 0.70, 0.56, 0.36 ];
const OCHRE = [ 0.78, 0.55, 0.20 ];
const PINK = [ 0.80, 0.52, 0.47 ];
const SKY = [ 0.42, 0.62, 0.80 ];
const DOME_BLUE = [ 0.01, 0.10, 0.42 ];
const STONE = [ 0.42, 0.37, 0.31 ];

const FRAME_COLORS = [
	[ 0.02, 0.12, 0.45 ], [ 0.03, 0.22, 0.55 ], [ 0.05, 0.35, 0.42 ], // Aegean blues / turquoise
	[ 0.16, 0.08, 0.035 ], [ 0.25, 0.13, 0.05 ], // stained wood
	[ 0.85, 0.84, 0.8 ], [ 0.08, 0.2, 0.12 ], [ 0.42, 0.05, 0.04 ] // white, green, oxblood
];

function pick( rnd, arr ) {

	return arr[ Math.floor( rnd() * arr.length ) ];

}

function wallColor( rnd ) {

	const r = rnd();
	if ( r < 0.62 ) return rnd() < 0.5 ? WHITE : WHITE2;
	if ( r < 0.80 ) return CREAM;
	if ( r < 0.88 ) return SAND;
	if ( r < 0.93 ) return OCHRE;
	if ( r < 0.965 ) return PINK;
	return SKY;

}

export function createVillage( app ) {

	const rnd = mulberry32( 20260608 );
	const near = new GeoBuilder();
	const far = new GeoBuilder();
	const windows = []; // { x, y, z, yaw, w, h, color, seed, door, shutters }
	const props = new Props();
	const camX = app.cameraBase.x, camZ = app.cameraBase.z;
	const p = { x: 0, z: 0 };
	const yawBase = Math.atan2( INLAND.x, INLAND.z ) + Math.PI; // building local +Z faces the sea (−INLAND)
	let lampBudgetNear = 0;

	const buildings = [];

	// ------------------------------------------------------------ layout
	const S_MAX = 4200;
	let d = 455;
	let rowIndex = 0;

	while ( d > 150 ) {

		const rowDepth = 7 + rnd() * 4;
		const dFront = d - rowDepth;
		let s = - 60 + rnd() * 6;

		while ( s < S_MAX ) {

			const farLod = s > 650;
			// sparser and coarser toward the horizon, thin out the lowest rows (cliff edge)
			const w = farLod ? 6 + rnd() * 12 : 4.5 + rnd() * 7.5;
			let gap = rnd() < 0.16 ? 1.4 + rnd() * 2.2 : rnd() * 0.35;
			if ( dFront < 190 && rnd() < 0.35 ) gap += 6 + rnd() * 15;
			if ( s > 2600 ) gap += rnd() * 10;

			const sc = s + w / 2;
			const dc = dFront + rowDepth / 2 + ( rnd() - 0.5 ) * 1.2;
			fromCoast( sc, dc, p );

			const dx = p.x - camX, dz = p.z - camZ;
			const distCam = Math.hypot( dx, dz );

			// keep the hand-built foreground (terrace / stairs around the camera) free
			const exclusion = distCam < 30 + w * 0.4;
			// sea-side lower rows thin out irregularly at the cliff edge
			const edgeDrop = ( dFront - bend( sc ) ) < 165 + fbm2( sc * 0.01, 3.3 ) * 25;

			if ( ! exclusion && ! edgeDrop ) {

				buildings.push( { s: sc, d: dc, x: p.x, z: p.z, w, depth: rowDepth - 0.3 - rnd() * 0.8, row: rowIndex, farLod, dist: distCam } );

			}

			s += w + gap;

		}

		d -= rowDepth;
		rowIndex ++;

	}

	// ------------------------------------------------------------ emit buildings
	let churchCountdown = 6;

	for ( const b of buildings ) {

		const yaw = yawBase + ( rnd() - 0.5 ) * 0.06;
		const gB = villageGround( b.s, b.d - b.depth / 2 ); // front (lower) edge
		const gT = villageGround( b.s, b.d + b.depth / 2 ); // back (upper) edge
		const storeys = rnd() < 0.22 ? 2 : 1;
		const aboveBack = 2.6 + rnd() * 1.3 + ( storeys - 1 ) * 2.9;
		const baseY = gB - 1.5;
		const topY = gT + aboveBack;
		const H = topY - baseY;
		const hx = b.w / 2, hz = b.depth / 2;
		const col = wallColor( rnd );

		if ( b.farLod ) {

			far.setFrame( b.x, 0, b.z, yaw );
			far.box( 0, baseY + H / 2, 0, hx, H / 2, hz, col, 0.9, 0, true, baseY );
			if ( rnd() < 0.3 ) far.box( ( rnd() - 0.5 ) * hx, topY + 0.4, ( rnd() - 0.5 ) * hz, hx * 0.35, 0.4, hz * 0.35, col, 0.9, 0, true, baseY );
			if ( rnd() < 0.045 ) far.dome( ( rnd() - 0.5 ) * hx * 0.6, topY, 0, Math.min( hx, hz ) * 0.55, Math.min( hx, hz ) * 0.6, DOME_BLUE, 0.3, 1, baseY, 6, 12 );
			// a few openings so the distant village is not featureless (also night lights)
			const nWin = Math.floor( b.w / 4 );

			for ( let i = 0; i < nWin; i ++ ) {

				if ( rnd() < 0.5 ) continue;
				const lx = - hx + ( i + 0.5 ) * ( b.w / nWin );
				windows.push( mkWin( b.x, b.z, yaw, lx, topY - 2.2, hz + 0.01, 0.9, 1.2, rnd, false ) );

			}

			continue;

		}

		near.setFrame( b.x, 0, b.z, yaw );

		churchCountdown --;
		const isChurch = churchCountdown <= 0 && rnd() < 0.25 && b.w > 6;
		if ( isChurch ) churchCountdown = 9 + Math.floor( rnd() * 8 );

		const roofType = isChurch ? 'church' : ( rnd() < 0.3 ? 'vault' : 'flat' );
		const bevel = 0.12 + rnd() * 0.1;

		// main mass
		near.roundedBox( 0, baseY + H / 2, 0, hx, H / 2, hz, bevel, col, 0.86 + rnd() * 0.08, 0, true, baseY );

		// occasional upper storey setback block
		if ( roofType === 'flat' && rnd() < 0.35 ) {

			const ux = hx * ( 0.35 + rnd() * 0.35 ), uz = hz * ( 0.4 + rnd() * 0.3 );
			const ox = ( rnd() - 0.5 ) * ( hx - ux ) * 2, oz = - ( hz - uz ) * rnd();
			const uh = 2.4 + rnd() * 0.8;
			const ucol = rnd() < 0.7 ? col : wallColor( rnd );
			near.roundedBox( ox, topY + uh / 2, oz, ux, uh / 2, uz, bevel, ucol, 0.88, 0, true, topY );
			addOpenings( near, windows, b, yaw, ox, topY, oz, ux, uz, uh, rnd, false );
			if ( rnd() < 0.5 ) addParapet( near, ox, topY + uh, oz, ux, uz, ucol, rnd );

		}

		if ( roofType === 'flat' ) {

			addParapet( near, 0, topY, 0, hx, hz, col, rnd );

			// roof furniture: chimney, water heater, satellite dish, terrace props
			if ( rnd() < 0.45 ) {

				const cx = ( rnd() - 0.5 ) * hx * 1.5, cz = ( rnd() - 0.5 ) * hz * 1.5;
				near.roundedBox( cx, topY + 0.6, cz, 0.28, 0.6, 0.28, 0.06, col, 0.9, 0, true, topY );
				near.roundedBox( cx, topY + 1.25, cz, 0.38, 0.06, 0.38, 0.03, col, 0.9, 0, true, topY );

			}

			if ( rnd() < 0.25 ) props.solarHeater( near, ( rnd() - 0.5 ) * hx, topY, - hz * 0.5, rnd );

			if ( b.dist < 450 ) {

				const r = rnd();

				if ( r < 0.18 && b.w > 6.5 ) {

					props.pool( b, yaw, topY, hx, hz, rnd );

				} else if ( r < 0.55 ) {

					props.terrace( b, yaw, topY, hx, hz, rnd, b.dist );
					if ( lampBudgetNear < 54 && b.dist < 260 && rnd() < 0.8 ) {

						const lp = localToWorld( b.x, b.z, yaw, ( rnd() - 0.5 ) * hx, ( rnd() - 0.5 ) * hz );
						if ( addLamp( lp.x, topY + 2.2, lp.z, 0.02 + rnd() * 0.45 ) ) lampBudgetNear ++;
						props.bulb( lp.x, topY + 2.2, lp.z, 0.06 );

					}

				}

				if ( rnd() < 0.1 ) props.dish( b, yaw, topY, hx, hz, rnd );
				if ( rnd() < 0.14 ) props.bougainvilleaBush( b, yaw, topY, hx, hz, rnd );

			}

		} else if ( roofType === 'vault' ) {

			const rise = Math.min( hx * 0.55, 1.6 );
			near.vault( 0, topY - 0.05, 0, hx - 0.05, rise, hz - 0.05, col, 0.88, baseY, 12 );

		} else {

			// church: dome on a drum + bell tower with arched opening
			const r = Math.min( hx, hz ) * ( 0.5 + rnd() * 0.12 );
			const blue = rnd() < 0.7;
			const domeCol = blue ? DOME_BLUE : CREAM;
			near.cylinder( 0, topY, 0, r * 0.98, r * 0.45, col, 0.88, 0, baseY, 28, false );
			near.dome( 0, topY + r * 0.45, 0, r, r * 1.02, domeCol, blue ? 0.32 : 0.75, blue ? 1 : 0, baseY, 12, 28 );
			// lantern + cross
			near.cylinder( 0, topY + r * 1.47, 0, r * 0.12, r * 0.2, col, 0.8, 0, baseY, 10, true );
			near.box( 0, topY + r * 1.67 + 0.5, 0, 0.04, 0.5, 0.04, [ 0.75, 0.62, 0.3 ], 0.35, 3 );
			near.box( 0, topY + r * 1.67 + 0.7, 0, 0.25, 0.04, 0.04, [ 0.75, 0.62, 0.3 ], 0.35, 3 );
			addParapet( near, 0, topY, 0, hx, hz, col, rnd );
			// bell tower on the front corner
			const tx = hx * 0.7 * ( rnd() < 0.5 ? - 1 : 1 ), tz = hz * 0.65;
			const th = 3.2 + rnd() * 1.2;
			near.roundedBox( tx, topY + th / 2, tz, 0.9, th / 2, 0.55, 0.08, col, 0.86, 0, true, topY );
			near.vault( tx, topY + th, tz, 0.9, 0.6, 0.55, col, 0.86, topY, 8 );
			near.box( tx, topY + th + 0.95, tz, 0.035, 0.32, 0.035, [ 0.75, 0.62, 0.3 ], 0.35, 3 );
			near.box( tx, topY + th + 1.05, tz, 0.17, 0.035, 0.035, [ 0.75, 0.62, 0.3 ], 0.35, 3 );
			// bell openings (dark) + bells
			windows.push( mkWin( b.x, b.z, yaw, tx, topY + th - 1.4, tz + 0.56, 0.7, 1.15, rnd, false, [ 0.04, 0.04, 0.04 ], true ) );
			props.bell( b.x, b.z, yaw, tx, topY + th - 0.75, tz + 0.2 );

		}

		addOpenings( near, windows, b, yaw, 0, baseY, 0, hx, hz, H, rnd, true, gB - baseY );

		// stairs alongside some buildings (external stairs are everywhere in Fira)
		if ( rnd() < 0.3 ) {

			const side = rnd() < 0.5 ? - 1 : 1;
			const steps = Math.max( 3, Math.floor( ( topY - gB ) / 0.22 ) );
			const run = Math.min( b.depth * 0.9, steps * 0.3 );
			const sx = side * ( hx + 0.55 );
			const stepCol = rnd() < 0.6 ? WHITE : STONE;

			for ( let i = 0; i < steps; i ++ ) {

				const t = i / steps;
				const yTop = gB + ( topY - gB ) * ( i + 1 ) / steps;
				const zc = hz - 0.2 - t * run;
				near.box( sx, ( yTop + baseY ) / 2, zc, 0.5, ( yTop - baseY ) / 2, run / steps / 2 + 0.01, stepCol, 0.8, stepCol === STONE ? 2 : 0, true, baseY );

			}

			// low side wall of the stair
			near.roundedBox( sx + side * 0.58, ( gB + topY ) / 2 + 0.2, hz - run / 2 - 0.2, 0.1, ( topY - gB ) / 2 + 0.45, run / 2 + 0.2, 0.05, col, 0.88, 0, true, baseY );

			if ( lampBudgetNear < 54 && b.dist < 300 && rnd() < 0.5 ) {

				const lp = localToWorld( b.x, b.z, yaw, sx + side * 0.6, hz - run * 0.5 );
				if ( addLamp( lp.x, ( gB + topY ) / 2 + 1.6, lp.z, 0.0 + rnd() * 0.3 ) ) lampBudgetNear ++;
				props.wallLamp( lp.x, ( gB + topY ) / 2 + 1.6, lp.z );

			}

		}

	}

	// ------------------------------------------------------------ meshes
	const plaster = getPlasterMaterial();
	app.plasterMaterial = plaster;
	const group = new THREE.Group();
	group.name = 'Village';

	const nearMesh = new THREE.Mesh( near.build(), plaster );
	nearMesh.castShadow = true;
	nearMesh.receiveShadow = true;
	nearMesh.name = 'VillageNear';
	group.add( nearMesh );

	const farMesh = new THREE.Mesh( far.build(), plaster );
	farMesh.castShadow = false;
	farMesh.receiveShadow = true;
	farMesh.name = 'VillageFar';
	group.add( farMesh );

	group.add( createWindowMesh( windows ) );
	app.windowList = windows;
	group.add( props.build( app ) );

	app.stats = app.stats || {};
	app.stats.buildings = buildings.length;
	app.stats.windows = windows.length;
	app.stats.villageVerts = near.vcount + far.vcount;

	return { group, update: props.needsUpdate ? ( a ) => props.update( a ) : null };

}

// ---------------------------------------------------------------- helpers

const _w = { x: 0, z: 0 };

export function localToWorld( bx, bz, yaw, lx, lz ) {

	const c = Math.cos( yaw ), s = Math.sin( yaw );
	_w.x = bx + lx * c + lz * s;
	_w.z = bz - lx * s + lz * c;
	return _w;

}

export function mkWin( bx, bz, yaw, lx, y, lz, w, h, rnd, door, colorOverride = null, noGlass = false ) {

	const c = colorOverride || pick( rnd, FRAME_COLORS );
	return { bx, bz, yaw, lx, y, lz, w, h, color: c, seed: rnd(), door, shutters: ! door && ! noGlass && rnd() < 0.3, faceYaw: 0, noGlass };

}

/** low parapet walls around a flat roof (with a gap for the stair) */
function addParapet( g, ox, topY, oz, hx, hz, col, rnd ) {

	const ph = 0.45 + rnd() * 0.45, t = 0.12;
	const gapSide = Math.floor( rnd() * 4 );
	const sides = [
		[ ox, oz + hz - t, hx, t ], [ ox, oz - hz + t, hx, t ], [ ox + hx - t, oz, t, hz ], [ ox - hx + t, oz, t, hz ]
	];

	for ( let i = 0; i < 4; i ++ ) {

		const [ x, z, ax, az ] = sides[ i ];
		if ( i === gapSide && rnd() < 0.6 ) {

			// split with a 1 m opening
			if ( ax > az ) {

				const L = ax - 0.5;
				g.roundedBox( x - ax + L / 2, topY + ph / 2, z, L / 2, ph / 2, az, 0.05, col, 0.88, 0, true, topY );

			} else {

				const L = az - 0.5;
				g.roundedBox( x, topY + ph / 2, z - az + L / 2, ax, ph / 2, L / 2, 0.05, col, 0.88, 0, true, topY );

			}

			continue;

		}

		g.roundedBox( x, topY + ph / 2, z, ax, ph / 2, az, 0.05, col, 0.88, 0, true, topY );

	}

}

/**
 * Doors & windows on the sea-facing facade (+Z) and the side walls.
 * `exposed` = visible facade height below the roof that is above ground.
 */
function addOpenings( g, windows, b, yaw, ox, baseY, oz, hx, hz, H, rnd, isMain, buried = 0 ) {

	const floorY = baseY + buried;
	const visibleH = H - buried;
	if ( visibleH < 2.2 ) return;
	const storeys = Math.max( 1, Math.floor( visibleH / 2.9 ) );
	const facadeW = hx * 2;
	const n = Math.max( 1, Math.floor( facadeW / 2.6 ) );

	for ( let st = 0; st < storeys; st ++ ) {

		const y0 = floorY + st * 2.9;

		for ( let i = 0; i < n; i ++ ) {

			if ( rnd() < 0.3 ) continue;
			const lx = ox - hx + ( i + 0.5 ) * ( facadeW / n ) + ( rnd() - 0.5 ) * 0.4;
			const isDoor = st === 0 && rnd() < 0.4;
			const w = isDoor ? 0.95 + rnd() * 0.25 : 0.7 + rnd() * 0.5;
			const h = isDoor ? 2.0 + rnd() * 0.2 : 0.9 + rnd() * 0.5;
			const y = isDoor ? y0 + 0.02 : y0 + 0.95;
			if ( y + h > baseY + H - 0.3 ) continue;
			windows.push( mkWin( b.x, b.z, yaw, lx, y, oz + hz + 0.005, w, h, rnd, isDoor ) );

		}

	}

	// side walls (seen obliquely along the caldera)
	if ( isMain && rnd() < 0.6 ) {

		const side = rnd() < 0.5 ? 1 : - 1;
		const lz = oz + ( rnd() - 0.5 ) * hz;
		const w = 0.7 + rnd() * 0.3, h = 1.0 + rnd() * 0.3;
		if ( floorY + 2.1 < baseY + H - 0.3 ) {

			const win = mkWin( b.x, b.z, yaw, ox + side * ( hx + 0.005 ), floorY + 0.95, lz, w, h, rnd, false );
			win.faceYaw = side * Math.PI / 2;
			windows.push( win );

		}

	}

}

// ---------------------------------------------------------------- windows mesh

function windowGeometry() {

	// unit opening: x ∈ [-0.5, 0.5], y ∈ [0, 1], wall plane z = 0, outward +Z
	const pos = [], nor = [], part = [], idx = [];
	let v = 0;

	function quad( a, b, c, d, n, pt ) {

		for ( const q of [ a, b, c, d ] ) {

			pos.push( q[ 0 ], q[ 1 ], q[ 2 ] ); nor.push( n[ 0 ], n[ 1 ], n[ 2 ] ); part.push( pt );

		}

		idx.push( v, v + 1, v + 2, v, v + 2, v + 3 );
		v += 4;

	}

	const D = - 0.22; // recess depth (relative units, scaled by instance z)
	const f = 0.07; // frame width

	// reveals (plaster)
	quad( [ - 0.5, 0, 0 ], [ - 0.5, 1, 0 ], [ - 0.5, 1, D ], [ - 0.5, 0, D ], [ 1, 0, 0 ], 2 );
	quad( [ 0.5, 0, D ], [ 0.5, 1, D ], [ 0.5, 1, 0 ], [ 0.5, 0, 0 ], [ - 1, 0, 0 ], 2 );
	quad( [ - 0.5, 1, 0 ], [ 0.5, 1, 0 ], [ 0.5, 1, D ], [ - 0.5, 1, D ], [ 0, - 1, 0 ], 2 );
	quad( [ - 0.5, 0, D ], [ 0.5, 0, D ], [ 0.5, 0, 0 ], [ - 0.5, 0, 0 ], [ 0, 1, 0 ], 2 );
	// frame (painted)
	const z = D + 0.02;
	quad( [ - 0.5, 0, z ], [ - 0.5 + f, 0, z ], [ - 0.5 + f, 1, z ], [ - 0.5, 1, z ], [ 0, 0, 1 ], 0 );
	quad( [ 0.5 - f, 0, z ], [ 0.5, 0, z ], [ 0.5, 1, z ], [ 0.5 - f, 1, z ], [ 0, 0, 1 ], 0 );
	quad( [ - 0.5 + f, 1 - f, z ], [ 0.5 - f, 1 - f, z ], [ 0.5 - f, 1, z ], [ - 0.5 + f, 1, z ], [ 0, 0, 1 ], 0 );
	quad( [ - 0.5 + f, 0, z ], [ 0.5 - f, 0, z ], [ 0.5 - f, f, z ], [ - 0.5 + f, f, z ], [ 0, 0, 1 ], 0 );
	// mullions
	quad( [ - 0.02, f, z + 0.005 ], [ 0.02, f, z + 0.005 ], [ 0.02, 1 - f, z + 0.005 ], [ - 0.02, 1 - f, z + 0.005 ], [ 0, 0, 1 ], 0 );
	quad( [ - 0.5 + f, 0.6, z + 0.005 ], [ 0.5 - f, 0.6, z + 0.005 ], [ 0.5 - f, 0.63, z + 0.005 ], [ - 0.5 + f, 0.63, z + 0.005 ], [ 0, 0, 1 ], 0 );
	// glass (or door leaf)
	quad( [ - 0.5 + f, f, D ], [ 0.5 - f, f, D ], [ 0.5 - f, 1 - f, D ], [ - 0.5 + f, 1 - f, D ], [ 0, 0, 1 ], 1 );
	// sill
	quad( [ - 0.58, - 0.03, 0.06 ], [ 0.58, - 0.03, 0.06 ], [ 0.58, 0.0, 0.06 ], [ - 0.58, 0.0, 0.06 ], [ 0, 0, 1 ], 2 );
	quad( [ - 0.58, 0.0, 0.06 ], [ 0.58, 0.0, 0.06 ], [ 0.58, 0.0, 0.0 ], [ - 0.58, 0.0, 0.0 ], [ 0, 1, 0 ], 2 );
	// shutters (folded open against the wall) – part 3, collapsed when not used
	quad( [ - 1.0, 0, 0.03 ], [ - 0.52, 0, 0.03 ], [ - 0.52, 1, 0.03 ], [ - 1.0, 1, 0.03 ], [ 0, 0, 1 ], 3 );
	quad( [ 0.52, 0, 0.03 ], [ 1.0, 0, 0.03 ], [ 1.0, 1, 0.03 ], [ 0.52, 1, 0.03 ], [ 0, 0, 1 ], 3 );

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nor, 3 ) );
	g.setAttribute( 'part', new THREE.Float32BufferAttribute( part, 1 ) );
	g.setIndex( idx );
	return g;

}

export function createWindowMesh( windows ) {

	const geo = windowGeometry();
	const n = windows.length;
	const iColor = new THREE.InstancedBufferAttribute( new Float32Array( n * 4 ), 4 );
	const iInfo = new THREE.InstancedBufferAttribute( new Float32Array( n * 4 ), 4 );
	const mat = createWindowMaterial( iColor, iInfo );
	const mesh = new THREE.InstancedMesh( geo, mat, n );
	mesh.name = 'Windows';
	const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3(), e = new THREE.Euler();

	for ( let i = 0; i < n; i ++ ) {

		const w = windows[ i ];
		const c = Math.cos( w.yaw ), sn = Math.sin( w.yaw );
		t.set( w.bx + w.lx * c + w.lz * sn, w.y, w.bz - w.lx * sn + w.lz * c );
		e.set( 0, w.yaw + w.faceYaw, 0 );
		q.setFromEuler( e );
		// shutters are hidden by squashing their x extent via a negative flag in the shader? – simpler: depth scale only
		s.set( w.w, w.h, 0.6 );
		m.compose( t, q, s );
		mesh.setMatrixAt( i, m );
		iColor.setXYZW( i, w.color[ 0 ], w.color[ 1 ], w.color[ 2 ], w.seed );
		iInfo.setXYZW( i, w.door ? 1 : 0, w.shutters ? 1 : 0, w.noGlass ? 1 : 0, 0 );

	}

	mesh.instanceMatrix.needsUpdate = true;
	mesh.castShadow = false;
	mesh.receiveShadow = true;
	mesh.frustumCulled = false;
	return mesh;

}
