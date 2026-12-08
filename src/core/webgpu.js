/**
 * WebGPU detection. When WebGPU is not usable (no navigator.gpu, no adapter,
 * insecure context) main.js falls back to the WebGL 2 backend of
 * WebGPURenderer and says so on screen; only if WebGL 2 is missing too is
 * the "unsupported" message shown.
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
		// a CPU adapter (WARP / "Microsoft Basic Render Driver", SwiftShader) cannot run this scene:
		// frames exceed the OS GPU watchdog (DXGI_ERROR_DEVICE_HUNG). Prefer WebGL 2 on the real GPU.
		const ai = adapter.info || {};
		// browsers often hide `description`; WARP then only shows as vendor "microsoft" (PCI 0x1414)
		const soft = ai.isFallbackAdapter === true || adapter.isFallbackAdapter === true || /^microsoft$/i.test( ai.vendor || '' ) ||
			/basic render|swiftshader|llvmpipe|warp/i.test( ( ai.description || '' ) + ' ' + ( ai.vendor || '' ) + ' ' + ( ai.device || '' ) );
		console.info( 'WebGPU adapter:', JSON.stringify( { vendor: ai.vendor, architecture: ai.architecture, device: ai.device, description: ai.description, fallback: ai.isFallbackAdapter } ) );
		const allowSoft = /[?&](software=1|capture=)/.test( location.search );
		if ( soft && ! allowSoft ) return { ok: false, reason: 'WebGPU is only available through a software (CPU) adapter' + ( ai.description ? ' (' + ai.description + ')' : '' ) + '.' };
		// keep a reference: letting the probe adapter be garbage-collected can drop the GPU instance in some Chromium builds
		window.__probeAdapter = adapter;
		const info = adapter.info || {};
		return { ok: true, adapterInfo: { vendor: info.vendor || '', architecture: info.architecture || '', description: info.description || '' } };

	} catch ( e ) {

		return { ok: false, reason: 'Requesting a WebGPU adapter failed: ' + ( e && e.message ? e.message : String( e ) ) };

	}

}

/** WebGL 2 availability (+ EXT_clip_control, needed for a reversed depth buffer) */
export function detectWebGL2() {

	try {

		const gl = document.createElement( 'canvas' ).getContext( 'webgl2' );
		if ( ! gl ) return { ok: false };
		const clipControl = gl.getExtension( 'EXT_clip_control' ) !== null;
		const dbg = gl.getExtension( 'WEBGL_debug_renderer_info' );
		const description = dbg ? String( gl.getParameter( dbg.UNMASKED_RENDERER_WEBGL ) ) : '';
		const lose = gl.getExtension( 'WEBGL_lose_context' );
		if ( lose ) lose.loseContext();
		// CPU rasterisers: a frame of this scene takes seconds to minutes there
		const software = /swiftshader|llvmpipe|softpipe|basic render|software/i.test( description );
		return { ok: true, clipControl, software, adapterInfo: { vendor: '', architecture: '', description } };

	} catch ( e ) {

		return { ok: false };

	}

}

/** non-blocking banner shown when running on the WebGL 2 fallback */
export function showNotice( text, ms = 9000 ) {

	const el = document.getElementById( 'notice' );
	if ( ! el ) return;
	el.textContent = text;
	el.hidden = false;
	setTimeout( () => el.classList.add( 'fade' ), ms );
	setTimeout( () => {

		el.hidden = true;

	}, ms + 1400 );

}

export function showUnsupported( reason, runAnywayHref = null ) {

	const el = document.getElementById( 'unsupported' );
	el.querySelector( '.reason' ).textContent = reason;
	const run = el.querySelector( '.run-anyway' );
	if ( run ) {

		run.hidden = ! runAnywayHref;
		if ( runAnywayHref ) run.querySelector( 'a' ).href = runAnywayHref;

	}

	el.hidden = false;
	document.getElementById( 'loading' ).hidden = true;

}
