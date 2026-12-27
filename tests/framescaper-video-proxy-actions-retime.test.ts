/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { FramescaperCapturedVideoProxyRequest } from '../src/common/editor/controller/capture/framescaper-capture-derivative-scheduler.ts';
import { EditorProjectGeneration } from '../src/common/editor/controller/shared/lifecycle.ts';
import { deferred } from './helpers/async-test-control.ts';
import { attachment, build, cleanupFixture, ownerFixture, relinkCandidate, scheduler, stubCleanup } from './helpers/framescaper-video-proxy-actions-fixture.ts';

const PROXY_KEY = `video-proxy-sha256:${'34'.repeat(32)}`;
const TIMING_KEY = `video-timing-sha256:${'56'.repeat(32)}`;
const HEAVY = { droppedFrameRatio: 0.5, decodeQueueDepth: 0, viewportScale: 1 };

test('an omitted session factory draws its identifier from secure randomness', async () => {
	const requests: FramescaperCapturedVideoProxyRequest[] = [];
	await build(ownerFixture(null), {
		createSessionId: undefined,
		createScheduler: scheduler(async (request) => { requests.push(request); }),
	}).generate('video-source');
	assert.match(requests[0]!.sessionId, /^editorial-proxy-[0-9a-f-]{36}$/u);
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
	Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
	try {
		assert.throws(() => build(ownerFixture(null), { createSessionId: undefined }),
			{ message: 'Secure random generation is required for editorial proxies.' });
	} finally {
		if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
	}
});

test('every proxy entry point refuses an identifier outside the bounded printable range', async () => {
	const runtime = build(ownerFixture(null));
	const refusal = { name: 'TypeError', message: 'A bounded printable Framescaper video-proxy identifier is required.' };
	for (const sourceId of ['', ' leading-space', 'x'.repeat(257)]) {
		assert.throws(() => runtime.mode(sourceId), refusal);
		assert.throws(() => runtime.pressure(sourceId), refusal);
		assert.throws(() => runtime.previewTrust(sourceId), refusal);
		await assert.rejects(runtime.setMode(sourceId, 'proxy'), refusal);
		await assert.rejects(runtime.reportPreviewPressure(sourceId, HEAVY), refusal);
		await assert.rejects(runtime.generate(sourceId), refusal);
		await assert.rejects(runtime.attachExisting(sourceId, new Blob(['proxy'])), refusal);
		await assert.rejects(runtime.detach(sourceId), refusal);
		await assert.rejects(runtime.regenerate(sourceId), refusal);
		await assert.rejects(runtime.relinkOriginal(sourceId, relinkCandidate()), refusal);
	}
});

test('proxy actions refuse a project that is not a writable Framescaper 1.0 document', () => {
	const owner = ownerFixture(null);
	const runtime = build(owner);
	for (const project of [null, 'project', [], { schemaFamily: 'soundscaper', schemaVersion: 1 },
		{ schemaFamily: 'framescaper', schemaVersion: 2 }]) {
		owner.project = project as unknown as Record<string, unknown>;
		assert.throws(() => runtime.previewTrust('video-source'),
			{ message: 'Editorial proxy mutation requires a writable Framescaper 1.0 project.' });
	}
});

test('a missing, non-video or carrier-less source is refused by its own diagnosis', () => {
	const owner = ownerFixture(null);
	const runtime = build(owner);
	const cases: readonly Readonly<{ sources: unknown; name: string; message: string }>[] = [
		{ sources: 'sources', name: 'TypeError', message: 'The Framescaper project source list is invalid.' },
		{ sources: [], name: 'ReferenceError', message: 'Video source video-source does not exist.' },
		{ sources: [null, 'source', { id: 'video-source', kind: 'audio', proxyAttachment: null }],
			name: 'ReferenceError', message: 'Video source video-source does not exist.' },
		{ sources: [{ id: 'video-source', kind: 'video' }], name: 'TypeError',
			message: 'Video source video-source has no proxy-attachment carrier.' },
	];
	for (const { sources, name, message } of cases) {
		owner.project.sources = sources;
		assert.throws(() => runtime.previewTrust('video-source'), { name, message });
	}
});

test('the captured request refuses an invalid project revision or source digest', async () => {
	const owner = ownerFixture(null);
	let disposals = 0;
	const runtime = build(owner, { createScheduler: scheduler(undefined, () => { disposals += 1; }) });
	for (const revision of [-1, 1.5, '4']) {
		owner.project.revision = revision;
		await assert.rejects(runtime.generate('video-source'),
			{ name: 'RangeError', message: 'The Framescaper editorial proxy project revision is invalid.' });
	}
	owner.project.revision = 4;
	for (const contentSha256 of ['AB'.repeat(32), 'ab', 12]) {
		owner.source().contentSha256 = contentSha256;
		await assert.rejects(runtime.generate('video-source'), { name: 'TypeError',
			message: 'The Framescaper editorial proxy source digest is invalid.' });
	}
	assert.equal(disposals, 6, 'every refused request still disposes its scheduler');
	assert.equal(owner.refreshes, 0);
});

test('setMode skips an unchanged selection and withdraws a failed one', async () => {
	const owner = ownerFixture(attachment());
	const runtime = build(owner);
	await runtime.setMode('video-source', 'auto');
	assert.equal(owner.refreshes, 0, 'the implicit Auto default is already selected');
	await runtime.setMode('video-source', 'proxy');
	await runtime.setMode('video-source', 'proxy');
	assert.equal(owner.refreshes, 1);
	assert.equal(runtime.mode('video-source'), 'proxy');
	const failing = ownerFixture(attachment());
	failing.reload = async () => { throw new Error('planned refresh failure'); };
	const failingRuntime = build(failing);
	await assert.rejects(failingRuntime.setMode('video-source', 'proxy'), /planned refresh failure/u);
	assert.equal(failingRuntime.mode('video-source'), 'auto', 'a failed first selection is withdrawn');
});

test('a failed older mode refresh cannot undo a newer selection of the same mode', async () => {
	const owner = ownerFixture(attachment());
	const older = deferred<void>();
	let refreshes = 0;
	owner.reload = async () => { if (++refreshes === 1) await older.promise; };
	const runtime = build(owner);
	const first = runtime.setMode('video-source', 'proxy');
	const failed = assert.rejects(first, /older refresh failed/u);
	await runtime.setMode('video-source', 'original');
	await runtime.setMode('video-source', 'proxy');
	older.reject(new Error('older refresh failed'));
	await failed;
	assert.equal(runtime.mode('video-source'), 'proxy');
});

test('a failed mode refresh falls back past an already failed selection', async () => {
	const owner = ownerFixture(attachment());
	const older = deferred<void>(), newer = deferred<void>();
	let refreshes = 0;
	owner.reload = () => ++refreshes === 1 ? older.promise : newer.promise;
	const runtime = build(owner);
	const first = assert.rejects(runtime.setMode('video-source', 'proxy'), /older refresh failed/u);
	const second = assert.rejects(runtime.setMode('video-source', 'original'), /newer refresh failed/u);
	older.reject(new Error('older refresh failed'));
	await first;
	newer.reject(new Error('newer refresh failed'));
	await second;
	assert.equal(runtime.mode('video-source'), 'auto');
});

test('repeating a pending mode follows its original refresh outcome', async () => {
	const owner = ownerFixture(attachment());
	const refresh = deferred<void>();
	owner.reload = () => refresh.promise;
	const runtime = build(owner);
	const first = assert.rejects(runtime.setMode('video-source', 'proxy'), /refresh failed/u);
	const repeated = assert.rejects(runtime.setMode('video-source', 'proxy'), /refresh failed/u);
	refresh.reject(new Error('refresh failed'));
	await Promise.all([first, repeated]);
	assert.equal(owner.refreshes, 1);
	assert.equal(runtime.mode('video-source'), 'auto');
});

test('proxy preview mode and pressure follow their project when source IDs are shared', async () => {
	const owner = ownerFixture(attachment());
	const runtime = build(owner);
	const firstProject = owner.project;
	await runtime.setMode('video-source', 'original');
	await runtime.reportPreviewPressure('video-source', HEAVY);
	owner.advance(); owner.project.id = 'other-project';
	assert.deepEqual([runtime.mode('video-source'), runtime.pressure('video-source')], ['auto', null]);
	await runtime.setMode('video-source', 'proxy');
	owner.project = firstProject;
	assert.deepEqual([runtime.mode('video-source'), runtime.pressure('video-source')], ['original', HEAVY]);
});

test('preview trust reports unavailable without an attachment and unverified without a resolver', () => {
	const owner = ownerFixture(null);
	const runtime = build(owner);
	assert.equal(runtime.previewTrust('video-source'), 'unavailable');
	owner.replaceProxy(attachment());
	assert.equal(runtime.previewTrust('video-source'), 'unverified');
});

test('a pressure report is ignored outside Auto and withdrawn when it cannot land', async () => {
	const owner = ownerFixture(attachment());
	const runtime = build(owner);
	assert.equal(runtime.pressure('video-source'), null);
	await runtime.setMode('video-source', 'original');
	await runtime.reportPreviewPressure('video-source', HEAVY);
	assert.equal(owner.refreshes, 1, 'an explicit mode is never overridden by pressure');
	assert.deepEqual(runtime.pressure('video-source'), HEAVY);
	const failing = ownerFixture(attachment());
	failing.reload = async () => { throw new Error('planned pressure refresh failure'); };
	const failingRuntime = build(failing);
	await assert.rejects(failingRuntime.reportPreviewPressure('video-source', HEAVY),
		/planned pressure refresh failure/u);
	assert.equal(failingRuntime.pressure('video-source'), null);
});

test('a failed pressure refresh cannot restore an older failed sample', async () => {
	const owner = ownerFixture(attachment());
	const older = deferred<void>(), newer = deferred<void>();
	let refreshes = 0;
	owner.reload = () => ++refreshes === 1 ? older.promise : newer.promise;
	const runtime = build(owner);
	const first = assert.rejects(runtime.reportPreviewPressure('video-source', HEAVY), /older pressure failed/u);
	const second = assert.rejects(runtime.reportPreviewPressure('video-source', {
		droppedFrameRatio: 0, decodeQueueDepth: 0, viewportScale: 1,
	}), /newer pressure failed/u);
	older.reject(new Error('older pressure failed'));
	await first;
	newer.reject(new Error('newer pressure failed'));
	await second;
	assert.equal(runtime.pressure('video-source'), null);
});

test('samples in the same pressure range share their pending refresh failure', async () => {
	const owner = ownerFixture(attachment());
	const refresh = deferred<void>();
	owner.reload = () => refresh.promise;
	const runtime = build(owner);
	const first = assert.rejects(runtime.reportPreviewPressure('video-source', HEAVY), /pressure refresh failed/u);
	const repeated = assert.rejects(runtime.reportPreviewPressure('video-source', { ...HEAVY, droppedFrameRatio: 0.6 }), /pressure refresh failed/u);
	refresh.reject(new Error('pressure refresh failed'));
	await Promise.all([first, repeated]);
	assert.equal(owner.refreshes, 1);
	assert.equal(runtime.pressure('video-source'), null);
});

test('generation and existing-body attachment refuse a source that already carries a proxy', async () => {
	const owner = ownerFixture(attachment());
	let schedulers = 0;
	const counted = (): unknown => { schedulers += 1; return scheduler()(); };
	const runtime = build(owner, { createScheduler: counted, createAttachExistingScheduler: counted });
	const refusal = { name: 'RangeError', message: 'Source video-source already has a proxy; use Regenerate.' };
	await assert.rejects(runtime.generate('video-source'), refusal);
	await assert.rejects(runtime.attachExisting('video-source', new Blob(['proxy'])), refusal);
	assert.equal(schedulers, 0, 'a refused publication never builds work');
});

test('an already aborted operation refuses before any scheduler exists', async () => {
	let schedulers = 0;
	const runtime = build(ownerFixture(null), {
		createScheduler: () => { schedulers += 1; return scheduler()(); },
	});
	const abort = new AbortController();
	const reason = new Error('the operator cancelled the proxy');
	abort.abort(reason);
	await assert.rejects(runtime.generate('video-source', { signal: abort.signal }),
		(error: unknown) => error === reason);
	assert.equal(schedulers, 0);
});

test('an abort that lands after the scheduler resolves still refuses publication', async () => {
	const owner = ownerFixture(null);
	const abort = new AbortController();
	let disposals = 0;
	const runtime = build(owner, { createScheduler: scheduler(
		async () => { abort.abort(new DOMException('cancelled', 'AbortError')); },
		() => { disposals += 1; },
	) });
	await assert.rejects(runtime.generate('video-source', { signal: abort.signal }),
		(error: Error) => error.name === 'AbortError');
	assert.equal(owner.refreshes, 0, 'a cancelled publication never reaches the visual');
	assert.equal(disposals, 1, 'the abort listener and the finally clause share one disposal');
});

test('detaching without a command builder commits the default detach command once', async () => {
	const owner = ownerFixture(attachment());
	const commands: Record<string, unknown>[] = [];
	owner.commit = (command) => { commands.push(command as Record<string, unknown>); owner.detachProxy(); };
	const runtime = build(owner);
	await runtime.detach('video-source');
	assert.equal(commands.length, 1);
	assert.equal(commands[0]!.type, 'framescaper/video-proxy-detach');
	assert.equal(commands[0]!.sourceId, 'video-source');
	assert.equal((commands[0]!.expectedAttachment as Record<string, unknown>).storageKey, PROXY_KEY);
	assert.equal(owner.refreshes, 1);
	await runtime.detach('video-source');
	assert.equal(commands.length, 1, 'a source without a proxy has nothing to detach');
	assert.equal(owner.refreshes, 1);
});

for (const operation of ['generate', 'detach'] as const) {
	test(`published proxy ${operation} does not refresh the visual of a same-ID reactivation`, async () => {
		const owner = ownerFixture(operation === 'detach' ? attachment() : null);
		const generation = new EditorProjectGeneration();
		generation.activate('proxy-project');
		Object.assign(owner.owner, {
			captureProjectGeneration: generation.capture.bind(generation),
			assertProjectGeneration: generation.assertCurrent.bind(generation),
		});
		let publications = 0;
		const reactivate = () => { publications += 1; generation.activate('proxy-project'); };
		owner.commit = async () => { owner.detachProxy(); reactivate(); };
		const runtime = build(owner, { createScheduler: scheduler(async () => { owner.replaceProxy(attachment()); reactivate(); }) });
		await runtime[operation]('video-source');
		assert.equal(publications, 1);
		assert.equal(owner.refreshes, 0);
	});
}

test('regenerating a source without a proxy generates one without a cleanup claim', async () => {
	const owner = ownerFixture(null);
	let claims = 0;
	const requests: FramescaperCapturedVideoProxyRequest[] = [];
	await build(owner, {
		cleanup: stubCleanup({ prepareReplacement: async () => { claims += 1; return {}; } }),
		createScheduler: scheduler(async (request) => { requests.push(request); }),
	}).regenerate('video-source');
	assert.equal(claims, 0);
	assert.equal(requests.length, 1);
	assert.equal(requests[0]!.expectedProxyAttachment, undefined);
	assert.equal(owner.refreshes, 1);
});

for (const activatedId of ['proxy-project', 'another-project']) {
	test(`regeneration retires its journal claim when ${activatedId} activates during preflight`, async () => {
		const owner = ownerFixture(attachment());
		const generation = new EditorProjectGeneration();
		generation.activate('proxy-project');
		Object.assign(owner.owner, {
			captureProjectGeneration: generation.capture.bind(generation),
			assertProjectGeneration: generation.assertCurrent.bind(generation),
		});
		const claim = { id: 'outgoing-regeneration' };
		const cancelled: unknown[] = [];
		const requests: FramescaperCapturedVideoProxyRequest[] = [];
		const runtime = build(owner, {
			cleanup: stubCleanup({
				prepareReplacement: async () => {
					owner.advance(); owner.project.id = activatedId; generation.activate(activatedId);
					return claim;
				},
				cancel: async (outgoing: unknown) => { cancelled.push(outgoing); },
			}),
			createScheduler: scheduler(async request => { requests.push(request); }),
		});
		await assert.rejects(runtime.regenerate('video-source'), { name: 'AbortError' });
		assert.deepEqual(requests, []);
		assert.deepEqual(cancelled, [claim]);
		assert.equal(owner.refreshes, 0);
	});
}

test('a regeneration that fails after the attachment changed reclaims the replaced bodies', async () => {
	const owner = ownerFixture(attachment());
	const deleted: string[] = [];
	await assert.rejects(build(owner, {
		cleanup: cleanupFixture(owner, deleted),
		createScheduler: scheduler(async () => {
			owner.replaceProxy(attachment('78', '9a'));
			throw new Error('planned publication failure');
		}),
	}).regenerate('video-source'), /planned publication failure/u);
	assert.deepEqual(deleted, [PROXY_KEY, TIMING_KEY]);
});

for (const departure of ['source removal', 'project close'] as const) {
	test(`regeneration settles its journal after ${departure} and preserves the scheduler error`, async () => {
		const owner = ownerFixture(attachment());
		const failure = new Error('publication failed while retiring the source');
		const claim = { id: 'retired-regeneration' };
		const settlements: unknown[] = [];
		const cancelled: unknown[] = [];
		const runtime = build(owner, {
			cleanup: stubCleanup({
				prepareReplacement: async () => claim,
				cancel: async (outgoing: unknown) => { cancelled.push(outgoing); },
				settle: async (outgoing: unknown, project: unknown) => { settlements.push([outgoing, project]); },
			}),
			createScheduler: scheduler(async () => {
				if (departure === 'source removal') {
					owner.advance(); owner.project.sources = [];
				} else Object.assign(owner, { project: null });
				throw failure;
			}),
		});
		await assert.rejects(runtime.regenerate('video-source'), error => error === failure);
		assert.deepEqual(settlements, [[claim, departure === 'source removal' ? owner.project : undefined]]);
		assert.deepEqual(cancelled, []);
	});
}

test('a cleanup coordinator that cannot cancel or settle reports both failures together', async () => {
	const mutation = new Error('planned publication failure');
	const cancelFailure = new Error('planned cancellation failure');
	await assert.rejects(build(ownerFixture(attachment()), {
		cleanup: stubCleanup({ cancel: async () => { throw cancelFailure; } }),
		createScheduler: scheduler(async () => { throw mutation; }),
	}).regenerate('video-source'), (error: AggregateError) => {
		assert.equal(error.name, 'AggregateError');
		assert.deepEqual(error.errors, [mutation, cancelFailure]);
		assert.equal(error.cause, mutation);
		assert.match(error.message, /cleanup intent could not be cancelled/u);
		return true;
	});
	const settleFailure = new Error('planned settlement failure');
	const settling = ownerFixture(attachment());
	await assert.rejects(build(settling, {
		cleanup: stubCleanup({ settle: async () => { throw settleFailure; } }),
		createScheduler: scheduler(async () => {
			settling.replaceProxy(attachment('78', '9a'));
			throw mutation;
		}),
	}).regenerate('video-source'), (error: AggregateError) => {
		assert.deepEqual(error.errors, [mutation, settleFailure]);
		assert.match(error.message, /body cleanup remains recoverable/u);
		return true;
	});
});
