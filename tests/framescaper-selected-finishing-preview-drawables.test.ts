/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { digestMediaContent } from '../src/common/media/content-digest.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { decodeStill } from '../src/framescaper/selected-finishing-preview-drawables.ts';

test('finishing still decode stops on cancellation after a retained body or bitmap arrives', async (t) => {
	const root = globalThis as unknown as Record<string, unknown>;
	const previous = { document: root.document, createImageBitmap: root.createImageBitmap };
	t.after(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete root[key];
			else root[key] = value;
		}
	});

	const blob = new Blob(['retained still']);
	const digest = await digestMediaContent(blob);
	let bitmaps = 0, closed = 0, canvases = 0;
	const reason = new Error('The preview moved to a different project.');
	const afterBody = new AbortController();
	const afterBitmap = new AbortController();
	root.document = { createElement() { canvases++; throw new Error('Cancelled decode opened a canvas.'); } };
	root.createImageBitmap = () => {
		bitmaps++;
		afterBitmap.abort(reason);
		return Promise.resolve({ width: 2, height: 2, close() { closed++; } });
	};
	const store = { loadMediaAsset: () => Promise.resolve(blob) } as unknown as AudioEditorProjectStore;
	const lateStore = { loadMediaAsset() { afterBody.abort(reason); return Promise.resolve(blob); } } as unknown as AudioEditorProjectStore;

	await assert.rejects(() => decodeStill(lateStore, 'still', digest, afterBody.signal), error => error === reason);
	assert.equal(bitmaps, 0);
	await assert.rejects(() => decodeStill(store, 'still', digest, afterBitmap.signal), error => error === reason);
	assert.equal(bitmaps, 1);
	assert.equal(closed, 1);
	assert.equal(canvases, 0);
});
