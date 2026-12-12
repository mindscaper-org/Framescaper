/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createExactPreviewRenderCoordinator } from '../src/common/editor/controller/clip-video/exact-preview-render-coordinator.ts';
import { renderProductVideoCpuPreview } from '../src/common/editor/ui/workspace/product-video-cpu-preview.ts';
import type { ProductVideoVisualPreviewFrame, ProductVideoVisualPreviewSession } from '../src/common/editor/ui/workspace/product-video-visual-preview-runtime.ts';
import { deferred } from './helpers/async-test-control.ts';

const frame: ProductVideoVisualPreviewFrame = {
	layers: [], adjustments: [], activeFreezeNodeIds: [], availablePresetIds: [],
	ledger: { requestedNodeIds: [], consumedNodeIds: [], omittedNodeIds: [] },
};

test('hard preview replacement cancels an active CPU finishing frame and joins its cleanup', async () => {
	const cleanup = deferred<void>();
	let interrupted = false;
	let released = false;
	const session: ProductVideoVisualPreviewSession = {
		requiresAsyncFrames: true,
		resolve: () => frame,
		resolveTransitionWeight: () => null,
		async renderExact({ signal, timelineSample }) {
			assert.equal(this, session);
			assert.equal(timelineSample, 12_000);
			signal?.addEventListener('abort', () => { interrupted = true; }, { once: true });
			await cleanup.promise;
			released = true;
			signal?.throwIfAborted();
			return { frame, layers: [], renderedEffectIds: [] };
		},
		dispose() {},
	};
	const coordinator = createExactPreviewRenderCoordinator(() => assert.fail('superseding owns replacement'), { mode: 'continuous' });
	const canvas = { width: 4, height: 2 } as HTMLCanvasElement;
	const published: string[] = [];
	renderProductVideoCpuPreview({ session, coordinator, canvas, timelineSample: 12_000, mediaLayers: [], isCurrent: () => true,
		updateFrame() {}, updateIssue() {}, updateOpenFx() {}, updateState: state => { published.push(state); },
		onPublished: () => { published.push('picture'); } });
	const joining = coordinator.supersede();
	try {
		assert.equal(interrupted, true, 'the CPU executor observes the exact same hard-epoch cancellation as the GPU executor');
		assert.equal(released, false, 'cleanup still holds the old resources');
	} finally {
		cleanup.resolve();
		await joining;
		await coordinator.retire();
	}
	assert.equal(released, true);
	assert.deepEqual(published, []);
});
