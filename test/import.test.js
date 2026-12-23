// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { openVpx } from '../js/vpx.js';
import { extractFromZip } from '../js/zip.js';
import { detectObjects } from '../js/detect.js';
import { boundsOf, outlineOf } from '../js/geometry.js';
import { parseShadow, serializeShadow } from '../js/shadowfile.js';

const examples = new URL('../examples/', import.meta.url);
const airportZip = new URL('../tables/Airport (Gottlieb 1969) 1.4.vpx.zip', import.meta.url);

test('Airport import finds everything that was entered by hand', { skip: !existsSync(airportZip) && 'Airport table not present' }, async () => {
	const { bytes } = await extractFromZip(new Uint8Array(readFileSync(airportZip)), '.vpx');
	const vpx = openVpx(bytes);
	const found = await detectObjects(vpx);
	const hand = parseShadow(readFileSync(new URL('airport.shadow', examples), 'utf8'));
	const lamps = found.lamps.filter((lamp) => lamp.enabled);
	const boxes = found.obstacles.filter((obstacle) => obstacle.enabled).map((obstacle) => boundsOf(outlineOf(obstacle)));

	assert.equal(lamps.length, hand.lamps.length);
	for (const lamp of hand.lamps) {
		assert.ok(lamps.some((other) => Math.hypot(other.xLoc - lamp.xLoc, other.yLoc - lamp.yLoc) < 6), `lamp ${lamp.xLoc}, ${lamp.yLoc}`);
	}
	const covered = (x, y) => boxes.some((box) => x > box.minX - 8 && x < box.maxX + 8 && y > box.minY - 8 && y < box.maxY + 8);
	for (const obstacle of hand.obstacles) {
		// Sample along the length: the table splits one long hand-entered wall in two, with a gap at the gate.
		const { minY, height, cx } = boundsOf(outlineOf(obstacle));
		const hits = Array.from({ length: 21 }, (_, i) => covered(cx, minY + (height * i) / 20)).filter(Boolean).length;
		assert.ok(hits / 21 > 0.75, `obstacle ${obstacle.xCenter}, ${obstacle.yCenter}`);
	}
	assert.equal(vpx.playfieldImage().type, 'image/png');
});

test('.shadow files survive a round trip', () => {
	for (const file of readdirSync(examples).filter((name) => name.endsWith('.shadow'))) {
		const doc = parseShadow(readFileSync(new URL(file, examples), 'utf8'));
		doc.scalar = 1234;
		doc.strength = 0.6;
		assert.equal(doc.blur, 0);
		doc.blur = 4.5;
		doc.lamps[0].enabled = false;
		doc.obstacles[0].name = 'Café';
		const saved = serializeShadow(doc);
		assert.match(saved, /^[\x00-\x7e]*$/);
		const again = parseShadow(saved);
		const byState = (list) => [...list].sort((a, b) => b.enabled - a.enabled);
		assert.deepEqual(again, { ...doc, lamps: byState(doc.lamps), obstacles: byState(doc.obstacles) }, file);
	}
});
