import * as THREE from 'three/webgpu';
import {
	Fn, If, vec2, vec3, vec4, float, uint, instancedArray, instanceIndex, uniform, hash, mx_noise_vec3, sin, cos,
	normalize, cross, length, positionLocal, normalLocal, transformNormalToView, uv, mix, smoothstep, max, dot, pow, abs,
	positionWorld, cameraPosition, clamp, min
} from 'three/tsl';
import { U } from '../render/Uniforms.js';
import { Q } from '../core/Quality.js';

/**
 * Floating bougainvillea bracts.
 *
 * Fully GPU-simulated: position / velocity / orientation live in
 * preallocated storage buffers (instancedArray) and a compute shader
 * advances them every frame:
 *   - drag toward the local wind velocity (global wind + gusts),
 *   - 3D noise turbulence evaluated at each petal's position (so no two
 *     petals follow the same path and nothing visibly loops),
 *   - slow sinking with the side-to-side "falling leaf" oscillation,
 *   - tumbling whose rate depends on the relative air speed,
 *   - respawn on the upwind side of the view frustum with a hashed random
 *     seed that changes every respawn (never repeats).
 * Distribution is biased toward the camera so some bracts drift right past
 * the lens (and are softly blurred by the depth of field), while others cross
 * the village and the sea further away.
 *
 * The CPU only writes two uniforms per frame (dt, camera position).
 */

export class Petals {

	constructor( app ) {

		const COUNT = Q.petals; // 420 on the high tier
		this.count = COUNT;
		const cam = app.cameraBase;
		this.uSim = uniform( new THREE.Vector4() ); // x: dt, y: respawn seed (vec4: in-place CPU writes)
		this.uDt = this.uSim.x;
		this.uCam = uniform( new THREE.Vector3( cam.x, cam.y, cam.z ) );
		this.uSeed = this.uSim.y;

		const pos = instancedArray( COUNT, 'vec4' ); // xyz, size
		const vel = instancedArray( COUNT, 'vec4' ); // xyz, phase
		const rot = instancedArray( COUNT, 'vec4' ); // axis xyz, angle
		this.buffers = { pos, vel, rot };

		const camU = this.uCam;
		const seedU = this.uSeed;

		// random point in the camera-relative spawn volume; bias toward the camera
		const spawn = Fn( ( [ i, s, upwind ] ) => {

			const r1 = hash( i.add( s.mul( 7919 ) ) );
			const r2 = hash( i.mul( 3 ).add( s.mul( 104729 ) ).add( 1 ) );
			const r3 = hash( i.mul( 7 ).add( s.mul( 1299709 ) ).add( 2 ) );
			const r4 = hash( i.mul( 11 ).add( s.mul( 15485863 ) ).add( 3 ) );
			const depth = float( 2.2 ).add( r1.mul( r1 ).mul( 45.0 ) ); // metres in front (a few pass close to the lens)
			const halfW = depth.mul( 0.9 ).add( 1.0 );
			// upwind respawn: start just outside the left edge of the view (wind blows left -> right)
			const x = mix( r2.mul( 2 ).sub( 1 ).mul( halfW ), halfW.negate().sub( r4.mul( 3.0 ) ), upwind );
			const y = r3.mul( depth.mul( 0.75 ).add( 4.0 ) ).sub( depth.mul( 0.45 ).add( 1.0 ) );
			return vec3( camU.x.add( x ), camU.y.add( y ), camU.z.sub( depth ) );

		} );

		const init = Fn( () => {

			const i = float( instanceIndex );
			const p = spawn( i, float( 0.123 ), float( 0 ) );
			const size = hash( i.add( 77 ) ).mul( 0.012 ).add( 0.02 );
			pos.element( instanceIndex ).assign( vec4( p, size ) );
			vel.element( instanceIndex ).assign( vec4( 0.8, 0, 0.3, hash( i.add( 5 ) ).mul( 100 ) ) );
			const ax = normalize( vec3( hash( i.add( 11 ) ), hash( i.add( 12 ) ), hash( i.add( 13 ) ) ).sub( 0.5 ) );
			rot.element( instanceIndex ).assign( vec4( ax, hash( i.add( 14 ) ).mul( 6.28 ) ) );

		} )().compute( COUNT );

		const update = Fn( () => {

			const dt = this.uDt;
			const P = pos.element( instanceIndex );
			const V = vel.element( instanceIndex );
			const R = rot.element( instanceIndex );
			const p = P.xyz.toVar();
			const v = V.xyz.toVar();
			const phase = V.w;
			const t = U.time;

			// local wind: global field + turbulence (noise varies in space and time)
			const wind = vec3( U.windDir.x, 0, U.windDir.y ).mul( U.windStrength.mul( 1.25 ) );
			const turb = mx_noise_vec3( p.mul( 0.21 ).add( vec3( t.mul( 0.13 ), t.mul( 0.07 ), t.mul( - 0.11 ) ) ) ).mul( 1.4 )
				.add( mx_noise_vec3( p.mul( 0.9 ).add( t.mul( 0.4 ) ) ).mul( 0.45 ) );
			// falling-leaf oscillation perpendicular to the drift
			const flutter = vec3( cos( t.mul( 2.1 ).add( phase ) ), sin( t.mul( 3.3 ).add( phase.mul( 1.3 ) ) ).mul( 0.6 ), sin( t.mul( 1.7 ).add( phase ) ) ).mul( 0.35 );
			const target = wind.add( turb ).add( flutter ).add( vec3( 0, U.gust.mul( 0.4 ).sub( 0.32 ), 0 ) );
			v.addAssign( target.sub( v ).mul( min( dt.mul( 1.6 ), 1 ) ) );
			p.addAssign( v.mul( dt ) );

			// tumbling: faster with relative air speed
			const rel = length( target.sub( v ) ).add( 0.6 );
			const angle = R.w.add( dt.mul( rel ).mul( 2.4 ) );
			const axis = normalize( R.xyz.add( turb.mul( dt ).mul( 0.6 ) ) );

			// respawn when outside the view volume (relative to the camera)
			const rel3 = p.sub( camU );
			const depth = rel3.z.negate();
			const halfW = depth.mul( 0.9 ).add( 1.0 );
			const out = rel3.x.greaterThan( halfW.add( 3.0 ) )
				.or( rel3.x.lessThan( halfW.negate().sub( 6.0 ) ) )
				.or( depth.lessThan( 0.25 ) ).or( depth.greaterThan( 60.0 ) )
				.or( rel3.y.lessThan( depth.mul( - 0.6 ).sub( 3.0 ) ) ).or( rel3.y.greaterThan( 9.0 ) );

			If( out, () => {

				p.assign( spawn( float( instanceIndex ), seedU.add( phase ), float( 1 ) ) );
				v.assign( wind );

			} );

			pos.element( instanceIndex ).assign( vec4( p, P.w ) );
			vel.element( instanceIndex ).assign( vec4( v, phase ) );
			rot.element( instanceIndex ).assign( vec4( axis, angle ) );

		} )().compute( COUNT );

		this.initNode = init;
		this.updateNode = update;
		this._initialised = false;

		this.mesh = this._createMesh();

	}

	_createMesh() {

		const { pos, rot } = this.buffers;

		// single cupped, heart-shaped bract (unit length along +Z)
		const NU = 5, NV = 6;
		const P = [], N = [], T = [], I = [];

		for ( let j = 0; j <= NV; j ++ ) {

			const v = j / NV;
			for ( let i = 0; i <= NU; i ++ ) {

				const u = i / NU * 2 - 1;
				const width = Math.sin( Math.PI * Math.pow( v, 0.85 ) ) * 0.62;
				P.push( u * width * 0.5, ( 1 - u * u ) * 0.08 * Math.sin( Math.PI * v ) + v * v * 0.12, v - 0.5 );
				N.push( 0, 1, 0 );
				T.push( u * 0.5 + 0.5, v );

			}

		}

		for ( let j = 0; j < NV; j ++ ) for ( let i = 0; i < NU; i ++ ) {

			const a = j * ( NU + 1 ) + i, c = a + NU + 1;
			I.push( a, a + 1, c, a + 1, c + 1, c );

		}

		const geo = new THREE.BufferGeometry();
		geo.setAttribute( 'position', new THREE.Float32BufferAttribute( P, 3 ) );
		geo.setAttribute( 'normal', new THREE.Float32BufferAttribute( N, 3 ) );
		geo.setAttribute( 'uv', new THREE.Float32BufferAttribute( T, 2 ) );
		geo.setIndex( I );
		geo.computeVertexNormals();

		const mat = new THREE.MeshStandardNodeMaterial( { side: THREE.DoubleSide, roughness: 0.6 } );

		// axis-angle rotation (Rodrigues)
		const rotate = ( v, ax, a ) => v.mul( cos( a ) ).add( cross( ax, v ).mul( sin( a ) ) ).add( ax.mul( dot( ax, v ) ).mul( float( 1 ).sub( cos( a ) ) ) );

		mat.positionNode = Fn( () => {

			const P4 = pos.element( instanceIndex );
			const R4 = rot.element( instanceIndex );
			return rotate( positionLocal.mul( P4.w ), R4.xyz, R4.w ).add( P4.xyz );

		} )();

		mat.normalNode = Fn( () => {

			const R4 = rot.element( instanceIndex );
			return transformNormalToView( rotate( normalLocal, R4.xyz, R4.w ) );

		} )();

		const albedo = Fn( () => {

			const st = uv();
			const h = hash( float( instanceIndex ).add( 3.3 ) );
			const base = mix( vec3( 0.55, 0.012, 0.2 ), vec3( 0.78, 0.05, 0.34 ), h );
			const veins = smoothstep( 0.9, 1.0, sin( abs( st.x.sub( 0.5 ) ).mul( 48.0 ).add( st.y.mul( 7.0 ) ) ) ).mul( 0.2 );
			const pale = mix( vec3( 0.8, 0.45, 0.45 ), base, smoothstep( 0.0, 0.3, st.y ).mul( 0.6 ).add( 0.4 ) );
			return pale.mul( float( 1 ).sub( veins ) );

		} )();

		mat.colorNode = albedo;
		// thin bract: backlit transmission
		mat.emissiveNode = Fn( () => {

			const V = normalize( positionWorld.sub( cameraPosition ) );
			const back = pow( max( dot( V, U.sunDir ), 0 ), 2.0 ).mul( 0.7 ).add( 0.15 );
			return albedo.mul( U.sunColor.mul( back ).mul( 0.08 ).add( U.moonColor.mul( 0.05 ) ).add( U.skyIrr.mul( 0.05 ) ) );

		} )();

		const mesh = new THREE.InstancedMesh( geo, mat, this.count );
		mesh.frustumCulled = false;
		mesh.castShadow = false;
		mesh.receiveShadow = true;
		mesh.name = 'Petals';
		return mesh;

	}

	update( app ) {

		if ( this._initialised === false ) {

			app.renderer.compute( this.initNode );
			this._initialised = true;

		}

		const sim = this.uSim.value;
		sim.x = app.clock.dt;
		sim.y = ( app.frameCount % 997 ) * 0.618;
		app.renderer.compute( this.updateNode );

	}

}
