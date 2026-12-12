/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { exportProjectEdl } from '../src/common/editor/controller/export/interchange-export-action.ts';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { parseEdlTimeline } from '../src/common/editor/timeline-interchange-edl-import.ts';
import { buildTimelineInterchangeProject } from '../src/common/editor/timeline-interchange-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';

for (const camera of [
	{ rate: 25, hour: 1, trim: 25, offset: { num: 1, den: 1 }, offlineSamples: 96_000, timecodes: '01:00:01:00 01:00:02:00', comment: true },
	{ rate: 60, hour: 1, trim: 1, offset: { num: 1, den: 60 }, offlineSamples: 48_800, timecodes: '01:00:00:00 01:00:01:00', comment: true },
	{ rate: 60, hour: 0, trim: 1, offset: { num: 1, den: 60 }, offlineSamples: 48_800, timecodes: '00:00:00:00 00:00:01:00', comment: true },
	{ rate: 60, hour: null, trim: 1, offset: { num: 1, den: 60 }, offlineSamples: 48_800, timecodes: '00:00:00:00 00:00:01:00', comment: true },
	{ rate: 25, hour: null, trim: 25, offset: { num: 1, den: 1 }, offlineSamples: 96_000, timecodes: '00:00:01:00 00:00:02:00', comment: false },
]) test(`a Framescaper EDL reopens a ${camera.rate} fps camera with timecode hour ${camera.hour} at its media-relative trim`, async () => {
	const rate = { num: 25, den: 1 };
	const source = createVideoSource({
		id: 'camera', name: 'Camera.mov', storageKey: 'camera', mimeType: 'video/quicktime',
		sampleFrameCount: 144_000, sourceFrameCount: 3 * camera.rate, frameRate: { num: camera.rate, den: 1 }, width: 192, height: 108,
		...(camera.hour === null ? {} : { characteristics: {
			startTimecode: { negative: false, hours: camera.hour, minutes: 0, seconds: 0, frames: 0, dropFrame: false },
		} }),
	});
	const project = createFramescaperProject(PROFILE, {
		id: 'timecoded-reel', title: 'Timecoded reel', sampleRate: 48_000, sources: [source],
		sequences: [{ id: 'main-sequence', rate, trackIds: ['picture'] }],
		tracks: [{ id: 'picture', type: 'video', clipIds: ['shot'] }],
		clips: [{ id: 'shot', kind: 'video', sourceId: source.id, sequenceId: 'main-sequence',
			sequenceStartFrame: 0, sequenceFrameCount: 25, sourceInFrame: camera.trim, sourceFrameCount: camera.rate }],
	});
	const exported = await exportProjectEdl({ getProject: () => project, state: {} });
	assert.ok(exported);
	assert.ok(exported.text.includes(`${camera.timecodes} 00:00:00:00 00:00:01:00`));
	const document = parseEdlTimeline(exported.text);
	assert.equal(document.media[0]?.path, source.name);
	let id = 0;
	const createStableId = (prefix: string) => `${prefix}-${++id}`;
	const offline = buildTimelineInterchangeProject(document, { createStableId });
	assert.ok(Array.isArray(offline.project.sources));
	assert.equal(offline.project.sources[0]?.sampleFrameCount, camera.offlineSamples);
	assert.deepEqual(document.tracks[0]?.clips[0]?.sourceStart, camera.offset);
	const plan = buildTimelineInterchangeProject(document, {
		createStableId, media: new Map([[document.media[0]!.id, source]]),
	});
	assert.ok(Array.isArray(plan.project.clips));
	assert.equal(plan.project.clips.length, 1);
	assert.equal(plan.project.clips[0]?.sourceInFrame, camera.trim);
	assert.equal(plan.project.clips[0]?.sourceFrameCount, camera.rate);
	assert.equal(plan.report.items.some(item => item.code === 'edl.clip-out-of-range'), false);
	assert.equal(exported.text.includes('* SCAPE SOURCE OFFSET:'), camera.comment);
});
