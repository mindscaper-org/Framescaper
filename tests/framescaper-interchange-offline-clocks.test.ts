/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';
import { buildTimelineInterchangeProject } from '../src/common/editor/timeline-interchange-project.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

function reopen(fileName: string, text: string) {
	const document = parseTimelineInterchange(fileName, text);
	let next = 0;
	const plan = buildTimelineInterchangeProject(document, { createStableId: prefix => `${prefix}-${++next}` });
	return { document, project: createFramescaperProject(PROFILE, { ...plan.project, mixer: plan.production.mixer }) };
}

test('FCPXML offline audio keeps the asset clock and mono layout independently of the sequence', () => {
	const { project } = reopen('dialogue.fcpxml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
	<resources>
		<format id="r1" frameDuration="1/25s"/>
		<asset id="r2" name="Dialogue" duration="5s" hasAudio="1" audioSources="1" audioChannels="1" audioRate="44100">
			<media-rep kind="original-media" src="file:///recording/dialogue.wav"/>
		</asset>
	</resources>
	<library><event name="Event"><project name="Dialogue">
		<sequence format="r1" audioRate="48k" audioLayout="stereo"><spine>
			<asset-clip ref="r2" name="Line" start="1s" offset="0s" duration="2s"/>
		</spine></sequence>
	</project></event></library>
</fcpxml>`);
	assert.equal(project.sampleRate, 48_000);
	const source = project.sources[0];
	const clip = project.clips[0];
	assert.ok(source?.kind === 'audio' && clip?.kind === 'audio');
	assert.equal(source.sampleRate, 44_100);
	assert.equal(source.channelCount, 1);
	assert.equal(source.frameCount, 5 * 44_100);
	assert.equal(clip.sourceStartFrame, 44_100);
	assert.equal(clip.durationFrames, 2 * 48_000);
});

test('a standard OTIO timeline uses the authored parent trim grid before the camera grid', () => {
	const time = (value: number, rate: number) => ({ OTIO_SCHEMA: 'RationalTime.1', value, rate });
	const range = (start: number, duration: number, rate: number) => ({
		OTIO_SCHEMA: 'TimeRange.1', start_time: time(start, rate), duration: time(duration, rate),
	});
	const { document, project } = reopen('rushes.otio', JSON.stringify({
		OTIO_SCHEMA: 'Timeline.1', name: 'Rushes', global_start_time: null,
		tracks: { OTIO_SCHEMA: 'Stack.1', source_range: range(2, 51, 25), children: [
			{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children: [
				{ OTIO_SCHEMA: 'Clip.1', name: 'Native 50', source_range: null, media_reference: {
					OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///camera/clip.mov',
					available_range: range(180_000, 194, 50),
				} },
			] },
		] },
	}));
	assert.deepEqual(document.rate, { num: 25, den: 1 });
	const clip = project.clips[0];
	assert.ok(clip?.kind === 'video');
	assert.equal(clip.sequenceFrameCount, 51);
	assert.equal(clip.sourceInFrame, 4);
	assert.equal(clip.sourceFrameCount, 102);
});
