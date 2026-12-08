import * as THREE from 'three/webgpu';
import {
	Fn, vec3, vec4, float, uniformArray, mx_noise_float, smoothstep, abs, max, min, dot, vec2, length, exp, clamp,
	positionWorld, cameraPosition, normalize, pow, attribute, mix
} from 'three/tsl';
import { U } from '../render/Uniforms.js';
import { sampleWaves } from './Ocean.js';
import { bearingToXZ, terrainHeight } from './Layout.js';
import { mulberry32 } from '../util/noise.js';

/**
 * Sailboats and small motor yachts in the caldera.
 *
 * - Each boat follows a large closed loop (ellipse) over open water, so it
 *   drifts continuously without ever teleporting or visibly repeating.
 * - Every frame the CPU evaluates the same Gerstner swell as the ocean vertex
 *   shader (sampleWaves) at the hull position: heave from the displacement,
 *   pitch / roll from the slopes (smoothed, as a hull integrates the surface).
 * - Anchor / navigation lights switch on with the artificial lighting.
 * - Wakes: boat positions + headings are packed into a uniform array that the
 *   ocean shader reads to draw Kelvin-wedge foam (wakeNode()).
 *
 * update() is allocation-free: all scratch objects are preallocated.
 */

const MAX_BOATS = 8;
const DEG = Math.PI / 180;

// bearing (deg, relative to the camera's forward axis), distance (m), loop radii (m), speed (m/s), type
const FLEET = [
	{ b: 24, d: 1350, ra: 260, rb: 140, v: 2.6, type: 'sail', len: 13 },
	{ b: 11, d: 2050, ra: 380, rb: 170, v: 3.0, type: 'sail', len: 15 },
	{ b: 33, d: 980, ra: 180, rb: 110, v: 1.9, type: 'sail', len: 11 },
	{ b: 19, d: 2900, ra: 520, rb: 240, v: 3.4, type: 'cat', len: 14 },
	{ b: 6, d: 3500, ra: 420, rb: 200, v: 2.2, type: 'sail', len: 17 },
	{ b: 28, d: 1900, ra: 340, rb: 160, v: 5.5, type: 'motor', len: 18 },
	{ b: 40, d: 2600, ra: 300, rb: 180, v: 2.4, type: 'sail', len: 12 }
];

// ------------------------------------------------------------------ geometry

class Mesher {

	constructor() {

		this.p = []; this.c = []; this.i = []; this.k = []; // k: 0 hull/deck, 1 sail, 2 light

	}

	vert( x, y, z, col, kind ) {

		this.p.push( x, y, z ); this.c.push( col[ 0 ], col[ 1 ], col[ 2 ] ); this.k.push( kind );
		return this.p.length / 3 - 1;

	}

	quad( a, b, c, d ) {

		this.i.push( a, b, c, a, c, d );

	}

	tri( a, b, c ) {

		this.i.push( a, b, c );

	}

	/** Lofted hull: length L (along +Z = bow), beam B, freeboard F, draft D. */
	hull( L, B, F, D, x0 = 0, colHull = HULL_WHITE ) {

		const NS = 12, NR = 6; // stations, points per half-section
		const rows = [];
		for ( let s = 0; s <= NS; s ++ ) {

			const u = s / NS; // 0 stern .. 1 bow
			const z = ( u - 0.45 ) * L;
			// half-beam: full aft, fine bow
			const hb = B * 0.5 * Math.pow( Math.sin( Math.PI * Math.min( 1, ( u * 0.92 + 0.08 ) ) ), 0.55 ) * ( u > 0.6 ? 1 - Math.pow( ( u - 0.6 ) / 0.4, 1.6 ) * 0.92 : 1 );
			const sheer = F + Math.pow( u, 3 ) * F * 0.45; // bow rises
			const keel = - D * Math.sin( Math.PI * Math.min( 1, u * 1.1 ) ) * 0.9 - 0.08;
			const row = [];
			for ( let r = 0; r <= NR * 2; r ++ ) {

				const a = r / ( NR * 2 ) * Math.PI; // 0 = port sheer, pi = starboard sheer
				const sx = - Math.cos( a );
				const sy = Math.sin( a ); // 0 at sheer, 1 at keel
				const y = sheer + ( keel - sheer ) * Math.pow( sy, 0.75 );
				const x = sx * hb * Math.pow( 1 - sy * 0.82, 0.6 );
				// boot-top stripe just above the waterline, antifouling below
				const col = y < 0.02 ? ANTIFOUL : y < 0.16 ? STRIPE : colHull;
				row.push( this.vert( x0 + x, y, z, col, 0 ) );

			}

			rows.push( row );

		}

		for ( let s = 0; s < NS; s ++ ) for ( let r = 0; r < NR * 2; r ++ )
			this.quad( rows[ s ][ r ], rows[ s ][ r + 1 ], rows[ s + 1 ][ r + 1 ], rows[ s + 1 ][ r ] );

		// deck (teak) – fan from the centre line
		const deckY = ( s ) => F + Math.pow( s / NS, 3 ) * F * 0.45;
		for ( let s = 0; s < NS; s ++ ) {

			const a0 = this.vert( this.p[ rows[ s ][ 0 ] * 3 ], deckY( s ), this.p[ rows[ s ][ 0 ] * 3 + 2 ], TEAK, 0 );
			const b0 = this.vert( this.p[ rows[ s ][ NR * 2 ] * 3 ], deckY( s ), this.p[ rows[ s ][ NR * 2 ] * 3 + 2 ], TEAK, 0 );
			const a1 = this.vert( this.p[ rows[ s + 1 ][ 0 ] * 3 ], deckY( s + 1 ), this.p[ rows[ s + 1 ][ 0 ] * 3 + 2 ], TEAK, 0 );
			const b1 = this.vert( this.p[ rows[ s + 1 ][ NR * 2 ] * 3 ], deckY( s + 1 ), this.p[ rows[ s + 1 ][ NR * 2 ] * 3 + 2 ], TEAK, 0 );
			this.quad( a0, a1, b1, b0 );

		}

		// transom
		const t = rows[ 0 ];
		const c = this.vert( x0, F * 0.5, this.p[ t[ 0 ] * 3 + 2 ], colHull, 0 );
		for ( let r = 0; r < NR * 2; r ++ ) this.tri( c, t[ r + 1 ], t[ r ] );

	}

	box( x, y, z, w, h, d, col, kind = 0 ) {

		const v = [];
		for ( let i = 0; i < 8; i ++ ) v.push( this.vert( x + ( i & 1 ? w : - w ) * 0.5, y + ( i & 2 ? h : 0 ), z + ( i & 4 ? d : - d ) * 0.5, col, kind ) );
		this.quad( v[ 0 ], v[ 1 ], v[ 3 ], v[ 2 ] ); this.quad( v[ 4 ], v[ 6 ], v[ 7 ], v[ 5 ] );
		this.quad( v[ 0 ], v[ 2 ], v[ 6 ], v[ 4 ] ); this.quad( v[ 1 ], v[ 5 ], v[ 7 ], v[ 3 ] );
		this.quad( v[ 2 ], v[ 3 ], v[ 7 ], v[ 6 ] ); this.quad( v[ 0 ], v[ 4 ], v[ 5 ], v[ 1 ] );

	}

	/** Curved sail: triangle (tack, head, clew) subdivided with camber. */
	sail( tack, head, clew, camber, col ) {

		const N = 6;
		const idx = [];
		const nx = - ( clew[ 2 ] - tack[ 2 ] ), nz = clew[ 0 ] - tack[ 0 ];
		const nl = Math.hypot( nx, nz ) || 1;
		for ( let j = 0; j <= N; j ++ ) {

			const row = [];
			for ( let i = 0; i <= N - j; i ++ ) {

				const u = i / N, v = j / N; // u toward clew, v toward head
				const w = 1 - u - v;
				const bulge = camber * Math.sin( Math.PI * Math.min( 1, u / Math.max( 1e-3, 1 - v ) ) ) * ( 1 - v );
				row.push( this.vert(
					tack[ 0 ] * w + clew[ 0 ] * u + head[ 0 ] * v + nx / nl * bulge,
					tack[ 1 ] * w + clew[ 1 ] * u + head[ 1 ] * v,
					tack[ 2 ] * w + clew[ 2 ] * u + head[ 2 ] * v + nz / nl * bulge, col, 1 ) );

			}

			idx.push( row );

		}

		for ( let j = 0; j < N; j ++ ) for ( let i = 0; i < N - j; i ++ ) {

			this.tri( idx[ j ][ i ], idx[ j ][ i + 1 ], idx[ j + 1 ][ i ] );
			if ( i < N - j - 1 ) this.tri( idx[ j ][ i + 1 ], idx[ j + 1 ][ i + 1 ], idx[ j + 1 ][ i ] );

		}

	}

	build() {

		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( this.p, 3 ) );
		g.setAttribute( 'color', new THREE.Float32BufferAttribute( this.c, 3 ) );
		g.setAttribute( 'kind', new THREE.Float32BufferAttribute( this.k, 1 ) );
		g.setIndex( this.i );
		g.computeVertexNormals();
		return g;

	}

}

const HULL_WHITE = [ 0.86, 0.86, 0.84 ];
const HULL_NAVY = [ 0.04, 0.07, 0.15 ];
const STRIPE = [ 0.03, 0.08, 0.22 ];
const ANTIFOUL = [ 0.25, 0.05, 0.04 ];
const TEAK = [ 0.42, 0.28, 0.16 ];
const METAL = [ 0.6, 0.6, 0.62 ];
const CABIN = [ 0.82, 0.82, 0.8 ];
const GLASS = [ 0.03, 0.04, 0.05 ];
const SAILCLOTH = [ 0.88, 0.86, 0.8 ];
const LIGHT = [ 1, 1, 1 ];

function buildSail( m, L, navy ) {

	m.hull( L, L * 0.3, L * 0.09, L * 0.13, 0, navy ? HULL_NAVY : HULL_WHITE );
	const F = L * 0.09;
	m.box( 0, F, - L * 0.02, L * 0.16, L * 0.05, L * 0.3, CABIN );
	m.box( 0, F + L * 0.03, L * 0.08, L * 0.13, L * 0.022, L * 0.08, GLASS );
	const mastZ = L * 0.12, mastH = L * 1.35;
	m.box( 0, F, mastZ, 0.18, mastH, 0.18, METAL );
	m.box( 0, F + L * 0.12, mastZ - L * 0.22, 0.12, 0.12, L * 0.45, METAL ); // boom
	// mainsail (slightly sheeted out) and genoa
	m.sail( [ 0.1, F + L * 0.13, mastZ - 0.1 ], [ 0.05, F + mastH * 0.96, mastZ - 0.05 ], [ L * 0.12, F + L * 0.13, mastZ - L * 0.44 ], L * 0.05, SAILCLOTH );
	m.sail( [ 0, F + 0.2, L * 0.53 ], [ 0.02, F + mastH * 0.82, mastZ + 0.1 ], [ L * 0.22, F + 0.4, mastZ - L * 0.1 ], L * 0.06, SAILCLOTH );
	m.box( 0, F + mastH, mastZ, 0.35, 0.35, 0.35, LIGHT, 2 ); // anchor light

}

function buildCat( m, L ) {

	const B = L * 0.5;
	m.hull( L, L * 0.14, L * 0.1, L * 0.05, - B * 0.4 );
	m.hull( L, L * 0.14, L * 0.1, L * 0.05, B * 0.4 );
	m.box( 0, L * 0.1, - L * 0.05, B, L * 0.03, L * 0.55, HULL_WHITE ); // bridge deck
	m.box( 0, L * 0.13, 0.0, B * 0.7, L * 0.08, L * 0.3, CABIN );
	m.box( 0, L * 0.17, L * 0.1, B * 0.72, L * 0.035, L * 0.1, GLASS );
	const mastZ = L * 0.1, mastH = L * 1.25;
	m.box( 0, L * 0.21, mastZ, 0.2, mastH, 0.2, METAL );
	m.sail( [ 0.1, L * 0.3, mastZ - 0.1 ], [ 0.05, L * 0.21 + mastH * 0.97, mastZ - 0.05 ], [ L * 0.1, L * 0.3, mastZ - L * 0.42 ], L * 0.05, SAILCLOTH );
	m.sail( [ 0, L * 0.12, L * 0.5 ], [ 0.02, L * 0.21 + mastH * 0.8, mastZ + 0.1 ], [ L * 0.2, L * 0.25, mastZ - L * 0.05 ], L * 0.06, SAILCLOTH );
	m.box( 0, L * 0.21 + mastH, mastZ, 0.35, 0.35, 0.35, LIGHT, 2 );

}

function buildMotor( m, L ) {

	m.hull( L, L * 0.26, L * 0.12, L * 0.08 );
	const F = L * 0.12;
	m.box( 0, F, - L * 0.08, L * 0.21, L * 0.07, L * 0.42, CABIN );
	m.box( 0, F + L * 0.035, L * 0.06, L * 0.215, L * 0.03, L * 0.16, GLASS );
	m.box( 0, F + L * 0.07, - L * 0.12, L * 0.17, L * 0.05, L * 0.26, HULL_WHITE ); // flybridge
	m.box( 0, F + L * 0.12, - L * 0.08, 0.12, L * 0.12, 0.12, METAL ); // radar arch
	m.box( 0, F + L * 0.24, - L * 0.08, 0.3, 0.3, 0.3, LIGHT, 2 );

}

// ------------------------------------------------------------------ system

export class Boats {

	constructor() {

		this.group = new THREE.Group();
		this.group.name = 'Boats';
		this.boats = [];
		this.wakeData = uniformArray( new Array( MAX_BOATS ).fill( 0 ).map( () => new THREE.Vector4( 1e7, 1e7, 0, 1 ) ), 'vec4' ); // x, z, speed, heading
		this.io = new Float64Array( 8 ); // sampleWaves in/out
		this._tmp = { x: 0, z: 0 };

		const material = this._material();
		const rnd = mulberry32( 2024 );
		const geoCache = {};

		for ( let i = 0; i < FLEET.length && i < MAX_BOATS; i ++ ) {

			const f = FLEET[ i ];
			const navy = f.type === 'sail' && rnd() < 0.3;
			const key = f.type + f.len + ( navy ? 'n' : '' );
			if ( ! geoCache[ key ] ) {

				const m = new Mesher();
				if ( f.type === 'sail' ) buildSail( m, f.len, navy );
				else if ( f.type === 'cat' ) buildCat( m, f.len );
				else buildMotor( m, f.len );
				geoCache[ key ] = m.build();

			}

			const mesh = new THREE.Mesh( geoCache[ key ], material );
			mesh.castShadow = true;
			mesh.receiveShadow = false;
			mesh.rotation.order = 'YXZ';
			mesh.matrixAutoUpdate = true;
			this.group.add( mesh );

			const c = bearingToXZ( f.b, f.d, { x: 0, z: 0 } );
			const boat = {
				mesh, cx: c.x, cz: c.z, ra: f.ra, rb: f.rb, rot: rnd() * Math.PI,
				dir: rnd() < 0.5 ? 1 : - 1, phase0: rnd() * Math.PI * 2, speed: f.v, len: f.len,
				pitch: 0.5, roll: 0.5, heave: 0.5 // (non-integer init: double field representation)
			};
			boat.pitch = 0; boat.roll = 0; boat.heave = 0;
			this._fitLoop( boat );
			this.boats.push( boat );

		}

	}

	/** Shrink the loop until it stays over deep water. */
	_fitLoop( b ) {

		for ( let iter = 0; iter < 12; iter ++ ) {

			let ok = true;
			for ( let a = 0; a < 64; a ++ ) {

				const p = this._loopPoint( b, a / 64 * Math.PI * 2, this._tmp );
				if ( terrainHeight( p.x, p.z ) > - 35 ) {

					ok = false; break;

				}

			}

			if ( ok ) return;
			b.ra *= 0.8; b.rb *= 0.8;

		}

	}

	_loopPoint( b, a, out ) {

		const ca = Math.cos( b.rot ), sa = Math.sin( b.rot );
		const lx = Math.cos( a ) * b.ra, lz = Math.sin( a ) * b.rb;
		out.x = b.cx + lx * ca - lz * sa;
		out.z = b.cz + lx * sa + lz * ca;
		return out;

	}

	_material() {

		const mat = new THREE.MeshStandardNodeMaterial( { side: THREE.DoubleSide } );
		const kind = attribute( 'kind', 'float' );
		const col = attribute( 'color', 'vec3' );
		mat.colorNode = col;
		mat.roughnessNode = mix( float( 0.32 ), float( 0.85 ), smoothstep( 0.5, 1.0, kind ) );
		mat.metalnessNode = float( 0 );
		mat.emissiveNode = Fn( () => {

			// sails: backlit translucency; lights: anchor / masthead lights at night
			const V = normalize( positionWorld.sub( cameraPosition ) );
			const back = pow( max( dot( V, U.sunDir ), 0 ), 3.0 ).mul( 0.5 ).add( 0.08 );
			const sail = col.mul( U.sunColor.mul( back ).mul( 0.12 ) ).mul( smoothstep( 0.5, 1.0, kind ).mul( smoothstep( 1.5, 1.0, kind ) ) );
			const lamp = vec3( 1.0, 0.92, 0.75 ).mul( U.night.mul( 60 ) ).mul( smoothstep( 1.5, 2.0, kind ) );
			return sail.add( lamp );

		} )();
		return mat;

	}

	update( app ) {

		const t = app.clock.animTime;
		const dt = app.clock.dt;
		const io = this.io;
		const k = dt > 0 ? 1 - Math.exp( - dt * 2.5 ) : 0;

		for ( let i = 0; i < this.boats.length; i ++ ) {

			const b = this.boats[ i ];
			// position on the elliptical loop + analytic tangent (heading)
			const a = b.phase0 + b.dir * t * b.speed / ( ( b.ra + b.rb ) * 0.5 );
			const ca = Math.cos( b.rot ), sa = Math.sin( b.rot );
			const ea = Math.cos( a ), eb = Math.sin( a );
			const lx = ea * b.ra, lz = eb * b.rb;
			const px = b.cx + lx * ca - lz * sa;
			const pz = b.cz + lx * sa + lz * ca;
			const tx = - eb * b.ra * b.dir, tz = ea * b.rb * b.dir;
			const heading = Math.atan2( tx * ca - tz * sa, tx * sa + tz * ca ); // yaw: local +Z along travel

			io[ 0 ] = px; io[ 1 ] = pz; io[ 2 ] = t;
			sampleWaves( io );
			// hull integrates the surface: low-pass the response
			const ch = Math.cos( heading ), sh = Math.sin( heading );
			const slopeFwd = io[ 6 ] * sh + io[ 7 ] * ch;
			const slopeSide = io[ 6 ] * ch - io[ 7 ] * sh;
			const targetPitch = - Math.atan( slopeFwd ) * 0.7;
			const targetRoll = Math.atan( slopeSide ) * 0.8 + 0.06 * b.dir; // slight heel under sail
			b.pitch += ( targetPitch - b.pitch ) * k;
			b.roll += ( targetRoll - b.roll ) * k;
			b.heave += ( io[ 4 ] - b.heave ) * k;

			// component-wise writes (no Vector3.set / Euler.set calls with double arguments)
			const m = b.mesh;
			const mp = m.position, r = m.rotation;
			mp.x = px + io[ 3 ]; mp.y = b.heave - 0.25; mp.z = pz + io[ 5 ];
			r._x = b.pitch; r._y = heading; r._z = b.roll;
			m.quaternion.setFromEuler( r, false );

			const v = this.wakeData.array[ i ];
			v.x = px; v.y = pz; v.z = b.speed; v.w = heading;

		}

	}

	/** Foam of the boats' wakes, evaluated in the ocean fragment shader. */
	wakeNode( base, t ) {

		let foam = float( 0 );
		for ( let i = 0; i < this.boats.length; i ++ ) {

			const d = this.wakeData.element( i );
			const fwd = vec2( d.w.sin(), d.w.cos() );
			const rel = base.sub( d.xy );
			const along = dot( rel, fwd ).negate(); // metres behind the boat
			const across = abs( rel.x.mul( fwd.y ).sub( rel.y.mul( fwd.x ) ) );
			const len = float( this.boats[ i ].len );
			// Kelvin wedge (19.5°): two diverging arms + turbulent centre line
			// (everything clamped to the region behind the bow: ahead of the boat `along` is
			// negative and unclamped terms overflow exp() → inf · 0 = NaN)
			const behind = max( along, 0 );
			const edge = behind.mul( 0.354 ).add( len.mul( 0.15 ) );
			const arms = exp( abs( across.sub( edge ) ).mul( - 1.2 ) );
			const centre = exp( across.div( len.mul( 0.2 ).add( behind.mul( 0.04 ) ) ).negate() ).mul( 0.8 );
			const life = smoothstep( len.mul( - 0.5 ), 0, along ).mul( exp( behind.div( max( d.z, 0.5 ).mul( 55 ) ).negate() ) );
			const n = mx_noise_float( vec3( base.mul( 0.35 ), t.mul( 0.6 ) ) ).mul( 0.5 ).add( 0.5 );
			foam = foam.add( max( arms, centre ).mul( life ).mul( smoothstep( 0.25, 0.75, n ) ).mul( 0.9 ) );

		}

		return min( foam, 1 );

	}

}
