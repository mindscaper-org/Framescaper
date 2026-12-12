/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { editorProjectStorageProfileNames } from '../src/common/editor/storage/project-storage-profile.ts';
import type { MotionAsset } from '../src/common/editor/motion-asset.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { FRAMESCAPER_SUCCESSOR_STORAGE_PROFILE } from '../src/framescaper/editor-project-successor.ts';
import { createFramescaperSuccessorEnvironment } from '../src/framescaper/editor-project-successor-environment.ts';
import { exportFramescaperSuccessorPortableArchive } from '../src/framescaper/editor-project-successor-portable-export.ts';
import {
	importFramescaperSuccessorPortableArchive,
	loadFramescaperSuccessorPortableCustody,
} from '../src/framescaper/editor-project-successor-portable-import.ts';

const runtime = createFramescaperSuccessorRuntime({ line: 'successor' });
const bytes = new Uint8Array([17, 91, 246]);
const sha256 = digestBytes(bytes);
const asset: MotionAsset = {
	id: 'image-0', kind: 'image', name: 'Linked raster', mimeType: 'image/png',
	width: 1, height: 1, hasAlpha: true, byteLength: bytes.length, sha256, storageKey: `motion-sha256:${sha256}`,
};

async function portableFixture(aliasCount: number) {
	const baseOptions = { id: 'portable-publication', title: 'Archived project' };
	const composition = createMotionscaperProject({
		id: 'portable-motion', title: 'Linked source', compositionId: 'main', width: 2, height: 2, durationFrames: 2,
	});
	const snapshot = createMotionscaperRevision({
		...composition,
		assets: Array.from({ length: aliasCount }, (_, index) => ({ ...asset, id: `image-${index}` })),
	});
	const linked = createFramescaperCompositionSource({
		sourceId: 'linked', offer: createMotionCompositionOffer('main', snapshot), sampleRate: 48000,
	});
	const project = runtime.createProject({ ...baseOptions, sources: aliasCount === 0 ? [] : [linked.source] });
	const candidate = aliasCount === 0 ? project : { ...project, compositionLinks: [linked.link] };
	const { blob } = await exportFramescaperSuccessorPortableArchive(candidate, {
		async getMediaAssetMetadata() { throw new Error('No external media metadata is expected.'); },
		async loadMediaAsset() { throw new Error('No external media is expected.'); },
		async *readSourceChunks() { yield []; throw new Error('No external PCM is expected.'); },
	}, { readAsset: async () => ({ size: bytes.length, stream: () => new Blob([bytes]).stream() }) });
	assert.ok(blob);
	return { blob, id: project.id };
}

async function destination() {
	const database = createInstrumentedIndexedDB();
	const indexedDB = database as unknown as IDBFactory;
	const environment = await createFramescaperSuccessorEnvironment({
		line: 'successor', storeOptions: { indexedDB, preferOpfs: false },
	});
	return { database, environment, options: { indexedDB, line: 'successor' } };
}

test('a committed portable archive has no private stage to reopen or fail its receipt', async () => {
	const { blob, id } = await portableFixture(0);
	const { database, environment, options } = await destination();
	let ownerChecks = 0;
	try {
		const result = await importFramescaperSuccessorPortableArchive(blob, environment.store, {
			...options,
			assertCurrent() {
				ownerChecks++;
				if (ownerChecks === 2) {
					database.onNextGetForStore('archiveStages', () => { throw new Error('Retired staging is unavailable.'); });
				}
			},
		});
		assert.equal(ownerChecks, 2);
		assert.equal(result.publicationCommitted, true);
		assert.equal(result.project.id, id);
		assert.equal((await environment.owners.loadOwner(id))?.project.id, id);
		assert.equal((await loadFramescaperSuccessorPortableCustody(id, options))?.archive.size, blob.size);
	} finally { await environment.close(); }
});

test('portable publication checks a linked original once even when many assets alias it', async (context) => {
	const aliasCount = 12;
	const { blob, id } = await portableFixture(aliasCount);
	const { database, environment, options } = await destination();
	try {
		const result = await importFramescaperSuccessorPortableArchive(blob, environment.store, options);
		const gets = database.stats.getRequests.filter(({ store, key }) => store === 'assets' && key === asset.storageKey);
		context.diagnostic(`Linked body row reads for ${aliasCount} logical assets: ${gets.length}`);
		assert.equal(gets.length, 1);
		assert.equal(result.project.compositionLinks[0]?.snapshot.project.assets.length, aliasCount);
		const retained = await environment.owners.readAsset(asset);
		assert.ok(retained);
		assert.deepEqual(new Uint8Array(await new Response(retained.stream()).arrayBuffer()), bytes);
		assert.equal((await environment.owners.loadOwner(id))?.project.id, id);
	} finally { await environment.close(); }
});

test('replacing a legacy Blob archive with already retained history discards its unused stage', async () => {
	const { blob, id } = await portableFixture(0);
	const { database, environment, options } = await destination();
	const { databaseName } = editorProjectStorageProfileNames(FRAMESCAPER_SUCCESSOR_STORAGE_PROFILE);
	try {
		await importFramescaperSuccessorPortableArchive(blob, environment.store, options);
		const legacyReplace = async () => {
			const stored = database.records(databaseName, 'portableArchives').find((row: { id: string }) => row.id === id);
			assert.ok(stored);
			database.seedRecord(databaseName, 'portableArchives', { ...stored, archive: blob }, id);
			return importFramescaperSuccessorPortableArchive(blob, environment.store, {
				...options, collision: 'replace',
				async acquireReplaceProjectWriteAuthority(projectId) {
					const writeFence = await environment.owners.claimOwnerWriteFence(projectId);
					return { writeFence, assertCurrent() {}, async release() {} };
				},
			});
		};
		const first = await legacyReplace();
		assert.equal(first.publicationCommitted, true);
		assert.equal(database.recordCount(databaseName, 'portableArchives'), 2);
		const second = await legacyReplace();
		assert.equal(second.publicationCommitted, true);
		assert.equal(database.recordCount(databaseName, 'portableArchives'), 2);
		assert.equal(database.recordCount(databaseName, 'archiveStages'), 0);
		assert.equal((await loadFramescaperSuccessorPortableCustody(id, options))?.archive.size, blob.size);
	} finally { await environment.close(); }
});
