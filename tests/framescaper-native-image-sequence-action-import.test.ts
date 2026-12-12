/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	bindFramescaperNativeProjectActionRuntime,
	createFramescaperNativeProjectActionSubsetRuntime,
	framescaperNativeProjectActionRuntimeFor,
} from '../src/common/editor/ui/framescaper-native-project-actions.ts';
import {
	FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE,
} from '../src/framescaper/editor-domain-runtime-profile.ts';
import {
	bindFramescaperNativeImageSequenceActionNativeMedia as bindAction,
	createFramescaperNativeImageSequenceActionRuntimeNativeMedia as createRuntime,
} from '../src/framescaper/editor-native-image-sequence-action.ts';
import { applyFramescaperProjectCommandNativeMedia } from '../src/framescaper/editor-project-native-media-commands.ts';
import { deferred } from './helpers/async-test-control.ts';
import {
	FRAMES, INVENTORY_PREFIX, PACK_PREFIX, RATE, harness, project, type Data, type WriteRecord,
} from './helpers/framescaper-native-image-sequence-import-fixture.ts';

test('an admitted image sequence commits its source and bin clip and settles the transaction', async () => {
	const fixture = harness();

	await fixture.run(fixture.runtime());

	assert.deepEqual(fixture.operations(), ['begin', 'commit', 'commit', 'admit', 'complete']);
	assert.equal(fixture.commands.length, 1);
	const batch = fixture.commands[0] as Readonly<{ type: string; commands: readonly Data[] }>;
	assert.equal(batch.type, 'batch');
	const [source, binClip] = batch.commands as readonly Data[];
	assert.equal(source!.type, 'video-source/professional-add');
	const admitted = source!.source as Data;
	assert.equal(admitted.id, 'minted-1');
	assert.equal(admitted.name, 'Été A-roll');
	assert.equal((binClip!.clip as Data).title, 'Été A-roll');
	assert.equal((admitted.imageSequence as Data).frameCount, FRAMES.length);
	assert.equal(binClip!.type, 'project-bin/add');
	assert.deepEqual(
		{ id: (binClip!.clip as Data).id, sourceId: (binClip!.clip as Data).sourceId },
		{ id: 'minted-2', sourceId: 'minted-1' },
	);
	assert.equal(fixture.state.saves, 1);
	assert.equal(fixture.state.undos, 0);
	assert.equal(fixture.state.releases, 1);
	assert.deepEqual(fixture.discards, []);
});

test('each mirrored body is written under its digest-bound key with its immutable descriptor', async () => {
	const fixture = harness();

	await fixture.run(fixture.runtime());

	assert.equal(fixture.writes.length, 2, 'the inventory is mirrored before the source pack');
	const [inventory, pack] = fixture.writes as readonly WriteRecord[];
	assert.equal(inventory!.storageKey.startsWith(INVENTORY_PREFIX), true);
	assert.equal(pack!.storageKey.startsWith(PACK_PREFIX), true);
	assert.deepEqual(inventory!.metadata, {
		name: inventory!.storageKey, kind: 'image-sequence-inventory',
		encoding: 'framescaper-image-sequence-inventory-v1', mimeType: 'application/json',
	});
	assert.deepEqual(pack!.metadata, {
		name: pack!.storageKey, kind: 'image-sequence-source-pack',
		encoding: 'framescaper-image-sequence-source-pack-v1',
		mimeType: 'application/vnd.soundscaper.image-sequence-pack',
	});
	for (const [asset, record] of [['inventory', inventory!], ['pack', pack!]] as const) {
		assert.equal(record.options.expectedSha256, record.storageKey.split(':')[1]);
		assert.deepEqual(record.bytes, fixture.bodies.get(asset), `the mirrored ${asset} is byte-exact`);
		assert.equal(record.options.expectedBytes, record.bytes.length);
		assert.equal(record.chunks.every((length) => length <= 8 && length > 0), true);
		assert.equal(record.chunks.length, Math.ceil(record.bytes.length / 8));
	}
});

test('a body already held locally is verified against its descriptor instead of mirrored again', async () => {
	const fixture = harness();
	await fixture.run(fixture.runtime());
	const stored = new Map(fixture.writes.map((write) => [write.storageKey, write.publicationMetadata]));
	fixture.writes.length = 0;
	fixture.state.metadataFor = (storageKey) => stored.get(storageKey) ?? null;

	await fixture.run(fixture.runtime());

	assert.equal(fixture.writes.length, 0, 'an immutable body is never written twice');
	assert.equal(fixture.commands.length, 2);
	assert.equal(fixture.state.saves, 2);
	assert.deepEqual(fixture.discards, []);
});

test('a local body whose metadata contradicts the descriptor refuses the whole import', async () => {
	const fixture = harness();
	fixture.state.metadataFor = (storageKey) => (storageKey.startsWith(INVENTORY_PREFIX)
		? {
			sourceId: storageKey, kind: 'image-sequence-inventory',
			encoding: 'framescaper-image-sequence-inventory-v0', mimeType: 'application/json',
			size: 1, sha256: storageKey.slice(INVENTORY_PREFIX.length),
		}
		: null);

	await assert.rejects(
		() => fixture.run(fixture.runtime()),
		/conflicts with its immutable descriptor/u,
	);
	assert.deepEqual(fixture.commands, []);
	assert.equal(fixture.writes.length, 0);
});

test('a non-record local body metadata row is refused before any body is mirrored', async () => {
	const fixture = harness();
	fixture.state.metadataFor = () => 'image-sequence-inventory';

	await assert.rejects(() => fixture.run(fixture.runtime()), TypeError);
	assert.equal(fixture.writes.length, 0);
	assert.deepEqual(fixture.commands, []);
});

test('a short read from the committed transaction body aborts the mirror', async () => {
	const fixture = harness();
	fixture.state.bodySlice = (bytes, offset, length) => bytes.slice(offset, offset + length - 1);

	await assert.rejects(() => fixture.run(fixture.runtime()), /inexact range/u);
	assert.equal(fixture.writes.length, 1);
	assert.equal(fixture.writes[0]!.aborted, true);
	assert.deepEqual(fixture.commands, []);
});

test('a mirror failure whose abort also fails reports both causes together', async () => {
	const fixture = harness();
	fixture.state.bodySlice = (bytes, offset, length) => bytes.slice(offset, offset + length - 1);
	fixture.state.abort = async () => { throw new Error('abort failed'); };

	await assert.rejects(() => fixture.run(fixture.runtime()), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.match(error.message, /body mirror cleanup failed/u);
		assert.equal(error.errors.length, 2);
		assert.match(String((error.errors[0] as Error).message), /inexact range/u);
		assert.match(String((error.errors[1] as Error).message), /abort failed/u);
		return true;
	});
});

test('a project swapped before mirroring refuses admission without touching the body store', async () => {
	const fixture = harness();
	fixture.state.onAdmit = () => { fixture.state.project = project('framescaper-v20-other'); };

	await assert.rejects(
		() => fixture.run(fixture.runtime()),
		/project changed during image-sequence admission/u,
	);
	assert.equal(fixture.writes.length, 0);
	assert.deepEqual(fixture.commands, []);
});

test('a project swapped before the pack publication acknowledges discards both publications in reverse', async () => {
	const fixture = harness();
	fixture.state.onBodyPublished = (storageKey) => {
		if (storageKey.startsWith(PACK_PREFIX)) fixture.state.project = project('framescaper-v20-other');
	};

	await assert.rejects(
		() => fixture.run(fixture.runtime()),
		/project changed during image-sequence admission/u,
	);
	assert.deepEqual(fixture.commands, []);
	assert.equal(fixture.state.saves, 0);
	assert.equal(fixture.state.undos, 0);
	assert.equal(fixture.discards.length, 2);
	assert.equal(fixture.discards[0]!.startsWith(PACK_PREFIX), true, 'publications unwind in reverse');
	assert.equal(fixture.discards[1]!.startsWith(INVENTORY_PREFIX), true);
});

test('a refused edit commit discards the mirrored bodies and never undoes an uncommitted edit', async () => {
	const fixture = harness();
	fixture.state.commit = async () => { throw new Error('commit refused'); };

	await assert.rejects(() => fixture.run(fixture.runtime()), /commit refused/u);
	assert.equal(fixture.state.undos, 0, 'nothing was committed, so nothing is undone');
	assert.equal(fixture.state.saves, 0);
	assert.equal(fixture.discards.length, 2);
});

test('a document notification failure after image sequence edit publication retains the adopted bodies', async () => {
	const fixture = harness();
	const notificationError = new Error('document publication listener failed');
	const owner = { get project() { return fixture.state.project; }, actions: { ...fixture.owner.actions, edit: {
		...fixture.owner.actions.edit,
		commit(command: unknown) {
			fixture.state.project = applyFramescaperProjectCommandNativeMedia(PROFILE, fixture.state.project, command) as unknown as Data;
			throw notificationError;
		},
	} } };
	const runtime = createRuntime({ ...fixture.options, owner } as never);
	await assert.rejects(runtime.run('image-sequence-import', { frameRate: RATE }), /document publication listener failed/u);
	const source = (fixture.state.project.sources as readonly Data[]).find(candidate => candidate.id === 'minted-1');
	assert.ok(source?.imageSequence);
	assert.equal(((fixture.state.project.projectBin as Data).clips as readonly Data[]).some(candidate => candidate.sourceId === source.id), true);
	assert.deepEqual(fixture.discards, [], 'the published project and Undo history may both reference the bodies');
	assert.equal(fixture.operations().includes('discard'), false);
	assert.equal(fixture.state.undos, 0, 'a failed acknowledgement cannot prove ownership of the latest Undo entry');
});

test('switching project during a held pack read retires mirroring before any further range or write', async () => {
	const fixture = harness();
	const readingPack = deferred<void>();
	const allowRead = deferred<void>();
	const packReads: number[] = [];
	fixture.state.onBodyRead = async (asset, offset) => {
		if (asset !== 'pack') return;
		packReads.push(offset);
		if (offset === 0) { readingPack.resolve(); await allowRead.promise; }
	};
	const running = assert.rejects(fixture.run(fixture.runtime()), /project changed during image-sequence admission/u);
	await readingPack.promise;
	fixture.state.project = project('replacement-project');
	allowRead.resolve();
	await running;
	assert.deepEqual(packReads, [0]);
	assert.equal(fixture.writes[1]?.bytes.length, 0);
	assert.equal(fixture.writes[1]?.aborted, true);
	assert.equal(fixture.discards.length, 1);
	assert.equal(fixture.discards[0]!.startsWith(INVENTORY_PREFIX), true);
	assert.equal(fixture.operations().at(-1), 'discard');
	assert.equal(fixture.commands.length, 0);
});

test('a failed project save undoes the exact committed edit and retains bodies for Redo', async () => {
	const fixture = harness();
	fixture.state.save = async () => { throw new Error('save failed'); };

	await assert.rejects(() => fixture.run(fixture.runtime()), /save failed/u);
	assert.equal(fixture.state.undos, 1);
	assert.equal(fixture.discards.length, 0, 'Redo still owns the mirrored bodies');
	assert.equal(fixture.operations().includes('discard'), false);
});

test('a failed save whose undo also fails reports the rollback failure with both causes', async () => {
	const fixture = harness();
	fixture.state.save = async () => { throw new Error('save failed'); };
	fixture.state.undo = async () => { throw new Error('undo failed'); };

	await assert.rejects(() => fixture.run(fixture.runtime()), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.ok(error.cause instanceof AggregateError);
		error = error.cause;
		assert.ok(error instanceof AggregateError);
		assert.match(error.message, /commit rollback failed/u);
		assert.equal(error.errors.length, 2);
		assert.match(String((error.errors[1] as Error).message), /undo failed/u);
		return true;
	});
	assert.equal(fixture.discards.length, 0, 'a failed Undo leaves the imported document owning its bodies');
});

test('a cancelled picker imports nothing and never opens a transaction', async () => {
	const fixture = harness();
	fixture.state.selection = null;

	assert.deepEqual(await fixture.run(fixture.runtime()), { cancelled: true });

	assert.deepEqual(fixture.operations(), []);
	assert.deepEqual(fixture.commands, []);
	assert.equal(fixture.writes.length, 0);
	assert.equal(fixture.state.releases, 0);
});

test('a project switch during the capability probe leaves the native picker closed', async () => {
	const fixture = harness();
	const probing = deferred<void>();
	const allowProbe = deferred<void>();
	fixture.state.onCapabilities = () => { probing.resolve(); return allowProbe.promise; };
	const running = fixture.run(fixture.runtime());
	await probing.promise;
	fixture.state.project = project('another-project');
	allowProbe.resolve();
	assert.deepEqual(await running, { cancelled: true });
	assert.equal(fixture.state.selections, 0);
	assert.deepEqual(fixture.operations(), []);
});

test('a selection returned after its project closes is released without reading any selected frame', async () => {
	const fixture = harness();
	const picking = deferred<void>();
	const allowSelection = deferred<void>();
	fixture.state.onSelect = () => { picking.resolve(); return allowSelection.promise; };
	const running = fixture.run(fixture.runtime());
	await picking.promise;
	fixture.state.project = project('another-project');
	allowSelection.resolve();
	assert.deepEqual(await running, { cancelled: true });
	assert.equal(fixture.state.frameReads, 0);
	assert.equal(fixture.state.releases, 1);
	assert.deepEqual(fixture.operations(), []);
});

test('a second import waits for the one in flight and still runs after it fails', async () => {
	const fixture = harness();
	let release = (): void => undefined;
	let reached = (): void => undefined;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const parked = new Promise<void>((resolve) => { reached = resolve; });
	let first = true;
	fixture.state.commit = async () => {
		if (!first) return;
		first = false;
		reached();
		await gate;
		throw new Error('first import failed');
	};
	const runtime = fixture.runtime();

	const failing = assert.rejects(fixture.run(runtime), /first import failed/u);
	const second = fixture.run(runtime);
	await parked;
	assert.equal(fixture.commands.length, 1, 'the queued import has not started');
	assert.deepEqual(
		fixture.operations().filter((operation) => operation === 'begin'),
		['begin'],
		'the queued import has not opened its own transaction',
	);

	release();
	await failing;
	await second;
	assert.equal(fixture.commands.length, 2);
	assert.equal(fixture.state.saves, 1);
});

test('a queued import is cancelled when its original project has since closed', async () => {
	const fixture = harness();
	let release = (): void => undefined;
	let reached = (): void => undefined;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const parked = new Promise<void>(resolve => { reached = resolve; });
	fixture.state.save = async () => {
		reached();
		await gate;
	};
	const runtime = fixture.runtime();
	const running = fixture.run(runtime);
	const queued = fixture.run(runtime);
	await parked;
	fixture.state.project = project('another-project');
	release();
	await Promise.all([running, queued]);
	assert.equal(fixture.commands.length, 1);
	assert.equal(fixture.operations().filter(operation => operation === 'begin').length, 1);
});

test('an image sequence finishing its edit after a tab switch never saves or undoes the other project', async () => {
	const fixture = harness();
	fixture.state.commit = async () => {
		await Promise.resolve();
		fixture.state.project = project('replacement-project');
	};
	await assert.rejects(fixture.run(fixture.runtime()), /project changed after image-sequence publication/u);
	assert.equal(fixture.commands.length, 1);
	assert.equal(fixture.state.saves, 0);
	assert.equal(fixture.state.undos, 0);
	assert.deepEqual(fixture.discards, []);
});

test('binding refuses a controller that has no existing native action runtime', () => {
	const fixture = harness();

	assert.throws(
		() => bindAction(fixture.options as never),
		/requires its existing native action runtime/u,
	);
});

test('binding composes the import surface onto the existing runtime and refuses a second binding', async () => {
	const fixture = harness();
	let attached = 0;
	const existing = createFramescaperNativeProjectActionSubsetRuntime(
		['proxy-attach'], { 'proxy-attach': () => { attached += 1; } },
	);
	bindFramescaperNativeProjectActionRuntime(fixture.owner, existing);

	const bound = bindAction(fixture.options as never);

	assert.deepEqual(bound.surfaces, ['proxy-attach', 'image-sequence-import']);
	assert.equal(framescaperNativeProjectActionRuntimeFor(fixture.owner), bound);
	await bound.run('proxy-attach');
	assert.equal(attached, 1, 'the existing owner keeps its own surfaces');
	assert.throws(() => bindAction(fixture.options as never), /already bound/u);
});
