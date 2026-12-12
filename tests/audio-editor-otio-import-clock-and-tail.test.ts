/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';
import { buildTimelineInterchangeProject } from '../src/common/editor/timeline-interchange-project.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

const rate = { num: 25, den: 1 };
const rt = (value: number, clock = rate.num) => ({ OTIO_SCHEMA: 'RationalTime.1', value, rate: clock });
const range = (start: number, length: number) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start), duration: rt(length) });
const gap = (length: number) => ({ OTIO_SCHEMA: 'Gap.1', source_range: range(0, length) });
const clip = (sourceRange: ReturnType<typeof range> | null, availableRange: ReturnType<typeof range>) => ({
	OTIO_SCHEMA: 'Clip.2', name: 'Camera',
	source_range: sourceRange, active_media_reference_key: 'DEFAULT_MEDIA',
	media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'Camera.mov', available_range: availableRange } },
});
const timeline = (children: readonly unknown[], globalStart: ReturnType<typeof rt> | null = null) => JSON.stringify({
	OTIO_SCHEMA: 'Timeline.1', name: 'Programme', global_start_time: globalStart,
	tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children }] },
});

test('a whole-asset OTIO cut supplies the sequence clock when no origin or trim states one', () => {
	const picture = clip(null, range(90_000, 7));
	const document = parseTimelineInterchange('programme.otio', timeline([picture]));
	assert.deepEqual(document.rate, rate);
	assert.deepEqual(document.tracks[0]?.clips[0]?.sourceStart, { num: 0, den: 1 });
	assert.deepEqual(document.tracks[0]?.clips[0]?.duration, { num: 7, den: 25 });
	const { project } = reopen(document);
	assert.equal(project.clips[0]?.sequenceFrameCount, 7);
	assert.deepEqual(parseTimelineInterchange('programme.otio', timeline([picture], rt(0, 30))).rate, { num: 30, den: 1 });
});

test('OTIO reports trailing gaps that end later than the last retained clip', () => {
	const picture = clip(range(0, 25), range(0, 25));
	const document = parseTimelineInterchange('programme.otio', timeline([gap(25), picture, gap(50)]));
	const { project, report } = reopen(document);
	assert.equal(project.clips[0]?.sequenceStartFrame, 25);
	assert.equal(project.clips[0]?.sequenceFrameCount, 25);
	const loss = report.items.find(({ code }) => code === 'otio.sequence-tail-omitted');
	assert.equal(loss?.disposition, 'omitted');
	assert.deepEqual(loss?.data, { sequenceEnd: { num: 4, den: 1 }, retainedEnd: { num: 2, den: 1 } });
	const noTail = parseTimelineInterchange('programme.otio', timeline([gap(25), picture]));
	assert.ok(!noTail.issues.some(({ code }) => code === 'otio.sequence-tail-omitted'), 'leading gaps retain their timing');
});

function reopen(document: ReturnType<typeof parseTimelineInterchange>) {
	let id = 0;
	const plan = buildTimelineInterchangeProject(document, { createStableId: prefix => [prefix, ++id].join('-') });
	return { project: createFramescaperProject(PROFILE, { ...plan.project, mixer: plan.production.mixer }), report: plan.report };
}
