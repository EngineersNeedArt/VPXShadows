// Reads the parts of a Visual Pinball X table that matter for shadows.
//
// Every object is a list of records: int32 length (which counts the tag), a
// four-letter tag, then the data. See pintable.cpp in the VPX source.

import { openCompoundFile } from './cfb.js';

const TYPES = ['Wall', 'Flipper', 'Timer', 'Plunger', 'Textbox', 'Bumper', 'Trigger', 'Light', 'Kicker', 'Decal',
	'Gate', 'Spinner', 'Ramp', 'Table', 'LightCenter', 'DragPoint', 'Collection', 'Reel', 'LightSeq', 'Primitive',
	'Flasher', 'Rubber', 'HitTarget', 'Ball', 'PartGroup'];

const latin1 = new TextDecoder('latin1');
const utf16 = new TextDecoder('utf-16le');
const viewOf = (data) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function* records(bytes, offset = 0) {
	const view = viewOf(bytes);
	while (offset + 8 <= bytes.length) {
		const length = view.getInt32(offset, true);
		const tag = latin1.decode(bytes.subarray(offset + 4, offset + 8));
		if (length < 4) throw new Error('The table contains data this app cannot read.');
		let from = offset + 8;
		let to = offset + 4 + length;
		// Two records carry their payload after the stated length.
		if (tag === 'FONT') to = from + 11 + bytes[from + 10];
		if (tag === 'CODE') to = from + 4 + view.getInt32(from, true);
		if (tag === 'BITS') to = bytes.length;
		yield { tag, data: bytes.subarray(from, to) };
		offset = to;
	}
}

/** Typed access to one object's records. */
class Fields {
	constructor() { this.map = new Map(); }
	set(tag, data) { if (!this.map.has(tag)) this.map.set(tag, data); }
	has(tag) { return this.map.has(tag); }
	bytes(tag) { return this.map.get(tag); }
	float(tag, fallback = 0, index = 0) {
		const data = this.map.get(tag);
		return data && data.length >= index * 4 + 4 ? viewOf(data).getFloat32(index * 4, true) : fallback;
	}
	int(tag, fallback = 0) {
		const data = this.map.get(tag);
		return data && data.length >= 4 ? viewOf(data).getInt32(0, true) : fallback;
	}
	bool(tag, fallback = false) { return this.map.has(tag) ? this.int(tag) !== 0 : fallback; }
	vector(tag) { return [this.float(tag, 0, 0), this.float(tag, 0, 1), this.float(tag, 0, 2)]; }
	string(tag) {
		const data = this.map.get(tag);
		return data ? latin1.decode(data.subarray(4, 4 + viewOf(data).getInt32(0, true))) : '';
	}
	wideString(tag) {
		const data = this.map.get(tag);
		return data ? utf16.decode(data.subarray(4, 4 + viewOf(data).getInt32(0, true))) : '';
	}
}

function parseItem(bytes) {
	const type = TYPES[viewOf(bytes).getInt32(0, true)] ?? 'Unknown';
	const fields = new Fields();
	const points = [];
	let point = null;
	for (const { tag, data } of records(bytes, 4)) {
		if (tag === 'DPNT') {
			point = { x: 0, y: 0, smooth: false };
			points.push(point);
		} else if (point) {
			if (tag === 'VCEN') { point.x = viewOf(data).getFloat32(0, true); point.y = viewOf(data).getFloat32(4, true); }
			else if (tag === 'SMTH') point.smooth = viewOf(data).getInt32(0, true) !== 0;
			else if (tag === 'ENDB') point = null;
		} else {
			fields.set(tag, data);
		}
	}
	return { type, name: fields.wideString('NAME'), fields, points };
}

const MIME = [['image/png', [0x89, 0x50]], ['image/jpeg', [0xff, 0xd8]], ['image/webp', [0x52, 0x49, 0x46, 0x46]], ['image/bmp', [0x42, 0x4d]]];
function toImageBlob(data) {
	const match = MIME.find(([, magic]) => magic.every((value, index) => data[index] === value));
	return match ? new Blob([data], { type: match[0] }) : null;
}

export function openVpx(bytes) {
	const file = openCompoundFile(bytes);
	const table = new Fields();
	for (const { tag, data } of records(file.read('GameStg/GameData'))) table.set(tag, data);

	const items = file.names
		.filter((name) => /^GameStg\/GameItem\d+$/.test(name))
		.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
		.map((name) => parseItem(file.read(name)));

	/** Finds a named image. Returns a Blob, or null if it is missing or in a format browsers cannot show. */
	function image(wanted) {
		const key = wanted.toLowerCase();
		for (const path of file.names) {
			if (!key || !/^GameStg\/Image\d+$/.test(path)) continue;
			const first = records(file.read(path, 1024)).next().value;
			const header = new Fields();
			header.set(first.tag, first.data);
			if (header.string('NAME').toLowerCase() !== key) continue;
			for (const { tag, data } of records(file.read(path))) {
				if (tag === 'DATA') return toImageBlob(data);
				// A linked image is stored once, as the table's screenshot.
				if (tag === 'LINK' && file.has('TableInfo/Screenshot')) return toImageBlob(file.read('TableInfo/Screenshot'));
			}
			return null;
		}
		return null;
	}

	return {
		width: table.float('RGHT') - table.float('LEFT'),
		height: table.float('BOTM') - table.float('TOPX'),
		items,
		image,
		playfieldImage: () => image(table.string('IMAG')),
	};
}
