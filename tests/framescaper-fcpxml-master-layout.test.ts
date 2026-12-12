/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { exportProjectFcpxml } from '../src/common/editor/controller/export/interchange-export-action.ts';
import { normalizeMixerGraphV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';
import { buildTimelineInterchangeProject } from '../src/common/editor/timeline-interchange-project.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

for (const [channelCount, layout] of [[1, 'mono'], [2, 'stereo'], [6, 'surround']] as const) {
	test(`FCPXML reopens the authored ${layout} programme output`, async () => {
		const sampleRate = 48_000;
		const source = createAudioSource({ id: 'source', storageKey: 'source', name: 'Take.wav', sampleRate,
			frameCount: sampleRate, channelCount });
		const clip = createAudioClip({ id: 'take', sourceId: source.id, title: 'Take', sourceStartFrame: 0,
			sourceDurationFrames: sampleRate, timelineStartFrame: 0, durationFrames: sampleRate });
		const original = createFramescaperProject(PROFILE, { id: 'programme', sampleRate, masterChannels: channelCount,
			sources: [source], clips: [clip], tracks: [createAudioTrack({ id: 'audio', name: 'Audio', clipIds: [clip.id] })] });
		const exported = await exportProjectFcpxml({ getProject: () => original, state: {} });
		assert.ok(exported);
		assert.ok(exported.text.includes(`audioLayout="${layout}"`));

		const document = parseTimelineInterchange('programme.fcpxml', exported.text);
		const reference = document.media[0];
		assert.ok(reference);
		let id = 0;
		const plan = buildTimelineInterchangeProject(document, {
			createStableId: (prefix) => `${prefix}-${String(++id)}`,
			media: new Map([[reference.id, source]]),
		});
		const imported = createFramescaperProject(PROFILE, { ...plan.project, mixer: plan.production.mixer });
		const mixer = normalizeMixerGraphV21(imported.mixer);

		assert.equal(plan.report.subject.channelCount, channelCount);
		assert.equal(imported.masterChannels, channelCount);
		assert.equal(mixer.outputs.find(output => output.role === 'main')?.channelCount, channelCount);
		const channelMap = Array.from({ length: channelCount }, (_, index) => index);
		assert.deepEqual(mixer.edges.find(edge => edge.source.kind === 'track')?.channelMap, channelMap);
		assert.deepEqual(mixer.edges.find(edge => edge.source.kind === 'master')?.channelMap, channelMap);
		assert.equal(imported.clips[0]?.durationFrames, sampleRate);
	});
}
