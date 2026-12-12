/* SPDX-License-Identifier: AGPL-3.0-only */

const SHA = 'ab'.repeat(32);

export function webVcrBridge(events: string[]) {
	const snapshot = {
		version: 1 as const, sessionId: 'c'.repeat(32), generation: 1, phase: 'ready' as const,
		capability: { status: 'available' as const, resolutions: ['720p', '1080p'] as const },
		resolution: '1080p' as const, aspect: 'free' as const,
		crop: { x: 0, y: 0, width: 1, height: 1 }, autoCrop: false,
		monitorMuted: false, autoStop: false, visible: true,
		navigation: {
			generation: 1, url: 'about:blank', canGoBack: false, canGoForward: false, isLoading: false,
		},
		target: null, targetEndedRecordingToken: null,
		captureSurface: { width: 1_920, height: 1_080 },
		outputSize: { width: 1_920, height: 1_080 }, metrics: null, failure: null,
	};
	return {
		async handshake() {
			events.push('handshake');
			return { version: 1 as const, capability: snapshot.capability, captureGrantTtlMs: 15_000 };
		},
		async open({ resolution }: Readonly<{ resolution: string }>) {
			events.push(`open:${resolution}`);
			return snapshot;
		},
		async dispatch(command: Readonly<{ readonly kind?: string; readonly resolution?: string }>) {
			const next = command.kind === 'set-resolution' && command.resolution === '720p'
				? { ...snapshot, resolution: '720p' as const,
					captureSurface: { width: 1_280, height: 720 }, outputSize: { width: 1_280, height: 720 } }
				: snapshot;
			return { version: 1 as const, kind: 'snapshot' as const, snapshot: next };
		},
		async prepareCapture(reference: Readonly<{ sessionId: string; generation: number }>) {
			events.push(`prepare:${reference.sessionId}:${String(reference.generation)}`);
		},
		async setCaptureState() { return true; },
		subscribe() { return () => {}; },
		async dispose() { events.push('dispose'); return true; },
	};
}

export function testStartAdmission() {
	return {
		begin() {
			return {
				captured: {
					projectFence: { schemaFamily: 'framescaper' as const, schemaVersion: 1 as const, projectId: 'project-a', baseRevision: 4, baseSha256: SHA },
					origin: { sequenceId: 'sequence-a', playheadMicroseconds: 0, destination: 'both' as const },
				},
				async prepare() {},
				release: () => true,
			};
		},
	};
}
