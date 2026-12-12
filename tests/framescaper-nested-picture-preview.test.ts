/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { resolveActiveVideoClip, resolveActiveVideoLayers } from '../src/common/editor/video-timeline.js';
import { createDefaultDissolveVideoTransitionV1 } from '../src/common/editor/video-transition-registry.ts';
import { createFramescaperProjectFinishing, type FramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { framescaperProjectForRuntimeConsumersFinishing } from '../src/framescaper/editor-project-finishing-runtime.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperSelectedVisualPreviewSessionFinishing as createSession } from '../src/framescaper/editor-selected-finishing-visual-preview.ts';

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
	const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
	Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement() {
		let sourceId: string;
		return { getContext: () => ({
			drawImage(image: { sourceId: string }) { sourceId = image.sourceId; },
			clearRect() {},
			getImageData(_x: number, _y: number, width: number, height: number) {
				const data = new Uint8ClampedArray(width * height * 4);
				for (let index = 0; index < data.length; index += 4) {
					data[index + (sourceId === 'main-source' ? 1 : sourceId === 'incoming-source' ? 2 : 0)] = 255;
					data[index + 3] = 255;
				}
				return { data };
			},
		}) };
	} } });
	t.after(() => {
		if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
		else Reflect.deleteProperty(globalThis, 'document');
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
	const [outgoing, incoming] = layersAt(middle)[0]!.clips;
	assert.equal(outgoing?.role, 'outgoing');
	assert.equal(incoming?.role, 'incoming');
	assert.equal(session.resolveTransitionWeight(outgoing.clipId, middle), 0.5);
	assert.equal(session.resolveTransitionWeight(incoming.clipId, middle), 0.5);
	await render(middle);
	assert.deepEqual(written, [[188, 0, 188, 255]]);
});
