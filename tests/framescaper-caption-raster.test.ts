/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { resolveVideoBurnInStage } from '../src/common/editor/video-caption-burn-in.ts';
import { deferred } from './helpers/async-test-control.ts';

void test('caption raster measures a fitted line once across frames and seeks', async (context) => {
	const assetHook = registerHooks({ load(url, options, nextLoad) {
		return url.endsWith('.woff2') ? { format: 'module', source: "export default 'font.woff2';", shortCircuit: true }
			: nextLoad(url, options);
	} });
	context.after(() => { assetHook.deregister(); });
	const { createFramescaperCaptionRaster } = await import('../src/framescaper/video-export-caption-raster.ts');
	const measurements: string[] = [];
	const rendered: string[] = [];
	context.after(() => {
		for (const name of ['document', 'FontFace', 'ImageData']) Reflect.deleteProperty(globalThis, name);
	});
	Reflect.set(globalThis, 'document', {
		fonts: new Set(), createElement: () => ({ getContext: () => ({
			putImageData() {}, fillRect() {}, getImageData: () => ({ data: new Uint8ClampedArray(0) }),
			fillText: (line: string) => rendered.push(line),
			measureText: (line: string) => { measurements.push(line); return { width: 10 }; },
		}) }),
	});
	Reflect.set(globalThis, 'FontFace', class { load() { return Promise.resolve(this); } });
	Reflect.set(globalThis, 'ImageData', class {});
	const size = { width: 640, height: 360 };
	const stage = resolveVideoBurnInStage([
		{ startFrame: 0, endFrame: 48, title: 'One' },
		{ startFrame: 48, endFrame: 96, title: 'Two' },
	], size, 48);
	assert.ok(stage);
	const raster = await createFramescaperCaptionRaster(stage, size.width, size.height, new AbortController().signal);
	try {
		const pixels = new Uint8Array(size.width * size.height * 4);
		for (const seconds of [0, 0.9, 1, 1.5, 0]) raster.draw(pixels, seconds);
		assert.deepEqual(rendered, ['One', 'One', 'Two', 'Two', 'One']);
		assert.deepEqual(measurements, ['One', 'Two']);
	} finally { raster.dispose(); }
});

void test('cancelling caption export settles while its font is still loading', async () => {
	const { createFramescaperCaptionRaster } = await import('../src/framescaper/video-export-caption-raster.ts');
	const abort = new AbortController();
	const failure = new DOMException('Caption export cancelled.', 'AbortError');
	const loadedFonts = new Set<unknown>();
	const fonts = deferred<never>();
	Reflect.set(globalThis, 'document', { fonts: loadedFonts, createElement: () => ({ getContext: () => ({}) }) });
	Reflect.set(globalThis, 'FontFace', class { load() { return fonts.promise; } });
	try {
		const size = { width: 640, height: 360 };
		const stage = resolveVideoBurnInStage([{ startFrame: 0, endFrame: 48, title: 'One' }], size, 48);
		assert.ok(stage);
		const raster = createFramescaperCaptionRaster(stage, size.width, size.height, abort.signal);
		abort.abort(failure);
		const settled = await Promise.race([
			raster.catch((error: unknown) => error), new Promise(resolve => setImmediate(() => resolve('pending'))),
		]);
		assert.strictEqual(settled, failure);
		assert.equal(loadedFonts.size, 0);
	} finally {
		fonts.reject(failure);
		Reflect.deleteProperty(globalThis, 'document');
		Reflect.deleteProperty(globalThis, 'FontFace');
	}
});
