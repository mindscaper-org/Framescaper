/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { EditorProjectGeneration } from '../src/common/editor/controller/shared/lifecycle.ts';
import FramescaperFinishingDialog from '../src/common/editor/ui/dialogs/FramescaperFinishingDialog.tsx';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createEditorProjectRuntimeSelection } from '../src/framescaper/editor-project-runtime-selection.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';
import { mountControllerDataDom } from './helpers/controller-data-dom.ts';
import { reactProps } from './helpers/react-test-dom.ts';

const SRT = '1\n00:00:00,000 --> 00:00:01,000\nIncoming caption\n';

function mountCaptionImport() {
	const fixture = mountControllerDataDom();
	const generation = new EditorProjectGeneration();
	const runtime = createEditorProjectRuntimeSelection(PROFILE);
	let project = createFramescaperProject(PROFILE, { id: 'caption-owner' });
	generation.activate(project.id);
	const controller = {
		captureProjectGeneration: generation.capture.bind(generation),
		assertProjectGeneration: generation.assertCurrent.bind(generation),
		actions: { edit: { commit(command: unknown) {
			project = runtime.executeCommand(runtime.createHistory(project), command).present;
		} } },
	};
	const file = new File([SRT], 'captions.srt');
	const started = deferred<void>();
	const bytes = deferred<ArrayBuffer>();
	Object.defineProperty(file, 'arrayBuffer', { value: () => { started.resolve(); return bytes.promise; } });
	return { ...fixture,
		get project() { return project; },
		open() {
			return fixture.render(<FramescaperFinishingDialog surface="captions" controller={controller} project={project}
				fileService={{}} editingBlocked={false} readOnly={false} run={fixture.run} onClose={() => undefined} />);
		},
		async choose() {
			await act(async () => {
				reactProps(fixture.dom.one('[data-framescaper-caption-file]')).onChange({ currentTarget: { files: [file], value: 'captions.srt' } });
				await started.promise;
			});
		},
		switchGeneration() {
			project = createFramescaperProject(PROFILE, { id: project.id });
			generation.activate(project.id);
		},
		release() { bytes.resolve(new TextEncoder().encode(SRT).buffer); },
	};
}

test('closing Caption Tracks retires a held browser file read before the body returns', async () => {
	const fixture = mountCaptionImport();
	try {
		await fixture.open();
		await fixture.choose();
		await fixture.render(null);
		const observed = fixture.settle().catch(error => {
			assert.ok(error instanceof Error);
			assert.equal(error.name, 'AbortError');
		});
		assert.equal(await remainsPending(observed), false);
		assert.deepEqual(fixture.project.videoCaptionTracks, []);
	} finally {
		fixture.release();
		await fixture.dispose().catch(error => {
			assert.ok(error instanceof Error);
			assert.equal(error.name, 'AbortError');
		});
	}
});

test('a late caption read cannot commit into a same-ID project activated before the dialog redraws', async () => {
	const fixture = mountCaptionImport();
	try {
		await fixture.open();
		await fixture.choose();
		fixture.switchGeneration();
		await act(async () => {
			fixture.release();
			await fixture.settle();
		});
		assert.deepEqual(fixture.project.videoCaptionTracks, []);
	} finally {
		fixture.release();
		await fixture.dispose();
	}
});
