/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { UnifiedExactRenderPlanV13 } from '../src/common/editor/unified-exact-render-plan.ts';
import { FRAMESCAPER_TIMELINE_IMAGE_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { reconcileFramescaperProjectFeatureRequirementsTimelineImage } from '../src/framescaper/editor-project-feature-requirements-timeline-image.ts';
import { createFramescaperProjectTimelineImage } from '../src/framescaper/editor-project-timeline-image.ts';
import { createFramescaperVideoExportImageExecutionTimelineImage } from '../src/framescaper/video-export-image-execution-timeline-image.ts';
import { createFramescaperBaselineImageFixture } from './helpers/framescaper-baseline-image-fixture.ts';

test('exact image execution visits only the clip intervals needed by each sequential or random frame', async (context) => {
	const image = createFramescaperBaselineImageFixture({ imageOnly: true });
	const source = image.project.sources.find(value => value.id === image.source.id);
	const imageClip = image.project.clips.find(value => value.id === image.clip.id);
	assert.ok(source?.kind === 'image' && imageClip?.kind === 'image');
	const clips = Array.from({ length: 64 }, (_value, index) => ({
		...imageClip, id: `clip-${index}`, sequenceStartFrame: index * 3, sequenceFrameCount: 2,
	}));
	const overlay = { ...imageClip, id: 'foreground', sequenceStartFrame: 5, sequenceFrameCount: 5 };
	const trackIds = ['background-track', 'foreground-track'];
	const base = createFramescaperProjectTimelineImage(PROFILE, {
		id: 'image-interchange', primarySequenceId: imageClip.sequenceId,
		sequences: [{ id: imageClip.sequenceId, rate: { num: 30, den: 1 }, trackIds }],
		tracks: trackIds.map(id => ({ id, name: id, type: 'video', clipIds: [] })),
	});
	const all = [...clips, overlay];
	const draft = { ...base, sources: [source], clips: all, tracks: base.tracks.map((track, index) => ({
		...track, clipIds: index === 0 ? clips.map(({ id }) => id) : [overlay.id],
	})) };
	const project = { ...draft, featureRequirements: reconcileFramescaperProjectFeatureRequirementsTimelineImage(PROFILE, draft) };
	const canvas = { width: 64, height: 64, fit: 'contain' };
	const foundationPlan = { version: 13, output: { canvas }, nodes: all.map(({ id }) => ({
		kind: 'visual', modelId: id, placement: { trackId: id === overlay.id ? trackIds[1] : trackIds[0] },
		authoredState: { source: { kind: 'generator' } },
	})) } as unknown as UnifiedExactRenderPlanV13;
	const { signal } = new AbortController();
	const asset = new Blob([image.bytes.slice()]);
	const execution = await createFramescaperVideoExportImageExecutionTimelineImage({
		profile: PROFILE, project, foundationPlan, signal, assertCurrent() {},
		store: { loadMediaAsset: async () => asset },
	});
	assert.ok(execution);
	context.after(async () => { await execution.dispose(); });
	const flatMap = Array.prototype.flatMap;
	let examined = 0;
	context.after(() => { Array.prototype.flatMap = flatMap; });
	Object.defineProperty(Array.prototype, 'flatMap', {
		value: function (this: readonly unknown[], ...args: Parameters<typeof flatMap>) {
			if (this[0] && typeof this[0] === 'object' && 'reader' in this[0]
				&& new Error().stack?.includes('resolvedImageContexts')) examined += this.length;
			return Reflect.apply(flatMap, this, args);
		},
	});
	let expectedVisits = 0;
	for (const index of [0, 1, 2, 6, 9, 10, 189, 191, 6, 4]) {
		const position = { num: index, den: 1 };
		const result = await execution.resolve({
			frame: { index, timelinePosition: position, timelineSample: index * 1600, layers: [] },
			sequencePosition: position, width: canvas.width, height: canvas.height, signal,
		});
		const expected = all.filter(value => index >= value.sequenceStartFrame && index < value.sequenceStartFrame + value.sequenceFrameCount)
			.map(({ id }) => id);
		assert.deepEqual(result.map(({ clipId }) => clipId), expected);
		expectedVisits += expected.length;
		for (const { frame } of result) assert.equal(frame.pixels[0], 1);
	}
	assert.equal(examined, expectedVisits);
});
