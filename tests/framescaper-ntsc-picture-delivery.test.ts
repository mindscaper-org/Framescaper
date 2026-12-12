/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { ProductVideoExportPlan } from '../src/common/editor/controller/export/product-video-export-strategy.ts';
import { sequenceFrameBoundarySample } from '../src/common/editor/sequence-frame-navigation.ts';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { createVideoKeyframeOfflineRgbaRenderer } from '../src/common/editor/ui/video-keyframe-offline-rgba-renderer.ts';
import { encodeVideoKeyframeOfflineVideo } from '../src/common/editor/ui/video-keyframe-offline-video-export.ts';
import type { VideoKeyframeOfflineSourcePresentation } from '../src/common/editor/video-keyframe-offline-rgba-source.ts';
import type { VideoKeyframeVideoEncoderRequest, VideoKeyframeVideoEncoderResult } from '../src/common/editor/video-keyframe-video-encoder.ts';
import { bindVideoSourceTimingView } from '../src/common/editor/video-source-timing-view.ts';
import { resolveVideoSourceTimingViews } from '../src/common/editor/video-source-timing-views.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createFramescaperPlaybackProjectService } from '../src/framescaper/editor-project-playback.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperVideoExportStrategy } from '../src/framescaper/video-export-strategy.ts';

const rate = { num: 30_000, den: 1_001 };
const boundary = (frame: number) => sequenceFrameBoundarySample(frame, rate, 48_000);
const canvas = { width: 16, height: 16, frameRate: rate };
const sourceBytes = Uint8Array.of(1, 2, 3);
const sourceDigest = createHash('sha256').update(sourceBytes).digest('hex');
const blue = [0, 0, 255, 255];

function encoded(frameCount: number): VideoKeyframeVideoEncoderResult {
	return { bytes: Uint8Array.of(1), byteLength: 1, videoEncoder: 'ffmpeg', codec: 'h264', format: 'mp4',
		extension: '.mp4', mimeType: 'video/mp4', frameCount, rgbaChunkCount: 1, outputChunkCount: 1 };
}

function projectForSelection(firstFrame: number, lastFrame: number, retimed: boolean, splitAtFirstBoundary: boolean) {
	return createFramescaperProject(PROFILE, {
		id: 'ntsc-selection', title: 'NTSC selection', primarySequenceId: 'main',
		sources: [createVideoSource({
			id: 'camera', name: 'Camera', storageKey: 'camera', mimeType: 'video/mp4', contentSha256: sourceDigest,
			sampleFrameCount: boundary(6), sourceFrameCount: 6, frameRate: rate, width: canvas.width, height: canvas.height,
		})],
		clips: splitAtFirstBoundary ? [
			{ id: 'camera-clip', kind: 'video', sourceId: 'camera', title: 'Before cut', sequenceId: 'main',
				sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1 },
			{ id: 'camera-cut', kind: 'video', sourceId: 'camera', title: 'After cut', sequenceId: 'main',
				sequenceStartFrame: 1, sequenceFrameCount: 3, sourceInFrame: 3, sourceFrameCount: 3 },
		] : [{ id: 'camera-clip', kind: 'video', sourceId: 'camera', title: 'Camera', sequenceId: 'main',
			sequenceStartFrame: 0, sequenceFrameCount: 6, sourceInFrame: 0, sourceFrameCount: 6,
			retimeMap: retimed ? { feature: 'video-retime', version: 2,
				points: [{ outerFrame: 0, sourceFrame: { num: 0, den: 1 } }, { outerFrame: 6, sourceFrame: { num: 6, den: 1 } }],
				segments: [{ mode: 'constant-forward' }] } : null }],
		tracks: [{ id: 'main-track', name: 'Picture', type: 'video',
			clipIds: splitAtFirstBoundary ? ['camera-clip', 'camera-cut'] : ['camera-clip'] }],
		sequences: [{ id: 'main', rate, trackIds: ['main-track'] }],
		selection: { startFrame: boundary(firstFrame), endFrame: boundary(lastFrame), trackIds: [], clipIds: [] },
	});
}

function deliveryFixture(firstFrame: number, lastFrame: number, retimed: boolean, outputRate = rate, splitAtFirstBoundary = false) {
	const canonicalProject = projectForSelection(firstFrame, lastFrame, retimed, splitAtFirstBoundary);
	const delivery = createFramescaperPlaybackProjectService(PROFILE).projectForVideoRenderedFallbackDelivery(canonicalProject);
	const pixels: number[][] = [];
	const ordinals: number[] = [];
	const timingViewsBySourceId = resolveVideoSourceTimingViews(canonicalProject);
	const videoSources = canonicalProject.sources.filter(({ kind }) => kind === 'video');
	const timingBySourceId = new Map(videoSources.map(source => [String(source.id), bindVideoSourceTimingView(timingViewsBySourceId, source)]));
	const videoBlobs = new Map(videoSources.map(({ id }) => [String(id), new Blob([sourceBytes], { type: 'video/mp4' })]));
	const drawables = new Map<string, VideoKeyframeOfflineSourcePresentation>();
	async function collectFrames(request: VideoKeyframeVideoEncoderRequest) {
		const buffer = new Uint8Array(request.producer.byteLength);
		const { signal } = request;
		assert.ok(signal);
		for (let index = 0; index < request.frameSource.frameCount; index += 1) {
			await request.producer.produce(request.frameSource.frame(index), buffer, { signal });
			pixels.push(Array.from(buffer.subarray(0, 4)));
		}
		return encoded(request.frameSource.frameCount);
	}
	const strategy = createFramescaperVideoExportStrategy(PROFILE, {
		encodeOffline: request => encodeVideoKeyframeOfflineVideo(request, {
			createCanvas: () => ({ ...canvas, getContext: () => assert.fail('Exact export must supply its own compositor.') }) as unknown as HTMLCanvasElement,
			createRenderer: createVideoKeyframeOfflineRgbaRenderer,
			createResolver: ({ sources }) => ({
				resolveSource(entry) {
					const { clipId } = entry;
					assert.ok(typeof clipId === 'string');
					const existing = drawables.get(clipId);
					if (existing) return existing;
					const asset = sources.find(({ sourceId }) => sourceId === entry.sourceId);
					assert.ok(asset);
					const presentation = {
						sourceId: asset.sourceId, identity: asset.identity, drawable: {} as HTMLCanvasElement,
						decodedWidth: asset.decodedWidth, decodedHeight: asset.decodedHeight,
						displayWidth: asset.displayWidth, displayHeight: asset.displayHeight,
						present(frame: Readonly<Record<string, unknown>>) {
							ordinals.push(asset.presentationForEntry(frame).drawableSourceFrame);
						},
						dispose() { drawables.delete(clipId); },
					};
					drawables.set(clipId, presentation);
					return presentation;
				},
				dispose() {},
			}),
			encodeVideo: (_runtime, encoderRequest) => collectFrames(encoderRequest),
		}),
		captureExactFrame: () => ({ width: canvas.width, height: canvas.height,
			pixels: Uint8Array.from(Array.from({ length: canvas.width * canvas.height }, () => blue).flat()) }),
		encodeOfflineToSink: () => assert.fail('This fixture does not start a sink.'),
		encodePicture: (_runtime, request) => collectFrames(request),
	});
	const exportProject = strategy.createExportProject({ canonicalProject, delivery });
	return { exportProject, strategy, pixels, ordinals, planFor(range: unknown) {
		const plan = strategy.createPlan({ canonicalProject, exportProject, format: 'mp4', range, includeAudio: false, canvas: { ...canvas, frameRate: outputRate } });
		assert.ok(plan);
		return plan;
	}, encode(plan: ProductVideoExportPlan) {
		return strategy.encode({ canonicalProject, exportProject, plan,
			timingBySourceId, timingViewsBySourceId,
			videoBlobs: new Map([...videoBlobs].filter(([id]) => plan.activeSourceIds.includes(id))), audioMix: null,
			editorFfmpeg: { runVideoKeyframeEncoderOperation: () => assert.fail('This fixture captures pre-encode RGBA.') },
			webCodecs: null, signal: new AbortController().signal, assertCurrent() {}, maximumOutputBytes: undefined,
		});
	} };
}

for (const retimed of [true, false]) for (const [start, end] of [[0, 1], [0, 2], [0, 3], [2, 4]] as const) {
	test(`NTSC matching-rate selection [${start}, ${end}) retimed=${retimed}`, async () => {
		const fixture = deliveryFixture(start, end, retimed);
		const plan = fixture.planFor('selection');
		assert.deepEqual([plan.range.startFrame, plan.range.endFrame], [boundary(start), boundary(end)]);
		assert.equal(plan.pictureCadence, 'sequence-grid-v1');
		await fixture.encode(plan);
		const expected = Array.from({ length: end - start }, (_, offset) => start + offset);
		assert.deepEqual(fixture.ordinals, expected);
	});
}

test('differing-rate 25 fps selection preserves its wall-clock phase', async () => {
	const fixture = deliveryFixture(0, 2, true, { num: 25, den: 1 });
	const plan = fixture.planFor('selection');
	assert.equal(plan.pictureCadence, undefined);
	await fixture.encode(plan);
	assert.deepEqual(fixture.ordinals, [0, 1]);
});

test('same-rate off-grid selections retain the established output-grid phase', async () => {
	const fixture = deliveryFixture(0, 3, true);
	const plan = fixture.planFor({ startFrame: 11, endFrame: 3311 });
	assert.equal(plan.pictureCadence, undefined);
	await fixture.encode(plan);
	assert.deepEqual(fixture.ordinals, [0, 1, 2]);
});

test('the first ordinal at an aligned NTSC cut belongs to the incoming clip', async () => {
	const fixture = deliveryFixture(0, 3, false, rate, true);
	await fixture.encode(fixture.planFor('selection'));
	assert.deepEqual(fixture.ordinals, [0, 3, 4]);
});
