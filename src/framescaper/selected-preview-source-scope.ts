/* SPDX-License-Identifier: AGPL-3.0-only */

import { collectProjectSourceIds } from '../common/editor/retention.js';
import { reconcileFramescaperProjectFeatureRequirementsFinishing } from './editor-project-feature-requirements-finishing.ts';
import { validateFramescaperProjectFinishing, type FramescaperProjectFinishing } from './editor-project-finishing.ts';

type Data = Readonly<Record<string, unknown>>;

/** An exact picture session borrows sources used by the timeline or its render graph. */
export function scopeSelectedPreviewSources(profile: unknown, project: FramescaperProjectFinishing): FramescaperProjectFinishing {
	if (!isRecord(project.projectBin) || !Array.isArray(project.sources) || !Array.isArray(project.clips)
		|| !Array.isArray(project.projectBin.clips)) return project;
	const sources = project.sources.filter(isRecord);
	const timelineSourceIds = new Set(project.clips.filter(isRecord).map(({ sourceId }) => sourceId));
	const candidates = sources.filter(source => source.kind === 'video' && source.timingAsset != null && !timelineSourceIds.has(source.id));
	if (candidates.length === 0) return project;
	const candidateIds = new Set(candidates.map(({ id }) => id));
	const needed = new Set<unknown>();
	collectProjectSourceIds({ ...project, projectBin: { clips: [] }, sources: sources.map(source => (
		candidateIds.has(source.id) ? { ...source, characteristics: null } : source
	)) }, needed);
	const binClips = project.projectBin.clips.filter(isRecord);
	const binSources = new Map(binClips.map(({ id, sourceId }) => [id, sourceId]));
	for (const { owner } of project.videoVisualPresentations) {
		if (owner.kind === 'source') needed.add(owner.id);
		if (owner.kind === 'clip') needed.add(binSources.get(owner.id));
	}
	for (const { sourceId } of project.videoProcessorStacks) needed.add(sourceId);
	const dormant = new Set(candidates.filter(({ id }) => !needed.has(id)).map(({ id }) => id));
	if (dormant.size === 0) return project;
	const scoped: Record<string, unknown> = {
		...project,
		sources: sources.filter(({ id }) => !dormant.has(id)),
		projectBin: { ...project.projectBin, clips: binClips.filter(({ sourceId }) => !dormant.has(sourceId)) },
		videoSourceColorInterpretations: project.videoSourceColorInterpretations.filter(({ sourceId }) => !dormant.has(sourceId)),
	};
	scoped.featureRequirements = reconcileFramescaperProjectFeatureRequirementsFinishing(profile, scoped);
	if (!validateFramescaperProjectFinishing(profile, scoped)) throw new TypeError('Invalid selected preview source scope.');
	return scoped;
}

function isRecord(value: unknown): value is Data {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}
