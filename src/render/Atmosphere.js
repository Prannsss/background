import * as THREE from 'three/webgpu';
import {
	Fn, Loop, If, vec2, vec3, vec4, float, uvec2, uint, instanceIndex, textureStore, texture,
	exp, sqrt, max, min, abs, clamp, mix, smoothstep, normalize, dot, pow, atan, asin, sin, cos,
	positionWorld, cameraPosition, select, output, length, fract, floor, hash, mx_fractal_noise_float,
	mx_noise_float, step, sign, cross, uv as quadUV
} from 'three/tsl';
import { ATMO } from '../core/AtmosphereModel.js';
import { U } from './Uniforms.js';

/**
 * GPU atmosphere:
 *  1. A compute shader integrates single scattering (+ approximate multiple
 *     scattering) for the sun AND the moon into a 256x128 sky-view LUT
 *     (absolute azimuth, non-linear elevation) every frame.
 *  2. `skyLUT(dir)` samples it – used by the sky dome, the ocean reflections,
 *     pools, aerial perspective and the image-based ambient light.
 *  3. The sky dome adds the analytic sun disc, the phase-correct moon,
 *     procedural stars + Milky Way (rotating with sidereal time) and a
 *     drifting cloud layer.
 */

export const LUT_W = 256;
export const LUT_H = 128;

const PI = Math.PI;
const R_E = ATMO.earthRadius;
const R_A = ATMO.atmosphereRadius;
const VIEW_R = R_E + ATMO.viewerAltitude;

const betaR = vec3( ...ATMO.rayleighScattering );
const betaO = vec3( ...ATMO.ozoneAbsorption );

// ------------------------------------------------------------------ helpers

export const dirToLutUV = /*@__PURE__*/ Fn( ( [ dir ] ) => {

	const az = atan( dir.x, dir.z.negate() ); // -π..π, 0 = camera forward
	const el = asin( clamp( dir.y, - 1, 1 ) );
	const u = az.div( 2 * PI ).add( 0.5 );
	const s = sqrt( abs( el ).div( PI / 2 ) );
	const v = float( 0.5 ).add( sign( el ).mul( s ).mul( 0.5 ) );
	return vec2( u, v );

} );

const lutUVToDir = /*@__PURE__*/ Fn( ( [ uv ] ) => {

	const az = uv.x.sub( 0.5 ).mul( 2 * PI );
	const s = uv.y.sub( 0.5 ).mul( 2 );
	const el = sign( s ).mul( s ).mul( s ).mul( PI / 2 );
	const ce = cos( el );
	return vec3( ce.mul( sin( az ) ), sin( el ), ce.mul( cos( az ) ).negate() );

} );

const raySphereFar = /*@__PURE__*/ Fn( ( [ p, d, r ] ) => {

	const b = dot( p, d );
	const c = dot( p, p ).sub( float( r ).mul( r ) );
	const disc = b.mul( b ).sub( c );
	return select( disc.lessThan( 0 ), float( - 1 ), b.negate().add( sqrt( max( disc, 0 ) ) ) );

} );

const rayGround = /*@__PURE__*/ Fn( ( [ p, d ] ) => {

	const b = dot( p, d );
	const c = dot( p, p ).sub( R_E * R_E );
	const disc = b.mul( b ).sub( c );
	const t = b.negate().sub( sqrt( max( disc, 0 ) ) );
	return select( disc.lessThan( 0 ).or( t.lessThan( 0 ) ), float( - 1 ), t );

} );

/** optical depth (rgb) along a light ray + soft earth shadow in .w */
const lightOpticalDepth = /*@__PURE__*/ Fn( ( [ p, L ] ) => {

	const tMax = max( raySphereFar( p, L, R_A ), 0 );
	const b = dot( p, L );
	const rc = sqrt( max( dot( p, p ).sub( b.mul( b ) ), 0 ) );
	const shadow = select( b.lessThan( 0 ), smoothstep( R_E - 2.0, R_E + 1.0, rc ), float( 1 ) );

	const dt = tMax.div( ATMO.lightSteps );
	const odR = float( 0 ).toVar();
	const odM = float( 0 ).toVar();
	const odO = float( 0 ).toVar();

	Loop( ATMO.lightSteps, ( { i } ) => {

		const t = float( i ).add( 0.5 ).mul( dt );
		const h = length( p.add( L.mul( t ) ) ).sub( R_E );
		odR.addAssign( exp( h.negate().div( ATMO.rayleighScaleHeight ) ) );
		odM.addAssign( exp( h.negate().div( ATMO.mieScaleHeight ) ) );
		odO.addAssign( max( float( 1 ).sub( abs( h.sub( ATMO.ozoneCenter ) ).div( ATMO.ozoneWidth ) ), 0 ) );

	} );

	const od = betaR.mul( odR ).add( odM.mul( ATMO.mieExtinction ) ).add( betaO.mul( odO ) ).mul( dt );
	return vec4( od, shadow );

} );

const rayleighPhase = ( mu ) => mu.mul( mu ).add( 1 ).mul( 3 / ( 16 * PI ) );

const miePhase = ( mu, g ) => {

	const g2 = g * g;
	const k = 3 / ( 8 * PI ) * ( 1 - g2 ) / ( 2 + g2 );
	return mu.mul( mu ).add( 1 ).mul( k ).div( pow( float( 1 + g2 ).sub( mu.mul( 2 * g ) ), 1.5 ) );

};

/** In-scattered radiance from both sun and moon along a view ray. */
const integrateSky = /*@__PURE__*/ Fn( ( [ dir ] ) => {

	const p0 = vec3( 0, VIEW_R, 0 );
	const tTop = raySphereFar( p0, dir, R_A );
	const tG = rayGround( p0, dir );
	const tMax = select( tG.greaterThan( 0 ), tG, tTop ).toVar();

	const sunL = U.sunDir;
	const moonL = U.moonDir;
	const muS = dot( dir, sunL );
	const muM = dot( dir, moonL );
	const pRs = rayleighPhase( muS ), pMs = miePhase( muS, ATMO.mieG );
	const pRm = rayleighPhase( muM ), pMm = miePhase( muM, ATMO.mieG );
	const ms = ATMO.multiScattering / ( 4 * PI );

	const T = vec3( 1 ).toVar();
	const Lsum = vec3( 0 ).toVar();
	const tPrev = float( 0 ).toVar();
	const N = ATMO.primarySteps;

	Loop( N, ( { i } ) => {

		const f = float( i ).add( 1 ).div( N );
		const t = tMax.mul( f ).mul( f );
		const dt = t.sub( tPrev ).toVar();
		const tm = t.add( tPrev ).mul( 0.5 ).toVar();

		const p = p0.add( dir.mul( tm ) );
		const h = length( p ).sub( R_E );
		const dR = exp( h.negate().div( ATMO.rayleighScaleHeight ) );
		const dM = exp( h.negate().div( ATMO.mieScaleHeight ) );
		const dO = max( float( 1 ).sub( abs( h.sub( ATMO.ozoneCenter ) ).div( ATMO.ozoneWidth ) ), 0 );

		const sR = betaR.mul( dR );
		const sM = dM.mul( ATMO.mieScattering );
		const ext = sR.add( dM.mul( ATMO.mieExtinction ) ).add( betaO.mul( dO ) );

		const odS = lightOpticalDepth( p, sunL );
		const Ts = exp( odS.xyz.negate() ).mul( odS.w );
		const odM = lightOpticalDepth( p, moonL );
		const Tm = exp( odM.xyz.negate() ).mul( odM.w );

		const msS = sqrt( Ts ).mul( ms );
		const msM = sqrt( Tm ).mul( ms );

		const scatS = sR.mul( Ts.mul( pRs ).add( msS ) ).add( sM.mul( Ts.mul( pMs ).add( msS ) ) ).mul( U.sunE );
		const scatM = sR.mul( Tm.mul( pRm ).add( msM ) ).add( sM.mul( Tm.mul( pMm ).add( msM ) ) ).mul( U.moonE );
		const scatter = scatS.add( scatM );

		const stepT = exp( ext.negate().mul( dt ) );
		const integ = scatter.sub( scatter.mul( stepT ) ).div( max( ext, vec3( 1e-7 ) ) );
		Lsum.addAssign( T.mul( integ ) );
		T.mulAssign( stepT );
		tPrev.assign( t );

	} );

	return Lsum;

} );

// ------------------------------------------------------------------ class

export class Atmosphere {

	/**
	 * @param {object} [opts]
	 * @param {boolean} [opts.webgl] build the LUT with a full-screen fragment pass
	 *   (WebGL 2 fallback: no storage textures / compute writes there)
	 */
	constructor( opts = {} ) {

		this.webgl = opts.webgl === true;

		if ( this.webgl ) {

			const rt = new THREE.RenderTarget( LUT_W, LUT_H, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false } );
			const t = rt.texture;
			t.minFilter = THREE.LinearFilter;
			t.magFilter = THREE.LinearFilter;
			t.wrapS = THREE.RepeatWrapping;
			t.wrapT = THREE.ClampToEdgeWrapping;
			this.lutTarget = rt;
			this.lutTexture = t;
			const mat = new THREE.MeshBasicNodeMaterial();
			mat.fragmentNode = Fn( () => vec4( integrateSky( lutUVToDir( quadUV() ) ), 1 ) )();
			this.lutQuad = new THREE.QuadMesh( mat );

		} else {

			const lut = new THREE.StorageTexture( LUT_W, LUT_H );
			lut.type = THREE.HalfFloatType;
			lut.format = THREE.RGBAFormat;
			lut.minFilter = THREE.LinearFilter;
			lut.magFilter = THREE.LinearFilter;
			lut.generateMipmaps = false;
			lut.wrapS = THREE.RepeatWrapping;
			lut.wrapT = THREE.ClampToEdgeWrapping;
			this.lutTexture = lut;

			this.computeNode = Fn( () => {

				const idx = instanceIndex;
				const x = idx.mod( LUT_W );
				const y = idx.div( LUT_W );
				const uv = vec2( float( x ).add( 0.5 ).div( LUT_W ), float( y ).add( 0.5 ).div( LUT_H ) );
				const dir = lutUVToDir( uv );
				const L = integrateSky( dir );
				textureStore( lut, uvec2( x, y ), vec4( L, 1 ) ).toWriteOnly();

			} )().compute( LUT_W * LUT_H, [ 64 ] );

		}

		this.skyDome = this._createSkyDome();

	}

	update( renderer ) {

		if ( this.webgl ) {

			const prev = renderer.getRenderTarget();
			renderer.setRenderTarget( this.lutTarget );
			this.lutQuad.render( renderer );
			renderer.setRenderTarget( prev );

		} else {

			renderer.compute( this.computeNode );

		}

	}

	_createSkyDome() {

		const geo = new THREE.SphereGeometry( 80000, 64, 32 );
		const mat = new THREE.MeshBasicNodeMaterial( { side: THREE.BackSide, depthWrite: false, fog: false } );
		mat.colorNode = skyColorNode();
		const mesh = new THREE.Mesh( geo, mat );
		mesh.frustumCulled = false;
		mesh.renderOrder = - 100;
		mesh.name = 'SkyDome';
		return mesh;

	}

}

// ------------------------------------------------------------------ shared sampling

let _lutTex = null;

export function setLUT( tex ) {

	_lutTex = tex;

}

/** Night airglow floor (matches the CPU environment model). */
const AIRGLOW = vec3( 0.0016, 0.0026, 0.0052 );

/** Sky radiance (no sun/moon discs) for any world direction. */
export const skyLUT = /*@__PURE__*/ Fn( ( [ dir ] ) => {

	const uv = dirToLutUV( dir );
	return texture( _lutTex, uv ).rgb.add( AIRGLOW.mul( float( 1.3 ).sub( clamp( dir.y, 0, 1 ).mul( 0.3 ) ) ) );

} );

// ------------------------------------------------------------------ sky dome shading

/** Transmittance approximation along a view ray (for stars / discs / clouds). */
const viewTransmittance = Fn( ( [ dir ] ) => {

	const mu = max( dir.y, 0.0 );
	// relative air mass (Kasten & Young)
	const elevDeg = asin( mu ).mul( 180 / PI );
	const airMass = float( 1 ).div( mu.add( pow( elevDeg.add( 6.07995 ), - 1.6364 ).mul( 0.50572 ) ) );
	const tau = betaR.mul( ATMO.rayleighScaleHeight ).add( ATMO.mieExtinction * ATMO.mieScaleHeight ).add( betaO.mul( 15 ) );
	return exp( tau.mul( airMass ).negate() );

} );

const starLayer = Fn( ( [ eqDir, scale, threshold, intensity ] ) => {

	const p = eqDir.mul( scale );
	const cell = floor( p );
	const h1 = hash( cell.x.mul( 127.1 ).add( cell.y.mul( 311.7 ) ).add( cell.z.mul( 74.7 ) ) );
	const h2 = hash( cell.x.mul( 269.5 ).add( cell.y.mul( 183.3 ) ).add( cell.z.mul( 246.1 ) ) );
	const h3 = hash( cell.x.mul( 113.5 ).add( cell.y.mul( 271.9 ) ).add( cell.z.mul( 124.6 ) ) );
	const starPos = cell.add( vec3( h1, h2, h3 ).mul( 0.7 ).add( 0.15 ) );
	const d = length( p.sub( starPos ) );
	const present = step( threshold, h1.mul( 0.37 ).add( h2.mul( 0.63 ) ) );
	const mag = pow( h3, 6.0 ).mul( 0.9 ).add( 0.1 );
	const core = exp( d.mul( d ).mul( - 900.0 ) );
	const halo = exp( d.mul( d ).mul( - 120.0 ) ).mul( 0.08 );
	const twinkle = sin( U.time.mul( h2.mul( 3.0 ).add( 1.5 ) ).add( h1.mul( 60 ) ) ).mul( 0.3 ).add( 0.85 );
	// colour temperature: blue-white to orange
	const tint = mix( vec3( 1.0, 0.72, 0.5 ), vec3( 0.75, 0.85, 1.0 ), h2 );
	return tint.mul( core.add( halo ).mul( mag ).mul( present ).mul( twinkle ).mul( intensity ) );

} );

const starsNode = Fn( ( [ dir ] ) => {

	// scene -> equatorial (transpose of the equatorial->scene rotation)
	const eq = vec3( dot( dir, U.starX ), dot( dir, U.starY ), dot( dir, U.starZ ) );
	const s = starLayer( eq, 220.0, 0.82, 1.4 ).add( starLayer( eq, 520.0, 0.78, 0.55 ) ).add( starLayer( eq, 90.0, 0.93, 4.0 ) );

	// Milky Way: band around the galactic equator (pole at RA 12h51m, Dec +27°)
	const gp = vec3( - 0.8676, - 0.1981, 0.4560 );
	const g = dot( eq, gp );
	const band = exp( g.mul( g ).mul( - 18.0 ) );
	const mwNoise = mx_fractal_noise_float( eq.mul( 9.0 ), 4, 2.0, 0.55 ).mul( 0.5 ).add( 0.5 );
	const dust = smoothstep( 0.35, 0.7, mx_fractal_noise_float( eq.mul( 16.0 ).add( 3.1 ), 3, 2.0, 0.5 ).mul( 0.5 ).add( 0.5 ) );
	const mw = vec3( 0.55, 0.6, 0.75 ).mul( band.mul( mwNoise ).mul( float( 1 ).sub( dust.mul( 0.6 ) ) ).mul( 0.018 ) );

	return s.mul( 0.06 ).add( mw );

} );

const sunDiscNode = Fn( ( [ dir ] ) => {

	const cosA = dot( dir, U.sunDir );
	const ang = sqrt( max( float( 2 ).sub( cosA.mul( 2 ) ), 0 ) ); // ≈ angle (rad)
	const R = 0.0058; // 0.33° – slightly enlarged for presence
	const r = ang.div( R );
	const inside = smoothstep( 1.0, 0.92, r );
	const mu = sqrt( max( float( 1 ).sub( r.mul( r ) ), 0 ) );
	const limb = vec3( 0.40, 0.55, 0.72 ).mul( float( 1 ).sub( mu ) ).oneMinus().max( 0 ); // limb darkening
	const T = viewTransmittance( dir );
	return T.mul( limb ).mul( inside ).mul( U.sunE ).mul( 2600.0 ).mul( U.sunDisk );

} );

const moonDiscNode = Fn( ( [ dir ] ) => {

	const md = U.moonDir;
	const R = 0.0082; // 0.47° – slightly enlarged (wide-angle presence)
	// local tangent frame around the moon direction
	const up = select( abs( md.y ).greaterThan( 0.99 ), vec3( 1, 0, 0 ), vec3( 0, 1, 0 ) );
	const tx = normalize( cross( up, md ) );
	const ty = cross( md, tx );
	const q = vec2( dot( dir, tx ), dot( dir, ty ) ).div( R );
	const r2 = dot( q, q );
	const front = dot( dir, md ).greaterThan( 0 );
	const inside = smoothstep( 1.0, 0.94, sqrt( r2 ) ).mul( select( front, float( 1 ), float( 0 ) ) );
	const z = sqrt( max( float( 1 ).sub( r2 ), 0 ) );
	// sphere normal (facing the viewer = -md)
	const n = normalize( tx.mul( q.x ).add( ty.mul( q.y ) ).sub( md.mul( z ) ) );
	const lit = max( dot( n, U.sunDir ), 0 );
	const terminator = smoothstep( 0.0, 0.08, lit );
	// maria / craters
	const surf = mx_fractal_noise_float( vec3( q.mul( 2.2 ), 0.3 ), 4, 2.1, 0.55 );
	const maria = smoothstep( - 0.05, 0.35, surf ).mul( 0.35 ).oneMinus();
	const crater = mx_noise_float( vec3( q.mul( 11.0 ), 1.7 ) ).mul( 0.08 ).add( 1.0 );
	const albedo = maria.mul( crater ).mul( vec3( 1.0, 0.97, 0.92 ) );
	const sunlit = albedo.mul( lit.mul( 0.85 ).add( 0.15 ).mul( terminator ) );
	const earthshine = albedo.mul( 0.012 );
	const T = viewTransmittance( dir );
	return T.mul( sunlit.add( earthshine ) ).mul( inside ).mul( 2.2 ).mul( U.moonDisk );

} );

const cloudsNode = Fn( ( [ dir, skyCol ] ) => {

	const dy = max( dir.y, 0.0 );
	const h = float( 2.2 ); // km cloud deck
	const t = h.div( dy.add( 0.035 ) );
	const pos = dir.xz.mul( t );
	const wind = U.windDir.mul( U.time.mul( 0.0045 ) );
	const uv = pos.mul( 0.18 ).add( wind );

	const base = mx_fractal_noise_float( vec3( uv.x, uv.y, U.time.mul( 0.002 ) ), 5, 2.03, 0.5 );
	const wisps = mx_fractal_noise_float( vec3( uv.x.mul( 3.0 ).add( 7.3 ), uv.y.mul( 0.9 ), 0.4 ), 4, 2.1, 0.5 );
	const coverage = base.mul( 0.8 ).add( wisps.mul( 0.35 ) );
	const density = smoothstep( 0.18, 0.62, coverage ).mul( smoothstep( 0.0, 0.12, dy ) );

	// lighting: forward scattering toward the sun, ambient from the sky
	const muS = dot( dir, U.sunDir );
	const muM = dot( dir, U.moonDir );
	const fwdS = pow( max( muS, 0 ), 8.0 ).mul( 2.5 ).add( 0.55 );
	const fwdM = pow( max( muM, 0 ), 8.0 ).mul( 2.5 ).add( 0.55 );
	const self = float( 1 ).sub( density.mul( 0.45 ) );
	const lit = U.sunColor.mul( fwdS ).add( U.moonColor.mul( fwdM ) ).mul( self ).mul( 0.085 );
	const amb = U.zenith.mul( 1.4 );
	const cloudCol = lit.add( amb );
	// distant clouds fade into the haze
	const haze = exp( t.mul( - 0.012 ) );
	const alpha = density.mul( haze ).mul( 0.85 ).mul( U.atmoEnabled );
	return mix( skyCol, cloudCol, alpha );

} );

export function skyColorNode() {

	return Fn( () => {

		const dir = normalize( positionWorld.sub( cameraPosition ) ).toVar();
		const d = vec3( dir.x, max( dir.y, 0.0005 ), dir.z ).normalize();
		const dbg = new URLSearchParams( location.search ).get( 'skydbg' );
		if ( dbg === 'dir' ) return vec3( d.y, d.x.mul( 0.5 ).add( 0.5 ), 0.2 );
		if ( dbg === 'direct' ) return integrateSky( d );
		if ( dbg === 'lut' ) return skyLUT( d );
		if ( dbg === 'uv' ) return vec3( dirToLutUV( d ), 0 );
		if ( dbg === 'tmax' ) return vec3( raySphereFar( vec3( 0, VIEW_R, 0 ), d, R_A ).div( 1000 ), rayGround( vec3( 0, VIEW_R, 0 ), d ), 0 );
		if ( dbg === 'od' ) { const o = lightOpticalDepth( vec3( 0, VIEW_R, 0 ), U.sunDir ); return vec3( o.x, o.w, U.sunE.div( 100 ) ); }
		const sky = skyLUT( d ).toVar();
		const T = viewTransmittance( d );
		const stars = starsNode( d ).mul( U.starVis ).mul( T );
		const col = sky.add( stars ).add( moonDiscNode( d ) );
		const withClouds = cloudsNode( d, col );
		return withClouds.add( sunDiscNode( d ) );

	} )();

}

// ------------------------------------------------------------------ aerial perspective

/**
 * Aerial perspective (atmospheric haze) applied to every lit material via
 * `scene.fogNode`. Wavelength dependent extinction, in-scatter colour taken
 * from the sky LUT along the view direction near the horizon.
 */
export function createAerialPerspective() {

	return Fn( () => {

		const toFrag = positionWorld.sub( cameraPosition );
		const dist = length( toFrag ).div( 1000 ); // km
		const dir = toFrag.normalize();
		const hd = vec3( dir.x, clamp( dir.y, 0.0, 0.08 ), dir.z ).normalize();
		const inscatterCol = skyLUT( hd );
		// haze thins with altitude (mean height of the segment)
		const meanH = positionWorld.y.add( cameraPosition.y ).mul( 0.5 ).div( 1000 );
		const densityScale = exp( meanH.negate().div( 1.2 ) ).mul( U.hazeDensity );
		const ext = vec3( 0.040, 0.052, 0.072 ).mul( densityScale ).mul( U.atmoEnabled.mul( 0.85 ).add( 0.15 ) );
		const Tr = exp( ext.mul( dist ).negate() );
		return vec4( output.rgb.mul( Tr ).add( inscatterCol.mul( Tr.oneMinus() ) ), output.a );

	} )();

}

// ------------------------------------------------------------------ image based ambient

/**
 * Environment node: radiance (reflections) and irradiance (diffuse ambient)
 * derived from the same atmosphere. Used as `scene.environmentNode`.
 * Radiance: the sky LUT sampled along the reflection vector, fading toward a
 * diffuse estimate with roughness. Irradiance: zenith / 4 horizon probes /
 * ground bounce interpolated by the normal.
 */
export const skyIrradiance = /*@__PURE__*/ Fn( ( [ n ] ) => {

	const up = clamp( n.y.mul( 0.5 ).add( 0.5 ), 0, 1 );
	const hRight = U.horizon.element( 0 ), hLeft = U.horizon.element( 1 ), hBack = U.horizon.element( 2 ), hFwd = U.horizon.element( 3 );
	const side = hRight.mul( max( n.x, 0 ) ).add( hLeft.mul( max( n.x.negate(), 0 ) ) )
		.add( hBack.mul( max( n.z, 0 ) ) ).add( hFwd.mul( max( n.z.negate(), 0 ) ) );
	const sideW = abs( n.x ).add( abs( n.z ) ).max( 1e-3 );
	const horizonAvg = hRight.add( hLeft ).add( hBack ).add( hFwd ).mul( 0.25 );
	const horiz = mix( horizonAvg, side.div( sideW ), 0.7 );
	const skyPart = mix( horiz, U.zenith, clamp( n.y, 0, 1 ) );
	// radiance -> irradiance: integrate the visible sky fraction
	const sky = skyPart.mul( up.mul( up ) ).mul( PI );
	const ground = U.groundBounce.mul( float( 1 ).sub( up ).mul( PI ) );
	return sky.add( ground );

} );

class SkyEnvironmentNode extends THREE.Node {

	static get type() {

		return 'SkyEnvironmentNode';

	}

	constructor() {

		super( 'vec3' );

	}

	setup( builder ) {

		const ctx = builder.context;
		const dir = ctx.getUV ? ctx.getUV( this, builder ) : vec3( 0, 1, 0 );
		const level = ctx.getTextureLevel ? ctx.getTextureLevel( this ) : null;

		if ( level === null || level.isConstNode === true ) {

			// irradiance context: EnvironmentNode multiplies by π – return radiance-equivalent
			return skyIrradiance( dir ).div( PI );

		}

		const rough = clamp( level, 0, 1 );
		const d = vec3( dir.x, abs( dir.y ), dir.z ).normalize();
		// reflections below the horizon see the sea / ground, not the sky
		const below = smoothstep( 0.0, - 0.15, dir.y );
		const sharp = mix( skyLUT( d ), U.groundBounce.mul( 1.2 ), below.mul( 0.7 ) );
		const diffuse = skyIrradiance( dir ).div( PI );
		return mix( sharp, diffuse, smoothstep( 0.15, 0.85, rough ) );

	}

}

export function createSkyEnvironmentNode() {

	return new SkyEnvironmentNode();

}
