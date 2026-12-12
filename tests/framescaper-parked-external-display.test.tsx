/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import React, { act } from 'react';
import VideoPreviewPanel from '../src/common/editor/ui/workspace/VideoPreviewPanel.jsx';
import {
	bindProductVideoVisualPreviewRuntime, createProductVideoVisualPreviewRuntime,
	type ProductVideoVisualPreviewRuntime,
} from '../src/common/editor/ui/workspace/product-video-visual-preview-runtime.ts';
import { framescaperNativeServicesStoreFor } from '../src/common/editor/ui/framescaper-native-services-bridge.ts';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { installReactTestDom, ReactTestElement } from './helpers/react-test-dom.ts';
import { createRound7ExternalDisplayNativeFixture } from './helpers/round7-external-display-native-fixture.ts';
import { waitFor } from './helpers/async-test-control.ts';

const TELEMETRY = Object.freeze({ positionFrame: 0, transportState: 'stopped', playbackRate: 1 });

async function mountPreview(
	native: ReturnType<typeof createRound7ExternalDisplayNativeFixture>,
	createVisualPreview?: ProductVideoVisualPreviewRuntime['create'],
) {
	const dom = installReactTestDom();
	const originals = new Map<PropertyKey, PropertyDescriptor | undefined>();
	const setGlobal = (key: PropertyKey, value: unknown) => {
		originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, value });
	};
	setGlobal('React', React);
	setGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	setGlobal('framescaperDesktop', { v1: { nativeServices: native.bridge } });
	const pendingFrames = new Map<number, FrameRequestCallback>();
	let nextFrameId = 0;
	setGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
		pendingFrames.set(++nextFrameId, callback);
		return nextFrameId;
	});
	setGlobal('cancelAnimationFrame', (id: number) => { pendingFrames.delete(id); });
	const canvasPrototype = ReactTestElement.prototype;
	const previousContext = Object.getOwnPropertyDescriptor(canvasPrototype, 'getContext');
	const bounds = canvasPrototype.getBoundingClientRect;
	canvasPrototype.getBoundingClientRect = function () {
		const initial = bounds.call(this);
		return this.tagName === 'CANVAS' ? { ...initial, width: 96, height: 54 } : initial;
	};
	let drawAttempts = 0;
	let failedDraws = 0;
	let readbacks = 0;
	let failDraw = false;
	let retainedRed = 0;
	let readbackSha256 = '';
	let blending = false;
	const clearColours: number[][] = [];
	const viewports: number[][] = [];
	const drawBlending: boolean[] = [];
	const gl = new Proxy({}, { get(_value, key) {
		if (key === 'getShaderParameter' || key === 'getProgramParameter') return () => true;
		if (key === 'isContextLost') return () => false;
		if (key === 'getExtension') return () => null;
		if (key === 'checkFramebufferStatus') return () => 1;
		if (key === 'FRAMEBUFFER_COMPLETE') return 1;
		if (key === 'BLEND') return 2;
		if (key === 'enable') return (flag: number) => { if (flag === 2) blending = true; };
		if (key === 'disable') return (flag: number) => { if (flag === 2) blending = false; };
		if (key === 'clearColor') return (...rgba: number[]) => { clearColours.push(rgba); };
		if (key === 'viewport') return (...rect: number[]) => { viewports.push(rect); };
		if (key === 'drawArrays') return () => {
			drawBlending.push(blending);
			drawAttempts++;
			if (failDraw) { failedDraws++; throw new Error('injected final framebuffer draw failure'); }
			retainedRed = drawAttempts;
		};
		if (key === 'readPixels') return (_x: number, _y: number, _width: number, _height: number, _format: unknown, _type: unknown, rgba: Uint8Array) => {
			readbacks++;
			for (let offset = 0; offset < rgba.length; offset += 4) {
				rgba[offset] = retainedRed;
				rgba[offset + 3] = 255;
			}
			readbackSha256 = createHash('sha256').update(rgba).digest('hex');
		};
		return typeof key === 'string' && key === key.toUpperCase() ? 0 : () => ({});
	} });
	Object.defineProperty(canvasPrototype, 'getContext', { configurable: true,
		value(this: ReactTestElement, kind: string) { return this.tagName === 'CANVAS' && kind === 'webgl2' ? gl : null; } });
	const controller = { actions: {}, engine: { sampleRate: 48_000 },
		getTelemetrySnapshot: () => TELEMETRY, subscribeTelemetry: () => () => undefined };
	if (createVisualPreview) bindProductVideoVisualPreviewRuntime(controller, createProductVideoVisualPreviewRuntime(createVisualPreview));
	const project = createFramescaperProject(PROFILE, { id: 'parked-clean-display' });
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.container as unknown as Element);
	const render = (revision: number, videoDeliveryPreviewCanvas?: Readonly<Record<string, unknown>>) => act(async () => root.render(<VideoPreviewPanel controller={controller}
		snapshot={{ project: { ...project, revision }, missingSourceIds: [], videoDeliveryPreviewCanvas }} copy={ENGLISH_COPY} run={() => undefined} />));
	await render(0);
	return {
		render, clearColours, viewports, drawBlending,
		flush: async () => {
			await act(async () => {
				const callbacks = [...pendingFrames.values()];
				pendingFrames.clear();
				for (const callback of callbacks) callback(0);
			});
		},
		counters: () => ({ drawAttempts, failedDraws, readbacks, readbackSha256 }),
		setDrawFailure: (failure: boolean) => { failDraw = failure; },
		async close() {
			try { await act(async () => root.unmount()); }
			finally {
				canvasPrototype.getBoundingClientRect = bounds;
				if (previousContext) Object.defineProperty(canvasPrototype, 'getContext', previousContext);
				else Reflect.deleteProperty(canvasPrototype, 'getContext');
				for (const [key, descriptor] of originals) {
					if (descriptor) Object.defineProperty(globalThis, key, descriptor);
					else Reflect.deleteProperty(globalThis, key);
				}
				dom.restore();
				await native.dispose();
			}
		},
	};
}

test('enabling or reopening External display presents the current parked picture without a seek', async () => {
	const native = createRound7ExternalDisplayNativeFixture();
	const store = framescaperNativeServicesStoreFor(native.bridge);
	await store.refresh();
	const view = await mountPreview(native);
	try {
		await view.flush();
		assert.ok(view.counters().drawAttempts > 0);
		assert.equal(view.counters().readbacks, 0);
		await store.setExternalDisplay('display-2');
		await view.flush();
		assert.equal(view.counters().readbacks, 1, 'opening a display must redraw a parked programme');
		await waitFor(() => native.settlements.length === 1, 'first parked picture', { delayMs: 5 });
		assert.equal(native.frames[0]?.rgbaSha256, view.counters().readbackSha256);
		await store.setExternalDisplay('display-2');
		await view.flush();
		await waitFor(() => native.settlements.length === 2, 'parked picture after reselecting the same display', { delayMs: 5 });
		await store.setExternalDisplay(null);
		await view.flush();
		assert.equal(view.counters().readbacks, 2);
		await store.setExternalDisplay('display-2');
		await view.flush();
		await waitFor(() => native.settlements.length === 3, 'parked picture after reopening', { delayMs: 5 });
		assert.deepEqual(native.frames.map(({ windowId }) => windowId), [1, 2, 3]);
	} finally { await view.close(); }
});

test('a failed Programme compositor draw does not send stale readback bytes to External display', async () => {
	const native = createRound7ExternalDisplayNativeFixture();
	const store = framescaperNativeServicesStoreFor(native.bridge);
	await store.setExternalDisplay('display-2');
	const view = await mountPreview(native);
	try {
		await view.flush();
		await waitFor(() => native.settlements.length === 1, 'successful initial framebuffer', { delayMs: 5 });
		const first = view.counters();
		assert.equal(first.readbacks, 1);
		view.setDrawFailure(true);
		await view.render(1);
		await view.flush();
		assert.equal(view.counters().failedDraws, 1);
		assert.equal(view.counters().readbacks, 1, 'an unavailable framebuffer may still contain the last successful picture');
		view.setDrawFailure(false);
		await view.render(2);
		await view.flush();
		await waitFor(() => native.settlements.length === 2, 'next successful framebuffer', { delayMs: 5 });
		assert.notEqual(native.frames.at(-1)?.rgbaSha256, first.readbackSha256);
	} finally { await view.close(); }
});

test('the ordinary Programme compositor previews the open delivery canvas backdrop and clears it on close', async () => {
	const native = createRound7ExternalDisplayNativeFixture();
	const view = await mountPreview(native);
	try {
		await view.flush();
		assert.deepEqual(view.clearColours[0], [0, 0, 0, 1]);
		view.clearColours.length = 0;
		await view.render(0, { size: { width: 1_080, height: 1_920 }, fit: 'contain', backgroundColor: '#0000ff' });
		await view.flush();
		assert.deepEqual(view.clearColours[0], [0, 0, 1, 1]);
		view.clearColours.length = 0;
		await view.render(0);
		await view.flush();
		assert.deepEqual(view.clearColours[0], [0, 0, 0, 1]);
	} finally { await view.close(); }
});

test('a partially typed background does not reset the parked delivery aspect', async () => {
	const native = createRound7ExternalDisplayNativeFixture();
	const view = await mountPreview(native);
	const delivery = { size: { width: 1_080, height: 1_920 }, fit: 'contain' };
	try {
		await view.flush();
		const defaultViewport = view.viewports.at(-1);
		await view.render(0, { ...delivery, backgroundColor: '#000000' });
		await view.flush();
		const portraitViewport = view.viewports.at(-1);
		assert.notDeepEqual(portraitViewport, defaultViewport);
		await view.render(0, { ...delivery, backgroundColor: '#00' });
		await view.flush();
		assert.deepEqual(view.viewports.at(-1), portraitViewport);
	} finally { await view.close(); }
});

test('a flattened exact frame retains the translucent backdrop it already contains', async () => {
	const native = createRound7ExternalDisplayNativeFixture();
	const frame = {
		layers: [], adjustments: [], activeFreezeNodeIds: [], availablePresetIds: [],
		ledger: { requestedNodeIds: [], consumedNodeIds: [], omittedNodeIds: [] },
	};
	const view = await mountPreview(native, async ({ width, height }) => ({
		resolve: () => frame, resolveTransitionWeight: () => null, dispose() {},
		async renderExact() {
			return {
				frame, includesOutputBackground: true, renderedEffectIds: [],
				layers: [{ trackId: 'exact-output', entries: [{ kind: 'video', clipId: 'exact-output',
					available: true, video: { drawable: {}, videoWidth: width, videoHeight: height, readyState: 4 } }] }],
			};
		},
	}));
	try {
		await view.flush();
		await view.render(0, { size: { width: 4, height: 2 }, fit: 'contain', backgroundColor: '#0000ff80' });
		view.clearColours.length = 0;
		view.drawBlending.length = 0;
		await view.flush();
		assert.deepEqual(view.drawBlending, [false, false], 'copy the already-composited straight RGBA frame without blending');
		assert.deepEqual(view.clearColours[0], [0, 0, 0, 0], 'do not paint the authored color a second time');
	} finally { await view.close(); }
});
