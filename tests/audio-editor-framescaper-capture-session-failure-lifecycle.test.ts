/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { deferred, remainsPending, waitFor, waitForEvent } from './helpers/async-test-control.ts';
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

test('Stop during sequential recorder startup drains the started camera before settling the capture', async () => {
	const microphoneStarted = deferred<void>();
	const missingDisplay = new Error('Required display stream did not produce media');
	const harness = serviceHarness({
		microphoneStartGate: microphoneStarted.promise, cameraTail: true, liveFinalizeFailure: missingDisplay,
	});
	await harness.service.initialize();
	await harness.service.actions.requestPreview(['camera', 'microphone', 'display']);
	harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
	const starting = harness.service.actions.start();
	await waitForEvent(harness.events, 'recorder:start:microphone');
	const stopping = assert.rejects(harness.service.actions.stop(), missingDisplay);
	microphoneStarted.resolve();
	await Promise.all([starting, stopping]);

	assert.equal(harness.service.snapshot.phase, 'recovery');
	assert.equal(harness.origin.snapshot('project-a').editBlocked, true);
	assert.equal(harness.events.includes('recorder:start:display'), false);
	assert.equal(harness.events.includes('durable:discard'), false);
	assert.equal(harness.events.filter((event) => event === 'durable:append').length, 1);
	assert.ok(harness.events.indexOf('durable:append') < harness.events.indexOf('durable:seal'));
	assert.ok(harness.events.indexOf('durable:seal') < harness.events.indexOf('finalize:live'));
	await harness.service.actions.importAsIs();
	assert.equal(harness.origin.snapshot('project-a').editBlocked, false);
});

for (const stopWhileStarting of [false, true]) {
	test(stopWhileStarting ? 'Stop supersedes a Pause waiting for recorder startup'
		: 'Pause waits for every recorder after the camera has begun delivering media', async () => {
		const microphoneStarted = deferred<void>();
		const harness = serviceHarness({ microphoneStartGate: microphoneStarted.promise });
		await harness.service.initialize();
		await harness.service.actions.requestPreview(['camera', 'microphone', 'display']);
		harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
		const starting = harness.service.actions.start();
		await waitForEvent(harness.events, 'recorder:start:microphone');
		await harness.emit('camera', {
			kind: 'encoded-video', sessionId: 'framescaper-capture-session-id', streamId: 'camera-capture-stream-id',
			role: 'camera', sequence: 0, presentationTimeUs: 0, durationUs: 1_000, receiptTimeMs: 180,
			droppedBefore: { value: null, confidence: 'unavailable' }, byteLength: 1, bytes: Uint8Array.of(1),
			mimeType: 'video/webm', keyFrame: true,
		});
		assert.equal(harness.events.at(-1), 'change');
		assert.equal(harness.service.snapshot.phase, 'recording');
		const pausing = harness.service.actions.pause();
		const waitedForStart = await remainsPending(pausing);
		const stopping = stopWhileStarting ? harness.service.actions.stop() : Promise.resolve();
		const outcomes = Promise.all([starting, pausing, stopping]);
		microphoneStarted.resolve();
		await outcomes;

		assert.equal(waitedForStart, true);
		const recorderPauses = harness.events.filter(event => event.startsWith('recorder:pause:'));
		if (stopWhileStarting) {
			assert.deepEqual(recorderPauses, []);
			assert.equal(harness.events.includes('recorder:start:display'), false);
		} else {
			assert.equal(harness.service.snapshot.phase, 'paused');
			assert.ok(harness.events.indexOf('recorder:start:display') < harness.events.indexOf('recorder:pause:camera'));
			assert.deepEqual(recorderPauses, ['recorder:pause:camera', 'recorder:pause:microphone', 'recorder:pause:display']);
			await harness.service.actions.resume();
			await harness.service.actions.stop();
		}
		assert.equal(harness.service.snapshot.phase, 'inactive');
		assert.ok(harness.events.includes('finalize:live'));
	});
}

test('a source ending during storage preparation retires the late empty capture before releasing its origin', async () => {
	const prepared = deferred<void>();
	const discarded = deferred<void>();
	const harness = serviceHarness({ prepareGate: prepared.promise, discardGate: discarded.promise });
	await harness.service.initialize();
	await harness.service.actions.requestPreview(['camera']);
	harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
	const starting = harness.service.actions.start();
	await waitForEvent(harness.events, 'durable:prepare');
	harness.endSource('camera');
	prepared.resolve();
	await starting;
	const settling = harness.service.settled();
	await waitFor(() => harness.events.includes('durable:discard') || harness.service.snapshot.phase === 'failed',
		'empty capture discard or source failure');
	assert.ok(harness.events.includes('durable:discard'), 'the late empty capture must be discarded');
	assert.equal(harness.origin.snapshot('project-a').editBlocked, true);
	discarded.resolve();
	await settling;

	assert.equal(harness.service.snapshot.phase, 'failed');
	assert.equal(harness.service.snapshot.failure?.message, 'A required capture source ended.');
	assert.equal(harness.origin.snapshot('project-a').editBlocked, false);
	assert.equal(harness.events.includes('recorder:start:camera'), false);
	assert.equal(harness.events.includes('durable:seal'), false);
	assert.equal(harness.events.filter(event => event === 'durable:discard').length, 1);
});

test('a retired recorder failure cannot interrupt a later active capture', async () => {
	const harness = serviceHarness({ cameraTail: true });
	await harness.service.initialize();
	async function startCamera(): Promise<void> {
		await harness.service.actions.requestPreview(['camera']);
		harness.service.actions.arm({ destination: 'timeline', countdownMs: 0 });
		await harness.service.actions.start();
	}
	await startCamera();
	const retiredFailure = harness.recorderFailure('camera');
	await harness.service.actions.stop();
	await startCamera();

	retiredFailure(new Error('retired recorder failed'));
	await harness.service.settled();
	assert.equal(harness.service.snapshot.phase, 'recording');
	assert.equal(harness.events.filter((event) => event === 'durable:seal').length, 1);

	harness.failRecorder('camera', new Error('current recorder failed'));
	await harness.service.settled();
	assert.equal(harness.service.snapshot.failure?.message, 'current recorder failed');
	assert.equal(harness.service.snapshot.phase, 'recovery');
	await harness.service.actions.discard();
});
