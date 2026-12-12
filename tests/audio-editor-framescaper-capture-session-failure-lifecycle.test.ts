/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { deferred, waitForEvent } from './helpers/async-test-control.ts';
import { serviceHarness } from './helpers/framescaper-capture-session-service-fixture.ts';

test('a rejected preview replacement keeps the current recording lease', async () => {
	const harness = serviceHarness();
	await harness.service.initialize();
	await harness.service.actions.requestPreview(['camera']);
	harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
	await harness.service.actions.start();
	await assert.rejects(harness.service.actions.requestPreview(['microphone']), /recording/u);
	assert.equal(harness.events.includes('lease:dispose'), false);
	await harness.service.actions.stop();
	assert.equal(harness.events.filter((event) => event === 'lease:dispose').length, 1);
});

test('a preview authorization failure settles the request and releases its generation', async () => {
	const failure = new Error('device authorization failed');
	const harness = serviceHarness({ authorizationFailure: failure });
	await harness.service.initialize();
	await assert.rejects(harness.service.actions.requestPreview(['camera']), failure);
	assert.equal(harness.service.snapshot.phase, 'failed');
	assert.ok(harness.events.includes('release-user-action:1'));
	assert.equal(harness.events.includes('preview:1'), false);
});

test('a prompt replacement denial remains handled during prior preview cleanup', async () => {
	const disposal = deferred<void>();
	const failure = new DOMException('Permission denied', 'NotAllowedError');
	const harness = serviceHarness({ leaseDisposeGate: disposal.promise, replacementFailure: failure });
	await harness.service.initialize();
	await harness.service.actions.requestPreview(['camera']);
	const denied = assert.rejects(harness.service.actions.requestPreview(['microphone']), failure);
	await waitForEvent(harness.events, 'preview:2');
	await new Promise<void>((resolve) => setImmediate(resolve));
	disposal.resolve();
	await denied;
	assert.equal(harness.service.snapshot.phase, 'failed');
});

test('immediate recorder stop rejection remains handled during source cleanup', async () => {
	const disposal = deferred<void>();
	const failure = new Error('camera stop failed');
	const harness = serviceHarness({ leaseDisposeGate: disposal.promise, stopFailure: failure });
	await harness.service.initialize();
	await harness.service.actions.requestPreview(['camera']);
	harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
	await harness.service.actions.start();
	const rejected = assert.rejects(harness.service.actions.stop(), { errors: [failure] });
	await waitForEvent(harness.events, 'lease:dispose');
	await new Promise<void>((resolve) => setImmediate(resolve));
	disposal.resolve();
	await rejected;
	assert.equal(harness.service.snapshot.phase, 'recovery');
});

test('a synchronous recorder disposal failure does not skip the other capture tracks', async () => {
	const harness = serviceHarness({ disposeFailure: new Error('camera disposal failed') });
	await harness.service.initialize();
	await harness.service.actions.requestPreview(['camera', 'microphone']);
	harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
	await harness.service.actions.start();
	await harness.service.actions.stop();
	assert.equal(harness.service.snapshot.phase, 'inactive');
	assert.equal(harness.events.filter((event) => event === 'recorder:dispose:camera').length, 1);
	assert.equal(harness.events.filter((event) => event === 'recorder:dispose:microphone').length, 1);
});

for (const cameraTail of [false, true]) {
	test(`quick Stop ${cameraTail ? 'publishes a late recorder tail' : 'retires an empty take'}`, async () => {
		const harness = serviceHarness({ cameraTail });
		await harness.service.initialize();
		await harness.service.actions.requestPreview(['camera']);
		harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
		await harness.service.actions.start();
		await harness.service.actions.stop();
		assert.equal(harness.service.snapshot.phase, 'inactive');
		assert.equal(harness.origin.snapshot('project-a').editBlocked, false);
		assert.equal(harness.events.includes('durable:discard'), !cameraTail);
		assert.equal(harness.events.includes('finalize:live'), cameraTail);
	});
}
