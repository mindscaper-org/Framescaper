/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import type { UnifiedExactRenderVisualFrameEntryV13 } from '../src/common/editor/unified-exact-render-visual-consumers-v13.ts';
import { renderVideoNoiseRgba } from '../src/common/editor/video-test-image-noise-rgba.ts';
import { createSelectedFinishingNoisePreview } from '../src/framescaper/selected-finishing-noise-preview.ts';

const entry: UnifiedExactRenderVisualFrameEntryV13 = {
	nodeId: 'visual:noise', modelId: 'noise-clip', modelKind: 'noise',
	trackId: 'video-track', opacity: 1, blendMode: 'normal', masks: [],
	authoredState: {
		source: {
			schemaVersion: 1, kind: 'generator', id: 'noise-source', name: 'Noise',
			width: 8, height: 8, frameRate: { num: 30, den: 1 }, frameCount: 10,
			generator: { kind: 'noise', mode: 'color', grainSize: 1, seed: 123 },
		},
		clip: {
			schemaVersion: 1, kind: 'generator', id: 'noise-clip', sourceId: 'noise-source',
			sequenceId: 'main-sequence', sequenceStartFrame: 0, sequenceFrameCount: 10,
			sourceInFrame: 0, sourceFrameCount: 10,
		},
	},
};

test('live noise preview paints each output frame once and matches exact seeded pixels', (t) => {
	const root = globalThis as unknown as Record<string, unknown>;
	const previousImageData = root.ImageData;
	root.ImageData = class {
		constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
	};
	t.after(() => {
		if (previousImageData === undefined) delete root.ImageData;
		else root.ImageData = previousImageData;
	});
	const painted: Uint8Array[] = [];
	const canvas = { getContext: () => ({
		putImageData(image: Readonly<{ data: Uint8ClampedArray }>) {
			painted.push(Uint8Array.from(image.data));
		},
	}) } as unknown as HTMLCanvasElement;
	const preview = createSelectedFinishingNoisePreview({
		drawables: new Map([[entry.modelId, { drawable: canvas, videoWidth: 8, videoHeight: 8 }]]),
		signal: new AbortController().signal,
	});
	preview.update(entry, 0);
	preview.update(entry, 0);
	preview.update(entry, 1);
	assert.equal(painted.length, 2);
	assert.deepEqual(Array.from(painted[0]!.subarray(0, 8)),
		[0, 35, 49, 255, 81, 42, 255, 255], 'the first frame paints the seeded colors');
	assert.deepEqual(Array.from(painted[1]!.subarray(0, 8)),
		[1, 64, 123, 255, 87, 130, 148, 255], 'the next frame paints its own seeded colors');
	for (const outputOrdinal of [0, 1]) assert.deepEqual(painted[outputOrdinal],
		renderVideoNoiseRgba({
			mode: 'color', grainSize: 1, seed: 123, width: 8, height: 8, outputOrdinal,
		}).pixels);
	preview.dispose();
});

test('1080p noise paints complete seeded frames without another RGBA allocation', (t) => {
	const width = 1920;
	const height = 1080;
	const originalImageData = Object.getOwnPropertyDescriptor(globalThis, 'ImageData');
	const NativeClampedArray = globalThis.Uint8ClampedArray;
	let clampedCopyBytes = 0;
	globalThis.Uint8ClampedArray = new Proxy(NativeClampedArray, {
		construct(target, args) {
			const source: unknown = args[0];
			if (ArrayBuffer.isView(source)) clampedCopyBytes += source.byteLength;
			return Reflect.construct(target, args);
		},
	});
	Object.defineProperty(globalThis, 'ImageData', { configurable: true, value: class {
		constructor(readonly data: Uint8ClampedArray) {}
	} });
	t.after(() => {
		globalThis.Uint8ClampedArray = NativeClampedArray;
		if (originalImageData) Object.defineProperty(globalThis, 'ImageData', originalImageData);
		else Reflect.deleteProperty(globalThis, 'ImageData');
	});
	const digest = (pixels: Uint8Array | Uint8ClampedArray) => createHash('sha256').update(pixels).digest('hex');
	const painted: string[] = [];
	const canvas = { getContext: () => ({ putImageData(image: Readonly<{ data: Uint8ClampedArray }>) {
		assert.equal(image.data.byteLength, width * height * 4);
		painted.push(digest(image.data));
	} }) } as unknown as HTMLCanvasElement;
	const preview = createSelectedFinishingNoisePreview({
		drawables: new Map([[entry.modelId, { drawable: canvas, videoWidth: width, videoHeight: height }]]),
		signal: new AbortController().signal,
	});
	t.after(preview.dispose);
	const ordinals = [0, 1, 2, 3];
	for (const ordinal of ordinals) preview.update(entry, ordinal);
	assert.deepEqual(painted, ordinals.map(outputOrdinal => digest(renderVideoNoiseRgba({
		mode: 'color', grainSize: 1, seed: 123, width, height, outputOrdinal,
	}).pixels)));
	assert.equal(clampedCopyBytes, 0);
});
