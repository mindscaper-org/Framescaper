/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { sequenceFrameAtSample } from '../common/editor/sequence-frame-navigation.ts';
import { createFramescaperImageTimelineTickMapperV1 } from '../common/editor/timeline-image-model.ts';
import { createTimelineImageNativePreviewCompanions } from './timeline-image-native-preview-companions.ts';
import type { FramescaperSelectedOpenFxExecutionNativeMedia } from './selected-native-media-openfx-exact-planes.ts';
import type {
	ProductVideoTimelineFilmstripFrame,
	ProductVideoTimelineFilmstripRequest,
} from '../common/editor/ui/workspace/product-video-visual-preview-runtime.ts';
import {
	framescaperImageSourceForClipTimelineImage,
	fitFramescaperImagePreviewSizeTimelineImage,
	scaleFramescaperImageRgbaTimelineImage,
	throwIfFramescaperImagePreviewAbortedTimelineImage,
	type FramescaperImageClipV1,
	framescaperImageDimensionsTimelineImage,
} from './editor-selected-timeline-image-image-frame-source.ts';
import {
	admitFramescaperImageTimelineFilmstripResourcesTimelineImage,
	assertFramescaperImagePreviewReaderMetadataTimelineImage,
	type FramescaperImagePreviewResourceContextTimelineImage,
} from './editor-selected-timeline-image-image-preview-resources.ts';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE } from './editor-domain-runtime-profile.ts';
import { framescaperProjectFinishingFoundationShapeNativeMedia } from './editor-project-native-media-foundation.ts';
import { framescaperProjectNativeMediaFoundationShapeTimelineImage } from './editor-project-timeline-image-foundation.ts';
import {
	cloneFramescaperProjectTimelineImage,
} from './editor-project-timeline-image.ts';

import { openFramescaperCurrentImageFrameSource, type FramescaperCurrentImageFrameReader } from './timeline-image-current-frame-source.ts';
import { settleSelectedPreviewBorrower } from './selected-preview-borrower-settlement.ts';
import { retireFramescaperNativeImageCurrentV1 } from './internal/timeline-image-native-pack-owner-current-v1.ts';

export interface FramescaperSelectedTimelineFilmstripOptionsTimelineImage
	extends ProductVideoTimelineFilmstripRequest {
	readonly profile: unknown;
	readonly store: AudioEditorProjectStore;
	readonly openFxExecute?: FramescaperSelectedOpenFxExecutionNativeMedia['execute'];
	readonly createInheritedFilmstrip?: (
		request: ProductVideoTimelineFilmstripRequest,
	) => Promise<readonly ProductVideoTimelineFilmstripFrame[] | null>;
	readonly cloneProject?: (profile: unknown, project: unknown) => ReturnType<typeof cloneFramescaperProjectTimelineImage>;
}

interface ImageFilmstripClip extends FramescaperImagePreviewResourceContextTimelineImage {
	readonly sourceTicksAtSample: (sample: number) => bigint;
}

interface ImageFilmstripContextTimelineImage {
	readonly index: number;
	readonly request: ProductVideoTimelineFilmstripRequest['frames'][number];
	readonly plan: ImageFilmstripClip;
}

/** Resolve image filmstrip cells directly and retain finishing execution for inherited media cells. */
export async function createFramescaperSelectedTimelineFilmstripTimelineImage(
	options: FramescaperSelectedTimelineFilmstripOptionsTimelineImage,
): Promise<readonly ProductVideoTimelineFilmstripFrame[] | null> {
	const project = (options?.cloneProject ?? cloneFramescaperProjectTimelineImage)(options?.profile, options?.project);
	const frames = frameRequests(options?.frames);
	throwIfFramescaperImagePreviewAbortedTimelineImage(options.signal);
	if (frames.length === 0) return Object.freeze([]);
	const width = evenDimension(options.width, 'timelineImage timeline filmstrip width');
	const height = evenDimension(options.height, 'timelineImage timeline filmstrip height');
	const imageClips = new Map(project.clips.filter(({ kind }) => kind === 'image')
		.map((clip) => [String(clip.id), clip as FramescaperImageClipV1]));
	const inheritedRequests: typeof frames = [];
	const inheritedIndexes: number[] = [];
	const images: ImageFilmstripContextTimelineImage[] = [];
	const plannedClips = new Map<string, ImageFilmstripClip>();
	let sources: ReadonlyMap<string, typeof project.sources[number]> | undefined;
	let sequences: ReadonlyMap<string, typeof project.sequences[number]> | undefined;
	for (const [index, request] of frames.entries()) {
		const clip = imageClips.get(request.clipId);
		if (!clip) {
			inheritedRequests.push(request);
			inheritedIndexes.push(index);
			continue;
		}
		if (clip.sourceId !== request.sourceId) {
			throw new Error(`timelineImage timeline filmstrip clip ${clip.id} changed source authority.`);
		}
		let plan = plannedClips.get(clip.id);
		if (!plan) {
			sources ??= new Map(project.sources.map(source => [source.id, source]));
			sequences ??= new Map(project.sequences.map(sequence => [sequence.id, sequence]));
			const source = framescaperImageSourceForClipTimelineImage(sources, clip);
			const sequence = sequences.get(clip.sequenceId);
			if (!sequence) throw new ReferenceError(`timelineImage image sequence ${clip.sequenceId} is unavailable.`);
			const sourceTicksAt = createFramescaperImageTimelineTickMapperV1(clip, sequence.rate);
			plan = {
				source,
				...fitFramescaperImagePreviewSizeTimelineImage(source, width, height),
				sourceTicksAtSample: sample => sourceTicksAt(sequenceFrameAtSample(sample, sequence.rate, project.sampleRate)),
			};
			plannedClips.set(clip.id, plan);
		}
		images.push({ index, request, plan });
	}
	admitFramescaperImageTimelineFilmstripResourcesTimelineImage(images.map(({ plan }) => plan));
	const output = new Array<ProductVideoTimelineFilmstripFrame>(frames.length);
	const inheritedFactory = options.createInheritedFilmstrip ?? ((request) => (
		createDefaultInheritedFilmstrip(request, options.store, options.openFxExecute)
	));
	const inheritedPromise = inheritedRequests.length === 0 ? Promise.resolve(Object.freeze([]))
		: Promise.resolve().then(() => inheritedFactory({ ...options, project, frames: inheritedRequests }));
	const readers = new Map<string, FramescaperCurrentImageFrameReader>();
	const scaledFrames = new Map<string, Uint8Array<ArrayBuffer>>();
	let inheritedOutput: readonly ProductVideoTimelineFilmstripFrame[] | null = null;
	const abandon = () => { disposeUnpublishedOutputs(output, inheritedOutput); };
	return settleSelectedPreviewBorrower(async () => {
		const [imageResult, inheritedResult] = await Promise.allSettled([
			materializeImages(), inheritedPromise,
		]);
		if (inheritedResult.status === 'fulfilled') inheritedOutput = inheritedResult.value;
		throwIfFramescaperImagePreviewAbortedTimelineImage(options.signal);
		if (imageResult.status === 'rejected' && inheritedResult.status === 'rejected') {
			throw new AggregateError(
				[imageResult.reason, inheritedResult.reason],
				'The timelineImage timeline filmstrip image and inherited routes both failed.',
			);
		}
		if (imageResult.status === 'rejected') throw imageResult.reason;
		if (inheritedResult.status === 'rejected') throw inheritedResult.reason;
		const inherited = inheritedResult.value;
		if (inherited === null) { abandon(); return null; }
		if (inherited.length !== inheritedIndexes.length) {
			throw new Error('The inherited timelineImage timeline filmstrip returned an incomplete frame set.');
		}
		for (let index = 0; index < inherited.length; index += 1) {
			const frame = inherited[index];
			const request = inheritedRequests[index]!;
			if (!frame || frame.key !== request.key || frame.timelineSample !== request.timelineSample) {
				throw new Error('The inherited timelineImage filmstrip changed a requested cell.');
			}
			output[inheritedIndexes[index]!] = frame;
		}
		return Object.freeze(output);
	}, async () => {
		scaledFrames.clear();
		await retireFramescaperNativeImageCurrentV1(undefined, [
			...[...readers.values()].map(reader => () => reader.closeAndJoin()),
			() => { throwIfFramescaperImagePreviewAbortedTimelineImage(options.signal); },
		]);
	}, abandon);

	async function materializeImages(): Promise<void> {
		for (const context of images) {
			throwIfFramescaperImagePreviewAbortedTimelineImage(options.signal);
			const { source, width, height, sourceTicksAtSample } = context.plan;
			const sourceTicks = sourceTicksAtSample(context.request.timelineSample);
			let reader = readers.get(source.id);
			if (!reader) {
				reader = await openFramescaperCurrentImageFrameSource(
					options.store, source, options.signal, (byteLength) => {
						assertFramescaperImagePreviewReaderMetadataTimelineImage(source, byteLength);
					},
				);
				readers.set(source.id, reader);
			}
			const frameIndex = reader.frameIndexAtTicks(sourceTicks);
			const cacheKey = `${source.id}:${String(frameIndex)}`;
			let pixels = scaledFrames.get(cacheKey);
			if (pixels) pixels = pixels.slice();
			else {
				const raw = await reader.readFrame(frameIndex, options.signal);
				try {
					const natural = framescaperImageDimensionsTimelineImage(source);
					pixels = scaleFramescaperImageRgbaTimelineImage(raw, natural.width, natural.height, width, height, options.signal);
				} finally { raw.fill(0); }
				scaledFrames.set(cacheKey, pixels);
			}
			output[context.index] = Object.freeze({
				key: context.request.key,
				timelineSample: context.request.timelineSample,
				width,
				height,
				pixels,
			});
		}
	}
}

function disposeUnpublishedOutputs(
	output: readonly (ProductVideoTimelineFilmstripFrame | undefined)[],
	inherited: readonly ProductVideoTimelineFilmstripFrame[] | null,
): void {
	for (const frame of [...output, ...(inherited ?? [])]) {
		try { frame?.pixels.fill(0); } catch { /* Continue releasing sibling output frames. */ }
	}
}

async function createDefaultInheritedFilmstrip(
	request: ProductVideoTimelineFilmstripRequest,
	store: AudioEditorProjectStore,
	execute?: FramescaperSelectedOpenFxExecutionNativeMedia['execute'],
): Promise<readonly ProductVideoTimelineFilmstripFrame[] | null> {
	const native = framescaperProjectNativeMediaFoundationShapeTimelineImage(request.project);
	const project = framescaperProjectFinishingFoundationShapeNativeMedia(native);
	const companions = createTimelineImageNativePreviewCompanions(native, execute);
	const module = await import('./editor-selected-finishing-timeline-filmstrip.ts');
	return module.createFramescaperSelectedTimelineFilmstripFinishing({
		...request, project, ...companions,
		profile: FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE,
		store,
	});
}

function frameRequests(value: unknown): ProductVideoTimelineFilmstripRequest['frames'][number][] {
	if (!Array.isArray(value) || value.length > 4_096) {
		throw new RangeError('timelineImage timeline filmstrip requests must be a bounded array.');
	}
	return value.map((candidate, index) => {
		if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
			throw new TypeError(`timelineImage timeline filmstrip request ${String(index)} must be an object.`);
		}
		const request = candidate as ProductVideoTimelineFilmstripRequest['frames'][number];
		return Object.freeze({
			key: text(request.key, 'filmstrip key'),
			clipId: stableId(request.clipId, 'filmstrip clip ID'),
			sourceId: stableId(request.sourceId, 'filmstrip source ID'),
			timelineSample: nonNegativeInteger(request.timelineSample, 'filmstrip timeline sample'),
			sourceUrl: text(request.sourceUrl, 'filmstrip source URL'),
		});
	});
}

function evenDimension(value: unknown, name: string): number {
	const dimension = positiveInteger(value, name);
	return Math.max(2, dimension - dimension % 2);
}

function positiveInteger(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 65_536) {
		throw new RangeError(`${name} must be a positive bounded integer.`);
	}
	return Number(value);
}

function nonNegativeInteger(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 0) throw new RangeError(`${name} must be non-negative.`);
	return Number(value);
}

function stableId(value: unknown, name: string): string {
	if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)) {
		throw new TypeError(`timelineImage ${name} must be a stable ID.`);
	}
	return value;
}

function text(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.length < 1 || value.length > 4_096) {
		throw new TypeError(`timelineImage ${name} must be bounded text.`);
	}
	return value;
}
