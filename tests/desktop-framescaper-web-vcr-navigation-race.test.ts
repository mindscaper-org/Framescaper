/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { referenceFor, runtime } from './desktop-framescaper-web-vcr-runtime-fixture.ts';
import { deferred } from './helpers/async-test-control.ts';

const OWNER = Object.freeze(Object.create(null)) as object;

test('completion of a superseded load leaves the current navigation loading, even for the same URL', async () => {
	const harness = runtime();
	const opened = await harness.value.open(OWNER, { resolution: '1080p' });
	const navigation = {
		...referenceFor(opened), kind: 'navigate', url: 'https://example.com/watch',
	};
	const firstLoad = deferred<void>();
	const secondLoad = deferred<void>();
	const window = harness.windows[0]!;
	window.loadURL = () => firstLoad.promise;
	const first = harness.value.dispatch(OWNER, navigation);
	window.loadURL = () => secondLoad.promise;
	const second = harness.value.dispatch(OWNER, navigation);

	firstLoad.resolve();
	const superseded = await first;
	if (superseded.kind !== 'snapshot') assert.fail('snapshot expected');
	assert.equal(superseded.snapshot.navigation.isLoading, true);
	assert.equal(superseded.snapshot.navigation.generation, opened.navigation.generation + 2);

	secondLoad.resolve();
	const settled = await second;
	if (settled.kind !== 'snapshot') assert.fail('snapshot expected');
	assert.equal(settled.snapshot.navigation.isLoading, false);
});

test('a late navigation rejection leaves the replacement page usable', async () => {
	const harness = runtime();
	const opened = await harness.value.open(OWNER, { resolution: '1080p' });
	const reference = referenceFor(opened);
	const firstLoad = deferred<void>();
	const window = harness.windows[0]!;
	const loadURL = window.loadURL;
	window.loadURL = () => firstLoad.promise;
	const first = harness.value.dispatch(OWNER, {
		...reference, kind: 'navigate', url: 'https://example.com/old',
	});

	window.loadURL = loadURL;
	await harness.value.dispatch(OWNER, {
		...reference, kind: 'navigate', url: 'https://example.com/current',
	});
	firstLoad.reject(new Error('superseded load failed'));
	await first;
	assert.equal(harness.snapshots.at(-1)?.phase, 'ready');
	assert.equal(harness.snapshots.at(-1)?.navigation.url, 'https://example.com/current');
	assert.equal(window.destroyed, false);
});

test('a same-URL abort event cannot settle a replacement command, but still settles unsolicited navigation', async () => {
	const harness = runtime();
	const opened = await harness.value.open(OWNER, { resolution: '1080p' });
	const url = 'https://example.com/watch';
	const navigation = { ...referenceFor(opened), kind: 'navigate', url };
	const firstLoad = deferred<void>();
	const secondLoad = deferred<void>();
	const window = harness.windows[0]!;
	window.loadURL = () => firstLoad.promise;
	const first = harness.value.dispatch(OWNER, navigation);
	window.loadURL = () => secondLoad.promise;
	const second = harness.value.dispatch(OWNER, navigation);

	window.emitContent('did-fail-load', {}, -3, 'ERR_ABORTED', url, true, 1, 1);
	firstLoad.reject(Object.assign(new Error('Navigation canceled'), { code: 'ERR_ABORTED' }));
	const superseded = await first;
	if (superseded.kind !== 'snapshot') assert.fail('snapshot expected');
	assert.equal(superseded.snapshot.navigation.isLoading, true);

	secondLoad.resolve();
	await second;
	window.emitContent('did-start-navigation', {}, url, false, true, 1, 1);
	assert.equal(harness.snapshots.at(-1)?.navigation.isLoading, true);
	window.emitContent('did-fail-load', {}, -3, 'ERR_ABORTED', url, true, 1, 1);
	assert.equal(harness.snapshots.at(-1)?.navigation.isLoading, false);
});
