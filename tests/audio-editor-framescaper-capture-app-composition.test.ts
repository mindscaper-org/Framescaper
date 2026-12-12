/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	createFramescaperCaptureAppComposition,
	createFramescaperCapturePublicationIdFactory,
	createFramescaperCaptureVideoProbe,
} from '../src/common/editor/controller/capture/framescaper-capture-app-composition.ts';
import { createFramescaperCaptureDurableSessionCoordinator } from '../src/common/editor/controller/capture/internal/framescaper-capture-durable-session.ts';
import { createFramescaperProjectStore } from '../src/framescaper/editor-project-store.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { deferred } from './helpers/async-test-control.ts';
import { createFixture, encodedOnlySessionRequest, encodedPacket, rawOnlySessionRequest, rawPacket, restartedCoordinator } from './helpers/framescaper-capture-creation-recovery-fixture.ts';
import { captureStore, incompleteCaptureStore } from './helpers/framescaper-capture-composition-store-fixture.ts';
import { testStartAdmission, webVcrBridge } from './helpers/framescaper-capture-composition-web-vcr-fixture.ts';

const SHA = 'ab'.repeat(32);

test('the complete Framescaper standalone runtime initializes without opening media', async () => {
	const harness = compositionHarness();
	await harness.value.initialize();

	assert.equal(harness.value.snapshot.availability.status, 'available');
	assert.equal(harness.mediaOpens, 0);
	assert.equal(harness.manifestLists, 1, 'startup checks only the open project recovery inventory');
});

test('Framescaper v1 initializes the same capture runtime on web and desktop', async () => {
	for (const changes of [{}, { desktop: true }]) {
		const harness = compositionHarness(changes);
		await harness.value.initialize();
		assert.equal(harness.value.snapshot.availability.status, 'available');
		assert.equal(harness.mediaOpens, 0);
		await harness.value.dispose();
	}
});

test('product, embedding, encoder, durability, and probe gaps fail closed', async () => {
	for (const [name, changes, reason] of [
		['Soundscaper', { productId: 'soundscaper' }, 'unsupported-platform'],
		['embedded web', { embedded: true }, 'embedded-route'],
		['video encoder', { MediaRecorder: null }, 'video-encoder-unavailable'],
		['audio packet source', {
			MediaStreamTrackProcessor: null, AudioWorkletNode: null,
		}, 'audio-packet-source-unavailable'],
		['durability', { store: null }, 'durable-storage-unavailable'],
		['incomplete append-intent repositories', {
			store: incompleteCaptureStore(),
		}, 'durable-storage-unavailable'],
		['cross-context spool locking', {
			captureSpoolLockAvailable: () => false,
		}, 'durable-storage-unavailable'],
		['video probe', { videoProbe: null }, 'media-probe-unavailable'],
		['foreign project family', { schemaFamily: 'soundscaper' }, 'unsupported-platform'],
	] as const) {
		const harness = compositionHarness(changes);
		await harness.value.initialize();
		assert.deepEqual(harness.value.snapshot.availability, {
			status: 'unavailable', reason, detail: null,
		}, name);
		await assert.rejects(
			harness.value.actions.requestPreview(['camera']),
			/not available/iu,
		);
		assert.equal(harness.mediaOpens, 0, name);
	}
});

test('desktop source selection preserves explicit opaque generation and tears it down with the lease', async () => {
	const harness = compositionHarness({ embedded: true, desktop: true });
	await harness.value.initialize();
	assert.equal(harness.value.snapshot.availability.status, 'available');
	assert.equal(harness.value.snapshot.displaySelectionMode, 'source-list');

	await harness.value.actions.listDisplaySources();
	assert.deepEqual(harness.value.snapshot.displaySources, [
		{ token: 'a'.repeat(32), name: 'Screen 1', kind: 'screen' },
	]);
	harness.value.actions.selectDisplaySource('a'.repeat(32));
	await harness.value.actions.requestPreview(['display']);
	assert.equal(harness.mediaOpens, 1);
	assert.deepEqual(harness.desktopEvents, [
		'status', 'list:1', `grant:1:${'a'.repeat(32)}:display+system-audio`,
	]);
	await harness.value.actions.release();
	assert.deepEqual(harness.desktopEvents, [
		'status', 'list:1', `grant:1:${'a'.repeat(32)}:display+system-audio`, 'teardown:1',
	]);
});

test('desktop display grants stay video-only when loopback is unavailable', async () => {
	const events: string[] = [];
	const harness = compositionHarness({
		embedded: true,
		desktop: true,
		desktopBridge: desktopBridge(events, 'none'),
	});
	await harness.value.initialize();
	await harness.value.actions.listDisplaySources();
	harness.value.actions.selectDisplaySource('a'.repeat(32));
	await harness.value.actions.requestPreview(['display']);

	assert.deepEqual(events, [
		'status', 'list:1', `grant:1:${'a'.repeat(32)}:display`,
	]);
	await harness.value.dispose();
});

test('Web VCR page audio remains available without desktop OS loopback', async () => {
	const desktopEvents: string[] = [];
	const webEvents: string[] = [];
	const displayVideoRequests: unknown[] = [];
	const video = track('video');
	const audio = cloneableAudioTrack();
	const restoreAudioContext = installPreviewAudioContext();
	const harness = compositionHarness({
		embedded: true,
		desktop: true,
		desktopBridge: desktopBridge(desktopEvents, 'none'),
		webVcrBridge: webVcrBridge(webEvents),
		webVcrEnabled: true,
		startAdmission: testStartAdmission(),
		MediaStreamTrackGenerator: class {},
		VideoFrame: class {},
		mediaDevices: {
			async getUserMedia() { return stream([]); },
			async getDisplayMedia(constraints: Readonly<Record<string, unknown>>) {
				displayVideoRequests.push(constraints.video);
				return stream([video, audio]);
			},
			async enumerateDevices() { return []; },
		},
		getAudioContext: () => monitorAudioContext(),
	});
	try {
		await harness.value.initialize();
		assert.equal(harness.value.webVcrSnapshot.capability.status, 'available');
		assert.ok(harness.value.snapshot.availability.status === 'available'
			&& !harness.value.snapshot.availability.sourceRoles.includes('system-audio'));

		await harness.value.webVcrActions.activate();
		assert.ok(harness.value.snapshot.availability.status === 'available'
			&& harness.value.snapshot.availability.sourceRoles.includes('system-audio'));
		assert.deepEqual(harness.value.snapshot.sources.map(({ role }) => role), [
			'display', 'system-audio',
		]);
		assert.deepEqual(desktopEvents, ['status']);
		assert.deepEqual(webEvents.slice(0, 3), [
			'handshake', 'open:1080p', `prepare:${'c'.repeat(32)}:1`,
		]);
		await harness.value.webVcrActions.setResolution('720p');
		assert.deepEqual(displayVideoRequests, [
			{ width: { ideal: 1_920, max: 1_920 }, height: { ideal: 1_080, max: 1_080 } },
			{ width: { ideal: 1_280, max: 1_280 }, height: { ideal: 720, max: 720 } },
		]);
		await harness.value.webVcrActions.close();
		assert.ok(harness.value.snapshot.availability.status === 'available'
			&& !harness.value.snapshot.availability.sourceRoles.includes('system-audio'));
	} finally {
		await harness.value.dispose();
		restoreAudioContext();
	}
});

test('composition disposal during recovery origin startup skips Web VCR handshake', async () => {
	const fixture = createFixture();
	const capture = await restartedCoordinator(fixture).create(encodedOnlySessionRequest());
	await capture.append(encodedPacket());
	await capture.seal();
	const originStarted = deferred<void>();
	const originFinished = deferred<void>();
	const webEvents: string[] = [];
	const harness = compositionHarness({
		store: { ...captureStore(() => {}), framescaperCaptureManifestRepository: fixture.manifests,
			encodedCaptureSpoolRepository: fixture.encodedSpools, rawPcmSpoolRepository: fixture.rawPcmSpools,
		},
		recoveryProjectIds: () => [capture.manifest.projectFence.projectId],
		async prepareRecoveryOrigin() { originStarted.resolve(); await originFinished.promise; },
		webVcrBridge: webVcrBridge(webEvents), webVcrEnabled: true, startAdmission: testStartAdmission(),
		MediaStreamTrackGenerator: class {}, VideoFrame: class {},
	});
	const initialization = harness.value.initialize();
	await originStarted.promise;
	const disposal = harness.value.dispose();
	originFinished.resolve();
	await Promise.all([initialization, disposal]);

	assert.deepEqual(webEvents, []);
	assert.equal(harness.value.snapshot.phase, 'inactive');
	assert.ok(await fixture.manifests.load(capture.manifest.projectFence.projectId, capture.manifest.sessionId));
});

test('recovery of a committed take retires storage even when the original project revision is unavailable', async context => {
	const store = createFramescaperProjectStore(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, { indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.clear(); await store.close(); });
	const manifests = store.framescaperCaptureManifestRepository;
	const encodedSpools = store.encodedCaptureSpoolRepository;
	const rawPcmSpools = store.rawPcmSpoolRepository;
	assert.ok(manifests && encodedSpools && rawPcmSpools);
	const coordinator = createFramescaperCaptureDurableSessionCoordinator({ manifests, encodedSpools, rawPcmSpools });
	const take = await coordinator.create(rawOnlySessionRequest());
	await take.append(rawPacket());
	await take.seal();
	const { sessionId, projectFence: { projectId } } = take.manifest;
	const lost = new Error('The committed capture manifest acknowledgement was lost.');
	const replace = manifests.replace.bind(manifests);
	context.mock.method(manifests, 'replace', async (...args: Parameters<typeof replace>) => {
		const written = await replace(...args);
		if (written.state === 'committed') throw lost;
		return written;
	});
	let contextRequests = 0;
	let projectWrites = 0;
	const harness = compositionHarness({
		store, recoveryProjectIds: () => [projectId],
		capturePublicationContext() {
			if (++contextRequests > 1) throw new Error('Framescaper capture origin base revision is unavailable.');
			return { recordStartFrame: 96_000, projectSampleRate: 48_000,
				sequence: { id: 'sequence-capture', rate: { num: 30, den: 1 } }, trackInsertionIndex: 0 };
		},
		projectPublication: {
			assertProjectFence() {}, commitAtomic() { projectWrites++; return { status: 'committed' as const }; },
		},
	});
	try {
		await harness.value.initialize();
		assert.equal(harness.value.snapshot.phase, 'recovery');
		await assert.rejects(harness.value.actions.recover(), (error: unknown) => error instanceof Error && error.cause === lost);
		assert.equal((await manifests.load(projectId, sessionId))?.state, 'committed');
		assert.equal(harness.value.snapshot.phase, 'recovery');
		assert.equal(projectWrites, 1);
		await harness.value.actions.recover();
		assert.equal(contextRequests, 1);
		assert.equal(projectWrites, 1);
		assert.equal(await manifests.load(projectId, sessionId), null);
		assert.equal(await rawPcmSpools.load(projectId, 'microphone-spool'), null);
		assert.equal(harness.value.snapshot.phase, 'inactive');
	} finally { await harness.value.dispose(); }
});

test('composition disposal before queued startup avoids a runtime failure report', async () => {
	const warnings: unknown[] = [];
	const webEvents: string[] = [];
	const harness = compositionHarness({
		onWarning: (error: unknown) => { warnings.push(error); },
		webVcrBridge: webVcrBridge(webEvents), webVcrEnabled: true, startAdmission: testStartAdmission(),
		MediaStreamTrackGenerator: class {}, VideoFrame: class {},
	});
	const initialization = harness.value.initialize();
	await Promise.all([initialization, harness.value.dispose()]);

	assert.deepEqual(warnings, []);
	assert.deepEqual(webEvents, []);
	assert.equal(harness.manifestLists, 0);
	assert.equal(harness.value.snapshot.availability.status, 'checking');
});

test('an unavailable Web VCR handshake never augments ordinary source roles', async () => {
	const events: string[] = [];
	const available = webVcrBridge(events);
	const harness = compositionHarness({
		embedded: true,
		desktop: true,
		desktopBridge: desktopBridge([], 'none'),
		webVcrEnabled: true,
		startAdmission: testStartAdmission(),
		webVcrBridge: {
			...available,
			async handshake() {
				events.push('handshake');
				return { version: 1 as const, capability: {
					status: 'unavailable' as const, reason: 'unsupported-platform' as const, detail: null,
				}, captureGrantTtlMs: 15_000 };
			},
		},
		MediaStreamTrackGenerator: class {},
		VideoFrame: class {},
	});
	await harness.value.initialize();
	assert.equal(harness.value.webVcrSnapshot.capability.status, 'unavailable');
	assert.ok(harness.value.snapshot.availability.status === 'available'
		&& !harness.value.snapshot.availability.sourceRoles.includes('system-audio'));
	await assert.rejects(() => harness.value.webVcrActions.activate(), /unavailable/iu);
	await harness.value.dispose();
});

test('an enabled Web VCR composition rejects a missing app start-admission authority', () => {
	assert.throws(() => compositionHarness({ webVcrEnabled: true }), /requires exact app capture start admission/iu);
});

test('a dormant Web VCR preload does not expose desktop loopback to device capture', async () => {
	const desktopEvents: string[] = [];
	const webEvents: string[] = [];
	const harness = compositionHarness({
		embedded: true,
		desktop: true,
		desktopBridge: desktopBridge(desktopEvents, 'none'),
		webVcrBridge: webVcrBridge(webEvents),
		webVcrEnabled: false,
		MediaStreamTrackGenerator: class {},
		VideoFrame: class {},
	});
	await harness.value.initialize();
	assert.deepEqual(harness.value.webVcrSnapshot.capability, {
		status: 'unavailable', reason: 'roadmap-gate',
	});
	assert.ok(harness.value.snapshot.availability.status === 'available'
		&& !harness.value.snapshot.availability.sourceRoles.includes('system-audio'));
	assert.deepEqual(desktopEvents, ['status']);
	assert.deepEqual(webEvents, []);
	await harness.value.dispose();
});

test('initialization corruption fails capture closed without rejecting editor readiness', async () => {
	const warnings: unknown[] = [];
	const harness = compositionHarness({
		store: captureStore(() => { throw new Error('manifest index corrupt'); }),
		onWarning: (error: unknown) => { warnings.push(error); },
	});

	await harness.value.initialize();
	assert.deepEqual(harness.value.snapshot.availability, {
		status: 'unavailable', reason: 'runtime-error', detail: 'manifest index corrupt',
	});
	assert.equal(warnings.length, 1);
	await assert.rejects(harness.value.actions.requestPreview(['camera']), /disposed/iu);
});

test('composition disposal releases a desktop grant exactly once', async () => {
	const harness = compositionHarness({ embedded: true, desktop: true });
	await harness.value.initialize();
	await harness.value.actions.listDisplaySources();
	harness.value.actions.selectDisplaySource('a'.repeat(32));
	await harness.value.actions.requestPreview(['display']);

	await harness.value.dispose();
	assert.equal(harness.desktopEvents.filter((event) => event === 'teardown:1').length, 1);
	await assert.rejects(harness.value.actions.requestPreview(['display']), /disposed/iu);
});

test('publication IDs are deterministic per session, prefix, and call order', () => {
	const first = createFramescaperCapturePublicationIdFactory('session-a');
	const second = createFramescaperCapturePublicationIdFactory('session-a');
	const different = createFramescaperCapturePublicationIdFactory('session-b');
	const expected = [first('capture-track'), first('capture-clip'), first('capture-track')];

	assert.deepEqual(expected, [
		second('capture-track'), second('capture-clip'), second('capture-track'),
	]);
	assert.notEqual(expected[0], different('capture-track'));
	assert.equal(new Set(expected).size, expected.length);
	assert.ok(expected.every((value) => value.length <= 160));
});

test('the canonical probe adapter requires exact timing and reported coded geometry', async () => {
	const adapter = createFramescaperCaptureVideoProbe({
		helperTimingProbe: {
			id: 'qualified-probe',
			async probe() {
				return {
					timescale: 30, presentationTicks: [0n, 1n], finalFrameDurationTicks: 1n,
					nominalRate: { num: 30, den: 1 },
					characteristics: characteristics(1_920, 1_080),
				};
			},
		},
	});
	assert.ok(adapter);
	const result = await adapter(new Blob([new Uint8Array([1])]), {
		manifest: {} as never, stream: {} as never, signal: null,
	});
	assert.equal(result.backend, 'qualified-probe');
	assert.equal(result.width, 1_920);
	assert.equal(result.height, 1_080);

	const incomplete = createFramescaperCaptureVideoProbe({
		helperTimingProbe: {
			id: 'incomplete-probe',
			async probe() {
				return {
					timescale: 30, presentationTicks: [0n], finalFrameDurationTicks: 1n,
					nominalRate: { num: 30, den: 1 },
				};
			},
		},
	});
	assert.ok(incomplete);
	await assert.rejects(async () => incomplete(new Blob([new Uint8Array([1])]), {
		manifest: {} as never, stream: {} as never, signal: null,
	}), /coded geometry/iu);
});

function compositionHarness(changes: Readonly<Record<string, unknown>> = {}) {
	let mediaOpens = 0;
	let manifestLists = 0;
	const desktopEvents: string[] = [];
	const videoTrack = track('video');
	const emptyStream = stream([]);
	const videoStream = stream([videoTrack]);
	const store = captureStore(() => { manifestLists += 1; });
	const options = {
		productId: 'framescaper', schemaFamily: 'framescaper', schemaVersion: 1, embedded: false,
		store,
		mediaDevices: {
			async getUserMedia() { mediaOpens += 1; return emptyStream; },
			async getDisplayMedia() { mediaOpens += 1; return videoStream; },
			async enumerateDevices() { return []; },
		},
		createStream: (tracks: readonly ReturnType<typeof track>[]) => stream(tracks),
		MediaRecorder: FakeMediaRecorder,
		MediaStreamTrackProcessor: class {},
		getAudioContext: () => ({ sampleRate: 48_000 }),
		videoProbe: async () => ({
			backend: 'test', nominalRate: { num: 30, den: 1 },
			timing: { timescale: 30, presentationTicks: [0n], finalFrameDurationTicks: 1n },
			width: 1_920, height: 1_080, characteristics: characteristics(1_920, 1_080),
		}),
		projectPublication: {
			async assertProjectFence() {},
			async commitAtomic() { return { status: 'committed' as const }; },
		},
		captureOrigin: () => ({
			projectFence: { schemaFamily: 'framescaper' as const, schemaVersion: 1 as const, projectId: 'project-a', baseRevision: 4, baseSha256: SHA },
			origin: { sequenceId: 'sequence-a', playheadMicroseconds: 0, destination: 'both' as const },
		}),
		capturePublicationContext: () => ({
			recordStartFrame: 0, projectSampleRate: 48_000,
			sequence: { id: 'sequence-a', rate: { num: 30, den: 1 } }, trackInsertionIndex: 0,
		}),
		createId: (prefix: string) => `${prefix}-id`,
		...(changes.desktop ? { desktopBridge: desktopBridge(desktopEvents) } : {}),
		...changes,
	};
	delete (options as Record<string, unknown>).desktop;
	const value = createFramescaperCaptureAppComposition(options as never);
	return {
		value, desktopEvents,
		get mediaOpens() { return mediaOpens; },
		get manifestLists() { return manifestLists; },
	};
}

function desktopBridge(events: string[], systemAudio: 'windows-loopback' | 'none' = 'windows-loopback') {
	return {
		async status() {
			events.push('status');
			return {
				version: 1 as const, available: true, unavailableReason: null,
				selectionMode: 'source-list' as const, systemAudio,
				sourceLimit: 64, sourceListTtlMs: 300_000, grantTtlMs: 15_000,
			};
		},
		async listSources(generation: number) {
			events.push(`list:${String(generation)}`);
			return {
				generation, selectionMode: 'source-list' as const, expiresAtMs: 300_000,
				sources: [{ token: 'a'.repeat(32), name: 'Screen 1', kind: 'screen' as const }],
			};
		},
		async grant(request: Readonly<{ generation: number; sourceToken: string | null; roles: readonly string[] }>) {
			events.push(`grant:${String(request.generation)}:${request.sourceToken ?? 'picker'}:${request.roles.join('+')}`);
			return { grantId: 'b'.repeat(32), generation: request.generation, expiresAtMs: 15_000, roles: request.roles };
		},
		async teardown(generation: number) { events.push(`teardown:${String(generation)}`); return true; },
	};
}

function cloneableAudioTrack() {
	return { ...track('audio'), clone: () => track('audio') };
}

function monitorAudioContext() {
	const node = () => ({ connect() {}, disconnect() {} });
	return {
		sampleRate: 48_000, state: 'running', destination: {},
		createMediaStreamSource: node,
		createGain: () => ({ ...node(), gain: { value: 1 } }),
	};
}

function installPreviewAudioContext(): () => void {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
	class PreviewAudioContext {
		readonly state = 'running';
		createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
		createAnalyser() {
			return {
				fftSize: 0, frequencyBinCount: 1,
				getFloatTimeDomainData() {}, disconnect() {},
			};
		}
		async close() {}
	}
	Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: PreviewAudioContext });
	return () => {
		if (descriptor) Object.defineProperty(globalThis, 'AudioContext', descriptor);
		else Reflect.deleteProperty(globalThis, 'AudioContext');
	};
}

function characteristics(width: number, height: number) {
	return {
		backend: 'test', codedWidth: width, codedHeight: height, rotationDegrees: 0,
		pixelAspectRatio: { num: 1, den: 1 }, fieldOrder: 'progressive', hasAlpha: false,
		videoCodec: 'vp8', colour: { primaries: null, transfer: null, matrix: null, range: null },
		audioStreams: null, extractedAudioStreamIndex: null, startTimecode: null,
	};
}

function track(kind: string) {
	return { kind, stop() {}, getSettings: () => ({ width: 1_920, height: 1_080 }), getCapabilities: () => ({}) };
}

function stream(tracks: readonly ReturnType<typeof track>[]) {
	return {
		getTracks: () => tracks,
		getAudioTracks: () => tracks.filter(({ kind }) => kind === 'audio'),
		getVideoTracks: () => tracks.filter(({ kind }) => kind === 'video'),
	};
}

class FakeMediaRecorder {
	static isTypeSupported(value: string) { return value === 'video/webm'; }
	readonly mimeType = 'video/webm';
	readonly state = 'inactive';
	ondataavailable = null;
	onerror = null;
	onstop = null;
	start() {}
	pause() {}
	resume() {}
	requestData() {}
	stop() {}
}
