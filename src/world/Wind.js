import { U } from '../render/Uniforms.js';

/**
 * Environmental wind: a prevailing north-westerly (meltemi-like) breeze with
 * layered, non-repeating gusts (sum of incommensurate sines). Produces the
 * uniforms used by the bougainvillea sway, petals compute shader, clouds,
 * umbrellas and ocean "cat's paws". Zero allocations.
 */
export class Wind {

	constructor() {

		this.baseAngle = 0.35; // radians in scene XZ (blows roughly from left-back toward right-front)
		this.strength = 1;
		this.gust = 0;

	}

	update( app ) {

		const t = app.clock.animTime;
		const g = 0.5 * Math.sin( t * 0.31 ) + 0.3 * Math.sin( t * 0.737 + 1.3 ) + 0.2 * Math.sin( t * 1.913 + 0.4 );
		const slow = Math.sin( t * 0.047 + 2.0 ) * 0.5 + 0.5;
		this.gust = Math.max( 0, g ) * ( 0.5 + slow );
		this.strength = 0.75 + 0.35 * slow + this.gust * 0.8;
		const a = this.baseAngle + 0.25 * Math.sin( t * 0.021 ) + 0.08 * Math.sin( t * 0.13 );
		const wd = U.windDir.value, f2 = U.f2.value;
		wd.x = Math.cos( a ); wd.y = Math.sin( a );
		f2.x = this.strength;
		f2.y = this.gust;

	}

}
