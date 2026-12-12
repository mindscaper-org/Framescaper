/* SPDX-License-Identifier: AGPL-3.0-only */

import { createFramescaperCaptureOriginGuard } from '../../src/common/editor/controller/capture/framescaper-capture-origin-guard.ts';
import {
	createFramescaperCaptureSessionService,
} from '../../src/common/editor/controller/capture/internal/framescaper-capture-session-service.ts';
import type {
	FramescaperCaptureDisplaySelectionPort,
	FramescaperCaptureDurablePort,
	FramescaperCaptureRecorder,
	FramescaperCaptureRecorderRequest,
} from '../../src/common/editor/controller/capture/framescaper-capture-session-types.ts';
import type { CapturePacket, CaptureSourceRole } from '../../src/common/editor/framescaper-capture-domain.ts';

const SHA = 'ab'.repeat(32);

export function serviceHarness(options: Readonly<{
	availability?: Readonly<Record<string, unknown>>;
	recovery?: ReturnType<typeof recoverySession> | null;
	recoveries?: Readonly<Record<string, ReturnType<typeof recoverySession>>>;
	recoveryProjectIds?: readonly string[];
	currentProjectId?: string;
	displaySelection?: FramescaperCaptureDisplaySelectionPort;
	devices?: readonly Readonly<{ id: string; kind: 'camera' | 'microphone'; label: string }>[];
	appendDelayMs?: number;
	prepareGate?: Promise<void>;
	previewGate?: Promise<void>;
	deviceInventoryGate?: Promise<void>;
	leaseDisposeGate?: Promise<void>;
	replacementFailure?: Error;
	authorizationFailure?: Error;
	stopFailure?: Error;
	microphoneStartGate?: Promise<void>;
	cameraTail?: boolean;
	disposeFailure?: Error;
	sealGate?: Promise<void>;
	discardGate?: Promise<void>;
	probeGate?: Promise<void>;
	recoveryGate?: Promise<void>;
	recoveryPreparationGate?: Promise<void>;
	liveFinalizeFailure?: Error;
	finalizeGates?: Readonly<Partial<Record<'live' | 'recovered' | 'import-as-is', Promise<void>>>>;
}> = {}) {
	const events: string[] = [];
	const origin = createFramescaperCaptureOriginGuard();
	const packets = new Map<CaptureSourceRole, (packet: Readonly<CapturePacket>) => Promise<void>>();
	const errors = new Map<CaptureSourceRole, (error: unknown) => void>();
	const tracks = new Map<CaptureSourceRole, EventTarget>();
	let time = 100;
	const durable: FramescaperCaptureDurablePort = {
		async prepare(request) {
			events.push('durable:prepare');
			await options.prepareGate;
			return { ...request, marker: 'durable-session' };
		},
		async append(session) { events.push('durable:append'); time += options.appendDelayMs ?? 0; return session; },
		async recordPauseSpan(session) { events.push('durable:pause'); return session; },
		async seal(session) { events.push('durable:seal'); await options.sealGate; return session; },
		async discard() { events.push('durable:discard'); await options.discardGate; },
		async findRecovery(projectId) {
			events.push('recovery-inventory');
			await options.recoveryGate;
			return options.recoveries?.[projectId] ?? options.recovery ?? null;
		},
	};
	const service = createFramescaperCaptureSessionService({
		enabled: true,
		embedded: false,
		sourcePort: {
			async probe() {
				events.push('probe');
				await options.probeGate;
				return (options.availability ?? {
					status: 'available', sourceRoles: ['camera', 'microphone', 'display', 'system-audio'],
				}) as never;
			},
			async enumerate() {
				if (options.deviceInventoryGate) { events.push('device-inventory'); await options.deviceInventoryGate; }
				return { devices: options.devices ?? [] };
			},
			async openPreview(request) {
				events.push(`preview:${String(request.userActionGeneration)}`);
				if (request.userActionGeneration > 1 && options.replacementFailure) throw options.replacementFailure;
				await options.previewGate;
				return {
					sources: request.roles.map((role) => {
						const track = Object.assign(new EventTarget(), { role, label: `${role} label` });
						tracks.set(role, track);
						return {
							sourceId: `${role}-device`, role, stream: { role }, track,
							settings: role === 'microphone'
								? { sampleRate: 48_000, channelCount: 1 }
								: { width: 1_920, height: 1_080 },
							capabilities: {},
						};
					}),
					async dispose() { events.push('lease:dispose'); await options.leaseDisposeGate; },
				};
			},
		},
		displaySelection: options.displaySelection,
		recoveryProjectIds: options.recoveryProjectIds ? () => options.recoveryProjectIds! : undefined,
		prepareRecoveryOrigin: async (projectId) => {
			events.push(`prepare-recovery:${projectId}`);
			await options.recoveryPreparationGate;
		},
		async completeRuntimeProbe(availability) {
			events.push('runtime-prerequisites');
			return availability;
		},
		authorizeUserAction: (generation) => {
			events.push(`authorize:${String(generation)}`);
			if (options.authorizationFailure) throw options.authorizationFailure;
		},
		releaseUserAction: (generation) => { events.push(`release-user-action:${String(generation)}`); },
		captureOrigin: () => ({
			projectFence: { schemaFamily: 'framescaper' as const, schemaVersion: 1 as const, projectId: options.currentProjectId ?? 'project-a', baseRevision: 4, baseSha256: SHA },
			origin: { sequenceId: 'sequence-a', playheadMicroseconds: 2_000_000, destination: 'both' },
		}),
		originGuard: origin,
		durable,
		async createRecorder(request: FramescaperCaptureRecorderRequest): Promise<FramescaperCaptureRecorder> {
			const role = request.source.role;
			packets.set(role, async (packet) => request.onPacket(packet));
			errors.set(role, request.onError);
			return {
				format: role === 'camera' || role === 'display'
					? { kind: 'encoded-media', mimeType: 'video/webm' }
					: { kind: 'raw-pcm', sampleRate: 48_000, channelCount: 1, chunkFrames: 480 },
				start() {
					events.push(`recorder:start:${role}`);
					if (role === 'microphone') return options.microphoneStartGate;
				},
				pause() { events.push(`recorder:pause:${role}`); return true; },
				resume() { events.push(`recorder:resume:${role}`); return true; },
				async stop() {
					events.push(`recorder:stop:${role}`);
					if (role === 'camera' && options.stopFailure) throw options.stopFailure;
					if (role === 'camera' && options.cameraTail) {
						await request.onPacket({
							kind: 'encoded-video', sessionId: request.sessionId, streamId: request.streamId, role,
							sequence: 0, presentationTimeUs: 0, durationUs: 1_000, receiptTimeMs: time,
							droppedBefore: { value: null, confidence: 'unavailable' },
							byteLength: 1, bytes: Uint8Array.of(1), mimeType: 'video/webm', keyFrame: true,
						});
					}
				},
				dispose() {
					events.push(`recorder:dispose:${role}`);
					if (role === 'camera' && options.disposeFailure) throw options.disposeFailure;
				},
				setMonitoring() {},
				setInputGain() {},
			};
		},
		async finalize({ provenance }) {
			events.push(`finalize:${provenance}`);
			if (provenance === 'live' && options.liveFinalizeFailure) throw options.liveFinalizeFailure;
			await options.finalizeGates?.[provenance];
			events.push(`finalize:settled:${provenance}`);
		},
		createId: (prefix) => `${prefix}-id`,
		now: () => { time += 10; return time; },
		async waitCountdown(_duration, signal) {
			events.push('countdown');
			if (signal.aborted) throw signal.reason;
		},
		onChange: () => { events.push('change'); },
	});
	return {
		service,
		events,
		origin,
		endSource: (role: CaptureSourceRole) => {
			const track = tracks.get(role);
			if (!track) throw new Error(`Missing ${role} track.`);
			track.dispatchEvent(new Event('ended'));
		},
		emit: async (role: CaptureSourceRole, packet: Readonly<CapturePacket>) => {
			const sink = packets.get(role);
			if (!sink) throw new Error(`Missing ${role} packet sink.`);
			await sink(packet);
		},
		failRecorder: (role: CaptureSourceRole, error: unknown) => {
			const fail = errors.get(role);
			if (!fail) throw new Error(`Missing ${role} error sink.`);
			fail(error);
		},
		recorderFailure: (role: CaptureSourceRole) => {
			const fail = errors.get(role);
			if (!fail) throw new Error(`Missing ${role} error sink.`);
			return fail;
		},
		settled: () => service.settled(),
	};
}

export function recoverySession(projectId = 'project-a') {
	return {
		sessionId: 'recovery-session',
		sources: [{ streamId: 'display-stream', sourceId: 'display-source', role: 'display' as const }],
		destination: 'timeline' as const,
		projectFence: {
			schemaFamily: 'framescaper' as const, schemaVersion: 1 as const,
			projectId, baseRevision: 4, baseSha256: SHA,
		},
		origin: { sequenceId: 'sequence-a', playheadMicroseconds: 2_000_000, destination: 'timeline' as const },
	};
}
