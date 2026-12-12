/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createUnreportedVideoSourceCharacteristics } from '../src/common/editor/video-source-characteristics.ts';
import { planVideoSourceUpgrade } from '../src/common/editor/video-source-upgrade.ts';
import { createVideoTimingAssetPublication, decodeVideoTimingAsset } from '../src/common/editor/video-timing-asset.ts';
import { normalizeVideoRetimeCurveV16 } from '../src/common/editor/video-retime-v16.ts';
import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { createFramescaperVideoRetimeRampCommandRetime } from '../src/framescaper/editor-project-retime-retime-command.ts';
import { conformFramescaperVideoRetimeSnapshotsForReprobeRetime } from
	'../src/framescaper/editor-project-retime-retime-state.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { framescaperModelOptions } from './helpers/framescaper-model-fixture-common.ts';

const snapshot = Object.freeze({
	id: 'clip',
	retimeMap: Object.freeze({
		feature: 'video-retime' as const,
		version: 2 as const,
		points: Object.freeze([
			Object.freeze({ outerFrame: 0, sourceFrame: Object.freeze({ num: 0, den: 1 }) }),
			Object.freeze({ outerFrame: 10, sourceFrame: Object.freeze({ num: 5, den: 1 }) }),
		]),
		segments: Object.freeze([Object.freeze({ mode: 'constant-forward' as const })]),
	}),
});

function project(rate: number, sourceFrameCount = 20): Record<string, unknown> {
	return {
		sources: [{ id: 'source', kind: 'video', frameRate: { num: rate, den: 1 } }],
		clips: [{
			id: 'clip', kind: 'video', sourceId: 'source',
			sourceInFrame: 0, sourceFrameCount,
		}],
		projectBin: { clips: [] },
	};
}

test('re-probe retime conformance inspects source commands inside batches', () => {
	const conformed = conformFramescaperVideoRetimeSnapshotsForReprobeRetime(
		project(10),
		project(20),
		{ type: 'batch', commands: [{ type: 'source/reprobe', sourceId: 'source' }] },
		[snapshot],
	);
	assert.deepEqual(conformed[0]?.retimeMap.points[1]?.sourceFrame, { num: 10, den: 1 });
});

test('re-probe retime conformance rescales ramp velocities with source points', () => {
	const ramp = Object.freeze({
		id: 'clip',
		retimeMap: Object.freeze({
			feature: 'video-retime' as const,
			version: 2 as const,
			points: Object.freeze([
				Object.freeze({ outerFrame: 0, sourceFrame: Object.freeze({ num: 0, den: 1 }) }),
				Object.freeze({ outerFrame: 10, sourceFrame: Object.freeze({ num: 10, den: 1 }) }),
			]),
			segments: Object.freeze([Object.freeze({
				mode: 'ramp-forward' as const,
				startVelocity: Object.freeze({ num: 1, den: 1 }),
				endVelocity: Object.freeze({ num: 1, den: 1 }),
			})]),
		}),
	});
	const conformed = conformFramescaperVideoRetimeSnapshotsForReprobeRetime(
		project(10), project(20), { type: 'source/reprobe', sourceId: 'source' }, [ramp],
	);
	const segment = conformed[0]?.retimeMap.segments[0];
	assert.equal(segment?.mode, 'ramp-forward');
	if (segment?.mode !== 'ramp-forward') assert.fail('expected a ramp segment');
	assert.deepEqual(segment.startVelocity, { num: 2, den: 1 });
	assert.deepEqual(segment.endVelocity, { num: 2, den: 1 });
	assert.doesNotThrow(() => normalizeVideoRetimeCurveV16(conformed[0]?.retimeMap, {
		sequenceFrameCount: 10, sourceInFrame: 0, sourceFrameCount: 20,
	}));
});

test('a shorter re-probe preserves the ramp shape within the corrected source span', () => {
	const project = createFramescaperProject(PROFILE, framescaperModelOptions({
		id: 'retimed-reprobe', title: 'Retimed re-probe', now: '2026-10-10T00:00:00Z',
	}));
	const source = project.sources.find((candidate) => candidate.id === 'video-source');
	assert.ok(source);
	const timing = createVideoTimingAssetPublication('12'.repeat(32), {
		timescale: 10, presentationTicks: [0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n], finalFrameDurationTicks: 1n,
	});
	const plan = planVideoSourceUpgrade({
		source, timingAsset: timing.reference, clips: [...project.clips, ...project.projectBin.clips],
		probe: {
			decision: 'timing-asset', backend: 'ffmpeg', nominalRate: { num: 10, den: 1 },
			timing: decodeVideoTimingAsset(timing.bytes), characteristics: createUnreportedVideoSourceCharacteristics(),
		},
	});
	for (const direction of ['forward', 'reverse'] as const) {
		const forward = direction === 'forward';
		const retimed = applyFramescaperProjectCommand(PROFILE, project, createFramescaperVideoRetimeRampCommandRetime({
			clipId: 'video-clip', expectedRetimeMap: null, direction,
			sourceStartFrame: { num: forward ? 0 : 10, den: 1 },
			startVelocity: { num: forward ? 0 : 2, den: 1 }, endVelocity: { num: forward ? 2 : 0, den: 1 },
		}));
		const upgraded = applyFramescaperProjectCommand(PROFILE, retimed, {
			type: 'source/reprobe', sourceId: plan.sourceId, changes: plan.changes, clips: plan.clips,
		});
		const clip = upgraded.clips.find((candidate) => candidate.id === 'video-clip');
		assert.equal(clip?.sourceFrameCount, 8);
		assert.deepEqual(clip?.retimeMap, {
			feature: 'video-retime', version: 2,
			points: [{ outerFrame: 0, sourceFrame: { num: forward ? 0 : 8, den: 1 } }, {
				outerFrame: 10, sourceFrame: { num: forward ? 8 : 0, den: 1 },
			}],
			segments: [{ mode: `ramp-${direction}`,
				startVelocity: forward ? { num: 0, den: 1 } : { num: 8, den: 5 },
				endVelocity: forward ? { num: 8, den: 5 } : { num: 0, den: 1 } }],
		});
	}
});

test('a moving segment fully outside the corrected media becomes a freeze at the boundary', () => {
	const retimeMap = normalizeVideoRetimeCurveV16({
		feature: 'video-retime', version: 2,
		points: [
			{ outerFrame: 0, sourceFrame: { num: 13, den: 1 } },
			{ outerFrame: 10, sourceFrame: { num: 15, den: 1 } },
		],
		segments: [{ mode: 'constant-forward' }],
	}, { sequenceFrameCount: 10, sourceInFrame: 0, sourceFrameCount: 20 });
	assert.ok(retimeMap);
	const [conformed] = conformFramescaperVideoRetimeSnapshotsForReprobeRetime(
		project(10), project(10, 8), { type: 'source/reprobe', sourceId: 'source' }, [{ id: 'clip', retimeMap }],
	);
	const normalized = normalizeVideoRetimeCurveV16(conformed?.retimeMap, {
		sequenceFrameCount: 10, sourceInFrame: 0, sourceFrameCount: 8,
	});
	assert.deepEqual(normalized?.segments, [{ mode: 'freeze' }]);
	assert.deepEqual(normalized?.points, [
		{ outerFrame: 0, sourceFrame: { num: 8, den: 1 } },
		{ outerFrame: 10, sourceFrame: { num: 8, den: 1 } },
	]);
});
