/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { normalizeVideoGeneratorClipV1, normalizeVideoGeneratorSourceV1 } from '../src/common/editor/video-visual-model-v24.ts';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { createFramescaperSelectedVisualPreviewSessionFinishing as createSession } from '../src/framescaper/editor-selected-finishing-visual-preview.ts';
import { materializeDrawables } from '../src/framescaper/selected-finishing-preview-drawables.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

const rate = { num: 25, den: 1 };

function previewInput(generator: unknown = { kind: 'solid', color: '#ffffffff' }) {
	const project = createFramescaperProjectFinishing(PROFILE, {
		id: 'programme', title: 'Programme', now: '2026-10-31T12:00:00.000Z',
		clips: [{ schemaVersion: 1, kind: 'generator', id: 'clip', sourceId: 'solid', sequenceId: 'main',
			sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1 }],
		tracks: [{ type: 'video', id: 'picture', name: 'Picture', clipIds: ['clip'] }],
		sequences: [{ id: 'main', rate, trackIds: ['picture'] }], primarySequenceId: 'main',
		visualModel: { generatorSources: [{ schemaVersion: 1, kind: 'generator', id: 'solid', name: 'Solid',
			width: 2, height: 2, frameRate: rate, frameCount: 1, generator }] },
	});
	return { profile: PROFILE, project, store: {} as AudioEditorProjectStore, width: 2, height: 2 };
}

function installCanvas(t: TestContext) {
	const canvases: { width: number; height: number; writes: number }[] = [];
	const previous = { document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
		ImageData: Object.getOwnPropertyDescriptor(globalThis, 'ImageData') };
	Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement() {
		const canvas = { width: 0, height: 0, writes: 0,
			getContext: () => ({ putImageData() { canvas.writes += 1; }, clearRect() {} }) };
		canvases.push(canvas);
		return canvas;
	} } });
	Object.defineProperty(globalThis, 'ImageData', { configurable: true, value: class {
		constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
	} });
	t.after(() => {
		for (const [key, descriptor] of Object.entries(previous)) {
			restoreTestProperty(globalThis, key, descriptor);
		}
	});
	return canvases;
}

test('a synchronous OpenFX companion failure retires the drawables acquired by preview creation', async (t) => {
	const canvases = installCanvas(t);
	const failure = new Error('OpenFX host is unavailable');
	await assert.rejects(createSession({ ...previewInput(), createOpenFxExecution() { throw failure; } }), error => error === failure);
	assert.deepEqual(canvases.map(({ width, height }) => [width, height]), [[0, 0]]);
});

test('a V16 companion acquired during cancellation is retired before creation rejects', async (t) => {
	const canvases = installCanvas(t);
	const stop = new AbortController();
	const reason = new Error('Project changed during preview initialization');
	let disposedOutput = 0;
	let disposedCompanion = 0;
	const work = createSession({ ...previewInput(), signal: stop.signal,
		createOutput: () => ({ drawable: {}, write() {}, dispose() { disposedOutput += 1; } }),
		async createSupplementalPictureExecutionV16() {
			await Promise.resolve();
			stop.abort(reason);
			return { resolve: () => Promise.reject(new Error('Cancelled companion must not render.')),
				dispose() { disposedCompanion += 1; } };
		},
	}).then(async (session) => {
		await session?.close?.();
		return null;
	}, (error: unknown) => error);
	assert.equal(await work, reason);
	assert.equal(disposedOutput, 1);
	assert.equal(disposedCompanion, 1);
	assert.deepEqual(canvases.map(({ width, height }) => [width, height]), [[0, 0]]);
});

test('an aborted finishing preview refuses cached frames and transition queries', async (t) => {
	installCanvas(t);
	const stop = new AbortController();
	const reason = new Error('Project changed after preview initialization');
	const session = await createSession({ ...previewInput(), signal: stop.signal });
	assert.ok(session);
	t.after(async () => session.close?.());
	assert.equal(session.resolve(0).layers.length, 1);
	stop.abort(reason);
	assert.throws(() => session.resolve(0), error => error === reason);
	assert.throws(() => session.resolveTransitionWeight('clip', 0), error => error === reason);
});

test('a cancelled exact request leaves the published noise drawable untouched', async (t) => {
	const canvases = installCanvas(t);
	const input = previewInput({ kind: 'noise', mode: 'monochrome', seed: 1, grainSize: 1 });
	const session = await createSession(input);
	assert.ok(session?.renderExact);
	t.after(async () => session.close?.());
	const stop = new AbortController();
	const reason = new Error('A newer exact frame superseded the request');
	stop.abort(reason);
	assert.equal(canvases[0]?.writes, 1);
	await assert.rejects(session.renderExact({ timelineSample: 0, mediaLayers: [], signal: stop.signal }), error => error === reason);
	assert.equal(canvases[0]?.writes, 1);
});

test('laying out 48 finishing visuals resolves each distinct start frame once', async (t) => {
	installCanvas(t);
	const input = previewInput();
	assert.ok(Array.isArray(input.project.sources));
	assert.ok(Array.isArray(input.project.clips));
	const source = normalizeVideoGeneratorSourceV1(input.project.sources[0]);
	const clip = normalizeVideoGeneratorClipV1(input.project.clips[0]);
	const nodes = Array.from({ length: 48 }, (_, index) => ({
		kind: 'visual', modelKind: 'solid', modelId: `visual-${String(index)}`,
		placement: { trackId: 'picture' },
		authoredState: { source, clip: { ...clip, id: `visual-${String(index)}`, sequenceStartFrame: index % 3 } },
	}));
	const plan = { nodes, tracks: [{ trackId: 'picture', hidden: false, solo: false }] };
	const resolved: number[] = [];
	const consumer = { resolveFrame({ sequencePosition }: { sequencePosition: number }) {
		resolved.push(sequencePosition);
		return { layers: [{ entries: nodes.filter(node => node.authoredState.clip.sequenceStartFrame === sequencePosition)
			.map(node => ({ ...node, opacity: 1, blendMode: 'normal', masks: [] })) }] };
	} };
	const result = await materializeDrawables(plan as unknown as Parameters<typeof materializeDrawables>[0],
		consumer as unknown as Parameters<typeof materializeDrawables>[1], input.store, input, new AbortController().signal);
	assert.deepEqual([...result.keys()], nodes.map(({ modelId }) => modelId));
	assert.deepEqual(resolved, [0, 1, 2]);
});
