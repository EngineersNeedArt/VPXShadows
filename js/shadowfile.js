// Reads and writes .shadow files. ShadowDrome, the older Mac app, can open files saved here: it ignores
// the extra keys, and switched-off objects are stored where it does not look.

import { boundsOf, outlineOf } from './geometry.js';

export const DEFAULT_OFFSET = 300;
export const MAX_BLUR = 10; // Table units. A ball is 50 across.

const number = (value, fallback) => (Number.isFinite(value) ? value : fallback);

function readLamp(raw, enabled) {
	return { name: raw.name || '', xLoc: number(raw.xLoc, 0), yLoc: number(raw.yLoc, 0), radius: number(raw.radius, 10), intensity: number(raw.intensity, 10), enabled, ...(raw.note && { note: raw.note }) };
}

function readObstacle(raw, enabled) {
	const base = { kind: raw.kind, name: raw.name || '', xCenter: number(raw.xCenter, 0), yCenter: number(raw.yCenter, 0), opacity: number(raw.opacity, 1), enabled, ...(raw.note && { note: raw.note }) };
	if (raw.kind === 'cylinder') return { ...base, radius: number(raw.radius, 8) };
	if (raw.kind === 'rectangle') return { ...base, width: number(raw.width, 0), height: number(raw.height, 0), rotationDegrees: number(raw.rotationDegrees, 0) };
	if (raw.kind !== 'polygon' || !Array.isArray(raw.vertices) || raw.vertices.length < 4) return null;
	const vertices = [];
	for (let i = 0; i + 1 < raw.vertices.length; i += 2) vertices.push([raw.vertices[i], raw.vertices[i + 1]]);
	const box = boundsOf(vertices);
	return { ...base, xCenter: box.cx, yCenter: box.cy, vertices };
}

export function parseShadow(text) {
	let raw;
	try { raw = JSON.parse(text); } catch { throw new Error('This .shadow file is not valid.'); }
	if (!(raw?.width > 0 && raw?.height > 0) || !(raw.version === 0 || raw.version === 1)) {
		throw new Error('This .shadow file is missing its size or version.');
	}
	const read = (list, reader, enabled) => (Array.isArray(list) ? list : []).map((entry) => reader(entry, enabled)).filter(Boolean);
	return {
		title: raw.title || 'untitled',
		version: raw.version,
		width: raw.width,
		height: raw.height,
		// Older files never stored brightness. A null scalar asks the app to work one out.
		scalar: number(raw.scalar, null),
		offset: number(raw.offset, DEFAULT_OFFSET),
		strength: Math.min(1, Math.max(0, number(raw.strength, 1))),
		blur: Math.min(MAX_BLUR, Math.max(0, number(raw.blur, 0))),
		lamps: [...read(raw.lamps, readLamp, true), ...read(raw.disabled?.lamps, readLamp, false)],
		obstacles: [...read(raw.obstacles, readObstacle, true), ...read(raw.disabled?.obstacles, readObstacle, false)],
	};
}

export function serializeShadow(doc) {
	const lamp = ({ enabled, ...rest }) => rest;
	const obstacle = ({ enabled, vertices, ...rest }) => (vertices ? { ...rest, numVertices: vertices.length, vertices: vertices.flat() } : rest);
	const split = (list, writer, enabled) => list.filter((entry) => entry.enabled === enabled).map(writer);
	const json = JSON.stringify({
		version: doc.version,
		title: doc.title.replace(/[^\x20-\x7e]/g, '_'),
		width: Math.round(doc.width),
		height: Math.round(doc.height),
		scalar: doc.scalar,
		offset: doc.offset,
		strength: doc.strength,
		blur: doc.blur,
		lamps: split(doc.lamps, lamp, true),
		obstacles: split(doc.obstacles, obstacle, true),
		disabled: { lamps: split(doc.lamps, lamp, false), obstacles: split(doc.obstacles, obstacle, false) },
	}, null, '\t');
	// ShadowDrome reads these files as ASCII.
	return json.replace(/[^\x00-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** Flattens the enabled objects into arrays the renderer can upload. */
export function renderData(doc) {
	const lamps = doc.lamps.filter((lamp) => lamp.enabled && lamp.intensity > 0);
	const obstacles = doc.obstacles.filter((obstacle) => obstacle.enabled).map((obstacle) => {
		const outline = outlineOf(obstacle), box = boundsOf(outline);
		return { outline, opacity: obstacle.opacity, cx: box.cx, cy: box.cy, reach: Math.max(...outline.map(([x, y]) => Math.hypot(x - box.cx, y - box.cy))) };
	});
	return { lamps, obstacles };
}
