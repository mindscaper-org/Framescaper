/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js/index-native.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { openFramescaperSuccessorDatabase } from '../src/framescaper/editor-project-successor-database.ts';
import { openFramescaperSuccessorRepository } from '../src/framescaper/editor-project-successor-repository.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

async function archive(id: string, title = 'Migration'): Promise<Blob> {
	const project = createFramescaperProject(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, { id, title });
	const document = JSON.stringify(project);
	const bytes = new TextEncoder().encode(document);
	const writer = new ZipWriter(new BlobWriter(), { level: 0, useWebWorkers: false });
	await writer.add('project.json', new TextReader(document));
	await writer.add('manifest.json', new TextReader(JSON.stringify({ format: 'scape-project', formatVersion: 1,
		project: { entry: 'project.json', schemaFamily: 'framescaper', schemaVersion: 1, size: bytes.length, sha256: digestBytes(bytes) },
		assets: [],
	})));
	return writer.close();
}

async function fixture(t: test.TestContext) {
	const factory = createInstrumentedIndexedDB();
	const indexedDB = factory as unknown as IDBFactory;
	const repo = await openFramescaperSuccessorRepository({ indexedDB, line: 'successor' });
	const database = await openFramescaperSuccessorDatabase(indexedDB, 'successor');
	t.after(() => { repo.close(); database.close(); });
	return { factory, repo, name: database.name };
}

void test('reopening an identical migration uses its existing custody without another staging write', async (t) => {
	const { factory, repo, name } = await fixture(t);
	const source = await archive('duplicate');
	const prepared = await repo.stage(source);
	factory.failNextPutForStore('archiveStages', new Error('an identical archive should never need more temporary storage'));
	assert.equal((await repo.stage(source)).archiveDigest, prepared.archiveDigest);
	await repo.complete(prepared.id);
	assert.equal((await repo.stage(source)).archiveDigest, prepared.archiveDigest);
	await assert.rejects(repo.stage(await archive(prepared.id, 'Different project revision')), /migration conflict/u);
	assert.equal(factory.recordCount(name, 'archiveChunks'), 1);
	assert.equal(factory.recordCount(name, 'archiveStages'), 0);
});

void test('cancelling migration recovery while publication is reading the owner preserves the pending record', async (t) => {
	const { factory, repo, name } = await fixture(t);
	const staged = await repo.stage(await archive('cancelled'));
	const abort = new AbortController();
	factory.onNextGetForStore('projects', () => { abort.abort(); });
	await assert.rejects(repo.recover(abort.signal), { name: 'AbortError' });
	assert.equal(await repo.load(staged.id), null);
	assert.equal(factory.recordCount(name, 'pending'), 1);
	assert.deepEqual(await repo.recover(), [staged.id]);
});

void test('migration recovery refuses a replacement journal that it did not inspect', async (t) => {
	const { factory, repo, name } = await fixture(t);
	const staged = await repo.stage(await archive('changed'));
	const [pending] = factory.records(name, 'pending') as { id: string; project: { title: string } }[];
	assert.ok(pending);
	factory.onNextGetForStore('projects', () => {
		factory.seedRecord(name, 'pending', { ...pending, project: { ...pending.project, title: 'Unverified change' } });
	});
	await assert.rejects(repo.recover(), /journal changed/u);
	assert.equal(await repo.load(staged.id), null);
	assert.equal(factory.recordCount(name, 'pending'), 1);
});

void test('startup recovery walks pending migrations in bounded pages', async (t) => {
	const { factory, repo, name } = await fixture(t);
	const ids = Array.from({ length: 10 }, (_, index) => `paged-${index}`);
	for (const id of ids) await repo.stage(await archive(id));
	assert.deepEqual(await repo.recover(), ids);
	assert.equal(factory.recordCount(name, 'pending'), 0);
	assert.equal(factory.stats.getAllRequests.some(({ store }) => store === 'pending'), false);
	assert.ok(factory.stats.cursorRequests.filter(({ store }) => store === 'pending').length >= 2);
});
