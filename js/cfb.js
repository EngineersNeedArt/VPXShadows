// Minimal reader for OLE compound files, the container a .vpx is stored in.

const FREE_LIMIT = 0xfffffffa; // Sector numbers from here up are markers, not sectors.
const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const utf16 = new TextDecoder('utf-16le');

export function isCompoundFile(bytes) {
	return bytes.length > 512 && MAGIC.every((value, index) => bytes[index] === value);
}

export function openCompoundFile(bytes) {
	if (!isCompoundFile(bytes)) {
		throw new Error('This is not a .vpx file.');
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const u32 = (offset) => view.getUint32(offset, true);
	const sectorSize = 1 << view.getUint16(30, true);
	const miniSize = 1 << view.getUint16(32, true);
	const miniCutoff = u32(56);
	const sectorOffset = (sector) => (sector + 1) * sectorSize;

	// Collect the sectors holding the allocation table: 109 in the header, the rest chained.
	const fatSectors = [];
	for (let i = 0; i < 109; i++) {
		const sector = u32(76 + i * 4);
		if (sector < FREE_LIMIT) fatSectors.push(sector);
	}
	const perSector = sectorSize / 4;
	for (let sector = u32(68), guard = u32(72); sector < FREE_LIMIT && guard > 0; guard--) {
		const base = sectorOffset(sector);
		for (let i = 0; i < perSector - 1; i++) {
			const entry = u32(base + i * 4);
			if (entry < FREE_LIMIT) fatSectors.push(entry);
		}
		sector = u32(base + sectorSize - 4);
	}
	const fat = new Uint32Array(fatSectors.length * perSector);
	fatSectors.forEach((sector, k) => {
		const base = sectorOffset(sector);
		for (let i = 0; i < perSector; i++) fat[k * perSector + i] = u32(base + i * 4);
	});

	function collect(start, size, table, chunkSize, source, offsetOf) {
		const limit = Math.min(size, table.length * chunkSize);
		const out = new Uint8Array(limit);
		let written = 0;
		for (let sector = start; sector < FREE_LIMIT && written < limit; sector = table[sector]) {
			const from = offsetOf(sector);
			const chunk = source.subarray(from, from + Math.min(chunkSize, limit - written));
			if (chunk.length === 0) throw new Error('The .vpx file is incomplete or damaged.');
			out.set(chunk, written);
			written += chunk.length;
		}
		return out.subarray(0, written);
	}
	const readChain = (start, size = Infinity) => collect(start, size, fat, sectorSize, bytes, sectorOffset);

	const directory = readChain(u32(48));
	const dirView = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
	const entries = [];
	for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
		const nameBytes = Math.max(0, dirView.getUint16(offset + 64, true) - 2);
		entries.push({
			name: utf16.decode(directory.subarray(offset, offset + nameBytes)),
			type: directory[offset + 66],
			left: dirView.getUint32(offset + 68, true),
			right: dirView.getUint32(offset + 72, true),
			child: dirView.getUint32(offset + 76, true),
			start: dirView.getUint32(offset + 116, true),
			size: dirView.getUint32(offset + 120, true),
		});
	}

	const miniStream = readChain(entries[0].start, entries[0].size);
	const miniFatBytes = u32(60) < FREE_LIMIT ? readChain(u32(60)) : new Uint8Array(0);
	const miniFat = new Uint32Array(miniFatBytes.slice().buffer);

	const streams = new Map();
	const seen = new Set();
	const pending = [[entries[0].child, '']];
	while (pending.length) {
		const [index, path] = pending.pop();
		if (index >= entries.length || seen.has(index)) continue;
		seen.add(index);
		const entry = entries[index];
		pending.push([entry.left, path], [entry.right, path]);
		if (entry.type === 1) pending.push([entry.child, `${path}${entry.name}/`]);
		else streams.set(path + entry.name, entry);
	}

	return {
		names: [...streams.keys()],
		has: (path) => streams.has(path),
		/** Reads a stream, or only its first `maxBytes`. */
		read(path, maxBytes = Infinity) {
			const entry = streams.get(path);
			if (!entry) throw new Error(`The table has no "${path}" data.`);
			const size = Math.min(entry.size, maxBytes);
			return entry.size >= miniCutoff
				? readChain(entry.start, size)
				: collect(entry.start, size, miniFat, miniSize, miniStream, (sector) => sector * miniSize);
		},
	};
}
