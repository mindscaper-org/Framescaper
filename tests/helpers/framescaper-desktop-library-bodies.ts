/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { ASSISTANCE_TRANSCRIPT_BODY_MIME_TYPE_V1 } from '../../src/common/editor/assistance/assistance-asset-reference-v1.ts';
import type { OwnedMediaAssetWriter } from '../../src/common/editor/storage/media-asset-write-contract.ts';
import { parseCubeLutV1 } from '../../src/common/editor/video-color-management-v27.ts';
import {
	createVideoTimingAssetPublication, VIDEO_TIMING_ASSET_MIME_TYPE,
} from '../../src/common/editor/video-timing-asset.ts';
import type {
	FramescaperDesktopBodyDescriptor, FramescaperDesktopBodyStore,
} from '../../src/framescaper/desktop-project-library-body-transfer.ts';
import {
	FRAMESCAPER_DESKTOP_CORE_MAXIMUM_BODY_CHUNK_BYTES as MAXIMUM_CHUNK_BYTES,
} from '../../src/framescaper/desktop-project-library-core-body-transfer.ts';
import type { FramescaperProject } from '../../src/framescaper/editor-project.ts';

export type Data = Record<string, unknown>;
export type Descriptor = Readonly<FramescaperDesktopBodyDescriptor>;
export interface StoredAsset { readonly bytes: Uint8Array; readonly metadata: Data }

interface StoreLog {
	readonly loaded: string[]; readonly begun: Data[]; readonly written: number[];
	readonly committed: string[]; readonly aborted: string[]; readonly discarded: string[];
}

export interface StoreOptions {
	readonly log?: StoreLog; readonly failAbort?: boolean;
	readonly metadata?: (key: string) => Data | null | undefined;
	readonly publicationMetadata?: (key: string, metadata: Data) => Data;
}

interface ProjectInput {
	readonly sources?: readonly Data[]; readonly videoFreezeFallbacks?: readonly Data[];
	readonly videoVisualPresentations?: readonly Data[]; readonly assistanceAssets?: readonly Data[];
}

export const UTF8 = new TextEncoder();
export const PROJECT_SHA256 = 'ab'.repeat(32);
export const ORIGINAL_BYTES = UTF8.encode('framescaper managed original body');
const ORIGINAL_SHA256 = digestOf(ORIGINAL_BYTES);
export const ORIGINAL_KEY = `media-sha256:${ORIGINAL_SHA256}`;
const PROXY_BYTES = UTF8.encode('framescaper managed proxy body');
export const PROXY_SHA256 = digestOf(PROXY_BYTES);
const PROXY_KEY = `video-proxy-sha256:${PROXY_SHA256}`;
export const SOURCE_TIMING = createVideoTimingAssetPublication(ORIGINAL_SHA256, timingInput(3));
const PROXY_TIMING = createVideoTimingAssetPublication(PROXY_SHA256, timingInput(5));
export const SOURCE_TIMING_KEY = SOURCE_TIMING.reference.storageKey;
const PROXY_TIMING_KEY = PROXY_TIMING.reference.storageKey;
export const STILL_BYTES = UTF8.encode('framescaper managed still body');
export const STILL_KEY = 'still-body';
const LUT_TEXT = [
	'TITLE "Fixture"', 'LUT_3D_SIZE 2', '0.0 0.0 0.0', '1.0 0.0 0.0', '0.0 1.0 0.0', '1.0 1.0 0.0',
	'0.0 0.0 1.0', '1.0 0.0 1.0', '0.0 1.0 1.0', '1.0 1.0 1.0', '',
].join('\n');
const LUT_BYTES = UTF8.encode(LUT_TEXT);
export const LUT = parseCubeLutV1(LUT_TEXT);
export const LUT_KEY = 'cube-lut-body';
const TRANSCRIPT_MIME = ASSISTANCE_TRANSCRIPT_BODY_MIME_TYPE_V1;
const TRANSCRIPT_BYTES = UTF8.encode('{"schemaVersion":1,"segments":[]}');
export const TRANSCRIPT_KEY = `assistance-transcript-sha256:${digestOf(TRANSCRIPT_BYTES)}`;
export const BODY_KEYS = [ORIGINAL_KEY, SOURCE_TIMING_KEY, PROXY_KEY, PROXY_TIMING_KEY, STILL_KEY,
	LUT_KEY, TRANSCRIPT_KEY];
export const BODY_LENGTHS = [ORIGINAL_BYTES.byteLength, SOURCE_TIMING.bytes.byteLength,
	PROXY_BYTES.byteLength, PROXY_TIMING.bytes.byteLength, STILL_BYTES.byteLength,
	LUT_BYTES.byteLength, TRANSCRIPT_BYTES.byteLength];

export function digestOf(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }

export function timingInput(frames: number) {
	return { timescale: 1_000, finalFrameDurationTicks: 40n,
		presentationTicks: Array.from({ length: frames }, (_, index) => BigInt(index * 40)) };
}

function attachment(): Data {
	return {
		kind: 'video-proxy-attachment', version: 1, storageKey: PROXY_KEY, mimeType: 'video/mp4',
		rule: 'exact-original-generation-proxy-content-and-timing-v1', sha256: PROXY_SHA256,
		byteLength: PROXY_BYTES.byteLength, originalSha256: ORIGINAL_SHA256, generatorVersion: 1,
		originalAuthorityKind: 'owned', generatorId: 'ffmpeg', recipeId: 'proxy-h264-540-v1',
		recipeVersion: 1, timingBackendId: 'ffprobe', timingRule: 'exact-presentation-boundaries-v1',
		frameCount: 5, boundaryCount: 6, timingAsset: PROXY_TIMING.reference,
		audioPolicy: 'ignore-proxy-container-audio-v1',
	};
}

export function videoSource(overrides: Data = {}): Data {
	return { kind: 'video', id: 'video-1', name: 'take one', imageSequence: null,
		storageKey: ORIGINAL_KEY, mimeType: 'video/mp4', contentSha256: ORIGINAL_SHA256,
		timingAsset: SOURCE_TIMING.reference, proxyAttachment: attachment(), ...overrides };
}

export function stillSource(overrides: Data = {}): Data {
	return { kind: 'still', id: 'still-1', mimeType: 'image/png', storageKey: STILL_KEY,
		contentSha256: digestOf(STILL_BYTES), ...overrides };
}

function lutReference(overrides: Data = {}): Data {
	return { storageKey: LUT_KEY, sha256: LUT.sha256, byteLength: LUT.byteLength, size: LUT.size,
		domainMin: LUT.domainMin, domainMax: LUT.domainMax, ...overrides };
}

function transcriptAsset(): Data {
	return { id: 'transcript-1', body: { storageKey: TRANSCRIPT_KEY, mimeType: TRANSCRIPT_MIME,
		byteLength: TRANSCRIPT_BYTES.byteLength, sha256: digestOf(TRANSCRIPT_BYTES) } };
}

export function conflictingLut(): Data {
	return { id: 'presentation-1', grade: { lut: lutReference({ size: 3 }) } };
}

export function projectOf(input: ProjectInput = {}): FramescaperProject {
	return {
		sources: [videoSource(), stillSource()], videoFreezeFallbacks: [], videoFinishingPresets: [],
		videoProcessorStacks: [], videoMotionAnalyses: [], assistanceAssets: [transcriptAsset()],
		videoVisualPresentations: [{ id: 'presentation-1', grade: { lut: lutReference() } }],
		...input,
	} as unknown as FramescaperProject;
}

export function assetOf(sourceId: string, mimeType: string, bytes: Uint8Array, kind?: string, encoding?: string): [string, StoredAsset] {
	return [sourceId, { bytes, metadata: { sourceId, mimeType, size: bytes.byteLength,
		sha256: digestOf(bytes), ...(kind === undefined ? {} : { kind }), ...(encoding === undefined ? {} : { encoding }) } }];
}

export function retainedAssets(): Map<string, StoredAsset> {
	return new Map<string, StoredAsset>([
		assetOf(ORIGINAL_KEY, 'video/mp4', ORIGINAL_BYTES), assetOf(PROXY_KEY, 'video/mp4', PROXY_BYTES),
		assetOf(SOURCE_TIMING_KEY, VIDEO_TIMING_ASSET_MIME_TYPE, SOURCE_TIMING.bytes),
		assetOf(PROXY_TIMING_KEY, VIDEO_TIMING_ASSET_MIME_TYPE, PROXY_TIMING.bytes),
		assetOf(STILL_KEY, 'image/png', STILL_BYTES, 'still'), assetOf(LUT_KEY, 'text/plain', LUT_BYTES),
		assetOf(TRANSCRIPT_KEY, TRANSCRIPT_MIME, TRANSCRIPT_BYTES, 'assistance-transcript', 'canonical-json-v1'),
	]);
}

/** The exact identity string the transfer derives from one trusted metadata record. */
export function identityOf(metadata: Data): string {
	return JSON.stringify({ sourceId: metadata.sourceId, mimeType: metadata.mimeType,
		size: metadata.size, sha256: metadata.sha256, kind: metadata.kind ?? null,
		encoding: metadata.encoding ?? null });
}

export function emptyLog(): StoreLog {
	return { loaded: [], begun: [], written: [], committed: [], aborted: [], discarded: [] };
}

export function assetStore(assets: Map<string, StoredAsset>, options: StoreOptions = {}): FramescaperDesktopBodyStore {
	const log = options.log ?? emptyLog();
	return {
		getMediaAssetMetadata: (key) => options.metadata?.(key) ?? assets.get(key)?.metadata ?? null,
		loadMediaAsset(key) {
			log.loaded.push(key);
			if (!assets.has(key)) throw new Error(`${key} is not retained.`);
			return new Blob([assets.get(key)!.bytes as Uint8Array<ArrayBuffer>]);
		},
		async beginMediaAssetWrite(key, metadata, writeOptions) {
			log.begun.push({ ...metadata });
			const published = { sourceId: key, mimeType: metadata.mimeType as string,
				size: writeOptions.expectedBytes, sha256: writeOptions.expectedSha256 };
			return {
				maximumChunkBytes: MAXIMUM_CHUNK_BYTES, bytesWritten: 0,
				async write(bytes: Uint8Array) { log.written.push(bytes.byteLength); },
				async commit() { throw new Error('An owned publication is required.'); },
				async commitOwned() {
					log.committed.push(key);
					return { metadata: options.publicationMetadata?.(key, published) ?? published,
						async discardIfCurrent() { log.discarded.push(key); return true; } };
				},
				async abort() { log.aborted.push(key);
					if (options.failAbort) throw new Error(`${key} could not be abandoned.`); },
			} satisfies OwnedMediaAssetWriter;
		},
	};
}

export function chunkBridge(assets: Map<string, StoredAsset>, mutate?: (bytes: Uint8Array, key: string) => unknown) {
	const reads: string[] = [];
	return {
		reads, async readBodyChunk({ body, offset, length }: Readonly<{ body: Descriptor;
			offset: number; length: number }>) {
			reads.push(`${body.storageKey}@${String(offset)}+${String(length)}`);
			const bytes = assets.get(body.storageKey)?.bytes.slice(offset, offset + length) ?? new Uint8Array();
			return mutate ? mutate(bytes, body.storageKey) : bytes;
		},
	};
}
