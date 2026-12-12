/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultDissolveVideoTransitionV1 } from '../src/common/editor/video-transition-registry.ts';
import { normalizeFramescaperProjectTransitionsTransitions } from '../src/framescaper/editor-project-transitions.ts';

test('normalizing consecutive overlaps reads each transition a bounded number of times', () => {
	const overlapCount = 100;
	const clips = Array.from({ length: overlapCount + 1 }, (_, index) => ({
		id: `clip-${String(index)}`, kind: 'video', sequenceStartFrame: index * 3, sequenceFrameCount: 4,
	}));
	let outgoingReads = 0;
	let outgoingDescriptors = 0;
	const transitions = clips.slice(1).map((clip, index) => new Proxy(createDefaultDissolveVideoTransitionV1({
		id: `transition-${String(index)}`, outgoingClipId: clips[index]!.id, incomingClipId: clip.id, durationFrames: 1,
	}), {
		get(target, key, receiver) {
			if (key === 'outgoingClipId') outgoingReads += 1;
			return Reflect.get(target, key, receiver) as unknown;
		},
		getOwnPropertyDescriptor(target, key) {
			if (key === 'outgoingClipId') outgoingDescriptors += 1;
			return Reflect.getOwnPropertyDescriptor(target, key);
		},
	}));
	const track = { id: 'video-track', type: 'video', clipIds: clips.map(({ id }) => id), videoTransitions: [...transitions].reverse() };
	normalizeFramescaperProjectTransitionsTransitions({ clips, tracks: [track] });
	assert.deepEqual(track.videoTransitions.map(({ id }) => id), transitions.map(({ id }) => id));
	assert.equal(outgoingReads, 0, 'admission only reads inert outgoing clip data');
	assert.ok(outgoingDescriptors <= 5 * overlapCount, `read outgoing descriptors ${String(outgoingDescriptors)} times`);
});
