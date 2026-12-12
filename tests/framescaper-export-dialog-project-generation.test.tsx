/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { ExportDialog } from '../src/common/editor/ui/inspector/ExportDialog.jsx';
import { EditorProjectGeneration } from '../src/common/editor/controller/shared/lifecycle.ts';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';
import { deferred } from './helpers/async-test-control.ts';
import { installReactTestDom, reactProps, type ReactTestElement } from './helpers/react-test-dom.ts';
import { elementByTag } from './helpers/audio-editor-export-dialog-fixture.ts';

async function mountDialog(start: (request: Readonly<Record<string, unknown>>) => Promise<void>) {
	const dom = installReactTestDom();
	const globals = globalThis as typeof globalThis & { React?: typeof React; IS_REACT_ACT_ENVIRONMENT?: boolean };
	const priorReact = globals.React, priorAct = globals.IS_REACT_ACT_ENVIRONMENT;
	globals.React = React; globals.IS_REACT_ACT_ENVIRONMENT = true;
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.container as unknown as Element);
	let project = createFramescaperProject(PROFILE, framescaperV20Options());
	const generation = new EditorProjectGeneration();
	generation.activate(project.id);
	const snapshot = () => ({ project, locale: 'en', ready: true, exporting: false,
		export: { progress: 0, output: null }, missingSourceIds: [] });
	const controller = { getSnapshot: snapshot, captureProjectGeneration: (id: string) => generation.capture(id),
		subscribeTelemetry: () => () => undefined, getTelemetrySnapshot: () => ({ exportProgress: 0 }),
		actions: { export: { start, cancel() {}, previewDeliveryCanvas() {}, presets: { list: () => [] } } } };
	const render = () => act(async () => root.render(<ExportDialog isOpen controller={controller} snapshot={snapshot()}
		copy={ENGLISH_COPY} productId="framescaper" fileService={{ isDesktop: false }} onClose={() => undefined} />));
	const click = (node: ReactTestElement) => act(async () => { reactProps(node).onClick({}); });
	const chooseVideo = async () => {
		await click(elementByTag(dom.one('[data-export-field="format"]'), 'button'));
		const option = (document.body as unknown as ReactTestElement).querySelectorAll('[role="option"]')
			.find(row => row.textContent === ENGLISH_COPY.videoExportWebm);
		assert.ok(option);
		await click(option);
	};
	const close = async () => {
		try { await act(async () => root.unmount()); }
		finally { globals.React = priorReact; globals.IS_REACT_ACT_ENVIRONMENT = priorAct; dom.restore(); }
	};
	try { await render(); await chooseVideo(); }
	catch (error) { await close(); throw error; }
	return {
		startButton: () => elementByTag(dom.one('[data-export-action="start"]'), 'button'), click, render, chooseVideo, close,
		activateAgain: () => { project = structuredClone(project); generation.activate(project.id); },
	};
}

test('a held video export submission does not block the same project reopened from disk', async () => {
	const held = deferred<void>();
	const formats: unknown[] = [];
	const dialog = await mountDialog(async request => {
		formats.push(request.format);
		if (formats.length === 1) await held.promise;
	});
	try {
		await dialog.click(dialog.startButton());
		assert.deepEqual(formats, ['video-webm']);
		dialog.activateAgain();
		await dialog.render();
		const props = reactProps(dialog.startButton()) as unknown as { disabled: boolean };
		assert.equal(props.disabled, false, 'the current export dialog may start before the old submission returns');
		await dialog.chooseVideo();
		await dialog.click(dialog.startButton());
		assert.deepEqual(formats, ['video-webm', 'video-webm']);
	} finally { await act(async () => { held.resolve(); }); await dialog.close(); }
});

test('a retired video export button cannot start with its old settings before the replacement redraws', async () => {
	let starts = 0;
	const dialog = await mountDialog(async () => { starts++; });
	try {
		const retired = dialog.startButton();
		dialog.activateAgain();
		await dialog.click(retired);
		assert.equal(starts, 0);
		await dialog.render();
		await dialog.chooseVideo();
		await dialog.click(dialog.startButton());
		assert.equal(starts, 1);
	} finally { await dialog.close(); }
});
