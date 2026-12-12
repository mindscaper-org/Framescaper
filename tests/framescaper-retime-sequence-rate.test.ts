/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { restoreFramescaperVideoRetimeMapsAfterCommandRetime } from '../src/framescaper/editor-project-retime-retime-state.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';

for (const scope of ['timeline', 'project-bin'] as const) test(`sequence-rate changes preserve the ${scope} ramp in real time`, () => {
	const options = framescaperV20Options();
	const project = createFramescaperProject(PROFILE, options);
	const retimeMap = {
		feature: 'video-retime',
		version: 2,
		points: [
			{ outerFrame: 0, sourceFrame: { num: 0, den: 1 } },
			{ outerFrame: 5, sourceFrame: { num: 5, den: 1 } },
			{ outerFrame: 10, sourceFrame: { num: 10, den: 1 } },
		],
		segments: [
			{ mode: 'ramp-forward', startVelocity: { num: 0, den: 1 }, endVelocity: { num: 2, den: 1 } },
			{ mode: 'constant-forward' },
		],
	};
	const clipId = scope === 'timeline' ? 'video-clip' : 'bin-video';
	const clipInScope = (value: typeof project) => (scope === 'timeline' ? value.clips : value.projectBin.clips)
		.find(item => item.id === clipId);
	const edited = applyFramescaperProjectCommand(PROFILE, project, {
		type: 'video-retime/set', scope, clipId, expectedRetimeMap: null, retimeMap,
	});

	const result = applyFramescaperProjectCommand(PROFILE, edited, {
		type: 'sequence/update', sequenceId: edited.primarySequenceId, changes: { rate: { num: 20, den: 1 } },
	});
	const clip = clipInScope(result);
	assert.ok(clip && clip.kind === 'video');
	assert.equal(clip.sequenceFrameCount, 20);
	assert.deepEqual(clip.retimeMap, {
		...retimeMap,
		points: retimeMap.points.map(point => ({ ...point, outerFrame: point.outerFrame * 2 })),
		segments: [
			{ mode: 'ramp-forward', startVelocity: { num: 0, den: 1 }, endVelocity: { num: 1, den: 1 } },
			{ mode: 'constant-forward' },
		],
	});
	assert.throws(() => applyFramescaperProjectCommand(PROFILE, edited, {
		type: 'sequence/update', sequenceId: edited.primarySequenceId, changes: { rate: { num: 25, den: 1 } },
	}), /breakpoint does not align exactly/u);
	assert.deepEqual(clipInScope(edited)?.retimeMap, retimeMap);
});

test('inherited commands skip retime restoration work when there are no curves to restore', () => {
	const clip = { kind: 'video', id: 'plain-video' };
	let clipReads = 0;
	const clips = new Proxy([clip], {
		getOwnPropertyDescriptor(target, key) {
			if (key === '0') clipReads++;
			return Reflect.getOwnPropertyDescriptor(target, key);
		},
	});
	const project = { clips, projectBin: { clips: [] } };
	restoreFramescaperVideoRetimeMapsAfterCommandRetime(project, project, { type: 'project/rename' }, []);
	assert.equal(clipReads, 0);
});
