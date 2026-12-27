/* SPDX-License-Identifier: AGPL-3.0-only */

import type { FramescaperCapturedVideoProxyRequest } from '../../src/common/editor/controller/capture/framescaper-capture-derivative-scheduler.ts';
import { createFramescaperVideoProxyActions } from '../../src/framescaper/editor-video-proxy-actions-retime.ts';
import { FramescaperVideoProxyCleanupCoordinatorRetime } from '../../src/framescaper/editor-video-proxy-cleanup-retime.ts';

export type RelinkCallOptions = Readonly<{
	readonly allowChangedContent?: boolean;
	readonly changedContentProxyInvalidation?: Readonly<{ commit(): void; confirmBindingPublished(): void }>;
}>;

export function build(owner: ReturnType<typeof ownerFixture>, overrides: Readonly<Record<string, unknown>> = {}) {
	return createFramescaperVideoProxyActions(optionsFixture(owner, overrides) as never);
}

export function optionsFixture(
	owner: ReturnType<typeof ownerFixture>, overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
	return { owner: owner.owner, cleanup: cleanupFixture(owner),
		createSessionId: () => 'retime-branch-session', createScheduler: scheduler(),
		createAttachExistingScheduler: scheduler(), ...overrides };
}

export function scheduler(
	run: (request: FramescaperCapturedVideoProxyRequest) => Promise<void> = async () => undefined,
	onDispose: () => void = () => undefined,
) {
	return () => Object.assign(async (request: FramescaperCapturedVideoProxyRequest) => { await run(request); },
		{ dispose: async () => { onDispose(); } });
}

export function stubCleanup(overrides: Readonly<Record<string, unknown>> = {}): FramescaperVideoProxyCleanupCoordinatorRetime {
	return { prepareReplacement: async () => ({ id: 'stub-claim' }),
		cancel: async () => undefined, settle: async () => undefined, ...overrides,
	} as unknown as FramescaperVideoProxyCleanupCoordinatorRetime;
}

export function cleanupFixture(owner: ReturnType<typeof ownerFixture>, deleted: string[] = []) {
	let journal: unknown = [];
	return new FramescaperVideoProxyCleanupCoordinatorRetime({
		loadJournal: async () => structuredClone(journal),
		saveJournal: async (value) => { journal = structuredClone(value); },
		listCurrentProjects: async () => [owner.project],
		deleteBody: async (storageKey) => { deleted.push(storageKey); },
	});
}

export function relinkCandidate() {
	return { file: new File(['original'], 'original.mp4', { type: 'video/mp4' }),
		locator: { locatorId: 'locator', locatorRevision: 'revision' } };
}

export function ownerFixture(proxyAttachment: unknown) {
	const fixture = {
		project: projectFixture(proxyAttachment),
		refreshes: 0, undos: 0,
		canRelink: true as unknown,
		classify: 'exact-content',
		commit: (_command: unknown): unknown => undefined,
		undo: (): unknown => undefined,
		reload: async (): Promise<void> => undefined,
		relink: async (_c: string, _f: File, _l: unknown, _o: RelinkCallOptions = {}): Promise<void> => undefined,
		owner: {
			get project(): Record<string, unknown> { return fixture.project; },
			actions: {
				edit: {
					commit: (command: unknown): unknown => fixture.commit(command),
					undo: (): unknown => { fixture.undos += 1; return fixture.undo(); },
				},
				video: { reloadSourceVisual: async (): Promise<void> => {
					fixture.refreshes += 1;
					await fixture.reload();
				} },
				projectBin: {
					canRelinkLinkedVideo: async (): Promise<boolean> => fixture.canRelink as boolean,
					classifyLinkedVideoRelink: async (): Promise<string> => fixture.classify,
					relinkLinkedVideo: (clipId: string, file: File, locator: unknown,
						options: RelinkCallOptions = {}): Promise<void> => fixture.relink(clipId, file, locator, options),
				},
			},
		},
		source(): Record<string, unknown> { return (fixture.project.sources as Record<string, unknown>[])[0]!; },
		detachProxy(): void { fixture.advance(); fixture.source().proxyAttachment = null; },
		replaceProxy(value: unknown): void { fixture.advance(); fixture.source().proxyAttachment = value; },
		advance(): void {
			fixture.project = structuredClone(fixture.project);
			fixture.project.revision = Number(fixture.project.revision) + 1;
		},
	};
	return fixture;
}

function projectFixture(proxyAttachment: unknown): Record<string, unknown> {
	return { schemaFamily: 'framescaper', schemaVersion: 1, id: 'proxy-project', revision: 4,
		sources: [{ kind: 'video', id: 'video-source', contentSha256: '12'.repeat(32), proxyAttachment }],
		projectBin: { clips: [{ kind: 'video', id: 'bin-video', sourceId: 'video-source' }] },
	};
}

export function attachment(proxyByte = '34', timingByte = '56'): Record<string, unknown> {
	const proxySha256 = proxyByte.repeat(32);
	const timingSha256 = timingByte.repeat(32);
	return {
		kind: 'video-proxy-attachment', version: 1,
		rule: 'exact-original-generation-proxy-content-and-timing-v1',
		storageKey: `video-proxy-sha256:${proxySha256}`,
		mimeType: 'video/mp4', byteLength: 1_024, sha256: proxySha256,
		originalSha256: '12'.repeat(32), originalAuthorityKind: 'owned',
		generatorId: 'ffmpeg', generatorVersion: 1,
		recipeId: 'framescaper-video-proxy-h264-540-v1', recipeVersion: 1,
		timingBackendId: 'ffprobe', timingRule: 'exact-presentation-boundaries-v1',
		frameCount: 10, boundaryCount: 11,
		timingAsset: {
			encoding: 'soundscaper-video-timing-v1', storageKey: `video-timing-sha256:${timingSha256}`,
			sha256: timingSha256, sourceSha256: proxySha256, byteLength: 112,
			frameCount: 10, timescale: 1_000, finalFrameDurationTicks: '100',
		},
		audioPolicy: 'ignore-proxy-container-audio-v1',
	};
}
