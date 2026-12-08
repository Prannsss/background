import * as THREE from 'three/webgpu';

/**
 * Init-time geometry accumulator for merged static meshes (one draw call per
 * material). Each vertex carries position, normal, colour and a `params`
 * vec4: x = roughness, y = height above the element's base (m),
 * z = ambient occlusion factor, w = material flag (0 plaster, 1 paint/gloss,
 * 2 stone, 3 metal).
 */
export class GeoBuilder {

	constructor() {

		this.pos = [];
		this.nor = [];
		this.col = [];
		this.par = [];
		this.idx = [];
		this.vcount = 0;

		// current transform: yaw + translation
		this.ox = 0; this.oy = 0; this.oz = 0;
		this.cy = 1; this.sy = 0;

	}

	setFrame( x, y, z, yaw ) {

		this.ox = x; this.oy = y; this.oz = z;
		this.cy = Math.cos( yaw ); this.sy = Math.sin( yaw );

	}

	/** add a vertex in frame-local coordinates */
	v( x, y, z, nx, ny, nz, r, g, b, rough, hb, ao, flag ) {

		const c = this.cy, s = this.sy;
		this.pos.push( this.ox + x * c + z * s, this.oy + y, this.oz - x * s + z * c );
		this.nor.push( nx * c + nz * s, ny, - nx * s + nz * c );
		this.col.push( r, g, b );
		this.par.push( rough, hb, ao, flag );
		return this.vcount ++;

	}

	tri( a, b, c ) {

		this.idx.push( a, b, c );

	}

	/**
	 * Rounded (bevelled) box centred at local (x, y, z) with half sizes (hx, hy, hz).
	 * Soft plaster edges: a 4x4 grid per face pushed onto the rounded shell.
	 * `skipBottom` omits the -Y face. `baseY` is the local y of the element base (for grime).
	 */
	roundedBox( x, y, z, hx, hy, hz, r, color, rough = 0.85, flag = 0, skipBottom = true, baseY = null, aoBottom = 0.55 ) {

		r = Math.min( r, hx * 0.45, hy * 0.45, hz * 0.45 );
		const ix = hx - r, iy = hy - r, iz = hz - r;
		const by = baseY === null ? y - hy : baseY;
		const grid = [ - 1, - 0.999, 0.999, 1 ];

		const faces = [
			// [axis u, axis v, axis n, sign n]
			[ 2, 1, 0, 1 ], [ 2, 1, 0, - 1 ], [ 0, 2, 1, 1 ], [ 0, 2, 1, - 1 ], [ 0, 1, 2, 1 ], [ 0, 1, 2, - 1 ]
		];
		const half = [ hx, hy, hz ];
		const inner = [ ix, iy, iz ];
		const p = [ 0, 0, 0 ];

		for ( let f = 0; f < 6; f ++ ) {

			const [ au, av, an, sn ] = faces[ f ];
			if ( skipBottom && an === 1 && sn === - 1 ) continue;
			const start = this.vcount;

			for ( let j = 0; j < 4; j ++ ) {

				for ( let i = 0; i < 4; i ++ ) {

					// grid coordinate: outer points at ±half, inner lines at ±inner
					const gu = grid[ i ], gv = grid[ j ];
					p[ au ] = Math.abs( gu ) === 1 ? Math.sign( gu ) * half[ au ] : Math.sign( gu ) * inner[ au ];
					p[ av ] = Math.abs( gv ) === 1 ? Math.sign( gv ) * half[ av ] : Math.sign( gv ) * inner[ av ];
					p[ an ] = sn * half[ an ];
					// push onto rounded shell
					const cx = Math.max( - ix, Math.min( ix, p[ 0 ] ) );
					const cyy = Math.max( - iy, Math.min( iy, p[ 1 ] ) );
					const cz = Math.max( - iz, Math.min( iz, p[ 2 ] ) );
					let ox = p[ 0 ] - cx, oy = p[ 1 ] - cyy, oz = p[ 2 ] - cz;
					const ol = Math.hypot( ox, oy, oz ) || 1;
					ox /= ol; oy /= ol; oz /= ol;
					const px = cx + ox * r, py = cyy + oy * r, pz = cz + oz * r;
					const hb = y + py - by;
					const ao = 1 - aoBottom * Math.exp( - Math.max( hb, 0 ) / 0.7 );
					this.v( x + px, y + py, z + pz, ox, oy, oz, color[ 0 ], color[ 1 ], color[ 2 ], rough, hb, ao, flag );

				}

			}

			const flip = ( sn > 0 ) !== ( ( au + 1 ) % 3 === av );

			for ( let j = 0; j < 3; j ++ ) {

				for ( let i = 0; i < 3; i ++ ) {

					const a = start + j * 4 + i, b = a + 1, c = a + 4, d = c + 1;
					if ( flip ) {

						this.tri( a, c, b ); this.tri( b, c, d );

					} else {

						this.tri( a, b, c ); this.tri( b, d, c );

					}

				}

			}

		}

	}

	/** plain box (no bevel) – far LOD / thin parts */
	box( x, y, z, hx, hy, hz, color, rough = 0.85, flag = 0, skipBottom = true, baseY = null ) {

		const by = baseY === null ? y - hy : baseY;
		const F = [
			[ 1, 0, 0 ], [ - 1, 0, 0 ], [ 0, 1, 0 ], [ 0, - 1, 0 ], [ 0, 0, 1 ], [ 0, 0, - 1 ]
		];

		for ( let f = 0; f < 6; f ++ ) {

			const n = F[ f ];
			if ( skipBottom && n[ 1 ] === - 1 ) continue;
			// two tangents
			const t = n[ 1 ] !== 0 ? [ 1, 0, 0 ] : [ 0, 1, 0 ];
			const bt = [ n[ 1 ] * t[ 2 ] - n[ 2 ] * t[ 1 ], n[ 2 ] * t[ 0 ] - n[ 0 ] * t[ 2 ], n[ 0 ] * t[ 1 ] - n[ 1 ] * t[ 0 ] ];
			const start = this.vcount;

			for ( let k = 0; k < 4; k ++ ) {

				const su = ( k === 1 || k === 2 ) ? 1 : - 1;
				const sv = k >= 2 ? 1 : - 1;
				const px = ( n[ 0 ] + t[ 0 ] * su + bt[ 0 ] * sv ) * hx;
				const py = ( n[ 1 ] + t[ 1 ] * su + bt[ 1 ] * sv ) * hy;
				const pz = ( n[ 2 ] + t[ 2 ] * su + bt[ 2 ] * sv ) * hz;
				const hb = y + py - by;
				const ao = 1 - 0.5 * Math.exp( - Math.max( hb, 0 ) / 0.7 );
				this.v( x + px, y + py, z + pz, n[ 0 ], n[ 1 ], n[ 2 ], color[ 0 ], color[ 1 ], color[ 2 ], rough, hb, ao, flag );

			}

			this.tri( start, start + 1, start + 2 );
			this.tri( start, start + 2, start + 3 );

		}

	}

	/**
	 * Barrel vault (cave-house roof): half-ellipse cross-section spanning the
	 * local X width, extruded along local Z, with arched end caps.
	 */
	vault( x, y, z, hx, rise, hz, color, rough, baseY, segs = 12 ) {

		const ring = [];

		for ( let i = 0; i <= segs; i ++ ) {

			const a = Math.PI * ( 1 - i / segs );
			const px = Math.cos( a ) * hx, py = Math.sin( a ) * rise;
			let nx = Math.cos( a ) / hx, ny = Math.sin( a ) / rise;
			const nl = Math.hypot( nx, ny );
			nx /= nl; ny /= nl;
			ring.push( [ px, py, nx, ny ] );

		}

		const start = this.vcount;

		for ( let i = 0; i <= segs; i ++ ) {

			const [ px, py, nx, ny ] = ring[ i ];
			for ( const sz of [ - 1, 1 ] ) {

				this.v( x + px, y + py, z + sz * hz, nx, ny, 0, color[ 0 ], color[ 1 ], color[ 2 ], rough, y + py - baseY, 1, 0 );

			}

		}

		for ( let i = 0; i < segs; i ++ ) {

			const a = start + i * 2, b = a + 1, c = a + 2, d = a + 3;
			this.tri( a, c, b ); this.tri( b, c, d );

		}

		// end caps (fan)
		for ( const sz of [ - 1, 1 ] ) {

			const centre = this.v( x, y, z + sz * hz, 0, 0, sz, color[ 0 ], color[ 1 ], color[ 2 ], rough, y - baseY, 1, 0 );
			const capStart = this.vcount;

			for ( let i = 0; i <= segs; i ++ ) {

				const [ px, py ] = ring[ i ];
				this.v( x + px, y + py, z + sz * hz, 0, 0, sz, color[ 0 ], color[ 1 ], color[ 2 ], rough, y + py - baseY, 1, 0 );

			}

			for ( let i = 0; i < segs; i ++ ) {

				if ( sz > 0 ) this.tri( centre, capStart + i + 1, capStart + i );
				else this.tri( centre, capStart + i, capStart + i + 1 );

			}

		}

	}

	/** dome (hemisphere, optionally slightly onion-shaped) */
	dome( x, y, z, radius, height, color, rough, flag, baseY, lat = 10, lon = 24 ) {

		const start = this.vcount;

		for ( let j = 0; j <= lat; j ++ ) {

			const t = j / lat; // 0 at the base, 1 at the top
			const phi = t * Math.PI / 2;
			const rr = Math.cos( phi ) * radius;
			const yy = Math.sin( phi ) * height;

			for ( let i = 0; i <= lon; i ++ ) {

				const a = i / lon * Math.PI * 2;
				let nx = Math.cos( a ) * Math.cos( phi ) / radius, ny = Math.sin( phi ) / height, nz = Math.sin( a ) * Math.cos( phi ) / radius;
				const nl = Math.hypot( nx, ny, nz );
				nx /= nl; ny /= nl; nz /= nl;
				this.v( x + Math.cos( a ) * rr, y + yy, z + Math.sin( a ) * rr, nx, ny, nz, color[ 0 ], color[ 1 ], color[ 2 ], rough, y + yy - baseY, 1, flag );

			}

		}

		for ( let j = 0; j < lat; j ++ ) {

			for ( let i = 0; i < lon; i ++ ) {

				const a = start + j * ( lon + 1 ) + i, b = a + 1, c = a + lon + 1, d = c + 1;
				this.tri( a, c, b ); this.tri( b, c, d );

			}

		}

	}

	/** open cylinder (drum / pipe / column) */
	cylinder( x, y, z, radius, height, color, rough, flag, baseY, seg = 20, cap = true ) {

		const start = this.vcount;

		for ( let k = 0; k < 2; k ++ ) {

			for ( let i = 0; i <= seg; i ++ ) {

				const a = i / seg * Math.PI * 2;
				const cx = Math.cos( a ), cz = Math.sin( a );
				this.v( x + cx * radius, y + k * height, z + cz * radius, cx, 0, cz, color[ 0 ], color[ 1 ], color[ 2 ], rough, y + k * height - baseY, k === 0 ? 0.7 : 1, flag );

			}

		}

		for ( let i = 0; i < seg; i ++ ) {

			const a = start + i, b = a + 1, c = a + seg + 1, d = c + 1;
			this.tri( a, c, b ); this.tri( b, c, d );

		}

		if ( cap ) {

			const centre = this.v( x, y + height, z, 0, 1, 0, color[ 0 ], color[ 1 ], color[ 2 ], rough, y + height - baseY, 1, flag );
			const cs = this.vcount;
			for ( let i = 0; i <= seg; i ++ ) {

				const a = i / seg * Math.PI * 2;
				this.v( x + Math.cos( a ) * radius, y + height, z + Math.sin( a ) * radius, 0, 1, 0, color[ 0 ], color[ 1 ], color[ 2 ], rough, y + height - baseY, 1, flag );

			}

			for ( let i = 0; i < seg; i ++ ) this.tri( centre, cs + i + 1, cs + i );

		}

	}

	/** generic quad (local coordinates), double-sided optional */
	quad( p0, p1, p2, p3, n, color, rough, flag, hb = 1, ao = 1 ) {

		const s = this.vcount;
		for ( const p of [ p0, p1, p2, p3 ] ) this.v( p[ 0 ], p[ 1 ], p[ 2 ], n[ 0 ], n[ 1 ], n[ 2 ], color[ 0 ], color[ 1 ], color[ 2 ], rough, hb, ao, flag );
		this.tri( s, s + 1, s + 2 ); this.tri( s, s + 2, s + 3 );

	}

	/** make every triangle's winding agree with its vertex normals (robust against helper mistakes) */
	fixWinding() {

		const P = this.pos, N = this.nor, I = this.idx;

		for ( let t = 0; t < I.length; t += 3 ) {

			const a = I[ t ] * 3, b = I[ t + 1 ] * 3, c = I[ t + 2 ] * 3;
			const ux = P[ b ] - P[ a ], uy = P[ b + 1 ] - P[ a + 1 ], uz = P[ b + 2 ] - P[ a + 2 ];
			const vx = P[ c ] - P[ a ], vy = P[ c + 1 ] - P[ a + 1 ], vz = P[ c + 2 ] - P[ a + 2 ];
			const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
			const sx = N[ a ] + N[ b ] + N[ c ], sy = N[ a + 1 ] + N[ b + 1 ] + N[ c + 1 ], sz = N[ a + 2 ] + N[ b + 2 ] + N[ c + 2 ];

			if ( nx * sx + ny * sy + nz * sz < 0 ) {

				const tmp = I[ t + 1 ]; I[ t + 1 ] = I[ t + 2 ]; I[ t + 2 ] = tmp;

			}

		}

	}

	build() {

		this.fixWinding();
		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( this.pos, 3 ) );
		g.setAttribute( 'normal', new THREE.Float32BufferAttribute( this.nor, 3 ) );
		g.setAttribute( 'color', new THREE.Float32BufferAttribute( this.col, 3 ) );
		g.setAttribute( 'params', new THREE.Float32BufferAttribute( this.par, 4 ) );
		g.setIndex( this.vcount > 65535 ? new THREE.Uint32BufferAttribute( this.idx, 1 ) : new THREE.Uint16BufferAttribute( this.idx, 1 ) );
		g.computeBoundingSphere();
		g.computeBoundingBox();
		return g;

	}

}
