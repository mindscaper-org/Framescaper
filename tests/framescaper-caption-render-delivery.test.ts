/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFramescaperCaptionDeliveryAdapter } from '../src/framescaper/video-caption-delivery.ts';

const context = {
	profileId: 'encode-mp4-h264', sampleRate: 48_000,
	range: { startFrame: 0, endFrame: 48_000 }, canvas: { width: 1_280, height: 720 },
} as const;
const style = {
	schemaVersion: 1, id: 'strong', fontFamily: 'soundscaper-sans', fontSizePercent: 6,
	foregroundColor: '#ffffffaa', backgroundColor: '#00000066', fontWeight: 'bold',
	fontStyle: 'normal', textDecoration: 'none', textAlign: 'start',
};

function track(text: string) {
	return {
		schemaVersion: 1, id: 'dialogue', sequenceId: 'main', name: 'Dialogue', language: 'en',
		styles: [style], regions: [], speakers: [],
		cues: [{ schemaVersion: 1, id: 'opening', startFrame: 1, endFrame: 24_001,
			text, styleId: 'strong', regionId: null, speakerId: null, words: [] }],
	};
}

test('native caption burn-in draws literal markup-shaped text from an authored caption track', () => {
	const delivery = createFramescaperCaptionDeliveryAdapter(track('Use <b> literally'), {
		trackId: 'dialogue', burnIn: true, mux: false, sidecar: null,
	}, context);
	assert.equal(delivery.burnInStage?.cues[0]?.text, 'Use <b> literally');
});

test('native caption burn-in reports fixed styling and retains sample-frame timing', () => {
	const delivery = createFramescaperCaptionDeliveryAdapter(track('First line'), {
		trackId: 'dialogue', burnIn: true, mux: false, sidecar: null,
	}, context);
	assert.equal(delivery.burnInStage?.cues[0]?.startSeconds, 1 / 48_000);
	assert.equal(delivery.burnInStage?.cues[0]?.endSeconds, 24_001 / 48_000);
	assert.deepEqual(delivery.interchangeOmissions.burnIn.map(loss => loss.code), [
		'track-metadata-omitted', 'cue-identity-omitted', 'style-properties-omitted',
	]);
	assert.match(delivery.interchangeOmissions.burnIn[2]?.message ?? '', /fixed style/u);
});

test('matching native mux and sidecar requests share the same sealed subtitle artifact', () => {
	const delivery = createFramescaperCaptionDeliveryAdapter(track('First line'), {
		trackId: 'dialogue', burnIn: false, mux: true, sidecar: 'srt',
	}, context);
	assert.ok(delivery.muxDocument);
	assert.strictEqual(delivery.muxDocument, delivery.sidecarDocument);
});
