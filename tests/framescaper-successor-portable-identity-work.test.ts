/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { request, transact } from '../src/common/media/indexeddb.ts';
import { openFramescaperSuccessorDatabase } from '../src/framescaper/editor-project-successor-database.ts';
import {
	assertFramescaperSuccessorPortableIdentityAbsent,
	framescaperSuccessorPortableIdentityOccupied,
} from '../src/framescaper/editor-project-successor-portable-publication.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

const stores = ['owners', 'projects', 'pending', 'portableArchives'] as const;

test('portable import checks legacy archive occupancy without fetching the archive body', async context => {
	const fixture = createInstrumentedIndexedDB();
	const database = await openFramescaperSuccessorDatabase(fixture as unknown as IDBFactory, 'successor');
	const id = 'retained-owner';
	const blob = new Blob([new Uint8Array(8 * 1024 * 1024)]);
	try {
		await transact(database, stores, 'readwrite', active => request(active.portableArchives.put({ id, archive: blob })));
		await transact(database, stores, 'readonly', async active => {
			assert.equal(await framescaperSuccessorPortableIdentityOccupied(active, id), true);
			await assert.rejects(assertFramescaperSuccessorPortableIdentityAbsent(active, id), /retained owner custody/u);
			assert.equal(await framescaperSuccessorPortableIdentityOccupied(active, 'available-owner'), false);
			await assertFramescaperSuccessorPortableIdentityAbsent(active, 'available-owner');
		});
		const archiveReads = fixture.stats.getRequests.filter(({ store }) => store === 'portableArchives');
		context.diagnostic(`Archive rows fetched for two occupied and two empty identity checks: ${archiveReads.length}`);
		assert.equal(archiveReads.length, 0);
		const archived: unknown = await transact(database, stores, 'readonly', active => request(active.portableArchives.get(id)));
		assert.equal((archived as { archive: Blob }).archive.size, blob.size);
	} finally { database.close(); }
});
