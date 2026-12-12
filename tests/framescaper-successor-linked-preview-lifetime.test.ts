/* SPDX-License-Identifier: AGPL-3.0-only */
import test from 'node:test';
import assert from 'node:assert/strict';
import CanvasKitInit from 'canvaskit-wasm';
import { createMotionscaperProject, createMotionLayer } from '../src/motionscaper/editor-project.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createCanvasKitMotionRasterizer } from '../src/common/editor/motion-canvaskit-rasterizer.ts';
import { motionColor, motionVector } from '../src/common/editor/motion-property.ts';
import { createAudioSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { createFramescaperSuccessorCompositionPreview } from '../src/framescaper/editor-composition-link-preview.ts';
import type { ProductVideoVisualPreviewSession } from '../src/common/editor/ui/workspace/product-video-visual-preview-runtime.ts';
import { createVideoPreviewSessionOwner } from '../src/common/editor/controller/clip-video/video-preview-session-owner.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';

const kit = await CanvasKitInit();
function fixture() {
	const motion = createMotionscaperProject({ id: 'motion', title: 'Scene', compositionId: 'main', width: 4, height: 2, durationFrames: 3, frameRate: { num: 30000, den: 1001 } });
	const layer = createMotionLayer({ id: 'card', name: 'Card', durationFrames: 3, content: { kind: 'solid', color: motionColor([1, 0, 0, 0.5]), size: motionVector([2, 2]) } });
	const animated = { ...layer, transform: { ...layer.transform, position: { ...motionVector([0, 0, 0]), expression: { enabled: true, source: '[time * 60, 0, 0]', references: [] } } } };
	const offer = createMotionCompositionOffer('main', createMotionscaperRevision({ ...motion, compositions: [{ ...motion.compositions[0], layers: [animated] }] }));
	const linked = createFramescaperCompositionSource({ sourceId: 'linked', offer, sampleRate: 48000 });
	const project = { ...createFramescaperSuccessorRuntime({ line: 'successor' }).createProject({ sources: [linked.source],
		clips: [{ kind: 'video', id: 'clip', sourceId: 'linked', title: 'Scene', sequenceId: 'seq', sequenceStartFrame: 0, sequenceFrameCount: 3, sourceInFrame: 0, sourceFrameCount: 3, retimeMap: null }],
		tracks: [createVideoTrack({ id: 'track', clipIds: ['clip'] }), createVideoTrack({ id: 'images', clipIds: [] })], sequences: [{ id: 'seq', rate: offer.output.frameRate, trackIds: ['track', 'images'] }], primarySequenceId: 'seq',
	}), compositionLinks: [linked.link] };
	const rasterizer = createCanvasKitMotionRasterizer(kit, { assets: [], fallbackFonts: [], async loadAsset() { throw new Error('No encoded original is permitted'); } });
	return { project, rasterizer };
}

test('a replaced successor preview joins the old in-flight linked raster and exact output retirement', async () => {
	const { project, rasterizer } = fixture();
	const owner = createVideoPreviewSessionOwner<ProductVideoVisualPreviewSession>(() => undefined);
	const entered = deferred<void>();
	const releaseAcquire = deferred<void>();
	let releases = 0;
	let disposals = 0;
	let writes = 0;
	let replacements = 0;
	const session = await owner.replace(signal => createFramescaperSuccessorCompositionPreview({
		project, width: 4, height: 2, signal, store: {} as never,
		async acquire() {
			entered.resolve();
			await releaseAcquire.promise;
			return { rasterizer, async release() { releases++; } };
		},
		createOutput: () => ({ drawable: {}, write() { writes++; }, dispose() { disposals++; } }),
	}));
	assert.ok(session?.renderExact);
	const render = assert.rejects(session.renderExact({ timelineSample: 0, mediaLayers: [] }), /abort|disposed/iu);
	await entered.promise;
	const replacement = owner.replace(() => {
		assert.equal(releases, 1, 'linked raster is released before replacement opens');
		assert.equal(disposals, 1, 'exact output is retired before replacement opens');
		replacements++;
		return null;
	});
	void replacement.catch(() => undefined);
	try {
		assert.equal(await remainsPending(replacement), true);
	} finally {
		releaseAcquire.resolve();
		await render;
		await replacement.catch(() => undefined);
		await owner.close();
	}
	await replacement;
	assert.equal(writes, 0);
	assert.equal(replacements, 1);
	assert.equal(releases, 1);
	assert.equal(disposals, 1);
});

test('unrelated media adds no whole-catalog lookups to linked programme preview', async (t) => {
	const { project, rasterizer } = fixture();
	const callerProject = { ...project };
	const find = Array.prototype.find;
	let scans = 0;
	t.after(() => { Array.prototype.find = find; });
	Array.prototype.find = function (this: unknown[], ...args: unknown[]) {
		if ((this.length === 1 || this.length === 17) && typeof this[0] === 'object' && this[0] !== null
			&& Reflect.get(this[0], 'id') === 'linked') scans++;
		return Reflect.apply(find, this, args);
	};
	async function onePicture(extraSources: number) {
		callerProject.sources = [...project.sources, ...Array.from({ length: extraSources }, (_, index) => createAudioSource({
			id: `unrelated-${String(index)}`, sampleRate: 48_000, frameCount: 48_000, channelCount: 1,
		}))];
		let output = new Uint8Array();
		const session = await createFramescaperSuccessorCompositionPreview({ project: callerProject, width: 4, height: 2, store: {} as never,
			acquire: async () => ({ rasterizer, async release() {} }),
			createOutput: () => ({ drawable: {}, write(pixels) { output = pixels.slice(); }, dispose() {} }),
		});
		assert.ok(session?.renderExact);
		try { await session.renderExact({ timelineSample: 0, mediaLayers: [] }); }
		finally { if (session.close) await session.close(); else session.dispose(); }
		return output;
	}
	const base = await onePicture(0);
	const baseScans = scans;
	scans = 0;
	assert.ok(base[0]! > 100, 'the linked composition publishes its authored red pixels');
	assert.deepEqual(await onePicture(16), base);
	assert.equal(scans, 0);
	assert.equal(baseScans, 0);
});
