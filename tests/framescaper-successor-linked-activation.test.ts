/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { registeredVideoTimingIndex, unregisterVideoTimingIndex } from '../src/common/editor/video-source-time.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { createFramescaperSuccessorEnvironment } from '../src/framescaper/editor-project-successor-environment.ts';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';

test('a retired successor playback activation does not publish linked timing', async (context) => {
	const factory = createInstrumentedIndexedDB();
	const environment = await createFramescaperSuccessorEnvironment({
		line: 'successor', storeOptions: { indexedDB: factory as unknown as IDBFactory, preferOpfs: false },
	});
	context.after(() => environment.close());
	const motion = createMotionscaperProject({
		id: 'activation-scene', title: 'Linked sequence', compositionId: 'title', width: 16, height: 16, durationFrames: 8,
	});
	const offer = createMotionCompositionOffer('title', createMotionscaperRevision(motion));
	const linked = createFramescaperCompositionSource({ sourceId: 'cancelled-activation-link', offer, sampleRate: 48_000 });
	context.after(() => unregisterVideoTimingIndex(linked.source));
	const project = {
		...environment.runtime.createProject({ id: 'cancelled-activation-project', sources: [linked.source] }),
		compositionLinks: [linked.link],
	};
	const prepare = environment.playback.prepareProjectForActivation;
	assert.ok(prepare);
	const abort = new AbortController();
	const cancelled = prepare(project, { signal: abort.signal });
	abort.abort();
	const [result] = await Promise.allSettled([cancelled]);
	assert.deepEqual([result.status, registeredVideoTimingIndex(linked.source) !== undefined], ['rejected', false]);
	assert.ok(result.status === 'rejected' && result.reason instanceof DOMException && result.reason.name === 'AbortError');
	const preparation = await prepare(project);
	assert.ok(preparation);
	context.after(() => preparation.release());
	assert.deepEqual(registeredVideoTimingIndex(linked.source)?.presentationTicks, linked.timing.index.presentationTicks);
	preparation.release();
	assert.equal(registeredVideoTimingIndex(linked.source), undefined);
});

test('one committed playback activation resolves linked timing without repeatedly searching the source inventory', async (context) => {
	const factory = createInstrumentedIndexedDB();
	const environment = await createFramescaperSuccessorEnvironment({
		line: 'successor', storeOptions: { indexedDB: factory as unknown as IDBFactory, preferOpfs: false },
	});
	context.after(() => environment.close());
	const motion = createMotionscaperProject({
		id: 'indexed-activation-scene', title: 'Linked sequence', compositionId: 'title', width: 16, height: 16, durationFrames: 8,
	});
	const offer = createMotionCompositionOffer('title', createMotionscaperRevision(motion));
	const linked = Array.from({ length: 24 }, (_value, index) => createFramescaperCompositionSource({
		sourceId: `indexed-activation-source-${index}`, offer, sampleRate: 48_000,
	}));
	context.after(() => { for (const { source } of linked) unregisterVideoTimingIndex(source); });
	const project = {
		...environment.runtime.createProject({ id: 'indexed-activation-project', sources: linked.map(({ source }) => source) }),
		compositionLinks: linked.map(({ link }) => link),
	};
	const find = Array.prototype.find;
	const BlobConstructor = globalThis.Blob;
	let scans = 0;
	let stagedTimingBytes = 0;
	context.after(() => { Array.prototype.find = find; });
	context.after(() => { globalThis.Blob = BlobConstructor; });
	globalThis.Blob = class extends BlobConstructor {
		constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
			super(parts, options);
			const data = parts?.[0];
			if (parts?.length === 1 && ArrayBuffer.isView(data) && data.byteLength === linked[0]?.timing.reference.byteLength
				&& new Error().stack?.includes('editor-project-successor-playback.ts')) stagedTimingBytes += data.byteLength;
		}
	};
	Array.prototype.find = function (this: readonly unknown[], ...args: Parameters<typeof find>) {
		const first = this[0];
		if (this.length === linked.length && first && typeof first === 'object' && 'id' in first && first.id === linked[0]?.source.id
			&& new Error().stack?.includes('editor-project-successor-playback.ts')) scans += 1;
		return Reflect.apply(find, this, args);
	};
	const prepare = environment.playback.prepareProjectForActivation;
	assert.ok(prepare);
	const preparation = await prepare(project);
	assert.ok(preparation);
	context.after(() => preparation.release());
	for (const { source, timing } of linked) {
		assert.deepEqual(registeredVideoTimingIndex(source)?.presentationTicks, timing.index.presentationTicks);
	}
	assert.equal(scans, 0);
	assert.equal(stagedTimingBytes, 0);
});
