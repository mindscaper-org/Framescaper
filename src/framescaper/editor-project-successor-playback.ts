/* SPDX-License-Identifier: AGPL-3.0-only */
import type { PlaybackProjectService } from '../common/editor/controller/source/playback-project-service.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { acquireFramescaperActivationTiming } from './editor-project-playback-timing.ts';
import { createFramescaperPlaybackProjectService } from './editor-project-playback.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from './editor-project-runtime-profile.ts';
import { normalizeFramescaperSuccessorProject, type FramescaperSuccessorProject } from './editor-project-successor.ts';
import { framescaperSuccessorBaselineProject } from './editor-project-successor-commands.ts';
import { createFramescaperCompositionSourceResolver } from './editor-composition-link-source.ts';
import { framescaperSuccessorOpaqueProject } from './editor-project-successor-opaque.ts';
import { opaqueFramescaperPlaybackProjection } from './editor-project-playback-projection.ts';
const CANONICAL = new WeakMap<object, FramescaperSuccessorProject>();
export function framescaperSuccessorPlaybackCanonicalProject(value: object): FramescaperSuccessorProject | null { return CANONICAL.get(value) ?? null; }
function associated<T extends { readonly project: object }>(result: T, value: unknown): T {
	CANONICAL.set(result.project, normalizeFramescaperSuccessorProject(value)); return result;
}
/** Existing timeline evaluation receives a transient v1 shape, while session and storage retain canonical v2 intent. */
export function createFramescaperSuccessorPlayback(media: AudioEditorProjectStore): PlaybackProjectService {
	const ordinary = createFramescaperPlaybackProjectService(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, { timingStore: media });
	const project = framescaperSuccessorBaselineProject;
	const projected = <T extends { readonly project: object }>(value: object, action: () => T) => {
		const opaque = framescaperSuccessorOpaqueProject(value);
		return opaque ? opaqueFramescaperPlaybackProjection(opaque) : associated(action(), value);
	};
	return Object.freeze({
		async prepareProjectForActivation(value: object, options: { signal?: AbortSignal } = {}) {
			options.signal?.throwIfAborted(); if (framescaperSuccessorOpaqueProject(value)) return;
			const resolver = createFramescaperCompositionSourceResolver(value);
			const canonical = resolver.project; const baseline = project(canonical);
			const sourceById = new Map(baseline.sources.map(source => [source.id, source]));
			const linkedTiming = canonical.compositionLinks.map((link) => {
				options.signal?.throwIfAborted(); const source = sourceById.get(link.sourceId)!;
				const resolved = resolver.picture(source)!;
				return { source, timing: resolved.timing };
			});
			const timing = new Map<string, { bytes: Uint8Array; body?: Blob }>(linkedTiming.map(({ timing }) => [
				timing.reference.storageKey, { bytes: timing.bytes },
			]));
			const preparation = createFramescaperPlaybackProjectService(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, { timingStore: {
				loadMediaAsset(key: string, readOptions?: { signal?: AbortSignal }) {
					const linked = timing.get(key);
					if (!linked) return media.loadMediaAsset(key, readOptions);
					linked.body ??= new Blob([new Uint8Array(linked.bytes)]);
					return linked.body;
				},
			} });
			const staged = await preparation.prepareProjectForActivation?.(baseline, options);
			return acquireFramescaperActivationTiming(
				linkedTiming.map(({ source, timing }) => ({ source, index: timing.index })),
				staged,
				options.signal,
			);
		},
		projectForActivationAdmission: (value: object) => projected(value, () => ordinary.projectForActivationAdmission!(project(value))),
		projectForPlayback: (value: object) => projected(value, () => ordinary.projectForPlayback(project(value))),
		projectForAudioRenderedFallbackDelivery: (value: object) => projected(value, () => ordinary.projectForAudioRenderedFallbackDelivery(project(value))),
		projectForVideoRenderedFallbackDelivery: (value: object) => projected(value, () => ordinary.projectForVideoRenderedFallbackDelivery(project(value))),
	}) as PlaybackProjectService;
}
