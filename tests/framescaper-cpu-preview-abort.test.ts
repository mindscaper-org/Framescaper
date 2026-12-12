/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createExactPreviewRenderCoordinator } from '../src/common/editor/controller/clip-video/exact-preview-render-coordinator.ts';
import { renderProductVideoCpuPreview } from '../src/common/editor/ui/workspace/product-video-cpu-preview.ts';
import type { ProductVideoVisualPreviewFrame } from '../src/common/editor/ui/workspace/product-video-visual-preview-runtime.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';

for (const action of ['supersede', 'retire'] as const) test(`CPU preview ${action} cancels and joins its held finishing render`, async () => {
	const frame: ProductVideoVisualPreviewFrame = {
		layers: [], adjustments: [], activeFreezeNodeIds: [], availablePresetIds: [],
		ledger: { requestedNodeIds: [], consumedNodeIds: [], omittedNodeIds: [] },
	};
	const coordinator = createExactPreviewRenderCoordinator(() => undefined, { mode: 'continuous' });
	const finish = deferred<void>();
	let signal: AbortSignal | undefined;
	let cancelled = false;
	renderProductVideoCpuPreview({
		coordinator, canvas: {} as HTMLCanvasElement, timelineSample: 8_008, mediaLayers: [], isCurrent: () => true,
		session: {
			requiresAsyncFrames: true, resolve: () => frame, resolveTransitionWeight: () => null, dispose() {},
			async renderExact(request) {
				signal = request.signal;
				const abort = request.signal;
				abort?.addEventListener('abort', () => { cancelled = true; finish.reject(abort.reason); }, { once: true });
				await finish.promise;
				return { frame, layers: [], renderedEffectIds: [] };
			},
		},
		updateFrame() {}, updateIssue() {}, updateOpenFx() {}, updateState() {},
		onPublished() { assert.fail('A retired CPU picture cannot publish.'); },
	});
	const retirement = coordinator[action]();
	const waitedForRender = await remainsPending(retirement);
	finish.resolve();
	await retirement;
	assert.deepEqual({ cancelled, waitedForRender, aborted: signal?.aborted === true },
		{ cancelled: true, waitedForRender: false, aborted: true });
});
