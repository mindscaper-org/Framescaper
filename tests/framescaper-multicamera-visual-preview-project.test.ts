/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { framescaperProjectTimelineImageFoundationShapeAssistance } from '../src/framescaper/editor-project-assistance-foundation.ts';
import { framescaperProjectForRuntimeConsumersTimelineImage } from '../src/framescaper/editor-project-timeline-image-runtime.ts';
import { materializeFramescaperSelectedMulticameraVisualPreviewProject as materialize } from '../src/framescaper/editor-selected-multicamera-visual-preview-project.ts';

function timeline(rate: number, offsetFrames: number) {
	const project = createFramescaperProject(PROFILE, {
		id: 'programme', title: 'Programme', now: '2026-10-31T12:00:00.000Z',
		sources: [25, rate].map((num, index) => {
			const id = index === 0 ? 'camera-a' : 'camera-b';
			return createVideoSource({ id, name: `${id}.mp4`, storageKey: id, mimeType: 'video/mp4',
				contentSha256: (index === 0 ? '12' : '34').repeat(32), sampleFrameCount: 96_000,
				sourceFrameCount: num * 2, frameRate: { num, den: 1 }, width: 320, height: 180 });
		}),
		clips: [{ kind: 'video', id: 'take', sourceId: 'camera-a', sequenceId: 'main', title: 'Programme',
			sequenceStartFrame: 0, sequenceFrameCount: 25, sourceInFrame: 20, sourceFrameCount: 25 }],
		tracks: [{ type: 'video', id: 'picture', name: 'Picture', clipIds: ['take'] }],
		sequences: [{ id: 'main', name: 'Main', rate: { num: 25, den: 1 }, trackIds: ['picture'] }],
		primarySequenceId: 'main',
		multicameraGroups: [{ id: 'group', projectId: 'programme', sequenceId: 'main', outputClipId: 'take',
			activeMemberId: 'b', members: [
				{ id: 'a', groupId: 'group', sourceId: 'camera-a', syncOffsetSamples: 0 },
				{ id: 'b', groupId: 'group', sourceId: 'camera-b', syncOffsetSamples: offsetFrames * 1_920 },
			] }],
	});
	return framescaperProjectTimelineImageFoundationShapeAssistance(project);
}

for (const [label, rate, offset, start, count] of [
	['a positive offset ending on the last source frame', 25, 5, 25, 25],
	['a negative offset', 25, -5, 15, 25],
	['a camera with a different native cadence', 50, 0, 40, 50],
] as const) {
	test(`multicamera visual preview preserves ${label}`, () => {
		const project = timeline(rate, offset);
		const preview = materialize(PROFILE, project);
		const runtime = framescaperProjectForRuntimeConsumersTimelineImage(PROFILE, preview);
		for (const [clip] of [preview.clips, runtime.clips as ReadonlyArray<Record<string, unknown>>]) {
			assert.ok(clip && clip.kind === 'video');
			assert.equal(clip.sourceId, 'camera-b');
			assert.equal(clip.sourceInFrame, start);
			assert.equal(clip.sourceFrameCount, count);
		}
		assert.equal(project.clips[0]?.sourceId, 'camera-a');
		assert.equal(project.clips[0]?.sourceInFrame, 20);
	});
}
