/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEdlExport } from '../src/common/editor/edl-export.ts';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';

test('a CMX B cut opens both picture and sound on the same recorded interval', () => {
	const exported = createEdlExport({ title: 'Linked interview', rate: { num: 25, den: 1 }, startFrameCount: 90_000, events: [{
		reel: 'INTERVIEW', trackKind: 'B', sourceInFrames: 100, sourceOutFrames: 125,
		recordInFrames: 90_010, recordOutFrames: 90_035, clipName: 'Editorial select', sourceFile: 'Camera.mov',
	}] });
	const document = parseTimelineInterchange('interview.edl', exported.text);
	assert.deepEqual(document.tracks.map(({ kind }) => kind), ['video', 'audio']);
	for (const { clips, kind } of document.tracks) {
		assert.equal(clips.length, 1);
		const clip = clips[0];
		assert.equal(clip?.name, 'Editorial select');
		assert.deepEqual(clip?.start, { num: 2, den: 5 });
		assert.deepEqual(clip?.duration, { num: 1, den: 1 });
		assert.deepEqual(clip?.sourceStart, { num: 4, den: 1 });
		assert.equal(document.media.find(({ id }) => id === clip?.mediaId)?.kind, kind);
	}
	assert.deepEqual(document.media.map(({ path }) => path), ['Camera.mov', 'Camera.mov']);
	assert.deepEqual(document.media.find(({ kind }) => kind === 'audio')?.channelIndices, [0]);
});

test('an Avid FROM CLIP comment supplies the file independently of the editorial title', () => {
	const path = 'file:///show/roll-a/Camera%20A.mov';
	const edl = [
		'TITLE: Interview selects', 'FCM: NON-DROP FRAME',
		'001 CK V C 00:00:12:00 00:00:13:00 01:00:00:00 01:00:01:00',
		'* FROM CLIP NAME: Editorial select', '* FROM CLIP: ' + path,
	].join('\n');
	const document = parseTimelineInterchange('interview.edl', edl, { edlRate: { num: 25, den: 1 } });
	assert.equal(document.tracks[0]?.clips[0]?.name, 'Editorial select');
	assert.equal(document.media[0]?.path, path);
	assert.deepEqual(document.tracks[0]?.clips[0]?.sourceStart, { num: 12, den: 1 });
});
