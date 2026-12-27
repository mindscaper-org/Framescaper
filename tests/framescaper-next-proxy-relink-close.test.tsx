/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import FramescaperVideoProxyDialog from '../src/common/editor/ui/dialogs/FramescaperVideoProxyDialog.tsx';
import { createFramescaperProject, type FramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { createVideoSource, createVideoClip } from '../src/common/editor/project-media-factory.ts';
import { bindFramescaperVideoProxyActionRuntime, registerFramescaperVideoProxyActionRuntime, type FramescaperVideoProxyActionRuntime } from '../src/common/editor/framescaper-video-proxy-action-runtime-registry.ts';
import { deferred } from './helpers/async-test-control.ts';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';

const LOCATOR = Object.freeze({ locatorId: 'a'.repeat(64), locatorRevision: 'b'.repeat(64) });
const CHOICE = Object.freeze({ ...LOCATOR, file: new File(['video'], 'Selected.webm') });

type RelinkOriginal = FramescaperVideoProxyActionRuntime['relinkOriginal'];

async function withProxyDialog(
	exercise: (fixture: {
		click(label: string): Promise<void>;
		close(): Promise<void>;
		reactivate(): void;
		editProject(edit: (project: FramescaperProject) => FramescaperProject): void;
		lockProject(render: boolean): Promise<void>;
		isDisabled(label: string): boolean;
		waitForOperation(): Promise<void>;
		readonly released: readonly unknown[];
		readonly relinks: readonly string[];
	}) => Promise<void>,
	{ choose = async () => CHOICE, relink = async () => 'relinked' }: {
		choose?: (signal: AbortSignal | undefined) => Promise<typeof CHOICE | null>;
		relink?: RelinkOriginal;
	} = {},
) {
	const dom = installReactTestDom();
	const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previous = globals.IS_REACT_ACT_ENVIRONMENT; globals.IS_REACT_ACT_ENVIRONMENT = true;
	const root = createRoot(dom.container as unknown as Element);
	const source = createVideoSource({ id: 'camera', name: 'Camera.webm', storageKey: 'camera', sourceFrameCount: 30,
		sampleFrameCount: 48_000, width: 320, height: 180, frameRate: { num: 30, den: 1 }, contentSha256: 'ab'.repeat(32) });
	const project = createFramescaperProject(PROFILE, { sources: [source],
		projectBin: { clips: [createVideoClip({ id: 'bin', sourceId: source.id, durationFrames: 48_000 })] } });
	let generation = 1;
	let currentProject = project;
	let readOnly = false;
	const controller = {
		get project() { return currentProject; },
		captureProjectGeneration: () => ({ projectId: currentProject.id, generation }),
		getSnapshot: () => ({ project: currentProject, readOnly }),
	};
	const relinks: string[] = [];
	const released: unknown[] = [];
	bindFramescaperVideoProxyActionRuntime(controller, registerFramescaperVideoProxyActionRuntime({
		mode: () => 'auto', previewTrust: () => 'unavailable', pressure: () => null,
		async setMode() {}, async reportPreviewPressure() {}, async generate() {}, async attachExisting() {}, async detach() {}, async regenerate() {},
		async relinkOriginal(sourceId, candidate, options) {
			relinks.push(candidate.file.name);
			return await relink(sourceId, candidate, options);
		},
	}));
	let mounted = true;
	let operation: Promise<unknown> = Promise.resolve();
	const close = async () => {
		if (mounted) await act(async () => root.unmount());
		mounted = false;
	};
	const fileService = {
		linkedVideoOriginalsAvailable: true,
		async releaseLinkedVideoOriginal(locator: unknown) { released.push(locator); return true; },
		chooseLinkedVideoOriginal: (request?: Readonly<{ signal?: AbortSignal }>) => choose(request?.signal),
	};
	const run = (work: () => unknown) => { operation = Promise.resolve(work()); return operation; };
	const render = () => act(async () => { root.render(<FramescaperVideoProxyDialog controller={controller} snapshot={controller.getSnapshot()}
		editingBlocked={false} copy={{}} fileService={fileService} run={run} onClose={() => undefined} />); });
	const buttonWithLabel = (label: string) => {
		const button = dom.container.querySelectorAll('button').find(node => node.textContent === label);
		assert.ok(button, `Missing button ${label}`);
		return button;
	};
	try {
		await render();
		await exercise({
			close, released, relinks,
			reactivate() { generation += 1; },
			editProject(edit) { currentProject = edit(currentProject); },
			async lockProject(refresh) { readOnly = true; if (refresh) await render(); },
			isDisabled: label => buttonWithLabel(label).hasAttribute('disabled'),
			async click(label) {
				const button = buttonWithLabel(label);
				await act(async () => { reactProps(button).onClick?.(); });
			},
			async waitForOperation() {
				const pending = operation;
				await act(async () => { await pending.catch(() => undefined); });
				await pending;
			},
		});
	} finally {
		await close();
		dom.restore(); globals.IS_REACT_ACT_ENVIRONMENT = previous;
	}
}

for (const abandoned of [false, true]) test(`a ${abandoned ? 'closed' : 'current'} proxy dialog owns its selected original`, async () => {
	const picker = deferred<typeof CHOICE>();
	const choosing = deferred<AbortSignal | undefined>();
	await withProxyDialog(async ({ click, close, waitForOperation, released, relinks }) => {
		await click('Relink original');
		const capturedSignal = await choosing.promise;
		if (abandoned) await close();
		picker.resolve(CHOICE);
		if (abandoned) await assert.rejects(waitForOperation(), { name: 'AbortError' });
		else await waitForOperation();
		assert.deepEqual(relinks, abandoned ? [] : ['Selected.webm'], 'an abandoned native picker must not start a fresh relink');
		assert.deepEqual(released, abandoned ? [LOCATOR] : []);
		assert.equal(capturedSignal?.aborted, abandoned);
	}, { choose: (signal) => { choosing.resolve(signal); return picker.promise; } });
});

for (const dismiss of ['cancel', 'close'] as const) test(`a proxy relink confirmation releases its locator on ${dismiss}`, async () => {
	await withProxyDialog(async ({ click, close, waitForOperation, released, relinks }) => {
		await click('Relink original');
		await waitForOperation();
		assert.deepEqual(released, []);
		if (dismiss === 'cancel') await click('Cancel');
		else await close();
		await waitForOperation();
		assert.deepEqual(released, [LOCATOR]);
		assert.deepEqual(relinks, ['Selected.webm']);
	}, { relink: async () => 'confirmation-required' });
});

for (const confirmed of [false, true]) for (const transferred of [false, true]) {
	test(`a failed proxy relink ${confirmed ? 'confirmation' : 'selection'} honors the locator handoff (${transferred})`, async () => {
		const failure = new Error('planned relink refusal');
		await withProxyDialog(async ({ click, waitForOperation, released }) => {
			await click('Relink original');
			if (confirmed) {
				await waitForOperation();
				assert.deepEqual(released, []);
				await click('Relink changed original');
			}
			await assert.rejects(waitForOperation(), failure);
			assert.deepEqual(released, transferred ? [] : [LOCATOR]);
		}, { relink: async (_sourceId, _candidate, options) => {
			if (confirmed && !options?.allowChangedContent) return 'confirmation-required';
			if (transferred) options?.onLocatorTransferred?.();
			throw failure;
		} });
	});
}

test('closing a proxy dialog during classification releases the late confirmation', async () => {
	const preflight = deferred<'confirmation-required'>();
	await withProxyDialog(async ({ click, close, waitForOperation, released }) => {
		await click('Relink original');
		await close();
		preflight.resolve('confirmation-required');
		await assert.rejects(waitForOperation(), { name: 'AbortError' });
		assert.deepEqual(released, [LOCATOR]);
	}, { relink: () => preflight.promise });
});

test('a same-ID reactivation prevents approval of an outgoing proxy relink before render', async () => {
	await withProxyDialog(async ({ click, reactivate, waitForOperation, released, relinks }) => {
		await click('Relink original');
		await waitForOperation();
		reactivate();
		await click('Relink changed original');
		await assert.rejects(waitForOperation(), { name: 'AbortError' });
		assert.deepEqual(relinks, ['Selected.webm']);
		assert.deepEqual(released, [LOCATOR]);
	}, { relink: async (_sourceId, _candidate, options) => options?.allowChangedContent ? 'relinked' : 'confirmation-required' });
});

test('a native chooser result cannot enter the proxy runtime after same-ID reactivation', async () => {
	const picker = deferred<typeof CHOICE>();
	await withProxyDialog(async ({ click, reactivate, waitForOperation, released, relinks }) => {
		await click('Relink original');
		reactivate();
		picker.resolve(CHOICE);
		await assert.rejects(waitForOperation(), { name: 'AbortError' });
		assert.deepEqual(relinks, []);
		assert.deepEqual(released, [LOCATOR]);
	}, { choose: () => picker.promise });
});

for (const mutation of ['original replacement', 'Project Bin replacement', 'unrelated edit'] as const) {
	test(`proxy approval checks target ownership after ${mutation}`, async () => {
		await withProxyDialog(async ({ click, editProject, waitForOperation, released, relinks }) => {
			await click('Relink original');
			await waitForOperation();
			editProject(project => ({ ...project, revision: project.revision + 1,
				sources: mutation === 'original replacement' ? project.sources.map(source => ({
					...source, storageKey: 'replacement', contentSha256: 'cd'.repeat(32),
				})) : project.sources,
				projectBin: mutation === 'Project Bin replacement' ? { clips: project.projectBin.clips.map(clip => ({
					...clip, id: 'replacement-clip',
				})) } : project.projectBin,
			}));
			await click('Relink changed original');
			if (mutation === 'unrelated edit') {
				await waitForOperation();
				assert.deepEqual(relinks, ['Selected.webm', 'Selected.webm']);
				assert.deepEqual(released, []);
			} else {
				await assert.rejects(waitForOperation(), { name: 'AbortError' });
				assert.deepEqual(relinks, ['Selected.webm']);
				assert.deepEqual(released, [LOCATOR]);
			}
		}, { relink: async (_sourceId, _candidate, options) => options?.allowChangedContent ? 'relinked' : 'confirmation-required' });
	});
}

test('a read-only proxy project keeps cancel available and disables original approval', async () => {
	await withProxyDialog(async ({ click, lockProject, isDisabled, waitForOperation, released, relinks }) => {
		await click('Relink original');
		await waitForOperation();
		await lockProject(true);
		assert.equal(isDisabled('Relink changed original'), true);
		assert.equal(isDisabled('Cancel'), false);
		await click('Relink changed original');
		assert.deepEqual(relinks, ['Selected.webm']);
		await click('Cancel');
		await waitForOperation();
		assert.deepEqual(released, [LOCATOR]);
	}, { relink: async () => 'confirmation-required' });
});

test('a newly read-only proxy project refuses stale approval before the dialog redraws', async () => {
	await withProxyDialog(async ({ click, lockProject, waitForOperation, released, relinks }) => {
		await click('Relink original');
		await waitForOperation();
		await lockProject(false);
		await click('Relink changed original');
		await assert.rejects(waitForOperation(), { name: 'AbortError' });
		assert.deepEqual(relinks, ['Selected.webm']);
		assert.deepEqual(released, [LOCATOR]);
	}, { relink: async (_sourceId, _candidate, options) => options?.allowChangedContent ? 'relinked' : 'confirmation-required' });
});
