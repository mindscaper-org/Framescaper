/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_VIDEO_CLIP_COMPOSITION } from '../src/common/editor/video-clip-composition.ts';
import { resolveVideoRenderDescription } from '../src/common/editor/video-render-description.ts';
import { createVideoPreviewCompositor } from '../src/common/editor/ui/video-preview-compositor.js';
import { captureVideoPreviewProgramFreezeFrame, type VideoPreviewFreezeCompositor } from '../src/common/editor/ui/workspace/video-preview-freeze-program.ts';
import { createRecordingFixture } from './helpers/video-preview-compositor-recording.js';

test('a failed programme compositor startup releases the complete partial WebGL generation', () => {
	const fixture = createRecordingFixture();
	const gl = fixture.gl as unknown as Record<string, (...args: unknown[]) => object>;
	const active = new Set<object>();
	for (const kind of ['Shader', 'Program', 'Buffer']) {
		const create = gl[`create${kind}`]!;
		gl[`create${kind}`] = (...args) => {
			const resource = create(...args);
			active.add(resource);
			return resource;
		};
		gl[`delete${kind}`] = (resource) => {
			assert.ok(typeof resource === 'object' && resource !== null && active.delete(resource));
			return {};
		};
	}
	let links = 0;
	const driver = fixture.gl as { getProgramParameter: () => boolean };
	driver.getProgramParameter = () => ++links !== 2;
	assert.throws(() => createVideoPreviewCompositor(fixture.canvas), /WebGL program link failure/u);
	assert.equal(active.size, 0);
	// The same canvas can then open a fresh compositor normally.
	const recovered = createVideoPreviewCompositor(fixture.canvas);
	recovered.dispose({ loseContext: false });
	assert.equal(active.size, 0);
});

test('Programme Freeze refuses a texture whose first video upload failed and accepts it after a successful retry', () => {
	const fixture = createRecordingFixture();
	const originalUpload = fixture.gl.texImage2D as (...args: unknown[]) => void;
	let failUpload = true, readbacks = 0, retiredTextures = 0;
	fixture.gl.texImage2D = (...args: unknown[]) => {
		if (failUpload && args.length === 6) throw new Error('Current browser video pixels are unavailable.');
		originalUpload(...args);
	};
	Object.defineProperty(fixture.gl, 'readPixels', { value: () => { readbacks++; } });
	Object.defineProperty(fixture.gl, 'deleteTexture', { value: () => { retiredTextures++; } });
	const compositor = createVideoPreviewCompositor(fixture.canvas);
	const canvas = { width: 640, height: 360 };
	const renderDescription = resolveVideoRenderDescription({ composition: DEFAULT_VIDEO_CLIP_COMPOSITION,
		sourceDisplaySize: canvas, canvas });
	const layers = [{ entries: [{ clipId: 'shot', video: { videoWidth: 640, videoHeight: 360, readyState: 2 },
				opacity: 1, displayWidth: 640, displayHeight: 360, effects: [], renderDescription }] }];
	const options = { referenceWidth: 640, referenceHeight: 360 };
	const freezeCompositor: VideoPreviewFreezeCompositor = {
		render: (entries, rendering) => compositor.render([...entries], rendering),
		captureEvaluatedRgba: () => compositor.captureEvaluatedRgba(),
	};
	try {
		assert.equal(compositor.render(layers, options).status, 'fallback');
		assert.equal(retiredTextures, 1);
		failUpload = false;
		assert.throws(() => captureVideoPreviewProgramFreezeFrame({ compositor: freezeCompositor, layers, options }), /could not render every presented layer/u);
		assert.equal(readbacks, 0);
		assert.equal(compositor.render(layers, options).status, 'rendered');
		assert.equal(captureVideoPreviewProgramFreezeFrame({ compositor: freezeCompositor, layers, options }).width, 640);
		assert.equal(readbacks, 1);
	} finally { compositor.dispose(); }
});
