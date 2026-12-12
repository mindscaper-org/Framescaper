/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { createFramescaperSuccessorEnvironment } from '../src/framescaper/editor-project-successor-environment.ts';
import { createFramescaperCompositionLinkSession } from '../src/framescaper/editor-composition-link-session.ts';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { createFramescaperSuccessorController, framescaperSuccessorControllerContext } from '../src/framescaper/editor-successor-controller.ts';
import { COPY } from './helpers/audio-editor-controller-harness.js';

test('a linked composition cannot move to the project selected during save preparation', async () => {
	const factory = createInstrumentedIndexedDB();
	const environment = await createFramescaperSuccessorEnvironment({
		line: 'successor', storeOptions: { indexedDB: factory as unknown as IDBFactory, preferOpfs: false },
	});
	const controller = createFramescaperSuccessorController(environment, { locale: 'en', copy: COPY });
	let entered!: () => void;
	let resume!: () => void;
	const flushing = new Promise<void>(resolve => { entered = resolve; });
	const pendingFlush = new Promise<void>(resolve => { resume = resolve; });
	const receivingController = {
		...controller,
		get project() { return controller.project; },
		actions: { ...controller.actions, project: { ...controller.actions.project,
			async flush() {
				entered();
				await pendingFlush;
				return controller.actions.project.flush();
			},
		} },
	};
	try {
		await controller.ready;
		const originId = controller.project!.id;
		const other = environment.runtime.createProject({ id: 'alternate-receiver', title: 'Separate project' });
		assert.ok(await environment.controllerStore.createProjectIfAbsent(other));
		const motion = createMotionscaperProject({
			id: 'delivery-scene', title: 'Linked sequence', compositionId: 'title', width: 16, height: 16, durationFrames: 8,
		});
		const offer = createMotionCompositionOffer('title', createMotionscaperRevision(motion));
		const service = createFramescaperCompositionLinkSession({
			controller: receivingController, ...framescaperSuccessorControllerContext(controller),
		});
		const receiving = service.receive(offer, { readAsset: async () => null });
		const settled = Promise.allSettled([receiving]);
		await flushing;
		await controller.actions.project.openById(other.id);
		resume();
		const [result] = await settled;
		const original = await environment.owners.loadOwner(originId);
		const alternate = await environment.owners.loadOwner(other.id);
		assert.deepEqual([result.status, original?.project.compositionLinks.length, alternate?.project.compositionLinks.length],
			['rejected', 0, 0]);
		assert.equal(controller.project?.id, other.id);
		assert.equal(service.busy, false);
	} finally {
		resume();
		try { await controller.dispose(); } finally { await environment.close(); }
	}
});

async function fixture() {
	const factory = createInstrumentedIndexedDB(), environment = await createFramescaperSuccessorEnvironment({ line: 'successor', storeOptions: { indexedDB: factory as unknown as IDBFactory, preferOpfs: false } });
	const controller = createFramescaperSuccessorController(environment, { locale: 'en', copy: COPY }); await controller.ready;
	const links = framescaperSuccessorControllerContext(controller).links;
	const project = createMotionscaperProject({ id: 'source', title: 'Saved source', compositionId: 'main', width: 64, height: 64, durationFrames: 30 });
	const offer = (revision: number, duration: number) => createMotionCompositionOffer('main', createMotionscaperRevision({ ...project, revision, compositions: project.compositions.map(composition => ({ ...composition, durationFrames: duration })) }));
	const first = await links.receive(offer(0, 30), { readAsset: async () => null }); const sourceId = first.project.compositionLinks[0]!.sourceId;
	return { factory, environment, controller, links, sourceId, offer, first, async close() { await controller.dispose(); await environment.close(); } };
}
test('a conform review held in owner storage retires when the editor opens another project', async () => {
	const f = await fixture();
	let entered!: () => void;
	let resume!: () => void;
	const reading = new Promise<void>(resolve => { entered = resolve; });
	const pendingRead = new Promise<void>(resolve => { resume = resolve; });
	try {
		await f.links.receive(f.offer(1, 15), { readAsset: async () => null });
		const other = f.environment.runtime.createProject({ id: 'outside-review', title: 'Separate project' });
		assert.ok(await f.environment.controllerStore.createProjectIfAbsent(other));
		const owners = {
			...f.environment.owners,
			async loadOwner(projectId: string) {
				const owner = await f.environment.owners.loadOwner(projectId);
				entered();
				await pendingRead;
				return owner;
			},
		};
		const service = createFramescaperCompositionLinkSession({
			controller: f.controller,
			session: framescaperSuccessorControllerContext(f.controller).session,
			environment: { ...f.environment, owners },
		});
		const review = Promise.allSettled([service.reviewConform(f.sourceId)]);
		await reading;
		await f.controller.actions.project.openById(other.id);
		resume();
		const [result] = await review;
		assert.equal(result.status, 'rejected');
		assert.equal(f.controller.project?.id, other.id);
		assert.equal((await f.environment.owners.loadOwner(f.first.project.id))?.linkStates[0]?.state.pending?.revision.revision, 1);
	} finally {
		resume();
		await f.close();
	}
});
