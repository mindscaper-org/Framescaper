/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createSetVideoKeyframesCommand } from '../src/common/editor/commands/factories.ts';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { DEFAULT_VIDEO_CLIP_COMPOSITION } from '../src/common/editor/video-clip-composition.ts';
import { normalizeVideoEffectsV2 } from '../src/common/editor/video-effects-v2.ts';
import { normalizeVideoKeyframeCurvesV2 } from '../src/common/editor/video-keyframe-curves-v2.ts';
import { createVideoKeyframeTimeDomain } from '../src/common/editor/video-keyframe-time-domain.ts';
import { resolveActiveVideoClip, resolveActiveVideoLayers } from '../src/common/editor/video-timeline.js';
import { createDefaultDissolveVideoTransitionV1 } from '../src/common/editor/video-transition-registry.ts';
import { createFramescaperProjectFinishing, type FramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { applyFramescaperProjectCommandFinishing } from '../src/framescaper/editor-project-finishing-commands.ts';
import { framescaperProjectForRuntimeConsumersFinishing } from '../src/framescaper/editor-project-finishing-runtime.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperSelectedVisualPreviewSessionFinishing as createSession } from '../src/framescaper/editor-selected-finishing-visual-preview.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

const rate = { num: 25, den: 1 };
const childStart = 48_000;
const canvas = { width: 16, height: 16 };

function timeline({ rootPicture = false, childSolo = false, dissolve = false, clipOpacity = false }: Readonly<{
	rootPicture?: boolean; childSolo?: boolean; dissolve?: boolean; clipOpacity?: boolean;
}> = {}) {
	const pictureIds = rootPicture ? ['main', 'child'] : ['child'];
	const sources = dissolve ? [...pictureIds, 'incoming'] : pictureIds;
	const clips = sources.map(id => ({ id: `${id}-clip`, kind: 'video', sourceId: `${id}-source`, title: id,
		sequenceId: id === 'main' ? 'main' : 'child', sequenceStartFrame: id === 'incoming' ? 11 : 0,
		sequenceFrameCount: id === 'incoming' ? 14 : dissolve && id === 'child' ? 13 : 25,
		sourceInFrame: 0, sourceFrameCount: id === 'incoming' ? 14 : dissolve && id === 'child' ? 13 : 25 }));
	return createFramescaperProjectFinishing(PROFILE, {
		id: 'programme', title: 'Programme', primarySequenceId: 'main',
		sources: sources.map(id => createVideoSource({
			id: `${id}-source`, name: id, storageKey: id, mimeType: 'video/mp4', contentSha256: '12'.repeat(32),
			sampleFrameCount: childStart, sourceFrameCount: 25, frameRate: rate, width: 16, height: 16,
		})),
		clips,
		tracks: pictureIds.map(id => ({ id: `${id}-track`, name: id, type: 'video', solo: childSolo && id === 'child',
			clipIds: clips.filter(({ sequenceId }) => sequenceId === id).map(row => row.id) })),
		sequences: ['main', 'child'].map(id => ({ id, rate, trackIds: pictureIds.includes(id) ? [`${id}-track`] : [] })),
		subsequences: [{ id: 'placed', sequenceId: 'main', sourceSequenceId: 'child', sequenceStartFrame: 25,
			sequenceFrameCount: 25, sourceInFrame: 0, sourceFrameCount: 25 }],
		...(dissolve ? { videoTransitionsByTrackId: { 'child-track': [createDefaultDissolveVideoTransitionV1({
			id: 'child-dissolve', outgoingClipId: 'child-clip', incomingClipId: 'incoming-clip', durationFrames: 2,
		})] } } : {}),
		...(clipOpacity ? { finishing: { visualPresentations: [{ schemaVersion: 1, id: 'child-opacity',
			owner: { kind: 'clip', id: 'child-clip' }, enabled: true, opacity: 0.25, blendMode: 'normal',
			grade: null, processorStackId: null, maskMatteIds: [] }] } } : {}),
	});
}

test('a soloed child picture does not hide the programme picture before the placement', () => {
	const project = timeline({ rootPicture: true, childSolo: true });
	const runtime = framescaperProjectForRuntimeConsumersFinishing(PROFILE, project);
	const beforePlacement = resolveActiveVideoClip(runtime, 0);
	const duringPlacement = resolveActiveVideoClip(runtime, childStart);
	assert.ok(beforePlacement.kind === 'video' && duringPlacement.kind === 'video');
	assert.equal(beforePlacement.sourceId, 'main-source');
	assert.equal(duringPlacement.sourceId, 'child-source');
});

async function openPicture(t: TestContext, project: FramescaperProjectFinishing) {
	const runtime = framescaperProjectForRuntimeConsumersFinishing(PROFILE, project);
	const canvasGlobals = ['document', 'ImageData'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	Object.defineProperty(globalThis, 'ImageData', { configurable: true, value: class {
		constructor(readonly data: Uint8ClampedArray) {}
	} });
	Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement() {
		let drawn: { sourceId?: string; pixels?: Uint8ClampedArray } | undefined;
		const bitmap: { pixels?: Uint8ClampedArray; getContext(): object } = { getContext: () => ({
			drawImage(image: NonNullable<typeof drawn>) { drawn = image; },
			putImageData(image: ImageData) { bitmap.pixels = image.data; },
			clearRect() {},
			getImageData(_x: number, _y: number, width: number, height: number) {
				if (drawn?.pixels) return { data: drawn.pixels };
				const sourceId = drawn?.sourceId;
				const data = new Uint8ClampedArray(width * height * 4);
				for (let index = 0; index < data.length; index += 4) {
					data[index + (sourceId === 'main-source' ? 1 : sourceId === 'incoming-source' ? 2 : 0)] = 255;
					data[index + 3] = 255;
				}
				return { data };
			},
		}) };
		return bitmap;
	} } });
	t.after(() => {
		for (const [key, descriptor] of canvasGlobals) {
			restoreTestProperty(globalThis, key, descriptor);
		}
	});
	const written: number[][] = [];
	const session = await createSession({ profile: PROFILE, project, store: {} as AudioEditorProjectStore,
		...canvas, createOutput: () => ({ drawable: {}, write(pixels) { written.push(Array.from(pixels.subarray(0, 4))); }, dispose() {} }) });
	assert.ok(session?.renderExact);
	t.after(() => session.close?.());
	const layersAt = (sample: number) => resolveActiveVideoLayers(runtime, sample, { renderCanvas: canvas });
	return { session, written, layersAt, async render(sample: number) {
		await session.renderExact!({ timelineSample: sample, mediaLayers: layersAt(sample).map(layer => ({
			...layer, entries: layer.clips.map((entry: Readonly<Record<string, unknown>>) => ({
				...entry, effects: [], intervalProgress: 0, displayWidth: 16, displayHeight: 16,
				video: { drawable: { sourceId: entry.sourceId }, videoWidth: 16, videoHeight: 16, readyState: 4, currentTime: 0 },
			})),
		})) });
	} };
}

test('the finishing preview admits programme picture supplied only by a nested placement', async (t) => {
	const { render, written } = await openPicture(t, timeline());
	await render(0);
	await render(childStart);
	assert.deepEqual(written, [[0, 0, 0, 255], [255, 0, 0, 255]]);
});

test('the finishing session renders primary and nested picture through runtime clip identities', async (t) => {
	const { render, written } = await openPicture(t, timeline({ rootPicture: true }));
	await render(0);
	await render(childStart);
	assert.deepEqual(written, [[0, 255, 0, 255], [255, 0, 0, 255]]);
});

test('a nested camera retains its authored clip-owned opacity', async (t) => {
	const project = timeline({ clipOpacity: true });
	const { render, written } = await openPicture(t, project);
	await render(childStart);
	assert.deepEqual(written, [[137, 0, 0, 255]]);
	assert.deepEqual(project.videoVisualPresentations[0]?.owner, { kind: 'clip', id: 'child-clip' });
});

test('a nested dissolve retains its exact complementary weights on the programme', async (t) => {
	const middle = (25 + 12) * 1_920;
	const { session, layersAt, render, written } = await openPicture(t, timeline({ dissolve: true }));
	const [outgoing, incoming] = layersAt(middle)[0].clips;
	assert.equal(outgoing?.role, 'outgoing');
	assert.equal(incoming?.role, 'incoming');
	assert.equal(session.resolveTransitionWeight(outgoing.clipId, middle), 0.5);
	assert.equal(session.resolveTransitionWeight(incoming.clipId, middle), 0.5);
	await render(middle);
	assert.deepEqual(written, [[188, 0, 188, 255]]);
});

const frameSamples = 1_920;
const sourceWindow = { sequenceStartFrame: 5, sequenceFrameCount: 4, sourceInFrame: 3, sourceFrameCount: 4 };
const sourceEffect = { id: 'child-pixelate', type: 'pixelate', enabled: true, params: { blockSize: 4 } };
const effectKeyframes = { schemaVersion: 1, timeDomain: createVideoKeyframeTimeDomain(4), curves: [{
	target: { kind: 'video-effect', effectId: sourceEffect.id, parameterId: 'blockSize' },
	curve: { anchors: [{ position: { num: 0, den: 1 }, value: 4 }, { position: { num: 4, den: 1 }, value: 8 }], segments: [{ kind: 'hold' }] },
}] };

function croppedPicture({ childKind = 'generator', rootPicture = false, clipOpacity = false, nestedSourceIn = 6,
	adjustment = false, repeated = false, effect = false }: Readonly<{
	childKind?: 'generator' | 'video'; rootPicture?: boolean; clipOpacity?: boolean; nestedSourceIn?: number; adjustment?: boolean;
	repeated?: boolean; effect?: boolean;
}> = {}) {
	const nativePictures = [...(rootPicture ? ['main'] : []), ...(childKind === 'video' ? ['child'] : [])];
	const videoSource = (id: string) => createVideoSource({
		id: `${id}-source`, name: id, storageKey: id, mimeType: 'video/mp4', contentSha256: '12'.repeat(32),
		sampleFrameCount: 16 * frameSamples, sourceFrameCount: 16, frameRate: rate, ...canvas,
	});
	const project = createFramescaperProjectFinishing(PROFILE, {
		id: 'cropped-picture', title: 'Cropped picture', primarySequenceId: 'main',
		sources: nativePictures.map(videoSource),
		visualModel: { generatorSources: childKind === 'video' ? [] : [{
			schemaVersion: 1, kind: 'generator', id: 'child-source', name: 'Solid', ...canvas,
			frameRate: rate, frameCount: 16, generator: { kind: 'solid', color: '#ff0000ff' },
		}], adjustmentLayers: adjustment ? [{ schemaVersion: 1, kind: 'adjustment-layer', id: 'child-adjustment',
			sequenceId: 'child', sequenceStartFrame: 5, sequenceFrameCount: 3, targetTrackIds: ['child-track'], effectIds: effect ? [sourceEffect.id] : [] }] : [] },
		clips: [
			...(rootPicture ? [{ id: 'main-clip', kind: 'video', sourceId: 'main-source', title: 'Main', sequenceId: 'main',
				sequenceStartFrame: 104, sequenceFrameCount: 2, sourceInFrame: 0, sourceFrameCount: 2 }] : []),
			{ id: 'child-clip', sourceId: 'child-source', sequenceId: 'child', ...sourceWindow,
				...(childKind === 'generator' ? { schemaVersion: 1, kind: 'generator' } : { kind: 'video', title: 'Child',
					...(effect ? { videoEffects: [sourceEffect] } : {}) }) },
		],
		tracks: [...(rootPicture ? [{ id: 'main-track', name: 'Main', type: 'video', clipIds: ['main-clip'] }] : []),
			{ id: 'child-track', name: 'Child', type: 'video', clipIds: ['child-clip'] }],
		sequences: [{ id: 'main', rate, trackIds: rootPicture ? ['main-track'] : [] }, { id: 'child', rate, trackIds: ['child-track'] }],
		subsequences: (repeated ? [100, 110] : [100]).map(sequenceStartFrame => ({
			id: `crop-${String(sequenceStartFrame)}`, sequenceId: 'main', sourceSequenceId: 'child', sequenceStartFrame,
			sequenceFrameCount: 4, sourceInFrame: nestedSourceIn, sourceFrameCount: 4,
		})),
		...(clipOpacity || adjustment ? { finishing: { visualPresentations: [{ schemaVersion: 1, id: 'child-opacity',
			owner: adjustment ? { kind: 'adjustment-layer', id: 'child-adjustment' } : { kind: 'clip', id: 'child-clip' },
			enabled: true, opacity: 0.25, blendMode: 'normal',
			grade: null, processorStackId: null, maskMatteIds: [] }] } } : {}),
	});
	if (!effect) return project;
	assert.ok(Array.isArray(project.clips));
	const child = project.clips.find((clip: Readonly<Record<string, unknown>>) => clip.id === 'child-clip');
	assert.ok(child);
	return applyFramescaperProjectCommandFinishing(PROFILE, project,
		createSetVideoKeyframesCommand('child-clip', child.videoKeyframes, effectKeyframes));
}

test('a cropped nested solid is the programme picture even without native video', async (t) => {
	const { render, written } = await openPicture(t, croppedPicture());
	for (const frame of [99, 100, 102, 103]) await render(frame * frameSamples);
	assert.deepEqual(written, [[0, 0, 0, 255], [255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 0, 255]]);
});

test('a cropped solid matches native video placement in a mixed programme', async (t) => {
	const placed: unknown[] = [];
	for (const childKind of ['generator', 'video'] as const) {
		const runtime = framescaperProjectForRuntimeConsumersFinishing(PROFILE, croppedPicture({ childKind, rootPicture: true }));
		assert.ok(Array.isArray(runtime.clips) && Array.isArray(runtime.tracks));
		const clip = runtime.clips.find((candidate: Record<string, unknown>) => candidate.sourceId === 'child-source');
		assert.ok(clip && clip.id !== 'child-clip');
		assert.ok(runtime.tracks.some((track: Record<string, unknown>) => Array.isArray(track.clipIds) && track.clipIds.includes(clip.id)));
		placed.push([clip.sequenceId, clip.sequenceStartFrame, clip.sequenceFrameCount, clip.sourceInFrame, clip.sourceFrameCount]);
	}
	assert.deepEqual(placed, [['main', 100, 3, 4, 3], ['main', 100, 3, 4, 3]]);
	const { render, written } = await openPicture(t, croppedPicture({ rootPicture: true }));
	for (const frame of [100, 102, 103, 104]) await render(frame * frameSamples);
	assert.deepEqual(written, [[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 0, 255], [0, 255, 0, 255]]);
});

test('an exact nested solid retains its clip-owned finishing presentation', async (t) => {
	const project = croppedPicture({ rootPicture: true, clipOpacity: true });
	const { render, written } = await openPicture(t, project);
	await render(100 * frameSamples);
	assert.deepEqual(written, [[137, 0, 0, 255]]);
	assert.deepEqual(project.videoVisualPresentations[0]?.owner, { kind: 'clip', id: 'child-clip' });
});

test('a child picture entirely outside the selected nested crop opens no exact preview session', async () => {
	for (const childKind of ['generator', 'video'] as const) {
		const project = croppedPicture({ childKind, nestedSourceIn: 9 });
		const session = await createSession({ profile: PROFILE, project, store: {} as AudioEditorProjectStore, ...canvas });
		assert.equal(session, null);
	}
});

test('a cropped adjustment layer retains its native-video target and its own presentation', async (t) => {
	const { session, layersAt } = await openPicture(t, croppedPicture({ childKind: 'video', adjustment: true }));
	const within = 100 * frameSamples;
	assert.deepEqual(session.resolve(within).adjustments.map(({ targetTrackIds, opacity }) => ({ targetTrackIds, opacity })),
		[{ targetTrackIds: [layersAt(within)[0].trackId], opacity: 0.25 }]);
	assert.deepEqual(session.resolve(102 * frameSamples).adjustments, []);
});

test('repeating an effected child clip preserves its keyframes and gives each adjustment the local effect', async (t) => {
	const project = croppedPicture({ childKind: 'video', repeated: true, effect: true, adjustment: true });
	const { session } = await openPicture(t, project);
	const runtime = framescaperProjectForRuntimeConsumersFinishing(PROFILE, project);
	assert.ok(Array.isArray(runtime.clips));
	const clips: Readonly<Record<string, unknown>>[] = runtime.clips;
	const ids = clips.map(clip => {
		const effects = normalizeVideoEffectsV2(clip.videoEffects);
		const keyframes = normalizeVideoKeyframeCurvesV2(clip.videoKeyframes, {
			duration: 3, composition: DEFAULT_VIDEO_CLIP_COMPOSITION, videoEffects: effects,
		});
		assert.deepEqual(keyframes.curves[0]?.target, { kind: 'video-effect', effectId: effects[0]?.id, parameterId: 'blockSize' });
		assert.deepEqual(keyframes.timeDomain.viewStart, { num: 1, den: 1 });
		return effects[0]?.id;
	});
	assert.equal(new Set(ids).size, 2);
	for (const [index, frame] of [100, 110].entries()) {
		const adjustment = session.resolve(frame * frameSamples).adjustments[0];
		assert.deepEqual(normalizeVideoEffectsV2(adjustment?.effects).map(({ id }) => id), [ids[index]]);
	}
	assert.ok(Array.isArray(project.clips));
	const authoredClips: Readonly<Record<string, unknown>>[] = project.clips;
	const authoredClip = authoredClips.find(({ id }) => id === 'child-clip');
	assert.ok(authoredClip && 'videoEffects' in authoredClip);
	assert.deepEqual(normalizeVideoEffectsV2(authoredClip.videoEffects).map(({ id }) => id), ['child-pixelate']);
});
