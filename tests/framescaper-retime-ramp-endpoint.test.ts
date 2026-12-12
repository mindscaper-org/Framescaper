/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import {
	createFramescaperVideoRetimeRampCommandRetime,
	resolveFramescaperVideoRetimeMapRetime,
} from '../src/framescaper/editor-project-retime-retime-command.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { framescaperModelOptions } from './helpers/framescaper-model-fixture-common.ts';

const maximum = Number.MAX_SAFE_INTEGER;
const velocities = {
	startVelocity: { num: 1, den: 1 },
	endVelocity: { num: 1, den: maximum },
};

test('ordinary video ramp authoring persists exact forward and reverse endpoints after cancellation', () => {
	const project = createFramescaperProject(PROFILE, framescaperModelOptions({
		id: 'retime-ramp-endpoint', title: 'Retime ramp endpoint', now: '2026-10-10T00:00:00Z',
	}));
	const lower = { num: maximum - 5, den: maximum };
	const upper = { num: 6, den: 1 };
	for (const direction of ['forward', 'reverse'] as const) {
		const [start, end] = direction === 'forward' ? [lower, upper] : [upper, lower];
		const next = applyFramescaperProjectCommand(PROFILE, project, createFramescaperVideoRetimeRampCommandRetime({
			clipId: 'video-clip', expectedRetimeMap: null, direction, sourceStartFrame: start, ...velocities,
		}));
		assert.deepEqual(next.clips.find((clip) => clip.id === 'video-clip')?.retimeMap, {
			feature: 'video-retime', version: 2,
			points: [{ outerFrame: 0, sourceFrame: start }, { outerFrame: 10, sourceFrame: end }],
			segments: [{ mode: `ramp-${direction}`, ...velocities }],
		});
	}
});

test('ordinary video ramp authoring rejects an unrepresentable final endpoint', () => {
	const command = createFramescaperVideoRetimeRampCommandRetime({
		clipId: 'video-clip', expectedRetimeMap: null, direction: 'forward',
		sourceStartFrame: { num: 0, den: 1 }, ...velocities,
	});
	assert.throws(
		() => resolveFramescaperVideoRetimeMapRetime(command, {
			sequenceFrameCount: 2, sourceInFrame: 0, sourceFrameCount: 2,
		}),
		{ name: 'RangeError', message: /exceeds the persisted rational range/u },
	);
});
