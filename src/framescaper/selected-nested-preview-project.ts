/* SPDX-License-Identifier: AGPL-3.0-only */

import { createDefaultFramescaperAudioFinishingFinishing } from './editor-audio-finishing-finishing.ts';
import { reconcileFramescaperProjectFeatureRequirementsFinishing } from './editor-project-feature-requirements-finishing.ts';
import { framescaperProjectRetimeFoundationFinishing } from './editor-project-finishing-runtime.ts';
import { validateFramescaperProjectFinishing, type FramescaperProjectFinishing } from './editor-project-finishing.ts';
import { framescaperProjectForPlaybackFoundationRetime } from './editor-project-retime-runtime.ts';
import type { FramescaperNestedClipOriginsSequence } from './editor-project-sequence-nested-sequence.ts';
import { projectNestedClipPresentations, projectNestedVideoTrackTransitions } from './nested-finishing-ownership.ts';

/** Use the same transient picture identities and placement as the programme compositor. */
export function selectedNestedPreviewProject(
	profile: unknown, project: FramescaperProjectFinishing,
): FramescaperProjectFinishing {
	if (!Array.isArray(project.subsequences) || project.subsequences.length === 0) return project;
	const authoredClips = project.clips;
	if (!Array.isArray(authoredClips) || authoredClips.some((clip: Readonly<Record<string, unknown>>) => (
		clip.kind !== 'audio' && clip.kind !== 'video'
	))) return project;
	const origins: FramescaperNestedClipOriginsSequence = new Map();
	const playback = framescaperProjectForPlaybackFoundationRetime(
		profile, framescaperProjectRetimeFoundationFinishing(profile, project), origins,
	);
	const { clips, tracks: playbackTracks } = playback;
	const authoredTracks: unknown = project.tracks;
	if (!clips || !playbackTracks || !Array.isArray(authoredTracks)) throw new TypeError('Nested finishing preview requires playback clips and tracks.');
	if (!clips.some(({ kind }) => kind === 'video')) return project;
	const tracks = projectNestedVideoTrackTransitions(playbackTracks, authoredTracks, clips, origins);
	for (const track of tracks) delete track.envelope;
	const draft: Record<string, unknown> = {
		...project,
		clips,
		tracks,
		sequences: playback.sequences,
		selection: playback.selection,
		view: playback.view,
		subsequences: [],
		multicameraGroups: [],
		videoVisualPresentations: projectNestedClipPresentations(
			project.videoVisualPresentations, new Set(authoredClips.map((clip: Readonly<Record<string, unknown>>) => clip.id)), origins,
		),
	};
	// This picture session borrows the flattened track layout without taking over
	// the programme's audio mix or automation.
	Object.assign(draft, createDefaultFramescaperAudioFinishingFinishing(draft));
	draft.featureRequirements = reconcileFramescaperProjectFeatureRequirementsFinishing(profile, draft);
	if (!validateFramescaperProjectFinishing(profile, draft)) throw new TypeError('Invalid nested finishing preview project.');
	return draft;
}
