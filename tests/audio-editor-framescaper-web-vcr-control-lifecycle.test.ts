/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, remainsPending, waitForEvent } from './helpers/async-test-control.ts';
import { harness, hostSnapshot, tick } from './helpers/web-vcr-controller-fixture.ts';

for (const command of ['clear-browser-data', 'set-resolution'] as const) {
	test(`Web VCR restores preview after a failed release ahead of ${command}`, async () => {
		const failure = new Error('Preview resource cleanup failed');
		const fixture = harness({ releaseFailure: failure });
		await fixture.controller.initialize();
		await fixture.controller.actions.activate();
		const change = command === 'clear-browser-data'
			? fixture.controller.actions.clearBrowserData()
			: fixture.controller.actions.setResolution('720p');
		await assert.rejects(change, failure);
		assert.equal(fixture.capture.state.phase, 'previewing');
		assert.ok(fixture.controller.snapshot.previewStream);
		assert.equal(fixture.calls.includes(`dispatch:${command}`), false);
		assert.equal(fixture.calls.includes('dispatch:request-data-clear'), false);
		await fixture.controller.dispose();
	});
}

test('closing the idle Web VCR always retires its guest even if preview release fails', async () => {
	const failure = new Error('Preview resource cleanup failed');
	const fixture = harness({ releaseFailure: failure });
	await fixture.controller.initialize();
	await fixture.controller.actions.activate();
	await assert.rejects(fixture.controller.actions.close(), failure);
	assert.equal(fixture.controller.snapshot.phase, 'closed');
	assert.equal(fixture.calls.filter((call) => call === 'dispose').length, 1);
	assert.equal(fixture.calls.at(-1), 'select:devices');
	await fixture.controller.actions.close();
	assert.equal(fixture.calls.filter((call) => call === 'dispose').length, 1);
});

test('both Web VCR disposal callers join outstanding guest cleanup', async () => {
	const gate = deferred<void>();
	const fixture = harness({ disposeGate: gate.promise });
	await fixture.controller.initialize();
	await fixture.controller.actions.activate();
	const first = fixture.controller.dispose();
	await waitForEvent(fixture.calls, 'dispose');
	const second = fixture.controller.dispose();
	const pending = await remainsPending(second);
	gate.resolve();
	await Promise.all([first, second]);
	assert.equal(pending, true);
	assert.equal(fixture.calls.filter((call) => call === 'dispose').length, 1);
});

test('a failed Web VCR mute command leaves the live monitor in its acknowledged state', async () => {
	const fixture = harness({ dispatchFailure: 'set-monitor-muted' });
	await fixture.controller.initialize();
	await fixture.controller.actions.activate();
	let audibleMuted = false;
	fixture.controller.captureAuthority.attachMonitor({
		get muted() { return audibleMuted; },
		setMuted(value) { audibleMuted = value; },
		dispose() {},
	});
	await assert.rejects(fixture.controller.actions.setMonitorMuted(true), /set-monitor-muted failed/u);
	assert.equal(fixture.controller.snapshot.monitorMuted, false);
	assert.equal(audibleMuted, false);
	await fixture.controller.dispose();
});

test('a Web VCR replacement monitor that fails initial gain setup does not replace the live monitor', async () => {
	const fixture = harness();
	await fixture.controller.initialize();
	await fixture.controller.actions.activate();
	const audibleMuted: boolean[] = [];
	fixture.controller.captureAuthority.attachMonitor({
		get muted() { return audibleMuted.at(-1) ?? false; },
		setMuted(value) { audibleMuted.push(value); },
		dispose() {},
	});
	assert.throws(() => fixture.controller.captureAuthority.attachMonitor({
		muted: false, setMuted() { throw new Error('Gain node is unavailable'); }, dispose() {},
	}), /Gain node is unavailable/u);

	fixture.publish(hostSnapshot({ monitorMuted: true }));
	assert.deepEqual(audibleMuted, [false, true]);
	await fixture.controller.dispose();
});

test('a reentrant Web VCR panel observer cannot start a second guest opening', async () => {
	let repeated = false;
	const nested: Promise<void>[] = [];
	const fixture = harness({
		onShowPanel() {
			if (repeated) return;
			repeated = true;
			nested.push(fixture.controller.actions.activate());
		},
	});
	await fixture.controller.initialize();
	await fixture.controller.actions.activate();
	await Promise.all(nested);
	assert.equal(fixture.calls.filter((call) => call === 'open:1080p').length, 1);
	assert.equal(fixture.calls.filter((call) => call === 'preview:display,system-audio').length, 1);
	await fixture.controller.dispose();
});


test('a stale navigation snapshot for the current guest cannot interrupt a recording', async () => {
	const fixture = harness();
	await fixture.controller.initialize();
	await fixture.controller.actions.activate();
	fixture.publish(hostSnapshot({ navigation: { generation: 2, url: 'https://example.test/take' } }));
	await fixture.controller.actions.record();
	fixture.publish(hostSnapshot({ navigation: { generation: 1, url: 'https://example.test/previous' } }));
	await tick();
	assert.equal(fixture.controller.snapshot.navigation.url, 'https://example.test/take');
	assert.equal(fixture.capture.state.phase, 'recording');
	assert.equal(fixture.calls.includes('seal'), false);
	await fixture.controller.dispose();
});
