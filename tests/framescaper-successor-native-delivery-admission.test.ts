/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFramescaperNativeDeliverySession } from '../src/framescaper/editor-successor-native-delivery-session.ts';
import { createFramescaperSuccessorNativeSink } from '../src/framescaper/editor-successor-native-delivery-adapter.ts';
import { FRAMESCAPER_SUCCESSOR_DELIVERY_PROFILE, type FramescaperSuccessorNativeDelivery, type FramescaperSuccessorNativeReceipt } from '../src/framescaper/editor-successor-native-delivery-contract.ts';

const plan = { identity: { projectId: 'frame', revisionDigest: 'a'.repeat(64), sequenceId: 'sequence' }, width: 2, height: 2, frameRate: { num: 30, den: 1 }, firstFrame: 0, frameCount: 1 };
const receipt: FramescaperSuccessorNativeReceipt = { identity: plan.identity, frameCount: 1, byteLength: 12, sha256: 'b'.repeat(64), name: 'Published.mov', profile: FRAMESCAPER_SUCCESSOR_DELIVERY_PROFILE, audio: null };
function fixture() {
	let failCommit = true, failCancel = true, begins = 0, cancellations = 0;
	const delivery: FramescaperSuccessorNativeDelivery = { getProfile: async () => FRAMESCAPER_SUCCESSOR_DELIVERY_PROFILE, begin: async () => { begins++; return { token: 'owned' }; }, write: async () => {}, commit: async () => { if (failCommit) throw new Error('Native commit fault'); return receipt; }, cancel: async () => { cancellations++; if (failCancel) throw new Error('Native cancel fault'); } };
	return { recover() { failCommit = false; failCancel = false; }, counts: () => ({ begins, cancellations }), async run(signal: AbortSignal) {
		const sink = await createFramescaperSuccessorNativeSink(delivery, { plan, inputEncoding: 'srgb', suggestedName: 'Output.mov', signal }); assert.ok(sink);
		try { await sink.writeRgba(0, new Uint8Array(16), signal); return await sink.finish(signal); }
		catch (error) { try { await sink.abort(error); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Frame native delivery and cleanup failed.', { cause: cleanup }); } throw error; }
	} };
}

test('the first working notification already owns the native delivery slot', async () => {
	const native = fixture();
	native.recover();
	const session = createFramescaperNativeDeliverySession();
	let attempted = false;
	let closingAllowed: boolean | undefined;
	const competing: Promise<void>[] = [];
	const unsubscribe = session.subscribe(() => {
		if (!session.snapshot().working || attempted) return;
		attempted = true;
		closingAllowed = session.canClose();
		competing.push(session.run(native.run));
	});
	const primary = session.run(native.run);
	const [first, second] = await Promise.allSettled([primary, ...competing]);
	unsubscribe();
	assert.equal(first?.status, 'fulfilled');
	assert.equal(second?.status, 'rejected');
	assert.equal(closingAllowed, false);
	assert.equal(native.counts().begins, 1);
	assert.equal(session.snapshot().receipt, receipt);
	await session.dispose();
});
