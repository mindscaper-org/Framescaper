/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { FRAMESCAPER_TIMELINE_IMAGE_PROJECT_RUNTIME_PROFILE as TIMELINE_PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectTimelineImage } from '../src/framescaper/editor-project-timeline-image.ts';
import { reconcileFramescaperProjectFeatureRequirementsTimelineImage } from '../src/framescaper/editor-project-feature-requirements-timeline-image.ts';
import { validateFramescaperProjectTimelineImage } from '../src/framescaper/editor-project-timeline-image-validation.ts';
import { createFramescaperBaselineImageFixture } from './helpers/framescaper-baseline-image-fixture.ts';

function programme(trackCount: number, clipCount: number) {
	const fixture = createFramescaperBaselineImageFixture({ imageOnly: true });
	const source = fixture.project.sources.find(value => value.id === fixture.source.id);
	const clip = fixture.project.clips.find(value => value.id === fixture.clip.id);
	assert.ok(source?.kind === 'image' && clip?.kind === 'image');
	const clips = Array.from({ length: clipCount }, (_, index) => ({
		...clip, id: `still-${index}`, sequenceStartFrame: index * 2, sequenceFrameCount: 2,
	}));
	const tracks = Array.from({ length: trackCount }, (_, index) => ({
		id: `picture-${index}`, name: `Picture ${index + 1}`, type: 'video',
		clipIds: [],
	}));
	const base = createFramescaperProjectTimelineImage(TIMELINE_PROFILE, {
		id: 'image-track-programme', tracks, primarySequenceId: clip.sequenceId,
		sequences: [{ id: clip.sequenceId, rate: { num: 30, den: 1 }, trackIds: tracks.map(({ id }) => id) }],
	});
	const project = { ...base, sources: [source], clips, tracks: base.tracks.map((track, index) => ({
		...track, clipIds: clips.filter((_value, ordinal) => ordinal % trackCount === index).map(({ id }) => id),
	})) };
	return { ...project, featureRequirements: reconcileFramescaperProjectFeatureRequirementsTimelineImage(TIMELINE_PROFILE, project) };
}

test('a project full of timeline images validates without scanning every track for each clip', (context) => {
	const project = programme(12, 144);
	const memberships = new Set<readonly unknown[]>(project.tracks.map(track => track.clipIds));
	const includes = Array.prototype.includes;
	let scans = 0;
	context.after(() => { Array.prototype.includes = includes; });
	Array.prototype.includes = function (this: readonly unknown[], ...args: Parameters<typeof includes>) {
		if (memberships.has(this)) scans += 1;
		return Reflect.apply(includes, this, args);
	};
	assert.equal(validateFramescaperProjectTimelineImage(TIMELINE_PROFILE, project), true);
	assert.equal(scans, 0);
});

test('an image clip with two timeline track owners is still refused', () => {
	const project = programme(2, 4);
	const [first, second] = project.tracks;
	assert.ok(first && second);
	const candidate = {
		...project, tracks: [first, { ...second, clipIds: [...second.clipIds, first.clipIds[0]!] }],
	};
	assert.throws(() => validateFramescaperProjectTimelineImage(TIMELINE_PROFILE, candidate), /exactly one video track owner/u);
});

test('validating a large timeline selection does not search the clip inventory once per selection', (context) => {
	const base = programme(12, 144);
	const project = { ...base, selection: { ...base.selection, clipIds: base.clips.map(({ id }) => id) } };
	const some = Array.prototype.some;
	let scans = 0;
	context.after(() => { Array.prototype.some = some; });
	Array.prototype.some = function (this: readonly unknown[], ...args: Parameters<typeof some>) {
		if (this.length === base.clips.length && this[0] === base.clips[0]) scans += 1;
		return Reflect.apply(some, this, args);
	};
	assert.equal(validateFramescaperProjectTimelineImage(TIMELINE_PROFILE, base), true);
	const unselectedScans = scans;
	scans = 0;
	assert.equal(validateFramescaperProjectTimelineImage(TIMELINE_PROFILE, project), true);
	assert.equal(scans - unselectedScans, 0);
});
