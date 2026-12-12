/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { FRAMESCAPER_SEQUENCE_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { admitFramescaperNestedSequence } from '../src/framescaper/editor-project-sequence-nested-sequence.ts';
import { createFramescaperProjectSequence } from '../src/framescaper/editor-project-sequence.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';

function nestedProject() {
	const options = framescaperV20Options();
	const clips = [0, 2].map(start => ({
		kind: 'video', id: `clip-${start}`, sourceId: 'video-source', title: 'Video',
		sequenceId: 'child', sequenceStartFrame: start, sequenceFrameCount: 2,
		sourceInFrame: 0, sourceFrameCount: 2, retimeMap: null,
	}));
	const subsequences = [0, 9].map(start => ({
		id: `placement-${start}`, sequenceId: 'main-sequence', sourceSequenceId: 'child',
		sequenceStartFrame: start, sequenceFrameCount: 5, sourceInFrame: 0, sourceFrameCount: 4,
	}));
	return createFramescaperProjectSequence(PROFILE, {
		...options, clips, subsequences,
		sequences: [
			{ id: 'main-sequence', rate: { num: 30, den: 1 }, trackIds: [] },
			{ id: 'child', rate: { num: 24, den: 1 }, trackIds: ['video-track'] },
		],
		tracks: [{ type: 'video', id: 'video-track', name: 'Video', clipIds: clips.map(clip => clip.id) }],
	});
}

test('nested clips share a frozen occurrence path and keep exact extents and placement identity', () => {
	const flattened = admitFramescaperNestedSequence(PROFILE, nestedProject()).flatten();
	const [first, second, third, fourth] = flattened;
	assert.ok(first && second && third && fourth);
	assert.deepEqual(flattened.map(row => [row.startFrame.numerator, row.startFrame.denominator, row.endFrame.numerator, row.endFrame.denominator]), [
		[0n, 1n, 5n, 2n], [5n, 2n, 5n, 1n], [9n, 1n, 23n, 2n], [23n, 2n, 14n, 1n],
	]);
	assert.deepEqual(first.sequencePath, ['main-sequence', 'child']);
	assert.deepEqual(first.subsequencePath, ['placement-0']);
	assert.deepEqual(third.subsequencePath, ['placement-9']);
	assert.equal(first.sequencePath, second.sequencePath);
	assert.equal(first.subsequencePath, second.subsequencePath);
	assert.equal(third.sequencePath, fourth.sequencePath);
	assert.equal(third.subsequencePath, fourth.subsequencePath);
	assert.notEqual(first.subsequencePath, third.subsequencePath);
	assert.ok(Object.isFrozen(flattened));
	for (const row of flattened) {
		assert.ok(Object.isFrozen(row));
		assert.ok(Object.isFrozen(row.sequencePath) && Object.isFrozen(row.subsequencePath));
		assert.ok(Object.isFrozen(row.startFrame) && Object.isFrozen(row.endFrame));
		assert.ok(Object.isFrozen(row.leafStartFrame) && Object.isFrozen(row.leafEndFrame));
	}
});
