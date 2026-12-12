/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	MEDIA_ASSET_STREAM_CHUNK_BYTES, type OwnedMediaAssetPublication, type OwnedMediaAssetWriter,
} from '../../src/common/editor/storage/media-asset-write-repository.ts';
import { FRAMESCAPER_IMAGE_ASSET_MIME_TYPE, type FramescaperImageSourceV1 } from '../../src/common/editor/timeline-image-model.ts';
import type { FramescaperImageClipboardBodyStoreV13 } from '../../src/framescaper/editor-session-clipboard-v13-paste.ts';

type Data = Record<string, unknown>;
export interface StoredBody { metadata: Data; bytes: Uint8Array }
export interface FakeBodyStore extends FramescaperImageClipboardBodyStoreV13 {
	readonly bodies: Map<string, StoredBody>;
	readonly calls: string[];
	failCommitFor: string | null;
	failDiscard: boolean;
	chunkBytes: number;
}

export function bodyMetadata(key: string, source: FramescaperImageSourceV1, overrides: Data = {}): Data {
	return {
		sourceId: key, size: source.assetByteLength, sha256: source.contentSha256,
		mimeType: FRAMESCAPER_IMAGE_ASSET_MIME_TYPE, kind: 'timeline-image',
		encoding: 'framescaper-image-asset-v1', ...overrides,
	};
}

export function bodyStore(seed: readonly (readonly [string, StoredBody])[] = []): FakeBodyStore {
	const store: FakeBodyStore = {
		bodies: new Map(seed),
		calls: [],
		failCommitFor: null,
		failDiscard: false,
		chunkBytes: MEDIA_ASSET_STREAM_CHUNK_BYTES,
		getMediaAssetMetadata(key) {
			store.calls.push(`metadata:${key}`);
			return store.bodies.get(key)?.metadata ?? null;
		},
		loadMediaAsset(key) {
			store.calls.push(`load:${key}`);
			const body = store.bodies.get(key);
			if (!body) throw new ReferenceError(`No stored body ${key}.`);
			return new Blob([body.bytes as unknown as BlobPart]);
		},
		beginMediaAssetWrite(key, metadata, options) {
			store.calls.push(`begin:${key}`);
			const chunks: Uint8Array[] = [];
			return {
				maximumChunkBytes: store.chunkBytes,
				bytesWritten: 0,
				write: async (bytes: Uint8Array) => void chunks.push(bytes),
				commit: async () => ({}),
				commitOwned: async (): Promise<OwnedMediaAssetPublication> => {
					store.calls.push(`commit:${key}`);
					if (store.failCommitFor === key) throw new Error(`Commit refused for ${key}.`);
					const published = { ...metadata, sourceId: key, size: options.expectedBytes, sha256: options.expectedSha256 };
					store.bodies.set(key, { metadata: published, bytes: new Uint8Array(Buffer.concat(chunks)) });
					return {
						metadata: published,
						discardIfCurrent: async () => {
							store.calls.push(`discard:${key}`);
							if (store.failDiscard) throw new Error(`Discard refused for ${key}.`);
							return store.bodies.delete(key);
						},
					};
				},
				abort: async () => { store.calls.push(`abort:${key}`); },
			} as unknown as OwnedMediaAssetWriter;
		},
	};
	return store;
}
