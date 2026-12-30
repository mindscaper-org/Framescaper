/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { resolveVideoBurnInStage, videoBurnInCueBoxHeight } from '../src/common/editor/video-caption-burn-in.ts';
import { normalizeVideoCaptionTrackV1 } from '../src/common/editor/video-caption-track-v27.ts';
import { resolveFramescaperCaptionBurnInStage } from '../src/framescaper/video-caption-delivery.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

const sampleRate = 48_000;
const canvas = { width: 1280, height: 720 };

test('browser burn-in projects clipped cue text without rebuilding word timing it cannot draw', context => {
	const track = normalizeVideoCaptionTrackV1({
		schemaVersion: 1, id: 'captions', sequenceId: 'main', name: 'Dialogue', language: 'en',
		styles: [], regions: [], speakers: [],
		cues: Array.from({ length: 180 }, (_value, index) => {
			const startFrame = index * sampleRate;
			return { schemaVersion: 1, id: `cue-${index}`, startFrame, endFrame: startFrame + sampleRate,
				text: `Line ${index}`, styleId: null, regionId: null, speakerId: null,
				words: Array.from({ length: 32 }, (_value, word) => ({
					startFrame: startFrame + word * 1500, endFrame: startFrame + (word + 1) * 1500, text: `Word ${word}`,
				})),
			};
		}),
	});
	const range = { startFrame: 1500, endFrame: 179 * sampleRate + 4500 };
	const expected = resolveVideoBurnInStage(track.cues.map(cue => ({
		title: cue.text, startFrame: Math.max(cue.startFrame, range.startFrame) - range.startFrame,
		endFrame: Math.min(cue.endFrame, range.endFrame) - range.startFrame,
	})), canvas, sampleRate, { stackOverlappingCues: true });
	const wordArrays = new Set<readonly unknown[]>(track.cues.map(cue => cue.words));
	const flatMap = Array.prototype.flatMap;
	const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'flatMap')!;
	let wordVisits = 0;
	context.after(() => { Object.defineProperty(Array.prototype, 'flatMap', descriptor); });
	Object.defineProperty(Array.prototype, 'flatMap', { ...descriptor,
		value(this: readonly unknown[], project: (...args: unknown[]) => unknown, receiver?: unknown): unknown {
			if (!wordArrays.has(this)) return Reflect.apply(flatMap, this, [project, receiver]) as unknown;
			return Reflect.apply(flatMap, this, [(...args: unknown[]) => {
				wordVisits++;
				return Reflect.apply(project, receiver, args) as unknown;
			}]) as unknown;
		},
	});
	assert.deepEqual(resolveFramescaperCaptionBurnInStage(track, range, canvas, sampleRate), expected);
	context.diagnostic(`Caption word records visited during browser burn-in planning: ${wordVisits}`);
	assert.equal(wordVisits, 0);
});

test('caption raster reuses the active layout height between boundaries and on reverse seeks', async context => {
	const assetLoader = registerHooks({ load(url, options, nextLoad) {
		return url.endsWith('.woff2') ? { format: 'module', source: "export default 'font.woff2';", shortCircuit: true }
			: nextLoad(url, options);
	} });
	context.after(() => { assetLoader.deregister(); });
	const { createFramescaperCaptionRaster } = await import('../src/framescaper/video-export-caption-raster.ts');
	const stage = resolveVideoBurnInStage(Array.from({ length: 12 }, (_value, index) => ({
		startFrame: index * 480, endFrame: sampleRate * 2, title: `Line ${index}`,
	})), canvas, sampleRate, { stackOverlappingCues: true });
	assert.ok(stage);
	const bands: number[] = [];
	const labels: string[] = [];
	const document = { fonts: new Set(), createElement: () => ({ getContext: () => ({
		putImageData() {}, fillRect() {}, getImageData: (_x: number, _y: number, _width: number, height: number) => {
			bands.push(height);
			return { data: new Uint8ClampedArray(0) };
		},
		fillText(text: string) { labels.push(text); }, measureText: () => ({ width: 50 }),
	}) }) };
	const overrides = { document, FontFace: class { load() { return Promise.resolve(this); } }, ImageData: class {} };
	for (const [name, value] of Object.entries(overrides)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
		context.after(() => { restoreTestProperty(globalThis, name, previous); });
	}
	const raster = await createFramescaperCaptionRaster(stage, canvas.width, canvas.height, new AbortController().signal);
	const reduce = Array.prototype.reduce;
	const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'reduce')!;
	let heightVisits = 0;
	context.after(() => { Object.defineProperty(Array.prototype, 'reduce', descriptor); });
	Object.defineProperty(Array.prototype, 'reduce', { ...descriptor,
		value(this: unknown[], reducer: (...args: unknown[]) => unknown, initial: unknown): unknown {
			const cue = this[0];
			if (!cue || typeof cue !== 'object' || !('lines' in cue) || !('height' in cue)) {
				return Reflect.apply(reduce, this, arguments.length === 1 ? [reducer] : [reducer, initial]) as unknown;
			}
			return Reflect.apply(reduce, this, [(...args: unknown[]) => {
				heightVisits++;
				return Reflect.apply(reducer, undefined, args) as unknown;
			}, initial]) as unknown;
		},
	});
	try {
		const pixels = new Uint8Array(canvas.width * canvas.height * 4);
		for (let output = 0; output < 60; output++) raster.draw(pixels, 0.25 + output / 60);
		raster.draw(pixels, 0.02);
		raster.draw(pixels, 0.25);
		const cueHeight = videoBurnInCueBoxHeight(1, stage);
		const expectedBand = (count: number) => Math.min(canvas.height, stage.bottomMarginPx + cueHeight * count);
		assert.deepEqual(bands, [...Array<number>(60).fill(expectedBand(12)), expectedBand(3), expectedBand(12)]);
		assert.deepEqual(labels.slice(-15), [
			'Line 2', 'Line 1', 'Line 0',
			...Array.from({ length: 12 }, (_value, index) => `Line ${11 - index}`),
		]);
		context.diagnostic(`Cue box heights re-read across the rendered caption frames: ${heightVisits}`);
		assert.equal(heightVisits, 0);
	} finally { raster.dispose(); }
});
