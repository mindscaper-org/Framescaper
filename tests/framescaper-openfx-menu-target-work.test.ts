/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { createFramescaperOpenFxAuthoringModelNativeMedia } from '../src/framescaper/editor-native-openfx-authoring-model.ts';
import type { FramescaperProjectNativeMedia } from '../src/framescaper/editor-project-native-media.ts';

function project(clips: number, ownerRead = () => {}) {
	return {
		sources: [], tracks: [], videoAdjustmentLayers: [],
		clips: Array.from({ length: clips }, (_, index) => ({ id: `clip-${index}`, kind: 'video', sourceId: 'video-source' })),
		videoMaskMattes: Array.from({ length: clips }, (_, index) => ({ id: `mask-${index}` })),
		videoVisualPresentations: Array.from({ length: clips }, (_, index) => ({
			id: `presentation-${index}`,
			get owner() { ownerRead(); return { kind: 'clip', id: `clip-${index}` }; },
			maskMatteIds: [`mask-${index}`],
		})),
	};
}

const targets = (value: ReturnType<typeof project>) => createFramescaperOpenFxAuthoringModelNativeMedia(
	value as unknown as FramescaperProjectNativeMedia, [],
).targets;

test('OpenFX Add indexes target identities and paint owners while preserving authored order and exact inputs', context => {
	const clips = 480;
	let presentationReads = 0;
	const value = project(clips, () => { presentationReads++; });
	let duplicateComparisons = 0;
	const some = Array.prototype.some;
	Array.prototype.some = function (this: unknown[], predicate: unknown, thisArg?: unknown) {
		const first = this[0] as Partial<{ context: unknown; inputs: unknown; targetId: unknown }> | undefined;
		if (first?.context === 'filter' && Array.isArray(first.inputs) && first.targetId === 'clip-0') duplicateComparisons += this.length;
		return Reflect.apply(some, this, [predicate, thisArg]) as boolean;
	};
	const start = performance.now();
	let actual: ReturnType<typeof targets>;
	try { actual = targets(value); }
	finally { Array.prototype.some = some; }
	context.diagnostic(`${presentationReads} paint-owner reads and ${duplicateComparisons} duplicate predicates for ${actual.length} targets, ${Math.round(performance.now() - start)} ms`);
	assert.deepEqual(actual.map(({ context: kind, targetId, inputs }) => [kind, targetId, inputs.map(input => input.sourceRef)]),
		Array.from({ length: clips }, (_, index) => [
			['filter', `clip-${index}`, ['video-source']],
			['retimer', `clip-${index}`, ['video-source']],
			['paint', `clip-${index}`, ['video-source', `mask-${index}`]],
		]).flat());
	assert.equal(presentationReads, clips);
	assert.equal(duplicateComparisons, 0);
});

test('the OpenFX menu still rejects duplicate typed targets and ambiguous clip paint owners', () => {
	const duplicateTarget = project(2);
	duplicateTarget.clips[1]!.id = duplicateTarget.clips[0]!.id;
	assert.throws(() => targets(duplicateTarget), /targets are ambiguous/u);
	const duplicateOwner = project(2);
	duplicateOwner.videoVisualPresentations[1] = { ...duplicateOwner.videoVisualPresentations[1]!, owner: { kind: 'clip', id: 'clip-0' } };
	assert.throws(() => targets(duplicateOwner), /ambiguous OpenFX mask presentations/u);
});
