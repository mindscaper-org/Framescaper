/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { importVideoCaptionTrackV1 } from '../src/common/editor/video-caption-track-v27.ts';
import { createFramescaperCaptionDeliveryAdapter } from '../src/framescaper/video-caption-delivery.ts';

const options = { format: 'webvtt', sampleRate: 48_000, trackId: 'dialogue', trackName: 'Dialogue', sequenceId: 'main', language: 'en' } as const;
const context = { profileId: 'encode-webm-vp9', sampleRate: 48_000, range: { startFrame: 0, endFrame: 240_000 }, canvas: { width: 1280, height: 720 } } as const;

test('native WebM mux protects valid cue identifiers that FFmpeg reads as block prefixes', () => {
	const identifiers = ['NOTEBOOK', 'STYLE-INTRO', 'REGION-A', 'WEBVTT-1', 'soundscaper-cue-1'];
	const source = `WEBVTT\n\n${identifiers.map((id, index) => `${id}\n00:0${index}.000 --> 00:0${index}.500\nDialogue ${index}\n`).join('\n')}`;
	const { track } = importVideoCaptionTrackV1(source, options);
	const delivery = createFramescaperCaptionDeliveryAdapter(track, { trackId: track.id, mux: true, burnIn: false, sidecar: 'vtt' }, context);
	assert.ok(delivery.muxDocument && delivery.sidecarDocument);
	const mux = importVideoCaptionTrackV1(delivery.muxDocument.text, options);
	const sidecar = importVideoCaptionTrackV1(delivery.sidecarDocument.text, options);
	assert.deepEqual(mux.track.cues.map(({ id }) => id), ['soundscaper-cue-2', 'soundscaper-cue-3', 'soundscaper-cue-4', 'soundscaper-cue-5', 'soundscaper-cue-1']);
	assert.deepEqual(mux.track.cues.map(({ startFrame, endFrame, text }) => [startFrame, endFrame, text]),
		track.cues.map(({ startFrame, endFrame, text }) => [startFrame, endFrame, text]));
	assert.deepEqual(sidecar.track.cues.map(({ id }) => id), identifiers);
	assert.equal(delivery.interchangeOmissions.mux.filter(({ code }) => code === 'cue-identity-normalized').length, 4);
	assert.equal(delivery.interchangeOmissions.sidecar.some(({ code }) => code === 'cue-identity-normalized'), false);
});
