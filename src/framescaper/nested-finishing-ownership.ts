/* SPDX-License-Identifier: AGPL-3.0-only */

import { fingerprintNativeMediaPlan } from '../common/editor/native-media-plan-canonical-form.ts';
import { normalizeVideoTransitionV1 } from '../common/editor/video-transition-v1.ts';
import type { VideoVisualPresentationV1 } from '../common/editor/video-visual-presentation-v27.ts';
import { retimeFramescaperVideoTransition } from './editor-project-transition-duration.ts';
import type { FramescaperNestedClipOriginsSequence } from './editor-project-sequence-nested-sequence.ts';

type Data = Readonly<Record<string, unknown>>;

export function projectNestedClipPresentations(
	presentations: readonly VideoVisualPresentationV1[],
	authoredTimelineClipIds: ReadonlySet<unknown>,
	origins: Readonly<FramescaperNestedClipOriginsSequence>,
): readonly VideoVisualPresentationV1[] {
	const occurrences = new Map<string, string[]>();
	for (const [clipId, origin] of origins) {
		const placements = occurrences.get(origin.clipId) ?? [];
		placements.push(clipId);
		occurrences.set(origin.clipId, placements);
	}
	return presentations.flatMap((presentation) => {
		const { owner } = presentation;
		if (owner.kind !== 'clip' || !authoredTimelineClipIds.has(owner.id)) return [presentation];
		return (occurrences.get(owner.id) ?? []).map((clipId) => ({
			...presentation,
			id: nestedVideoIdentity('presentation', presentation.id, clipId),
			owner: { kind: 'clip' as const, id: clipId },
		}));
	});
}

export function projectNestedVideoTrackTransitions(
	tracks: readonly object[],
	authoredTracks: readonly Data[],
	clips: readonly Data[],
	origins: Readonly<FramescaperNestedClipOriginsSequence>,
): Record<string, unknown>[] {
	const clipsById = new Map(clips.map(clip => [String(clip.id), clip]));
	const authoredTracksById = new Map(authoredTracks.map(track => [track.id, track]));
	return tracks.map(value => {
		const track: Record<string, unknown> = { ...value };
		if (track.type !== 'video' || !Array.isArray(track.clipIds)) return track;
		const clipIds: readonly unknown[] = track.clipIds;
		const original = authoredTracksById.get(origins.get(String(clipIds[0]))?.trackId);
		const placements = new Map(clipIds.map(clipId => {
			const id = String(clipId);
			return [origins.get(id)?.clipId, clipsById.get(id)];
		}));
		const transitions: readonly unknown[] = Array.isArray(original?.videoTransitions) ? original.videoTransitions : [];
		track.videoTransitions = transitions.flatMap(value => {
			const transition = normalizeVideoTransitionV1(value);
			const outgoing = placements.get(transition.outgoingClipId);
			const incoming = placements.get(transition.incomingClipId);
			if (!outgoing || !incoming) return [];
			const duration = Number(outgoing.sequenceStartFrame) + Number(outgoing.sequenceFrameCount) - Number(incoming.sequenceStartFrame);
			if (duration < 1) return [];
			const outgoingClipId = String(outgoing.id), incomingClipId = String(incoming.id);
			return [retimeFramescaperVideoTransition({ ...transition, outgoingClipId, incomingClipId,
				id: nestedVideoIdentity('transition', transition.id, outgoingClipId, incomingClipId) }, duration)];
		});
		return track;
	});
}

function nestedVideoIdentity(kind: string, ...components: string[]): string {
	return `framescaper-flat-${kind}-${fingerprintNativeMediaPlan(components).sha256.slice(0, 32)}`;
}
