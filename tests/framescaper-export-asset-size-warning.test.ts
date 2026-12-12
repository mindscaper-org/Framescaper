/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { UnifiedExactRenderFinishingNode, UnifiedExactRenderPlanV13 } from '../src/common/editor/unified-exact-render-plan.ts';
import { encodePixelFramePngV1 } from '../src/common/editor/imaging/pixel-frame-png-v1.ts';
import { MEDIA_CONTENT_DIGEST_CHUNK_BYTES } from '../src/common/media/content-digest.ts';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectFinishing, type FramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { createFramescaperProjectUnifiedExactRenderPlanV16 } from '../src/framescaper/editor-project-unified-render-plan-v16.ts';
import { createFramescaperVideoExportVisualFreshnessFinishing } from '../src/framescaper/video-export-visual-freshness-finishing.ts';
import { loadFramescaperVideoExportVisualAssetsFinishing } from '../src/framescaper/video-export-visual-assets-finishing.ts';
import { loadFramescaperVideoExportFinishingAssetsFinishing } from '../src/framescaper/video-export-finishing-finishing.ts';
import { renderAuthority, visualProjectOptions } from './helpers/framescaper-unified-render-project-fixture.ts';

const THRESHOLD = 512 * 1024 * 1024;

test('visual export confirms a large stored body before reading it and can cancel without materialization', async () => {
	const source = { id: 'still', storageKey: 'still-body', contentSha256: '1'.repeat(64), mimeType: 'image/png', width: 1, height: 1 };
	const plan = { tracks: [{ trackId: 'video-track' }], nodes: [{ kind: 'visual', modelKind: 'still', modelId: 'still',
		authoredState: { source }, placement: { trackId: 'video-track' } }] } as unknown as UnifiedExactRenderPlanV13;
	const finishing = { visualPresentations: [] } as unknown as UnifiedExactRenderFinishingNode;
	for (const accept of [true, false]) {
		let reads = 0;
		let warnings = 0;
		const sentinel = new Error('Confirmed body read');
		const blob = { size: THRESHOLD + 1, slice: () => blob, arrayBuffer() { reads++; throw sentinel; } };
		await assert.rejects(loadFramescaperVideoExportVisualAssetsFinishing({
			signal: new AbortController().signal, assertCurrent() {}, store: { async loadMediaAsset() { return blob; } },
			async confirmFileSizeWarning(warning) {
				warnings++;
				assert.equal(reads, 0);
				assert.equal(warning.thresholdBytes, THRESHOLD);
				return accept;
			},
		}, plan, finishing), accept ? sentinel : { name: 'AbortError' });
		assert.equal(warnings, 1);
		assert.equal(reads, accept ? 1 : 0);
	}
});

test('finishing export can override the combined asset threshold before fetching its first body', async () => {
	const finishing = {
		visualPresentations: [{ enabled: true, grade: { lut: { storageKey: 'lut', sha256: '1'.repeat(64), byteLength: THRESHOLD + 1 } }, processorStackId: null }],
		processorStacks: [], motionAnalyses: [],
	} as unknown as UnifiedExactRenderFinishingNode;
	for (const accept of [true, false]) {
		let loads = 0;
		let warnings = 0;
		const sentinel = new Error('Confirmed asset fetch');
		await assert.rejects(loadFramescaperVideoExportFinishingAssetsFinishing({
			project: { sources: [] } as unknown as FramescaperProjectFinishing,
			signal: new AbortController().signal, assertCurrent() {},
			store: { async loadMediaAsset() { loads++; throw sentinel; } },
			async confirmFileSizeWarning(warning) {
				warnings++;
				assert.equal(loads, 0);
				assert.equal(warning.byteLength, THRESHOLD + 1);
				return accept;
			},
		}, finishing), accept ? sentinel : { name: 'AbortError' });
		assert.equal(warnings, 1);
		assert.equal(loads, accept ? 1 : 0);
	}
});


test('exact finishing authenticates a large encoded still in bounded reads before handing intact pixels to the renderer', async context => {
	const width = 1472, height = 1024, pixels = new Uint8Array(width * height * 4);
	let random = 0x58ab1582;
	for (let offset = 0; offset < pixels.length; offset++) {
		random ^= random << 13;
		random ^= random >>> 17;
		random ^= random << 5;
		pixels[offset] = random & 0xff;
	}
	const png = await encodePixelFramePngV1({ pixels,
		descriptor: { schemaVersion: 1, width, height, sampleFormat: 'unorm8', primaries: 'srgb', transfer: 'srgb' },
	});
	assert.ok(png.length > MEDIA_CONTENT_DIGEST_CHUNK_BYTES);
	const options = visualProjectOptions();
	const model = options.visualModel as { stillSources: Record<string, unknown>[] };
	Object.assign(model.stillSources[0]!, { width, height, contentSha256: createHash('sha256').update(png).digest('hex') });
	const project = createFramescaperProjectFinishing(PROFILE, options);
	const base = renderAuthority(project, 30);
	const freshness = createFramescaperVideoExportVisualFreshnessFinishing(project, { startFrame: base.sampleStart, durationFrames: base.sampleDuration });
	const plan = createFramescaperProjectUnifiedExactRenderPlanV16(PROFILE, project, { ...base, visualFreshnessByModelId: freshness });
	const finishing = plan.nodes.find(node => node.kind === 'finishing');
	assert.ok(finishing);

	const stored = new Blob([png], { type: 'application/octet-stream' });
	const readArrayBuffer = Blob.prototype.arrayBuffer;
	const readSizes: number[] = [];
	context.mock.method(Blob.prototype, 'arrayBuffer', function (this: Blob) {
		readSizes.push(this.size);
		return readArrayBuffer.call(this);
	});
	const decodedPixels = pixels.slice();
	let decoded = 0;
	const assets = await loadFramescaperVideoExportVisualAssetsFinishing({
		signal: new AbortController().signal, assertCurrent() {},
		store: {
			async loadMediaAsset(key) { assert.equal(key, 'still-storage'); return stored; },
			async decodeStillAsset({ blob }) {
				decoded++;
				assert.equal(blob.type, 'image/png');
				assert.deepEqual(new Uint8Array(await readArrayBuffer.call(blob)), png);
				return { width, height, pixels: decodedPixels };
			},
		},
	}, plan, finishing);
	assert.equal(decoded, 1);
	assert.deepEqual(readSizes, [MEDIA_CONTENT_DIGEST_CHUNK_BYTES, png.length - MEDIA_CONTENT_DIGEST_CHUNK_BYTES]);
	decodedPixels.fill(0);
	assert.deepEqual(assets.stills.get('still-source')?.pixels, pixels);
});
