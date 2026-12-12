/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { createDefaultDissolveVideoTransitionV1 } from '../src/common/editor/video-transition-registry.ts';
import FramescaperSelectedVisualAuthoringDialog from '../src/common/editor/ui/dialogs/FramescaperSelectedVisualAuthoringDialog.tsx';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createEditorProjectRuntimeSelection } from '../src/framescaper/editor-project-runtime-selection.ts';
import { createFramescaperSelectedVisualAuthoringModel } from '../src/framescaper/editor-selected-finishing-visual-authoring-model.ts';
import { prepareFramescaperSelectedVisualAuthoringFinishing } from '../src/framescaper/editor-selected-finishing-visual-authoring-commands.ts';
import { transitionProjectOptions } from './helpers/framescaper-unified-render-project-fixture.ts';
import { mountControllerDataDom } from './helpers/controller-data-dom.ts';
import { createMemoryProjectStore } from './helpers/memory-project-store.ts';

type Data = Record<string, unknown>;
type Project = ReturnType<typeof createFramescaperProject>;

function timeline(count: number): Project {
	const options = transitionProjectOptions();
	const original = (options.clips as Data[]).find(clip => clip.kind === 'video');
	assert.ok(original);
	const pictures = Array.from({ length: count }, (_value, index) => ({
		...original, id: `clip-${index}`, sequenceStartFrame: index * 6,
	}));
	const tracks = options.tracks as Data[];
	tracks[0] = { ...tracks[0], clipIds: pictures.map(clip => clip.id) };
	return createFramescaperProject(PROFILE, {
		...options, clips: [...pictures, ...(options.clips as Data[]).filter(clip => clip.kind !== 'video')],
		videoTransitionsByTrackId: { 'video-track': pictures.slice(1).map((clip, index) => createDefaultDissolveVideoTransitionV1({
			id: `dissolve-${index}`, outgoingClipId: pictures[index]!.id,
			incomingClipId: clip.id, durationFrames: 4,
		})) },
	});
}

function dialogOwner(initial: Project, surface: 'video-freeze' | 'video-transition-dissolve') {
	const fixture = mountControllerDataDom();
	let project: unknown = initial, sample = 0;
	const controller = { get project() { return project; },
		getSnapshot: () => ({ selectedClipId: 'clip-0' }), getTelemetrySnapshot: () => ({ positionFrame: sample }),
		actions: { edit: { commit() { throw new Error('No dialog command expected in this witness.'); } } } };
	return { ...fixture,
		renderAt(nextProject: unknown, playhead: number) {
			project = nextProject;
			sample = playhead;
			return fixture.render(<FramescaperSelectedVisualAuthoringDialog project={project} controller={controller}
				surface={surface} selectedClipId="clip-0" playheadSample={sample} editingBlocked={false} readOnly={false}
				run={fixture.run} onClose={() => undefined} />);
		},
	};
}

test('Freeze Frame updates its playhead without rebuilding the transition list on each seek', async context => {
	const initial = timeline(33);
	let transitionReads = 0;
	const project = { ...initial,
		tracks: initial.tracks.map(track => track.type !== 'video' || !Array.isArray(track.videoTransitions) ? track : ({
			...track, videoTransitions: track.videoTransitions.map(transition => new Proxy(transition, {
				get(target, key, receiver) {
					if (key === 'outgoingClipId') transitionReads++;
					return Reflect.get(target, key, receiver) as unknown;
				},
			})),
		})),
	};
	const dialog = dialogOwner(initial, 'video-freeze');
	try {
		await dialog.renderAt(project, 0);
		const firstReads = transitionReads;
		for (let index = 1; index <= 16; index++) await dialog.renderAt(project, index * 4_800);
		assert.match(dialog.dom.one('[data-framescaper-authoring-freeze-playhead]').textContent, /76800/u);
		context.diagnostic(`Transition identity reads across 16 playhead changes: ${transitionReads - firstReads}`);
		assert.equal(transitionReads, firstReads);
	} finally { await dialog.dispose(); }
});

test('the open Dissolve dialog reflects Undo of the same pair duration', async context => {
	const initial = timeline(2);
	const surface = 'video-transition-dissolve';
	const model = createFramescaperSelectedVisualAuthoringModel({ surface, project: initial, selectedClipId: 'clip-0', playheadSample: 0 });
	const edit = await prepareFramescaperSelectedVisualAuthoringFinishing({
		surface, project: initial, store: createMemoryProjectStore(context, 'authoring-dissolve-reseed'),
		request: { fence: model.fence, operation: 'apply', pairId: model.selectedPairId, durationFrames: 3 },
	});
	const runtime = createEditorProjectRuntimeSelection(PROFILE);
	const edited = runtime.executeCommand(runtime.createHistory(initial), edit.command);
	const dialog = dialogOwner(edited.present, surface);
	const duration = () => dialog.dom.one('[data-timecode-direct-entry="true"]').value;
	try {
		await dialog.renderAt(edited.present, 0);
		assert.equal(duration(), '3');
		await dialog.renderAt(runtime.undo(edited).present, 0);
		assert.equal(duration(), '4');
	} finally { await dialog.dispose(); }
});
