/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { createFramescaperMulticameraMenuItems } from '../src/common/editor/ui/framescaper-multicamera-menu.ts';
import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { validateFramescaperMulticameraGroupsSequence } from '../src/framescaper/editor-project-sequence-multicam.ts';
import { framescaperBaselineOptions } from './helpers/framescaper-baseline-model-fixture.ts';

const copy = { multicamera: 'Multicamera', createMulticamera: 'Create from video sources', switchMulticamera: 'Switch camera',
	nudgeMulticameraEarlier: 'Earlier', nudgeMulticameraLater: 'Later', removeMulticamera: 'Remove group' };

function angle(id: string, frames = 10, fps = 10) {
	return createVideoSource({ id, name: id, storageKey: id, mimeType: 'video/mp4', contentSha256: '34'.repeat(32),
		sampleFrameCount: frames * 48_000 / fps, sourceFrameCount: frames, frameRate: { num: fps, den: 1 }, width: 1_920, height: 1_080 });
}

function authoring(alternates: readonly ReturnType<typeof angle>[], sourceInFrame = 0, frameCount = 10) {
	const options = framescaperBaselineOptions();
	assert.ok(Array.isArray(options.sources));
	assert.ok(Array.isArray(options.clips));
	const clips = (options.clips as Readonly<Record<string, unknown>>[]).map(clip => clip.id === 'video-clip'
		? { ...clip, sourceInFrame, sourceFrameCount: frameCount, sequenceFrameCount: frameCount } : clip);
	let project = createFramescaperProject(PROFILE, { ...options, sources: [...options.sources, ...alternates],
		clips, selection: { startFrame: 0, endFrame: frameCount * 4_800, trackIds: ['video-track'], clipIds: ['video-clip'] } });
	return {
		get project() { return project; },
		item(id: string) {
			const menu = createFramescaperMulticameraMenuItems({ productId: 'framescaper', project, editingBlocked: false, copy }, {
				execute(command) { project = applyFramescaperProjectCommand(PROFILE, project, command); },
			});
			const item = menu?.items.find(candidate => candidate.id === `multicamera-${id}`);
			assert.ok(item);
			return item;
		},
		group() {
			const groups = validateFramescaperMulticameraGroupsSequence(PROFILE, project, project.multicameraGroups);
			assert.deepEqual(project.multicameraGroups, groups);
			const group = groups[0];
			assert.ok(group);
			return group;
		},
	};
}

test('switching a menu-created twelve-angle group follows angle numbers through wraparound', () => {
	const alternateIds = Array.from({ length: 11 }, (_value, index) => `angle-${String(index + 2).padStart(2, '0')}`);
	const editor = authoring(alternateIds.map(id => angle(id)).reverse());
	editor.item('create').onClick();
	const first = editor.group();
	assert.equal(first.members.find(member => member.id === first.activeMemberId)?.sourceId, 'video-source');
	assert.equal(first.members[1]?.sourceId, 'angle-10', 'canonical storage retains its code-unit member order');
	for (const expectedSource of [...alternateIds, 'video-source']) {
		editor.item('switch').onClick();
		const group = editor.group();
		assert.equal(group.members.find(member => member.id === group.activeMemberId)?.sourceId, expectedSource);
	}
});

test('a short unrelated camera does not block creating a group from the two compatible angles', () => {
	const editor = authoring([angle('compatible'), angle('short-alternate', 1)]);
	const create = editor.item('create');
	assert.equal(create.disabled, false);
	create.onClick();
	assert.deepEqual(editor.group().members.map(({ sourceId }) => sourceId), ['video-source', 'compatible']);
});

test('multicamera creation filters a camera with a different exact grid and requires two playable angles', () => {
	const compatible = angle('compatible');
	const mismatched = angle('mismatched-grid', 4, 4);
	const editor = authoring([compatible, mismatched], 1, 5);
	editor.item('create').onClick();
	assert.deepEqual(editor.group().members.map(({ sourceId }) => sourceId), ['video-source', 'compatible']);
	const onlySelected = authoring([mismatched], 1, 5);
	assert.equal(onlySelected.item('create').disabled, true);
	assert.deepEqual(onlySelected.project.multicameraGroups, []);
});

test('a group whose selected camera is used edge to edge offers only admissible sync nudges', () => {
	const editor = authoring([angle('alternate-camera')]);
	editor.item('create').onClick();
	assert.equal(editor.item('nudge-earlier').disabled, true, 'the source starts at its first frame');
	assert.equal(editor.item('nudge-later').disabled, true, 'the source ends at its last frame');
	assert.equal(editor.item('switch').disabled, false);
});

test('sync nudges apply inside a trimmed angle and disable at the new source edge', () => {
	const editor = authoring([angle('alternate-camera')], 1, 8);
	editor.item('create').onClick();
	const earlier = editor.item('nudge-earlier');
	assert.equal(earlier.disabled, false);
	earlier.onClick();
	let group = editor.group();
	assert.equal(group.members.find(member => member.id === group.activeMemberId)?.syncOffsetSamples, -4_800);
	assert.equal(editor.item('nudge-earlier').disabled, true);
	for (let index = 0; index < 2; index += 1) {
		const later = editor.item('nudge-later');
		assert.equal(later.disabled, false);
		later.onClick();
	}
	group = editor.group();
	assert.equal(group.members.find(member => member.id === group.activeMemberId)?.syncOffsetSamples, 4_800);
	assert.equal(editor.item('nudge-later').disabled, true);
});
