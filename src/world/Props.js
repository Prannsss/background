import * as THREE from 'three/webgpu';
import {
	positionGeometry,
	Fn, vec3, vec4, float, positionLocal, positionWorld, normalWorld, cameraPosition, instancedBufferAttribute, sin,
	mix, smoothstep, length, max, dot, normalize, reflect, pow, abs, mx_noise_float, mx_fractal_noise_float, clamp,
	attribute, uniform
} from 'three/tsl';
import { GeoBuilder } from '../util/GeoBuilder.js';
import { createPropMaterial } from './Materials.js';
import { localToWorld } from './Village.js';
import { U } from '../render/Uniforms.js';
import { skyLUT } from '../render/Atmosphere.js';
import { lampIrradiance, lampOn } from './Lamps.js';

/**
 * Instanced terrace life: round café tables, rattan chairs, parasols, sun
 * loungers, terracotta pots, shrubs, roof pools, satellite dishes, solar
 * water heaters, church bells, lamps. Collected while the village is
 * generated, then emitted as one InstancedMesh per kind.
 */

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _t = new THREE.Vector3(), _e = new THREE.Euler();

class InstanceSet {

	constructor( name ) {

		this.name = name;
		this.mats = [];
		this.colors = [];

	}

	add( x, y, z, yaw, sx, sy, sz, color = null, pitch = 0, roll = 0 ) {

		_t.set( x, y, z );
		_e.set( pitch, yaw, roll, 'YXZ' );
		_q.setFromEuler( _e );
		_s.set( sx, sy, sz );
		this.mats.push( new THREE.Matrix4().compose( _t, _q, _s ) );
		this.colors.push( color || [ 1, 1, 1 ] );

	}

	build( geo, mat, opts = {} ) {

		const n = this.mats.length;
		if ( n === 0 ) return null;
		const mesh = new THREE.InstancedMesh( geo, mat( this ), n );

		for ( let i = 0; i < n; i ++ ) mesh.setMatrixAt( i, this.mats[ i ] );

		mesh.instanceMatrix.needsUpdate = true;
		mesh.castShadow = opts.castShadow ?? true;
		mesh.receiveShadow = true;
		mesh.frustumCulled = false;
		mesh.name = this.name;
		return mesh;

	}

	colorAttribute() {

		const a = new THREE.InstancedBufferAttribute( new Float32Array( this.colors.length * 4 ), 4 );
		this.colors.forEach( ( c, i ) => a.setXYZW( i, c[ 0 ], c[ 1 ], c[ 2 ], c[ 3 ] ?? Math.random() ) );
		return a;

	}

}

// ---------------------------------------------------------------- unit geometries

function geoFrom( fn ) {

	const g = new GeoBuilder();
	g.setFrame( 0, 0, 0, 0 );
	fn( g );
	return g.build();

}

const W = [ 1, 1, 1 ];

export const PropGeo = {

	table: () => geoFrom( ( g ) => {

		g.cylinder( 0, 0.72, 0, 0.36, 0.03, W, 0.5, 0, 0, 24, true );
		g.cylinder( 0, 0, 0, 0.03, 0.72, W, 0.5, 0, 0, 8, false );
		g.cylinder( 0, 0, 0, 0.2, 0.02, W, 0.5, 0, 0, 16, true );

	} ),

	chair: () => geoFrom( ( g ) => {

		// rattan bistro chair: seat, back, legs
		g.box( 0, 0.45, 0, 0.21, 0.025, 0.21, W, 0.9, 0, false );
		g.box( 0, 0.72, - 0.2, 0.2, 0.25, 0.02, W, 0.9, 0, false );
		for ( const [ x, z ] of [ [ - 0.18, - 0.18 ], [ 0.18, - 0.18 ], [ - 0.18, 0.18 ], [ 0.18, 0.18 ] ] ) g.box( x, 0.22, z, 0.015, 0.22, 0.015, W, 0.9, 0, false );

	} ),

	lounger: () => geoFrom( ( g ) => {

		g.box( 0, 0.3, 0.2, 0.32, 0.05, 0.75, W, 0.85, 0, false );
		g.box( 0, 0.52, - 0.75, 0.32, 0.05, 0.3, W, 0.85, 0, false );

	} ),

	umbrellaPole: () => geoFrom( ( g ) => {

		g.cylinder( 0, 0, 0, 0.025, 2.35, [ 0.8, 0.78, 0.72 ], 0.5, 0, 0, 8, false );
		g.cylinder( 0, 0, 0, 0.22, 0.05, [ 0.3, 0.3, 0.3 ], 0.6, 0, 0, 12, true );

	} ),

	canopy: () => {

		// octagonal parasol canopy with scalloped edge, unit radius at y=0 .. apex at 0.35
		const g = new GeoBuilder();
		g.setFrame( 0, 0, 0, 0 );
		const seg = 8, rings = 4;
		const start = g.vcount;

		for ( let j = 0; j <= rings; j ++ ) {

			const r = 1 - j / rings;
			for ( let i = 0; i <= seg * 3; i ++ ) {

				const a = i / ( seg * 3 ) * Math.PI * 2;
				const rib = Math.abs( Math.cos( a * seg / 2 ) );
				const rr = r * ( 0.93 + 0.07 * rib );
				const y = ( 1 - r ) * 0.35 - ( 1 - rib ) * 0.03 * r;
				g.v( Math.cos( a ) * rr, y, Math.sin( a ) * rr, Math.cos( a ) * 0.35, 1, Math.sin( a ) * 0.35, 1, 1, 1, 0.9, 1 - r, 1, 0 );

			}

		}

		const n = seg * 3 + 1;
		for ( let j = 0; j < rings; j ++ ) for ( let i = 0; i < seg * 3; i ++ ) {

			const a = start + j * n + i, b = a + 1, c = a + n, d = c + 1;
			g.tri( a, b, c ); g.tri( b, d, c );

		}

		return g.build();

	},

	pot: () => geoFrom( ( g ) => {

		// terracotta pot (tapered via two stacked cylinders) – plant handled separately
		g.cylinder( 0, 0, 0, 0.17, 0.32, W, 0.85, 0, 0, 14, false );
		g.cylinder( 0, 0.32, 0, 0.21, 0.06, W, 0.85, 0, 0, 14, true );

	} ),

	shrub: () => {

		const g = new THREE.IcosahedronGeometry( 1, 2 );
		const p = g.attributes.position;
		for ( let i = 0; i < p.count; i ++ ) {

			const x = p.getX( i ), y = p.getY( i ), z = p.getZ( i );
			const k = 1 + 0.18 * Math.sin( x * 7 + y * 3 ) * Math.sin( z * 5 - y * 4 );
			p.setXYZ( i, x * k, Math.max( y, - 0.35 ) * k, z * k );

		}

		g.computeVertexNormals();
		return g;

	},

	dish: () => geoFrom( ( g ) => {

		g.dome( 0, 0, 0, 0.42, 0.12, W, 0.4, 0, 0, 4, 18 );
		g.box( 0, - 0.25, 0.1, 0.02, 0.25, 0.02, [ 0.5, 0.5, 0.5 ], 0.5, 3, false );
		g.box( 0, 0.25, 0, 0.012, 0.25, 0.012, [ 0.4, 0.4, 0.4 ], 0.5, 3, false );

	} ),

	bell: () => geoFrom( ( g ) => {

		g.dome( 0, - 0.22, 0, 0.17, 0.25, W, 0.35, 3, 0, 6, 14 );
		g.cylinder( 0, - 0.24, 0, 0.17, 0.03, W, 0.35, 3, 0, 14, false );

	} ),

	bulb: () => new THREE.IcosahedronGeometry( 1, 1 ),

	lampHousing: () => geoFrom( ( g ) => {

		g.box( 0, 0, 0, 0.08, 0.14, 0.08, [ 0.06, 0.06, 0.06 ], 0.6, 3, false );
		g.box( 0, 0.16, 0, 0.11, 0.02, 0.11, [ 0.06, 0.06, 0.06 ], 0.6, 3, false );

	} )

};

// ---------------------------------------------------------------- props collector

const TERRACOTTA = [ 0.42, 0.16, 0.07 ];
const RATTAN = [ 0.42, 0.28, 0.13 ];
const CANOPY_COLS = [ [ 0.88, 0.86, 0.8 ], [ 0.82, 0.76, 0.62 ], [ 0.9, 0.88, 0.84 ], [ 0.75, 0.45, 0.42 ], [ 0.02, 0.12, 0.38 ] ];

export class Props {

	constructor() {

		this.tables = new InstanceSet( 'Tables' );
		this.chairs = new InstanceSet( 'Chairs' );
		this.loungers = new InstanceSet( 'Loungers' );
		this.poles = new InstanceSet( 'UmbrellaPoles' );
		this.canopies = new InstanceSet( 'Canopies' );
		this.pots = new InstanceSet( 'Pots' );
		this.shrubs = new InstanceSet( 'Shrubs' );
		this.dishes = new InstanceSet( 'Dishes' );
		this.bells = new InstanceSet( 'Bells' );
		this.bulbs = new InstanceSet( 'Bulbs' );
		this.housings = new InstanceSet( 'LampHousings' );
		this.blooms = new InstanceSet( 'BougainvilleaBushes' );
		this.misc = new GeoBuilder(); // merged small static parts (pool rims, heaters)
		this.misc.setFrame( 0, 0, 0, 0 );
		this.pools = []; // { x, y, z, yaw, hx, hz }
		this.needsUpdate = false;

	}

	solarHeater( g, x, y, z, rnd ) {

		// cylindrical tank + tilted panel (in the building frame of `g`)
		g.box( x, y + 0.5, z, 0.9, 0.04, 0.6, [ 0.04, 0.06, 0.1 ], 0.25, 3, false );
		g.cylinder( x - 0.9, y + 0.9, z - 0.6, 0.25, 0.04, [ 0.75, 0.75, 0.75 ], 0.4, 3, y, 10, false );
		g.box( x, y + 1.0, z - 0.75, 0.95, 0.25, 0.25, [ 0.78, 0.78, 0.76 ], 0.4, 3, false );
		g.box( x - 0.8, y + 0.25, z, 0.03, 0.25, 0.03, [ 0.4, 0.4, 0.4 ], 0.5, 3, false );
		g.box( x + 0.8, y + 0.25, z, 0.03, 0.25, 0.03, [ 0.4, 0.4, 0.4 ], 0.5, 3, false );

	}

	terrace( b, yaw, topY, hx, hz, rnd, dist ) {

		const n = Math.min( 4, Math.floor( hx * hz / 6 ) );
		const restaurant = rnd() < 0.6;

		for ( let i = 0; i < n; i ++ ) {

			const lx = ( ( i % 2 ) - 0.5 ) * hx * 0.9 + ( rnd() - 0.5 ) * 0.6;
			const lz = ( Math.floor( i / 2 ) - 0.5 ) * hz * 0.9 + ( rnd() - 0.5 ) * 0.6;
			const p = localToWorld( b.x, b.z, yaw, lx, lz );

			if ( restaurant ) {

				this.tables.add( p.x, topY, p.z, rnd() * 6, 1, 1, 1, [ 0.85, 0.84, 0.8 ] );
				const chairs = 2 + Math.floor( rnd() * 3 );

				for ( let c = 0; c < chairs; c ++ ) {

					const a = c / chairs * Math.PI * 2 + rnd() * 0.5;
					const cx = p.x + Math.cos( a ) * 0.62, cz = p.z + Math.sin( a ) * 0.62;
					this.chairs.add( cx, topY, cz, - a - Math.PI / 2 + ( rnd() - 0.5 ) * 0.4, 1, 1, 1, rnd() < 0.7 ? RATTAN : [ 0.85, 0.84, 0.8 ] );

				}

				if ( rnd() < 0.55 ) {

					this.poles.add( p.x, topY, p.z, 0, 1, 1, 1 );
					const r = 1.1 + rnd() * 0.5;
					this.canopies.add( p.x, topY + 2.25, p.z, rnd() * 6, r, r * ( rnd() < 0.3 ? 0.5 : 1 ), r, CANOPY_COLS[ Math.floor( rnd() * CANOPY_COLS.length ) ] );

				}

			} else {

				const ly = yaw + Math.PI;
				this.loungers.add( p.x, topY, p.z, ly + ( rnd() - 0.5 ) * 0.2, 1, 1, 1, [ 0.88, 0.87, 0.84 ] );

			}

		}

		// pots and plants along the parapet
		const pots = Math.floor( rnd() * 4 );

		for ( let i = 0; i < pots; i ++ ) {

			const lx = ( rnd() - 0.5 ) * hx * 1.7;
			const p = localToWorld( b.x, b.z, yaw, lx, hz - 0.45 );
			const s = 0.7 + rnd() * 0.7;
			this.pots.add( p.x, topY, p.z, 0, s, s, s, TERRACOTTA );
			this.shrubs.add( p.x, topY + 0.45 * s, p.z, rnd() * 6, 0.28 * s, 0.32 * s, 0.28 * s, [ 0.06 + rnd() * 0.04, 0.12 + rnd() * 0.06, 0.035 ] );

		}

	}

	pool( b, yaw, topY, hx, hz, rnd ) {

		const phx = hx * 0.62, phz = hz * 0.5;
		const ox = ( rnd() - 0.5 ) * ( hx - phx ) * 1.4, oz = hz - phz - 0.7;
		const g = this.misc;
		g.setFrame( b.x, 0, b.z, yaw );
		const rim = [ 0.85, 0.84, 0.8 ];
		const t = 0.18, h = 0.45;
		g.roundedBox( ox, topY + h / 2, oz + phz + t, phx + 2 * t, h / 2, t, 0.04, rim, 0.6, 2, true, topY );
		g.roundedBox( ox, topY + h / 2, oz - phz - t, phx + 2 * t, h / 2, t, 0.04, rim, 0.6, 2, true, topY );
		g.roundedBox( ox + phx + t, topY + h / 2, oz, t, h / 2, phz, 0.04, rim, 0.6, 2, true, topY );
		g.roundedBox( ox - phx - t, topY + h / 2, oz, t, h / 2, phz, 0.04, rim, 0.6, 2, true, topY );
		const c = localToWorld( b.x, b.z, yaw, ox, oz );
		this.pools.push( { x: c.x, y: topY + h - 0.06, z: c.z, yaw, hx: phx, hz: phz } );

		// loungers beside the pool
		for ( let i = 0; i < 2; i ++ ) {

			const p = localToWorld( b.x, b.z, yaw, ox + ( i - 0.5 ) * phx, oz - phz - 1.4 );
			this.loungers.add( p.x, topY, p.z, yaw + Math.PI, 1, 1, 1, [ 0.88, 0.87, 0.84 ] );

		}

		if ( rnd() < 0.7 ) {

			const p = localToWorld( b.x, b.z, yaw, ox + phx + 1.0, oz - phz - 1.2 );
			this.poles.add( p.x, topY, p.z, 0, 1, 1, 1 );
			this.canopies.add( p.x, topY + 2.25, p.z, rnd(), 1.3, 1.3, 1.3, CANOPY_COLS[ Math.floor( rnd() * 3 ) ] );

		}

	}

	dish( b, yaw, topY, hx, hz, rnd ) {

		const p = localToWorld( b.x, b.z, yaw, ( rnd() - 0.5 ) * hx, - hz * 0.6 );
		this.dishes.add( p.x, topY + 0.55, p.z, yaw + Math.PI * 0.85, 1, 1, 1, [ 0.78, 0.78, 0.76 ], 0.9 );

	}

	bougainvilleaBush( b, yaw, topY, hx, hz, rnd ) {

		// a mass of magenta cascading over a parapet/corner (mid-distance LOD bloom)
		const side = rnd() < 0.5 ? - 1 : 1;
		const p = localToWorld( b.x, b.z, yaw, side * ( hx - 0.3 ), hz - 0.2 );
		const s = 0.8 + rnd() * 1.2;
		this.blooms.add( p.x, topY - 0.3 * s, p.z, rnd() * 6, s * 1.3, s * 1.6, s, [ 0.72, 0.04, 0.32, rnd() ] );

	}

	bell( bx, bz, yaw, lx, y, lz ) {

		const p = localToWorld( bx, bz, yaw, lx, lz );
		this.bells.add( p.x, y, p.z, 0, 1, 1, 1, [ 0.55, 0.38, 0.14 ] );

	}

	bulb( x, y, z, r ) {

		this.bulbs.add( x, y, z, 0, r, r, r, [ 1, 1, 1, Math.random() * 0.4 ] );

	}

	wallLamp( x, y, z ) {

		this.housings.add( x, y - 0.12, z, 0, 1, 1, 1 );
		this.bulb( x, y, z, 0.07 );

	}

	build( app ) {

		const group = new THREE.Group();
		group.name = 'Props';

		const colored = ( opts = {} ) => ( set ) => createPropMaterial( { instanceColor: set.colorAttribute(), ...opts } );

		const add = ( m ) => m && group.add( m );
		add( this.tables.build( PropGeo.table(), colored( { roughness: 0.5 } ) ) );
		add( this.chairs.build( PropGeo.chair(), colored( { roughness: 0.92 } ) ) );
		add( this.loungers.build( PropGeo.lounger(), colored( { roughness: 0.8 } ) ) );
		add( this.poles.build( PropGeo.umbrellaPole(), () => createPropMaterial( { color: [ 0.7, 0.68, 0.62 ], roughness: 0.5 } ) ) );
		add( this.canopies.build( PropGeo.canopy(), ( set ) => canopyMaterial( set.colorAttribute() ) ) );
		add( this.pots.build( PropGeo.pot(), colored( { roughness: 0.9 } ) ) );
		add( this.shrubs.build( PropGeo.shrub(), ( set ) => foliageMaterial( set.colorAttribute() ) ) );
		add( this.dishes.build( PropGeo.dish(), colored( { roughness: 0.35, metalness: 0.2 } ) ) );
		add( this.bells.build( PropGeo.bell(), colored( { roughness: 0.3, metalness: 1 } ) ) );
		add( this.housings.build( PropGeo.lampHousing(), () => createPropMaterial( { color: [ 0.05, 0.05, 0.05 ], roughness: 0.5, metalness: 0.6, lamps: false } ) ) );
		add( this.blooms.build( PropGeo.shrub(), ( set ) => bloomBushMaterial( set.colorAttribute() ) ) );
		add( this.bulbs.build( PropGeo.bulb(), ( set ) => bulbMaterial( set.colorAttribute() ), { castShadow: false } ) );

		if ( this.misc.vcount > 0 ) {

			const m = new THREE.Mesh( this.misc.build(), app.plasterMaterial || createPropMaterial( { color: [ 0.85, 0.84, 0.8 ], roughness: 0.6 } ) );
			m.castShadow = true; m.receiveShadow = true; m.name = 'PoolRims';
			group.add( m );

		}

		if ( this.pools.length ) group.add( createPools( this.pools ) );

		return group;

	}

}

// ---------------------------------------------------------------- special materials

function canopyMaterial( ic ) {

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.9, side: THREE.DoubleSide } );
	const col = instancedBufferAttribute( ic );
	mat.colorNode = col.xyz;
	// fabric flutter in the wind, stronger at the rim
	mat.positionNode = Fn( () => {

		// NB: in r187 the instance transform is applied *before* positionNode, so
		// positionLocal is already instanced – local quantities come from positionGeometry.
		const g = positionGeometry;
		const r = length( g.xz );
		const ph = U.time.mul( 3.1 ).add( col.w.mul( 40 ) ).add( g.x.mul( 3 ) );
		const flutter = sin( ph ).mul( 0.025 ).add( sin( ph.mul( 2.3 ).add( 1.7 ) ).mul( 0.012 ) ).mul( r ).mul( U.windStrength );
		return positionLocal.add( vec3( 0, flutter, 0 ) );

	} )();
	// sunlight glowing through the fabric
	mat.emissiveNode = col.xyz.mul( U.sunColor ).mul( max( U.sunDir.y, 0 ) ).mul( 0.035 ).add( col.xyz.mul( lampIrradiance( positionWorld, normalWorld ) ).mul( 0.3 ) );
	return mat;

}

function foliageMaterial( ic ) {

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.8 } );
	const col = instancedBufferAttribute( ic );
	mat.colorNode = Fn( () => {

		const n = mx_noise_float( positionWorld.mul( 9.0 ) ).mul( 0.5 ).add( 0.5 );
		return col.xyz.mul( mix( 0.55, 1.3, n ) );

	} )();
	mat.positionNode = Fn( () => {

		const sway = sin( U.time.mul( 1.7 ).add( col.w.mul( 30 ) ) ).mul( 0.04 ).mul( U.windStrength ).mul( max( positionGeometry.y, 0 ) );
		return positionLocal.add( vec3( sway, 0, sway.mul( 0.5 ) ) );

	} )();
	mat.emissiveNode = col.xyz.mul( lampIrradiance( positionWorld, normalWorld ) ).mul( 0.3 );
	return mat;

}

/** distant bougainvillea masses: magenta bracts speckled with green leaves */
function bloomBushMaterial( ic ) {

	const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.75 } );
	const col = instancedBufferAttribute( ic );
	const speck = Fn( () => {

		const n = mx_noise_float( positionWorld.mul( 6.0 ) );
		const n2 = mx_noise_float( positionWorld.mul( 21.0 ) );
		const leaf = vec3( 0.05, 0.11, 0.03 );
		const magenta = mix( vec3( 0.62, 0.02, 0.26 ), vec3( 0.85, 0.12, 0.45 ), n2.mul( 0.5 ).add( 0.5 ) );
		return mix( magenta, leaf, smoothstep( 0.1, 0.45, n ) );

	} )();
	mat.colorNode = speck;
	mat.positionNode = Fn( () => {

		const sway = sin( U.time.mul( 1.3 ).add( col.w.mul( 30 ) ) ).mul( 0.03 ).mul( U.windStrength ).mul( positionGeometry.y.add( 1 ) );
		return positionLocal.add( vec3( sway, 0, 0 ) );

	} )();
	// thin bracts transmit light
	mat.emissiveNode = speck.mul( U.sunColor ).mul( 0.02 ).add( speck.mul( lampIrradiance( positionWorld, normalWorld ) ).mul( 0.3 ) );
	return mat;

}

/** lamp bulbs: emissive, brightness follows each lamp's own switch-on threshold */
function bulbMaterial( ic ) {

	const mat = new THREE.MeshBasicNodeMaterial();
	const col = instancedBufferAttribute( ic );
	mat.colorNode = Fn( () => {

		const on = lampOn( col.w );
		const warm = vec3( 1.0, 0.62, 0.3 );
		const glass = vec3( 0.75, 0.73, 0.7 ).mul( U.sunColor.mul( max( U.sunDir.y, 0 ).mul( 0.5 ) ).add( U.skyIrr ) ).mul( 0.16 );
		return mix( glass, warm.mul( 40.0 ), on );

	} )();
	mat.fog = true;
	return mat;

}

/** roof-top pools: turquoise water with sky reflection, sun glints, animated caustics */
function createPools( pools ) {

	const g = new GeoBuilder();

	for ( const p of pools ) {

		g.setFrame( p.x, 0, p.z, p.yaw );
		g.quad( [ - p.hx, p.y, - p.hz ], [ p.hx, p.y, - p.hz ], [ p.hx, p.y, p.hz ], [ - p.hx, p.y, p.hz ], [ 0, 1, 0 ], [ 1, 1, 1 ], 0.05, 0 );

	}

	const mat = new THREE.MeshBasicNodeMaterial();
	mat.colorNode = Fn( () => {

		const P = positionWorld;
		const V = normalize( cameraPosition.sub( P ) );
		const t = U.time;
		const nx = mx_noise_float( vec3( P.xz.mul( 1.6 ), t.mul( 0.6 ) ) );
		const nz = mx_noise_float( vec3( P.xz.mul( 1.6 ).add( 9.1 ), t.mul( 0.6 ) ) );
		const N = normalize( vec3( nx.mul( 0.06 ), 1, nz.mul( 0.06 ) ) );
		const F = float( 0.02 ).add( pow( float( 1 ).sub( max( dot( N, V ), 0 ) ), 5 ).mul( 0.98 ) );
		const R = reflect( V.negate(), N );
		const sky = skyLUT( normalize( vec3( R.x, abs( R.y ), R.z ) ) );
		// caustics on the pool floor
		const c = abs( mx_fractal_noise_float( vec3( P.xz.mul( 2.2 ), t.mul( 0.5 ) ), 3, 2.0, 0.5 ) );
		const caustic = smoothstep( 0.25, 0.0, c ).mul( 0.6 );
		const light = U.sunColor.mul( max( U.sunDir.y, 0 ) ).add( U.skyIrr ).add( U.moonColor.mul( max( U.moonDir.y, 0 ) ) );
		const body = vec3( 0.05, 0.42, 0.52 ).mul( light ).mul( float( 1 ).add( caustic ) ).div( Math.PI );
		// underwater pool lights at night
		const poolLight = vec3( 0.1, 0.6, 0.75 ).mul( U.night ).mul( 0.25 );
		const H = normalize( U.sunDir.add( V ) );
		const spec = U.sunColor.mul( pow( max( dot( N, H ), 0 ), 900 ) ).mul( 6 );
		return mix( body.add( poolLight ), sky, F ).add( spec );

	} )();

	const mesh = new THREE.Mesh( g.build(), mat );
	mesh.name = 'Pools';
	mesh.receiveShadow = false;
	return mesh;

}
