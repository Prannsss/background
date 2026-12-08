// Minimal dependency-free PNG encoder (RGBA8) for verification screenshots.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const CRC = new Uint32Array( 256 ).map( ( _, n ) => {
	let c = n;
	for ( let k = 0; k < 8; k ++ ) c = c & 1 ? 0xedb88320 ^ ( c >>> 1 ) : c >>> 1;
	return c >>> 0;
} );

function crc32( buf ) {
	let c = 0xffffffff;
	for ( let i = 0; i < buf.length; i ++ ) c = CRC[ ( c ^ buf[ i ] ) & 0xff ] ^ ( c >>> 8 );
	return ( c ^ 0xffffffff ) >>> 0;
}

function chunk( type, data ) {
	const len = Buffer.alloc( 4 ); len.writeUInt32BE( data.length );
	const td = Buffer.concat( [ Buffer.from( type ), data ] );
	const crc = Buffer.alloc( 4 ); crc.writeUInt32BE( crc32( td ) );
	return Buffer.concat( [ len, td, crc ] );
}

export function writePNG( file, width, height, rgba, flipY = false ) {
	const raw = Buffer.alloc( ( width * 4 + 1 ) * height );
	for ( let y = 0; y < height; y ++ ) {
		const sy = flipY ? height - 1 - y : y;
		raw[ y * ( width * 4 + 1 ) ] = 0;
		for ( let x = 0; x < width * 4; x ++ ) raw[ y * ( width * 4 + 1 ) + 1 + x ] = x % 4 === 3 ? 255 : rgba[ sy * width * 4 + x ];
	}
	const ihdr = Buffer.alloc( 13 );
	ihdr.writeUInt32BE( width, 0 ); ihdr.writeUInt32BE( height, 4 );
	ihdr[ 8 ] = 8; ihdr[ 9 ] = 6; ihdr[ 10 ] = 0; ihdr[ 11 ] = 0; ihdr[ 12 ] = 0;
	writeFileSync( file, Buffer.concat( [ Buffer.from( [ 137, 80, 78, 71, 13, 10, 26, 10 ] ), chunk( 'IHDR', ihdr ), chunk( 'IDAT', deflateSync( raw ) ), chunk( 'IEND', Buffer.alloc( 0 ) ) ] ) );
}
