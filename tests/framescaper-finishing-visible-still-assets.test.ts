/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { createFramescaperSelectedVisualPreviewSessionFinishing } from '../src/framescaper/editor-selected-finishing-visual-preview.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

function timeline(visibility: 'visible' | 'hidden' | 'unsoloed') {
	const rate = { num: 30, den: 1 };
	return createFramescaperProjectFinishing(PROFILE, {
		id: 'stills', title: 'Visible programme',
		visualModel: {
			generatorSources: [{ schemaVersion: 1, kind: 'generator', id: 'solid', name: 'Visible red',
				width: 2, height: 2, frameRate: rate, frameCount: 2, generator: { kind: 'solid', color: '#ff0000ff' } }],
			stillSources: [{ schemaVersion: 1, kind: 'still', id: 'offline', name: 'Offline still',
				mimeType: 'image/png', storageKey: 'offline-body', contentSha256: '12'.repeat(32),
				width: 2, height: 2, hasAlpha: false }],
		},
		clips: [{ schemaVersion: 1, kind: 'generator', id: 'solid-clip', sourceId: 'solid', sequenceId: 'main',
			sequenceStartFrame: 0, sequenceFrameCount: 2, sourceInFrame: 0, sourceFrameCount: 2 },
		{ schemaVersion: 1, kind: 'still', id: 'still-clip', sourceId: 'offline', sequenceId: 'main',
			sequenceStartFrame: 0, sequenceFrameCount: 2 }],
		tracks: [createVideoTrack({ id: 'plate', clipIds: ['still-clip'], hidden: visibility === 'hidden' }),
			createVideoTrack({ id: 'colour', clipIds: ['solid-clip'], solo: visibility === 'unsoloed' })],
		sequences: [{ id: 'main', rate, trackIds: ['plate', 'colour'] }], primarySequenceId: 'main',
	});
}

function browserSurfaces(t: TestContext) {
	const previous = ['document', 'ImageData', 'createImageBitmap'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({
		width: 0, height: 0, getContext: () => ({ putImageData() {}, clearRect() {} }),
	}) } });
	Object.defineProperty(globalThis, 'ImageData', { configurable: true, value: class {
		constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
	} });
	Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: () => assert.fail('offline media cannot be decoded') });
	t.after(() => {
		for (const [key, descriptor] of previous) {
			restoreTestProperty(globalThis, key, descriptor);
		}
	});
}

for (const visibility of ['hidden', 'unsoloed'] as const) test(`an offline ${visibility} still does not block the exact programme preview`, async t => {
	browserSurfaces(t);
	const reads: string[] = [];
	let output: Uint8Array | undefined;
	const session = await createFramescaperSelectedVisualPreviewSessionFinishing({
		profile: PROFILE, project: timeline(visibility), width: 2, height: 2,
		store: { loadMediaAsset(key: string) { reads.push(key); return Promise.resolve(null); } } as never,
		createOutput: () => ({ drawable: {}, write(pixels) { output = pixels.slice(); }, dispose() {} }),
	});
	assert.ok(session?.renderExact && session.close);
	try {
		await session.renderExact({ timelineSample: 0, mediaLayers: [] });
		assert.deepEqual(output, Uint8Array.from([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]));
		assert.deepEqual(reads, []);
	} finally { await session.close(); }
});

test('a visible offline still remains required for finishing preview', async t => {
	browserSurfaces(t);
	const reads: string[] = [];
	await assert.rejects(createFramescaperSelectedVisualPreviewSessionFinishing({
		profile: PROFILE, project: timeline('visible'), width: 2, height: 2,
		store: { loadMediaAsset(key: string) { reads.push(key); return Promise.resolve(null); } } as never,
	}), /still offline-body is unavailable/u);
	assert.deepEqual(reads, ['offline-body']);
});
