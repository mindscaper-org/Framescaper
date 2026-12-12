/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { normalizeFramescaperSuccessorProject } from '../src/framescaper/editor-project-successor.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';

function linkedProgramme(withAudioCompanions = false) {
	const motion = createMotionscaperProject({
		id: 'external', title: 'Linked sequence', compositionId: 'title', width: 1920, height: 1080, durationFrames: 8,
	});
	const offer = createMotionCompositionOffer('title', createMotionscaperRevision(motion));
	const media = Array.from({ length: 16 }, (_value, index) => createFramescaperCompositionSource({
		sourceId: `linked-${index}`, offer, sampleRate: 48_000,
		...(withAudioCompanions ? { audioSourceId: `linked-audio-${index}` } : {}),
	}));
	const frame = createFramescaperSuccessorRuntime({ line: 'successor' });
	return {
		...frame.createProject({ id: 'linked-programme', sources: media.flatMap(({ source, audioSource }) => audioSource ? [source, audioSource] : [source]) }),
		compositionLinks: media.map(value => value.link),
	};
}

test('one admitted successor snapshot can be used repeatedly without reallocating its source and link graph', () => {
	const canonical = normalizeFramescaperSuccessorProject(linkedProgramme());
	const wire = JSON.stringify(canonical);
	const interpretations = Array.from({ length: 8 }, () => normalizeFramescaperSuccessorProject(canonical));
	assert.ok(interpretations.every(project => JSON.stringify(project) === wire));
	assert.equal(new Set([canonical, ...interpretations]).size, 1);
	assert.ok(Object.isFrozen(canonical.sources[0]) && Object.isFrozen(canonical.compositionLinks[0]?.snapshot.project));
});

test('shallow-frozen input and mutations of the caller-owned link are revalidated', () => {
	const programme = linkedProgramme();
	const links = programme.compositionLinks.map(link => ({ ...link }));
	const input = Object.freeze({ ...programme, compositionLinks: links });
	const canonical = normalizeFramescaperSuccessorProject(input);
	assert.notEqual(canonical, input);
	links[0]!.acceptedRevision += 1;
	assert.throws(() => normalizeFramescaperSuccessorProject(input), /revision identity/u);
	assert.equal(canonical.compositionLinks[0]?.acceptedRevision, programme.compositionLinks[0]?.acceptedRevision);
});

test('a fresh programme resolves linked audio companions without searching its entire source inventory for each link', () => {
	const candidate = linkedProgramme(true);
	const inventories = new WeakSet<object>();
	const clone = globalThis.structuredClone;
	const some = Array.prototype.some;
	let searches = 0;
	globalThis.structuredClone = function <Value>(value: Value, options?: StructuredSerializeOptions): Value {
		const snapshot = clone(value, options);
		if (snapshot && typeof snapshot === 'object' && 'id' in snapshot && snapshot.id === candidate.id
			&& 'schemaVersion' in snapshot && snapshot.schemaVersion === 1 && 'sources' in snapshot && Array.isArray(snapshot.sources)) {
			inventories.add(snapshot.sources);
		}
		return snapshot;
	};
	Array.prototype.some = function (this: readonly unknown[], ...args: Parameters<typeof some>) {
		if (inventories.has(this)) searches += 1;
		return Reflect.apply(some, this, args);
	};
	try {
		normalizeFramescaperSuccessorProject({ ...candidate, compositionLinks: [] });
		const baseSearches = searches;
		searches = 0;
		const project = normalizeFramescaperSuccessorProject(candidate);
		assert.deepEqual(project.compositionLinks, candidate.compositionLinks);
		assert.ok(project.compositionLinks.every(link => link.audioSourceId !== undefined));
		assert.equal(searches - baseSearches, 0);
		assert.throws(() => normalizeFramescaperSuccessorProject({
			...candidate, compositionLinks: [{ ...candidate.compositionLinks[0], audioSourceId: 'linked-1' }],
		}), /one unique existing audio source/u);
	} finally {
		globalThis.structuredClone = clone;
		Array.prototype.some = some;
	}
});
