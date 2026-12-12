/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { FRAMESCAPER_TIMELINE_IMAGE_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { reconcileFramescaperProjectFeatureRequirementsTimelineImage } from '../src/framescaper/editor-project-feature-requirements-timeline-image.ts';
import { framescaperProjectForRuntimeConsumersTimelineImage } from '../src/framescaper/editor-project-timeline-image-runtime.ts';
import { createFramescaperProjectTimelineImage } from '../src/framescaper/editor-project-timeline-image.ts';
import { createFramescaperBaselineImageFixture } from './helpers/framescaper-baseline-image-fixture.ts';

function programme() {
	const sequence = { id: 'programme', rate: { num: 30, den: 1 } };
	const video = createVideoSource({
		id: 'camera', name: 'Camera', storageKey: 'camera', mimeType: 'video/mp4', sampleRate: 48_000,
		sampleFrameCount: 48_000, sourceFrameCount: 30, frameRate: 30, width: 1920, height: 1080,
	});
	const clips = Array.from({ length: 64 }, (_value, index) => createVideoClip({
		id: `clip-${index}`, sourceId: video.id, sequenceId: sequence.id, sequenceStartFrame: index * 2,
		sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1,
	}, { projectSampleRate: 48_000, sequence, source: video }));
	const track = createVideoTrack({ id: 'picture', clipIds: clips.map(({ id }) => id) });
	const base = createFramescaperProjectTimelineImage(PROFILE, {
		id: 'projection-membership', sources: [video], clips, tracks: [track], primarySequenceId: sequence.id,
		sequences: [{ ...sequence, trackIds: [track.id] }],
	});
	const image = createFramescaperBaselineImageFixture({ imageOnly: true });
	const source = image.project.sources.find(value => value.id === image.source.id);
	const clip = image.project.clips.find(value => value.id === image.clip.id);
	assert.ok(source?.kind === 'image' && clip?.kind === 'image');
	const sources = clips.map((_value, index) => ({ ...source, id: `image-${index}`, storageKey: `image-${index}`, name: `Still ${index + 1}` }));
	const stills = sources.map((value, index) => ({ ...clip, id: `still-${index}`, sourceId: value.id,
		sequenceId: sequence.id, sequenceStartFrame: index * 2 + 1, sequenceFrameCount: 1,
	}));
	const orderedIds = clips.flatMap(({ id }, index) => [id, stills[index]!.id]);
	const project = { ...base, sources: [...base.sources, ...sources], clips: [...base.clips, ...stills],
		tracks: base.tracks.map(value => ({ ...value, clipIds: orderedIds })),
	};
	return { ...project, featureRequirements: reconcileFramescaperProjectFeatureRequirementsTimelineImage(PROFILE, project) };
}

test('ordinary video and stills retain authored track order without repeating membership scans', (context) => {
	const project = programme();
	const authoredIds = project.tracks[0]!.clipIds;
	const includes = Array.prototype.includes;
	let scans = 0;
	context.after(() => { Array.prototype.includes = includes; });
	Array.prototype.includes = function (this: readonly unknown[], ...args: Parameters<typeof includes>) {
		if (this[0] === authoredIds[0] && (this.at(-1) === authoredIds.at(-1) || this.at(-1) === authoredIds.at(-2))
			&& /editor-project-(timeline-image|finishing)-runtime\.ts/u.test(new Error().stack ?? '')) scans += 1;
		return Reflect.apply(includes, this, args);
	};
	const runtime = framescaperProjectForRuntimeConsumersTimelineImage(PROFILE, project);
	assert.deepEqual((runtime.tracks as readonly { clipIds: readonly string[] }[])[0]?.clipIds, authoredIds);
	assert.equal(scans, 0);
});

test('images resolve their exact source and title through the runtime projection without a full source search per still', (context) => {
	const project = programme();
	const find = Array.prototype.find;
	let scans = 0;
	context.after(() => { Array.prototype.find = find; });
	Array.prototype.find = function (this: readonly unknown[], ...args: Parameters<typeof find>) {
		if (this.length === project.sources.length && this[0] === project.sources[0]
			&& new Error().stack?.includes('runtimeImageClip')) scans += 1;
		return Reflect.apply(find, this, args);
	};
	const runtime = framescaperProjectForRuntimeConsumersTimelineImage(PROFILE, project);
	const clips = (runtime.clips as readonly Readonly<Record<string, unknown>>[]).filter(clip => clip.kind === 'image');
	assert.equal(clips.length, 64);
	for (const [index, clip] of clips.entries()) {
		assert.equal(clip.sourceId, `image-${index}`);
		assert.equal(clip.title, `Still ${index + 1}`);
		assert.equal(clip.timelineStartFrame, (index * 2 + 1) * 1600);
	}
	assert.equal(scans, 0);
});
