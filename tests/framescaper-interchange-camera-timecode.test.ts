/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { exportProjectFcpxml, exportProjectOtio } from '../src/common/editor/controller/export/interchange-export-action.ts';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

function timeline(withOrigin: boolean, dropFrame = false) {
	const rate = dropFrame ? { num: 30_000, den: 1_001 } : { num: 50, den: 1 };
	const source = createVideoSource({ id: 'camera', name: 'Camera.mov', storageKey: 'camera-original',
		mimeType: 'video/quicktime', sampleFrameCount: Math.round(250 * 48_000 * rate.den / rate.num), sourceFrameCount: 250,
		frameRate: rate, width: 192, height: 108,
		...(withOrigin ? { characteristics: { startTimecode: { negative: false, hours: 1, minutes: 0, seconds: 0, frames: dropFrame ? 0 : 1, dropFrame } } } : {}),
	});
	return createFramescaperProject(PROFILE, { id: 'programme', sampleRate: 48_000, sources: [source],
		sequences: [{ id: 'main-sequence', rate: { num: 25, den: 1 }, trackIds: ['picture'] }],
		tracks: [{ id: 'picture', type: 'video', clipIds: ['shot'] }],
		clips: [{ id: 'shot', kind: 'video', title: 'Select', sourceId: source.id, sequenceId: 'main-sequence',
			sequenceStartFrame: 25, sequenceFrameCount: 25, sourceInFrame: 51, sourceFrameCount: Math.round(rate.num / rate.den) }],
	});
}

test('FCPXML uses the camera timecode origin for the asset and media-local cut', async () => {
	const project = timeline(true);
	const result = await exportProjectFcpxml({ getProject: () => project, state: {} });
	assert.ok(result);
	assert.match(result.text, /<asset\s[^>]*\bstart="180001\/50s"/u);
	assert.match(result.text, /<asset-clip\s[^>]*\bstart="90026\/25s"/u);
	const document = parseTimelineInterchange(result.fileName, result.text);
	assert.deepEqual(document.tracks[0]?.clips[0]?.sourceStart, { num: 51, den: 50 });
});

test('OTIO records the camera timecode origin without shifting the relative media trim', async () => {
	const project = timeline(true);
	const result = await exportProjectOtio({ getProject: () => project, state: {} });
	assert.ok(result);
	const clip = JSON.parse(result.text).tracks.children[0].children.find((item: { OTIO_SCHEMA: string }) => item.OTIO_SCHEMA === 'Clip.1');
	assert.deepEqual(clip.media_reference.available_range.start_time, { OTIO_SCHEMA: 'RationalTime.1', value: 180_001, rate: 50 });
	assert.deepEqual(clip.source_range.start_time, { OTIO_SCHEMA: 'RationalTime.1', value: 90_026, rate: 25 });
	const document = parseTimelineInterchange(result.fileName, result.text);
	assert.deepEqual(document.tracks[0]?.clips[0]?.sourceStart, { num: 51, den: 50 });
});

test('mixed-rate camera exports preserve a fractional drop-frame origin and exact relative trim', async () => {
	const project = timeline(true, true);
	const xml = await exportProjectFcpxml({ getProject: () => project, state: {} });
	const otio = await exportProjectOtio({ getProject: () => project, state: {} });
	assert.ok(xml && otio);
	assert.match(xml.text, /<asset\s[^>]*\bstart="8999991\/2500s"/u);
	assert.match(xml.text, /<asset-clip\s[^>]*\bstart="36016981\/10000s"[^>]*\btcFormat="DF"/u);
	const clip = JSON.parse(otio.text).tracks.children[0].children.find((item: { OTIO_SCHEMA: string }) => item.OTIO_SCHEMA === 'Clip.1');
	assert.deepEqual(clip.media_reference.available_range.start_time, { OTIO_SCHEMA: 'RationalTime.1', value: 107_892, rate: 30_000 / 1_001 });
	for (const result of [xml, otio]) {
		const document = parseTimelineInterchange(result.fileName, result.text);
		assert.deepEqual(document.tracks[0]?.clips[0]?.sourceStart, { num: 17_017, den: 10_000 });
	}
});

test('OTIO uses the authored original filename for an offline managed media key', async () => {
	const project = timeline(false);
	const result = await exportProjectOtio({ getProject: () => project, state: {} });
	assert.ok(result);
	const document = parseTimelineInterchange(result.fileName, result.text);
	assert.equal(document.media[0]?.path, 'camera-original');
	assert.equal(document.media[0]?.name, 'Camera.mov');
});
