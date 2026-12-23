// Cuts a VPX primitive's mesh with a horizontal plane to get its footprint.

import { inflate } from './zip.js';
import { boundsOf } from './geometry.js';

const translate = (x, y, z) => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z];
const scale = (x, y, z) => [x, 0, 0, 0, y, 0, 0, 0, z, 0, 0, 0];
function rotate(axis, degrees) {
	const angle = (degrees * Math.PI) / 180, c = Math.cos(angle), s = Math.sin(angle);
	if (axis === 0) return [1, 0, 0, 0, c, s, 0, -s, c, 0, 0, 0];
	if (axis === 1) return [c, 0, -s, 0, 1, 0, s, 0, c, 0, 0, 0];
	return [c, s, 0, -s, c, 0, 0, 0, 1, 0, 0, 0];
}
// Row vectors: three basis rows followed by the translation row.
function multiply(a, b) {
	const out = [];
	for (let row = 0; row < 4; row++) {
		for (let col = 0; col < 3; col++) {
			out.push(a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col] + (row === 3 ? b[9 + col] : 0));
		}
	}
	return out;
}

function transformOf(fields) {
	const r = Array.from({ length: 9 }, (_, i) => fields.float(`RTV${i}`));
	return [translate(r[3], r[4], r[5]), rotate(2, r[2]), rotate(1, r[1]), rotate(0, r[0]),
		rotate(2, r[8]), rotate(1, r[7]), rotate(0, r[6]), translate(...fields.vector('VPOS'))]
		.reduce(multiply, scale(...fields.vector('VSIZ')));
}

/** Returns outlines (arrays of [x, y]) where the mesh crosses `height`. Nested outlines are left out. */
export async function sliceMesh(fields, height) {
	if (!fields.has('M3CX') || !fields.has('M3CI')) return [];
	const [vertexBytes, indexBytes] = await Promise.all([inflate(fields.bytes('M3CX')), inflate(fields.bytes('M3CI'))]);
	const count = fields.int('M3VN');
	const vertices = new DataView(vertexBytes.buffer);
	const indices = count > 65535 ? new Uint32Array(indexBytes.buffer) : new Uint16Array(indexBytes.buffer);
	const m = transformOf(fields);

	// Vertices are repeated along texture seams, so join the ones at the same place.
	const ids = new Uint32Array(count), positions = [], known = new Map();
	for (let i = 0; i < count; i++) {
		const x = vertices.getFloat32(i * 32, true), y = vertices.getFloat32(i * 32 + 4, true), z = vertices.getFloat32(i * 32 + 8, true);
		const p = [0, 1, 2].map((c) => x * m[c] + y * m[3 + c] + z * m[6 + c] + m[9 + c]);
		const key = p.map((value) => Math.round(value * 100)).join();
		if (!known.has(key)) { known.set(key, positions.length); positions.push(p); }
		ids[i] = known.get(key);
	}

	// Each triangle crossing the plane links two of its edges.
	const links = new Map(), points = new Map(), segments = new Set();
	for (let i = 0; i + 2 < indices.length; i += 3) {
		const crossed = [];
		for (let e = 0; e < 3; e++) {
			const a = ids[indices[i + e]], b = ids[indices[i + ((e + 1) % 3)]];
			const pa = positions[a], pb = positions[b];
			if ((pa[2] > height) === (pb[2] > height)) continue;
			const key = a < b ? `${a}-${b}` : `${b}-${a}`;
			if (!points.has(key)) {
				const f = (height - pa[2]) / (pb[2] - pa[2]);
				points.set(key, [pa[0] + f * (pb[0] - pa[0]), pa[1] + f * (pb[1] - pa[1])]);
			}
			crossed.push(key);
		}
		if (crossed.length !== 2 || crossed[0] === crossed[1]) continue;
		const segment = [...crossed].sort().join('|');
		if (segments.has(segment)) continue;
		segments.add(segment);
		for (const [from, to] of [crossed, [crossed[1], crossed[0]]]) {
			if (!links.has(from)) links.set(from, []);
			links.get(from).push(to);
		}
	}

	const outlines = [], used = new Set();
	const walk = (start) => {
		const path = [start];
		used.add(start);
		for (let at = start; ;) {
			const next = links.get(at).find((key) => !used.has(key));
			if (!next) return { path, closed: path.length > 2 && links.get(at).includes(start) };
			used.add(next);
			path.push(next);
			at = next;
		}
	};
	// Start at loose ends first so that open sheets are followed from one end to the other.
	const starts = [...links.keys()].sort((a, b) => links.get(a).length - links.get(b).length);
	for (const start of starts) {
		if (used.has(start)) continue;
		const { path, closed } = walk(start);
		if (path.length < 2) continue;
		const outline = path.map((key) => points.get(key));
		// An open sheet is traced there and back, so closing it adds no false edge.
		outlines.push(closed ? outline : [...outline, ...outline.slice(1, -1).reverse()]);
	}

	const boxes = outlines.map(boundsOf);
	return outlines.filter((_, i) => !boxes.some((box, j) => j !== i
		&& box.minX <= boxes[i].minX && box.maxX >= boxes[i].maxX && box.minY <= boxes[i].minY && box.maxY >= boxes[i].maxY
		&& (box.width > boxes[i].width || box.height > boxes[i].height || j < i)));
}
