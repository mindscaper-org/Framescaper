/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
	publishFramescaperCaptureCanonicalAsset,
	type FramescaperCaptureCanonicalStore,
} from '../src/common/editor/controller/capture/internal/framescaper-capture-canonical-assets.ts';
import { createFramescaperCaptureDurableSessionCoordinator } from '../src/common/editor/controller/capture/internal/framescaper-capture-durable-session.ts';
import { createFramescaperCaptureAssetStreams } from '../src/common/editor/controller/capture/internal/framescaper-capture-stream-timing.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProjectStore } from '../src/framescaper/editor-project-store.ts';

async function capturePcmFixture(context: TestContext) {
	const store = createFramescaperProjectStore(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, {
		indexedDB: null,
		preferOpfs: false,
	});
	context.after(async () => { await store.clear(); await store.close(); });
	const encodedSpools = store.encodedCaptureSpoolRepository;
	const rawPcmSpools = store.rawPcmSpoolRepository;
	const manifests = store.framescaperCaptureManifestRepository;
	assert.ok(encodedSpools);
	assert.ok(rawPcmSpools);
	assert.ok(manifests);
	const coordinator = createFramescaperCaptureDurableSessionCoordinator({
		encodedSpools,
		rawPcmSpools,
		manifests,
		now: () => 100,
	});
	const session = await coordinator.create({
		sessionId: 'capture-session', generation: 1,
		projectFence: { schemaFamily: 'framescaper' as const, schemaVersion: 1 as const, projectId: 'capture-project', baseRevision: 1, baseSha256: 'ab'.repeat(32) },
		origin: { sequenceId: 'main-sequence', playheadMicroseconds: 0, destination: 'timeline' },
		monotonicOriginMicroseconds: 0,
		streams: [{
			kind: 'raw-pcm', role: 'microphone', required: true,
			streamId: 'microphone-stream', spoolId: 'microphone-spool', sourceId: 'microphone-source',
			sampleRate: 8_000, channelCount: 2, chunkFrames: 4,
		}],
	});
	await session.append({
		kind: 'pcm-audio', sessionId: 'capture-session', streamId: 'microphone-stream',
		role: 'microphone', sequence: 0, presentationTimeUs: 100_000, durationUs: 250,
		receiptTimeMs: 0, droppedBefore: { value: 0, confidence: 'exact' },
		frameCount: 2, sampleRate: 8_000, channelCount: 2,
		samples: Float32Array.of(0.25, -0.25, 0.5, -0.5),
	});
	await session.append({
		kind: 'pcm-audio', sessionId: 'capture-session', streamId: 'microphone-stream',
		role: 'microphone', sequence: 1, presentationTimeUs: 100_625, durationUs: 250,
		receiptTimeMs: 1, droppedBefore: { value: 3, confidence: 'exact' },
		frameCount: 2, sampleRate: 8_000, channelCount: 2,
		samples: Float32Array.of(0.75, -0.75, 1, -1),
	});
	await session.seal();
	const manifest = session.manifest;
	const streamManifest = manifest.streams[0]!;
	const [stream] = createFramescaperCaptureAssetStreams(manifest, [], 48_000);
	assert.ok(stream);

	const options = {
		store: canonicalStore(store),
		encodedSpools,
		rawPcmSpools,
		probeVideo: () => { throw new Error('PCM publication cannot probe video.'); },
	};
	return { store, options, manifest, streamManifest, stream };
}

test('canonical PCM publication materializes an exact internal hole without shifting captured samples', async (context) => {
	const { store, options, manifest, streamManifest, stream } = await capturePcmFixture(context);
	const publication = await publishFramescaperCaptureCanonicalAsset(
		options, manifest, streamManifest, stream, 48_000, null, 'publish',
	);

	assert.equal(stream.startOffsetFrames, 4_800);
	assert.equal(stream.presentationEndOffsetFrames, 4_842);
	assert.equal(stream.exactPresentationRange, '100000:100875');
	assert.equal(publication.timelineDurationFrames, 42);
	assert.equal(publication.source.frameCount, 7);
	assert.equal((await store.getSourceMetadata('microphone-source'))?.frameCount, 7);
	const channels: number[][] = [[], []];
	const chunkFrames: number[] = [];
	for await (const chunk of store.readSourceChunks('microphone-source')) {
		chunkFrames.push(chunk.channels[0]!.length);
		for (let channel = 0; channel < channels.length; channel += 1) {
			channels[channel]!.push(...chunk.channels[channel]!);
		}
	}
	assert.deepEqual(chunkFrames, [4, 3], 'only the last stored PCM chunk may be short');
	assert.deepEqual(channels, [
		[0.25, 0.5, 0, 0, 0, 0.75, 1],
		[-0.25, -0.5, 0, 0, 0, -0.75, -1],
	]);
});

test('PCM cancellation during inspection closes its chunk reader without opening a source writer', async (context) => {
	const { store, options, manifest, streamManifest, stream } = await capturePcmFixture(context);
	const controller = new AbortController();
	const cancelled = new DOMException('Capture save was cancelled', 'AbortError');
	let chunksRead = 0;
	let readerClosed = false;
	const rawPcmSpools = {
		load: options.rawPcmSpools.load.bind(options.rawPcmSpools),
		async *chunks(spool: Parameters<typeof options.rawPcmSpools.chunks>[0]) {
			try {
				for await (const chunk of options.rawPcmSpools.chunks(spool)) {
					chunksRead += 1;
					controller.abort(cancelled);
					yield chunk;
				}
			} finally { readerClosed = true; }
		},
	};
	await assert.rejects(publishFramescaperCaptureCanonicalAsset({
		...options,
		rawPcmSpools,
		store: { ...options.store, beginSourceWrite() { assert.fail('an aborted scan must not start a source writer'); } },
	}, manifest, streamManifest, stream, 48_000, controller.signal, 'publish'), cancelled);
	assert.equal(chunksRead, 1);
	assert.equal(readerClosed, true);
	assert.equal(await store.getSourceMetadata('microphone-source'), null);
});

function canonicalStore(store: AudioEditorProjectStore): FramescaperCaptureCanonicalStore {
	return {
		getSourceMetadata: store.getSourceMetadata.bind(store),
		beginSourceWrite: store.beginSourceWrite.bind(store),
		discardSourceIfCurrent: store.discardSourceIfCurrent.bind(store),
		getMediaAssetMetadata: store.getMediaAssetMetadata.bind(store),
		beginMediaAssetWrite: store.beginMediaAssetWrite.bind(store),
		async loadMediaAsset(sourceId, options) {
			const loaded = await store.loadMediaAsset(sourceId, options);
			if (!loaded) return null;
			return loaded instanceof Blob
				? loaded
				: new Blob([await loaded.arrayBuffer()], { type: loaded.type });
		},
	};
}
