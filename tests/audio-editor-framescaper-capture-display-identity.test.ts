/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFramescaperCaptureDesktopPortV1 } from '../desktop/framescaper-capture-desktop-port.ts';
import { createBrowserFramescaperCaptureSourcePort } from '../src/common/editor/controller/capture/internal/browser/framescaper-browser-capture-source.ts';
import { createFramescaperCaptureDeviceAdapter } from '../src/common/editor/controller/capture/internal/framescaper-capture-device-adapter.ts';
import { workspaceErrorMessage } from '../src/common/editor/ui/workspace/workspace-error-presentation.ts';
import { FRAMESCAPER_CAPTURE_COPY_BY_LOCALE } from '../src/common/i18n/framescaper-capture-copy.js';
import { loadTranslationCatalog } from '../src/common/i18n/translation-catalog.js';
import { serviceHarness } from './helpers/framescaper-capture-session-service-fixture.ts';

test('changing microphone preserves the display preview until a refreshed window is explicitly selected', async (context) => {
	const owner = Object.freeze({});
	let listed = 0;
	let nextId = 0;
	const native = createFramescaperCaptureDesktopPortV1({
		productId: 'framescaper', platform: 'win32', systemVersion: '11.0.0',
		now: () => 1_000,
		createOpaqueId: () => (++nextId).toString(16).padStart(32, '0'),
		listDesktopSources: async () => [{ id: `window:${++listed}:0`, name: 'Untitled' }],
	});
	const { desktop } = createFramescaperCaptureDeviceAdapter({
		sourcePort: createBrowserFramescaperCaptureSourcePort({ consumeUserAction: () => true }),
		createRecorder() { throw new Error('No recorder is expected during preview.'); },
		desktopBridge: {
			async status() { return native.status(); },
			listSources: (generation) => native.listSources(owner, generation),
			async grant(request) { return native.grant(owner, request); },
			async teardown(generation) { return native.teardown(owner, generation); },
		},
	});
	assert.ok(desktop);
	await desktop.status();
	const f = serviceHarness({ displaySelection: desktop.port,
		devices: [{ kind: 'microphone', id: 'microphone-two', label: 'Microphone 2' }],
	});
	context.after(async () => { await f.service.dispose(); await desktop.dispose(); native.dispose(); });
	await f.service.initialize();
	await f.service.actions.listDisplaySources();
	const original = f.service.snapshot.displaySources[0];
	assert.ok(original);
	f.service.actions.selectDisplaySource(original.token);
	await f.service.actions.requestPreview(['display', 'microphone']);
	const originalDevices = f.service.snapshot.selectedDeviceIds;
	const consume = () => native.consumeDisplayGrant(owner, { userGesture: true, videoRequested: true, audioRequested: false });
	assert.equal(consume()?.video.id, 'window:1:0');

	const englishCopy = FRAMESCAPER_CAPTURE_COPY_BY_LOCALE.en;
	const germanCopy = await loadTranslationCatalog('de', { englishCopy });
	assert.ok(germanCopy);
	const errorCopy = { genericError: '{message}', unknownError: 'Unknown error' };
	await assert.rejects(f.service.actions.selectDevice('microphone', 'microphone-two'), (error: unknown) => {
		assert.equal(workspaceErrorMessage(error, { ...englishCopy, ...errorCopy }), 'Choose a screen or window.');
		assert.equal(workspaceErrorMessage(error, { ...germanCopy, ...errorCopy }), 'Wähle einen Bildschirm oder ein Fenster.');
		return true;
	});
	assert.equal(consume(), null);
	assert.equal(f.service.snapshot.phase, 'previewing');
	assert.deepEqual(f.service.snapshot.selectedDeviceIds, originalDevices);
	assert.deepEqual(f.events.filter((event) => event.startsWith('preview:')), ['preview:1']);
	const replacement = f.service.snapshot.displaySources[0];
	assert.ok(replacement);
	assert.equal(replacement.name, original.name);
	assert.notEqual(replacement.token, original.token);
	assert.equal(f.service.snapshot.selectedDisplaySourceToken, null);

	f.service.actions.selectDisplaySource(replacement.token);
	await f.service.actions.selectDevice('microphone', 'microphone-two');
	assert.equal(consume()?.video.id, 'window:2:0');
	assert.equal(f.service.snapshot.selectedDeviceIds.microphone, 'microphone-two');
});
