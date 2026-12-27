/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorProjectGeneration } from '../src/common/editor/controller/shared/lifecycle.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';
import { attachment, build, cleanupFixture, ownerFixture, relinkCandidate, stubCleanup, type RelinkCallOptions } from './helpers/framescaper-video-proxy-actions-fixture.ts';

const PROXY_KEY = `video-proxy-sha256:${'34'.repeat(32)}`;
const TIMING_KEY = `video-timing-sha256:${'56'.repeat(32)}`;
const CHANGED = { allowChangedContent: true };

test('relink refuses an unrelinkable source and an unclassifiable candidate', async () => {
	const owner = ownerFixture(attachment());
	const runtime = build(owner);
	for (const answer of [false, 'yes', undefined]) {
		owner.canRelink = answer;
		await assert.rejects(runtime.relinkOriginal('video-source', relinkCandidate()),
			{ message: 'Source video-source is not an offline linked video original.' });
	}
	let relinks = 0;
	owner.canRelink = true;
	owner.classify = 'unknown-content';
	owner.relink = async () => { relinks += 1; };
	await assert.rejects(runtime.relinkOriginal('video-source', relinkCandidate(), CHANGED),
		{ message: 'The selected video is not an admissible original relink candidate.' });
	assert.equal(relinks, 0, 'an inadmissible candidate never reaches the Project Bin relink');
});

test('relink requires exactly one Project Bin video occurrence for the source', async () => {
	const owner = ownerFixture(attachment());
	const runtime = build(owner);
	const bins: readonly unknown[] = [
		null,
		{ clips: 'clips' },
		{ clips: [] },
		{ clips: [{ kind: 'audio', id: 'bin-audio', sourceId: 'video-source' }] },
		{ clips: [{ kind: 'video', id: 'one', sourceId: 'video-source' }, { kind: 'video', id: 'two', sourceId: 'video-source' }] },
		{ clips: [{ kind: 'video', id: 7, sourceId: 'video-source' }] },
	];
	for (const projectBin of bins) {
		owner.project.projectBin = projectBin;
		await assert.rejects(runtime.relinkOriginal('video-source', relinkCandidate()),
			(error: Error) => /Project Bin/u.test(error.message));
	}
});

test('changed-content relink of a proxy-less source publishes without a cleanup claim', async () => {
	const owner = ownerFixture(null);
	owner.classify = 'changed-content';
	let claims = 0;
	const observed: RelinkCallOptions[] = [];
	owner.relink = async (_clipId, _file, _locator, options = {}) => {
		observed.push(options);
		options.changedContentProxyInvalidation?.commit();
		options.changedContentProxyInvalidation?.confirmBindingPublished();
	};
	const cleanup = stubCleanup({ prepareReplacement: async () => { claims += 1; return {}; } });
	const runtime = build(owner, { cleanup });
	assert.equal(await runtime.relinkOriginal('video-source', relinkCandidate(), CHANGED), 'relinked');
	assert.equal(claims, 0);
	assert.equal(observed[0]?.allowChangedContent, true);
	assert.equal(owner.refreshes, 1);
});

test('a proxy attached during changed-content relink prevents binding publication', async () => {
	const owner = ownerFixture(null);
	owner.classify = 'changed-content';
	let publications = 0;
	owner.relink = async (_clipId, _file, _locator, options = {}) => {
		owner.replaceProxy(attachment());
		options.changedContentProxyInvalidation?.commit();
		publications += 1;
		options.changedContentProxyInvalidation?.confirmBindingPublished();
	};
	await assert.rejects(build(owner).relinkOriginal('video-source', relinkCandidate(), CHANGED), { name: 'AbortError' });
	assert.equal(publications, 0);
	assert.deepEqual(owner.source().proxyAttachment, attachment());
	assert.equal(owner.refreshes, 0);
});

test('a clip reassigned while journaling cannot relink another source or detach the old proxy', async () => {
	const owner = ownerFixture(attachment());
	owner.classify = 'changed-content';
	const calls: string[] = [];
	owner.commit = () => { owner.detachProxy(); };
	owner.relink = async (clipId, _file, _locator, options = {}) => {
		calls.push(clipId);
		options.changedContentProxyInvalidation?.commit();
		options.changedContentProxyInvalidation?.confirmBindingPublished();
	};
	const claim = { id: 'reassigned-clip' };
	const cleanup = stubCleanup({
		prepareReplacement: async () => {
			owner.advance();
			(owner.project.sources as unknown[]).push({ kind: 'video', id: 'other-video',
				contentSha256: '23'.repeat(32), proxyAttachment: null });
			owner.project.projectBin = { clips: [{ kind: 'video', id: 'bin-video', sourceId: 'other-video' }] };
			return claim;
		},
		cancel: async (value: unknown) => { assert.equal(value, claim); calls.push('cancel'); },
		settle: async () => { calls.push('settle'); },
	});
	await assert.rejects(build(owner, { cleanup }).relinkOriginal('video-source', relinkCandidate(), CHANGED), { name: 'AbortError' });
	assert.deepEqual(calls, ['cancel']);
	assert.deepEqual(owner.source().proxyAttachment, attachment());
	assert.deepEqual((owner.project.sources as { proxyAttachment: unknown }[])[1]!.proxyAttachment, null);
});

for (const activation of ['during journaling', 'after publication'] as const) {
	test(`reactivating the same project ${activation} retires the outgoing proxy relink work`, async () => {
		const owner = ownerFixture(attachment());
		owner.classify = 'changed-content';
		const generation = new EditorProjectGeneration();
		const { projectId } = generation.activate('proxy-project');
		Object.assign(owner.owner, {
			captureProjectGeneration: generation.capture.bind(generation),
			assertProjectGeneration: generation.assertCurrent.bind(generation),
		});
		const events: string[] = [];
		owner.commit = () => { owner.detachProxy(); };
		owner.relink = async (_clipId, _file, _locator, options = {}) => {
			options.changedContentProxyInvalidation?.commit();
			events.push('published');
			options.changedContentProxyInvalidation?.confirmBindingPublished();
		};
		const cleanup = stubCleanup({
			prepareReplacement: async () => {
				if (activation === 'during journaling') generation.activate(projectId);
				return { id: 'activation-claim' };
			},
			cancel: async () => { events.push('cancel'); },
			settle: async () => { events.push('settle'); generation.activate(projectId); },
		});
		const relinked = build(owner, { cleanup }).relinkOriginal('video-source', relinkCandidate(), CHANGED);
		if (activation === 'during journaling') {
			await assert.rejects(relinked, { name: 'AbortError' });
			assert.deepEqual(events, ['cancel']);
			assert.deepEqual(owner.source().proxyAttachment, attachment());
		} else {
			assert.equal(await relinked, 'relinked');
			assert.deepEqual(events, ['published', 'settle']);
		}
		assert.equal(owner.refreshes, 0);
	});
}

test('proxy relink reports locator transfer only after synchronous controller admission', async () => {
	const owner = ownerFixture(null);
	const refusal = new Error('planned relink refusal');
	const transfers: string[] = [];
	const options = { onLocatorTransferred: () => { transfers.push('transferred'); } };
	const runtime = build(owner);
	owner.relink = () => { throw refusal; };
	await assert.rejects(runtime.relinkOriginal('video-source', relinkCandidate(), options), refusal);
	assert.deepEqual(transfers, []);
	owner.relink = async () => { throw refusal; };
	await assert.rejects(runtime.relinkOriginal('video-source', relinkCandidate(), options), refusal);
	assert.deepEqual(transfers, ['transferred']);
});

test('cancelling proxy relink stops waiting for a stalled classification', async () => {
	const owner = ownerFixture(null);
	const entered = deferred<void>(), classification = deferred<'exact-content'>();
	Object.defineProperty(owner, 'classify', { get() { entered.resolve(); return classification.promise; } });
	let transfers = 0;
	const abort = new AbortController();
	const relinked = build(owner).relinkOriginal('video-source', relinkCandidate(), { signal: abort.signal, onLocatorTransferred: () => { transfers += 1; } });
	const rejected = assert.rejects(relinked, { name: 'AbortError' });
	void rejected.catch(() => undefined);
	try { await entered.promise; abort.abort(); assert.equal(await remainsPending(relinked), false); }
	finally { classification.resolve('exact-content'); }
	await rejected;
	assert.equal(transfers, 0);
});

test('a changed-content relink that never publishes its idempotent fence fails afterwards', async () => {
	const failure = { message: 'Changed-content relink did not publish its proxy invalidation fence.' };
	const untouched = ownerFixture(attachment());
	untouched.classify = 'changed-content';
	const kept: string[] = [];
	await assert.rejects(build(untouched, { cleanup: cleanupFixture(untouched, kept) })
		.relinkOriginal('video-source', relinkCandidate(), CHANGED), failure);
	assert.deepEqual(untouched.source().proxyAttachment, attachment());
	assert.deepEqual(kept, [], 'the still-current proxy keeps its bodies');
	// The fence is idempotent, so a doubled invalidation still commits one edit.
	const unconfirmed = ownerFixture(attachment());
	let commits = 0;
	unconfirmed.classify = 'changed-content';
	unconfirmed.commit = () => { commits += 1; unconfirmed.detachProxy(); };
	unconfirmed.relink = async (_clipId, _file, _locator, options = {}) => {
		options.changedContentProxyInvalidation?.commit();
		options.changedContentProxyInvalidation?.commit();
	};
	const reclaimed: string[] = [];
	await assert.rejects(build(unconfirmed, { cleanup: cleanupFixture(unconfirmed, reclaimed) })
		.relinkOriginal('video-source', relinkCandidate(), CHANGED), failure);
	assert.equal(commits, 1);
	assert.equal(unconfirmed.source().proxyAttachment, null);
	assert.deepEqual(reclaimed, [PROXY_KEY, TIMING_KEY]);
});

test('a failing changed-content relink is restored, cancelled or settled by the fence it reached', async () => {
	const relinkFailure = new Error('planned relink failure');
	const restoreFailure = new Error('planned undo failure');
	const cases: readonly Readonly<{
		name: string; undos: number; reclaimed: readonly string[];
		arrange: (owner: ReturnType<typeof ownerFixture>) => void;
		expected: Readonly<Record<string, unknown>> | ((error: unknown) => boolean);
	}>[] = [
		{ name: 'an asynchronous fence commit', undos: 1, reclaimed: [],
			arrange: (owner) => { owner.commit = () => Promise.resolve(); },
			expected: { message: 'Proxy invalidation must commit synchronously at the relink fence.' } },
		{ name: 'a fence commit that keeps the attachment', undos: 1, reclaimed: [],
			arrange: (owner) => { owner.commit = () => undefined; },
			expected: { message: 'Changed-content relink did not atomically invalidate the old proxy.' } },
		{ name: 'a relink that fails before the fence', undos: 0, reclaimed: [],
			arrange: (owner) => { owner.relink = async () => { throw relinkFailure; }; },
			expected: (error) => error === relinkFailure },
		{ name: 'a restoration that fails after a broken fence', undos: 1, reclaimed: [PROXY_KEY, TIMING_KEY],
			arrange: (owner) => {
				owner.commit = () => { owner.detachProxy(); };
				owner.undo = () => { throw restoreFailure; };
				owner.relink = async (_clipId, _file, _locator, options = {}) => {
					options.changedContentProxyInvalidation?.commit();
					throw relinkFailure;
				};
			},
			expected: (error) => {
				assert.equal((error as Error).cause, relinkFailure);
				assert.deepEqual((error as AggregateError).errors, [relinkFailure, restoreFailure]);
				assert.match((error as Error).message, /Original relink proxy restoration failed/u);
				return true;
			} },
		{ name: 'a relink whose project moved past the invalidation', undos: 0, reclaimed: [PROXY_KEY, TIMING_KEY],
			arrange: (owner) => {
				owner.commit = () => { owner.detachProxy(); };
				owner.relink = async (_clipId, _file, _locator, options = {}) => {
					options.changedContentProxyInvalidation?.commit();
					owner.advance();
					throw relinkFailure;
				};
			},
			expected: (error) => error === relinkFailure },
	];
	for (const { name, arrange, expected, undos, reclaimed } of cases) {
		const owner = ownerFixture(attachment());
		owner.classify = 'changed-content';
		owner.relink = async (_clipId, _file, _locator, options = {}) => {
			options.changedContentProxyInvalidation?.commit();
		};
		arrange(owner);
		const deleted: string[] = [];
		await assert.rejects(build(owner, { cleanup: cleanupFixture(owner, deleted) })
			.relinkOriginal('video-source', relinkCandidate(), CHANGED), expected);
		assert.equal(owner.undos, undos, name);
		assert.deepEqual(deleted, reclaimed, name);
		assert.deepEqual(owner.source().proxyAttachment, reclaimed.length === 0 ? attachment() : null, name);
	}
});
