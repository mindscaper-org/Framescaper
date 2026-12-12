/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, remainsPending } from './helpers/async-test-control.ts';
import { referenceFor, runtime } from './desktop-framescaper-web-vcr-runtime-fixture.ts';

const OWNER = Object.freeze({});

for (const method of ['dispatch', 'open'] as const) {
	test(`Web VCR retains idle user settings when ${method} replaces the viewport`, async () => {
		const fixture = runtime();
		const opened = await fixture.value.open(OWNER, { resolution: '1080p' });
		const reference = referenceFor(opened);
		const crop = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
		await fixture.value.dispatch(OWNER, { ...reference, kind: 'set-monitor-muted', muted: true });
		await fixture.value.dispatch(OWNER, { ...reference, kind: 'set-auto-stop', enabled: true });
		await fixture.value.dispatch(OWNER, { ...reference, kind: 'set-auto-crop', enabled: false });
		await fixture.value.dispatch(OWNER, { ...reference, kind: 'set-crop', aspect: '16:9', crop });

		const replaceFromCommand = async () => {
			const result = await fixture.value.dispatch(OWNER, { ...reference, kind: 'set-resolution', resolution: '720p' });
			assert.ok(result.kind === 'snapshot');
			return result.snapshot;
		};
		const replacement = method === 'open'
			? await fixture.value.open(OWNER, { resolution: '720p' }) : await replaceFromCommand();
		assert.equal(replacement.resolution, '720p');
		assert.ok(replacement.generation > opened.generation);
		assert.equal(replacement.monitorMuted, true);
		assert.equal(replacement.autoStop, true);
		assert.equal(replacement.autoCrop, false);
		assert.equal(replacement.aspect, '16:9');
		assert.deepEqual(replacement.crop, crop);
		fixture.value.dispose();
	});
}

test('failed Web VCR observer construction retires the newly owned hidden guest before returning', async () => {
	const failure = new Error('observer could not be constructed');
	const fixture = runtime({ observerConstructionFailure: failure });
	await assert.rejects(fixture.value.open(OWNER, { resolution: '1080p' }), failure);
	assert.equal(fixture.windows[0]?.isDestroyed(), true);
	fixture.value.dispose();
});


test('a guest observer disposal failure still joins the browser-data clear', async (context) => {
	const storageStarted = deferred<void>();
	const storageFinished = deferred<void>();
	const fixture = runtime({
		firstObserverDisposalFailure: new Error('the debugger is already destroyed'),
		async clearStorageData() { storageStarted.resolve(); await storageFinished.promise; },
	});
	context.after(() => fixture.value.dispose());
	const opened = await fixture.value.open(OWNER, { resolution: '1080p' });
	const reference = referenceFor(opened);
	const confirmation = await fixture.value.dispatch(OWNER, { ...reference, kind: 'request-data-clear' });
	assert.ok(confirmation.kind === 'data-clear-confirmation');
	const clearing = fixture.value.dispatch(OWNER, {
		...reference, kind: 'clear-browser-data', confirmationNonce: confirmation.nonce,
	}).then((result) => result, (error: unknown) => error);
	await storageStarted.promise;
	const waitedForStorage = await remainsPending(clearing);
	storageFinished.resolve();
	const replacement = await clearing;
	assert.equal(waitedForStorage, true);
	assert.ok(replacement && typeof replacement === 'object' && 'kind' in replacement && replacement.kind === 'snapshot');
	assert.equal(fixture.windows[0]?.isDestroyed(), true);
	assert.equal(fixture.windows[1]?.isDestroyed(), false);
});
