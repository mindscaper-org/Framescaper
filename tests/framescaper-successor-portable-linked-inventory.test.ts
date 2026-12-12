/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { readScapeArchiveEnvelope } from '../src/common/editor/scape-archive-envelope.ts';
import { withScapeArchiveReader } from '../src/common/editor/scape-archive-reader.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { MOTION_LINKED_ARCHIVE_ASSET_KIND } from '../src/framescaper/editor-project-successor-link-assets.ts';
import { exportFramescaperSuccessorPortableArchive } from '../src/framescaper/editor-project-successor-portable-export.ts';
import { admitFramescaperSuccessorPortableEnvelope } from '../src/framescaper/editor-project-successor-portable-inspect.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';

test('portable admission looks up linked originals in linear work regardless of archive order', async () => {
	const count = 64;
	const bodies = new Map<string, Uint8Array<ArrayBuffer>>();
	const assets = Array.from({ length: count }, (_value, index) => {
		const bytes = Uint8Array.of(index, 3, 5);
		const sha256 = digestBytes(bytes);
		bodies.set(sha256, bytes);
		return {
			kind: 'image', id: `original-${index}`, name: `Original ${index}`,
			mimeType: 'image/png', width: 1, height: 1, hasAlpha: false,
			byteLength: bytes.byteLength, sha256, storageKey: `motion-sha256:${sha256}`,
		};
	});
	const composition = createMotionscaperProject({
		id: 'linked-catalog', title: 'Linked catalog', compositionId: 'main',
		width: 2, height: 1, durationFrames: 1,
	});
	const offer = createMotionCompositionOffer('main', createMotionscaperRevision({ ...composition, assets }));
	const linked = createFramescaperCompositionSource({ sourceId: 'programme', offer, sampleRate: 48_000 });
	const base = createFramescaperSuccessorRuntime({ line: 'successor' }).createProject({ sources: [linked.source] });
	const project = { ...base, compositionLinks: [linked.link] };
	const { blob } = await exportFramescaperSuccessorPortableArchive(project, {
		getMediaAssetMetadata() { assert.fail('This project has no ordinary media'); },
		loadMediaAsset() { assert.fail('This project has no ordinary media'); },
		readSourceChunks() { assert.fail('This project has no ordinary audio'); },
	}, {
		async readAsset(asset) {
			const body = bodies.get(asset.sha256); assert.ok(body);
			return new Blob([body]);
		},
	});
	assert.ok(blob);
	await withScapeArchiveReader(blob, undefined, async entries => {
		const envelope = await readScapeArchiveEnvelope(entries, {}, undefined, [MOTION_LINKED_ARCHIVE_ASSET_KIND]);
		const manifestAssets = [...envelope.manifest.assets].reverse();
		let idReads = 0;
		const counted = manifestAssets.map(asset => {
			if (asset.kind !== MOTION_LINKED_ARCHIVE_ASSET_KIND) return asset;
			return { ...asset, get sourceId() { idReads += 1; return asset.sourceId; } };
		});
		const admitted = admitFramescaperSuccessorPortableEnvelope({ ...envelope, manifest: { ...envelope.manifest, assets: counted } });
		assert.deepEqual(admitted.linked.map(asset => asset.sha256), [...bodies.keys()].sort());
		const corrupt = manifestAssets.map(asset => asset.sha256 === admitted.linked[0]!.sha256 ? { ...asset, mimeType: 'video/mp4' } : asset);
		assert.throws(() => admitFramescaperSuccessorPortableEnvelope({ ...envelope, manifest: { ...envelope.manifest, assets: corrupt } }), /differs from its retained snapshot/u);
		assert.equal(idReads, 2 * count, 'one ID read for indexing and one for descriptor verification');
	});
});
