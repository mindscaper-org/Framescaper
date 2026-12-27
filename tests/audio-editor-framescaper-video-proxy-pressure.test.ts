/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	reportFramescaperVideoProxyPreviewPressure,
	type FramescaperVideoProxyPressureCounters,
} from '../src/common/editor/ui/workspace/framescaper-video-proxy-pressure.ts';
import { resolveFramescaperVideoProxyUseRetime } from '../src/framescaper/editor-video-proxy-use-policy-retime.ts';
import { snapshotFramescaperVideoProxyPressureRetime } from '../src/framescaper/editor-video-proxy-pressure-retime.ts';

const VIEWPORT = Object.freeze({
	width: 1_280, height: 720, referenceWidth: 1_280, referenceHeight: 720,
});

/** A stable decoder whose quality counters advance between reports. */
function pressureProbe() {
	let quality = { totalVideoFrames: 0, droppedVideoFrames: 0 };
	const video = { getVideoPlaybackQuality: () => quality } as unknown as HTMLVideoElement;
	const videos = new Map([['clip', video]]);
	const entries = [{ clipId: 'clip', sourceId: 'source' }];
	const counters: FramescaperVideoProxyPressureCounters = new Map();
	return async (totalVideoFrames: number, droppedVideoFrames: number): Promise<number> => {
		quality = { totalVideoFrames, droppedVideoFrames };
		let ratio = -1;
		await reportFramescaperVideoProxyPreviewPressure((_sourceId, pressure) => { ratio = pressure.droppedFrameRatio; },
			entries, videos, VIEWPORT, counters);
		return ratio;
	};
}

/**
 * `getVideoPlaybackQuality` counts for the lifetime of the element's media
 * resource, and the preview caches one element per clip for the whole session.
 * Pressure is a statement about now, so it has to be read as a change since the
 * previous look.
 */
test('proxy pressure reports the drop rate since the previous report', async () => {
	const report = pressureProbe();

	assert.equal(await report(7_500, 0), 0, 'a clean opening stretch reports no pressure');

	// 200 dropped frames out of the next 300 decoded: a visible stall.
	const stalling = await report(7_800, 200);
	assert.ok(stalling > 0.5, `a stall must read as heavy pressure, got ${String(stalling)}`);

	// Playback recovers: the next interval decodes cleanly.
	assert.equal(
		await report(8_100, 200),
		0,
		'recovery is visible immediately rather than decaying with lifetime totals',
	);
});

test('a restarted decode counter does not report negative pressure', async () => {
	const report = pressureProbe();
	await report(5_000, 40);

	const restarted = await report(10, 1);
	assert.ok(restarted >= 0 && restarted <= 1, `ratio stays in range, got ${String(restarted)}`);
});

test('proxy-use policy accepts verified trust', () => {
	const request = {
		purpose: 'preview', mode: 'proxy', originalAvailable: true,
		proxyTrust: 'verified', pressure: null,
	} as const;
	assert.equal(resolveFramescaperVideoProxyUseRetime(request).kind, 'proxy');

});

test('a pressure snapshot keeps the data values it validated', () => {
	const sample = { droppedFrameRatio: 0.1, decodeQueueDepth: 0, viewportScale: 1 };
	let ratioReads = 0;
	const checked = snapshotFramescaperVideoProxyPressureRetime(new Proxy(sample, {
		get(target, key, receiver) {
			if (key === 'droppedFrameRatio' && ++ratioReads > 1) return Number.NaN;
			return Reflect.get(target, key, receiver);
		},
	}));
	assert.deepEqual(checked, sample);
	assert.ok(Object.isFrozen(checked));
});

test('automatic preview measures replaced media by its own decoded frames', async () => {
	const counters: FramescaperVideoProxyPressureCounters = new Map();
	let url = 'blob:original';
	let total = 90;
	let dropped = 0;
	const video = {
		get currentSrc() { return url; },
		getVideoPlaybackQuality: () => ({ totalVideoFrames: total, droppedVideoFrames: dropped }),
	} as unknown as HTMLVideoElement;
	const entries = [{ clipId: 'clip', sourceId: 'source' }];
	const videos = new Map([['clip', video]]);
	const observed: { ratio: number; kind: string }[] = [];
	const report = () => reportFramescaperVideoProxyPreviewPressure((_source, pressure) => {
		observed.push({ ratio: pressure.droppedFrameRatio, kind: resolveFramescaperVideoProxyUseRetime({
			purpose: 'preview', mode: 'auto', originalAvailable: true, proxyTrust: 'verified', pressure,
		}).kind });
	}, entries, videos, VIEWPORT, counters);
	await report();
	url = 'blob:replacement';
	total = 100;
	dropped = 1;
	await report();
	assert.deepEqual(observed, [{ ratio: 0, kind: 'original' }, { ratio: 0.01, kind: 'original' }]);
});

test('a new decoder for the same object URL does not inherit the previous frame counters', async () => {
	const counters: FramescaperVideoProxyPressureCounters = new Map();
	const entries = [{ clipId: 'clip', sourceId: 'source' }];
	const observed: number[] = [];
	for (const [totalVideoFrames, droppedVideoFrames] of [[90, 0], [100, 1]] as const) {
		const video = {
			currentSrc: 'blob:camera',
			getVideoPlaybackQuality: () => ({ totalVideoFrames, droppedVideoFrames }),
		} as unknown as HTMLVideoElement;
		await reportFramescaperVideoProxyPreviewPressure((_source, pressure) => {
			observed.push(pressure.droppedFrameRatio);
		}, entries, new Map([['clip', video]]), VIEWPORT, counters);
	}
	assert.deepEqual(observed, [0, 0.01]);
});
