/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoKeyframeRenderStateProvider } from '../src/common/editor/video-keyframe-render-state-provider.ts';
import { normalizeVideoAdjustmentLayerV1 } from '../src/common/editor/video-visual-model-v24.ts';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { applyFramescaperProjectCommandFinishing as apply } from '../src/framescaper/editor-project-finishing-commands.ts';
import { createFramescaperProjectUnifiedExactRenderPlanFinishing as createPlan } from '../src/framescaper/editor-project-unified-render-plan-finishing.ts';
import { bindFramescaperUnifiedRenderTimingSidecarsFinishing as bindSidecars } from '../src/framescaper/editor-project-unified-render-timing-finishing.ts';
import { prepareFramescaperSelectedVisualAuthoringFinishing as prepare } from '../src/framescaper/editor-selected-finishing-visual-authoring-commands.ts';
import { createFramescaperSelectedVisualAuthoringModelFinishing as modelFor } from '../src/framescaper/editor-selected-finishing-visual-authoring-model.ts';
import { createFramescaperSelectedExactFrameExecutionFinishing as createExecution } from '../src/framescaper/selected-finishing-exact-frame-execution.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';
import { renderAuthority, visualFreshness } from './helpers/framescaper-unified-render-project-fixture.ts';

const canvas = { width: 4, height: 2 };
const fullRange = [0, 10] as const;
const store = {} as AudioEditorProjectStore;
type Project = ReturnType<typeof createFramescaperProjectFinishing>;

async function setAdjustment(project: Project, clipId: string, brightness: number): Promise<Project> {
	const model = modelFor({ surface: 'video-adjustment-layer', project, selectedClipId: clipId, playheadSample: 0 });
	const { command } = await prepare({ surface: 'video-adjustment-layer', project, store, request: {
		fence: model.fence, clipId, adjustmentLayerId: model.adjustmentLayerId, operation: 'apply', brightness,
	} });
	return apply(PROFILE, project, command);
}

function adjustedProject(): Promise<Project> {
	const project = createFramescaperProjectFinishing(PROFILE, framescaperV20Options() as never);
	return setAdjustment(project, 'video-clip', 0.12);
}

function renderPlan(project: Project, [start, end]: readonly [number, number]) {
	const authority = { ...renderAuthority(project, end - start), sampleStart: start * 4_800 };
	return { authority, plan: createPlan(PROFILE, project, { ...authority,
		canvas: { ...authority.canvas, ...canvas }, visualFreshnessByModelId: visualFreshness(project as never),
	}) };
}

async function renderPictures(project: Project, positions: readonly number[], range: readonly [number, number] = fullRange): Promise<Uint8Array[]> {
	const { authority, plan } = renderPlan(project, range);
	const signal = new AbortController().signal;
	const pixels = Uint8Array.from(Array.from({ length: 8 }, () => [96, 96, 96, 255]).flat());
	const execution = await createExecution({ project, plan, timingSidecars: bindSidecars(project, authority.timingViews),
		signal, assertCurrent() {}, captureFrame: () => ({ ...canvas, pixels }),
		// Use the neutral Color Adjust luma operation on a greyscale plate in Node.
		applyEffects(frame, effects) {
			const pixels = frame.pixels.slice();
			for (const value of effects) {
				const effect = value as { type: string; params: { brightness: number } };
				assert.equal(effect.type, 'color-adjust');
				for (let index = 0; index < pixels.length; index++) {
					if (index % 4 === 3) continue;
					pixels[index] = Math.max(0, Math.min(255, Math.round(pixels[index]! + 255 * effect.params.brightness)));
				}
			}
			return Promise.resolve({ ...frame, pixels });
		},
	});
	const keyframes = createVideoKeyframeRenderStateProvider();
	const clips = project.clips as readonly Readonly<Record<string, unknown>>[];
	try {
		const output: Uint8Array[] = [];
		for (const position of positions) {
			const clip = clips.find(value => value.kind === 'video' && Number(value.sequenceStartFrame) <= position
				&& Number(value.sequenceStartFrame) + Number(value.sequenceFrameCount) > position);
			assert.ok(clip && typeof clip.id === 'string' && typeof clip.sourceId === 'string');
			const local = position - Number(clip.sequenceStartFrame);
			const resolved = keyframes.resolve({ clip, localSequencePosition: local, sourceDisplaySize: canvas, canvas });
			const target = new Uint8Array(pixels.byteLength);
			await execution.render({ ...canvas, target, signal, sequencePosition: { num: position, den: 1 }, layers: [{
				trackId: 'video-track', entries: [{
					clipId: clip.id, sourceId: clip.sourceId, effects: resolved.videoEffects,
					displayWidth: canvas.width, displayHeight: canvas.height, renderDescription: resolved.renderDescription,
					presentationDescriptor: { drawableSourceFrame: Number(clip.sourceInFrame) + local, outerCell: local },
				}],
			}] });
			output.push(target);
		}
		return output;
	} finally { await execution.dispose(); }
}

function split(project: Project): Project {
	return apply(PROFILE, project, { type: 'clip/split', clipId: 'video-clip', atFrame: 24_000,
		rightClipId: 'right', rightVideoEffectIds: ['right-brightness'] });
}

test('splitting a clip with an adjustment layer preserves both halves’ exact pixels', async () => {
	const original = await adjustedProject();
	const positions = [0, 4, 5, 9];
	const unchanged = await renderPictures(original, positions);
	assert.ok(unchanged[0]![0]! > 96, 'the authored adjustment genuinely brightens the camera plate');
	assert.deepEqual(await renderPictures(split(original), positions), unchanged);
});

test('a range containing only one side of the split retains its adjustment pixels', async () => {
	const original = await adjustedProject();
	const halves = split(original);
	for (const range of [[0, 4], [6, 10]] as const) {
		const positions = [range[0], range[1] - 1];
		assert.deepEqual(await renderPictures(halves, positions, range), await renderPictures(original, positions, range));
	}
});

test('a later adjustment edit changes only the split member that owns it', async () => {
	const halves = split(await adjustedProject());
	const positions = [4, 5];
	const control = await renderPictures(halves, positions);
	const edited = await renderPictures(await setAdjustment(halves, 'right', 0.24), positions);
	assert.deepEqual(edited[0], control[0]);
	assert.ok(edited[1]![0]! > control[1]![0]!);
});

test('range projection still refuses a dangling adjustment effect identity', async () => {
	const halves = split(await adjustedProject());
	assert.ok(Array.isArray(halves.videoAdjustmentLayers));
	const adjustment = normalizeVideoAdjustmentLayerV1(halves.videoAdjustmentLayers[0]);
	const invalid = apply(PROFILE, halves, { type: 'video-adjustment-layer/set', adjustmentLayerId: adjustment.id,
		expectedAdjustmentLayer: adjustment, adjustmentLayer: { ...adjustment, effectIds: [...adjustment.effectIds, 'missing-effect'] } });
	assert.throws(() => renderPlan(invalid, [0, 4]), /adjustment-layer effect missing-effect is unresolved/u);
});
