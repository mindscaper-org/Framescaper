/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { MessageChannel } from 'node:worker_threads';
import { createFramescaperOpenFxFramePortClient, type FramescaperOpenFxFramePortOfferV1, type FramescaperOpenFxRendererMessagePort } from '../src/common/editor/ui/framescaper-native-openfx-frame-client.ts';
import { nativeOpenFxFrameWorkFixture } from './helpers/native-openfx-frame-work-fixture.ts';
import { deferred } from './helpers/async-test-control.ts';

for (const planes of [1, 2]) test(`renderer captures and fingerprints a ${String(planes)}-plane OpenFX frame exactly once`, async context => {
	const plan = nativeOpenFxFrameWorkFixture(); const pixels = new Uint8Array(16).fill(7);
	const stringify = JSON.stringify; let canonicalVisits = 0;
	context.mock.method(JSON, 'stringify', (value: unknown) => { if (value === plan.project.id) canonicalVisits += 1; return stringify(value); });
	const digest = crypto.subtle.digest.bind(crypto.subtle); let digests = 0;
	context.mock.method(crypto.subtle, 'digest', async (algorithm: AlgorithmIdentifier, data: BufferSource) => { digests += 1; return digest(algorithm, data); });
	const set = Uint8Array.prototype.set; let aggregateCopies = 0;
	context.mock.method(Uint8Array.prototype, 'set', function (this: Uint8Array, values: ArrayLike<number>, offset?: number) {
		if (this.byteLength === planes * 16 && values.length === 16) aggregateCopies += 1;
		set.call(this, values, offset);
	});
	let control: { planPayload: string; inputs: { sha256: string }[]; inputBinding: { sha256: string } } | undefined;
	const client = createFramescaperOpenFxFramePortClient({ openSession: async value => {
		control = value as typeof control; throw new Error('renderer construction reached main admission');
	}, subscribeOffers: () => () => undefined, mintRequestNonce: () => 'ab'.repeat(20) });
	context.after(() => { client.dispose(); });
	await assert.rejects(client.execute({ plan, instanceId: 'effect-filter', context: 'filter', outputOrdinal: 0, requestedBackend: 'cpu',
		inputs: Array.from({ length: planes }, (_, index) => ({ name: index === 0 ? 'Source' : 'Aux', sourceRef: 'video-source', rgba: { width: 2, height: 2, pixels } })),
		standardParameters: {}, signal: new AbortController().signal }), /renderer construction reached/u);
	assert.equal(canonicalVisits, 1, 'the fingerprint already owns the exact canonical string');
	assert.equal(digests, planes === 1 ? 1 : planes + 1, 'one-plane aggregate has the identical admitted plane digest');
	assert.equal(aggregateCopies, planes === 1 ? 0 : planes);
	assert.ok(control); assert.equal(control.inputBinding.sha256, createHash('sha256').update(new Uint8Array(planes * 16).fill(7)).digest('hex'));
	assert.equal(control.inputs[0]!.sha256, createHash('sha256').update(pixels).digest('hex'));
	assert.equal(pixels.byteLength, 16, 'caller PCM stays attached');
});

test('multi-plane frame admission owns both exact pictures before hashing and avoids intermediate plane copies', async context => {
	const width = 1_920, height = 1_080, byteLength = width * height * 4;
	const first = new Uint8Array(byteLength).fill(17);
	const second = new Uint8Array(byteLength).fill(203);
	const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
	const expected = [sha256(first), sha256(second)];
	const expectedAggregate = createHash('sha256').update(first).update(second).digest('hex');
	const hashing = deferred<void>();
	const allowHash = deferred<void>();
	let digests = 0;
	const digest = crypto.subtle.digest.bind(crypto.subtle);
	context.mock.method(crypto.subtle, 'digest', async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
		if (digests++ === 0) { hashing.resolve(); await allowHash.promise; }
		return digest(algorithm, data);
	});
	let copied = 0;
	const slice = Uint8Array.prototype.slice;
	context.mock.method(Uint8Array.prototype, 'slice', function (this: Uint8Array, start?: number, end?: number) {
		const result = Reflect.apply(slice, this, [start, end]) as Uint8Array;
		if (this === first || this === second) copied += result.byteLength;
		return result;
	});
	let control: { inputs: { sha256: string }[]; inputBinding: { sha256: string } } | undefined;
	const client = createFramescaperOpenFxFramePortClient({ openSession: async value => {
		control = value as typeof control;
		throw new Error('renderer construction reached main admission');
	}, subscribeOffers: () => () => undefined, mintRequestNonce: () => 'ab'.repeat(20) });
	try {
		const done = assert.rejects(client.execute({ plan: nativeOpenFxFrameWorkFixture(), instanceId: 'effect-filter',
			context: 'filter', outputOrdinal: 0, requestedBackend: 'cpu', standardParameters: {},
			signal: new AbortController().signal,
			inputs: [first, second].map((pixels, index) => ({
				name: index === 0 ? 'Source' : 'Aux', sourceRef: 'video-source', rgba: { width, height, pixels },
			})) }), /renderer construction reached/u);
		await Promise.race([hashing.promise, done.then(() => assert.fail('the first plane digest must be held'))]);
		second.fill(55);
		allowHash.resolve();
		await done;
		context.diagnostic(`${copied} bytes allocated by intermediate caller plane slices`);
		assert.deepEqual(control?.inputs.map(input => input.sha256), expected);
		assert.equal(control?.inputBinding.sha256, expectedAggregate);
		assert.equal(copied, 0);
	} finally { allowHash.resolve(); client.dispose(); }
});

test('a closing OpenFX frame client joins cancellation on an admitted session whose port arrives late', { timeout: 5_000 }, async () => {
	const admitted = deferred<void>();
	const sendOffer = deferred<FramescaperOpenFxFramePortOfferV1>();
	const remoteCancellation = deferred<unknown>();
	const offer = { protocolVersion: 1 as const, requestNonce: 'ab'.repeat(20), sessionId: 'cd'.repeat(20) };
	const siblingOffer = { ...offer, requestNonce: 'ef'.repeat(20) };
	type OfferListener = (value: FramescaperOpenFxFramePortOfferV1, port: FramescaperOpenFxRendererMessagePort) => void;
	const listeners = new Set<OfferListener>();
	const subscribeOffers = (listener: OfferListener) => {
		listeners.add(listener);
		return () => { listeners.delete(listener); };
	};
	const channel = new MessageChannel();
	channel.port2.once('message', remoteCancellation.resolve);
	const client = createFramescaperOpenFxFramePortClient({
		openSession: () => { admitted.resolve(); return sendOffer.promise; },
		subscribeOffers,
		mintRequestNonce: () => offer.requestNonce,
	});
	let retired = false;
	const done = assert.rejects(client.execute({ plan: nativeOpenFxFrameWorkFixture(), instanceId: 'effect-filter',
		context: 'filter', outputOrdinal: 0, requestedBackend: 'cpu', standardParameters: {},
		signal: new AbortController().signal,
		inputs: [{ name: 'Source', sourceRef: 'video-source', rgba: { width: 1, height: 1, pixels: Uint8Array.of(1, 2, 3, 255) } }],
	}), /client is disposed/u).then(() => { retired = true; });
	const siblingOpening = deferred<void>();
	const declineSibling = deferred<FramescaperOpenFxFramePortOfferV1>();
	let siblingDone: Promise<void> | undefined;
	let siblingClient: ReturnType<typeof createFramescaperOpenFxFramePortClient> | undefined;
	try {
		await Promise.race([admitted.promise, done.then(() => assert.fail('native session admission must be pending'))]);
		client.dispose();
		sendOffer.resolve(offer);
		await new Promise<void>(resolve => { setImmediate(resolve); });
		assert.equal(listeners.size, 1, 'the admitted session still owns a pending MessagePort handoff');
		assert.equal(retired, false);
		siblingClient = createFramescaperOpenFxFramePortClient({
			openSession: () => { siblingOpening.resolve(); return declineSibling.promise; },
			subscribeOffers, mintRequestNonce: () => siblingOffer.requestNonce,
		});
		siblingDone = assert.rejects(siblingClient.execute({ plan: nativeOpenFxFrameWorkFixture(), instanceId: 'effect-filter',
			context: 'generator', outputOrdinal: 0, requestedBackend: 'cpu', standardParameters: {},
			signal: new AbortController().signal, inputs: [],
		}), /sibling fixture retired/u);
		await Promise.race([siblingOpening.promise, siblingDone.then(() => assert.fail('the sibling must own a nonce'))]);
		let siblingCloses = 0;
		const sibling = { close() { siblingCloses++; } } as FramescaperOpenFxRendererMessagePort;
		for (const listener of listeners) listener(siblingOffer, sibling);
		assert.equal(siblingCloses, 0, 'a retired client does not close another controller’s offer');
		for (const listener of listeners) listener(offer, channel.port1 as unknown as FramescaperOpenFxRendererMessagePort);
		assert.deepEqual(await Promise.race([remoteCancellation.promise, done.then(() => assert.fail('the remote close is still pending'))]),
			{ protocolVersion: 1, type: 'cancel', sessionId: offer.sessionId });
		assert.equal(retired, false);
	} finally {
		if (siblingDone) { declineSibling.reject(new Error('sibling fixture retired')); await siblingDone; }
		siblingClient?.dispose();
		sendOffer.resolve(offer);
		channel.port2.close();
		channel.port1.close();
		await done;
		client.dispose();
	}
	assert.equal(listeners.size, 0);
});
