import { openVpx } from './vpx.js';
import { extractFromZip, isZip } from './zip.js';
import { detectObjects } from './detect.js';
import { boundsOf, outlineOf } from './geometry.js';
import { DEFAULT_OFFSET, parseShadow, serializeShadow } from './shadowfile.js';
import { autoScalar, MAX_LAMP_RADIUS, ShadowRenderer } from './renderer.js';

const PREVIEW_HEIGHT = 1024;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};

let doc = null;            // The open shadow document.
let backdrop = null;       // { url, width, height } of the playfield art, in table units.
let selected = null;       // A lamp or obstacle object inside `doc`.
let light = null;          // Raw light values of the last preview.
let renderer = null;
let zoom = 0;
let dirty = false;
const history = [];
let historyKey = null;

// --- Status -----------------------------------------------------------------

let statusTimer;
function say(message, { error = false, sticky = false } = {}) {
	clearTimeout(statusTimer);
	$('status').textContent = message;
	$('status').classList.toggle('error', error);
	$('status').hidden = !message;
	if (message && !sticky) statusTimer = setTimeout(() => { $('status').hidden = true; }, error ? 9000 : 5000);
}

async function attempt(job) {
	try { await job(); } catch (error) {
		console.error(error);
		say(error.message || 'Something went wrong.', { error: true });
	}
}

// --- Opening and saving -------------------------------------------------------

async function openFiles(files) {
	// Tables first, so a .shadow opened alongside one is drawn over its playfield.
	const order = (file) => (file.name.toLowerCase().endsWith('.shadow') ? 1 : 0);
	for (const file of [...files].sort((a, b) => order(a) - order(b))) {
		if (dirty && !confirm('Replace the open table? Changes since the last save will be lost.')) return;
		say(`Opening ${file.name}…`, { sticky: true });
		if (order(file)) await openShadow(file); else await openTable(file);
	}
}

async function openTable(file) {
	let name = file.name, bytes = new Uint8Array(await file.arrayBuffer());
	if (isZip(bytes)) ({ name, bytes } = await extractFromZip(bytes, '.vpx'));
	const vpx = openVpx(bytes);
	const { lamps, obstacles } = await detectObjects(vpx);
	const art = vpx.playfieldImage();
	setBackdrop(art && { url: URL.createObjectURL(art), width: vpx.width, height: vpx.height });
	setDocument({ title: name.replace(/\.vpx$/i, ''), version: 1, width: vpx.width, height: vpx.height, scalar: null, offset: DEFAULT_OFFSET, strength: 1, blur: 0, lamps, obstacles });
	const on = (list) => list.filter((entry) => entry.enabled).length;
	const off = lamps.length + obstacles.length - on(lamps) - on(obstacles);
	say(`Found ${on(lamps)} lamps and ${on(obstacles)} obstacles.${off ? ` ${off} doubtful ones are switched off.` : ''}${art ? '' : ' The playfield image could not be shown.'}`);
}

async function openShadow(file) {
	const next = parseShadow(await file.text());
	setDocument(next);
	say(next.scalar === null ? 'This file has no saved brightness, so it was set automatically.' : `Opened ${file.name}.`);
}

function setBackdrop(next) {
	if (backdrop) URL.revokeObjectURL(backdrop.url);
	backdrop = next;
	$('playfield').hidden = !next;
	if (next) $('playfield').src = next.url;
}

function setDocument(next) {
	doc = next;
	selected = null;
	history.length = 0;
	historyKey = null;
	dirty = false;
	$('empty').hidden = true;
	for (const id of ['table', 'objects', 'settings']) $(id).hidden = false;
	for (const id of ['save', 'view']) $(id).disabled = false;
	$('title').textContent = doc.title;
	$('placement').textContent = `In VPX, put the image on a flasher just above the playfield (height 0.1) with corners at 0, 0 and ${Math.round(doc.width)}, ${Math.round(doc.height)}. The flasher's own opacity multiplies the shadow strength set here, so start with it at 100.`;
	refresh();
	layout();
}

function download(blob, name) {
	const link = el('a', { href: URL.createObjectURL(blob), download: name });
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

function save() {
	download(new Blob([serializeShadow(doc)], { type: 'application/json' }), `${doc.title}.shadow`);
	dirty = false;
}

async function exportImage() {
	$('export').disabled = true;
	try {
		const { width, height, pixels } = await renderer.export(doc, Number($('size').value), (done) => say(`Rendering ${Math.round(done * 100)}%`, { sticky: true }));
		const canvas = new OffscreenCanvas(width, height);
		canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
		download(await canvas.convertToBlob({ type: 'image/png' }), `${doc.title}_shadows.png`);
		say(`Exported a ${width} × ${height} image.`);
	} finally {
		$('export').disabled = false;
	}
}

// --- Editing --------------------------------------------------------------------

/** Records the state before a change. Changes sharing a key (one drag, one slider) undo together. */
function remember(key = null) {
	dirty = true;
	if (key && key === historyKey) return;
	historyKey = key;
	history.push(structuredClone({ doc, index: indexOf(selected) }));
	if (history.length > 100) history.shift();
	$('undo').disabled = false;
}

const everything = () => [...doc.lamps, ...doc.obstacles];
const indexOf = (object) => everything().indexOf(object);
const isLamp = (object) => 'xLoc' in object;

function undo() {
	const last = history.pop();
	if (!last) return;
	historyKey = null;
	doc = last.doc;
	selected = everything()[last.index] ?? null;
	refresh();
}

function moveTo(object, x, y) {
	if (isLamp(object)) { object.xLoc = x; object.yLoc = y; return; }
	const dx = x - object.xCenter, dy = y - object.yCenter;
	if (object.vertices) object.vertices = object.vertices.map(([vx, vy]) => [vx + dx, vy + dy]);
	object.xCenter = x;
	object.yCenter = y;
}
const positionOf = (object) => (isLamp(object) ? [object.xLoc, object.yLoc] : [object.xCenter, object.yCenter]);

function add(kind) {
	remember();
	const x = Math.round(doc.width / 2), y = Math.round(doc.height / 2);
	const base = { kind, xCenter: x, yCenter: y, opacity: 1, enabled: true };
	if (kind === 'lamp') doc.lamps.push(selected = { name: 'New lamp', xLoc: x, yLoc: y, radius: 10, intensity: 10, enabled: true });
	else doc.obstacles.push(selected = kind === 'cylinder' ? { ...base, name: 'New post', radius: 12 } : { ...base, name: 'New wall', width: 80, height: 6, rotationDegrees: 0 });
	refresh();
	reveal();
}

function remove() {
	if (!selected) return;
	remember();
	const list = isLamp(selected) ? doc.lamps : doc.obstacles;
	list.splice(list.indexOf(selected), 1);
	selected = null;
	refresh();
}

function setEnabled(object, enabled) {
	remember();
	object.enabled = enabled;
	refresh();
}

function select(object) {
	if (selected === object) return;
	selected = object;
	historyKey = null;
	drawList();
	drawOverlay();
	drawInspector();
}

const reveal = () => $('list').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });

function refresh() {
	$('undo').disabled = history.length === 0;
	drawList();
	drawOverlay();
	drawInspector();
	drawControls();
	requestRender();
}

// --- Drawing the page -------------------------------------------------------------

function nameOf(object) {
	if (object.name) return object.name;
	const [x, y] = positionOf(object).map(Math.round);
	return `${isLamp(object) ? 'Lamp' : { cylinder: 'Post', rectangle: 'Wall', polygon: 'Shape' }[object.kind]} at ${x}, ${y}`;
}

function drawList() {
	const section = (title, list) => [
		el('h3', {}, title, el('span', { textContent: `${list.filter((object) => object.enabled).length} of ${list.length} on` })),
		...list.map((object) => {
			const box = el('input', { type: 'checkbox', checked: object.enabled, onchange: () => setEnabled(object, box.checked) });
			box.setAttribute('aria-label', `Use ${nameOf(object)}`);
			const button = el('button', { onclick: () => select(object) }, nameOf(object));
			if (object.note) button.append(el('small', { textContent: object.note }));
			if (object === selected) button.setAttribute('aria-current', 'true');
			return el('div', { className: `row${object === selected ? ' selected' : ''}${object.enabled ? '' : ' off'}` }, box, button);
		}),
	];
	// Keep the keyboard focus where it was, since the rows are rebuilt.
	const controls = () => [...$('list').querySelectorAll('input, button')];
	const focused = controls().indexOf(document.activeElement);
	const { scrollTop } = $('list');
	$('list').replaceChildren(...section('Lamps', doc.lamps), ...section('Obstacles', doc.obstacles));
	$('list').scrollTop = scrollTop;
	if (focused >= 0) controls()[focused]?.focus({ preventScroll: true });
}

const SVG = 'http://www.w3.org/2000/svg';
const marks = new Map();

function placeMark(object) {
	const mark = marks.get(object);
	if (isLamp(object)) {
		mark.setAttribute('cx', object.xLoc);
		mark.setAttribute('cy', object.yLoc);
		mark.setAttribute('r', Math.max(object.radius, 6));
	} else {
		mark.setAttribute('points', outlineOf(object).map((point) => point.join()).join(' '));
	}
}

function drawOverlay() {
	const overlay = $('overlay');
	overlay.setAttribute('viewBox', `0 0 ${doc.width} ${doc.height}`);
	overlay.replaceChildren();
	marks.clear();
	// Big shapes go underneath, so small ones inside them can still be clicked.
	const area = (object) => { const box = boundsOf(outlineOf(object)); return box.width * box.height; };
	const obstacles = doc.obstacles.map((object) => [object, area(object)]).sort((a, b) => b[1] - a[1]).map(([object]) => object);
	for (const object of [...obstacles, ...doc.lamps]) {
		if (!object.enabled && object !== selected) continue;
		const mark = document.createElementNS(SVG, isLamp(object) ? 'circle' : 'polygon');
		mark.setAttribute('class', `mark ${isLamp(object) ? 'lamp' : 'obstacle'}${object.enabled ? '' : ' off'}${object === selected ? ' selected' : ''}`);
		const title = document.createElementNS(SVG, 'title');
		title.textContent = nameOf(object);
		mark.append(title);
		marks.set(object, mark);
		placeMark(object);
		overlay.append(mark);
	}
	if (backdrop) {
		$('playfield').style.width = `${(backdrop.width / doc.width) * 100}%`;
		$('playfield').style.height = `${(backdrop.height / doc.height) * 100}%`;
	}
}

function drawInspector() {
	const panel = $('inspector');
	if (!selected) {
		panel.replaceChildren(el('h2', { textContent: 'Selection' }), el('p', { textContent: 'Click a lamp or obstacle to edit it. Drag to move it, or use the arrow keys.' }));
		return;
	}
	const object = selected;
	const field = (label, key, { min, max, step = 1, set } = {}) => {
		const input = el('input', { type: 'number', step, value: Math.round(object[key] * 100) / 100 });
		if (min !== undefined) input.min = min;
		if (max !== undefined) input.max = max;
		input.oninput = () => {
			const value = input.valueAsNumber;
			if (!Number.isFinite(value) || value < (min ?? -Infinity) || value > (max ?? Infinity)) return;
			remember(`field-${key}`);
			if (set) set(value); else object[key] = value;
			placeMark(object);
			requestRender();
		};
		return el('label', {}, label, input);
	};
	const name = el('input', { type: 'text', value: object.name });
	name.oninput = () => { remember('field-name'); object.name = name.value; drawList(); };
	const at = isLamp(object)
		? [field('X', 'xLoc'), field('Y', 'yLoc')]
		: [field('X', 'xCenter', { set: (x) => moveTo(object, x, object.yCenter) }), field('Y', 'yCenter', { set: (y) => moveTo(object, object.xCenter, y) })];
	const shape = isLamp(object) ? [field('Bulb radius', 'radius', { min: 1, max: MAX_LAMP_RADIUS }), field('Intensity', 'intensity', { min: 0 })]
		: object.kind === 'cylinder' ? [field('Radius', 'radius', { min: 1 })]
			: object.kind === 'rectangle' ? [field('Width', 'width', { min: 1 }), field('Height', 'height', { min: 1 }), field('Rotation', 'rotationDegrees')] : [];
	const opacity = isLamp(object) ? [] : [field('Opacity', 'opacity', { min: 0, max: 1, step: 0.05 })];
	panel.replaceChildren(el('h2', { textContent: isLamp(object) ? 'Lamp' : 'Obstacle' }), el('label', {}, 'Name', name), ...at, ...shape, ...opacity,
		el('button', { textContent: 'Delete', onclick: remove }));
}

// Brightness covers a wide range, so its slider is logarithmic: 10 to 1,000,000.
const toSlider = (scalar) => Math.round((Math.log10(Math.max(10, scalar)) - 1) * 200);
const fromSlider = (value) => Math.round(10 ** (value / 200 + 1));

function drawControls() {
	const scalar = doc.scalar ?? 1000;
	$('scalar').value = toSlider(scalar);
	$('scalar-value').textContent = scalar;
	$('offset').value = doc.offset;
	$('offset-value').textContent = doc.offset;
	$('strength').value = Math.round(doc.strength * 100);
	$('strength-value').textContent = `${$('strength').value}%`;
	$('blur').value = doc.blur;
	$('blur-value').textContent = doc.blur || 'Off';
	// The oldest files use a fixed falloff that ignores this setting.
	$('offset-row').hidden = doc.version === 0;
}

function drawHistogram() {
	const canvas = $('histogram'), context = canvas.getContext('2d');
	const counts = new Array(64).fill(0);
	for (let i = 0; i < light.values.length; i += 3) counts[Math.min(63, Math.floor(Math.min(1, light.values[i] * doc.scalar) * 63.99))]++;
	const most = Math.max(...counts);
	context.clearRect(0, 0, canvas.width, canvas.height);
	context.fillStyle = '#ffc940';
	counts.forEach((count, i) => { const h = (count / most) * canvas.height; context.fillRect(i * 4, canvas.height - h, 3, h); });
}

function layout() {
	if (!doc) return;
	const stage = $('stage'), style = getComputedStyle(stage), pad = parseFloat(style.paddingLeft) * 2;
	const fit = Math.min((stage.clientWidth - pad) / doc.width, (stage.clientHeight - pad) / doc.height);
	const scale = Math.max(0.05, fit) * 8 ** (zoom / 100);
	$('table').style.width = `${doc.width * scale}px`;
	$('table').style.height = `${doc.height * scale}px`;
}

function setZoom(next) {
	const stage = $('stage');
	const x = (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth, y = (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight;
	zoom = Math.max(0, Math.min(100, next));
	$('zoom').value = zoom;
	layout();
	stage.scrollTo(x * stage.scrollWidth - stage.clientWidth / 2, y * stage.scrollHeight - stage.clientHeight / 2);
}

// --- Rendering ----------------------------------------------------------------------

let rendering = false, stale = false;

/** One render runs at a time; edits made meanwhile are picked up by the next one. */
async function requestRender() {
	stale = true;
	if (rendering || !renderer) return;
	rendering = true;
	await attempt(async () => {
		while (stale) {
			stale = false;
			const current = doc;
			const result = await renderer.preview(current, PREVIEW_HEIGHT);
			if (current !== doc) { stale = true; continue; }
			light = result;
			if (doc.scalar === null) { doc.scalar = autoScalar(light, doc); drawControls(); }
			showLight();
		}
	});
	rendering = false;
}

function showLight() {
	if (!light || doc.scalar === null) return;
	renderer.show(doc);
	drawHistogram();
}

// --- Events ---------------------------------------------------------------------------

$('open').onclick = () => $('file').click();
$('file').onchange = async () => { const files = [...$('file').files]; $('file').value = ''; await attempt(() => openFiles(files)); };
$('save').onclick = () => attempt(save);
$('undo').onclick = undo;
$('export').onclick = () => attempt(exportImage);
$('view').onchange = (event) => { $('table').dataset.view = event.target.value; };
$('outlines').onchange = () => $('overlay').classList.toggle('plain', !$('outlines').checked);
$('zoom').oninput = () => setZoom($('zoom').valueAsNumber);
for (const button of document.querySelectorAll('[data-add]')) button.onclick = () => add(button.dataset.add);

$('scalar').oninput = () => { remember('scalar'); doc.scalar = fromSlider($('scalar').valueAsNumber); $('scalar-value').textContent = doc.scalar; showLight(); };
$('offset').oninput = () => { remember('offset'); doc.offset = $('offset').valueAsNumber; $('offset-value').textContent = doc.offset; requestRender(); };
$('strength').oninput = () => { remember('strength'); doc.strength = $('strength').valueAsNumber / 100; $('strength-value').textContent = `${$('strength').value}%`; showLight(); };
$('blur').oninput = () => { remember('blur'); doc.blur = $('blur').valueAsNumber; $('blur-value').textContent = doc.blur || 'Off'; showLight(); };
for (const id of ['scalar', 'offset', 'strength', 'blur']) $(id).onchange = () => { historyKey = null; };
$('auto').onclick = () => { if (!light) return; remember(); doc.scalar = autoScalar(light, doc); drawControls(); showLight(); };

$('overlay').onpointerdown = (event) => {
	if (event.button !== 0) return;
	const mark = event.target.closest('.mark');
	const object = [...marks].find(([, node]) => node === mark)?.[0] ?? null;
	select(object);
	reveal();
	if (!object) return;
	const overlay = $('overlay'), box = overlay.getBoundingClientRect(), scale = doc.width / box.width;
	const [startX, startY] = positionOf(object), key = `drag-${event.timeStamp}`;
	let moved = false;
	overlay.setPointerCapture(event.pointerId);
	overlay.onpointermove = (move) => {
		const dx = (move.clientX - event.clientX) * scale, dy = (move.clientY - event.clientY) * scale;
		if (!moved && Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 3) return;
		moved = true;
		remember(key);
		moveTo(object, Math.round(startX + dx), Math.round(startY + dy));
		placeMark(object);
		requestRender();
	};
	overlay.onpointerup = overlay.onpointercancel = () => {
		overlay.onpointermove = overlay.onpointerup = overlay.onpointercancel = null;
		if (moved) { historyKey = null; drawInspector(); drawList(); }
	};
};

$('stage').addEventListener('wheel', (event) => {
	if (!doc || !(event.ctrlKey || event.metaKey)) return;
	event.preventDefault();
	setZoom(zoom - event.deltaY * 0.2);
}, { passive: false });

addEventListener('keydown', (event) => {
	if (!doc || event.target.matches('input:not([type=checkbox]), select')) return;
	if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
	if (!selected || event.ctrlKey || event.metaKey || event.altKey) return;
	if (event.key === 'Escape') select(null);
	if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); }
	const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
	if (!step) return;
	event.preventDefault();
	remember('nudge');
	const [x, y] = positionOf(selected), by = event.shiftKey ? 10 : 1;
	moveTo(selected, x + step[0] * by, y + step[1] * by);
	placeMark(selected);
	drawInspector();
	requestRender();
});

addEventListener('dragover', (event) => { event.preventDefault(); $('stage').classList.add('drop'); });
addEventListener('dragleave', (event) => { if (!event.relatedTarget) $('stage').classList.remove('drop'); });
addEventListener('drop', (event) => {
	event.preventDefault();
	$('stage').classList.remove('drop');
	const files = [...event.dataTransfer.files];
	if (files.length) attempt(() => openFiles(files));
});
addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });
new ResizeObserver(layout).observe($('stage'));

attempt(() => { renderer = new ShadowRenderer($('shadows')); });
