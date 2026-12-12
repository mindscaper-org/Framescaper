/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { resolveActiveVideoClip, resolveActiveVideoLayers } from '../src/common/editor/video-timeline.js';
import { createFramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { framescaperProjectForRuntimeConsumersFinishing } from '../src/framescaper/editor-project-finishing-runtime.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperSelectedVisualPreviewSessionFinishing as createSession } from '../src/framescaper/editor-selected-finishing-visual-preview.ts';

const rate = { num: 25, den: 1 };
const childStart = 48_000;

function timeline({ rootPicture, childSolo }: Readonly<{ rootPicture: boolean; childSolo: boolean }>) {
	const pictureIds = rootPicture ? ['main', 'child'] : ['child'];
	return createFramescaperProjectFinishing(PROFILE, {
		id: 'programme', title: 'Programme', primarySequenceId: 'main',
		sources: pictureIds.map(id => createVideoSource({
			id: `${id}-source`, name: id, storageKey: id, mimeType: 'video/mp4', contentSha256: '12'.repeat(32),
			sampleFrameCount: childStart, sourceFrameCount: 25, frameRate: rate, width: 16, height: 16,
		})),
		clips: pictureIds.map(id => ({ id: `${id}-clip`, kind: 'video', sourceId: `${id}-source`, title: id, sequenceId: id,
			sequenceStartFrame: 0, sequenceFrameCount: 25, sourceInFrame: 0, sourceFrameCount: 25 })),
		tracks: pictureIds.map(id => ({ id: `${id}-track`, name: id, type: 'video', solo: childSolo && id === 'child',
			clipIds: [`${id}-clip`] })),
		sequences: ['main', 'child'].map(id => ({ id, rate, trackIds: pictureIds.includes(id) ? [`${id}-track`] : [] })),
		subsequences: [{ id: 'placed', sequenceId: 'main', sourceSequenceId: 'child', sequenceStartFrame: 25,
			sequenceFrameCount: 25, sourceInFrame: 0, sourceFrameCount: 25 }],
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

test('the finishing preview admits programme picture supplied only by a nested placement', async (t) => {
	const project = timeline({ rootPicture: false, childSolo: false });
	const runtime = framescaperProjectForRuntimeConsumersFinishing(PROFILE, project);
	const canvas = { width: 16, height: 16 };
	const [layer] = resolveActiveVideoLayers(runtime, childStart, { renderCanvas: canvas });
	const [entry] = layer!.clips;
	assert.equal(entry?.sourceId, 'child-source');
	const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
	Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => ({
		drawImage() {}, clearRect() {}, getImageData(_x: number, _y: number, width: number, height: number) {
			const data = new Uint8ClampedArray(width * height * 4);
			for (let index = 0; index < data.length; index += 4) { data[index] = 255; data[index + 3] = 255; }
			return { data };
		},
	}) }) } });
	t.after(() => {
		if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
		else Reflect.deleteProperty(globalThis, 'document');
	});
	const written: number[][] = [];
	const session = await createSession({ profile: PROFILE, project, store: {} as AudioEditorProjectStore,
		...canvas, createOutput: () => ({ drawable: {}, write(pixels) { written.push(Array.from(pixels.subarray(0, 4))); }, dispose() {} }) });
	assert.ok(session?.renderExact);
	t.after(() => session.close?.());
	await session.renderExact({ timelineSample: 0, mediaLayers: [] });
	await session.renderExact({ timelineSample: childStart, mediaLayers: [{ ...layer, entries: [{
		...entry, effects: [], intervalProgress: 0, displayWidth: 16, displayHeight: 16,
		video: { drawable: {}, videoWidth: 16, videoHeight: 16, readyState: 4, currentTime: 0 },
	}] }] });
	assert.deepEqual(written, [[0, 0, 0, 255], [255, 0, 0, 255]]);
});
