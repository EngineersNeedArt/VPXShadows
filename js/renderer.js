// Shadow renderer. For every pixel, add up the light
// reaching it from each lamp, testing several points across the lamp for soft edges.

import { renderData } from './shadowfile.js';

export const MAX_LAMP_RADIUS = 60; // Keeps the number of samples per lamp within MAX_SAMPLES.
const TARGET_MS = 24;              // Work is split into strips so the page stays responsive.

const VERTEX = `#version 300 es
void main() {
	vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
	gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

// Row 0 of the light texture is the top of the table.
const LIGHT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
const int MAX_SAMPLES = ${MAX_LAMP_RADIUS + 2};
uniform sampler2D uLamps;     // x, y, radius, intensity
uniform sampler2D uObstacles; // row 0: center x, y, reach, opacity. Row 1: first vertex, vertex count
uniform sampler2D uVertices;
uniform int uLampCount, uObstacleCount, uVersion;
uniform float uScale, uOffset;
out vec4 outColor;

vec2 vertexAt(int index) {
	int width = textureSize(uVertices, 0).x;
	return texelFetch(uVertices, ivec2(index % width, index / width), 0).xy;
}

bool inside(vec2 p, int first, int count) {
	bool result = false;
	vec2 b = vertexAt(first + count - 1);
	for (int i = 0; i < count; i++) {
		vec2 a = vertexAt(first + i);
		if ((a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) result = !result;
		b = a;
	}
	return result;
}

void main() {
	vec2 p = (gl_FragCoord.xy - 0.5) / uScale;

	// Light still falls on top of an obstacle, so the one under this pixel does not block it.
	int ignored = -1;
	for (int o = 0; o < uObstacleCount; o++) {
		vec4 obstacle = texelFetch(uObstacles, ivec2(o, 0), 0);
		if (distance(p, obstacle.xy) > obstacle.z + 0.01) continue;
		vec2 range = texelFetch(uObstacles, ivec2(o, 1), 0).xy;
		if (!inside(p, int(range.x), int(range.y))) continue;
		if (uVersion == 0) { outColor = vec4(obstacle.w == 0.0 ? 1e9 : 0.0); return; }
		ignored = o;
		break;
	}

	float total = 0.0;
	float through[MAX_SAMPLES];
	vec2 points[MAX_SAMPLES];
	for (int l = 0; l < uLampCount; l++) {
		vec4 lamp = texelFetch(uLamps, ivec2(l, 0), 0);
		float radius = lamp.z;
		vec2 away = p - lamp.xy;
		vec2 across = vec2(-away.y, away.x) / max(length(away), 1e-6);
		int steps = int(floor(radius + 0.5));
		int samples = min(steps + 2, MAX_SAMPLES);
		for (int s = 0; s < samples; s++) {
			through[s] = 1.0;
			points[s] = lamp.xy + across * (float(s) * 2.0 - radius);
		}

		float pathSquared = max(dot(away, away), 1e-6);
		for (int o = 0; o < uObstacleCount; o++) {
			if (o == ignored) continue;
			vec4 obstacle = texelFetch(uObstacles, ivec2(o, 0), 0);
			if (obstacle.w == 0.0) continue;
			// Skip obstacles nowhere near the path from this pixel to the lamp.
			float along = clamp(dot(obstacle.xy - lamp.xy, away) / pathSquared, 0.0, 1.0);
			if (distance(obstacle.xy, lamp.xy + away * along) > obstacle.z + radius + 3.0) continue;

			vec2 range = texelFetch(uObstacles, ivec2(o, 1), 0).xy;
			int first = int(range.x), count = int(range.y);
			bool hit[MAX_SAMPLES];
			for (int s = 0; s < samples; s++) hit[s] = false;
			vec2 a = vertexAt(first + count - 1);
			for (int i = 0; i < count; i++) {
				vec2 b = vertexAt(first + i);
				vec2 edge = b - a;
				float pixelSide = edge.y * (b.x - p.x) - edge.x * (b.y - p.y);
				for (int s = 0; s < samples; s++) {
					vec2 q = points[s];
					vec2 ray = q - p;
					float lampSide = edge.y * (b.x - q.x) - edge.x * (b.y - q.y);
					float sideA = ray.y * (q.x - a.x) - ray.x * (q.y - a.y);
					float sideB = ray.y * (q.x - b.x) - ray.x * (q.y - b.y);
					if (pixelSide * lampSide <= 0.0 && sideA * sideB <= 0.0) hit[s] = true;
				}
				a = b;
			}
			for (int s = 0; s < samples; s++) if (hit[s]) through[s] *= 1.0 - obstacle.w;
		}

		float light = 0.0;
		for (int s = 0; s < samples; s++) {
			vec2 path = points[s] - p;
			float squared = dot(path, path);
			if (squared == 0.0) continue;
			float strength = abs((float(s) * 2.0 - radius) / radius) * lamp.w * through[s];
			float falloff = sqrt(squared) + uOffset;
			light += strength / (uVersion == 0 ? squared + 10000.0 : falloff * falloff);
		}
		total += uVersion == 0 ? light : light / float(max(steps, 1));
	}
	outColor = vec4(total);
}`;

// Turns light into darkness, blurring along one axis. A blurred image takes two passes: across, then down.
const COMPOSITE = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uSource;
uniform float uScalar, uStrength, uSigma; // uSigma is in pixels
uniform ivec2 uAxis;
uniform bool uFromLight, uFinal, uFlip;
out vec4 outColor;

float darkness(ivec2 at) {
	float value = texelFetch(uSource, clamp(at, ivec2(0), textureSize(uSource, 0) - 1), 0).r;
	return uFromLight ? 1.0 - clamp(value * uScalar, 0.0, 1.0) : value;
}

void main() {
	ivec2 at = ivec2(gl_FragCoord.xy);
	if (uFlip) at.y = textureSize(uSource, 0).y - 1 - at.y;
	float sum = darkness(at), weights = 1.0;
	int reach = int(ceil(uSigma * 3.0));
	for (int i = 1; i <= reach; i++) {
		float weight = exp(-0.5 * float(i * i) / (uSigma * uSigma));
		sum += weight * (darkness(at + uAxis * i) + darkness(at - uAxis * i));
		weights += 2.0 * weight;
	}
	float dark = sum / weights;
	outColor = uFinal ? vec4(0.0, 0.0, 0.0, uStrength * dark) : vec4(dark);
}`;

const pause = () => new Promise((resolve) => {
	const { port1, port2 } = new MessageChannel();
	port1.onmessage = () => { port1.close(); resolve(); };
	port2.postMessage(0);
});

export class ShadowRenderer {
	constructor(canvas) {
		this.canvas = canvas;
		const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
		if (!gl || !gl.getExtension('EXT_color_buffer_float')) {
			throw new Error('This browser or graphics card lacks the WebGL 2 features needed to draw shadows.');
		}
		this.gl = gl;
		this.light = this.#program(LIGHT);
		this.composite = this.#program(COMPOSITE);
		gl.bindVertexArray(gl.createVertexArray());
		this.data = { lamps: this.#texture(), obstacles: this.#texture(), vertices: this.#texture() };
		this.shown = null;
		this.queue = Promise.resolve();
	}

	/** Renders the document into the canvas. Returns the raw light values, for exposure and the histogram. */
	preview(doc, height) {
		return this.#enqueue(async () => {
			const target = await this.#renderLight(doc, height);
			this.#deleteTarget(this.shown);
			this.shown = target;
			return this.#readLight(target);
		});
	}

	/** Redraws the last preview at a new brightness, strength or blur. Cheap, since the light itself is unchanged. */
	show(doc) {
		if (!this.shown) return;
		const { canvas, shown } = this;
		if (canvas.width !== shown.width || canvas.height !== shown.height) Object.assign(canvas, { width: shown.width, height: shown.height });
		this.#drawComposite(shown, doc, null, true);
	}

	/** Renders at full size and returns RGBA pixels, top row first. */
	export(doc, height, onProgress) {
		return this.#enqueue(async () => {
			const { gl } = this;
			const light = await this.#renderLight(doc, height, onProgress);
			const output = this.#target(light.width, light.height, gl.RGBA8);
			try {
				this.#drawComposite(light, doc, output.framebuffer, false);
				gl.bindFramebuffer(gl.FRAMEBUFFER, output.framebuffer);
				const pixels = new Uint8ClampedArray(light.width * light.height * 4);
				gl.readPixels(0, 0, light.width, light.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
				return { width: light.width, height: light.height, pixels };
			} finally {
				this.#deleteTarget(output);
				this.#deleteTarget(light);
			}
		});
	}

	#enqueue(job) {
		const result = this.queue.then(job);
		this.queue = result.catch(() => {});
		return result;
	}

	#program(fragment) {
		const { gl } = this;
		const program = gl.createProgram();
		for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
			const shader = gl.createShader(type);
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			gl.attachShader(program, shader);
		}
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			const logs = gl.getAttachedShaders(program).map((shader) => gl.getShaderInfoLog(shader)).join('\n');
			throw new Error(`The shadow renderer could not start. ${gl.getProgramInfoLog(program)} ${logs}`);
		}
		const cache = new Map();
		return {
			program,
			at: (name) => {
				if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name));
				return cache.get(name);
			},
		};
	}

	#texture() {
		const { gl } = this;
		const texture = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, texture);
		for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
		for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
		return texture;
	}

	#target(width, height, format) {
		const { gl } = this;
		const texture = this.#texture();
		gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
		const framebuffer = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
			this.#deleteTarget({ texture, framebuffer });
			throw new Error('The graphics card could not make an image this large. Try a smaller size.');
		}
		return { texture, framebuffer, width, height };
	}

	#deleteTarget(target) {
		if (!target) return;
		this.gl.deleteTexture(target.texture);
		this.gl.deleteFramebuffer(target.framebuffer);
	}

	#bind(unit, texture, location) {
		const { gl } = this;
		gl.activeTexture(gl.TEXTURE0 + unit);
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.uniform1i(location, unit);
	}

	#upload(texture, width, height, values) {
		const { gl } = this;
		const data = new Float32Array(width * height * 4);
		data.set(values);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
	}

	async #renderLight(doc, height, onProgress) {
		const { gl, light, data } = this;
		const scale = height / doc.height;
		const width = Math.max(1, Math.round(doc.width * scale));
		const { lamps, obstacles } = renderData(doc);

		const heads = [], ranges = [], vertices = [];
		for (const { outline, cx, cy, reach, opacity } of obstacles) {
			heads.push(cx, cy, reach, opacity);
			ranges.push(vertices.length / 4, outline.length, 0, 0);
			for (const [x, y] of outline) vertices.push(x, y, 0, 0);
		}
		const vertexWidth = 1024;
		this.#upload(data.lamps, Math.max(1, lamps.length), 1, lamps.flatMap((lamp) => [lamp.xLoc, lamp.yLoc, Math.min(MAX_LAMP_RADIUS, Math.max(1, lamp.radius)), lamp.intensity]));
		this.#upload(data.obstacles, Math.max(1, obstacles.length), 2, obstacles.length ? [...heads, ...ranges] : []);
		this.#upload(data.vertices, vertexWidth, Math.max(1, Math.ceil(vertices.length / 4 / vertexWidth)), vertices);

		const { version, offset } = doc;
		const target = this.#target(width, height, gl.R32F);
		try {
			let rows = 32;
			for (let y = 0; y < height;) {
				// Set everything each time: a brightness change may draw between strips.
				gl.useProgram(light.program);
				this.#bind(0, data.lamps, light.at('uLamps'));
				this.#bind(1, data.obstacles, light.at('uObstacles'));
				this.#bind(2, data.vertices, light.at('uVertices'));
				gl.uniform1i(light.at('uLampCount'), lamps.length);
				gl.uniform1i(light.at('uObstacleCount'), obstacles.length);
				gl.uniform1i(light.at('uVersion'), version);
				gl.uniform1f(light.at('uScale'), scale);
				gl.uniform1f(light.at('uOffset'), offset);
				gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
				gl.viewport(0, 0, width, height);
				gl.enable(gl.SCISSOR_TEST);
				gl.scissor(0, y, width, rows);
				const started = performance.now();
				gl.drawArrays(gl.TRIANGLES, 0, 3);
				gl.disable(gl.SCISSOR_TEST);
				await this.#finished();
				const elapsed = performance.now() - started;
				y += rows;
				rows = Math.max(4, Math.min(512, Math.round(rows * Math.min(2, Math.max(0.25, TARGET_MS / Math.max(elapsed, 1))))));
				onProgress?.(Math.min(1, y / height));
			}
			return target;
		} catch (error) {
			this.#deleteTarget(target);
			throw error;
		}
	}

	async #finished() {
		const { gl } = this;
		const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
		gl.flush();
		for (;;) {
			await pause();
			if (gl.isContextLost()) throw new Error('The graphics card stopped responding. Reload the page and try again.');
			const status = gl.clientWaitSync(sync, 0, 0);
			if (status !== gl.TIMEOUT_EXPIRED) break;
		}
		gl.deleteSync(sync);
	}

	#readLight({ framebuffer, width, height }) {
		const { gl } = this;
		const rgba = new Float32Array(width * height * 4);
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, rgba);
		return { width, height, values: Float32Array.from({ length: width * height }, (_, i) => rgba[i * 4]) };
	}

	/** Draws the finished shadows into `framebuffer`, or the canvas if it is null. */
	#drawComposite(source, { scalar, strength, blur, height }, framebuffer, flip) {
		const { gl, composite } = this;
		// Blur is in table units, so the preview and every export size look the same.
		const sigma = blur * source.height / height;
		const pass = (texture, target, { axis, fromLight, final }) => {
			gl.bindFramebuffer(gl.FRAMEBUFFER, target);
			gl.viewport(0, 0, source.width, source.height);
			gl.useProgram(composite.program);
			this.#bind(0, texture, composite.at('uSource'));
			gl.uniform1f(composite.at('uScalar'), scalar);
			gl.uniform1f(composite.at('uStrength'), strength);
			gl.uniform1f(composite.at('uSigma'), sigma);
			gl.uniform2i(composite.at('uAxis'), ...axis);
			gl.uniform1i(composite.at('uFromLight'), fromLight ? 1 : 0);
			gl.uniform1i(composite.at('uFinal'), final ? 1 : 0);
			gl.uniform1i(composite.at('uFlip'), final && flip ? 1 : 0);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		};
		if (!(sigma > 0)) {
			pass(source.texture, framebuffer, { axis: [0, 0], fromLight: true, final: true });
			return;
		}
		const across = this.#target(source.width, source.height, gl.R16F);
		try {
			pass(source.texture, across.framebuffer, { axis: [1, 0], fromLight: true, final: false });
			pass(across.texture, framebuffer, { axis: [0, 1], fromLight: false, final: true });
		} finally {
			this.#deleteTarget(across);
		}
	}
}

/** Picks a brightness that leaves the playfield half lit on average, like the shipped Airport image. */
export function autoScalar({ width, height, values }, doc) {
	// Judge the part of the table above the apron and left of the shooter lane.
	const right = Math.round(width * Math.min(1, 860 / doc.width)), bottom = Math.round(height * 0.82);
	const sample = [];
	for (let y = 0; y < bottom; y += 4) for (let x = 0; x < right; x += 4) {
		const value = values[y * width + x];
		if (value < 1e8) sample.push(value);
	}
	if (!sample.some((value) => value > 0)) return 1000;
	let low = 0, high = 1e6;
	for (let i = 0; i < 40; i++) {
		const middle = (low + high) / 2;
		const mean = sample.reduce((sum, value) => sum + Math.min(1, value * middle), 0) / sample.length;
		if (mean < 0.52) low = middle; else high = middle;
	}
	return Math.round(high);
}
