/* SPDX-License-Identifier: AGPL-3.0-only */
import { freezeMotionValue, motionArray, motionRecord } from '../common/editor/motion-values.ts';
import { createEditorProjectStorageProfile } from '../common/editor/storage/project-storage-profile.ts';
import { VIDEO_TIMING_ASSET_MAXIMUM_FRAMES } from '../common/editor/video-timing-asset-reference.ts';
import { cloneFramescaperProject, FRAMESCAPER_PROJECT_FIELDS, type FramescaperProject } from './editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from './editor-project-runtime-profile.ts';
import { normalizeFramescaperCompositionLink, type FramescaperCompositionLink } from './editor-project-successor-link.ts';
import { ownDataDescriptor } from '../common/foundation/data-property-descriptor.ts';

export const FRAMESCAPER_SUCCESSOR_STORAGE_PROFILE = createEditorProjectStorageProfile({
	databaseName: 'kw-media-framescaper-editor-v2', opfsDirectoryName: 'framescaper-editor-v2-sources',
	opfsWorkerName: 'framescaper-editor-v2-opfs-storage', projectLockPrefix: 'kw-media-framescaper-editor-v2-lock:',
});
export type FramescaperSuccessorProject = Omit<FramescaperProject, 'schemaVersion'> & {
	readonly id: string; readonly title: string;
	readonly sources: FramescaperProject['sources']; readonly clips: FramescaperProject['clips'];
	readonly schemaVersion: 2; readonly compositionLinks: readonly FramescaperCompositionLink[];
};

const frozenProjects = new WeakMap<object, boolean>();

export function migrateFramescaperSuccessorProject(value: unknown): FramescaperSuccessorProject {
	const project = cloneFramescaperProject(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, value);
	return sealSuccessorProject(project, []);
}
export function normalizeFramescaperSuccessorProject(value: unknown): FramescaperSuccessorProject {
	if (value !== null && typeof value === 'object') {
		const verified = frozenProjects.get(value);
		if (verified) return value as FramescaperSuccessorProject;
		if (verified === false) {
			if (isFrozenDataTree(value)) {
				frozenProjects.set(value, true);
				return value as FramescaperSuccessorProject;
			}
			frozenProjects.delete(value);
		}
	}
	const record = motionRecord(value, [...FRAMESCAPER_PROJECT_FIELDS, 'compositionLinks'], 'Framescaper successor project');
	if (record.schemaVersion !== 2) throw new RangeError('Framescaper successor requires family schema version 2.');
	const { compositionLinks, ...baseline } = record;
	const project = cloneFramescaperProject(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, { ...baseline, schemaVersion: 1 });
	const links = motionArray(compositionLinks, 16384, 'composition links').map(normalizeFramescaperCompositionLink);
	// Live activation and portable planning retain all generated linked timing tables together.
	if (links.reduce((sum, link) => sum + BigInt(link.output.durationFrames), 0n) > BigInt(VIDEO_TIMING_ASSET_MAXIMUM_FRAMES)) throw new RangeError('Successor project exceeds its aggregate generated timing-frame budget.');
	const sourceKindsById = new Map(project.sources.map((source) => [source.id, source.kind]));
	const linked = new Set<string>();
	for (const link of links) {
		if (!sourceKindsById.has(link.sourceId) || linked.has(link.sourceId)) throw new RangeError('Composition link requires one unique existing source.');
		linked.add(link.sourceId);
		if (link.audioSourceId !== undefined) {
			if (linked.has(link.audioSourceId) || sourceKindsById.get(link.audioSourceId) !== 'audio') throw new RangeError('Composition companion audio requires one unique existing audio source.');
			linked.add(link.audioSourceId);
		}
	}
	return sealSuccessorProject(project, links);
}

function sealSuccessorProject(project: FramescaperProject, links: readonly FramescaperCompositionLink[]): FramescaperSuccessorProject {
	const snapshot = freezeMotionValue({ ...project, schemaVersion: 2 as const, compositionLinks: links });
	frozenProjects.set(snapshot, false);
	return snapshot;
}

// Some normalizers freeze their outer records before returning them. Verify
// every descendant before reusing a snapshot for a later admission.
function isFrozenDataTree(root: object): boolean {
	const pending: unknown[] = [root];
	const seen = new WeakSet<object>();
	while (pending.length > 0) {
		const value = pending.pop();
		if (typeof value === 'function') return false;
		if (value === null || typeof value !== 'object' || seen.has(value)) continue;
		const prototype: unknown = Object.getPrototypeOf(value);
		if (!Object.isFrozen(value) || (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)) return false;
		seen.add(value);
		for (const key of Reflect.ownKeys(value)) {
			const descriptor = ownDataDescriptor(value, key);
			if (!descriptor) return false;
			pending.push(descriptor.value);
		}
	}
	return true;
}
export function assertFramescaperSuccessorLine(line: unknown) {
	if (line !== 'successor') throw new RangeError('Framescaper v2 migration requires the explicit 1.1 successor development line.');
}
