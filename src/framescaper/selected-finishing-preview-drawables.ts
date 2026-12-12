/* SPDX-License-Identifier: AGPL-3.0-only */
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { digestMediaContent } from '../common/media/content-digest.ts';
import type { UnifiedExactRenderPlanV13 } from '../common/editor/unified-exact-render-plan.ts';
import type { UnifiedExactRenderPlanV16 } from '../common/editor/unified-exact-render-plan-v16.ts';
import type { createUnifiedExactRenderVisualPreviewConsumerV16 } from '../common/editor/unified-exact-render-visual-consumers-v16.ts';
import type { createUnifiedExactRenderVisualPreviewConsumerV13, UnifiedExactRenderVisualFrameEntryV13 } from '../common/editor/unified-exact-render-visual-consumers-v13.ts';
import { materializeUnifiedExactRenderVisualEntryV13, type UnifiedExactRenderVisualRgbaV13 } from '../common/editor/unified-exact-render-visual-materializer-v13.ts';
import { videoMaskMatteUsesCurrentFrameV1 } from '../common/editor/video-mask-luminance-range-v1.ts';
import type { VideoStillSourceV1 } from '../common/editor/video-visual-model-v24.ts';
import { resolveFramescaperVisualPlacementFinishing } from './visual-placement-finishing.ts';

export interface DrawableVideo {
	readonly drawable: HTMLCanvasElement;
	readonly videoWidth: number;
	readonly videoHeight: number;
	readonly readyState: 4;
	readonly currentTime: 0;
	pause(): void;
}

export async function materializeDrawables(
	plan: UnifiedExactRenderPlanV13 | UnifiedExactRenderPlanV16,
	consumer: ReturnType<typeof createUnifiedExactRenderVisualPreviewConsumerV13> | ReturnType<typeof createUnifiedExactRenderVisualPreviewConsumerV16>,
	store: AudioEditorProjectStore,
	canvas: Readonly<{ width: number; height: number }>,
	signal: AbortSignal,
	supplementalClipIds?: ReadonlySet<string>,
): Promise<Map<string, DrawableVideo>> {
	const drawables = new Map<string, DrawableVideo>();
	const soloed = plan.tracks.some(({ solo }) => solo);
	const visibleTracks = new Set(plan.tracks.filter(({ solo, hidden }) => soloed ? solo : !hidden).map(({ trackId }) => trackId));
	const startById = new Map<string, number>();
	const pendingByStart = new Map<number, Set<string>>();
	for (const node of plan.nodes) {
		if (node.kind !== 'visual' || node.placement === null || !('source' in node.authoredState)
			|| !visibleTracks.has(node.placement.trackId)) continue;
		const start = node.authoredState.clip.sequenceStartFrame;
		startById.set(node.modelId, start);
		const pending = pendingByStart.get(start) ?? new Set<string>();
		pending.add(node.modelId);
		pendingByStart.set(start, pending);
	}
	const resolved = new Map<string, UnifiedExactRenderVisualFrameEntryV13>();
	const stillCache: { last?: Readonly<{ storageKey: string; digest: string; frame: UnifiedExactRenderVisualRgbaV13 }> } = {};
	const decode = async (source: VideoStillSourceV1): Promise<UnifiedExactRenderVisualRgbaV13> => {
		const { storageKey, contentSha256: digest } = source;
		const last = stillCache.last;
		if (last?.storageKey === storageKey && last.digest === digest) return last.frame;
		last?.frame.pixels.fill(0);
		delete stillCache.last;
		const frame = await decodeStill(store, storageKey, digest, signal);
		stillCache.last = { storageKey, digest, frame };
		return frame;
	};
	try {
		for (const [modelId, start] of startById) {
			signal.throwIfAborted();
			const pending = pendingByStart.get(start);
			if (pending) {
				for (const { entries } of consumer.resolveFrame({ sequencePosition: start }).layers) {
					for (const entry of entries) if (pending.has(entry.modelId)) resolved.set(entry.modelId, entry);
				}
				pendingByStart.delete(start);
			}
			const entry = resolved.get(modelId);
			if (!entry) throw new ReferenceError(`Active V13 visual ${modelId} was not resolved.`);
			resolved.delete(modelId);
			const size = resolveFramescaperVisualPlacementFinishing(entry, canvas);
			if (supplementalClipIds?.has(modelId)) {
				// Exact supplemental execution owns the real pixels and its admission.
				// Logical diagnostics need only the declared geometry, never another
				// full-size canvas per image occurrence before that admission succeeds.
				const placeholder = rgbaDrawable({ width: 1, height: 1, pixels: new Uint8Array(4) });
				drawables.set(modelId, Object.freeze({ ...placeholder, videoWidth: size.width, videoHeight: size.height }));
				continue;
			}
			const frame = entry.modelKind === 'external-generator' ? Object.freeze({
				width: size.width, height: size.height, pixels: new Uint8Array(size.width * size.height * 4),
			}) : await materializeUnifiedExactRenderVisualEntryV13({
				...entry, masks: entry.masks.filter(graph => !videoMaskMatteUsesCurrentFrameV1(graph)),
			}, {
				targetWidth: size.width,
				targetHeight: size.height,
				decodeStill: decode,
				signal,
			});
			drawables.set(modelId, rgbaDrawable(frame));
		}
		return drawables;
	} catch (error) { disposeDrawables(drawables); throw error; }
	finally { stillCache.last?.frame.pixels.fill(0); }
}

export async function decodeStill(
	store: AudioEditorProjectStore,
	storageKey: string,
	expectedSha256: string,
	signal: AbortSignal,
): Promise<UnifiedExactRenderVisualRgbaV13> {
	signal.throwIfAborted();
	if (typeof globalThis.createImageBitmap !== 'function' || !globalThis.document?.createElement) {
		throw new Error('Selected finishing still preview requires browser image decode.');
	}
	const blob = await store.loadMediaAsset(storageKey, { signal });
	signal.throwIfAborted();
	if (!(blob instanceof Blob)) throw new Error(`Selected finishing still ${storageKey} is unavailable.`);
	const digest = await digestMediaContent(blob, { signal, joinOnAbort: true });
	signal.throwIfAborted();
	if (digest !== expectedSha256) {
		throw new RangeError(`Selected finishing still ${storageKey} failed content authentication.`);
	}
	const bitmap = await globalThis.createImageBitmap(blob);
	try {
		signal.throwIfAborted();
		const canvas = globalThis.document.createElement('canvas');
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) throw new Error('Selected finishing still decode has no 2D context.');
		context.drawImage(bitmap, 0, 0);
		const image = context.getImageData(0, 0, canvas.width, canvas.height);
		return Object.freeze({
			width: canvas.width,
			height: canvas.height,
			pixels: new Uint8Array(image.data) as Uint8Array<ArrayBuffer>,
		});
	} finally { bitmap.close(); }
}

function rgbaDrawable(frame: UnifiedExactRenderVisualRgbaV13): DrawableVideo {
	if (!globalThis.document?.createElement) throw new Error('V13 preview drawable requires a document.');
	const canvas = globalThis.document.createElement('canvas');
	canvas.width = frame.width;
	canvas.height = frame.height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('V13 preview drawable has no 2D context.');
	context.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height), 0, 0);
	return Object.freeze({
		drawable: canvas,
		videoWidth: frame.width,
		videoHeight: frame.height,
		readyState: 4 as const,
		currentTime: 0 as const,
		pause() {},
	});
}

export function disposeDrawables(drawables: Map<string, DrawableVideo>): void {
	for (const value of drawables.values()) { value.drawable.width = 0; value.drawable.height = 0; }
	drawables.clear();
}
