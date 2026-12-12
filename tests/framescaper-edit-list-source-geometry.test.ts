/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { exportProjectFcpxml, exportProjectOtio } from '../src/common/editor/controller/export/interchange-export-action.ts';
import { createAudioSource, createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { resolveVideoSourcePropertiesView } from '../src/common/editor/source-properties-model.ts';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';
import { buildTimelineInterchangeProject } from '../src/common/editor/timeline-interchange-project.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

function reopen(fileName: string, text: string) {
	const imported = parseTimelineInterchange(fileName, text);
	let id = 0;
	const plan = buildTimelineInterchangeProject(imported, { createStableId: prefix => `${prefix}-${++id}` });
	return createFramescaperProject(PROFILE, { ...plan.project, mixer: plan.production.mixer });
}

for (const [format, deliver] of [['FCPXML', exportProjectFcpxml], ['OTIO', exportProjectOtio]] as const) {
	test(`${format} reopens untrimmed mono source geometry on a different native sample grid`, async () => {
		const source = createAudioSource({ id: 'dialogue', name: 'Dialogue.wav', storageKey: 'dialogue-original',
			mimeType: 'audio/wav', sampleRate: 96_000, frameCount: 96_003, channelCount: 1 });
		const project = createFramescaperProject(PROFILE, { id: 'programme', sampleRate: 48_000, sources: [source],
			sequences: [{ id: 'main-sequence', rate: { num: 25, den: 1 }, trackIds: ['dialogue-track'] }],
			tracks: [{ id: 'dialogue-track', type: 'audio', clipIds: ['line'] }],
			clips: [{ id: 'line', kind: 'audio', sourceId: source.id, timelineStartFrame: 12_000, durationFrames: 12_000, sourceStartFrame: 24_001 }],
		});
		const result = await deliver({ getProject: () => project, state: {} });
		assert.ok(result);
		const imported = reopen(result.fileName, result.text);
		assert.equal(imported.sampleRate, 48_000);
		const audio = imported.sources[0];
		const line = imported.clips[0];
		assert.ok(audio?.kind === 'audio' && line?.kind === 'audio');
		assert.deepEqual([audio.sampleRate, audio.channelCount, audio.frameCount], [96_000, 1, 96_003]);
		assert.deepEqual([line.timelineStartFrame, line.durationFrames, line.sourceStartFrame], [12_000, 12_000, 24_001]);
	});
}

test('OTIO retains the offline camera’s authored drop-frame display policy', async () => {
	const source = createVideoSource({ id: 'camera', name: 'Camera.mov', storageKey: 'camera-original',
		mimeType: 'video/quicktime', sampleFrameCount: 480_480, sourceFrameCount: 300,
		frameRate: { num: 30_000, den: 1_001 }, width: 192, height: 108,
		characteristics: { startTimecode: { negative: false, hours: 1, minutes: 0, seconds: 0, frames: 0, dropFrame: true } },
	});
	const project = createFramescaperProject(PROFILE, { id: 'programme', sampleRate: 48_000, sources: [source],
		sequences: [{ id: 'main-sequence', rate: { num: 25, den: 1 }, trackIds: ['picture'] }],
		tracks: [{ id: 'picture', type: 'video', clipIds: ['shot'] }],
		clips: [{ id: 'shot', kind: 'video', sourceId: source.id, sequenceId: 'main-sequence',
			sequenceStartFrame: 0, sequenceFrameCount: 25, sourceInFrame: 51, sourceFrameCount: 30 }],
	});
	const result = await exportProjectOtio({ getProject: () => project, state: {} });
	assert.ok(result);
	const imported = reopen(result.fileName, result.text);
	assert.equal(resolveVideoSourcePropertiesView(imported.sources[0]).startTimecodeLabel, '01:00:00;00');
	const shot = imported.clips[0];
	assert.ok(shot?.kind === 'video');
	assert.equal(shot.sourceInFrame, 51);
});
