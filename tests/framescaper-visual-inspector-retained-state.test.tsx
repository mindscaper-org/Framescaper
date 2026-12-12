/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { normalizeVideoVisualPresentationV1 } from '../src/common/editor/video-visual-presentation-v27.ts';
import FramescaperVisualInspectorDialog from '../src/common/editor/ui/dialogs/FramescaperVisualInspectorDialog.tsx';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createEditorProjectRuntimeSelection } from '../src/framescaper/editor-project-runtime-selection.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { mountControllerDataDom } from './helpers/controller-data-dom.ts';
import { reactProps } from './helpers/react-test-dom.ts';

function openInspector(width: number) {
	let value = createFramescaperProject(PROFILE, {
		id: 'retained-visual-inspector', primarySequenceId: 'main',
		sequences: [{ id: 'main', rate: { num: 25, den: 1 }, trackIds: ['visuals', 'markers'] }],
		tracks: [{ id: 'visuals', name: 'Visuals', type: 'video', clipIds: ['solid'] },
			{ id: 'markers', name: 'Markers', type: 'label', labels: [] }],
		clips: [{ schemaVersion: 1, kind: 'generator', id: 'solid', sourceId: 'color', sequenceId: 'main',
			sequenceStartFrame: 0, sequenceFrameCount: 25, sourceInFrame: 0, sourceFrameCount: 25 }],
		visualModel: {
			generatorSources: [{ schemaVersion: 1, kind: 'generator', id: 'color', name: 'Color', width: 8, height: 4,
				frameRate: { num: 25, den: 1 }, frameCount: 25, generator: { kind: 'solid', color: '#808080ff' } }],
			maskMattes: [{ schemaVersion: 1, id: 'matte', kind: 'mask', inputs: [], outputNodeId: 'rect',
				nodes: [{ id: 'rect', kind: 'vector-shape', shape: 'rectangle', x: -0.25, y: 0, width, height: 1 }] }],
		},
		finishing: { visualPresentations: [{ schemaVersion: 1, id: 'style', owner: { kind: 'clip', id: 'solid' },
			enabled: true, opacity: 1, blendMode: 'normal', grade: null, processorStackId: null, maskMatteIds: ['matte'] }] },
	});
	const runtime = createEditorProjectRuntimeSelection(PROFILE);
	let history = runtime.createHistory(value);
	const fixture = mountControllerDataDom();
	const controller = { actions: { edit: { commit(command: unknown) {
		history = runtime.executeCommand(history, command);
		value = history.present;
	} } } };
	return {
		dispose: fixture.dispose,
		get project() { return value; },
		get authoredOpacity() {
			const presentations = value.videoVisualPresentations;
			assert.ok(Array.isArray(presentations));
			return normalizeVideoVisualPresentationV1(presentations[0]).opacity;
		},
		renameMarkers() { controller.actions.edit.commit({ type: 'track/update', trackId: 'markers', changes: { name: 'Review points' } }); },
		render() {
			return fixture.render(<FramescaperVisualInspectorDialog project={value} selectedClipId="solid" controller={controller}
				editingBlocked={false} readOnly={false} run={fixture.run} onClose={() => undefined} />);
		},
		opacity: () => fixture.dom.one('[data-visual-inspector-opacity]').value,
		typeOpacity(opacity: string) {
			return act(async () => { reactProps(fixture.dom.one('[data-visual-inspector-opacity]')).onChange({ currentTarget: { value: opacity } }); });
		},
		async apply() {
			await act(async () => {
				reactProps(fixture.dom.one('[id="framescaper-visual-inspector-form"]')).onSubmit({ preventDefault() {} });
				await Promise.resolve();
				await fixture.settle();
			});
		},
	};
}

test('the visual inspector can edit opacity while retaining an admitted overscan mask', async () => {
	const fixture = openInspector(1.5);
	try {
		const before = fixture.project;
		await fixture.render();
		await fixture.typeOpacity('0.4');
		await fixture.apply();
		assert.ok(fixture.project.revision > before.revision);
		assert.deepEqual(fixture.project.videoMaskMattes, before.videoMaskMattes);
		assert.equal(fixture.authoredOpacity, 0.4);
	} finally { await fixture.dispose(); }
});

test('the visual inspector retains an opacity draft while another track is renamed', async () => {
	const fixture = openInspector(0.75);
	try {
		await fixture.render();
		await fixture.typeOpacity('0.37');
		assert.equal(fixture.opacity(), '0.37');
		fixture.renameMarkers();
		await fixture.render();
		assert.equal(fixture.opacity(), '0.37');
		await fixture.apply();
		assert.equal(fixture.authoredOpacity, 0.37);
		assert.equal(fixture.project.tracks.find(track => track.id === 'markers')?.name, 'Review points');
	} finally { await fixture.dispose(); }
});
