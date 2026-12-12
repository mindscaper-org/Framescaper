/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { loadVideoTimingAsset } from '../src/common/editor/video-timing-storage.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { inspectFramescaperMigrationArchive } from '../src/framescaper/editor-project-successor-archive.ts';
import { createFramescaperSuccessorEnvironment } from '../src/framescaper/editor-project-successor-environment.ts';
import { exportFramescaperSuccessorPortableArchive } from '../src/framescaper/editor-project-successor-portable-export.ts';
import { importFramescaperSuccessorPortableArchive } from '../src/framescaper/editor-project-successor-portable-import.ts';
import { inspectFramescaperSuccessorPortableArchive } from '../src/framescaper/editor-project-successor-portable-inspect.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

async function sharedTimingArchive() {
	const bodies = new Map<string, Uint8Array<ArrayBuffer>>();
	const sources = ['primary', 'alternate'].map((id, index) => {
		const original = Uint8Array.of(index, 3, 5);
		const contentSha256 = digestBytes(original);
		const timing = createVideoTimingAssetPublication(contentSha256, {
			timescale: 1000, presentationTicks: [0n, 40n], finalFrameDurationTicks: 40n,
		});
		bodies.set(id, original);
		bodies.set(timing.reference.storageKey, Uint8Array.from(timing.bytes));
		return createVideoSource({
			id, name: `${id}.mp4`, storageKey: id, mimeType: 'video/mp4',
			sampleRate: 48_000, sampleFrameCount: 3840, sourceFrameCount: 2,
			frameRate: 25, width: 2, height: 2, contentSha256,
			timingAsset: timing.reference,
		});
	});
	const project = createFramescaperSuccessorRuntime({ line: 'successor' }).createProject({ sources });
	const { blob, manifest } = await exportFramescaperSuccessorPortableArchive(project, {
		getMediaAssetMetadata(key) {
			const body = bodies.get(key); assert.ok(body);
			return { sourceId: key, size: body.byteLength, sha256: digestBytes(body) };
		},
		loadMediaAsset(key) {
			const body = bodies.get(key); assert.ok(body);
			return new Blob([body]);
		},
		readSourceChunks() { assert.fail('This project has no standalone audio'); },
	}, { readAsset: async () => null });
	assert.ok(blob);
	assert.equal(manifest.assets.filter(asset => asset.kind === 'video-timing').length, 1);
	return { blob, project, sources };
}

test('portable import keeps two distinct originals bound to the same exact timing body', async () => {
	const { blob, sources, project } = await sharedTimingArchive();
	const indexedDB = createInstrumentedIndexedDB() as unknown as IDBFactory;
	const environment = await createFramescaperSuccessorEnvironment({ line: 'successor', storeOptions: { indexedDB, preferOpfs: false } });
	try {
		const result = await importFramescaperSuccessorPortableArchive(blob, environment.store, { line: 'successor' });
		assert.deepEqual(result.project, project);
		for (const source of sources) {
			const loaded = await loadVideoTimingAsset(environment.store, source.timingAsset, { sourceSha256: source.contentSha256 });
			assert.equal(loaded.status, 'available');
			assert.deepEqual(loaded.index?.presentationTicks, [0n, 40n]);
		}
	} finally { await environment.close(); }
});

for (const conflicting of [{ timescale: 2000 }, { finalFrameDurationTicks: '41' }]) {
	test(`portable admission refuses a conflicting second timing summary (${Object.keys(conflicting)[0]})`, async () => {
		const { blob, sources, project } = await sharedTimingArchive();
		const altered = await rewriteScapeProjectDocument(blob, (document: { sources: { timingAsset: object }[] }) => {
			const alternate = document.sources[1]!;
			alternate.timingAsset = { ...alternate.timingAsset, ...conflicting };
		});
		const indexedDB = createInstrumentedIndexedDB() as unknown as IDBFactory;
		const environment = await createFramescaperSuccessorEnvironment({ line: 'successor', storeOptions: { indexedDB, preferOpfs: false } });
		try {
			const [inspection, importing] = await Promise.allSettled([
				inspectFramescaperSuccessorPortableArchive(altered),
				importFramescaperSuccessorPortableArchive(altered, environment.store, { line: 'successor' }),
			]);
			assert.deepEqual([inspection.status, importing.status], ['rejected', 'rejected']);
			assert.ok(inspection.status === 'rejected' && importing.status === 'rejected');
			assert.match(String(inspection.reason), /conflicting references/u);
			assert.match(String(importing.reason), /conflicting references/u);
			assert.equal(await environment.owners.loadOwner(project.id), null);
			assert.equal(await environment.store.getMediaAssetMetadata(sources[0]!.storageKey), null);
		} finally { await environment.close(); }
	});
}

test('baseline archive migration also refuses conflicting references to the same timing body', async () => {
	const { blob } = await sharedTimingArchive();
	type BaselineDocument = { schemaVersion: number; compositionLinks?: unknown; sources: { timingAsset: object }[] };
	const baseline = await rewriteScapeProjectDocument(blob, (document: BaselineDocument) => {
		document.schemaVersion = 1;
		delete document.compositionLinks;
	});
	assert.equal((await inspectFramescaperMigrationArchive(baseline)).project.sources.length, 2);
	const altered = await rewriteScapeProjectDocument(baseline, (document: BaselineDocument) => {
		const alternate = document.sources[1]!;
		alternate.timingAsset = { ...alternate.timingAsset, timescale: 2000 };
	});
	await assert.rejects(inspectFramescaperMigrationArchive(altered), /conflicting references/u);
});

async function encodedAndLinkedTimingArchive() {
	const composition = createMotionscaperProject({
		id: 'linked-scene', title: 'Linked scene', compositionId: 'main', width: 2, height: 2, durationFrames: 2,
	});
	const offer = createMotionCompositionOffer('main', createMotionscaperRevision(composition));
	const linked = createFramescaperCompositionSource({ sourceId: 'linked', offer, sampleRate: 48_000 });
	const original = Uint8Array.of(3, 5, 7);
	const contentSha256 = digestBytes(original);
	const timing = createVideoTimingAssetPublication(contentSha256, linked.timing.index);
	assert.equal(timing.reference.storageKey, linked.timing.reference.storageKey);
	assert.notEqual(timing.reference.sourceSha256, linked.timing.reference.sourceSha256);
	const ordinary = createVideoSource({
		id: 'ordinary', name: 'ordinary.mp4', storageKey: 'ordinary', mimeType: 'video/mp4',
		sampleRate: 48_000, sampleFrameCount: linked.source.sampleFrameCount, sourceFrameCount: linked.source.sourceFrameCount,
		frameRate: linked.source.frameRate, width: 2, height: 2, contentSha256, timingAsset: timing.reference,
	});
	const sequence = { id: 'programme', rate: { num: 30, den: 1 } };
	const clip = createVideoClip({
		id: 'picture', sourceId: ordinary.id, sequenceId: sequence.id, sequenceStartFrame: 0,
		sequenceFrameCount: 2, sourceInFrame: 0, sourceFrameCount: 2,
	}, { projectSampleRate: 48_000, sequence, source: ordinary });
	const track = createVideoTrack({ id: 'main-picture', clipIds: [clip.id] });
	const base = createFramescaperSuccessorRuntime({ line: 'successor' }).createProject({
		sources: [ordinary, linked.source], clips: [clip], tracks: [track], primarySequenceId: sequence.id,
		sequences: [{ ...sequence, trackIds: [track.id] }],
	});
	const project = { ...base, compositionLinks: [linked.link] };
	const bodies = new Map([[ordinary.storageKey, original], [timing.reference.storageKey, Uint8Array.from(timing.bytes)]]);
	const { blob, manifest } = await exportFramescaperSuccessorPortableArchive(project, {
		getMediaAssetMetadata(key) {
			const body = bodies.get(key); assert.ok(body);
			return { sourceId: key, size: body.byteLength, sha256: digestBytes(body) };
		},
		loadMediaAsset(key) {
			const body = bodies.get(key); assert.ok(body);
			return new Blob([body]);
		},
		readSourceChunks() { assert.fail('This project has no standalone audio'); },
	}, { readAsset: async () => null });
	assert.ok(blob);
	return { blob, manifest, project, timing, ordinary };
}

test('portable export can share identical timing between an encoded original and a linked composition', async () => {
	const { blob, manifest, project } = await encodedAndLinkedTimingArchive();
	assert.equal(manifest.assets.filter(asset => asset.kind === 'video-timing').length, 1);
	assert.deepEqual((await inspectFramescaperSuccessorPortableArchive(blob)).project, project);
});

test('ordinary video retains its exact timing through pruning when a composition derives the same index', async (context) => {
	const { blob, timing, ordinary } = await encodedAndLinkedTimingArchive();
	const indexedDB = createInstrumentedIndexedDB() as unknown as IDBFactory;
	const environment = await createFramescaperSuccessorEnvironment({ line: 'successor', storeOptions: { indexedDB, preferOpfs: false } });
	context.after(() => environment.close());
	await importFramescaperSuccessorPortableArchive(blob, environment.store, { line: 'successor' });
	const load = () => loadVideoTimingAsset(environment.store, timing.reference, { sourceSha256: ordinary.contentSha256 });
	assert.equal((await load()).status, 'available');
	const sweep = await environment.store.pruneUnreferencedSources({ minimumAgeMs: 0, now: Date.now() + 7 * 86400_000 });
	assert.equal((await load()).status, 'available');
	assert.ok(sweep.retainedSourceIds.includes(timing.reference.storageKey));
});

test('a portable source without a timeline placement retains the timing it needs when first edited', async (context) => {
	const { blob, sources } = await sharedTimingArchive();
	const source = sources[0]!;
	const indexedDB = createInstrumentedIndexedDB() as unknown as IDBFactory;
	const environment = await createFramescaperSuccessorEnvironment({ line: 'successor', storeOptions: { indexedDB, preferOpfs: false } });
	context.after(() => environment.close());
	await importFramescaperSuccessorPortableArchive(blob, environment.store, { line: 'successor' });
	assert.equal((await loadVideoTimingAsset(environment.store, source.timingAsset)).status, 'available');
	await environment.store.pruneUnreferencedSources({ minimumAgeMs: 0, now: Date.now() + 7 * 86400_000 });
	assert.ok(await environment.store.getMediaAssetMetadata(source.storageKey));
	assert.equal((await loadVideoTimingAsset(environment.store, source.timingAsset)).status, 'available');
});
