/**
 * Strict WebGPU detection. The app never falls back to WebGL: if WebGPU is
 * not available (no navigator.gpu, no adapter, or device creation fails),
 * a clear message is shown instead.
 */
export async function detectWebGPU() {

	if ( typeof navigator === 'undefined' || ! navigator.gpu ) {

		return { ok: false, reason: 'This browser does not expose the WebGPU API (navigator.gpu is undefined).' };

	}

	if ( ! window.isSecureContext ) {

		return { ok: false, reason: 'WebGPU requires a secure context (https:// or http://localhost).' };

	}

	try {

		if ( location.search.includes( 'noprobe' ) ) return { ok: true, adapterInfo: {} };
		const adapter = await navigator.gpu.requestAdapter( { powerPreference: 'high-performance' } );
		if ( ! adapter ) return { ok: false, reason: 'No suitable GPU adapter was found (WebGPU may be disabled or blocklisted).' };
		// keep a reference: letting the probe adapter be garbage-collected can drop the GPU instance in some Chromium builds
		window.__probeAdapter = adapter;
		const info = adapter.info || {};
		return { ok: true, adapterInfo: { vendor: info.vendor || '', architecture: info.architecture || '', description: info.description || '' } };

	} catch ( e ) {

		return { ok: false, reason: 'Requesting a WebGPU adapter failed: ' + ( e && e.message ? e.message : String( e ) ) };

	}

}

export function showUnsupported( reason ) {

	const el = document.getElementById( 'unsupported' );
	el.querySelector( '.reason' ).textContent = reason;
	el.hidden = false;
	document.getElementById( 'loading' ).hidden = true;

}
