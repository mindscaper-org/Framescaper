/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { TestContext } from 'node:test';
import { FRAMESCAPER_DESKTOP_PROJECT_LIBRARY_HANDSHAKE } from '../../src/framescaper/desktop-project-library-renderer-contract.ts';
import {
	connectFramescaperDesktopProjectLibraryRenderer,
	type FramescaperDesktopProjectLibraryRenderer,
} from '../../src/framescaper/desktop-project-library-renderer.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProjectStore } from '../../src/framescaper/editor-project-store.ts';
import { createFramescaperProject, type FramescaperProject } from '../../src/framescaper/editor-project.ts';
import { createInstrumentedIndexedDB } from './instrumented-indexeddb.js';

type Store = ReturnType<typeof createFramescaperProjectStore>;
export type Method = (...args: readonly unknown[]) => unknown;
export type Data = Record<string, unknown>;

interface Library {
	metadataRevision: number;
	readonly documents: Map<string, string>;
	readonly admitted: Map<string, Data>;
	readonly calls: string[];
}

const API_FIELDS = [
	'connect', 'handshakeState', 'listProjects', 'readProjectBundle', 'readBodyChunk',
	'beginPublication', 'writePublicationChunk', 'finishPublication', 'abortPublication', 'deleteProject',
	'duplicateProject', 'claimProjectWriteFence', 'checkProjectWriteFence',
] as const;
const RESTORED = new WeakSet<object>();
export async function connect(
	context: TestContext,
	library: Library,
	overrides: Readonly<Record<string, Method>> = {},
): Promise<FramescaperDesktopProjectLibraryRenderer> {
	const store = await durableStore(context);
	installBridge(context, createBridge(library, overrides));
	const renderer = await connectFramescaperDesktopProjectLibraryRenderer(PROFILE, store);
	assert.ok(renderer);
	library.calls.length = 0;
	return renderer;
}

export async function durableStore(context: TestContext): Promise<Store> {
	const store = createFramescaperProjectStore(PROFILE, {
		indexedDB: createInstrumentedIndexedDB(), preferOpfs: false, storageManager: persistentStorage(),
	});
	await store.ready();
	context.after(() => store.close());
	return store;
}

export function createLibrary(): Library {
	return { metadataRevision: 0, documents: new Map(), admitted: new Map(), calls: [] };
}

export function createBridge(library: Library, overrides: Readonly<Record<string, Method>> = {}): Data {
	const base: Record<string, Method> = {
		connect: async () => ({ ...FRAMESCAPER_DESKTOP_PROJECT_LIBRARY_HANDSHAKE }),
		handshakeState: () => 'admitted',
		listProjects: async () => catalogOf(library),
		readProjectBundle: async (projectId) => bundleFor(library, String(projectId)),
		readBodyChunk: async () => new Uint8Array(),
		claimProjectWriteFence: async () => 'aa'.repeat(24),
		checkProjectWriteFence: async () => true,
		beginPublication: async (request) => admissionFor(library, request as Data),
		writePublicationChunk: async () => undefined,
		finishPublication: async (request) => bundleFor(library, commit(library, request as Data)),
		abortPublication: async (request) => library.admitted.delete(String((request as Data).publicationId)),
		deleteProject: async (request) => deleteFrom(library, request as Data),
		duplicateProject: async (request) => {
			const { sourceProjectId, copyProjectId, title, timestamp } = request as Record<string, string>;
			const source = JSON.parse(library.documents.get(sourceProjectId)!) as Data;
			const copy = { ...source, id: copyProjectId, title, revision: 0, updatedAt: timestamp };
			library.documents.set(copyProjectId, JSON.stringify(copy));
			library.metadataRevision += 1;
			return bundleFor(library, copyProjectId);
		},
	};
	return Object.freeze(Object.fromEntries(API_FIELDS.map((field) => [field, (...args: readonly unknown[]) => {
		library.calls.push(field);
		return (overrides[field] ?? base[field]!)(...args);
	}])));
}

/** The fake main holds one admitted project per publication id, the way the real session does. */
export function admissionFor(library: Library, request: Data): Data {
	const bodies = request.bodies as readonly unknown[];
	library.admitted.set(String(request.publicationId), request.project as Data);
	return {
		publicationId: request.publicationId,
		maximumChunkBytes: 4 * 1024 * 1024,
		bodyCount: bodies.length,
		requiredBodyIndexes: bodies.map((_body, index) => index),
	};
}

export function commit(library: Library, request: Data): string {
	const pending = library.admitted.get(String(request.publicationId));
	assert.ok(pending, 'the publication was admitted before it finished');
	const projectId = String(pending.id);
	library.documents.set(projectId, JSON.stringify(pending));
	library.metadataRevision += 1;
	return projectId;
}

export function deleteFrom(library: Library, request: Data): Data {
	const projectId = String(request.projectId);
	library.documents.delete(projectId);
	library.metadataRevision += 1;
	return { projectId, metadataRevision: library.metadataRevision, deleted: true };
}

export function catalogOf(library: Library): Data {
	return {
		metadataRevision: library.metadataRevision,
		projects: [...library.documents.values()].map((document) => {
			const { id, title, revision, updatedAt } = JSON.parse(document) as Data;
			return { id, title, revision, updatedAt };
		}),
	};
}

export function bundleFor(library: Library, projectId: string): Data | null {
	const document = library.documents.get(projectId);
	return document === undefined ? null : documentBundle(library.metadataRevision, JSON.parse(document) as Data);
}

export function documentBundle(metadataRevision: number, project: object): Data {
	const document = JSON.stringify(project);
	const parsed = project as Data;
	const digest = createHash('sha256').update(document).digest('hex');
	return {
		metadataRevision,
		project: {
			id: `entry-${String(parsed.id)}`, projectId: String(parsed.id), name: parsed.title,
			metadataFile: `entry-${String(parsed.id)}/${String(parsed.revision)}-${digest}.json`,
			preferredProduct: 'framescaper', updatedAtMs: 1,
			schemaFamily: 'framescaper', schemaVersion: 1, projectRevision: parsed.revision,
			byteLength: Buffer.byteLength(document), sha256: digest,
		},
		document,
		bodies: [],
	};
}

export function withRow(bundle: Data, patch: Data): Data {
	return { ...bundle, project: { ...(bundle.project as Data), ...patch } };
}

export function seed(library: Library, projectId: string): FramescaperProject {
	const project = createFramescaperProject(PROFILE, {
		id: projectId, title: 'Seeded', now: '2026-09-01T09:00:00.000Z',
	});
	library.documents.set(projectId, JSON.stringify(project));
	library.metadataRevision += 1;
	return project;
}

export function committed(library: Library, projectId: string): unknown {
	const document = library.documents.get(projectId);
	assert.ok(document);
	return JSON.parse(document) as unknown;
}

export function summary(patch: Data): Data {
	return { id: 'catalog', title: 'Catalog project', revision: 2, updatedAt: '2026-09-01T08:00:00.000Z', ...patch };
}

export function advance(project: FramescaperProject, revision: number, title: string): FramescaperProject {
	return Object.freeze({ ...project, revision, title });
}

export function persistentStorage(): StorageManager {
	return {
		estimate: async () => ({ usage: 0, quota: 1024 * 1024 * 1024 }),
		persisted: async () => true, persist: async () => true,
	} as unknown as StorageManager;
}

export function frozenTree(projectLibrary: unknown): object {
	return Object.freeze({ v1: Object.freeze({ projectLibrary }) });
}

export function data(value: unknown): PropertyDescriptor {
	return { configurable: true, enumerable: true, value };
}

export function installBridge(context: TestContext, projectLibrary: unknown): void {
	installGlobal(context, data(frozenTree(projectLibrary)));
}

export function installGlobal(context: TestContext, descriptor: PropertyDescriptor): void {
	if (!RESTORED.has(context)) {
		RESTORED.add(context);
		const prior = Object.getOwnPropertyDescriptor(globalThis, 'framescaperDesktop');
		context.after(() => {
			if (prior) Object.defineProperty(globalThis, 'framescaperDesktop', prior);
			else Reflect.deleteProperty(globalThis, 'framescaperDesktop');
		});
	}
	Object.defineProperty(globalThis, 'framescaperDesktop', descriptor);
}
