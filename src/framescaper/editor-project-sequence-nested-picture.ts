/* SPDX-License-Identifier: AGPL-3.0-only */

import { FRAME_VIDEO_KEYFRAME_CARRIERS_V2 } from '../common/editor/commands/video-keyframe-carrier-v2.ts';
import { DEFAULT_VIDEO_CLIP_COMPOSITION } from '../common/editor/video-clip-composition.ts';
import type { FramescaperExactSequenceFrameSequence, FramescaperFlattenedSequenceClipSequence } from './editor-project-sequence-nested-sequence.ts';
import { materializeFramescaperNestedVideoRetimeSequence } from './editor-project-sequence-nested-retime.ts';

export function materializeFramescaperNestedPictureClipSequence(
	source: Readonly<Record<string, unknown>>,
	occurrence: Readonly<FramescaperFlattenedSequenceClipSequence>,
	primarySequenceId: string,
	clipId: string,
): Readonly<Record<string, unknown>> {
	const sequenceStartFrame = nestedPictureFrameInteger(occurrence.startFrame, 'primary-sequence start');
	const sequenceEndFrame = nestedPictureFrameInteger(occurrence.endFrame, 'primary-sequence end');
	const sequenceFrameCount = sequenceEndFrame - sequenceStartFrame;
	if (sequenceFrameCount < 1) throw new RangeError('A nested playback occurrence must have positive duration.');
	const placement = { id: clipId, sequenceId: primarySequenceId, sequenceStartFrame, sequenceFrameCount };
	if (occurrence.kind === 'still') return Object.freeze({ ...source, ...placement });
	const leafStart = nestedPictureFrameInteger(occurrence.leafStartFrame, 'leaf-sequence start');
	const leafEnd = nestedPictureFrameInteger(occurrence.leafEndFrame, 'leaf-sequence end');
	const sourceStart = safeInteger(source.sourceInFrame, 'source clip in frame');
	const sourceCount = positiveSafeInteger(source.sourceFrameCount, 'source clip frame count');
	const clipStart = safeInteger(source.sequenceStartFrame, 'source clip sequence start');
	const clipCount = positiveSafeInteger(source.sequenceFrameCount, 'source clip sequence frame count');
	const clipEnd = clipStart + clipCount;
	if (!Number.isSafeInteger(clipEnd)) throw new RangeError('Source clip sequence range exceeds the safe-integer range.');
	if (leafStart < clipStart || leafEnd > clipEnd) {
		throw new RangeError('A flattened picture occurrence lies outside its canonical leaf clip.');
	}
	if (occurrence.kind === 'generator') {
		return Object.freeze({ ...source, ...placement, ...sourceWindow() });
	}
	const visible = leafStart === clipStart && leafEnd === clipEnd ? source
		: FRAME_VIDEO_KEYFRAME_CARRIERS_V2.trimVideoKeyframeCarrierToSequenceRange({ ...source },
			{ videoComposition: DEFAULT_VIDEO_CLIP_COMPOSITION, videoEffects: [], ...source }, leafStart, leafEnd);
	const retimeMap = materializeFramescaperNestedVideoRetimeSequence({
		retimeMap: source.retimeMap,
		sourceInFrame: sourceStart,
		sourceFrameCount: sourceCount,
		authoredOuterFrameCount: clipCount,
		visibleStartOuterFrame: leafStart - clipStart,
		visibleEndOuterFrame: leafEnd - clipStart,
		materializedOuterFrameCount: sequenceFrameCount,
	});
	const placed = { ...visible, ...placement, retimeMap, avLinkId: null };
	if (retimeMap !== null) return Object.freeze(placed);
	return Object.freeze({ ...placed, ...sourceWindow() });

	function sourceWindow() {
		const mappedStart = exactAffineInteger(sourceStart, leafStart - clipStart, sourceCount, clipCount);
		const mappedEnd = exactAffineInteger(sourceStart, leafEnd - clipStart, sourceCount, clipCount);
		if (mappedEnd <= mappedStart) throw new RangeError('Nested picture source material must retain a positive frame range.');
		return { sourceInFrame: mappedStart, sourceFrameCount: mappedEnd - mappedStart };
	}
}

function exactAffineInteger(
	base: number,
	left: number,
	right: number,
	denominator: number,
): number {
	const numerator = BigInt(base) * BigInt(denominator) + BigInt(left) * BigInt(right);
	const divisor = BigInt(denominator);
	if (numerator % divisor !== 0n) {
		throw new RangeError('Nested material does not align exactly to its source frame grid.');
	}
	const result = numerator / divisor;
	if (result < 0n || result > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new RangeError('Nested materialized source coordinates exceed the safe-integer range.');
	}
	return Number(result);
}

export function nestedPictureFrameInteger(value: FramescaperExactSequenceFrameSequence, name: string): number {
	if (value.denominator !== 1n) {
		throw new RangeError(`Nested ${name} does not align exactly to the primary frame grid.`);
	}
	if (value.numerator < 0n || value.numerator > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new RangeError(`Nested ${name} exceeds the safe-integer range.`);
	}
	return Number(value.numerator);
}

function safeInteger(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 0) throw new RangeError(`${name} must be a non-negative safe integer.`);
	return Number(value);
}

function positiveSafeInteger(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 1) throw new RangeError(`${name} must be a positive safe integer.`);
	return Number(value);
}
