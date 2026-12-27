/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createVideoPreviewOriginalReader } from '../../src/common/editor/controller/document/internal/video-preview-original-reader.ts';
import { createProjectVisualService } from '../../src/common/editor/controller/document/project-visual-service.ts';
import type { ProjectVisualStore } from '../../src/common/editor/controller/document/project-visual-types.ts';
import { createVideoTimingAssetPublication, VIDEO_TIMING_ASSET_MIME_TYPE, type VideoTimingIndex } from '../../src/common/editor/video-timing-asset.ts';
import type { FramescaperVideoProxyModeRetime, FramescaperVideoProxyPressureRetime } from '../../src/framescaper/editor-video-proxy-use-policy-retime.ts';
import {
	createFramescaperVideoProxyPreviewMediaResolverRetime,
	FramescaperVideoProxyPreviewUnavailableError,
	type FramescaperVideoProxyPreviewMediaOptionsRetime,
	type FramescaperVideoProxyPreviewMediaResolverRetime,
} from '../../src/framescaper/editor-video-proxy-preview-media-retime.ts';

type Data = Record<string, unknown>;
type PreviewRequest = Parameters<FramescaperVideoProxyPreviewMediaResolverRetime>[0];
type Pressure = Readonly<FramescaperVideoProxyPressureRetime> | null;

export const PROXY_BYTES = Uint8Array.from({ length: 96 }, (_, index) => (index * 7) % 251);
const PROXY_SHA256 = createHash('sha256').update(PROXY_BYTES).digest('hex');
const ORIGINAL_SHA256 = 'b'.repeat(64);
export const PROXY_KEY = `video-proxy-sha256:${PROXY_SHA256}`;
export const FRAME_RATE = Object.freeze({ num: 25, den: 1 });

/** Both assets describe the same 25 fps boundaries, one in milliseconds and one in 90 kHz ticks. */
export const PROXY_TIMING = createVideoTimingAssetPublication(PROXY_SHA256, {
	timescale: 1_000,
	presentationTicks: [0n, 40n, 80n],
	finalFrameDurationTicks: 40n,
});
export const ORIGINAL_TIMING = createVideoTimingAssetPublication(ORIGINAL_SHA256, {
	timescale: 90_000,
	presentationTicks: [0n, 3_600n, 7_200n],
	finalFrameDurationTicks: 3_600n,
});
export const TIMING_KEY = PROXY_TIMING.reference.storageKey;

export const PRESSURE = Object.freeze({ droppedFrameRatio: 0.4, decodeQueueDepth: 0, viewportScale: 1 });
export const CALM = Object.freeze({ droppedFrameRatio: 0, decodeQueueDepth: 1, viewportScale: 1 });

export function attachment(overrides: Data = {}): Data {
	return {
		kind: 'video-proxy-attachment',
		version: 1,
		rule: 'exact-original-generation-proxy-content-and-timing-v1',
		storageKey: PROXY_KEY,
		mimeType: 'video/mp4',
		byteLength: PROXY_BYTES.byteLength,
		sha256: PROXY_SHA256,
		originalSha256: ORIGINAL_SHA256,
		originalAuthorityKind: 'owned',
		generatorId: 'framescaper-proxy',
		generatorVersion: 1,
		recipeId: 'editorial-h264',
		recipeVersion: 1,
		timingBackendId: 'exact-probe',
		timingRule: 'exact-presentation-boundaries-v1',
		frameCount: 3,
		boundaryCount: 4,
		timingAsset: { ...PROXY_TIMING.reference },
		audioPolicy: 'ignore-proxy-container-audio-v1',
		...overrides,
	};
}

export function videoSource(overrides: Data = {}): Data {
	return {
		id: 'source-1',
		kind: 'video',
		storageKey: 'media/source-1',
		contentSha256: ORIGINAL_SHA256,
		frameRate: FRAME_RATE,
		sourceFrameCount: 3,
		timingAsset: null,
		timingDecision: { mode: 'conform-cfr-at-ingest', rate: FRAME_RATE },
		proxyAttachment: attachment(),
		...overrides,
	};
}

export function bodies(overrides: Readonly<Record<string, Blob>> = {}): Map<string, Blob> {
	return new Map<string, Blob>([
		[PROXY_KEY, new Blob([PROXY_BYTES], { type: 'video/mp4' })],
		[TIMING_KEY, new Blob([PROXY_TIMING.bytes as Uint8Array<ArrayBuffer>], { type: VIDEO_TIMING_ASSET_MIME_TYPE })],
		...Object.entries(overrides),
	]);
}

interface HarnessSetup {
	readonly mode: FramescaperVideoProxyModeRetime;
	readonly source: Data;
	readonly bodies: Map<string, Blob>;
	readonly pressures: readonly Pressure[];
	readonly owned: unknown;
	readonly ownedThrows: boolean | Error;
	readonly linked: (() => Readonly<{ blob: unknown }> | null | Promise<Readonly<{ blob: unknown }> | null>) | null;
	readonly sourceTimingIndex: VideoTimingIndex | null;
	readonly signal: AbortSignal;
	readonly canPreviewProxy: (attachment: unknown) => boolean;
}

interface HarnessState {
	project: unknown;
	publishedView: unknown | null;
	onLoad: ((storageKey: string) => void) | null;
	pressureCalls: number;
	readonly loads: string[];
	readonly loadSignals: (AbortSignal | undefined)[];
	readonly originalLoads: string[];
	readonly originalSignals: (AbortSignal | undefined)[];
	readonly trust: string[];
	readonly modeIds: string[];
}

interface PreviewHarness {
	readonly state: HarnessState;
	readonly request: {
		project: Data;
		source: Data;
		sourceTimingIndex: VideoTimingIndex | null;
		signal?: AbortSignal;
		assertCurrent(): void;
	};
	resolve(): ReturnType<FramescaperVideoProxyPreviewMediaResolverRetime>;
	createVisualService(lease?: ProjectVisualStore['leaseLinkedVideoOriginalPlayback']): ReturnType<typeof createProjectVisualService>;
}

export function harness(setup: Partial<HarnessSetup> = {}): PreviewHarness {
	const source = setup.source ?? videoSource();
	const project: Data = {
		schemaFamily: 'framescaper', schemaVersion: 1, id: 'project-1', revision: 1, sources: [source],
		clips: [], tracks: [],
	};
	const stored = setup.bodies ?? bodies();
	const linked = setup.linked;
	const state: HarnessState = {
		project, publishedView: null, onLoad: null, pressureCalls: 0,
		loads: [], loadSignals: [], originalLoads: [], originalSignals: [], trust: [], modeIds: [],
	};
	const originalStore: ProjectVisualStore = {
		async loadMediaAsset(storageKey, load) {
			state.originalLoads.push(storageKey);
			state.originalSignals.push(load?.signal);
			if (setup.ownedThrows instanceof Error) throw setup.ownedThrows;
			if (setup.ownedThrows) throw new Error('The retained original store is unreachable.');
			return setup.owned === undefined ? new Blob(['original']) : setup.owned;
		},
		...(linked ? { resolveLinkedVideoOriginal: async () => {
			const media = await linked();
			return media && { ...media, binding: null };
		} } : {}),
		listVideoDerivatives: async () => [],
		loadVideoDerivative: async () => null,
	};
	const options: FramescaperVideoProxyPreviewMediaOptionsRetime = {
		bodyStore: {
			async loadMediaAsset(storageKey, load) {
				state.loads.push(storageKey);
				state.loadSignals.push(load?.signal);
				state.onLoad?.(storageKey);
				return stored.get(storageKey) ?? null;
			},
		},
		getProject: () => state.publishedView ?? state.project,
		getMode: (sourceId) => {
			state.modeIds.push(sourceId);
			return setup.mode ?? 'auto';
		},
		getPressure: () => {
			const index = state.pressureCalls;
			state.pressureCalls += 1;
			return setup.pressures?.[index] ?? null;
		},
		...(setup.canPreviewProxy ? { canPreviewProxy: setup.canPreviewProxy } : {}),
		onTrustStatus: (_sourceId, _attachment, status) => { state.trust.push(status); },
	};
	const request: PreviewHarness['request'] = {
		project, source, sourceTimingIndex: setup.sourceTimingIndex ?? null,
		assertCurrent: () => {
			if (state.project !== project) {
				throw new DOMException('The Framescaper proxy preview project changed.', 'AbortError');
			}
		},
		...(setup.signal ? { signal: setup.signal } : {}),
	};
	const resolve = createFramescaperVideoProxyPreviewMediaResolverRetime(options);
	return {
		state, request,
		resolve: () => {
			const current = request as unknown as Omit<PreviewRequest, 'hasOriginal'>;
			const original = createVideoPreviewOriginalReader({ store: originalStore, projectId: current.project.id,
				source: current.source, options: { signal: current.signal },
				isCurrent: () => { current.assertCurrent(); current.signal?.throwIfAborted(); return true; },
				leaseOriginal() { assert.fail('The standalone preview fixture only supplies original Blobs.'); },
			});
			return resolve({ ...current, hasOriginal: original.hasOriginal });
		},
		createVisualService: (lease) => createProjectVisualService({
			getProject: () => project as unknown as PreviewRequest['project'],
			captureProject: () => project.id,
			assertProject: request.assertCurrent,
			resolveProductVideoPreviewMedia: resolve,
			missingSourceIds: new Set(), sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(),
			projectDurationFrames: () => 48_000,
			store: { ...originalStore, leaseLinkedVideoOriginalPlayback: lease },
			url: { createObjectURL: () => 'blob:preview', revokeObjectURL() {} },
		}),
	};
}

export function unavailable(reason: string, cause?: RegExp): (error: unknown) => boolean {
	return (error) => {
		assert.ok(error instanceof FramescaperVideoProxyPreviewUnavailableError);
		assert.equal(error.code, 'FRAMESCAPER_PROXY_PREVIEW_UNAVAILABLE');
		assert.equal(error.reason, reason);
		if (cause) assert.match(String((error.cause as Error | undefined)?.message), cause);
		return true;
	};
}
