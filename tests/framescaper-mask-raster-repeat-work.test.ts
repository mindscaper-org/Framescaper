/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateVideoMaskMatteRgbaV13, withVideoMaskMatteRgbaV1 } from '../src/common/editor/video-mask-matte-rgba-v13.ts';

function graph(node: Readonly<Record<string, unknown>>) {
	return { schemaVersion: 1, id: 'mask', kind: 'mask', inputs: [], nodes: [node], outputNodeId: node.id };
}

test('a diagonal Full HD mask prepares its projection once and preserves every coverage byte', context => {
	const width = 1920, height = 1080;
	const start = { x: 0.03125, y: 0.0625 }, end = { x: 0.90625, y: 0.78125 };
	const dx = end.x - start.x, dy = end.y - start.y, ny = dy / dx;
	const normalization = dx * (1 + ny * ny);
	const expected = Uint8Array.from({ length: width * height }, (_value, index) => {
		const x = (index % width + 0.5) / width, y = (Math.floor(index / width) + 0.5) / height;
		const projection = (x - start.x + (y - start.y) * ny) / normalization;
		return Math.round(Math.max(0, Math.min(1, projection)) * 255);
	});
	const abs = Math.abs;
	let projections = 0;
	const descriptor = Object.getOwnPropertyDescriptor(Math, 'abs')!;
	context.after(() => { Object.defineProperty(Math, 'abs', descriptor); });
	Object.defineProperty(Math, 'abs', { ...descriptor, value(value: number) {
		if (value === dx || value === dy) projections++;
		return abs(value);
	} });
	const actual = evaluateVideoMaskMatteRgbaV13(graph({ id: 'gradient', kind: 'linear-gradient', start, end }), width, height);
	assert.equal(Buffer.compare(actual, expected), 0);
	context.diagnostic(`Absolute direction evaluations for one Full HD gradient: ${projections}`);
	assert.equal(projections, 2);
});

for (const transfer of ['srgb', 'linear'] as const) test(`luminance mask preserves every byte for exact ${transfer} input`, () => {
	const width = 256, height = 256;
	const pixels = new Uint8Array(width * height * 4);
	for (let index = 0; index < width * height; index++) {
		const red = index % 256, green = Math.floor(index / 256);
		pixels.set([red, green, (red + 13 * green) % 256, index % 7 === 0 ? 0 : (index % 255) + 1], index * 4);
	}
	const node = { id: 'range', kind: 'luminance-range', lower: 0.2, upper: 0.62, falloff: 0.18 };
	const decode = (byte: number) => {
		const sample = byte / 255;
		return transfer === 'linear' ? sample : sample <= 0.04045 ? sample / 12.92 : ((sample + 0.055) / 1.055) ** 2.4;
	};
	const expected = Uint8Array.from({ length: width * height }, (_value, index) => {
		const offset = index * 4;
		if (pixels[offset + 3] === 0) return 0;
		const luminance = decode(pixels[offset]!) * 0.2126 + decode(pixels[offset + 1]!) * 0.7152 + decode(pixels[offset + 2]!) * 0.0722;
		const distance = Math.max(node.lower - luminance, 0, luminance - node.upper);
		return Math.round(255 * Math.max(0, 1 - distance / node.falloff));
	});
	const actual = evaluateVideoMaskMatteRgbaV13(graph(node), width, height, new Map(), {
		descriptor: { schemaVersion: 1, width, height, sampleFormat: 'unorm8', primaries: 'srgb', transfer },
		pixels,
	});
	assert.equal(Buffer.compare(actual, expected), 0);
});


test('a chunked linear mask stops at cancellation before lending its coverage', async () => {
	const controller = new AbortController();
	const reason = new Error('Cancel gradient coverage');
	const work = withVideoMaskMatteRgbaV1({
		graph: graph({ id: 'gradient', kind: 'linear-gradient', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }),
		width: 1024, height: 128, signal: controller.signal,
	}, () => { assert.fail('Cancelled coverage must not be delivered.'); });
	controller.abort(reason);
	await assert.rejects(work, reason);
});
