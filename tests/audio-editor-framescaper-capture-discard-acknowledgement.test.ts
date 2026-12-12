/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, encodedOnlySessionRequest, encodedPacket, restartedCoordinator } from './helpers/framescaper-capture-creation-recovery-fixture.ts';

test('durable discard accepts the final removal when its acknowledgement is lost', async () => {
	const fixture = createFixture();
	const request = encodedOnlySessionRequest();
	const session = await restartedCoordinator(fixture).create(request);
	await session.append(encodedPacket());
	const remove = fixture.manifests.remove.bind(fixture.manifests);
	fixture.manifests.remove = async (manifest) => {
		await remove(manifest);
		throw new Error('removal acknowledgement lost');
	};

	await session.delete();
	await session.delete();
	assert.equal(await fixture.manifests.load(request.projectFence.projectId, request.sessionId), null);
	assert.equal(fixture.memory.mediaAssetChunks.size, 0);
});
