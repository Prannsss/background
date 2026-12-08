import * as THREE from 'three/webgpu';
import { GeoBuilder } from '../util/GeoBuilder.js';
import { mulberry32 } from '../util/noise.js';
import { getPlasterMaterial, createPropMaterial } from './Materials.js';
import { Props } from './Props.js';
import { addLamp } from './Lamps.js';
import { createWindowMesh, mkWin } from './Village.js';

/**
 * Hand-composed foreground reproducing the reference photograph's viewpoint:
 * the camera stands on a whitewashed landing at the top of a stone stair
 * that descends along an ochre wall on the left; a tall white gate pillar,
 * low rounded parapets, a cream church dome with its cross, and a
 * restaurant terrace a storey below with rattan chairs, white tables,
 * parasols, potted agaves, black iron railings and string lights.
 *
 * Coordinates are camera-relative: +X right, −Z forward, y = 0 at the landing floor.
 */

const WHITE = [ 0.87, 0.86, 0.83 ];
const WHITE_WARM = [ 0.86, 0.83, 0.77 ];
const OCHRE = [ 0.80, 0.58, 0.22 ];
const STONE = [ 0.62, 0.52, 0.40 ];
const CREAM_DOME = [ 0.66, 0.55, 0.40 ];
const IRON = [ 0.03, 0.03, 0.03 ];
const BRASS = [ 0.75, 0.62, 0.30 ];

export class Foreground {

	constructor( app ) {

		const rnd = mulberry32( 77 );
		const base = app.cameraBase;
		const F0 = base.y - 1.65; // landing floor
		const ox = base.x, oz = base.z;
		const g = new GeoBuilder();
		const rails = new GeoBuilder();
		g.setFrame( ox, F0, oz, 0 );
		rails.setFrame( ox, F0, oz, 0 );
		const props = new Props();
		const windows = [];

		const TER = - 4.6; // restaurant terrace level (relative)

		// ---------------- landing (camera stands here) + massive supporting block
		g.roundedBox( 0.2, - 4.0, 0.5, 3.2, 4.0, 3.0, 0.08, WHITE, 0.85, 2, true, - 8 );
		g.box( 0.2, 0.01, 0.5, 3.1, 0.01, 2.9, STONE, 0.75, 2 );

		// low rounded parapet along the landing's front edge (bottom of frame)
		g.roundedBox( 0.9, 0.28, - 2.38, 2.4, 0.28, 0.17, 0.12, WHITE, 0.88, 0, true, 0 );
		// thick wall coming toward the camera on the right (bottom-right corner of the photo)
		g.roundedBox( 3.25, 0.42, - 0.6, 0.2, 0.42, 1.95, 0.14, WHITE, 0.88, 0, true, 0 );

		// ---------------- stone stair descending forward-left along the ochre wall
		const stairX = - 3.6, steps = 15, rise = 0.27, run = 0.34;

		for ( let i = 0; i < steps; i ++ ) {

			const top = - ( i + 1 ) * rise + 0.02;
			const z = - 1.3 - i * run;
			// tread (stone) with whitewashed nosing
			g.box( stairX, ( top + TER - 0.5 ) / 2, z, 1.25, ( top - TER + 0.5 ) / 2, run / 2 + 0.005, STONE, 0.8, 2, true, TER - 0.5 );
			g.box( stairX, top + 0.012, z + run / 2 - 0.03, 1.25, 0.014, 0.035, WHITE, 0.85, 0 );

		}

		// landing → stair top slab
		g.box( stairX, - 0.12, - 0.2, 1.25, 0.14, 1.0, STONE, 0.8, 2 );

		// ochre wall on the left of the stair, stepping down with it
		for ( let i = 0; i < 6; i ++ ) {

			const z0 = - 0.4 - i * 0.95;
			const top = 1.1 - i * 0.82;
			g.roundedBox( stairX - 1.45, ( top + TER - 0.4 ) / 2, z0, 0.22, ( top - TER + 0.4 ) / 2, 0.5, 0.1, OCHRE, 0.9, 0, true, TER - 0.4 );

		}

		// taller ochre building behind the wall (left edge of frame)
		g.roundedBox( stairX - 4.4, 1.8, - 2.0, 2.7, 4.6, 3.2, 0.15, OCHRE, 0.9, 0, true, - 2.8 );
		windows.push( mkWin( ox + stairX - 1.7, oz - 3.0, - Math.PI / 2 + Math.PI, 0, F0 + 0.9, 0, 0.8, 1.2, rnd, false, [ 0.02, 0.15, 0.48 ] ) );

		// ---------------- tall white gate pillar with capital (centre-left)
		const px = - 1.85, pz = - 3.3;
		g.roundedBox( px, ( 2.2 + TER ) / 2, pz, 0.34, ( 2.2 - TER ) / 2, 0.34, 0.06, WHITE, 0.86, 0, true, TER );
		g.roundedBox( px, 2.32, pz, 0.44, 0.12, 0.44, 0.04, WHITE, 0.86, 0, true, TER );
		// arch springing from the pillar to the ochre wall (gateway over the stair)
		g.vault( ( px + stairX - 1.4 ) / 2, 1.55, pz, ( stairX - 1.4 - px ) / - 2 + 0.05, 0.6, 0.3, WHITE, 0.86, TER, 14 );
		g.roundedBox( ( px + stairX - 1.4 ) / 2, 2.35, pz, ( px - stairX + 1.4 ) / 2 + 0.3, 0.12, 0.32, 0.05, WHITE, 0.86, 0, true, TER );

		// ---------------- restaurant terrace below
		const terrace = { x0: - 2.0, x1: 9.0, z0: - 3.0, z1: - 17.0 };
		g.box( ( terrace.x0 + terrace.x1 ) / 2, TER - 2, ( terrace.z0 + terrace.z1 ) / 2, ( terrace.x1 - terrace.x0 ) / 2, 2, ( terrace.z0 - terrace.z1 ) / 2, WHITE, 0.8, 2, true, TER - 4 );
		g.box( ( terrace.x0 + terrace.x1 ) / 2, TER + 0.01, ( terrace.z0 + terrace.z1 ) / 2, ( terrace.x1 - terrace.x0 ) / 2 - 0.05, 0.01, ( terrace.z0 - terrace.z1 ) / 2 - 0.05, [ 0.80, 0.78, 0.73 ], 0.7, 2 );
		// retaining wall under the landing facing the terrace (with a door + window)
		g.roundedBox( 0.6, ( TER - 0 ) / 2 - 0.05, - 2.75, 3.0, - TER / 2, 0.2, 0.08, WHITE_WARM, 0.88, 0, true, TER );
		windows.push( mkWin( ox + 1.5, oz - 2.97, 0, 0, F0 + TER + 0.02, 0, 1.0, 2.1, rnd, true, [ 0.02, 0.18, 0.5 ] ) );
		windows.push( mkWin( ox - 0.6, oz - 2.97, 0, 0, F0 + TER + 1.0, 0, 0.8, 1.1, rnd, false, [ 0.02, 0.18, 0.5 ] ) );

		// terrace perimeter: low white wall + black iron railing
		const edge = ( x0, z0, x1, z1 ) => {

			const len = Math.hypot( x1 - x0, z1 - z0 );
			const ang = Math.atan2( x1 - x0, z1 - z0 );
			g.setFrame( ox + ( x0 + x1 ) / 2, F0, oz + ( z0 + z1 ) / 2, ang );
			g.roundedBox( 0, TER + 0.3, 0, 0.16, 0.3, len / 2, 0.06, WHITE, 0.88, 0, true, TER );
			rails.setFrame( ox + ( x0 + x1 ) / 2, F0, oz + ( z0 + z1 ) / 2, ang );
			rails.box( 0, TER + 1.12, 0, 0.025, 0.02, len / 2, IRON, 0.45, 3, false );
			rails.box( 0, TER + 0.68, 0, 0.012, 0.012, len / 2, IRON, 0.45, 3, false );
			const n = Math.floor( len / 0.13 );
			for ( let i = 0; i <= n; i ++ ) rails.box( 0, TER + 0.86, - len / 2 + i * len / n, 0.008, 0.26, 0.008, IRON, 0.5, 3, false );
			for ( let i = 0; i <= Math.floor( len / 1.8 ); i ++ ) rails.box( 0, TER + 0.86, - len / 2 + i * 1.8, 0.02, 0.27, 0.02, IRON, 0.45, 3, false );
			g.setFrame( ox, F0, oz, 0 );
			rails.setFrame( ox, F0, oz, 0 );

		};

		edge( terrace.x1, terrace.z0, terrace.x1 + 1.5, terrace.z1 );
		edge( terrace.x1 + 1.5, terrace.z1, terrace.x0 - 3, terrace.z1 - 1 );

		// tables / chairs / parasols / pots on the terrace
		const tablePos = [ [ 1.2, - 6.2 ], [ 3.6, - 5.4 ], [ 6.4, - 6.8 ], [ 2.4, - 9.0 ], [ 5.2, - 9.8 ], [ 7.8, - 11.0 ], [ 1.0, - 12.0 ], [ 4.2, - 13.2 ], [ 7.0, - 14.6 ] ];

		for ( const [ x, z ] of tablePos ) {

			const tx = ox + x + ( rnd() - 0.5 ) * 0.3, tz = oz + z + ( rnd() - 0.5 ) * 0.3, ty = F0 + TER;
			props.tables.add( tx, ty, tz, rnd() * 6, 1, 1, 1, [ 0.88, 0.87, 0.84 ] );
			const nc = 2 + Math.floor( rnd() * 3 );

			for ( let c = 0; c < nc; c ++ ) {

				const a = c / nc * Math.PI * 2 + rnd() * 0.6;
				props.chairs.add( tx + Math.cos( a ) * 0.64, ty, tz + Math.sin( a ) * 0.64, - a - Math.PI / 2 + ( rnd() - 0.5 ) * 0.5, 1, 1, 1, [ 0.45, 0.30, 0.14 ] );

			}

		}

		// folded parasols (as in the photo) – tall thin cones
		for ( const [ x, z ] of [ [ 2.4, - 7.6 ], [ 6.0, - 12.4 ] ] ) {

			props.poles.add( ox + x, F0 + TER, oz + z, 0, 1, 1, 1 );
			props.canopies.add( ox + x, F0 + TER + 1.25, oz + z, 0, 0.16, 3.0, 0.16, [ 0.88, 0.86, 0.8 ] );

		}

		// pots: terracotta along the walls + an agave in a big pot
		for ( let i = 0; i < 6; i ++ ) {

			const x = - 1.4 + rnd() * 9, z = - 3.4 - rnd() * 0.4;
			const s = 0.8 + rnd() * 0.6;
			props.pots.add( ox + x, F0 + TER, oz + z, 0, s, s, s, [ 0.42, 0.16, 0.07 ] );
			props.shrubs.add( ox + x, F0 + TER + 0.45 * s, oz + z, rnd() * 6, 0.3 * s, 0.35 * s, 0.3 * s, [ 0.07, 0.13, 0.04 ] );

		}

		// pots on the landing parapet (close to camera, bottom of frame)
		props.pots.add( ox + 2.6, F0 + 0.56, oz - 2.38, 0, 0.75, 0.75, 0.75, [ 0.45, 0.18, 0.08 ] );
		props.shrubs.add( ox + 2.6, F0 + 0.95, oz - 2.38, 1, 0.25, 0.3, 0.25, [ 0.08, 0.14, 0.04 ] );

		// ---------------- cream church dome with cross (centre-left, below)
		const dx = - 4.6, dz = - 13.5, dr = 2.6;
		const dBase = TER - 1.0;
		g.roundedBox( dx, ( dBase + TER - 4 ) / 2, dz, dr + 0.6, ( dBase - TER + 4 ) / 2, dr + 0.6, 0.12, WHITE, 0.86, 0, true, TER - 4 );
		g.cylinder( dx, dBase, dz, dr, 0.9, WHITE, 0.86, 0, TER - 4, 36, false );
		g.dome( dx, dBase + 0.9, dz, dr, dr * 1.05, CREAM_DOME, 0.8, 0, TER - 4, 16, 40 );
		g.cylinder( dx, dBase + 0.9 + dr * 1.05 - 0.05, dz, 0.18, 0.35, WHITE, 0.8, 0, TER, 12, true );
		g.box( dx, dBase + 1.25 + dr * 1.05 + 0.55, dz, 0.035, 0.55, 0.035, BRASS, 0.35, 3, false );
		g.box( dx, dBase + 1.25 + dr * 1.05 + 0.78, dz, 0.24, 0.035, 0.035, BRASS, 0.35, 3, false );

		// ---------------- building block on the right (rooftop below the camera)
		g.roundedBox( 6.2, - 2.6, 2.0, 2.8, 2.6, 4.0, 0.14, WHITE, 0.88, 0, true, - 5.2 );
		g.roundedBox( 6.2, 0.25, 4.0 - 4.0 + 0.0 - 3.8, 2.8, 0.25, 0.15, 0.08, WHITE, 0.88, 0, true, 0 );
		props.dishes.add( ox + 7.2, F0 + 0.7, oz - 0.5, Math.PI * 0.9, 1.1, 1.1, 1.1, [ 0.8, 0.8, 0.78 ], 0.9 );

		// diagonal steel handrail on the right (bottom-right of the photo)
		rails.setFrame( ox + 4.3, F0, oz - 2.2, - 0.5 );
		rails.box( 0, 0.95, 0, 0.022, 0.022, 1.6, [ 0.7, 0.7, 0.68 ], 0.25, 3, false );
		rails.box( 0, 0.5, - 1.4, 0.02, 0.45, 0.02, [ 0.7, 0.7, 0.68 ], 0.25, 3, false );
		rails.box( 0, 0.5, 1.4, 0.02, 0.45, 0.02, [ 0.7, 0.7, 0.68 ], 0.25, 3, false );

		// overhead pergola beam (top-left corner – carries the bougainvillea)
		rails.setFrame( ox, F0, oz, 0 );
		rails.box( - 2.3, 3.05, - 2.4, 1.6, 0.07, 0.07, [ 0.22, 0.13, 0.07 ], 0.8, 0, false );
		rails.box( - 3.2, 3.05, - 1.2, 0.07, 0.07, 1.4, [ 0.22, 0.13, 0.07 ], 0.8, 0, false );

		// ---------------- string lights over the terrace + wall lamps
		const strands = [ [ [ - 1.0, 2.2, - 3.2 ], [ 9.0, - 1.6, - 9.5 ] ], [ [ - 1.0, 2.2, - 3.2 ], [ 6.5, - 1.8, - 16.0 ] ], [ [ 9.0, - 1.6, - 9.5 ], [ 6.5, - 1.8, - 16.0 ] ] ];

		for ( const [ a, b ] of strands ) {

			const n = 22;

			for ( let i = 1; i < n; i ++ ) {

				const t = i / n;
				const sag = Math.sin( t * Math.PI ) * 0.7;
				const x = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, y = a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t - sag, z = a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * t;
				props.bulb( ox + x, F0 + y, oz + z, 0.035 );
				// cable segment
				const t2 = ( i + 1 ) / n, sag2 = Math.sin( t2 * Math.PI ) * 0.7;
				const x2 = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t2, y2 = a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t2 - sag2, z2 = a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * t2;
				const len = Math.hypot( x2 - x, y2 - y, z2 - z );
				const yaw = Math.atan2( x2 - x, z2 - z );
				const pitch = - Math.asin( ( y2 - y ) / len );
				props.housings.add( ox + ( x + x2 ) / 2, F0 + ( y + y2 ) / 2 + 0.12, oz + ( z + z2 ) / 2, yaw, 0.06, 0.06, len * 3.6, null, pitch );

			}

			const mid = [ ( a[ 0 ] + b[ 0 ] ) / 2, ( a[ 1 ] + b[ 1 ] ) / 2 - 0.7, ( a[ 2 ] + b[ 2 ] ) / 2 ];
			addLamp( ox + mid[ 0 ], F0 + mid[ 1 ], oz + mid[ 2 ], 0.0 );

		}

		props.wallLamp( ox + 2.7, F0 + TER + 2.3, oz - 2.5 );
		addLamp( ox + 2.7, F0 + TER + 2.3, oz - 2.4, 0.05 );
		props.wallLamp( ox + stairX - 1.2, F0 + 0.2, oz - 3.6 );
		addLamp( ox + stairX - 1.0, F0 + 0.2, oz - 3.6, 0.0 );
		addLamp( ox + 0.5, F0 + 2.6, oz + 0.3, 0.1 );

		// ---------------- build
		this.group = new THREE.Group();
		this.group.name = 'Foreground';
		const mesh = new THREE.Mesh( g.build(), getPlasterMaterial() );
		mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'ForegroundStructure';
		this.group.add( mesh );
		const railMesh = new THREE.Mesh( rails.build(), getPlasterMaterial() );
		railMesh.castShadow = true; railMesh.receiveShadow = true; railMesh.name = 'Railings';
		this.group.add( railMesh );
		this.group.add( props.build( app ) );
		this.group.add( createWindowMesh( windows ) );

		// anchor points for the bougainvillea
		this.anchors = {
			pergola: new THREE.Vector3( ox - 2.3, F0 + 3.0, oz - 2.4 ),
			leftWall: new THREE.Vector3( ox + stairX - 1.45, F0 + 1.1, oz - 1.2 ),
			rightParapet: new THREE.Vector3( ox + 2.9, F0 + 0.56, oz - 2.4 ),
			terraceWall: new THREE.Vector3( ox + 9.8, F0 + TER + 0.6, oz - 6.0 ),
			floor: F0
		};

	}

}
