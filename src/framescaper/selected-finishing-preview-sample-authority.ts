/* SPDX-License-Identifier: AGPL-3.0-only */

import type { VideoKeyframeExportPresentationResolver } from '../common/editor/video-keyframe-export-frame-source.ts';
import { createVideoKeyframeExportPresentationAuthority } from '../common/editor/video-keyframe-export-presentation-authority.ts';
import { createVideoRetimeWebCoreOrdinalAuthority } from '../common/editor/video-retime-web-core-ordinal-authority.ts';
import type { BoundVideoSourceTimingView } from '../common/editor/video-source-timing-view.ts';
import { videoTimelineDurationFrames } from '../common/editor/video-timeline.js';

const WINDOW_SAMPLES = 1_000_000;
const MAXIMUM_CACHED_WINDOWS = 2;

/** Keep audio-rate preview ordinals bounded while retaining the export oracle's absolute sample phase. */
export function createSelectedFinishingPreviewSamplePresentation(options: Readonly<{
	readonly project: Readonly<Record<string, unknown>>;
	readonly runtimeProject: Readonly<Record<string, unknown>>;
	readonly timingBySourceId: ReadonlyMap<string, BoundVideoSourceTimingView>;
}>): Readonly<{ resolvePresentationDescriptor: VideoKeyframeExportPresentationResolver }> {
	const sampleRate = options.runtimeProject.sampleRate;
	if (!Number.isSafeInteger(sampleRate) || Number(sampleRate) < 1) {
		throw new RangeError('Selected preview sample rate must be a positive safe integer.');
	}
	const endSample = videoTimelineDurationFrames(options.runtimeProject);
	const windows = new Map<number, ReturnType<typeof createVideoKeyframeExportPresentationAuthority>>();
	return Object.freeze({
		resolvePresentationDescriptor(request) {
			const sample = request.outputOrdinal;
			if (!Number.isSafeInteger(sample) || Number(sample) < 0 || Number(sample) >= endSample) {
				throw new RangeError('Selected preview sample is outside its video timeline.');
			}
			const windowStart = Math.floor(Number(sample) / WINDOW_SAMPLES) * WINDOW_SAMPLES;
			const presentation = windows.get(windowStart) ?? createVideoKeyframeExportPresentationAuthority({
				project: options.project,
				timingBySourceId: options.timingBySourceId,
				exactOrdinalAuthority: createVideoRetimeWebCoreOrdinalAuthority({
					project: options.runtimeProject,
					timingBySourceId: options.timingBySourceId,
					startFrame: windowStart,
					endFrame: Math.min(endSample, windowStart + WINDOW_SAMPLES),
					outputRate: { num: Number(sampleRate), den: 1 },
				}),
			});
			windows.delete(windowStart);
			windows.set(windowStart, presentation);
			if (windows.size > MAXIMUM_CACHED_WINDOWS) windows.delete(windows.keys().next().value!);
			return presentation.resolvePresentationDescriptor({
				...request, outputOrdinal: Number(sample) - windowStart,
			});
		},
	});
}
