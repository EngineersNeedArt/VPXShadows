// Turns a table into lamps and obstacles.
//
// Doubtful objects are kept but switched off, with a note saying why, so they can
// be reviewed in the list instead of silently disappearing.

import { sliceMesh } from './mesh.js';
import { boundsOf, containsPoint, curveThrough, outlineOf, simplify } from './geometry.js';

const SLICE_HEIGHT = 25;       // The middle of a ball resting on the playfield (radius 25).
const SAME_LAMP = 12;          // Tables stack several lights on one bulb.
const BELOW_FLIPPERS = 60;     // Past this distance everything is under the apron.
const CABINET_EDGE = 30;
const BULB_SIZE = 30;
const LANE_GUIDE_OPACITY = 0.5;

const round = (value) => Math.round(value * 1000) / 1000;

export async function detectObjects(vpx) {
	const { width, height, items } = vpx;
	const onTable = (x, y) => x > -5 && x < width + 5 && y > -5 && y < height + 5;
	const ofType = (type) => items.filter((item) => item.type === type);

	const flipperYs = ofType('Flipper').map((item) => item.fields.float('VCEN', 0, 1)).filter((y) => y > height / 2 && y < height);
	const apronY = flipperYs.length ? Math.max(...flipperYs) + BELOW_FLIPPERS : height;

	const lamps = findLamps(ofType('Light'), onTable, apronY);
	if (ofType('Plunger').length) {
		// Off-table lights that keep the shooter lane from going black.
		for (const [index, y] of [500, 700, 900, 1300, 1500, 1700].entries()) {
			lamps.push({ name: `Shooter lane fill ${index + 1}`, xLoc: round(width + 248), yLoc: y, radius: 10, intensity: 10, enabled: true });
		}
	}

	const obstacles = [];
	const bumpers = ofType('Bumper').map((item) => ({ name: item.name, x: item.fields.float('VCEN'), y: item.fields.float('VCEN', 0, 1), radius: item.fields.float('RADI') }))
		.filter((bumper) => onTable(bumper.x, bumper.y));
	for (const bumper of bumpers) {
		obstacles.push({ kind: 'cylinder', name: bumper.name, xCenter: round(bumper.x), yCenter: round(bumper.y), radius: Math.round(bumper.radius * 0.9), opacity: 1, enabled: true });
	}

	const addOutline = (item, outline, opacity = 1) => {
		const box = boundsOf(outline);
		if (!onTable(box.cx, box.cy) || Math.max(box.width, box.height) < 4) return;
		// The cabinet itself surrounds the playfield; it is not an obstacle on it.
		if (box.width > width * 0.6 && box.height > height * 0.6) return;
		if (bumpers.some((b) => Math.hypot(b.x - box.cx, b.y - box.cy) < 8 && Math.max(box.width, box.height) < b.radius * 4)) return;
		const twin = obstacles.some((other) => {
			const o = boundsOf(outlineOf(other));
			return ['minX', 'minY', 'maxX', 'maxY'].every((side) => Math.abs(o[side] - box[side]) < 3);
		});
		if (twin) return;
		obstacles.push({ ...asShape(outline, box), name: item.name, opacity, enabled: true });
	};

	for (const item of ofType('Wall')) {
		const { fields } = item;
		if (!fields.bool('VSBL') && !fields.bool('SVBL')) continue;
		if (fields.float('HTBT') >= SLICE_HEIGHT || fields.float('HTTP') <= SLICE_HEIGHT) continue;
		addOutline(item, simplify(curveThrough(item.points)));
	}

	for (const item of ofType('HitTarget')) {
		const { fields } = item;
		const [x, y] = fields.vector('VPOS');
		if (!fields.bool('TVIS', true) || !onTable(x, y)) continue;
		obstacles.push({ kind: 'rectangle', name: item.name, xCenter: round(x), yCenter: round(y), width: Math.round(fields.float('VSIZ', 40)), height: 2, rotationDegrees: round(fields.float('ROTZ')), opacity: 1, enabled: true });
	}

	const primitives = ofType('Primitive').filter(({ name, fields }) => {
		const label = [name, fields.string('IMAG'), fields.string('MATR')].join(' ');
		return fields.bool('TVIS', true) && !/shadow|ombra|bulb|lamps? glass/i.test(label);
	});
	const slices = await Promise.all(primitives.map((item) => sliceMesh(item.fields, SLICE_HEIGHT)));
	primitives.forEach((item, index) => {
		const guide = /lane.?guide/i.test(`${item.name} ${item.fields.string('IMAG')}`);
		for (const outline of slices[index]) addOutline(item, simplify(outline), guide ? LANE_GUIDE_OPACITY : 1);
	});

	const lit = lamps.filter((lamp) => lamp.enabled);
	for (const obstacle of obstacles) {
		const outline = outlineOf(obstacle), box = boundsOf(outline);
		let note = '';
		if (box.minY > apronY) note = 'Under the apron';
		else if (box.height > height * 0.5 && (box.maxX < CABINET_EDGE || box.minX > width - CABINET_EDGE)) note = 'Side of the cabinet';
		else if (Math.max(box.width, box.height) < BULB_SIZE && lit.some((lamp) => containsPoint(outline, lamp.xLoc, lamp.yLoc))) note = 'Surrounds a lamp';
		if (note) Object.assign(obstacle, { enabled: false, note });
	}
	return { lamps, obstacles };
}

function findLamps(lights, onTable, apronY) {
	const found = lights.map(({ name, fields }) => ({
		name,
		x: fields.float('VCEN'),
		y: fields.float('VCEN', 0, 1),
		// 0 is off, 1 is on, 2 is blinking. Newer tables store a float instead.
		on: fields.has('STTF') ? fields.float('STTF') > 0 : fields.int('STAT') === 1,
		general: /gi(?![a-z])|gi_?l(ight|amp)|general/i.test(name),
	})).filter((light) => onTable(light.x, light.y) && (light.on || light.general));

	// Best candidates first, so each stack of lights is represented by the right one.
	found.sort((a, b) => (b.general - a.general) || (b.on - a.on));
	const anyGeneral = found.some((light) => light.general);
	const anyGeneralOn = found.some((light) => light.general && light.on);
	const lamps = [];
	for (const light of found) {
		if (lamps.some((lamp) => Math.hypot(lamp.xLoc - light.x, lamp.yLoc - light.y) < SAME_LAMP)) continue;
		let note = '';
		if (light.y > apronY) note = 'Under the apron';
		else if (anyGeneral && !light.general) note = 'Probably not general lighting';
		else if (anyGeneralOn && !light.on) note = 'Off when the table starts';
		lamps.push({ name: light.name, xLoc: round(light.x), yLoc: round(light.y), radius: 10, intensity: 10, enabled: !note, ...(note && { note }) });
	}
	return lamps;
}

/** Posts become cylinders, which are easier to edit; anything else stays a polygon. */
function asShape(outline, box) {
	const xCenter = round(box.cx), yCenter = round(box.cy);
	const radii = outline.map(([x, y]) => Math.hypot(x - box.cx, y - box.cy));
	const radius = radii.reduce((sum, value) => sum + value, 0) / radii.length;
	if (outline.length >= 6 && radius < 60 && radii.every((value) => Math.abs(value - radius) < radius * 0.15)) {
		return { kind: 'cylinder', xCenter, yCenter, radius: Math.round(radius * 10) / 10 };
	}
	return { kind: 'polygon', xCenter, yCenter, vertices: outline.map(([x, y]) => [round(x), round(y)]) };
}
