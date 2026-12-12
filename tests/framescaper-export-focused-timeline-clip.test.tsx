/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { createFramescaperAudioEditorController } from '../src/framescaper/editor-controller.ts';
import { createFramescaperEditorProjectEnvironment } from '../src/framescaper/editor-project-environment.ts';
import { ExportDialog } from '../src/common/editor/ui/inspector/ExportDialog.jsx';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';
import { encodeWav } from '../src/common/editor/wav.js';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { MockAudioContext } from './helpers/mock-audio-context.js';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';

test('Current selection exports the focused clip after a normal timeline import', async context => {
	const priorAudioContext = globalThis.AudioContext;
	globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;
	context.after(() => { globalThis.AudioContext = priorAudioContext; });
	const environment = await createFramescaperEditorProjectEnvironment({ storeOptions: {
		indexedDB: createInstrumentedIndexedDB() as unknown as IDBFactory, preferOpfs: false,
	} });
	const controller = createFramescaperAudioEditorController(environment);
	context.after(async () => { await controller.dispose(); await environment.close(); });
	await controller.ready;
	const input = Uint8Array.from(encodeWav([new Float32Array(2_400).fill(.25)], { sampleRate: 48_000 }));
	await controller.actions.project.importFiles([new File([input], 'Insert.wav')], {
		destination: 'timeline', timelineStartFrame: 4_800,
	});
	const snapshot = controller.getSnapshot();
	const clip = controller.project?.clips[0];
	assert.ok(clip);
	assert.equal(snapshot.selectedClipId, clip.id, 'the inserted clip is visibly focused');
	assert.equal(controller.project?.selection.startFrame, controller.project?.selection.endFrame);
	assert.deepEqual(controller.project?.selection.clipIds, []);

	const dom = installReactTestDom();
	const previousReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
	const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
	Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
	Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
	Object.assign(window, { innerHeight: 768, innerWidth: 1024 });
	const root = createRoot(dom.container as unknown as Element);
	const requests: Readonly<Record<string, unknown>>[] = [];
	const dialogController = {
		...controller,
		actions: { ...controller.actions, export: { ...controller.actions.export, start: (request: Readonly<Record<string, unknown>>) => requests.push(request) } },
	};
	try {
		await act(async () => root.render(<ExportDialog isOpen controller={dialogController} snapshot={snapshot}
			copy={ENGLISH_COPY} productId="framescaper" fileService={{ isDesktop: false }}
			onClose={() => undefined} />));
		const trigger = dom.one('[data-export-field="output"]').querySelector('button');
		assert.ok(trigger);
		await act(async () => reactProps(trigger).onClick({}));
		const output = dom.container.ownerDocument.body.querySelectorAll('[role="option"]')
			.find(option => option.textContent === 'Current selection');
		assert.ok(output, 'Current selection should be offered for the focused clip');
		await act(async () => reactProps(output).onClick({}));
		const start = dom.one('[data-export-action="start"]').querySelector('button');
		assert.ok(start);
		await act(async () => reactProps(start).onClick({}));
		assert.deepEqual(requests[0]?.range, { startFrame: 4_800, endFrame: 7_200 });
	} finally {
		await act(async () => root.unmount());
		if (previousReact) Object.defineProperty(globalThis, 'React', previousReact);
		else Reflect.deleteProperty(globalThis, 'React');
		if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
		else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
		dom.restore();
	}
});
