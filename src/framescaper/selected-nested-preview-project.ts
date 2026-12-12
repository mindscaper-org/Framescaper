/* SPDX-License-Identifier: AGPL-3.0-only */

import { createDefaultFramescaperAudioFinishingFinishing } from './editor-audio-finishing-finishing.ts';
import { reconcileFramescaperProjectFeatureRequirementsFinishing } from './editor-project-feature-requirements-finishing.ts';
import { framescaperProjectRetimeFoundationFinishing } from './editor-project-finishing-runtime.ts';
import { validateFramescaperProjectFinishing, type FramescaperProjectFinishing } from './editor-project-finishing.ts';
import { framescaperProjectForPlaybackFoundationRetime } from './editor-project-retime-runtime.ts';

/** Use the same transient picture identities and placement as the programme compositor. */
export function selectedNestedPreviewProject(
	profile: unknown, project: FramescaperProjectFinishing,
): FramescaperProjectFinishing {
	if (!Array.isArray(project.subsequences) || project.subsequences.length === 0) return project;
	if (!Array.isArray(project.clips) || project.clips.some((clip: Readonly<Record<string, unknown>>) => (
		clip.kind !== 'audio' && (clip.kind !== 'video' || clip.sequenceId === project.primarySequenceId)
	))) return project;
	const playback = framescaperProjectForPlaybackFoundationRetime(
		profile, framescaperProjectRetimeFoundationFinishing(profile, project),
	);
	const { clips, tracks: playbackTracks } = playback;
	if (!clips || !playbackTracks) throw new TypeError('Nested finishing preview requires playback clips and tracks.');
	if (!clips.some(({ kind }) => kind === 'video')) return project;
	const tracks = playbackTracks.map((value) => {
		const track: Record<string, unknown> = { ...value };
		delete track.envelope;
		if (track.type === 'video') track.videoTransitions = [];
		return track;
	});
	const draft: Record<string, unknown> = {
		...project,
		clips,
		tracks,
		sequences: playback.sequences,
		selection: playback.selection,
		view: playback.view,
		subsequences: [],
		multicameraGroups: [],
	};
	// This picture session borrows the flattened track layout without taking over
	// the programme's audio mix or automation.
	Object.assign(draft, createDefaultFramescaperAudioFinishingFinishing(draft));
	draft.featureRequirements = reconcileFramescaperProjectFeatureRequirementsFinishing(profile, draft);
	if (!validateFramescaperProjectFinishing(profile, draft)) throw new TypeError('Invalid nested finishing preview project.');
	return draft;
}
