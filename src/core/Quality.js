/**
 * Quality tiers. Chosen once at start-up (main.js) before the world modules
 * are built; every system reads `Q` at construction time.
 *
 *   high   – desktop / recent GPUs (WebGPU)
 *   medium – older or integrated GPUs on WebGPU
 *   low    – WebGL 2 fallback / very old integrated GPUs (e.g. Intel HD 4000–6000)
 *
 * Override with ?quality=high|medium|low. Independently of the tier, dynamic
 * resolution (App) lowers the render scale when frames take too long and
 * raises it again when there is headroom (disable with ?dynres=0).
 */

export const TIERS = {
	high: {
		name: 'high',
		scaleMax: 1.5, // device pixels per CSS pixel (capped by devicePixelRatio)
		scaleMin: 0.6,
		msaa: 4,
		sunShadow: 4096,
		moonShadow: 2048,
		dof: true,
		bloom: true,
		flowerDensity: 1.0,
		flowerLOD: 0, // 0 full triplet geometry, 1 reduced
		plantShadows: true,
		petals: 420,
		oceanSegs: 448,
		oceanGrowth: 1.032,
		lutEvery: 1 // sky LUT refresh period (frames)
	},
	medium: {
		name: 'medium',
		scaleMax: 1.0,
		scaleMin: 0.5,
		msaa: 4,
		sunShadow: 2048,
		moonShadow: 0,
		dof: true,
		bloom: true,
		flowerDensity: 0.6,
		flowerLOD: 1,
		plantShadows: true,
		petals: 220,
		oceanSegs: 320,
		oceanGrowth: 1.04,
		lutEvery: 3
	},
	low: {
		name: 'low',
		scaleMax: 0.75,
		scaleMin: 0.45,
		msaa: 0,
		sunShadow: 1024,
		moonShadow: 0,
		dof: false,
		bloom: false,
		flowerDensity: 0.35,
		flowerLOD: 1,
		plantShadows: false,
		petals: 120,
		oceanSegs: 224,
		oceanGrowth: 1.055,
		lutEvery: 8
	}
};

/** the active tier (mutated once by selectQuality) */
export const Q = { ...TIERS.high };

/**
 * @param {URLSearchParams} params
 * @param {boolean} webgl          running on the WebGL 2 fallback
 * @param {object} adapterInfo     { vendor, architecture, description }
 */
export function selectQuality( params, webgl, adapterInfo = {} ) {

	let name = params.get( 'quality' );

	if ( ! TIERS[ name ] ) {

		const desc = ( ( adapterInfo.vendor || '' ) + ' ' + ( adapterInfo.architecture || '' ) + ' ' + ( adapterInfo.description || '' ) ).toLowerCase();
		// Intel integrated GPUs before Gen 12 (Xe): HD / UHD 5xx–6xx, Iris (Plus) Gen 8–11
		const oldIntel = /intel/.test( desc ) && ! /xe|arc|gen-?1[2-9]|12lp/.test( desc );

		if ( webgl ) name = 'low';
		else if ( oldIntel ) name = 'medium';
		else name = 'high';

	}

	Object.assign( Q, TIERS[ name ] );
	return Q;

}
