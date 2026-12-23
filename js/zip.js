// Just enough zip to open a table that was downloaded as "Table.vpx.zip".

export async function inflate(bytes, format = 'deflate') {
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

/** Returns { name, bytes } for the first entry whose name ends with `extension`. */
export async function extractFromZip(bytes, extension) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let end = bytes.length - 22;
	while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) throw new Error('This zip file is incomplete or damaged.');

	let offset = view.getUint32(end + 16, true);
	for (let count = view.getUint16(end + 10, true); count > 0; count--) {
		const method = view.getUint16(offset + 10, true);
		const size = view.getUint32(offset + 20, true);
		const nameLength = view.getUint16(offset + 28, true);
		const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
		if (name.toLowerCase().endsWith(extension) && !name.startsWith('__MACOSX/')) {
			const local = view.getUint32(offset + 42, true);
			const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
			const data = bytes.subarray(from, from + size);
			if (method !== 0 && method !== 8) throw new Error('This zip uses a compression method the browser cannot read. Unzip it first.');
			return { name: name.split('/').pop(), bytes: method === 8 ? await inflate(data, 'deflate-raw') : data };
		}
		offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
	}
	throw new Error(`There is no ${extension} file inside this zip.`);
}
