// Shapes shared by the importer, the renderer and the editor.

/** Outline of an obstacle as [[x, y], ...]. Matches ShadowDrome, so older .shadow files look the same. */
export function outlineOf(obstacle) {
	const { xCenter: cx, yCenter: cy } = obstacle;
	if (obstacle.kind === 'cylinder') {
		const count = Math.max(8, Math.round(obstacle.radius / 2));
		return Array.from({ length: count }, (_, i) => {
			const angle = (i * Math.PI * 2) / count;
			return [cx + Math.sin(angle) * obstacle.radius, cy + Math.cos(angle) * obstacle.radius];
		});
	}
	if (obstacle.kind === 'rectangle') {
		const angle = ((obstacle.rotationDegrees || 0) * Math.PI) / 180;
		const c = Math.cos(angle), s = Math.sin(angle), w = obstacle.width / 2, h = obstacle.height / 2;
		return [[w, -h], [w, h], [-w, h], [-w, -h]].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
	}
	return obstacle.vertices;
}

export function boundsOf(points) {
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const [x, y] of points) {
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

export function containsPoint(polygon, x, y) {
	let inside = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
		if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

function simplifyOpen(points, tolerance) {
	if (points.length < 3) return points;
	const [ax, ay] = points[0], [bx, by] = points[points.length - 1];
	const length = Math.hypot(bx - ax, by - ay);
	let worst = 0, index = 0;
	for (let i = 1; i < points.length - 1; i++) {
		const [x, y] = points[i];
		const distance = length < 1e-9 ? Math.hypot(x - ax, y - ay) : Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length;
		if (distance > worst) { worst = distance; index = i; }
	}
	if (worst <= tolerance) return [points[0], points[points.length - 1]];
	return [...simplifyOpen(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplifyOpen(points.slice(index), tolerance)];
}

/** Drops points that do not change a closed outline by more than `tolerance`. */
export function simplify(polygon, tolerance = 0.5) {
	if (polygon.length < 5) return polygon;
	let far = 0, best = 0;
	polygon.forEach(([x, y], i) => {
		const distance = Math.hypot(x - polygon[0][0], y - polygon[0][1]);
		if (distance > best) { best = distance; far = i; }
	});
	const first = simplifyOpen(polygon.slice(0, far + 1), tolerance);
	const second = simplifyOpen([...polygon.slice(far), polygon[0]], tolerance);
	return [...first.slice(0, -1), ...second.slice(0, -1)];
}

/** Expands VPX drag points, where "smooth" points are joined by Catmull-Rom curves. */
export function curveThrough(points, steps = 8) {
	const count = points.length, out = [];
	for (let i = 0; i < count; i++) {
		const p1 = points[i], p2 = points[(i + 1) % count];
		out.push([p1.x, p1.y]);
		if (!p1.smooth && !p2.smooth) continue;
		const p0 = p1.smooth ? points[(i + count - 1) % count] : p1;
		const p3 = p2.smooth ? points[(i + 2) % count] : p2;
		for (let step = 1; step < steps; step++) {
			const t = step / steps, t2 = t * t, t3 = t2 * t;
			const at = (k) => 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2
				+ (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t3);
			out.push([at('x'), at('y')]);
		}
	}
	return out;
}
