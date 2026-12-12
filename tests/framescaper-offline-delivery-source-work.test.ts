/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { brandRuntimeProjectProjection, type RuntimeClipProject } from '../src/common/editor/runtime-clip-projection.ts';
import { planVideoKeyframeOfflineVideoSources } from '../src/common/editor/ui/video-keyframe-offline-video-export-sources.ts';
import { exportFixture, SOURCE_ID } from './helpers/video-keyframe-offline-export-harness.ts';

test('offline delivery does not repeatedly search earlier active occurrences of one camera', async context => {
	const fixture = await exportFixture();
	const source = fixture.project.clips[0]!;
	const clipIds = Array.from({ length: 6_400 }, (_, index) => `delivery-occurrence-${index}`);
	const step = Number(source.durationFrames);
	const clips = clipIds.map((id, index) => ({ ...source, id, timelineStartFrame: step * index }));
	const tracks = fixture.project.tracks.map(track => track.type === 'video' ? { ...track, clipIds } : track);
	const project = brandRuntimeProjectProjection({ ...fixture.project, clips, tracks } as RuntimeClipProject);
	let comparisons = 0;
	const includes = Array.prototype.includes;
	Array.prototype.includes = function (this: unknown[], value: unknown, fromIndex?: number) {
		if (this[0] === clipIds[0] && typeof value === 'string' && value.startsWith('delivery-occurrence-')) comparisons += this.length;
		return Reflect.apply(includes, this, [value, fromIndex]) as boolean;
	};
	const started = performance.now();
	let plan: ReturnType<typeof planVideoKeyframeOfflineVideoSources>;
	try { plan = planVideoKeyframeOfflineVideoSources({ project, timingBySourceId: fixture.timing }); }
	finally { Array.prototype.includes = includes; }
	context.diagnostic(`${comparisons} prior occurrence comparisons across ${clipIds.length} clips, ${Math.round(performance.now() - started)} ms`);
	assert.deepEqual(plan.activeClipIds, clipIds);
	assert.deepEqual(plan.activeSourceIds, [SOURCE_ID]);
	const assets = await plan.authenticate([{ sourceId: SOURCE_ID, blob: fixture.blob }],
		() => assert.fail('this exercise authenticates the source before presentation'),
		{ signal: new AbortController().signal, assertCurrent() {} });
	assert.deepEqual(assets[0]?.clipIds, clipIds);
	assert.equal(assets[0]?.identity, fixture.digest);
	assert.equal(comparisons, 0);
});
