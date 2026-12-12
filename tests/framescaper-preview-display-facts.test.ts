/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { applyVideoPreviewDisplaySize, type VideoPreviewDisplaySizeCache } from '../src/common/editor/ui/workspace/video-preview-display-size.ts';
import { normalizeVideoSourceCharacteristics } from '../src/common/editor/video-source-characteristics.ts';

const PAL = Object.freeze({ num: 25, den: 1 });
const characteristics = normalizeVideoSourceCharacteristics({
	codedWidth: 720,
	codedHeight: 576,
	pixelAspectRatio: { num: 64, den: 45 },
	audioStreams: Array.from({ length: 8 }, (_, index) => ({ index, codec: 'aac', channelCount: 2, sampleRate: 48_000, language: 'eng' })),
}, { rate: PAL });

const coded = Object.freeze({ videoWidth: 720, videoHeight: 576 });
const proxy = Object.freeze({ videoWidth: 640, videoHeight: 360 });
const displayed = Object.freeze({ videoWidth: 1_024, videoHeight: 576 });

function entry() { return { displayWidth: 0, displayHeight: 0 }; }

test('parked and playing preview reuse immutable probe facts across original and proxy entries', (context) => {
	const sources = Array.from({ length: 24 }, (_, index) => Object.freeze({
		id: `preview-source-${index}`, width: 720, height: 576, frameRate: PAL, characteristics,
	}));
	let serializations = 0;
	const nativeStringify = JSON.stringify;
	context.mock.method(JSON, 'stringify', (value: unknown) => {
		if (Array.isArray(value) && value[0] === characteristics && value[1] === PAL) serializations++;
		return nativeStringify(value);
	});
	const targets = sources.map(entry);
	const cache: VideoPreviewDisplaySizeCache = new Map();
	const begin = performance.now();
	for (let frame = 0; frame < 360; frame++) {
		const media = [coded, proxy, displayed][frame % 3];
		for (const [index, source] of sources.entries()) {
			applyVideoPreviewDisplaySize(cache, source, targets[index]!, media, media === proxy);
		}
		assert.ok(targets.every(target => target.displayWidth === 1_024 && target.displayHeight === 576));
	}
	context.diagnostic(`${serializations} serializations across 8,640 sizing requests, ${Math.round(performance.now() - begin)} ms`);
	assert.ok(serializations <= sources.length, `serialize each immutable format at most once, received ${serializations}`);
});

test('mutable probe metadata remains authoritative even under a frozen source wrapper', () => {
	const ratio = { num: 64, den: 45 };
	const source = Object.freeze({ id: 'moved-pixel-aspect', width: 720, height: 576, frameRate: PAL,
		characteristics: Object.freeze({ ...characteristics, pixelAspectRatio: ratio }) });
	const target = entry();
	const cache: VideoPreviewDisplaySizeCache = new Map();
	applyVideoPreviewDisplaySize(cache, source, target, coded);
	assert.deepEqual(target, { displayWidth: 1_024, displayHeight: 576 });
	ratio.num = 45;
	applyVideoPreviewDisplaySize(cache, source, target, coded);
	assert.deepEqual(target, { displayWidth: 720, displayHeight: 576 });
});
