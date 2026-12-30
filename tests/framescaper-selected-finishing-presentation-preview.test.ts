/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { digestMediaContent } from '../src/common/media/content-digest.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { shouldRenderExactProductVideoPreview } from '../src/common/editor/ui/workspace/video-preview-exact-render-policy.ts';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE as PROFILE,
	FRAMESCAPER_TIMELINE_IMAGE_PROJECT_RUNTIME_PROFILE as IMAGE_PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { createFramescaperProjectTimelineImage } from '../src/framescaper/editor-project-timeline-image.ts';
import { applyFramescaperProjectCommandTimelineImage } from '../src/framescaper/editor-project-timeline-image-commands.ts';
import { createFramescaperSelectedVisualPreviewSessionFinishing as createSession } from '../src/framescaper/editor-selected-finishing-visual-preview.ts';
import { createFramescaperSelectedVisualPreviewSessionTimelineImage as createImageSession } from '../src/framescaper/editor-selected-timeline-image-image-preview.ts';
import { assetStore, imageClip, imageFixture } from './helpers/framescaper-timeline-image-preview-fixture.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

type Data = Readonly<Record<string, unknown>>;

function useDom(context: TestContext, still?: Readonly<{
	width: number; height: number; pixels: Uint8ClampedArray; close: () => void;
}>): readonly Uint8ClampedArray[] {
	const root = globalThis as Record<string, unknown>;
	const painted: Uint8ClampedArray[] = [];
	const definitions = {
		document: { createElement: () => ({ getContext: () => ({
			putImageData(image: Readonly<{ pixels: Uint8ClampedArray }>) { painted.push(image.pixels.slice()); }, clearRect() {},
			drawImage() {}, getImageData() { return { data: still?.pixels.slice() }; },
		}) }) },
		ImageData: class { constructor(readonly pixels: Uint8ClampedArray, readonly width: number, readonly height: number) {} },
		...(still ? { createImageBitmap: async () => ({ width: still.width, height: still.height, close: still.close }) } : {}),
	};
	for (const [key, value] of Object.entries(definitions)) {
		const previous = Object.getOwnPropertyDescriptor(root, key);
		Object.defineProperty(root, key, { configurable: true, writable: true, value });
		context.after(() => {
			restoreTestProperty(root, key, previous);
		});
	}
	return painted;
}

function store(): never {
	return { loadMediaAsset: async () => null, loadSource: async () => null } as never;
}

function generatorSource(overrides: Data = {}): Data {
	return {
		schemaVersion: 1, kind: 'generator', id: 'generator-source', name: 'Solid',
		width: 8, height: 4, frameRate: { num: 10, den: 1 }, frameCount: 10,
		generator: { kind: 'solid', color: '#404040ff' }, ...overrides,
	};
}

function generatorClip(overrides: Data): Data {
	return {
		schemaVersion: 1, kind: 'generator', sequenceId: 'main-sequence', sequenceStartFrame: 0,
		sequenceFrameCount: 10, sourceInFrame: 0, sourceFrameCount: 10, ...overrides,
	};
}

function presentation(overrides: Data): Data {
	return {
		schemaVersion: 1, id: 'presentation-1', owner: { kind: 'generator', id: 'generator-source' },
		enabled: true, opacity: 1, blendMode: 'normal', grade: null, processorStackId: null, maskMatteIds: [],
		...overrides,
	};
}

function solidProgrammeOptions(finishing: Data, overlays: readonly Data[] = [], maskMattes: readonly Data[] = []) {
	const sources = [generatorSource({ width: 8, height: 4, generator: { kind: 'solid', color: '#404040ff' } }), ...overlays];
	const tracks = sources.map((source, index) => ({
		id: `picture-${String(index)}`, type: 'video', name: String(source.id), clipIds: [`solid-${String(index)}`],
	}));
	return {
		id: 'solid-programme', primarySequenceId: 'main-sequence',
		sequences: [{ id: 'main-sequence', rate: { num: 10, den: 1 }, trackIds: tracks.map(({ id }) => id) }],
		tracks, clips: sources.map((source, index) => generatorClip({ id: `solid-${String(index)}`, sourceId: source.id })),
		visualModel: { stillSources: [], generatorSources: sources, adjustmentLayers: [], presets: [], maskMattes, freezeFallbacks: [] },
		finishing: { colorContexts: [{ schemaVersion: 1, sequenceId: 'main-sequence', workingSpace: 'linear-rec709-d65',
			outputSpace: 'srgb', alphaMode: 'straight-authored-premultiplied-working', toneMapping: 'none' }], ...finishing },
	};
}

test('exact Programme Preview paints the export background through the contain bars', async (t) => {
	useDom(t);
	const options = solidProgrammeOptions({});
	const square = generatorSource({ width: 2, height: 2, generator: { kind: 'solid', color: '#00ff00ff' } });
	const project = createFramescaperProjectFinishing(PROFILE, {
		...options, visualModel: { ...options.visualModel, generatorSources: [square] },
	} as never);
	for (const [backgroundColor, alpha] of [['#0000ff', 255], ['#0000ff80', 128]] as const) {
		let row: number[] = [];
		const session = await createSession({ profile: PROFILE, project, store: store(), width: 4, height: 2,
			fit: 'contain', backgroundColor,
			createOutput: () => ({ drawable: {}, write: pixels => { row = [...pixels.subarray(0, 16)]; }, dispose() {} }),
		});
		assert.ok(session?.renderExact);
		t.after(() => session.close?.());
		const result = await session.renderExact({ timelineSample: 0, mediaLayers: [] });
		assert.equal(result.includesOutputBackground, true);
		assert.deepEqual(row, [0, 0, 255, alpha, 0, 255, 0, 255, 0, 255, 0, 255, 0, 0, 255, alpha]);
	}
});

test('a valid additive finishing presentation uses its exact blend over another solid', async (t) => {
	useDom(t);
	const options = solidProgrammeOptions({ visualPresentations: [presentation({ blendMode: 'add' })] }, [
		generatorSource({ id: 'background', width: 8, height: 4, generator: { kind: 'solid', color: '#404040ff' } }),
	]);
	const project = createFramescaperProjectFinishing(PROFILE, options as never);
	const frames: Uint8Array[] = [];
	const session = await createSession({ profile: PROFILE, project, store: store(), width: 8, height: 4,
		createOutput: () => ({ drawable: {}, write: pixels => { frames.push(pixels.slice()); }, dispose() {} }),
	});
	assert.ok(session);
	t.after(() => session.close?.());
	assert.equal(shouldRenderExactProductVideoPreview(session, 'playing', session.resolve(0)), true);
	await session.renderExact?.({ timelineSample: 0, mediaLayers: [] });
	const decoded = ((64 / 255 + 0.055) / 1.055) ** 2.4;
	const expected = Math.round((1.055 * (decoded * 2) ** (1 / 2.4) - 0.055) * 255);
	assert.deepEqual(frames[0], Uint8Array.from({ length: 8 * 4 * 4 }, (_, index) => index % 4 === 3 ? 255 : expected));
});

test('a placed solid with an authored luminance mask opens the exact programme preview', async (t) => {
	useDom(t);
	const graph = { schemaVersion: 1, id: 'dark-plate', kind: 'mask', inputs: [], outputNodeId: 'range',
		nodes: [{ id: 'range', kind: 'luminance-range', lower: 0.2, upper: 0.4, falloff: 0 }] };
	const options = solidProgrammeOptions({ visualPresentations: [presentation({ maskMatteIds: [graph.id] })] }, [], [graph]);
	const project = createFramescaperProjectFinishing(PROFILE, options as never);
	const frames: Uint8Array[] = [];
	const session = await createSession({ profile: PROFILE, project, store: store(), width: 8, height: 4,
		createOutput: () => ({ drawable: {}, write: pixels => { frames.push(pixels.slice()); }, dispose() {} }),
	});
	assert.ok(session);
	t.after(() => session.close?.());
	assert.equal(shouldRenderExactProductVideoPreview(session, 'playing', session.resolve(0)), true);
	await session.renderExact?.({ timelineSample: 0, mediaLayers: [] });
	assert.deepEqual(frames[0], Uint8Array.from({ length: 8 * 4 * 4 }, (_, index) => index % 4 === 3 ? 255 : 0));
});

for (const withImage of [false, true]) test(`the TimelineImage programme keeps exact additive playback ${withImage ? 'with a packed still' : 'without images'}`, async (t) => {
	const painted = useDom(t);
	const options = solidProgrammeOptions({ visualPresentations: [presentation({ blendMode: 'add' })] });
	const plate = imageFixture('rear-image', 8, 4, 1);
	const sourceClip = imageClip('rear-clip', plate.source.id, { sequenceFrameCount: 10 });
	const tracks = [...options.tracks, { id: 'rear-track', type: 'video', name: 'Rear plate', clipIds: [] }];
	const base = createFramescaperProjectTimelineImage(IMAGE_PROFILE, (withImage ? {
		...options, tracks,
		sequences: options.sequences.map(sequence => ({ ...sequence, trackIds: tracks.map(({ id }) => id) })),
	} : options) as never);
	const project = withImage ? applyFramescaperProjectCommandTimelineImage(IMAGE_PROFILE, base, {
		type: 'batch', commands: [
			{ type: 'image-source/set', sourceId: plate.source.id, expectedSource: null, source: plate.source },
			{ type: 'image-clip/set', clipId: sourceClip.id, expectedClip: null, expectedPlacement: null,
				clip: sourceClip, placement: { scope: 'timeline', trackId: 'rear-track' } },
		],
	}) : base;
	const session = await createImageSession({ profile: IMAGE_PROFILE, project, store: assetStore([plate]), width: 8, height: 4 });
	assert.ok(session?.renderExact);
	t.after(() => session.close?.());
	assert.equal(shouldRenderExactProductVideoPreview(session, 'playing', session.resolve(0)), true);
	await session.renderExact({ timelineSample: 0, mediaLayers: [] });
	const decode = (byte: number) => {
		const sample = byte / 255;
		return sample <= 0.04045 ? sample / 12.92 : ((sample + 0.055) / 1.055) ** 2.4;
	};
	assert.deepEqual(painted.at(-1), Uint8ClampedArray.from({ length: 8 * 4 * 4 }, (_, index) => {
		if (index % 4 === 3) return 255;
		const summed = decode(64) + (withImage ? decode(37 + index) : 0);
		return Math.round((1.055 * Math.min(1, summed) ** (1 / 2.4) - 0.055) * 255);
	}));
});

test('programme preview authenticates and decodes a still once across six reused occurrences', async (t) => {
	const width = 8, height = 4;
	const pixels = Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => [3, 71, 219, 255][index % 4]);
	let bitmapCloses = 0, assetReads = 0;
	const painted = useDom(t, { width, height, pixels, close() { bitmapCloses++; } });
	const body = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
	const source = { schemaVersion: 1, kind: 'still', id: 'still-source', name: 'Plate', width, height, hasAlpha: false,
		mimeType: 'image/png', storageKey: 'still-storage', contentSha256: await digestMediaContent(body) };
	const clips = Array.from({ length: 6 }, (_, index) => ({
		schemaVersion: 1, kind: 'still', id: `repeat-${String(index)}`,
		sourceId: source.id, sequenceId: 'main-sequence', sequenceStartFrame: index * 2, sequenceFrameCount: 2,
	}));
	const project = createFramescaperProjectFinishing(PROFILE, { id: 'repeated-still', primarySequenceId: 'main-sequence',
		sequences: [{ id: 'main-sequence', rate: { num: 10, den: 1 }, trackIds: ['stills'] }],
		tracks: [{ id: 'stills', type: 'video', name: 'Stills', clipIds: clips.map(({ id }) => id) }],
		clips, visualModel: { stillSources: [source], generatorSources: [], adjustmentLayers: [], presets: [], maskMattes: [], freezeFallbacks: [] },
	} as never);
	const stillStore = {
		loadMediaAsset: async () => { assetReads++; return body; },
		decodeStillAsset: async () => ({ width, height, pixels: new Uint8Array(pixels) }),
	} as unknown as AudioEditorProjectStore;
	const session = await createSession({ profile: PROFILE, project, width, height, store: stillStore });
	assert.ok(session);
	t.after(() => session.close?.());
	const draws = clips.map(({ sequenceStartFrame }) => {
		const entry = session.resolve(sequenceStartFrame * 4_800).layers[0].entries[0];
		return (entry.video as Readonly<{ drawable: unknown }>).drawable;
	});
	assert.equal(new Set(draws).size, clips.length);
	assert.equal(painted.length, clips.length);
	for (const image of painted) assert.deepEqual(image, pixels);
	assert.equal(bitmapCloses, 1);
	assert.equal(assetReads, 2, 'one shared drawable read plus one read by exact rendering');
});
