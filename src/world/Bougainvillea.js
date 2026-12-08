import * as THREE from 'three/webgpu';
import {
	Fn, vec3, vec4, float, attribute, positionLocal, normalLocal, positionWorld, cameraPosition, instancedBufferAttribute,
	sin, cos, cross, dot, normalize, max, pow, mix, smoothstep, transformNormalToView, abs, mx_noise_float, clamp, uv
} from 'three/tsl';
import { mulberry32 } from '../util/noise.js';
import { U } from '../render/Uniforms.js';
import { lampIrradiance } from './Lamps.js';

/**
 * Foreground bougainvillea.
 *
 * Branches are grown procedurally (gravity-drooping, recursive side shoots)
 * from anchor points on the pergola, the stair wall and the parapets. Along
 * each shoot we place instanced leaves and dense clusters of flowers. Each
 * flower is three papery, cupped, veined bracts around tiny cream florets –
 * real geometry, not billboards.
 *
 * Instances carry their own position / quaternion / scale / flexibility in
 * instanced attributes (instance matrices stay identity), so wind is
 * applied in world space on the GPU: a slow sway proportional to the
 * distance from the anchor plus per-leaf / per-bract flutter, driven by the
 * global wind & gust uniforms. Bracts and leaves are thin: light coming from
 * behind is transmitted (translucency term), which makes them glow when
 * backlit at golden hour.
 */

const rotByQuat = ( v, q ) => v.add( cross( q.xyz, cross( q.xyz, v ).add( v.mul( q.w ) ) ).mul( 2 ) );

/** world-space wind displacement shared by branches, leaves and flowers */
const windOffset = ( p, flex, phase ) => {

	const t = U.time;
	const w = U.windDir;
	const s = U.windStrength;
	const sway = sin( t.mul( 1.15 ).add( phase ).add( p.x.mul( 0.7 ) ) ).mul( 0.55 ).add( sin( t.mul( 2.3 ).add( phase.mul( 1.7 ) ) ).mul( 0.25 ) ).add( U.gust.mul( 0.9 ) );
	const amp = flex.mul( flex ).mul( 0.07 ).mul( s );
	return vec3( w.x.mul( sway ), sin( t.mul( 1.7 ).add( phase ) ).mul( 0.25 ).sub( 0.1 ), w.y.mul( sway ) ).mul( amp );

};

// ---------------------------------------------------------------- unit geometry

function bractGeometry() {

	// one flower = 3 bracts (cupped, heart-shaped) + 3 florets; part attribute: 0 bract, 1 floret
	const pos = [], nor = [], uvs = [], part = [], idx = [];
	const NU = 5, NV = 6;

	for ( let b = 0; b < 3; b ++ ) {

		const rot = b / 3 * Math.PI * 2;
		const start = pos.length / 3;

		for ( let j = 0; j <= NV; j ++ ) {

			const v = j / NV; // base -> tip
			for ( let i = 0; i <= NU; i ++ ) {

				const u = i / NU * 2 - 1;
				// heart / teardrop outline: widest at 55%, pointed tip
				const width = Math.sin( Math.PI * Math.pow( v, 0.85 ) ) * ( 0.55 + 0.25 * v ) * ( 1 - 0.25 * v * v );
				const x = u * width * 0.5;
				const along = v * 1.0;
				// cupping (concave toward the flower axis) + outward flare
				const cup = ( 1 - u * u ) * 0.12 * Math.sin( Math.PI * v );
				const lift = 0.55 * along + 0.25 * along * along;
				const px = x, py = lift - cup, pz = along * 0.75;
				// rotate around flower axis (y)
				const cr = Math.cos( rot ), sr = Math.sin( rot );
				pos.push( px * cr + pz * sr, py, - px * sr + pz * cr );
				const nx = - u * 0.3, ny = 1, nz = - 0.6;
				const nl = Math.hypot( nx, ny, nz );
				nor.push( ( nx * cr + nz * sr ) / nl, ny / nl, ( - nx * sr + nz * cr ) / nl );
				uvs.push( u * 0.5 + 0.5, v );
				part.push( 0 );

			}

		}

		for ( let j = 0; j < NV; j ++ ) for ( let i = 0; i < NU; i ++ ) {

			const a = start + j * ( NU + 1 ) + i, c = a + NU + 1;
			idx.push( a, a + 1, c, a + 1, c + 1, c );

		}

	}

	// tiny cream florets (thin tubes approximated by narrow quads crossing)
	for ( let f = 0; f < 3; f ++ ) {

		const a = f / 3 * Math.PI * 2 + 0.5;
		const ox = Math.cos( a ) * 0.06, oz = Math.sin( a ) * 0.06;
		const s = pos.length / 3;
		const quad = [ [ - 0.03, 0, 0 ], [ 0.03, 0, 0 ], [ 0.03, 0.55, 0 ], [ - 0.03, 0.55, 0 ] ];

		for ( const q of quad ) {

			pos.push( ox + q[ 0 ] * Math.cos( a ), q[ 1 ], oz + q[ 0 ] * Math.sin( a ) );
			nor.push( - Math.sin( a ), 0.2, Math.cos( a ) );
			uvs.push( 0.5, q[ 1 ] );
			part.push( 1 );

		}

		idx.push( s, s + 1, s + 2, s, s + 2, s + 3 );

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nor, 3 ) );
	g.setAttribute( 'uv', new THREE.Float32BufferAttribute( uvs, 2 ) );
	g.setAttribute( 'part', new THREE.Float32BufferAttribute( part, 1 ) );
	g.setIndex( idx );
	return g;

}

function leafGeometry() {

	const pos = [], nor = [], uvs = [], idx = [];
	const NU = 4, NV = 7;

	for ( let j = 0; j <= NV; j ++ ) {

		const v = j / NV;
		for ( let i = 0; i <= NU; i ++ ) {

			const u = i / NU * 2 - 1;
			const width = Math.sin( Math.PI * Math.pow( v, 0.7 ) ) * 0.42;
			const x = u * width;
			const fold = Math.abs( u ) * width * 0.35; // V-shaped midrib fold
			const droop = - v * v * 0.25;
			pos.push( x, fold + droop, v );
			nor.push( - u * 0.35, 1, 0.2 );
			uvs.push( u * 0.5 + 0.5, v );

		}

	}

	for ( let j = 0; j < NV; j ++ ) for ( let i = 0; i < NU; i ++ ) {

		const a = j * ( NU + 1 ) + i, c = a + NU + 1;
		idx.push( a, a + 1, c, a + 1, c + 1, c );

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nor, 3 ) );
	g.setAttribute( 'uv', new THREE.Float32BufferAttribute( uvs, 2 ) );
	g.setIndex( idx );
	g.computeVertexNormals();
	return g;

}

// ---------------------------------------------------------------- materials

function instancedMaterial( kind, attrs ) {

	const iPos = instancedBufferAttribute( attrs.pos ); // xyz + flex
	const iQuat = instancedBufferAttribute( attrs.quat );
	const iData = instancedBufferAttribute( attrs.data ); // scale, phase, hue, shade

	const mat = new THREE.MeshStandardNodeMaterial( { side: THREE.DoubleSide, roughness: kind === 'leaf' ? 0.55 : 0.7 } );

	const flex = iPos.w;
	const phase = iData.y;

	mat.positionNode = Fn( () => {

		const local = positionLocal.mul( iData.x );
		// per-organ flutter: bracts / leaves twist around their attachment
		const fl = sin( U.time.mul( 6.0 ).add( phase.mul( 11.0 ) ) ).mul( 0.12 ).mul( U.windStrength.mul( 0.6 ).add( U.gust ) );
		const twisted = vec3( local.x, local.y.add( local.z.mul( fl ) ), local.z.sub( local.y.mul( fl ) ) );
		const world = rotByQuat( twisted, iQuat ).add( iPos.xyz );
		return world.add( windOffset( iPos.xyz, flex, phase ) );

	} )();

	mat.normalNode = Fn( () => transformNormalToView( normalize( rotByQuat( normalLocal, iQuat ) ) ) )();

	const part = kind === 'flower' ? attribute( 'part', 'float' ) : float( 0 );

	const albedo = Fn( () => {

		const st = uv();

		if ( kind === 'leaf' ) {

			const base = mix( vec3( 0.035, 0.09, 0.022 ), vec3( 0.09, 0.17, 0.035 ), iData.z );
			const midrib = smoothstep( 0.06, 0.0, abs( st.x.sub( 0.5 ) ) ).mul( 0.5 );
			const veins = smoothstep( 0.85, 1.0, sin( st.y.mul( 28.0 ).sub( abs( st.x.sub( 0.5 ) ).mul( 30.0 ) ) ) ).mul( 0.15 );
			return base.mul( float( 1 ).add( midrib ).add( veins ) ).mul( iData.w );

		}

		// bract: magenta / fuchsia / purple-pink with paler base and dark veins
		const hue = iData.z;
		const magenta = mix( vec3( 0.55, 0.012, 0.20 ), vec3( 0.75, 0.035, 0.32 ), hue );
		const purple = vec3( 0.42, 0.02, 0.30 );
		const col = mix( magenta, purple, smoothstep( 0.75, 1.0, hue ) ).toVar();
		const baseFade = smoothstep( 0.0, 0.35, st.y );
		col.assign( mix( vec3( 0.75, 0.42, 0.40 ), col, baseFade.mul( 0.6 ).add( 0.4 ) ) );
		const veins = smoothstep( 0.92, 1.0, sin( abs( st.x.sub( 0.5 ) ).mul( 50.0 ).add( st.y.mul( 8.0 ) ) ) ).mul( 0.25 );
		col.mulAssign( float( 1 ).sub( veins ).mul( iData.w ) );
		const floret = vec3( 0.85, 0.82, 0.62 );
		return mix( col, floret, part );

	} )();

	mat.colorNode = albedo;
	mat.roughnessNode = kind === 'leaf' ? float( 0.45 ) : float( 0.65 );

	// diffuse transmission (thin translucent organs) + lamps at night
	mat.emissiveNode = Fn( () => {

		const V = normalize( positionWorld.sub( cameraPosition ) );
		const back = pow( max( dot( V, U.sunDir ), 0 ), 2.5 ).mul( 0.8 ).add( 0.12 );
		const trans = kind === 'leaf' ? vec3( 0.5, 0.8, 0.25 ) : vec3( 1.0, 0.5, 0.7 );
		const sunT = U.sunColor.mul( back ).mul( trans ).mul( kind === 'leaf' ? 0.035 : 0.09 );
		const moonT = U.moonColor.mul( 0.06 );
		return albedo.mul( sunT.add( moonT ).add( lampIrradiance( positionWorld, vec3( 0, 1, 0 ) ).mul( 0.4 ) ) );

	} )();

	return mat;

}

// ---------------------------------------------------------------- growth

class Growth {

	constructor( rnd ) {

		this.rnd = rnd;
		this.branches = []; // arrays of {p, r, flex}
		this.leaves = [];
		this.flowers = [];

	}

	grow( start, dir, length, radius, flex0, depth, droop, opts ) {

		const rnd = this.rnd;
		const pts = [];
		const p = start.clone();
		const d = dir.clone().normalize();
		const step = 0.06;
		const n = Math.max( 3, Math.floor( length / step ) );
		const gravity = new THREE.Vector3( 0, - 1, 0 );
		let flex = flex0;

		for ( let i = 0; i <= n; i ++ ) {

			const t = i / n;
			pts.push( { p: p.clone(), r: radius * ( 1 - t * 0.75 ), flex } );

			// leaves (alternate) along the shoot
			if ( i > 1 && rnd() < 0.75 ) {

				this.leaves.push( { p: p.clone(), dir: d.clone(), flex, size: 0.045 + rnd() * 0.035 } );

			}

			// flowers on the outer 60% of the shoot, in clusters
			if ( t > 0.4 && rnd() < opts.flowerRate ) {

				const k = 4 + Math.floor( rnd() * 9 );
				for ( let f = 0; f < k; f ++ ) {

					const o = new THREE.Vector3( rnd() - 0.5, rnd() - 0.5, rnd() - 0.5 ).multiplyScalar( 0.14 );
					this.flowers.push( { p: p.clone().add( o ), flex: flex + 0.05, size: 0.028 + rnd() * 0.016 } );

				}

			}

			// side shoots
			if ( depth < 3 && i > 2 && rnd() < 0.09 ) {

				const side = new THREE.Vector3( rnd() - 0.5, rnd() * 0.4 - 0.1, rnd() - 0.5 ).normalize().add( d ).normalize();
				this.grow( p.clone(), side, length * ( 0.35 + rnd() * 0.3 ), radius * 0.6, flex, depth + 1, droop * 1.2, opts );

			}

			// advance: droop under gravity + gentle meander
			d.addScaledVector( gravity, droop * step ).add( new THREE.Vector3( rnd() - 0.5, rnd() - 0.5, rnd() - 0.5 ).multiplyScalar( 0.25 * step * 4 ) ).normalize();
			p.addScaledVector( d, step );
			flex += step;

		}

		this.branches.push( pts );

	}

}

export class Bougainvillea {

	constructor( app ) {

		const rnd = mulberry32( 4242 );
		const G = new Growth( rnd );
		const A = app.foreground.anchors;
		const v = ( x, y, z ) => new THREE.Vector3( x, y, z );

		// 1) pergola, top-left corner: shoots run along the beam and cascade down
		for ( let i = 0; i < 9; i ++ ) {

			const s = A.pergola.clone().add( v( - 0.9 + rnd() * 1.6, 0, ( rnd() - 0.5 ) * 0.2 ) );
			G.grow( s, v( rnd() - 0.6, - 0.3 - rnd() * 0.5, rnd() * 0.6 - 0.2 ), 1.0 + rnd() * 1.1, 0.012, 0.2, 0, 1.6, { flowerRate: 0.5 } );

		}

		// 2) over the ochre stair wall (left edge), spilling forward and down
		for ( let i = 0; i < 12; i ++ ) {

			const s = A.leftWall.clone().add( v( ( rnd() - 0.5 ) * 0.3, rnd() * 0.15, - rnd() * 3.5 ) );
			G.grow( s, v( 0.6 + rnd() * 0.4, 0.2 - rnd() * 0.4, - 0.3 - rnd() * 0.5 ), 0.8 + rnd() * 1.0, 0.012, 0.15, 0, 1.4, { flowerRate: 0.55 } );

		}

		// 3) cascading over the parapet on the right (bottom-right of frame)
		for ( let i = 0; i < 10; i ++ ) {

			const s = A.rightParapet.clone().add( v( ( rnd() - 0.5 ) * 0.9, 0.05, ( rnd() - 0.5 ) * 0.2 ) );
			G.grow( s, v( ( rnd() - 0.5 ) * 0.8, 0.3 + rnd() * 0.3, - 0.6 - rnd() * 0.4 ), 0.6 + rnd() * 0.8, 0.012, 0.1, 0, 2.0, { flowerRate: 0.55 } );

		}

		// 4) a bush on the terrace wall in the middle ground
		for ( let i = 0; i < 12; i ++ ) {

			const s = A.terraceWall.clone().add( v( ( rnd() - 0.5 ) * 0.8, rnd() * 0.3, ( rnd() - 0.5 ) * 2.4 ) );
			G.grow( s, v( 0.4 + rnd() * 0.6, 0.4 + rnd() * 0.5, ( rnd() - 0.5 ) * 0.8 ), 0.9 + rnd() * 0.9, 0.014, 0.1, 0, 1.0, { flowerRate: 0.65 } );

		}

		this.group = new THREE.Group();
		this.group.name = 'Bougainvillea';
		this.group.add( this._branchMesh( G.branches ) );
		this.group.add( this._instances( 'leaf', G.leaves, leafGeometry(), rnd ) );
		this.group.add( this._instances( 'flower', G.flowers, bractGeometry(), rnd ) );
		this.count = { leaves: G.leaves.length, flowers: G.flowers.length, branches: G.branches.length };

	}

	_branchMesh( branches ) {

		const pos = [], nor = [], flexA = [], idx = [];
		const SEG = 5;
		let base = 0;
		const up = new THREE.Vector3( 0, 1, 0 ), t = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3();

		for ( const pts of branches ) {

			for ( let i = 0; i < pts.length; i ++ ) {

				const a = pts[ Math.max( i - 1, 0 ) ].p, c = pts[ Math.min( i + 1, pts.length - 1 ) ].p;
				t.subVectors( c, a ).normalize();
				b.crossVectors( t, Math.abs( t.y ) > 0.9 ? new THREE.Vector3( 1, 0, 0 ) : up ).normalize();
				n.crossVectors( b, t );

				for ( let k = 0; k < SEG; k ++ ) {

					const ang = k / SEG * Math.PI * 2;
					const dx = Math.cos( ang ), dy = Math.sin( ang );
					const nx = b.x * dx + n.x * dy, ny = b.y * dx + n.y * dy, nz = b.z * dx + n.z * dy;
					const r = pts[ i ].r;
					pos.push( pts[ i ].p.x + nx * r, pts[ i ].p.y + ny * r, pts[ i ].p.z + nz * r );
					nor.push( nx, ny, nz );
					flexA.push( pts[ i ].flex );

				}

			}

			for ( let i = 0; i < pts.length - 1; i ++ ) for ( let k = 0; k < SEG; k ++ ) {

				const a = base + i * SEG + k, a2 = base + i * SEG + ( k + 1 ) % SEG, c = a + SEG, c2 = a2 + SEG;
				idx.push( a, c, a2, a2, c, c2 );

			}

			base += pts.length * SEG;

		}

		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
		g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nor, 3 ) );
		g.setAttribute( 'flex', new THREE.Float32BufferAttribute( flexA, 1 ) );
		g.setIndex( idx );

		const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.85, side: THREE.DoubleSide } );
		mat.colorNode = vec3( 0.12, 0.08, 0.045 );
		const flex = attribute( 'flex', 'float' );
		mat.positionNode = Fn( () => positionLocal.add( windOffset( positionLocal, flex, float( 0 ) ) ) )();
		const mesh = new THREE.Mesh( g, mat );
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		mesh.frustumCulled = false;
		mesh.name = 'BougainvilleaBranches';
		return mesh;

	}

	_instances( kind, items, geo, rnd ) {

		const n = items.length;
		const attrs = {
			pos: new THREE.InstancedBufferAttribute( new Float32Array( n * 4 ), 4 ),
			quat: new THREE.InstancedBufferAttribute( new Float32Array( n * 4 ), 4 ),
			data: new THREE.InstancedBufferAttribute( new Float32Array( n * 4 ), 4 )
		};
		const q = new THREE.Quaternion(), e = new THREE.Euler(), m = new THREE.Matrix4(), dir = new THREE.Vector3();

		for ( let i = 0; i < n; i ++ ) {

			const it = items[ i ];
			attrs.pos.setXYZW( i, it.p.x, it.p.y, it.p.z, it.flex );

			if ( kind === 'leaf' ) {

				// leaf points sideways from the stem, slightly upward toward the light
				dir.set( rnd() - 0.5, rnd() * 0.6 - 0.1, rnd() - 0.5 ).normalize();
				m.lookAt( new THREE.Vector3(), dir, new THREE.Vector3( 0, 1, 0 ) );
				q.setFromRotationMatrix( m );
				e.set( 0, 0, ( rnd() - 0.5 ) * 1.2 );
				q.multiply( new THREE.Quaternion().setFromEuler( e ) );

			} else {

				e.set( ( rnd() - 0.5 ) * 2.6, rnd() * Math.PI * 2, ( rnd() - 0.5 ) * 2.6 );
				q.setFromEuler( e );

			}

			attrs.quat.setXYZW( i, q.x, q.y, q.z, q.w );
			attrs.data.setXYZW( i, it.size, rnd() * 100, rnd(), 0.75 + rnd() * 0.45 );

		}

		const mat = instancedMaterial( kind, attrs );
		const mesh = new THREE.InstancedMesh( geo, mat, n );
		mesh.frustumCulled = false;
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		mesh.name = kind === 'leaf' ? 'BougainvilleaLeaves' : 'BougainvilleaFlowers';
		return mesh;

	}

}
