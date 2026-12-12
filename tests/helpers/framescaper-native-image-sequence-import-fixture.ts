/* SPDX-License-Identifier: AGPL-3.0-only */

import { createNativeMediaCapabilitySnapshotV1 } from '../../src/common/editor/native-media-capability-snapshot.ts';
import { FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE } from '../../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperNativeImageSequenceActionRuntimeNativeMedia as createRuntime } from '../../src/framescaper/editor-native-image-sequence-action.ts';
import { createFramescaperProjectNativeMedia } from '../../src/framescaper/editor-project-native-media.ts';
import { framescaperV20Options } from './framescaper-model-fixture.ts';

export type Data = Record<string, unknown>;

interface ActionRuntime {
	readonly surfaces: readonly string[];
	run(surface: string, request?: unknown): Promise<void>;
}

export interface WriteRecord {
	readonly storageKey: string;
	readonly metadata: Data;
	readonly options: Readonly<{ expectedBytes: number; expectedSha256: string }>;
	readonly chunks: number[];
	readonly bytes: number[];
	readonly publicationMetadata: Data;
	aborted: boolean;
}

export const RATE = Object.freeze({ num: 24, den: 1 });
const TRANSACTION = 'f'.repeat(40);
export const INVENTORY_PREFIX = 'image-sequence-inventory-sha256:';
export const PACK_PREFIX = 'image-sequence-pack-sha256:';
export const FRAMES = Object.freeze([
	Object.freeze({ name: 'Été A-roll.0001.png', bytes: Uint8Array.of(1, 2, 3) }),
	Object.freeze({ name: 'Été A-roll.0002.png', bytes: Uint8Array.of(4, 5, 6, 7) }),
]);
const CHARACTERISTICS = Object.freeze({
	backend: 'framescaper-media-host', codedWidth: 1_920, codedHeight: 1_080,
	hasAlpha: false, videoCodec: 'png', bitDepth: 8, pixelFormat: 'rgb24',
	chromaFormat: '4:4:4', alphaMode: null, alphaInterpretation: null,
	colour: Object.freeze({
		primaries: 'srgb', transfer: 'iec61966-2-1', matrix: 'rgb', range: 'full',
	}),
});

function capabilities(): unknown {
	return createNativeMediaCapabilitySnapshotV1({
		masterEnabled: true,
		entries: [{
			domain: 'operation', id: 'image-sequence-import',
			buildSupported: true, probeSucceeded: true, selfTestPassed: true, userEnabled: true,
		}],
	});
}

export function project(id = 'framescaper-v20'): Data {
	return createFramescaperProjectNativeMedia(
		PROFILE, { ...framescaperV20Options(), id } as never,
	) as unknown as Data;
}

/** One in-memory stand-in for the main-owned import authority and the local body store. */
export function harness() {
	const control: Data[] = [];
	const commands: unknown[] = [];
	const writes: WriteRecord[] = [];
	const discards: string[] = [];
	const bodies = new Map<string, number[]>();
	let minted = 0;

	const state = {
		selection: {
			selectionId: 'a'.repeat(40),
			files: FRAMES.map((frame, index) => ({
				fileId: String(index).padStart(40, '0'),
				name: frame.name,
				byteLength: frame.bytes.byteLength,
			})),
		} as unknown,
		mintId: (): string => `minted-${String(++minted)}`,
		metadataFor: (_storageKey: string): unknown => null,
		onCapabilities: async (): Promise<void> => undefined,
		onSelect: async (): Promise<void> => undefined,
		onBodyRead: async (_asset: string, _offset: number): Promise<void> => undefined,
		onBodyPublished: (_storageKey: string): void => undefined,
		onAdmit: (): void => undefined,
		maximumChunkBytes: 8,
		ownedPublication: true,
		bodySlice: (bytes: Uint8Array, offset: number, length: number): Uint8Array => (
			bytes.slice(offset, offset + length)
		),
		abort: async (): Promise<void> => undefined,
		commit: async (): Promise<void> => undefined,
		save: async (): Promise<void> => undefined,
		undo: async (): Promise<void> => undefined,
		project: project(),
		saves: 0,
		undos: 0,
		releases: 0,
		selections: 0,
		frameReads: 0,
	};

	const bridge: Data = {
		capabilities: async () => { await state.onCapabilities(); return capabilities(); },
		selectImageSequence: async () => { state.selections += 1; await state.onSelect(); return state.selection; },
		readImageSequenceFile: async (request: Data) => {
			state.frameReads += 1;
			const frame = FRAMES[Number(String(request.fileId))]!;
			const offset = Number(request.offset);
			return frame.bytes.slice(offset, offset + Number(request.length));
		},
		releaseImageSequence: async () => { state.releases += 1; return true; },
		imageSequenceImport: async (value: unknown) => {
			const request = value as Data;
			control.push(request);
			if (request.operation === 'begin') return { operation: 'begun', transactionId: TRANSACTION };
			if (request.operation === 'commit') return { operation: 'committed', transactionId: TRANSACTION };
			if (request.operation === 'discard') return { operation: 'discarded', transactionId: TRANSACTION };
			if (request.operation === 'complete') return { operation: 'completed', transactionId: TRANSACTION };
			if (request.operation !== 'admit') throw new Error('unexpected control operation');
			state.onAdmit();
			const admission = request.admission as Data;
			return {
				operation: 'admitted', transactionId: TRANSACTION,
				result: {
					kind: admission.kind, admitted: true,
					schemaFamily: admission.schemaFamily, schemaVersion: admission.schemaVersion,
					projectId: admission.projectId, projectRevision: admission.projectRevision,
					sourceId: admission.sourceId,
					inventorySha256: (admission.inventory as Data).sha256,
					sourcePackSha256: (admission.sourcePack as Data).sha256,
					characteristics: CHARACTERISTICS,
				},
			};
		},
		writeImageSequenceImportChunk: async (request: Data) => {
			const asset = String(request.asset);
			const target = bodies.get(asset) ?? [];
			bodies.set(asset, target);
			const bytes = request.bytes as Uint8Array;
			const offset = Number(request.offset);
			for (let index = 0; index < bytes.byteLength; index += 1) target[offset + index] = bytes[index]!;
			return { operation: 'written' };
		},
		readImageSequenceImportBody: async (request: Data) => {
			const asset = String(request.asset), offset = Number(request.offset);
			await state.onBodyRead(asset, offset);
			return state.bodySlice(Uint8Array.from(bodies.get(asset) ?? []), offset, Number(request.length));
		},
	};

	const store: Data = {
		getMediaAssetMetadata: async (storageKey: string) => state.metadataFor(storageKey),
		beginMediaAssetWrite: async (
			storageKey: string,
			metadata: Data,
			options: Readonly<{ expectedBytes: number; expectedSha256: string }>,
		) => {
			const record: WriteRecord = {
				storageKey, metadata, options, chunks: [], bytes: [], aborted: false,
				publicationMetadata: {
					sourceId: storageKey, kind: metadata.kind, encoding: metadata.encoding,
					mimeType: metadata.mimeType, size: options.expectedBytes, sha256: options.expectedSha256,
				},
			};
			writes.push(record);
			return {
				maximumChunkBytes: state.maximumChunkBytes,
				write: async (bytes: Uint8Array) => {
					record.chunks.push(bytes.byteLength);
					record.bytes.push(...bytes);
				},
				commitOwned: async () => {
					state.onBodyPublished(storageKey);
					return state.ownedPublication ? {
						metadata: record.publicationMetadata,
						discardIfCurrent: async () => { discards.push(storageKey); return true; },
					} : { metadata: record.publicationMetadata };
				},
				abort: async () => { record.aborted = true; await state.abort(); },
			};
		},
	};

	const owner = {
		get project(): unknown { return state.project; },
		actions: {
			edit: {
				commit: async (command: unknown) => { commands.push(command); await state.commit(); },
				undo: async () => { state.undos += 1; await state.undo(); },
			},
			project: { save: async () => { state.saves += 1; await state.save(); } },
		},
	};

	const options = {
		profile: PROFILE, owner, store, bridge, mintId: () => state.mintId(),
	};
	const runtime = (): ActionRuntime => createRuntime(options as never) as unknown as ActionRuntime;
	const run = (target: ActionRuntime): Promise<void> => target.run(
		'image-sequence-import', { frameRate: RATE },
	);
	const operations = (): string[] => control.map((request) => String(request.operation));

	return {
		state, control, commands, writes, discards, bodies, owner, options,
		runtime, run, operations,
	};
}
