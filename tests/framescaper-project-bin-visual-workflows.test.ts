/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createFramescaperEditorProjectEnvironment } from '../src/framescaper/editor-project-environment.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperFixtureController } from './helpers/framescaper-controller-project-fixture.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

function solid(id: string) {
	return { schemaVersion: 1, kind: 'generator', id, name: id, width: 1920, height: 1080,
		frameRate: { num: 30, den: 1 }, frameCount: 60, generator: { kind: 'solid', color: '#304050ff' } };
}

function generatorClip(id: string, sourceId: string) {
	return { schemaVersion: 1, kind: 'generator', id, sourceId, sequenceId: 'main',
		sequenceStartFrame: 0, sequenceFrameCount: 60, sourceInFrame: 0, sourceFrameCount: 60 };
}

async function open(context: TestContext, project: ReturnType<typeof createFramescaperProject>) {
	const environment = await createFramescaperEditorProjectEnvironment({ storeOptions: {
		indexedDB: createInstrumentedIndexedDB() as unknown as IDBFactory, preferOpfs: false,
	} });
	let close = () => environment.close();
	context.after(() => close());
	assert.ok(await environment.createProjectIfAbsent(project));
	const controller = await createFramescaperFixtureController(environment, project.id);
	close = async () => { try { await controller.dispose(); } finally { await environment.close(); } };
	await controller.ready;
	return controller;
}

test('adding a Bin generator from a focused secondary label track uses that sequence and its clock', async context => {
	const generator = solid('solid');
	const item = generatorClip('bin-solid', generator.id);
	const project = createFramescaperProject(PROFILE, {
		id: 'bin-generator-focus', primarySequenceId: 'main',
		sequences: [{ id: 'main', rate: { num: 30, den: 1 }, trackIds: ['main-video'] },
			{ id: 'cut', rate: { num: 25, den: 1 }, trackIds: ['cut-labels'] }],
		tracks: [{ id: 'main-video', name: 'Main', type: 'video', clipIds: [] },
			{ id: 'cut-labels', name: 'Cut markers', type: 'label', labels: [] }],
		visualModel: { generatorSources: [generator] }, projectBin: { clips: [item] },
	});
	const controller = await open(context, project);
	controller.actions.timeline.selectTrack('cut-labels');
	controller.actions.transport.seek(48_000);
	const clipId = await controller.actions.projectBin.place(item.id);
	const placed = controller.project?.clips.find(clip => clip.id === clipId);
	assert.ok(placed);
	assert.equal(placed.sequenceId, 'cut');
	assert.equal(placed.sequenceStartFrame, 25);
	assert.equal(placed.sequenceFrameCount, 50);
	const owner = controller.project?.tracks.find(track => Array.isArray(track.clipIds) && track.clipIds.includes(clipId));
	assert.ok(owner && controller.project?.sequences.find(({ id }) => id === 'cut')?.trackIds.includes(owner.id));
	controller.actions.edit.undo();
	assert.equal(controller.project?.clips.length, 0);
});
