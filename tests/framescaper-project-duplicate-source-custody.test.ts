/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { cloneFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createFramescaperEditorProjectEnvironment } from '../src/framescaper/editor-project-environment.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperScapeNativeRuntime } from '../src/framescaper/editor-scape-native.ts';
import { deferred, waitFor } from './helpers/async-test-control.ts';
import { COPY, createAudioEditorController, createMemoryEngine } from './helpers/audio-editor-controller-harness.js';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

test('Framescaper Duplicate refuses an unseen library revision from another window', async context => {
	type Options = NonNullable<Parameters<typeof createAudioEditorController>[1]>;
	const environment = await createFramescaperEditorProjectEnvironment({ storeOptions: {
		indexedDB: createInstrumentedIndexedDB() as unknown as IDBFactory, preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }) },
	} });
	const lockLost = deferred<void>();
	let lost = false;
	let originId = '';
	const controller = createAudioEditorController(null, { headless: true, productId: 'framescaper', locale: 'en', copy: COPY,
		store: environment.controllerStore, projectRuntime: environment.runtime,
		sessionController: environment.runtime.createSessionController(), playbackProjectService: environment.playback,
		createProjectIfAbsent: environment.createProjectIfAbsent, scapeProjectRuntime: createFramescaperScapeNativeRuntime(PROFILE),
		engine: createMemoryEngine() as unknown as Options['engine'],
		acquireProjectLock: async projectId => {
			if (!originId) originId = projectId;
			return { projectId, method: 'test', readOnly: lost && projectId === originId,
				...(projectId === originId && !lost ? { lost: lockLost.promise } : {}), release() {} };
		},
	});
	context.after(async () => { lockLost.resolve(); try { await controller.dispose(); } finally { await environment.close(); } });
	await controller.ready;
	await controller.actions.project.flush({ forceCurrentSnapshot: true });
	lost = true;
	lockLost.resolve();
	await waitFor(() => controller.getSnapshot().readOnly, 'the original tab to become read-only');
	const before = controller.project;
	assert.ok(before);
	const stored = cloneFramescaperProject(PROFILE, await environment.store.loadProject(originId));
	const track = stored.tracks[0];
	assert.ok(track);
	await environment.store.saveProject(applyFramescaperProjectCommand(PROFILE, stored, {
		type: 'track/update', trackId: track.id, changes: { name: 'Updated by another window' },
	}));
	const catalog = await environment.store.listProjects();
	const history = structuredClone(controller.getSnapshot().history);

	await assert.rejects(controller.actions.project.duplicate('Visible copy'), /duplication source changed/u);
	assert.equal(controller.project, before);
	assert.deepEqual(controller.getSnapshot().history, history);
	assert.deepEqual(await environment.store.listProjects(), catalog);
});
