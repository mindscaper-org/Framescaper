/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { createVideoTimingAssetPublication, isVideoTimingIndexVerifiedForReference, validateVideoTimingAssetBytes } from '../src/common/editor/video-timing-asset.ts';
import { acquireVideoTimingIndex, registeredVideoTimingIndex, unregisterVideoTimingIndex } from '../src/common/editor/video-source-time.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createFramescaperPlaybackProjectService } from '../src/framescaper/editor-project-playback.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

function exactCamera(id: string, digestDigit: string, middleTick: bigint) {
	const contentSha256 = digestDigit.repeat(64);
	const timing = createVideoTimingAssetPublication(contentSha256, {
		timescale: 1_000, presentationTicks: [0n, middleTick, 80n], finalFrameDurationTicks: 40n,
	});
	const rate = { num: 25, den: 1 };
	return { timing, source: createVideoSource({
		id, name: id, storageKey: id, mimeType: 'video/mp4', contentSha256,
		sampleFrameCount: 5_760, sourceFrameCount: 3, frameRate: rate, width: 320, height: 180,
		timingAsset: timing.reference, timingDecision: { mode: 'exact', rate },
	}) };
}

function fixture(secondMiddleTick = 42n) {
	const first = exactCamera('camera-a', 'a', 39n);
	const second = exactCamera('camera-b', 'b', secondMiddleTick);
	const project = createFramescaperProject(PROFILE, {
		id: 'programme', title: 'Programme', sources: [first.source, second.source],
		clips: [{ kind: 'video', id: 'take', sourceId: first.source.id, sequenceId: 'main', title: 'Programme',
			sequenceStartFrame: 0, sequenceFrameCount: 2, sourceInFrame: 0, sourceFrameCount: 2 }],
		tracks: [{ type: 'video', id: 'picture', name: 'Picture', clipIds: ['take'] }],
		sequences: [{ id: 'main', name: 'Main', rate: { num: 25, den: 1 }, trackIds: ['picture'] }],
		primarySequenceId: 'main',
		multicameraGroups: [{ id: 'group', projectId: 'programme', sequenceId: 'main', outputClipId: 'take',
			activeMemberId: 'a', members: [
				{ id: 'a', groupId: 'group', sourceId: first.source.id, syncOffsetSamples: 0 },
				{ id: 'b', groupId: 'group', sourceId: second.source.id, syncOffsetSamples: 0 },
			] }],
	});
	return { project, first, second };
}

for (const failure of ['missing', 'cancelled'] as const) {
	test(`multicamera timing leaves existing playback alone when a later camera read is ${failure}`, async () => {
		const { project, first, second } = fixture();
		const controller = new AbortController();
		const firstIndex = validateVideoTimingAssetBytes(first.timing.reference, first.timing.bytes);
		const previous = acquireVideoTimingIndex(first.source, firstIndex);
		const readKeys: string[] = [];
		const playback = createFramescaperPlaybackProjectService(PROFILE, { timingStore: {
			async loadMediaAsset(key: string) {
				readKeys.push(key);
				if (key === first.timing.reference.storageKey) return new Blob([Uint8Array.from(first.timing.bytes)]);
				if (failure === 'cancelled') controller.abort();
				return null;
			},
		} });
		const prepare = playback.prepareProjectForActivation;
		assert.ok(prepare);
		try {
			await assert.rejects(async () => prepare(project, { signal: controller.signal }),
				failure === 'cancelled' ? { name: 'AbortError' } : /camera-b timing asset is missing/u);
			assert.deepEqual(readKeys, [first.timing.reference.storageKey, second.timing.reference.storageKey]);
			assert.equal(registeredVideoTimingIndex(first.source), firstIndex);
			assert.equal(registeredVideoTimingIndex(second.source), undefined);
			assert.equal(previous.release(), true);
		} finally {
			previous.release();
			unregisterVideoTimingIndex(first.source);
			unregisterVideoTimingIndex(second.source);
		}
	});
}

test('multicamera activation timing is released without retiring the live visual', async (context) => {
	const { project, first, second } = fixture();
	const priorIndex = validateVideoTimingAssetBytes(first.timing.reference, first.timing.bytes);
	const prior = acquireVideoTimingIndex(first.source, priorIndex);
	context.after(() => {
		prior.release();
		unregisterVideoTimingIndex(first.source);
		unregisterVideoTimingIndex(second.source);
	});
	const bodies = new Map([first, second].map(({ timing }) => [
		timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]),
	]));
	const playback = createFramescaperPlaybackProjectService(PROFILE, { timingStore: {
		loadMediaAsset: async (key: string) => bodies.get(key) ?? null,
	} });
	const prepare = playback.prepareProjectForActivation;
	assert.ok(prepare);
	const preparation = await prepare(project);
	assert.ok(preparation);
	assert.notEqual(registeredVideoTimingIndex(first.source), priorIndex);
	assert.ok(registeredVideoTimingIndex(second.source));
	const visualIndex = validateVideoTimingAssetBytes(first.timing.reference, first.timing.bytes);
	const visual = acquireVideoTimingIndex(first.source, visualIndex);
	context.after(() => { visual.release(); });
	preparation.release();
	preparation.release();
	assert.equal(registeredVideoTimingIndex(first.source), visualIndex);
	assert.equal(registeredVideoTimingIndex(second.source), undefined);
	visual.release();
	assert.equal(registeredVideoTimingIndex(first.source), priorIndex);
});

test('multicamera activation reads a shared timing asset once and verifies both source bindings', async (context) => {
	const { project, first, second } = fixture(39n);
	const reference = first.timing.reference;
	assert.equal(reference.storageKey, second.timing.reference.storageKey);
	assert.notEqual(reference.sourceSha256, second.timing.reference.sourceSha256);
	const body = new Blob([Uint8Array.from(first.timing.bytes)]);
	const reads: string[] = [];
	const playback = createFramescaperPlaybackProjectService(PROFILE, { timingStore: {
		async loadMediaAsset(key: string) {
			reads.push(key);
			return key === reference.storageKey ? body : null;
		},
	} });
	const prepare = playback.prepareProjectForActivation;
	assert.ok(prepare);
	const preparation = await prepare(project);
	context.after(() => preparation?.release());
	assert.ok(isVideoTimingIndexVerifiedForReference(registeredVideoTimingIndex(first.source), reference));
	assert.ok(isVideoTimingIndexVerifiedForReference(registeredVideoTimingIndex(second.source), second.timing.reference));
	assert.deepEqual(reads, [reference.storageKey]);
});
