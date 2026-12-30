/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { resolveVideoBurnInStage, VIDEO_BURN_IN_MINIMUM_FONT_SIZE } from '../src/common/editor/video-caption-burn-in.ts';
import { importVideoCaptionTrackV1 } from '../src/common/editor/video-caption-track-v27.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createFramescaperPlaybackProjectService } from '../src/framescaper/editor-project-playback.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { resolveFramescaperCaptionBurnInStage } from '../src/framescaper/video-caption-delivery.ts';
import { createFramescaperVideoExportStrategy } from '../src/framescaper/video-export-strategy.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

const sampleRate = 48_000;
const canvas = { width: 640, height: 360 };
const range = { startFrame: 0, endFrame: sampleRate * 2 };

function importSubtitles(lineCount: number, windows: readonly string[]) {
	const lines = windows.map((_window, cue) => Array.from({ length: lineCount }, (_value, index) =>
		`Cue ${String(cue + 1)} line ${String(index + 1)}`));
	const subtitles = windows.map((window, index) => `${String(index + 1)}\n${window}\n${lines[index].join('\n')}\n`).join('\n');
	return { lines, ...importVideoCaptionTrackV1(subtitles, {
		format: 'srt', sampleRate, trackId: 'captions', trackName: 'Captions', sequenceId: 'main', language: 'en',
	}) };
}

const overlap = ['00:00:00,000 --> 00:00:01,500', '00:00:00,500 --> 00:00:02,000'];

void test('browser burn-in admits an overlapping subtitle stack only if its lines can be painted', async context => {
	const assetHook = registerHooks({ load(url, options, nextLoad) {
		return url.endsWith('.woff2') ? { format: 'module', source: "export default 'font.woff2';", shortCircuit: true }
			: nextLoad(url, options);
	} });
	context.after(() => { assetHook.deregister(); });
	const { createFramescaperCaptionRaster } = await import('../src/framescaper/video-export-caption-raster.ts');
	const { track, lines } = importSubtitles(10, overlap);
	assert.equal(track.cues.length, 2);
	const baselines: { line: string; y: number }[] = [];
	const surface = { width: 0, height: 0, getContext: () => ({
		putImageData() {}, fillRect() {}, getImageData: () => ({ data: new Uint8ClampedArray(0) }),
		fillText: (line: string, _x: number, y: number) => { baselines.push({ line, y }); },
		measureText: () => ({ width: 40 }),
	}) };
	const globals = {
		document: { fonts: new Set(), createElement: () => surface },
		FontFace: class { load() { return Promise.resolve(this); } },
		ImageData: class {},
	};
	for (const [name, value] of Object.entries(globals)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		context.after(() => {
			restoreTestProperty(globalThis, name, previous);
		});
	}
	const stage = resolveFramescaperCaptionBurnInStage(track, range, canvas, sampleRate);
	const raster = await createFramescaperCaptionRaster(stage, canvas.width, canvas.height, new AbortController().signal);
	try {
		const pixels = new Uint8Array(canvas.width * canvas.height * 4);
		raster.draw(pixels, 0.25);
		assert.deepEqual(baselines.map(({ line }) => line), lines[0]);
		assert.ok(baselines.every(({ y }) => y > 0 && y < surface.height));
		baselines.length = 0;
		raster.draw(pixels, 0.75);
		assert.deepEqual(baselines.map(({ line }) => line), [...lines[1], ...lines[0]]);
		const clipped = baselines.filter(({ y }) => y <= 0 || y >= surface.height);
		assert.deepEqual(clipped, [], `off-canvas caption baselines on a ${String(surface.height)}px surface`);
		assert.equal(stage.fontSizePx, VIDEO_BURN_IN_MINIMUM_FONT_SIZE);
	} finally { raster.dispose(); }
});

void test('caption planning refuses an overlapping stack that exceeds the canvas at the existing font floor', () => {
	const { track } = importSubtitles(10, [...overlap, '00:00:00,750 --> 00:00:02,000']);
	const rate = { num: 25, den: 1 };
	const canonicalProject = createFramescaperProject(PROFILE, {
		id: 'overlapping-captions', primarySequenceId: 'main', sampleRate,
		visualModel: { generatorSources: [{ schemaVersion: 1, kind: 'generator', id: 'solid', name: 'Solid', ...canvas,
			frameRate: rate, frameCount: 50, generator: { kind: 'solid', color: '#000000ff' } }] },
		clips: [{ schemaVersion: 1, kind: 'generator', id: 'picture', sequenceId: 'main', sourceId: 'solid',
			sequenceStartFrame: 0, sequenceFrameCount: 50, sourceInFrame: 0, sourceFrameCount: 50 }],
		tracks: [{ id: 'pictures', type: 'video', clipIds: ['picture'] }],
		sequences: [{ id: 'main', rate, trackIds: ['pictures'] }],
		finishing: { captionTracks: [track] },
	});
	const strategy = createFramescaperVideoExportStrategy(PROFILE);
	const delivery = createFramescaperPlaybackProjectService(PROFILE).projectForVideoRenderedFallbackDelivery(canonicalProject);
	const exportProject = strategy.createExportProject({ canonicalProject, delivery });
	assert.throws(() => strategy.createPlan({ canonicalProject, exportProject, format: 'mp4', range: 'project',
		includeAudio: false, canvas, captions: { trackId: track.id, burnIn: true, mux: false, sidecar: null },
	}), /Overlapping captions.*minimum font size/u);
});

for (const [name, lineCount, windows] of [
	['a short overlapping stack', 3, overlap],
	['long cues that only meet at a boundary', 10, ['00:00:00,000 --> 00:00:01,000', '00:00:01,000 --> 00:00:02,000']],
] as const) void test(`caption planning keeps the exact original style for ${name}`, () => {
	const { track } = importSubtitles(lineCount, windows);
	const legacy = resolveVideoBurnInStage(track.cues.map(({ startFrame, endFrame, text }) => ({
		startFrame, endFrame, title: text,
	})), canvas, sampleRate);
	assert.equal(legacy?.fontSizePx, 16);
	assert.deepEqual(resolveFramescaperCaptionBurnInStage(track, range, canvas, sampleRate), legacy);
});
