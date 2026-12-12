/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFramescaperSuccessorEnvironment } from '../src/framescaper/editor-project-successor-environment.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { exportFramescaperSuccessorPortableArchive } from '../src/framescaper/editor-project-successor-portable-export.ts';
import { withFramescaperSuccessorPortableArchive } from '../src/framescaper/editor-project-successor-portable-inspect.ts';
import { bindFramescaperSuccessorPortableProject, planFramescaperSuccessorPortableStorageBindings } from '../src/framescaper/editor-project-successor-portable-rebinding.ts';
import { createFramescaperBaselineImageFixture } from './helpers/framescaper-baseline-image-fixture.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

test('ordinary portable import resolves media collisions without rescanning the admitted sources and descriptors', async (context) => {
	const image = createFramescaperBaselineImageFixture({ imageOnly: true });
	const sources = Array.from({ length: 80 }, (_value, index) => {
		const id = `portable-image-${index}`;
		return { ...image.source, id, storageKey: id };
	});
	const runtime = createFramescaperSuccessorRuntime({ line: 'successor' });
	const project = runtime.applyCommand(runtime.createProject({ id: 'portable-binding-index' }), {
		type: 'batch', commands: sources.map(source => ({ type: 'image-source/set', sourceId: source.id, expectedSource: null, source })),
	});
	const bytes = new Blob([image.bytes.slice()]);
	const output = await exportFramescaperSuccessorPortableArchive(project, {
		getMediaAssetMetadata: async (sourceId: string) => ({ sourceId, size: bytes.size, sha256: image.source.contentSha256 }),
		loadMediaAsset: async () => bytes, async *readSourceChunks() {},
	}, { readAsset: async () => null });
	assert.ok(output.blob);
	const indexedDB = createInstrumentedIndexedDB() as unknown as IDBFactory;
	const environment = await createFramescaperSuccessorEnvironment({ line: 'successor', storeOptions: { indexedDB, preferOpfs: false } });
	context.after(() => environment.close());
	const expected = new Set(sources.slice(2).map(({ id }) => id));
	context.mock.method(environment.store, 'getMediaAssetMetadata', async (sourceId: string) => {
		if (sourceId === sources[0]!.id) return null;
		return { sourceId, size: bytes.size, sha256: expected.has(sourceId) ? '0'.repeat(64) : image.source.contentSha256 };
	});
	await withFramescaperSuccessorPortableArchive(output.blob, undefined, async (_envelope, closure) => {
		await context.test('storage collision lookups use indexed authority', async () => {
			let comparisons = 0;
			for (const inventory of [closure.ordinary.sources, closure.ordinaryManifest.assets]) {
				Object.defineProperty(inventory, 'find', { value: (predicate: (item: unknown) => boolean) =>
					Reflect.apply<readonly unknown[], [callback: (item: unknown) => boolean], unknown>(Array.prototype.find, inventory, [item => {
						comparisons += 1;
						return predicate(item);
					}]) });
			}
			const storageSourceIds = await planFramescaperSuccessorPortableStorageBindings(closure, environment.store);
			assert.deepEqual(storageSourceIds, [...expected]);
			const { project: rebound } = bindFramescaperSuccessorPortableProject(closure, { copy: null, storageSourceIds });
			for (const source of rebound.sources) {
				if (expected.has(source.id)) assert.match(String(source.storageKey), /^successor-import:[a-f0-9]{64}$/u);
				else assert.equal(source.storageKey, source.id);
			}
			assert.equal(comparisons, 0);
		});
		await context.test('binding reuses the already cloned source graph on open and Copy', () => {
			const admittedSources = new Set<unknown>(closure.project.sources);
			const clone = globalThis.structuredClone;
			let individualSourceClones = 0;
			globalThis.structuredClone = function <Value>(value: Value, options?: StructuredSerializeOptions): Value {
				if (admittedSources.has(value)) individualSourceClones += 1;
				return clone(value, options);
			};
			try {
				const opened = bindFramescaperSuccessorPortableProject(closure, { copy: null, storageSourceIds: [] });
				const copy = { id: 'portable-copy', timestamp: '2026-01-02T00:00:00.000Z' };
				const copied = bindFramescaperSuccessorPortableProject(closure, { copy, storageSourceIds: [] });
				assert.deepEqual(opened.project, closure.project);
				assert.equal(copied.project.id, copy.id);
				assert.deepEqual(copied.project.sources, closure.project.sources);
				assert.notEqual(copied.project.sources[0], closure.project.sources[0]);
				assert.equal(individualSourceClones, 0);
			} finally { globalThis.structuredClone = clone; }
		});
	});
});
