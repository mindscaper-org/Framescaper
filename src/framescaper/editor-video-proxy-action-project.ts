/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorProjectChangedError, type EditorProjectToken } from '../common/editor/controller/shared/lifecycle.ts';

export interface VideoProxyProjectOwner {
	readonly project: unknown;
	captureProjectGeneration?(projectId: string): EditorProjectToken;
	assertProjectGeneration?(token: EditorProjectToken): void;
}

/** Hold the active project across awaits while allowing its document revision to advance. */
export function captureActiveVideoProxyProject(owner: VideoProxyProjectOwner, project: Readonly<Record<string, unknown>>) {
	const projectId = identifier(project.id);
	const token = owner.captureProjectGeneration?.(projectId);
	return () => {
		if (token) owner.assertProjectGeneration?.(token);
		try {
			const current = exactProject(owner.project);
			if (current.id === projectId) return current;
		} catch { /* The active document may have closed or changed format. */ }
		throw new EditorProjectChangedError();
	};
}

export function captureActiveVideoProxySource(
	owner: VideoProxyProjectOwner, project: Readonly<Record<string, unknown>>, source: ReturnType<typeof videoSource>,
) {
	const requireProject = captureActiveVideoProxyProject(owner, project);
	const sourceId = identifier(source.id);
	const requireSource = () => {
		const currentProject = requireProject();
		if (currentProject === project) return source;
		try {
			const current = videoSource(currentProject, sourceId);
			if (current.storageKey === source.storageKey && current.contentSha256 === source.contentSha256) return current;
		} catch { /* The selected video may have been removed during the operation. */ }
		throw new EditorProjectChangedError();
	};
	return { requireProject, requireSource };
}

export function currentVideoProxyTarget<Value>(read: () => Value): Value | undefined {
	try { return read(); }
	catch (error) {
		if (error instanceof EditorProjectChangedError) return undefined;
		throw error;
	}
}

export function exactProject(value: unknown): Readonly<Record<string, unknown>> {
	if (!value || typeof value !== 'object' || Array.isArray(value)
		|| (value as Readonly<Record<string, unknown>>).schemaFamily !== 'framescaper'
		|| (value as Readonly<Record<string, unknown>>).schemaVersion !== 1) {
		throw new Error('Editorial proxy mutation requires a writable Framescaper 1.0 project.');
	}
	return value as Readonly<Record<string, unknown>>;
}

export function videoSource(
	project: Readonly<Record<string, unknown>>,
	sourceId: string,
): Readonly<Record<string, unknown>> & { readonly proxyAttachment: unknown | null } {
	const sources = project.sources;
	if (!Array.isArray(sources)) throw new TypeError('The Framescaper project source list is invalid.');
	const source = sources.find((candidate) => (
		candidate && typeof candidate === 'object'
		&& (candidate as Readonly<Record<string, unknown>>).id === sourceId
	)) as (Readonly<Record<string, unknown>> & { readonly proxyAttachment?: unknown }) | undefined;
	if (!source || source.kind !== 'video') throw new ReferenceError(`Video source ${sourceId} does not exist.`);
	if (!Object.hasOwn(source, 'proxyAttachment')) {
		throw new TypeError(`Video source ${sourceId} has no proxy-attachment carrier.`);
	}
	return source as Readonly<Record<string, unknown>> & { readonly proxyAttachment: unknown | null };
}

export function linkedProjectBinClipId(project: Readonly<Record<string, unknown>>, sourceId: string): string {
	const projectBin = project.projectBin as Readonly<Record<string, unknown>> | null;
	const clips = projectBin?.clips;
	if (!Array.isArray(clips)) throw new Error(`Source ${sourceId} has no Project Bin relink occurrence.`);
	const candidates = clips.filter((candidate) => (
		candidate && typeof candidate === 'object'
		&& (candidate as Readonly<Record<string, unknown>>).kind === 'video'
		&& (candidate as Readonly<Record<string, unknown>>).sourceId === sourceId
	));
	if (candidates.length !== 1 || typeof (candidates[0] as Readonly<Record<string, unknown>>).id !== 'string') {
		throw new Error(`Source ${sourceId} requires one exact Project Bin video occurrence to relink.`);
	}
	return identifier(String((candidates[0] as Readonly<Record<string, unknown>>).id));
}

export function identifier(value: unknown): string {
	if (typeof value !== 'string' || !/^[\x21-\x7e]{1,256}$/u.test(value)) {
		throw new TypeError('A bounded printable Framescaper video-proxy identifier is required.');
	}
	return value;
}
