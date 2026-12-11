/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	captionLoss, type VideoCaptionInterchangeLossV1,
} from '../common/editor/video-caption-interchange-contract-v27.ts';
import type { VideoCaptionTrackV1 } from '../common/editor/video-caption-track-v27.ts';

export function reportFramescaperCaptionBurnInLosses(
	track: VideoCaptionTrackV1,
): readonly VideoCaptionInterchangeLossV1[] {
	const { id, sequenceId, name, language } = track;
	const losses = [
		captionLoss('track-metadata-omitted', 'track.metadata',
			'Burned captions are pixels in the video and carry no caption track metadata.', { id, sequenceId, name, language }),
	];
	for (const cue of track.cues) {
		const path = `cues.${cue.id}`;
		losses.push(captionLoss('cue-identity-omitted', `${path}.id`,
			'Burned captions carry no editable cue identity.', { id: cue.id }));
		if (cue.styleId !== null) losses.push(captionLoss('style-properties-omitted', `${path}.styleId`,
			'Burned captions use a fixed style.', { id: cue.styleId }));
		if (cue.regionId !== null) losses.push(captionLoss('region-omitted', `${path}.regionId`,
			'Burned captions use a fixed layout.', { id: cue.regionId }));
		if (cue.speakerId !== null) losses.push(captionLoss('speaker-omitted', `${path}.speakerId`,
			'Burned captions carry no speaker metadata.', { id: cue.speakerId }));
		if (cue.words.length > 0) losses.push(captionLoss('word-timing-omitted', `${path}.words`,
			'The whole cue is visible for its full duration.', { count: cue.words.length }));
	}
	return Object.freeze(losses);
}
