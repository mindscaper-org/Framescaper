/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
	publishFramescaperCaptureCanonicalAsset,
	type FramescaperCaptureCanonicalStore,
} from '../src/common/editor/controller/capture/internal/framescaper-capture-canonical-assets.ts';
import { createFramescaperCaptureCanonicalPublicationService } from '../src/common/editor/controller/capture/internal/framescaper-capture-canonical-publication.ts';
import { createFramescaperCaptureDurableSessionCoordinator } from '../src/common/editor/controller/capture/internal/framescaper-capture-durable-session.ts';
import {
	createFramescaperCaptureProjectPublicationPort, framescaperCaptureProjectFence,
} from '../src/common/editor/controller/capture/internal/framescaper-capture-project-publication-port.ts';
import { createFramescaperCaptureAssetStreams } from '../src/common/editor/controller/capture/internal/framescaper-capture-stream-timing.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { createFramescaperProjectHistory, executeFramescaperProjectCommand } from '../src/framescaper/editor-project-history.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProjectStore } from '../src/framescaper/editor-project-store.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';

const PROFILE = FRAMESCAPER_PROJECT_RUNTIME_PROFILE;

async function capturePcmFixture(context: TestContext) {
	const store = createFramescaperProjectStore(PROFILE, {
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
	const base = createFramescaperProject(PROFILE, {
		id: 'capture-project', title: 'Capture clock', now: '2026-08-20T12:00:00.000Z',
		sequences: [{ id: 'main-sequence', rate: { num: 30, den: 1 } }], primarySequenceId: 'main-sequence',
	});
	const coordinator = createFramescaperCaptureDurableSessionCoordinator({
		encodedSpools,
		rawPcmSpools,
		manifests,
		now: () => 100,
	});
	const session = await coordinator.create({
		sessionId: 'capture-session', generation: 1,
		projectFence: framescaperCaptureProjectFence(base),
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
	return { store, options, manifest, streamManifest, stream, base, manifests };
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

for (const provenance of ['recovered', 'import-as-is'] as const) {
	test(`an already saved take settles through ${provenance} after the live commit acknowledgement was lost`, async (context) => {
		const { store, options, base, manifest, manifests, stream } = await capturePcmFixture(context);
		assert.ok(await store.createProjectIfAbsent(base));
		let history = createFramescaperProjectHistory(PROFILE, base);
		let writes = 0;
		const acknowledgementFailure = new Error('Project save acknowledgement was lost');
		const failures: unknown[] = [];
		const port = createFramescaperCaptureProjectPublicationPort({
			projects: {
				async load(id, loadOptions) {
					const project = await store.loadProject(id, loadOptions);
					return project === null ? null : createFramescaperProjectHistory(PROFILE, project).present;
				},
				async saveIfCurrent(expected, project) {
					writes += 1;
					assert.ok(await store.saveProjectIfCurrent(expected, project));
					throw acknowledgementFailure;
				},
			},
			session: {
				captureProjectHistory: () => ({ history, token: 1 }),
				beginProjectActivation: () => ({ token: 2, release: () => true }),
				installCommittedProjectHistory(_id, next) { history = next; },
				getProjectHistory: () => history,
				markProjectSaved: () => undefined,
			},
			projectRuntime: {
				createHistory: project => createFramescaperProjectHistory(PROFILE, project),
				executeCommand: (current, command, commandOptions) => executeFramescaperProjectCommand(PROFILE, current, command, commandOptions),
			},
			assertProjectWritable() {},
			acquireProjectWriteAuthority: () => ({ writeFence: 'test-write-owner', assertCurrent() {}, async release() {} }),
			isActiveProject: () => false, setActiveProject() {}, setActiveHistory() {}, synchronizeProject() {},
		});
		const createPublisher = () => createFramescaperCaptureCanonicalPublicationService({
			...options, manifests, ...port,
			recordRetryableRecovery(record) { failures.push(record.error); },
		});
		const geometry = {
			recordStartFrame: 0, projectSampleRate: 48_000, trackInsertionIndex: 0,
			sequence: { id: 'main-sequence', rate: { num: 30, den: 1 } },
		};
		const liveMetrics = {
			confidence: 'exact' as const, droppedUnits: 3,
			maximumAbsoluteDriftMicroseconds: 1_000, finalDriftMicroseconds: -500,
		};
		const ids = () => { let next = 0; return (prefix: string) => `${prefix}-${++next}`; };
		await assert.rejects(createPublisher().publish({
			...geometry, manifest, recoveryProvenance: 'live',
			streams: [{ ...stream, metrics: liveMetrics }], createId: ids(),
		}), { cause: acknowledgementFailure });
		const saved = await store.loadProject(base.id);
		assert.ok(saved);
		assert.equal(saved.revision, base.revision + 1);
		const interrupted = await manifests.load(base.id, manifest.sessionId);
		assert.ok(interrupted);
		assert.equal(interrupted.state, 'finalizing');
		const retry = () => createPublisher().publish({
			...geometry, manifest: interrupted, recoveryProvenance: provenance,
			streams: createFramescaperCaptureAssetStreams(interrupted, [], geometry.projectSampleRate), createId: ids(),
		});
		if (provenance === 'recovered') {
			history = createFramescaperProjectHistory(PROFILE, { ...saved, title: 'Unrelated reopened edit' });
			await assert.rejects(retry(), /session changed beyond the exact publication target/u);
			assert.ok(await store.getSourceMetadata('microphone-source'));
		}
		history = createFramescaperProjectHistory(PROFILE, saved);
		const recovered = await retry();
		assert.equal(recovered.manifest.state, 'committed');
		assert.equal(writes, 1);
		assert.deepEqual(failures, [acknowledgementFailure]);
		assert.deepEqual(await store.loadProject(base.id), saved);
		const source = history.present.sources.find(({ id }) => id === 'microphone-source');
		assert.ok(source);
		const extensions: unknown = source.opaqueExtensions;
		assert.ok(extensions && typeof extensions === 'object');
		const capture: unknown = Reflect.get(extensions, 'framescaperCaptureV1');
		assert.ok(capture && typeof capture === 'object');
		assert.equal(Reflect.get(capture, 'recoveryProvenance'), 'live');
		assert.deepEqual(Reflect.get(capture, 'metrics'), liveMetrics);
	});
}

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
