/* SPDX-License-Identifier: AGPL-3.0-only */

import { fingerprintNativeMediaPlan } from '../common/editor/native-media-plan-canonical-form.ts';
import { normalizeVideoTransitionV1 } from '../common/editor/video-transition-v1.ts';
import { normalizeVideoAdjustmentLayerV1, type VideoAdjustmentLayerV1 } from '../common/editor/video-visual-model-v24.ts';
import type { VideoVisualPresentationV1 } from '../common/editor/video-visual-presentation-v27.ts';
import { retimeFramescaperVideoTransition } from './editor-project-transition-duration.ts';
import { materializeFramescaperNestedPictureClipSequence } from './editor-project-sequence-nested-picture.ts';
import { nestedPictureFrameInteger } from './editor-project-sequence-nested-retime.ts';
import type { FramescaperNestedClipOriginsSequence, FramescaperNestedSequenceWindow, FramescaperNestedVisualPlaybackSequence } from './editor-project-sequence-nested-sequence.ts';
import type { FramescaperProjectFinishing } from './editor-project-finishing.ts';

type Data = Readonly<Record<string, unknown>>;

export interface NestedFinishingVisualPlayback extends FramescaperNestedVisualPlaybackSequence {
	readonly authoredAdjustments: readonly VideoAdjustmentLayerV1[];
	readonly authoredClipIds: ReadonlySet<unknown>;
	readonly authoredTracks: readonly Data[];
	readonly origins: FramescaperNestedClipOriginsSequence;
}

export function createNestedFinishingVisualPlayback(project: FramescaperProjectFinishing): NestedFinishingVisualPlayback {
	const authoredTracks = nestedRecords(project.tracks);
	const authoredClips = nestedRecords(project.clips);
	const authoredAdjustments = nestedRecords(project.videoAdjustmentLayers).map(normalizeVideoAdjustmentLayerV1);
	const clips = new Map<string, Data>();
	for (const clip of authoredClips) {
		if (clip.kind === 'still' || clip.kind === 'generator') clips.set(String(clip.id), clip);
	}
	const clipsByTrackId = new Map<string, readonly Data[]>();
	if (clips.size > 0) for (const track of authoredTracks) {
		if (track.type !== 'video' || !Array.isArray(track.clipIds)) continue;
		const visuals = track.clipIds.map((id: unknown) => clips.get(String(id))).filter(clip => clip !== undefined);
		if (visuals.length > 0) clipsByTrackId.set(String(track.id), visuals);
	}
	const sequencesWithAdjustments = new Map<string, { count: number; windows: FramescaperNestedSequenceWindow[] }>();
	for (const { sequenceId } of authoredAdjustments) {
		const placements = sequencesWithAdjustments.get(sequenceId) ?? { count: 0, windows: [] };
		placements.count += 1;
		sequencesWithAdjustments.set(sequenceId, placements);
	}
	return {
		authoredAdjustments, authoredClipIds: new Set(authoredClips.map(({ id }) => id)), authoredTracks, origins: new Map(),
		clipsByTrackId, placedClips: [], clipIdsByTrackId: new Map(), sequencesWithAdjustments,
		materializeClip: materializeFramescaperNestedPictureClipSequence,
	};
}

export function projectNestedFinishingPresentations(
	presentations: readonly VideoVisualPresentationV1[],
	visuals: NestedFinishingVisualPlayback,
	adjustmentOccurrences: ReadonlyMap<string, readonly string[]>,
): readonly VideoVisualPresentationV1[] {
	const occurrences = new Map<string, string[]>();
	for (const [clipId, origin] of visuals.origins) {
		const placements = occurrences.get(origin.clipId) ?? [];
		placements.push(clipId);
		occurrences.set(origin.clipId, placements);
	}
	return presentations.flatMap((presentation) => {
		const { owner } = presentation;
		const placements = owner.kind === 'clip' && visuals.authoredClipIds.has(owner.id) ? occurrences.get(owner.id) ?? []
			: owner.kind === 'adjustment-layer' ? adjustmentOccurrences.get(owner.id) : undefined;
		if (!placements) return [presentation];
		return placements.map(id => ({
			...presentation,
			id: nestedVideoIdentity('presentation', presentation.id, id),
			owner: { ...owner, id },
		}));
	});
}

export function projectNestedFinishingTracks(
	tracks: readonly object[],
	clips: readonly Data[],
	visuals: NestedFinishingVisualPlayback,
): Record<string, unknown>[] {
	const { authoredTracks, clipIdsByTrackId, origins } = visuals;
	const clipsById = new Map(clips.map(clip => [String(clip.id), clip]));
	const authoredTracksById = new Map(authoredTracks.map(track => [track.id, track]));
	return tracks.map(value => {
		const track: Record<string, unknown> = { ...value };
		if (track.type !== 'video' || !Array.isArray(track.clipIds)) return track;
		const clipIds: readonly unknown[] = clipIdsByTrackId.get(String(track.id)) ?? track.clipIds;
		track.clipIds = clipIds;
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

export function projectNestedFinishingAdjustments(
	sequenceId: string, tracks: readonly Data[], visuals: NestedFinishingVisualPlayback,
): { readonly layers: readonly VideoAdjustmentLayerV1[]; readonly occurrences: ReadonlyMap<string, readonly string[]> } {
	const occurrences = new Map<string, string[]>();
	if (visuals.authoredAdjustments.length === 0) return { layers: [], occurrences };
	const trackIdsByPath = new Map<string, Map<string, string>>();
	const effectIdsByPath = new Map<string, Map<string, string>>();
	for (const origin of visuals.origins.values()) {
		if (!origin.effectIds) continue;
		const key = JSON.stringify(origin.subsequencePath);
		const ids = effectIdsByPath.get(key) ?? new Map<string, string>();
		for (const [authoredId, id] of origin.effectIds) ids.set(authoredId, id);
		effectIdsByPath.set(key, ids);
	}
	for (const track of tracks) {
		if (track.type !== 'video' || !Array.isArray(track.clipIds)) continue;
		const source = visuals.origins.get(String(track.clipIds[0]));
		if (!source) continue;
		const key = JSON.stringify(source.subsequencePath);
		const trackIds = trackIdsByPath.get(key) ?? new Map<string, string>();
		trackIds.set(source.trackId, String(track.id));
		trackIdsByPath.set(key, trackIds);
	}
	const layers = visuals.authoredAdjustments.flatMap(layer => {
		const ids: string[] = [];
		occurrences.set(layer.id, ids);
		return (visuals.sequencesWithAdjustments.get(layer.sequenceId)?.windows ?? []).flatMap(window => {
			const path = JSON.stringify(window.subsequencePath);
			const targets = trackIdsByPath.get(path);
			if (!targets) return [];
			const targetTrackIds = layer.targetTrackIds.map(id => targets.get(id)).filter(id => id !== undefined);
			if (targetTrackIds.length === 0) return [];
			const range = window.placeRange(layer.sequenceStartFrame, layer.sequenceStartFrame + layer.sequenceFrameCount);
			if (!range) return [];
			const sequenceStartFrame = nestedPictureFrameInteger(range.startFrame, 'adjustment start');
			const sequenceEndFrame = nestedPictureFrameInteger(range.endFrame, 'adjustment end');
			const id = nestedVideoIdentity('adjustment', layer.id, ...window.subsequencePath);
			ids.push(id);
			const localEffects = effectIdsByPath.get(path);
			const effectIds = localEffects ? layer.effectIds.map(effectId => localEffects.get(effectId) ?? effectId) : layer.effectIds;
			return [{ ...layer, id, sequenceId, sequenceStartFrame, sequenceFrameCount: sequenceEndFrame - sequenceStartFrame, targetTrackIds, effectIds }];
		});
	});
	return { layers, occurrences };
}

function nestedRecords(value: unknown): readonly Data[] {
	if (!Array.isArray(value)) throw new TypeError('Nested finishing requires timeline clips and tracks.');
	return value.map((row: unknown) => {
		if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Invalid nested finishing timeline row.');
		return row as Data;
	});
}

function nestedVideoIdentity(kind: string, ...components: string[]): string {
	return `framescaper-flat-${kind}-${fingerprintNativeMediaPlan(components).sha256.slice(0, 32)}`;
}
