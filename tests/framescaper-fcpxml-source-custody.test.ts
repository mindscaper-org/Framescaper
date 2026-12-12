/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeProjectService } from '../src/common/editor/controller/document/native-project-service.ts';
import { resolveVideoSourcePropertiesView } from '../src/common/editor/source-properties-model.ts';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';
import { buildTimelineInterchangeProject } from '../src/common/editor/timeline-interchange-project.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createFixture } from './helpers/native-project-service-fixture.ts';

function timeline(resource: string, story: string): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
	<resources>
		<format id="r1" frameDuration="1001/30000s"/>
		${resource}
	</resources>
	<library><event name="Event"><project name="Selects">
		<sequence format="r1" audioRate="48k" audioLayout="stereo"><spine>${story}</spine></sequence>
	</project></event></library>
</fcpxml>`;
}

test('FCPXML offline picture keeps the asset’s authored drop-frame source clock', () => {
	const text = timeline(`<asset id="r2" format="r1" name="Camera.mov" start="8999991/2500s" duration="1001/100s" hasVideo="1">
		<media-rep kind="original-media" src="file:///camera/Camera.mov"/>
	</asset>`, '<asset-clip name="Picture" ref="r2" offset="0s" tcFormat="DF" start="36016981/10000s" duration="1001/1000s" srcEnable="video"/>');
	const document = parseTimelineInterchange('Picture.fcpxml', text);
	let id = 0;
	const plan = buildTimelineInterchangeProject(document, { createStableId: prefix => `${prefix}-${++id}` });
	const project = createFramescaperProject(PROFILE, { ...plan.project, mixer: plan.production.mixer });
	assert.equal(resolveVideoSourcePropertiesView(project.sources[0]).startTimecodeLabel, '01:00:00;00');
	const clip = project.clips[0];
	assert.ok(clip?.kind === 'video');
	assert.equal(clip.sourceInFrame, 51);
	assert.ok(plan.report.items.some(({ code }) => code === 'fcpxml.media-missing'));
});

const stereo = `<asset id="r2" name="Dialogue" duration="2s" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000">
	<media-rep kind="original-media" src="file:///audio/dialogue.wav"/>
</asset>`;

test('FCPXML materializes the explicit channel of a single-source companion instead of both original channels', async () => {
	const text = timeline(stereo, '<clip name="Dialog" duration="1s"><audio ref="r2" srcID="1" srcCh="2" duration="1s"/></clip>');
	const bytes = Uint8Array.from(encodeWav([new Float32Array(96_000).fill(.25), new Float32Array(96_000).fill(.5)], { sampleRate: 48_000, float: true }));
	const audio = new File([bytes], 'dialogue.wav', { type: 'audio/wav' });
	let id = 0;
	let frames = 0;
	const { runtime } = createFixture({ createStableId: prefix => `${prefix}-${++id}` });
	runtime.store.beginSourceWrite = async () => ({ write: async channels => {
		assert.equal(channels.length, 1);
		assert.equal(channels[0]![0], .5);
		frames += channels[0]!.length;
	}, commit: async () => undefined, abort: async () => undefined });
	const imported = await createNativeProjectService(runtime).openInterchange(new File([text], 'Dialogue.fcpxml'), { mediaFiles: [audio] });
	assert.ok(imported);
	const [source] = imported.project.sources;
	assert.ok(source?.kind === 'audio');
	assert.equal(source.channelCount, 1);
	assert.equal(frames, 96_000);
	assert.deepEqual(imported.companionFiles, [audio]);
});

test('FCPXML discloses an audio stream that cannot be bound instead of substituting stream one', () => {
	const multiStream = stereo.replace('audioSources="1"', 'audioSources="2"');
	const text = timeline(multiStream, '<clip name="Dialogue 2" duration="1s"><audio ref="r2" srcID="2" duration="1s"/></clip>');
	const imported = parseTimelineInterchange('Audio.fcpxml', text);
	assert.deepEqual(imported.media, []);
	assert.ok(imported.issues.some(({ code }) => code === 'fcpxml.audio-components-omitted'));
	const defaultAudio = parseTimelineInterchange('Audio.fcpxml', text.replace(' srcID="2"', ''));
	assert.equal(defaultAudio.media.length, 1);
});
