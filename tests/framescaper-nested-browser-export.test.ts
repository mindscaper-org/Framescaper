/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { ProductVideoExportPlan } from '../src/common/editor/controller/export/product-video-export-strategy.ts';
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

const rate = { num: 25, den: 1 };
const frameSamples = 1_920;
const canvas = { width: 16, height: 16, frameRate: rate };
const sourceBytes = Uint8Array.of(1, 2, 3);
const sourceDigest = createHash('sha256').update(sourceBytes).digest('hex');
const black = [0, 0, 0, 255];
const red = [255, 0, 0, 255];
const blue = [0, 0, 255, 255];

function encoded(frameCount: number): VideoKeyframeVideoEncoderResult {
	return { bytes: Uint8Array.of(1), byteLength: 1, videoEncoder: 'ffmpeg', codec: 'h264', format: 'mp4',
		extension: '.mp4', mimeType: 'video/mp4', frameCount, rgbaChunkCount: 1, outputChunkCount: 1 };
}

function projectWithCrop(childKind: 'video' | 'generator', rootPicture = false) {
	const nativePictures = [...(rootPicture ? ['main'] : []), ...(childKind === 'video' ? ['child'] : [])];
	return createFramescaperProject(PROFILE, {
		id: 'cropped-picture', title: 'Cropped picture', primarySequenceId: 'main',
		sources: nativePictures.map(id => createVideoSource({
			id: `${id}-source`, name: id, storageKey: id, mimeType: 'video/mp4', contentSha256: sourceDigest,
			sampleFrameCount: 16 * frameSamples, sourceFrameCount: 16, frameRate: rate, width: canvas.width, height: canvas.height,
		})),
		visualModel: { generatorSources: childKind === 'video' ? [] : [{
			schemaVersion: 1, kind: 'generator', id: 'child-source', name: 'Solid', width: canvas.width, height: canvas.height,
			frameRate: rate, frameCount: 16, generator: { kind: 'solid', color: '#ff0000ff' },
		}] },
		clips: [
			...(rootPicture ? [{ id: 'main-clip', kind: 'video', sourceId: 'main-source', title: 'Main', sequenceId: 'main',
				sequenceStartFrame: 99, sequenceFrameCount: 2, sourceInFrame: 0, sourceFrameCount: 2 }] : []),
			{ id: 'child-clip', sourceId: 'child-source', sequenceId: 'child', sequenceStartFrame: 5,
				sequenceFrameCount: 4, sourceInFrame: 3, sourceFrameCount: 4,
				...(childKind === 'generator' ? { schemaVersion: 1, kind: 'generator' } : { kind: 'video', title: 'Child' }) },
		],
		tracks: [...(rootPicture ? [{ id: 'main-track', name: 'Main', type: 'video', clipIds: ['main-clip'] }] : []),
			{ id: 'child-track', name: 'Child', type: 'video', clipIds: ['child-clip'] }],
		sequences: [{ id: 'main', rate, trackIds: rootPicture ? ['main-track'] : [] }, { id: 'child', rate, trackIds: ['child-track'] }],
		subsequences: [{ id: 'crop', sequenceId: 'main', sourceSequenceId: 'child', sequenceStartFrame: 100,
			sequenceFrameCount: 4, sourceInFrame: 6, sourceFrameCount: 4 }],
	});
}

function deliveryFixture(childKind: 'video' | 'generator', rootPicture = false) {
	const canonicalProject = projectWithCrop(childKind, rootPicture);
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
		const plan = strategy.createPlan({ canonicalProject, exportProject, format: 'mp4', range, includeAudio: false, canvas });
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

test('browser delivery renders the same cropped generator interval as the programme', async () => {
	const { exportProject, pixels, strategy, planFor, encode } = deliveryFixture('generator');
	assert.equal(strategy.hasPicture?.(exportProject), true);
	const plan = planFor({ startFrame: 99 * frameSamples, endFrame: 104 * frameSamples });
	const result = await encode(plan);
	assert.equal(result.byteLength, 1);
	assert.deepEqual(pixels, [black, red, red, red, black]);
});

test('browser delivery dispatches by visible nested picture within the requested range', async () => {
	const mixed = deliveryFixture('generator', true);
	const whole = mixed.planFor('project');
	assert.equal(whole.version, 7);
	assert.equal(whole.range.endFrame, 103 * frameSamples);
	const tail = mixed.planFor({ startFrame: 101 * frameSamples, endFrame: 103 * frameSamples });
	assert.equal(tail.version, 13);
	await mixed.encode(whole);
	assert.equal(mixed.pixels.length, 103);
	assert.deepEqual(mixed.pixels.slice(-5), [black, blue, blue, red, red]);
	assert.deepEqual(mixed.ordinals, [0, 1]);
});

test('browser delivery retains exact source ordinals and crop boundaries for nested decoded video', async () => {
	const nested = deliveryFixture('video');
	const plan = nested.planFor({ startFrame: 99 * frameSamples, endFrame: 104 * frameSamples });
	assert.equal(plan.version, 7);
	await nested.encode(plan);
	assert.deepEqual(nested.pixels, [black, blue, blue, blue, black]);
	assert.deepEqual(nested.ordinals, [4, 5, 6]);
});
