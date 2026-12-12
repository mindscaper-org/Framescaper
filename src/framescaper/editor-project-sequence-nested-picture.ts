/* SPDX-License-Identifier: AGPL-3.0-only */

import { nestedLinearPictureSourceWindow, nestedPicturePlacement, nestedPictureSlice } from './editor-project-sequence-nested-retime.ts';
import type { FramescaperNestedVisualPlaybackSequence } from './editor-project-sequence-nested-sequence.ts';

/** Finishing supplies still and generator state alongside the inherited native playback plan. */
export const materializeFramescaperNestedPictureClipSequence: FramescaperNestedVisualPlaybackSequence['materializeClip'] = (
	source, occurrence, sequenceId, clipId,
) => {
	const placement = nestedPicturePlacement(occurrence, sequenceId, clipId);
	if (occurrence.kind === 'still') return Object.freeze({ ...source, ...placement });
	const { slice } = nestedPictureSlice(source, occurrence);
	return Object.freeze({ ...source, ...placement, ...nestedLinearPictureSourceWindow(slice) });
};
