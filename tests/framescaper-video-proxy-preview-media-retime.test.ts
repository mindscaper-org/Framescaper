/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, waitFor } from './helpers/async-test-control.ts';
import { validateVideoTimingAssetBytes, VIDEO_TIMING_ASSET_MIME_TYPE } from '../src/common/editor/video-timing-asset.ts';
import { createFramescaperVideoProxyActions } from '../src/framescaper/editor-video-proxy-actions-retime.ts';
import { createFramescaperProxyPreviewCapability, sameFramescaperVideoProxyAttachment } from '../src/framescaper/editor-video-proxy-preview-media-retime.ts';
import { PROXY_BYTES, PROXY_KEY, FRAME_RATE, PROXY_TIMING, ORIGINAL_TIMING, TIMING_KEY, PRESSURE, CALM, attachment, videoSource, bodies, harness, unavailable } from './helpers/framescaper-video-proxy-preview-fixture.ts';

test('a verified attachment resolves to a frozen proxy body in forced proxy mode', async () => {
	const rig = harness({ mode: 'proxy' });

	const media = await rig.resolve();

	assert.ok(media);
	assert.equal(media.mediaKind, 'proxy');
	assert.equal(media.body.size, PROXY_BYTES.byteLength);
	assert.equal(media.body.type, 'video/mp4');
	assert.equal(Object.isFrozen(media), true);
	assert.deepEqual(rig.state.loads, [PROXY_KEY, TIMING_KEY]);
	assert.deepEqual(rig.state.loadSignals, [undefined, undefined]);
	assert.deepEqual(rig.state.originalLoads, []);
	assert.deepEqual(rig.state.originalSignals, []);
	assert.deepEqual(rig.state.modeIds, ['source-1']);
	assert.deepEqual(rig.state.trust, ['unverified', 'verified']);
});

test('explicit Proxy preview completes independently of the linked original body', async () => {
	const original = deferred<null>();
	let openedOriginal = false;
	const rig = harness({ mode: 'proxy', owned: null, linked() {
		openedOriginal = true;
		return original.promise;
	} });
	const work = rig.resolve();
	try {
		await waitFor(() => openedOriginal || rig.state.loads.length > 0, 'preview starts media custody');
		assert.equal(openedOriginal, false);
		assert.deepEqual(rig.state.originalLoads, []);
		const media = await work;
		assert.equal(media?.mediaKind, 'proxy');
		assert.ok(media);
		assert.deepEqual(new Uint8Array(await media.body.arrayBuffer()), PROXY_BYTES);
	} finally {
		original.resolve(null);
		await work;
	}
});

test('preview authenticates its retained timing body using one byte read', async context => {
	assert.notEqual(PROXY_TIMING.bytes.byteLength, PROXY_BYTES.byteLength);
	const readArrayBuffer = Blob.prototype.arrayBuffer;
	let timingReads = 0;
	context.mock.method(Blob.prototype, 'arrayBuffer', function (this: Blob) {
		if (this.size === PROXY_TIMING.bytes.byteLength) timingReads++;
		return readArrayBuffer.call(this);
	});
	const rig = harness({ mode: 'auto', pressures: [PRESSURE, PRESSURE] });
	const media = await rig.resolve();
	assert.equal(media?.mediaKind, 'proxy');
	assert.equal(timingReads, 1);
});

test('an unsupported native ProRes proxy keeps Auto on the original and refuses strict Proxy', async () => {
	const proxyAttachment = attachment({
		mimeType: 'video/quicktime', generatorId: 'framescaper-native-media-host',
		recipeId: 'framescaper-native-prores-proxy-mov-v1',
	});
	const body = new Blob([PROXY_BYTES], { type: 'video/quicktime' });
	let capabilityChecks = 0;
	const canPreviewProxy = createFramescaperProxyPreviewCapability(() => {
		capabilityChecks += 1;
		return false;
	});
	const setup = {
		source: videoSource({ proxyAttachment }), bodies: bodies({ [PROXY_KEY]: body }),
		canPreviewProxy, pressures: [PRESSURE, PRESSURE],
	};
	const auto = harness(setup);
	assert.equal(await auto.resolve(), null);
	assert.deepEqual(auto.state.loads, []);
	assert.equal(auto.state.trust.at(-1), 'decoder-unavailable');

	const strict = harness({ ...setup, mode: 'proxy' });
	await assert.rejects(strict.resolve(), /cannot preview the attached ProRes proxy/u);
	assert.deepEqual(strict.state.loads, []);

	const capable = harness({ ...setup, mode: 'proxy', canPreviewProxy: createFramescaperProxyPreviewCapability(() => true) });
	assert.equal((await capable.resolve())?.mediaKind, 'proxy');
	const otherCodec = harness({ mode: 'proxy', canPreviewProxy });
	assert.equal((await otherCodec.resolve())?.mediaKind, 'proxy');
	assert.equal(capabilityChecks, 1);
});

test('an unsupported proxy selection refuses before reloading an active original', async () => {
	const source = videoSource({ proxyAttachment: attachment({ recipeId: 'framescaper-native-prores-proxy-mov-v1' }) });
	let refreshes = 0;
	const action = createFramescaperVideoProxyActions({
		owner: {
			project: { schemaFamily: 'framescaper', schemaVersion: 1, id: 'project-1', sources: [source] },
			actions: { edit: {}, projectBin: {}, video: { reloadSourceVisual: () => { refreshes += 1; } } },
		},
		cleanup: { prepareReplacement() {}, cancel() {}, settle() {} },
		createScheduler() { throw new Error('Unexpected proxy generation.'); },
		canPreviewProxy: createFramescaperProxyPreviewCapability(() => false),
	} as never);
	await assert.rejects(action.setMode('source-1', 'proxy'), /cannot preview the attached ProRes proxy/u);
	await action.reportPreviewPressure('source-1', PRESSURE);
	assert.equal(action.mode('source-1'), 'auto');
	assert.equal(refreshes, 0);
});

test('a detached published project view retains the captured live project generation', async () => {
	const rig = harness({ mode: 'proxy' });
	rig.state.publishedView = Object.freeze(structuredClone(rig.request.project));
	assert.notEqual(rig.state.publishedView, rig.request.project);
	assert.equal((await rig.resolve())?.mediaKind, 'proxy');
	assert.deepEqual(rig.state.trust, ['unverified', 'verified']);
});

test('a replaced original retires a proxy in flight even when its body keys stay the same', async () => {
	const rig = harness({ mode: 'proxy' });
	const replacementDigest = 'c'.repeat(64);
	rig.state.onLoad = (key) => {
		if (key !== TIMING_KEY) return;
		rig.state.publishedView = {
			...rig.request.project,
			sources: [videoSource({
				contentSha256: replacementDigest,
				proxyAttachment: attachment({ originalSha256: replacementDigest }),
			})],
		};
	};

	await assert.rejects(rig.resolve(), { name: 'AbortError' });
	assert.deepEqual(rig.state.trust, ['unverified']);
});

test('proxy trust follows an exact detached attachment and refuses a changed binding', () => {
	const current = attachment();
	assert.equal(sameFramescaperVideoProxyAttachment(current, structuredClone(current)), true);
	assert.equal(sameFramescaperVideoProxyAttachment(current, attachment({ sha256: 'c'.repeat(64) })), false);
	assert.equal(sameFramescaperVideoProxyAttachment(current, null), false);
});

test('auto mode keeps an available original and never reads a proxy body', async () => {
	const rig = harness({ mode: 'auto' });

	assert.equal(await rig.resolve(), null);
	assert.deepEqual(rig.state.loads, []);
	assert.deepEqual(rig.state.originalLoads, ['media/source-1']);
	assert.deepEqual(rig.state.trust, ['unverified']);
});

test('Auto opens an available owned original once and hands it to playback', async () => {
	const body = new Blob(['original']);
	const rig = harness({ mode: 'auto', owned: body });
	const service = rig.createVisualService();
	try {
		const media = await service.activateVideoSource(rig.request.source as unknown as Parameters<typeof service.activateVideoSource>[0]);
		assert.equal(media?.mediaUrl, 'blob:preview');
		assert.equal(service.getVideoSourceVisualData('source-1', { sourceMonitor: true })?.sourceMonitorBlob, body);
		assert.deepEqual(rig.state.originalLoads, ['media/source-1']);
		assert.deepEqual(rig.state.loads, []);
	} finally { await service.dispose(); }
});

test('Auto chooses a ranged linked original without materializing another copy', async () => {
	let materializations = 0;
	let releases = 0;
	const rig = harness({ mode: 'auto', owned: null, linked() {
		materializations += 1;
		return { blob: new Blob(['linked original']) };
	} });
	const service = rig.createVisualService(async () => ({
		mediaUrl: 'linked:range', binding: null, release() { releases += 1; },
	}));
	try {
		const media = await service.activateVideoSource(rig.request.source as unknown as Parameters<typeof service.activateVideoSource>[0]);
		assert.equal(media?.mediaUrl, 'linked:range');
		assert.equal(materializations, 0);
		assert.equal(releases, 0);
		assert.deepEqual(rig.state.originalLoads, ['media/source-1']);
	} finally { await service.dispose(); }
	assert.equal(releases, 1);
});

test('Auto releases its probed ranged original when pressure makes the proxy preferable', async () => {
	let releases = 0;
	const rig = harness({ mode: 'auto', owned: null, pressures: [CALM, PRESSURE, PRESSURE] });
	const service = rig.createVisualService(async () => ({
		mediaUrl: 'linked:range', binding: null, release() { releases += 1; },
	}));
	try {
		const media = await service.activateVideoSource(rig.request.source as unknown as Parameters<typeof service.activateVideoSource>[0]);
		assert.equal(media?.mediaKind, 'proxy');
		assert.equal(media?.mediaUrl, 'blob:preview');
		assert.equal(releases, 1);
	} finally { await service.dispose(); }
	assert.equal(releases, 1);
});

test('original mode declines the attachment before any store is consulted', async () => {
	const rig = harness({ mode: 'original' });

	assert.equal(await rig.resolve(), null);
	assert.deepEqual(rig.state.loads, []);
	assert.deepEqual(rig.state.originalLoads, []);
	assert.deepEqual(rig.state.trust, ['unverified']);
});

test('auto mode serves the verified proxy while playback pressure is reported', async () => {
	const rig = harness({ mode: 'auto', pressures: [PRESSURE, PRESSURE] });

	const media = await rig.resolve();

	assert.equal(media?.mediaKind, 'proxy');
	assert.equal(media?.body.size, PROXY_BYTES.byteLength);
	assert.deepEqual(rig.state.trust, ['unverified', 'verified']);
	assert.equal(rig.state.pressureCalls, 2);
});

test('Auto under sustained pressure verifies the proxy without waiting on the linked original', async () => {
	const original = deferred<null>();
	let openedOriginal = false;
	const rig = harness({ mode: 'auto', pressures: [PRESSURE, PRESSURE], owned: null, linked() {
		openedOriginal = true;
		return original.promise;
	} });
	const work = rig.resolve();
	try {
		await waitFor(() => openedOriginal || rig.state.loads.length > 0, 'Auto selects a preview body');
		assert.equal(openedOriginal, false);
		assert.deepEqual(rig.state.originalLoads, []);
		assert.equal((await work)?.mediaKind, 'proxy');
	} finally {
		original.resolve(null);
		await work;
	}
});

test('Auto can keep the verified proxy if pressure returns during a delayed original probe', async () => {
	const rig = harness({ mode: 'auto', pressures: [PRESSURE, CALM, PRESSURE] });
	assert.equal((await rig.resolve())?.mediaKind, 'proxy');
	assert.deepEqual(rig.state.originalLoads, ['media/source-1']);
});

test('pressure that clears while the bodies are verified declines the verified proxy', async () => {
	const rig = harness({ mode: 'auto', pressures: [PRESSURE, CALM] });

	assert.equal(await rig.resolve(), null);
	assert.deepEqual(rig.state.loads, [PROXY_KEY, TIMING_KEY]);
	assert.deepEqual(rig.state.trust, ['unverified', 'verified']);
});

test('auto mode serves the verified proxy when no original is retained', async () => {
	const rig = harness({ mode: 'auto', owned: null });

	const media = await rig.resolve();

	assert.equal(media?.mediaKind, 'proxy');
	assert.deepEqual(rig.state.trust, ['unverified', 'verified']);
});

test('a resolvable linked original keeps auto mode on the original', async () => {
	const kept = harness({ mode: 'auto', owned: null, linked: () => ({ blob: new Blob(['linked']) }) });
	const unresolved = harness({ mode: 'auto', owned: null, linked: () => null });

	assert.equal(await kept.resolve(), null);
	assert.deepEqual(kept.state.loads, []);
	assert.equal((await unresolved.resolve())?.mediaKind, 'proxy');
});

test('a missing owned body still lets Auto find its linked original', async () => {
	let linkedReads = 0;
	const rig = harness({ mode: 'auto', ownedThrows: new DOMException('No owned copy', 'NotFoundError'), linked() {
		linkedReads += 1;
		return { blob: new Blob(['linked original']) };
	} });
	assert.equal(await rig.resolve(), null);
	assert.equal(linkedReads, 1);
	assert.deepEqual(rig.state.loads, []);
});

test('an original store that fails is read as offline rather than fatal', async () => {
	const owned = harness({ mode: 'auto', ownedThrows: true });
	const link = harness({
		mode: 'auto',
		owned: null,
		linked: () => { throw new Error('The linked original binding is unreadable.'); },
	});

	assert.equal((await owned.resolve())?.mediaKind, 'proxy');
	assert.equal((await link.resolve())?.mediaKind, 'proxy');
});

test('an attachment bound to a different original digest is refused as stale', async () => {
	const auto = harness({ mode: 'auto', source: videoSource({ contentSha256: 'd'.repeat(64) }) });
	const forced = harness({ mode: 'proxy', source: videoSource({ contentSha256: 'd'.repeat(64) }) });

	assert.equal(await auto.resolve(), null);
	assert.deepEqual(auto.state.trust, ['unverified', 'stale']);
	assert.deepEqual(auto.state.originalLoads, []);
	await assert.rejects(() => forced.resolve(), unavailable('attachment-stale'));
});

test('a proxy body the store cannot produce fails verification', async () => {
	const missing = bodies();
	missing.delete(PROXY_KEY);
	const forced = harness({ mode: 'proxy', bodies: missing });
	const auto = harness({ mode: 'auto', bodies: missing, pressures: [PRESSURE, PRESSURE] });

	await assert.rejects(
		() => forced.resolve(),
		unavailable('verification-failed', /proxy body .* is missing/u),
	);
	assert.equal(await auto.resolve(), null);
	assert.deepEqual(auto.state.trust, ['unverified', 'unavailable']);
});

test('a proxy body that fails its digest or MIME binding is refused', async () => {
	const rewritten = new Blob([PROXY_BYTES.slice().fill(9)], { type: 'video/mp4' });
	const retyped = new Blob([PROXY_BYTES], { type: 'video/quicktime' });

	for (const body of [rewritten, retyped]) {
		const rig = harness({ mode: 'proxy', bodies: bodies({ [PROXY_KEY]: body }) });
		await assert.rejects(
			() => rig.resolve(),
			unavailable('verification-failed', /failed its immutable binding/u),
		);
	}
});

test('a timing body of the wrong length is refused before it is decoded', async () => {
	const truncated = new Blob([PROXY_TIMING.bytes.slice(0, 40)], { type: VIDEO_TIMING_ASSET_MIME_TYPE });
	const rig = harness({ mode: 'proxy', bodies: bodies({ [TIMING_KEY]: truncated }) });

	await assert.rejects(
		() => rig.resolve(),
		unavailable('verification-failed', /timing body .* is 40 bytes, not 56/u),
	);
	assert.deepEqual(rig.state.loads, [PROXY_KEY, TIMING_KEY]);
});

test('a same-size timing body still must match its immutable digest and MIME', async () => {
	const corrupted = new Blob([PROXY_TIMING.bytes.slice().fill(9)], { type: VIDEO_TIMING_ASSET_MIME_TYPE });
	const retyped = new Blob([PROXY_TIMING.bytes.slice()], { type: 'application/octet-stream' });
	for (const body of [corrupted, retyped]) {
		const rig = harness({ mode: 'proxy', bodies: bodies({ [TIMING_KEY]: body }) });
		await assert.rejects(() => rig.resolve(), unavailable('verification-failed', /immutable (?:digest|MIME) binding/u));
	}
});

test('proxy timing that does not own the original boundaries fails conformance', async () => {
	const rate = { num: 30, den: 1 };
	const rebased = harness({
		mode: 'proxy',
		source: videoSource({ frameRate: rate, timingDecision: { mode: 'conform-cfr-at-ingest', rate } }),
	});
	const recounted = harness({ mode: 'proxy', source: videoSource({ sourceFrameCount: 4 }) });

	await assert.rejects(
		() => rebased.resolve(),
		unavailable('verification-failed', /boundary 1 does not conform exactly/u),
	);
	await assert.rejects(
		() => recounted.resolve(),
		unavailable('verification-failed', /frame counts must match exactly/u),
	);
});

test('an exact-timing original without a verified timing index refuses the proxy', async () => {
	const rig = harness({
		mode: 'proxy',
		source: videoSource({
			timingAsset: { ...ORIGINAL_TIMING.reference },
			timingDecision: { mode: 'exact', rate: FRAME_RATE },
		}),
	});

	await assert.rejects(
		() => rig.resolve(),
		unavailable('verification-failed', /source-1 has no verified original timing index/u),
	);
});

test('an exact-timing original verified against its own asset conforms with the proxy', async () => {
	const index = validateVideoTimingAssetBytes({ ...ORIGINAL_TIMING.reference }, ORIGINAL_TIMING.bytes);
	const rig = harness({
		mode: 'proxy',
		sourceTimingIndex: index,
		source: videoSource({
			timingAsset: { ...ORIGINAL_TIMING.reference },
			timingDecision: { mode: 'exact', rate: FRAME_RATE },
		}),
	});

	const media = await rig.resolve();

	assert.equal(media?.mediaKind, 'proxy');
	assert.deepEqual(rig.state.trust, ['unverified', 'verified']);
});

test('a source without a persisted timing decision cannot be conformed', async () => {
	const rig = harness({ mode: 'proxy', source: videoSource({ timingDecision: null }) });

	await assert.rejects(
		() => rig.resolve(),
		unavailable('verification-failed', /timingDecision must be an object/u),
	);
});

test('a retired preview cannot publish trust or begin a media read', async () => {
	const rig = harness({ mode: 'proxy' });
	rig.state.project = { ...rig.request.project };
	await assert.rejects(rig.resolve(), { name: 'AbortError' });
	assert.deepEqual(rig.state.trust, []);
	assert.deepEqual(rig.state.loads, []);
});

test('retiring Auto during its owned-original probe prevents a linked original read', async () => {
	const original = deferred<null>();
	let linkedReads = 0;
	const rig = harness({ mode: 'auto', owned: original.promise, linked() {
		linkedReads += 1;
		return { blob: new Blob(['linked']) };
	} });
	const work = rig.resolve();
	await waitFor(() => rig.state.originalLoads.length === 1, 'preview opens the owned original');
	rig.state.project = { ...rig.request.project };
	original.resolve(null);
	await assert.rejects(work, { name: 'AbortError' });
	assert.equal(linkedReads, 0);
	assert.deepEqual(rig.state.loads, []);
	assert.deepEqual(rig.state.trust, ['unverified']);
});

test('a project replaced while the bodies are read refuses the proxy', async () => {
	const swapped = harness({ mode: 'proxy' });
	swapped.state.onLoad = (storageKey) => {
		if (storageKey === TIMING_KEY) swapped.state.project = { ...swapped.request.project };
	};
	const dropped = harness({ mode: 'proxy' });
	dropped.state.onLoad = (storageKey) => {
		if (storageKey !== TIMING_KEY) return;
		dropped.state.project = {
			...dropped.request.project,
			sources: [{ ...dropped.request.source, proxyAttachment: null }],
		};
	};

	await assert.rejects(swapped.resolve(), { name: 'AbortError' });
	await assert.rejects(dropped.resolve(), { name: 'AbortError' });
	assert.deepEqual(swapped.state.trust, ['unverified']);
	assert.deepEqual(dropped.state.trust, ['unverified']);
});

test('an aborted preview rethrows the abort reason instead of reporting the proxy unavailable', async () => {
	const early = new AbortController();
	const earlyReason = new Error('The preview was superseded.');
	const pending = harness({ mode: 'proxy', signal: early.signal });
	early.abort(earlyReason);

	await assert.rejects(() => pending.resolve(), (error: unknown) => error === earlyReason);
	assert.deepEqual(pending.state.trust, []);
	assert.deepEqual(pending.state.loads, []);

	const late = new AbortController();
	const lateReason = new Error('The preview was cancelled mid-verification.');
	const running = harness({ mode: 'proxy', signal: late.signal });
	running.state.onLoad = (storageKey) => { if (storageKey === TIMING_KEY) late.abort(lateReason); };

	await assert.rejects(() => running.resolve(), (error: unknown) => error === lateReason);
	assert.deepEqual(running.state.trust, ['unverified']);
	assert.deepEqual(running.state.loadSignals, [late.signal, late.signal]);
	assert.deepEqual(running.state.originalSignals, []);
});
