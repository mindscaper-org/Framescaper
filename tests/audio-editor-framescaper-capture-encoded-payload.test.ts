/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
	createFixture, encodedOnlySessionRequest, encodedPacket, restartedCoordinator,
} from './helpers/framescaper-capture-creation-recovery-fixture.ts';

test('capture spool snapshots exact packet bytes without staging an ordinary buffer copy', async (context) => {
	const fixture = createFixture();
	const session = await restartedCoordinator(fixture).create(encodedOnlySessionRequest());
	const packetParts: BlobPart[] = [];
	const NativeBlob = globalThis.Blob;
	globalThis.Blob = new Proxy(NativeBlob, {
		construct(target, args: ConstructorParameters<typeof Blob>, newTarget) {
			const [parts = []] = args;
			packetParts.push(...parts.filter((part) => part instanceof Uint8Array));
			return Reflect.construct(target, args, newTarget);
		},
	});
	context.after(() => { globalThis.Blob = NativeBlob; });

	const first = new Uint8Array(new ArrayBuffer(7), 2, 3);
	const second = new Uint8Array(new SharedArrayBuffer(7), 2, 3);
	const resizableBuffer = Reflect.construct(ArrayBuffer, [7, { maxByteLength: 14 }]) as ArrayBuffer;
	const third = new Uint8Array(resizableBuffer, 2, 3);
	first.set([1, 2, 3]);
	second.set([4, 5, 6]);
	third.set([7, 8, 9]);
	await session.append({ ...encodedPacket(), bytes: first });
	await session.append({ ...encodedPacket(), bytes: second, sequence: 1, presentationTimeUs: 1_000 });
	await session.append({ ...encodedPacket(), bytes: third, sequence: 2, presentationTimeUs: 2_000 });

	assert.equal(packetParts.length, 3);
	const [ordinary, shared, resizable] = packetParts;
	assert.ok(ordinary instanceof Uint8Array);
	assert.ok(shared instanceof Uint8Array);
	assert.ok(resizable instanceof Uint8Array);
	assert.equal(ordinary.buffer, first.buffer);
	assert.equal(ordinary.byteOffset, first.byteOffset);
	assert.equal(ordinary.byteLength, first.byteLength);
	assert.ok(shared.buffer instanceof ArrayBuffer);
	assert.equal(shared.byteLength, second.byteLength);
	assert.notEqual(resizable.buffer, resizableBuffer);
	assert.equal(resizable.byteLength, third.byteLength);
	first.fill(0);
	second.fill(0);
	third.fill(0);

	const spool = await fixture.encodedSpools.load('project-capture', 'camera-spool');
	assert.ok(spool);
	const persisted: number[][] = [];
	for await (const chunk of fixture.encodedSpools.read(spool)) {
		persisted.push([...new Uint8Array(await chunk.payload.arrayBuffer())]);
	}
	assert.deepEqual(persisted, [[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
});
