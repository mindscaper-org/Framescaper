/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { normalizeVideoMaskMatteGraphV1 } from '../src/common/editor/video-mask-matte-v24.ts';
import { createDefaultDissolveVideoTransitionV1 } from '../src/common/editor/video-transition-registry.ts';
import { normalizeVideoVisualPresentationV1 } from '../src/common/editor/video-visual-presentation-v27.ts';
import { createFramescaperProject, type FramescaperProject } from '../src/framescaper/editor-project.ts';
import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { prepareFramescaperSelectedVisualAuthoringFinishing as prepare } from '../src/framescaper/editor-selected-finishing-visual-authoring-commands.ts';
import { createFramescaperSelectedVisualAuthoringModelFinishing as createModel } from '../src/framescaper/editor-selected-finishing-visual-authoring-model.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';

type Data = Record<string, unknown>;
const store = { loadSource: () => Promise.resolve(null) } as unknown as AudioEditorProjectStore;

function timeline(starts: readonly number[], authoring: Data = {}): FramescaperProject {
	const options = framescaperV20Options();
	const clips = options.clips as Data[];
	const original = clips.shift()!;
	const videos = starts.map((sequenceStartFrame, index) => ({
		...original, id: `clip-${String(index + 1)}`, title: `clip-${String(index + 1)}`, sequenceStartFrame,
	}));
	const generated = (authoring.clips ?? []) as Data[];
	const tracks = options.tracks as Data[];
	tracks[0] = { ...tracks[0], clipIds: [...videos, ...generated].map((clip) => clip.id) };
	return createFramescaperProject(PROFILE, { ...options, ...authoring, clips: [...videos, ...generated, ...clips] });
}

function transitions(outgoing: number, incoming: number, duration: number, type = 'dissolve'): Data {
	return { videoTransitionsByTrackId: { 'video-track': [{ ...createDefaultDissolveVideoTransitionV1({
		id: 'transition-1', outgoingClipId: `clip-${String(outgoing)}`,
		incomingClipId: `clip-${String(incoming)}`, durationFrames: duration,
	}), type }] } };
}

function dissolveModel(project: FramescaperProject) {
	return createModel({ surface: 'video-transition-dissolve', project, playheadSample: 0 });
}

function dissolve(project: FramescaperProject, operation: string, durationFrames = 3) {
	return prepare({ project, store, surface: 'video-transition-dissolve', request: {
		fence: dissolveModel(project).fence, operation, durationFrames,
		pairId: JSON.stringify(['video-track', 'clip-1', 'clip-2']),
	} });
}

const title = {
	clips: [{ schemaVersion: 1, kind: 'generator', id: 'title', sourceId: 'solid', sequenceId: 'main-sequence',
		sequenceStartFrame: 5, sequenceFrameCount: 3, sourceInFrame: 0, sourceFrameCount: 3 }],
	visualModel: { generatorSources: [{ schemaVersion: 1, kind: 'generator', id: 'solid', name: 'Title',
		width: 16, height: 16, frameRate: { num: 10, den: 1 }, frameCount: 3,
		generator: { kind: 'solid', color: '#ffffffff' } }] },
};

test('a generator between two video starts does not hide their existing dissolve', () => {
	const project = timeline([0, 7], { ...transitions(1, 2, 3), ...title });
	assert.deepEqual(dissolveModel(project).transitionPairs.map(({ transitionId }) => transitionId), ['transition-1']);
});

test('an intervening generator still prevents an implicit new picture dissolve', () => {
	assert.deepEqual(dissolveModel(timeline([0, 10], title)).transitionPairs, []);
});

test('a neighboring dissolve bounds the next pair and keeps the persisted duration visible', () => {
	const model = dissolveModel(timeline([0, 1, 11], transitions(1, 2, 9)));
	assert.equal(model.transitionPairs[1]?.maximumDurationFrames, 1);
	assert.equal(model.transitionPairs[1]?.durationFrames, 1);
	assert.equal(model.transitionPairs[0]?.durationFrames, 9);
});

test('removing a dissolve refuses a move that would create a different dissolve', async () => {
	await assert.rejects(() => dissolve(timeline([0, 7, 17], transitions(1, 2, 3)), 'remove'),
		/would change the overlap with clip-3/u);
});

test('applying a dissolve refuses a move that would shorten a different dissolve', async () => {
	await assert.rejects(() => dissolve(timeline([0, 10, 16], transitions(2, 3, 4)), 'apply'),
		/would change the overlap with clip-3/u);
});

test('the dissolve editor preserves an unregistered authored transition', async () => {
	const project = timeline([0, 7], transitions(1, 2, 3, 'unregistered-wipe'));
	for (const operation of ['apply', 'remove']) {
		await assert.rejects(() => dissolve(project, operation, 2), /dissolve pair is stale/u);
	}
	assert.deepEqual(dissolveModel(project).transitionPairs, []);
});

test('removing a dissolve uses its persisted geometry even with an invalid apply draft', async () => {
	const project = timeline([0, 7], transitions(1, 2, 3));
	const { command } = await dissolve(project, 'remove', 999);
	const edited = applyFramescaperProjectCommand(PROFILE, project, command);
	const clip = edited.clips.find(({ id }) => id === 'clip-2');
	assert.ok(clip && 'sequenceStartFrame' in clip);
	assert.equal(clip.sequenceStartFrame, 10);
	assert.deepEqual(edited.tracks.find(({ id }) => id === 'video-track')?.videoTransitions, []);
});

function projectWithMask(): FramescaperProject {
	return timeline([0], {
		visualModel: { maskMattes: [{
			schemaVersion: 1, id: 'mask-1', kind: 'mask', inputs: [], outputNodeId: 'node-1',
			nodes: [{ id: 'node-1', kind: 'vector-shape', shape: 'rectangle', x: 0.25, y: 0.25, width: 0.5, height: 0.5 }],
		}] },
		finishing: { visualPresentations: [
			{ schemaVersion: 1, id: 'clip-style', owner: { kind: 'clip', id: 'clip-1' }, enabled: true,
				opacity: 1, blendMode: 'normal', grade: null, processorStackId: null, maskMatteIds: ['mask-1'] },
			{ schemaVersion: 1, id: 'mask-style', owner: { kind: 'mask-matte', id: 'mask-1' }, enabled: true,
				opacity: 0.5, blendMode: 'normal', grade: null, processorStackId: null, maskMatteIds: [] },
		] },
	});
}

test('detaching a mask retains the graph and its independently authored presentation', async () => {
	const project = projectWithMask();
	const model = createModel({ surface: 'video-mask-matte', project, selectedClipId: 'clip-1', playheadSample: 0 });
	const { command } = await prepare({ project, store, surface: 'video-mask-matte', request: {
		fence: model.fence, clipId: 'clip-1', operation: 'remove', maskId: 'mask-1',
	} });
	const edited = applyFramescaperProjectCommand(PROFILE, project, command);
	assert.ok(Array.isArray(edited.videoMaskMattes));
	assert.ok(Array.isArray(edited.videoVisualPresentations));
	const masks = edited.videoMaskMattes.map(mask => normalizeVideoMaskMatteGraphV1(mask));
	const presentations = edited.videoVisualPresentations.map(presentation => normalizeVideoVisualPresentationV1(presentation));
	assert.deepEqual(masks.map(({ id }) => id), ['mask-1']);
	assert.deepEqual(presentations.find(({ id }) => id === 'clip-style')?.maskMatteIds, []);
	assert.equal(presentations.find(({ id }) => id === 'mask-style')?.opacity, 0.5);
});

test('a locked picture track cannot edit or detach its selected clip mask', async () => {
	const unlocked = projectWithMask();
	const project = applyFramescaperProjectCommand(PROFILE, unlocked, {
		type: 'track/update', trackId: 'video-track', changes: { locked: true },
	});
	const model = createModel({ surface: 'video-mask-matte', project, selectedClipId: 'clip-1', playheadSample: 0 });
	assert.equal(model.selectedClipEditable, false);
	for (const operation of ['apply', 'remove']) {
		await assert.rejects(() => prepare({ project, store, surface: 'video-mask-matte', request: {
			fence: model.fence, clipId: 'clip-1', operation, maskId: 'mask-1', shape: 'ellipse', width: 0.5, height: 0.5,
		} }), /unlocked track owner/u);
	}
});

test('authoring enumerates existing dissolve pairs with bounded transition reads', () => {
	const overlapCount = 100;
	const project = timeline(Array.from({ length: overlapCount + 1 }, (_value, index) => index * 8), {
		videoTransitionsByTrackId: { 'video-track': Array.from({ length: overlapCount }, (_value, index) =>
			createDefaultDissolveVideoTransitionV1({ id: `transition-${String(index)}`,
				outgoingClipId: `clip-${String(index + 1)}`, incomingClipId: `clip-${String(index + 2)}`, durationFrames: 2 })) },
	});
	let reads = 0;
	const tracks = project.tracks.map(track => track.type === 'video' && Array.isArray(track.videoTransitions)
		? { ...track, videoTransitions: track.videoTransitions.map(transition => new Proxy(transition, {
			get(target, key, receiver) {
				if (key === 'outgoingClipId') reads += 1;
				return Reflect.get(target, key, receiver) as unknown;
			},
		})) } : track);
	const model = createModel({ surface: 'video-transition-dissolve', project: { ...project, tracks }, playheadSample: 0 });
	assert.deepEqual(model.transitionPairs.map(({ transitionId }) => transitionId),
		Array.from({ length: overlapCount }, (_value, index) => `transition-${String(index)}`));
	assert.ok(reads <= 2 * overlapCount, `read outgoing IDs ${String(reads)} times`);
});
