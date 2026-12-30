/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';

import { createFramescaperDesktopProjectLibraryHandshake } from '../desktop/framescaper-project-library-contract.ts';
import { FramescaperDesktopProjectLibraryMain } from '../desktop/framescaper-project-library-main.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

const FIRST_ID = 'ab'.repeat(24);
const SECOND_ID = 'cd'.repeat(24);

test('one project-library session admits exactly one overlapping publication', async (context) => {
	const session = await openSession(context);
	const first = publication(FIRST_ID, 'first');
	const second = publication(SECOND_ID, 'second');
	const [admitted, refused] = await Promise.allSettled([
		session.beginPublication(first), session.beginPublication(second),
	]);
	assert.equal(admitted?.status, 'fulfilled');
	assert.equal(refused?.status, 'rejected');
	await session.finishPublication({ publicationId: FIRST_ID });
	assert.ok(await session.readProjectBundle('first'));
	assert.equal(await session.readProjectBundle('second'), null);
});

test('an overlapping finish cannot clear or roll back the original publication', async (context) => {
	const session = await openSession(context);
	await session.beginPublication(publication(FIRST_ID, 'first'));
	const [committed, refused] = await Promise.allSettled([
		session.finishPublication({ publicationId: FIRST_ID }),
		session.finishPublication({ publicationId: FIRST_ID }),
	]);
	assert.equal(committed?.status, 'fulfilled');
	assert.equal(refused?.status, 'rejected');
	assert.ok(await session.readProjectBundle('first'));
});

test('closing a project-library session rejects publication admission that has yet to settle', async (context) => {
	const session = await openSession(context);
	const began = session.beginPublication(publication(FIRST_ID, 'first'));
	const rejected = assert.rejects(began, /session is closed/u);
	await session.close();
	await rejected;
	await assert.rejects(session.listProjects(), /session is closed/u);
});

async function openSession(context: TestContext) {
	const directory = await allocateTestTempDirectory('framescaper-publication-concurrent-');
	const handshake = createFramescaperDesktopProjectLibraryHandshake();
	const main = await FramescaperDesktopProjectLibraryMain.start({
		appDataPath: directory, handshake,
		owner: { product: 'framescaper', processId: process.pid, instanceId: 'concurrent-publication' },
		onLeaseLost: () => undefined, testControl: null,
	});
	context.after(async () => {
		try { await main.close(); }
		finally { await rm(directory, { recursive: true, force: true }); }
	});
	return main.openSession(handshake);
}

function publication(publicationId: string, id: string) {
	return {
		publicationId, expectedMetadataRevision: 0, expectedProject: null, bodies: [],
		project: createFramescaperProject(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, {
			id, title: 'Untitled', now: '2026-08-31T12:00:00.000Z',
		}),
	};
}
