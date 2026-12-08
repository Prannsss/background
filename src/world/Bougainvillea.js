import * as THREE from 'three/webgpu';
import {
	Fn, vec3, float, attribute, positionGeometry, normalGeometry, positionWorld, cameraPosition, instancedBufferAttribute,
	sin, cross, dot, normalize, max, min, pow, mix, smoothstep, transformNormalToView, abs, uv, faceDirection
} from 'three/tsl';
import { U } from '../render/Uniforms.js';
import { lampIrradiance } from './Lamps.js';
import { CAMERA } from './Layout.js';
import { growBougainvillea } from './BougainvilleaGrowth.js';
import { Q } from '../core/Quality.js';

/**
 * Foreground bougainvillea, framing the edges of the image.
 *
 * Growth (BougainvilleaGrowth.js) produces canes and pendulous flowering
 * shoots hanging from a pergola above the frame, with alternate leaves and
 * dense clumps of flower triplets: the mounded masses and hanging sprays of
 * a real plant. Here they become three draw calls:
 *  - canes / shoots: tapered tubes (woody brown → green shoots);
 *  - leaves: instanced, ovate-acuminate, folded along the midrib;
 *  - flowers: instanced triplets of papery, cupped, wavy, veined bracts with a
 *    cream tubular floret and white star-shaped corolla on each bract.
 *
 * Instances carry position / quaternion / scale / flexibility / baked AO in
 * instanced attributes (instance matrices stay identity, so `positionGeometry`
 * is the organ's local space). Wind is applied in world space on the GPU.
 * Bracts and leaves are thin: light from behind is transmitted (diffuse
 * transmission term), so the masses glow magenta when backlit.
 */

const rotByQuat = ( v, q ) => v.add( cross( q.xyz, cross( q.xyz, v ).add( v.mul( q.w ) ) ).mul( 2 ) );

/** world-space wind displacement shared by shoots, leaves and flowers */
const windOffset = ( p, flex, phase ) => {

	const t = U.time;
	const w = U.windDir;
	const s = U.windStrength;
	const sway = sin( t.mul( 1.15 ).add( phase ).add( p.x.mul( 0.7 ) ) ).mul( 0.55 ).add( sin( t.mul( 2.3 ).add( phase.mul( 1.7 ) ) ).mul( 0.25 ) ).add( U.gust.mul( 0.9 ) );
	const f = min( flex, 1.6 );
	const amp = f.mul( f ).mul( 0.05 ).mul( s );
	return vec3( w.x.mul( sway ), sin( t.mul( 1.7 ).add( phase ) ).mul( 0.25 ).sub( 0.1 ), w.y.mul( sway ) ).mul( amp );

};

// ---------------------------------------------------------------- unit geometry

/**
 * One flower triplet, axis +Y, ≈1 unit tall. part: 0 bract, 1 floret tube, 2 corolla.
 * Bract uv: x across (0..1), y base → tip.
 */
function tripletGeometry( lod = 0 ) {

	const pos = [], uvs = [], part = [], idx = [];
	const NU = lod ? 2 : 4, NV = lod ? 4 : 6;

	for ( let b = 0; b < 3; b ++ ) {

		const az = b / 3 * Math.PI * 2 + ( b - 1 ) * 0.12;
		const rx = Math.cos( az ), rz = Math.sin( az ); // radial
		const tx = - rz, tz = rx; // lateral
		const start = pos.length / 3;
		// integrate the midrib: leaves the axis at θ0, recurves outward toward the tip
		let cx = rx * 0.05, cy = 0, cz = rz * 0.05;
		const mid = [];

		for ( let j = 0; j <= NV; j ++ ) {

			const v = j / NV;
			const th = 0.42 + 0.75 * Math.pow( v, 1.6 );
			mid.push( [ cx, cy, cz, th ] );
			const dv = 1 / NV;
			cx += rx * Math.sin( th ) * dv; cy += Math.cos( th ) * dv; cz += rz * Math.sin( th ) * dv;

		}

		for ( let j = 0; j <= NV; j ++ ) {

			const v = j / NV;
			const [ mx, my, mz, th ] = mid[ j ];
			// inward normal of the bract plane (toward the flower axis)
			const nx = - rx * Math.cos( th ), ny = Math.sin( th ), nz = - rz * Math.cos( th );
			// broad ovate outline, narrow base, rounded-acute tip
			const w = 0.43 * Math.pow( Math.sin( Math.PI * Math.pow( v, 0.78 ) ), 0.75 ) * ( 1 + 0.12 * v );

			for ( let i = 0; i <= NU; i ++ ) {

				const u = i / NU * 2 - 1;
				// edges curl toward the axis (cup), papery waves, slight midrib crease
				const curl = 0.16 * u * u * Math.sin( Math.PI * Math.min( 1, v * 1.15 ) );
				const wave = 0.045 * u * u * Math.sin( 10 * v + b * 2.1 + u * 1.7 );
				const crease = - 0.025 * ( 1 - Math.abs( u ) );
				const off = curl + wave + crease;
				pos.push( mx + tx * u * w + nx * off, my + ny * off, mz + tz * u * w + nz * off );
				uvs.push( u * 0.5 + 0.5, v );
				part.push( 0 );

			}

		}

		for ( let j = 0; j < NV; j ++ ) for ( let i = 0; i < NU; i ++ ) {

			const a = start + j * ( NU + 1 ) + i, c = a + NU + 1;
			idx.push( a, a + 1, c, a + 1, c + 1, c );

		}

		// floret: tube fused to the inner face of the bract midrib, two crossed quads
		const tubeLen = 0.55, r = 0.028;
		const f0 = mid[ 0 ], f1 = mid[ NV >> 1 ];
		const ax = f1[ 0 ] - f0[ 0 ], ay = f1[ 1 ] - f0[ 1 ], az2 = f1[ 2 ] - f0[ 2 ];
		const al = Math.hypot( ax, ay, az2 );
		const dx = ax / al, dy = ay / al, dz = az2 / al;
		const bx = f0[ 0 ] - rx * 0.06, by = f0[ 1 ] + 0.02, bz = f0[ 2 ] - rz * 0.06;
		const ex = bx + dx * tubeLen, ey = by + dy * tubeLen, ez = bz + dz * tubeLen;
		// two side vectors ⟂ tube
		const s1 = [ tx, 0, tz ];
		const s2 = [ dy * tz - dz * 0, dz * tx - dx * tz, dx * 0 - dy * tx ];

		for ( const s of lod ? [ s1 ] : [ s1, s2 ] ) {

			const k = pos.length / 3;
			pos.push( bx - s[ 0 ] * r, by - s[ 1 ] * r, bz - s[ 2 ] * r, bx + s[ 0 ] * r, by + s[ 1 ] * r, bz + s[ 2 ] * r );
			pos.push( ex + s[ 0 ] * r * 0.8, ey + s[ 1 ] * r * 0.8, ez + s[ 2 ] * r * 0.8, ex - s[ 0 ] * r * 0.8, ey - s[ 1 ] * r * 0.8, ez - s[ 2 ] * r * 0.8 );
			uvs.push( 0, 0, 1, 0, 1, 1, 0, 1 );
			part.push( 1, 1, 1, 1 );
			idx.push( k, k + 1, k + 2, k, k + 2, k + 3 );

		}

		// corolla: 5-pointed white star at the tube mouth, facing along the tube
		if ( lod ) continue;
		const c0 = pos.length / 3;
		pos.push( ex, ey, ez );
		uvs.push( 0.5, 0.5 );
		part.push( 2 );

		for ( let p = 0; p < 10; p ++ ) {

			const a = p / 10 * Math.PI * 2;
			const rr = p % 2 === 0 ? 0.085 : 0.035;
			const ca = Math.cos( a ) * rr, sa = Math.sin( a ) * rr;
			pos.push( ex + s1[ 0 ] * ca + s2[ 0 ] * sa, ey + s1[ 1 ] * ca + s2[ 1 ] * sa, ez + s1[ 2 ] * ca + s2[ 2 ] * sa );
			uvs.push( 0.5, 0.5 );
			part.push( 2 );

		}

		for ( let p = 0; p < 10; p ++ ) idx.push( c0, c0 + 1 + p, c0 + 1 + ( p + 1 ) % 10 );

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'uv', new THREE.Float32BufferAttribute( uvs, 2 ) );
	g.setAttribute( 'part', new THREE.Float32BufferAttribute( part, 1 ) );
	g.setIndex( idx );
	g.computeVertexNormals();
	return g;

}

/** leaf, length 1 along +Z, blade facing +Y: ovate with an acuminate tip, short petiole */
function leafGeometry() {

	const pos = [], uvs = [], idx = [];
	const NU = 4, NV = 8;

	for ( let j = 0; j <= NV; j ++ ) {

		const v = j / NV;
		const blade = Math.max( 0, ( v - 0.1 ) / 0.9 );
		const w = v < 0.1 ? 0.025 : 0.36 * Math.pow( Math.sin( Math.PI * Math.pow( blade, 0.62 ) ), 1.15 );

		for ( let i = 0; i <= NU; i ++ ) {

			const u = i / NU * 2 - 1;
			const x = u * w;
			const fold = Math.abs( u ) * w * 0.38; // V fold along the midrib
			const droop = - blade * blade * 0.22 + Math.sin( blade * 3.0 ) * 0.04;
			const wave = 0.02 * u * u * Math.sin( blade * 12 + u );
			pos.push( x, fold + droop + wave, v );
			uvs.push( u * 0.5 + 0.5, blade );

		}

	}

	for ( let j = 0; j < NV; j ++ ) for ( let i = 0; i < NU; i ++ ) {

		const a = j * ( NU + 1 ) + i, c = a + NU + 1;
		idx.push( a, a + 1, c, a + 1, c + 1, c );

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'uv', new THREE.Float32BufferAttribute( uvs, 2 ) );
	g.setIndex( idx );
	g.computeVertexNormals();
	return g;

}

// ---------------------------------------------------------------- materials

function instancedMaterial( kind, attrs ) {

	// one interleaved instance buffer (16 floats per organ): WebGPU allows only
	// 8 vertex buffers per pipeline and the flower geometry already uses 4 + instanceMatrix
	const iPos = instancedBufferAttribute( attrs, 'vec4', 16, 0 ); // xyz + flex
	const iQuat = instancedBufferAttribute( attrs, 'vec4', 16, 4 );
	const iData = instancedBufferAttribute( attrs, 'vec4', 16, 8 ); // scale, phase, hue, ao
	const iAux = instancedBufferAttribute( attrs, 'vec4', 16, 12 ); // stretch, age/young, shade jitter, -

	const isLeaf = kind === 'leaf';
	const mat = new THREE.MeshStandardNodeMaterial( { side: THREE.DoubleSide } );

	const flex = iPos.w;
	const phase = iData.y;

	mat.positionNode = Fn( () => {

		const s = iData.x;
		const local = positionGeometry.mul( vec3( s, s.mul( iAux.x ), s ) );
		// per-organ flutter: bracts / leaves twist around their attachment
		const fl = sin( U.time.mul( 6.0 ).add( phase.mul( 11.0 ) ) ).mul( 0.1 ).mul( U.windStrength.mul( 0.6 ).add( U.gust ) );
		const twisted = vec3( local.x, local.y.add( local.z.mul( fl ) ), local.z.sub( local.y.mul( fl ) ) );
		return rotByQuat( twisted, iQuat ).add( iPos.xyz ).add( windOffset( iPos.xyz, flex, phase ) );

	} )();

	// thin organs: the visible side always faces the viewer
	mat.normalNode = Fn( () => transformNormalToView( normalize( rotByQuat( normalGeometry, iQuat ) ) ).mul( faceDirection ) )();

	const part = isLeaf ? float( 0 ) : attribute( 'part', 'float' );
	const ao = iData.w;

	const albedo = Fn( () => {

		const st = uv();
		const ax = abs( st.x.sub( 0.5 ) ).mul( 2 ); // 0 midrib .. 1 edge

		if ( isLeaf ) {

			// mid green, young leaves lighter / yellower, a few with a bronze tint
			const young = iAux.y;
			const base = mix( vec3( 0.032, 0.085, 0.020 ), vec3( 0.075, 0.15, 0.028 ), iData.z ).toVar();
			base.assign( mix( base, vec3( 0.13, 0.2, 0.035 ), young.mul( 0.6 ) ) );
			const midrib = smoothstep( 0.1, 0.0, ax ).mul( 0.45 );
			const veins = smoothstep( 0.82, 1.0, sin( st.y.mul( 30.0 ).sub( ax.mul( 9.0 ) ) ) ).mul( smoothstep( 0.95, 0.4, ax ) ).mul( 0.22 );
			const edge = smoothstep( 0.75, 1.0, ax ).mul( 0.12 );
			return base.mul( float( 1 ).add( midrib ).add( veins ).sub( edge ) ).mul( iAux.z );

		}

		// bract: magenta → fuchsia → purple-magenta, paler greenish base,
		// a vein network slightly darker than the lamina, thin lighter rim
		const hue = iData.z;
		const crimson = vec3( 0.50, 0.006, 0.12 );
		const magenta = vec3( 0.68, 0.014, 0.24 );
		const purple = vec3( 0.46, 0.012, 0.32 );
		const col = mix( mix( crimson, magenta, smoothstep( 0.0, 0.55, hue ) ), purple, smoothstep( 0.6, 1.0, hue ) ).toVar();
		// saturation rises toward the tip; the base is paler with a green tinge
		col.assign( mix( vec3( 0.42, 0.18, 0.16 ), col, smoothstep( 0.0, 0.3, st.y ).mul( 0.7 ).add( 0.3 ) ) );
		col.mulAssign( mix( 0.85, 1.12, smoothstep( 0.3, 1.0, st.y ) ) );
		// lateral veins arching from the midrib to the margin
		const lat = smoothstep( 0.86, 1.0, sin( st.y.mul( 22.0 ).sub( ax.mul( ax ).mul( 7.0 ) ) ) ).mul( smoothstep( 0.95, 0.2, ax ) );
		const midrib = smoothstep( 0.09, 0.0, ax );
		col.mulAssign( float( 1 ).sub( lat.mul( 0.22 ) ).sub( midrib.mul( 0.25 ) ) );
		col.addAssign( vec3( 0.06, 0.02, 0.04 ).mul( smoothstep( 0.8, 1.0, ax ) ) );
		// ageing: some bracts fade to a papery pink-brown
		col.assign( mix( col, vec3( 0.42, 0.16, 0.16 ), iAux.y.mul( 0.7 ) ) );
		col.mulAssign( iAux.z );
		const tube = mix( vec3( 0.55, 0.42, 0.28 ), vec3( 0.75, 0.70, 0.52 ), st.y );
		const star = vec3( 0.92, 0.90, 0.82 );
		return mix( mix( col, tube, part.min( 1 ) ), star, part.sub( 1 ).max( 0 ) );

	} )();

	mat.colorNode = albedo.mul( ao );
	mat.roughnessNode = isLeaf ? float( 0.38 ) : mix( float( 0.55 ), float( 0.75 ), part.min( 1 ) );

	// specular occlusion: interior organs should not catch the sky reflection
	mat.aoNode = ao.mul( 0.8 ).add( 0.2 );

	// diffuse transmission through the thin lamina (+ moon and lamps at night)
	mat.emissiveNode = Fn( () => {

		const V = normalize( positionWorld.sub( cameraPosition ) );
		const VL = max( dot( V, U.sunDir ), 0 );
		const back = pow( VL, 3.0 ).mul( 1.1 ).add( pow( VL, 12.0 ).mul( 1.5 ) ).add( 0.1 );
		const trans = isLeaf ? vec3( 0.45, 0.9, 0.2 ) : vec3( 1.0, 0.45, 0.65 );
		const k = isLeaf ? 0.03 : 0.11;
		// light reaches the inner organs only through the outer ones
		const reach = ao.mul( ao );
		const sunT = U.sunColor.mul( back ).mul( trans ).mul( k ).mul( reach ).mul( smoothstep( - 0.05, 0.05, U.sunDir.y ) );
		const moonT = U.moonColor.mul( 0.05 );
		return albedo.mul( sunT.add( moonT ).add( lampIrradiance( positionWorld, vec3( 0, 1, 0 ) ).mul( 0.4 ) ) );

	} )();

	return mat;

}

// ---------------------------------------------------------------- assembly

export class Bougainvillea {

	constructor( app ) {

		const A = app.foreground.anchors;
		const b = app.cameraBase;
		const aspect = Math.max( 1.3, Math.min( 2.4, window.innerWidth / Math.max( 1, window.innerHeight ) ) );
		const cam = { base: [ b.x, b.y, b.z ], pitch: CAMERA.pitch, fov: CAMERA.fov, aspect };

		const G = growBougainvillea( cam, {
			beamY: A.pergolaY,
			potRight: [ A.rightParapet.x, A.rightParapet.y, A.rightParapet.z ],
			terraceWall: [ A.terraceWall.x, A.terraceWall.y, A.terraceWall.z ]
		}, 4242, Q.flowerDensity );

		this.group = new THREE.Group();
		this.group.name = 'Bougainvillea';
		this.group.add( this._branchMesh( G.branches ) );
		this.group.add( this._instances( 'leaf', G.leaves, leafGeometry() ) );
		this.group.add( this._instances( 'flower', G.flowers, tripletGeometry( Q.flowerLOD ) ) );
		this.count = { leaves: G.leaves.length, flowers: G.flowers.length, branches: G.branches.length };

	}

	_branchMesh( branches ) {

		const pos = [], nor = [], flexA = [], colA = [], idx = [];
		const SEG = 5;
		let base = 0;
		const up = new THREE.Vector3( 0, 1, 0 ), side = new THREE.Vector3( 1, 0, 0 );
		const t = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3(), a = new THREE.Vector3(), c = new THREE.Vector3();

		for ( const br of branches ) {

			const pts = br.pts;

			for ( let i = 0; i < pts.length; i ++ ) {

				const pa = pts[ Math.max( i - 1, 0 ) ], pc = pts[ Math.min( i + 1, pts.length - 1 ) ];
				a.set( pa[ 0 ], pa[ 1 ], pa[ 2 ] ); c.set( pc[ 0 ], pc[ 1 ], pc[ 2 ] );
				t.subVectors( c, a ).normalize();
				b.crossVectors( t, Math.abs( t.y ) > 0.9 ? side : up ).normalize();
				n.crossVectors( b, t );
				const [ px, py, pz, r, flex ] = pts[ i ];
				// woody grey-brown canes; young shoots green-brown toward the tip
				const green = ( 1 - br.wood ) * ( i / pts.length );
				const cr = 0.13 - green * 0.05, cg = 0.095 + green * 0.02, cb = 0.065 - green * 0.03;

				for ( let k = 0; k < SEG; k ++ ) {

					const ang = k / SEG * Math.PI * 2;
					const dx = Math.cos( ang ), dy = Math.sin( ang );
					const nx = b.x * dx + n.x * dy, ny = b.y * dx + n.y * dy, nz = b.z * dx + n.z * dy;
					pos.push( px + nx * r, py + ny * r, pz + nz * r );
					nor.push( nx, ny, nz );
					flexA.push( flex );
					colA.push( cr, cg, cb );

				}

			}

			for ( let i = 0; i < pts.length - 1; i ++ ) for ( let k = 0; k < SEG; k ++ ) {

				const i0 = base + i * SEG + k, i1 = base + i * SEG + ( k + 1 ) % SEG, i2 = i0 + SEG, i3 = i1 + SEG;
				idx.push( i0, i2, i1, i1, i2, i3 );

			}

			base += pts.length * SEG;

		}

		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
		g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nor, 3 ) );
		g.setAttribute( 'flex', new THREE.Float32BufferAttribute( flexA, 1 ) );
		g.setAttribute( 'color', new THREE.Float32BufferAttribute( colA, 3 ) );
		g.setIndex( idx );

		const mat = new THREE.MeshStandardNodeMaterial( { roughness: 0.85 } );
		mat.colorNode = attribute( 'color', 'vec3' );
		const flex = attribute( 'flex', 'float' );
		mat.positionNode = Fn( () => positionGeometry.add( windOffset( positionGeometry, flex, float( 0 ) ) ) )();
		const mesh = new THREE.Mesh( g, mat );
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		mesh.frustumCulled = false;
		mesh.name = 'BougainvilleaBranches';
		return mesh;

	}

	_instances( kind, items, geo ) {

		const n = items.length;
		const attrs = new Float32Array( n * 16 );
		let seed = kind === 'leaf' ? 11 : 23;
		const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
		const leaf = kind === 'leaf';

		for ( let i = 0; i < n; i ++ ) {

			const it = items[ i ], o = i * 16;
			attrs.set( [
				it.p[ 0 ], it.p[ 1 ], it.p[ 2 ], it.flex,
				it.q[ 0 ], it.q[ 1 ], it.q[ 2 ], it.q[ 3 ],
				it.size, rnd() * 100, leaf ? rnd() : it.hue, it.ao,
				leaf ? 1 : it.stretch, leaf ? it.young : it.age, 0.85 + rnd() * 0.3, 0
			], o );

		}

		const mat = instancedMaterial( kind, attrs );
		const mesh = new THREE.InstancedMesh( geo, mat, n );
		mesh.frustumCulled = false;
		mesh.castShadow = Q.plantShadows;
		mesh.receiveShadow = true;
		mesh.name = kind === 'leaf' ? 'BougainvilleaLeaves' : 'BougainvilleaFlowers';
		return mesh;

	}

}
