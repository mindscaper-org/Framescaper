/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { captureCreationInventory } from '../src/common/editor/controller/capture/internal/framescaper-capture-durable-creation.ts';
import { createFramescaperCaptureDurablePortBinding } from '../src/common/editor/controller/capture/internal/framescaper-capture-durable-port.ts';
import { createFramescaperCaptureDurableSessionCoordinator } from '../src/common/editor/controller/capture/internal/framescaper-capture-durable-session.ts';
import { framescaperCaptureRecoveryPresent } from '../src/common/editor/storage/framescaper-capture-recovery-presence.ts';
import { findFramescaperCaptureRecovery } from '../src/common/editor/controller/capture/internal/framescaper-capture-recovery-admission.ts';
import { commitManifest, createFixture, encodedOnlySessionRequest, encodedPacket, restartedCoordinator } from './helpers/framescaper-capture-creation-recovery-fixture.ts';

function binding(fixture: ReturnType<typeof createFixture>) {
	return createFramescaperCaptureDurablePortBinding({
		coordinator: restartedCoordinator(fixture), createId: (prefix) => `${prefix}-id`,
	});
}

function prepareRequest() {
	const { streams, ...request } = encodedOnlySessionRequest();
	const stream = streams[0];
	assert.ok(stream?.kind === 'encoded-media');
	const { streamId, sourceId, mimeType, role } = stream;
	return {
		...request,
		destination: request.origin.destination,
		sources: [{ streamId, sourceId, role }],
		streams: [{ streamId, sourceId, role, required: true as const, format: { kind: 'encoded-media' as const, mimeType } }],
	};
}

test('startup recovery leaves a live capture in another binding writable', async () => {
	const fixture = createFixture();
	const writer = binding(fixture);
	const reader = binding(fixture);
	const take = await writer.port.prepare(prepareRequest());
	try {
		await writer.port.append(take, encodedPacket());
		assert.equal(await reader.port.findRecovery(take.projectFence.projectId), null);
		await writer.port.append(take, { ...encodedPacket(), sequence: 1, presentationTimeUs: 1_000 });
		const storage = writer.coordinatorSession(take).manifest.streams[0]!.storage;
		assert.equal(storage.kind === 'encoded-media' && storage.packetCount, 2);
	} finally {
		await writer.port.seal(take);
	}
	assert.equal((await reader.port.findRecovery(take.projectFence.projectId))?.sessionId, take.sessionId);
});

for (const sealed of [false, true]) {
	test(`startup recovery retires an abandoned ${sealed ? 'sealed' : 'capturing'} session with no acknowledged packets`, async () => {
		const fixture = createFixture();
		const take = await restartedCoordinator(fixture).create(encodedOnlySessionRequest());
		if (sealed) await take.seal();
		const projectId = take.manifest.projectFence.projectId;
		assert.equal(await binding(fixture).port.findRecovery(projectId), null);
		assert.equal(await fixture.manifests.load(projectId, take.manifest.sessionId), null);
		assert.deepEqual(await fixture.encodedSpools.listAll(), []);
	});
}

test('a refused terminal cleanup leaves independent recovery available at startup', async (context) => {
	const fixture = createFixture();
	const request = encodedOnlySessionRequest();
	const writer = restartedCoordinator(fixture);
	const discarded = await writer.create(request);
	const recovered = await writer.create({
		...request, sessionId: 'independent-capture', projectFence: { ...request.projectFence, projectId: 'other-project' },
		streams: request.streams.map(stream => ({ ...stream, sourceId: 'other-source', spoolId: 'other-spool' })),
	});
	await discarded.append(encodedPacket());
	await recovered.append({ ...encodedPacket(), sessionId: recovered.manifest.sessionId });
	await recovered.seal();

	const failure = new Error('Storage refused terminal spool cleanup');
	const originalDelete = fixture.encodedSpools.delete.bind(fixture.encodedSpools);
	let refuseCleanup = true;
	context.mock.method(fixture.encodedSpools, 'delete', async (spool: Parameters<typeof originalDelete>[0]) => {
		if (refuseCleanup && spool.projectId === request.projectFence.projectId) throw failure;
		await originalDelete(spool);
	});
	await assert.rejects(discarded.delete(), failure);
	const warnings: unknown[] = [];
	const coordinator = createFramescaperCaptureDurableSessionCoordinator({
		...fixture, onCleanupWarning(error: unknown) { warnings.push(error); },
	});
	const reader = createFramescaperCaptureDurablePortBinding({ coordinator, createId: prefix => prefix });
	const lookup = () => findFramescaperCaptureRecovery(reader.port, request.projectFence.projectId, () => ['other-project']);
	assert.equal((await lookup())?.sessionId, recovered.manifest.sessionId);
	assert.deepEqual(warnings, [failure]);
	assert.equal((await fixture.manifests.load(request.projectFence.projectId, request.sessionId))?.state, 'discarded');

	refuseCleanup = false;
	assert.equal((await lookup())?.sessionId, recovered.manifest.sessionId);
	assert.equal(await fixture.manifests.load(request.projectFence.projectId, request.sessionId), null);
	assert.equal(await fixture.encodedSpools.load(request.projectFence.projectId, 'camera-spool'), null);
});

test('startup recovery scans the analysis store a bounded number of times across 100 projects', async () => {
	const fixture = createFixture();
	for (let index = 0; index < 1_000; index += 1) {
		await fixture.values.put(`unrelated-analysis-${index}`, { index });
	}
	let scannedRows = 0;
	const rows = fixture.memory.analysis.values.bind(fixture.memory.analysis);
	fixture.memory.analysis.values = () => {
		const iterator = rows();
		const next = iterator.next.bind(iterator);
		iterator.next = () => {
			const result = next();
			if (!result.done) scannedRows += 1;
			return result;
		};
		return iterator;
	};
	const projects = Array.from({ length: 100 }, (_, index) => `project-${index}`);
	assert.equal(await framescaperCaptureRecoveryPresent(fixture.manifests, null, projects), false);
	assert.equal(scannedRows, 2_000);
	scannedRows = 0;
	assert.equal(await findFramescaperCaptureRecovery(binding(fixture).port, null, () => projects), null);
	assert.equal(scannedRows, 2_000);
});


test('startup retries a creation journal when no project remains in the library', async () => {
	const fixture = createFixture();
	const request = encodedOnlySessionRequest();
	const creation = await fixture.manifests.createCreation(captureCreationInventory(
		request, 100, () => 'abandoned-creation',
	));
	await fixture.manifests.replaceCreation(creation, { ...creation, state: 'cleanup-pending' });
	assert.equal(await framescaperCaptureRecoveryPresent(fixture.manifests, null), true);

	assert.equal(await findFramescaperCaptureRecovery(binding(fixture).port, null, () => []), null);
	assert.deepEqual(await fixture.manifests.listCreations(), []);
});


for (const settlement of ['discard', 'commit'] as const) {
	test(`startup recovery skips a take whose ${settlement} raced durable admission`, async () => {
		const fixture = createFixture();
		const writer = restartedCoordinator(fixture);
		const reader = restartedCoordinator(fixture);
		const session = await writer.create(encodedOnlySessionRequest());
		await session.append(encodedPacket());
		await session.seal();
		const binding = createFramescaperCaptureDurablePortBinding({
			coordinator: {
				...reader,
				async load(projectId, sessionId) {
					if (settlement === 'discard') await session.delete();
					else await commitManifest(fixture.manifests, session.manifest);
					return reader.load(projectId, sessionId);
				},
			},
			createId: (prefix) => prefix,
		});
		assert.equal(await binding.port.findRecovery(session.manifest.projectFence.projectId), null);
	});
}


test('capture recovery presence ignores a large unrelated analysis inventory', async () => {
	const fixture = createFixture();
	for (let index = 0; index < 65_537; index += 1) {
		const key = `unrelated-analysis-${index}`;
		fixture.memory.analysis.set(key, { key, value: index });
	}
	assert.equal(await framescaperCaptureRecoveryPresent(fixture.manifests, 'project-capture'), false);
	assert.equal(await findFramescaperCaptureRecovery(binding(fixture).port, 'project-capture'), null);
});
