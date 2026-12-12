/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { exportProjectFcpxml, exportProjectOtio } from '../src/common/editor/controller/export/interchange-export-action.ts';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { parseTimelineInterchange } from '../src/common/editor/timeline-interchange-import.ts';
import { buildTimelineInterchangeProject } from '../src/common/editor/timeline-interchange-project.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

const sampleRate = 48_000;
const cameraRate = { num: 50, den: 1 };

for (const [format, deliver] of [['otio', exportProjectOtio], ['fcpxml', exportProjectFcpxml]] as const) {
	test(`ordinary ${format} delivery keeps the untrimmed extent of a mixed-rate camera source`, async () => {
		const source = createVideoSource({ id: 'camera', name: 'Camera.mov', storageKey: 'camera-original',
			mimeType: 'video/quicktime', sampleFrameCount: 5 * sampleRate, sourceFrameCount: 250,
			frameRate: cameraRate, width: 192, height: 108 });
		const original = createFramescaperProject(PROFILE, { id: 'offline-round-trip', sampleRate, sources: [source],
			sequences: [{ id: 'main-sequence', rate: { num: 25, den: 1 }, trackIds: ['picture'] }],
			tracks: [{ id: 'picture', type: 'video', clipIds: ['shot'] }],
			clips: [{ id: 'shot', kind: 'video', title: 'Select', sourceId: source.id, sequenceId: 'main-sequence',
				sequenceStartFrame: 25, sequenceFrameCount: 25, sourceInFrame: 51, sourceFrameCount: 50 }],
		});
		const result = await deliver({ getProject: () => original, state: {} });
		assert.ok(result);
		const document = parseTimelineInterchange(result.fileName, result.text);
		assert.deepEqual(document.media[0]?.rate, cameraRate);
		assert.deepEqual(document.media[0]?.duration, { num: 5, den: 1 });
		assert.deepEqual(document.tracks[0]?.clips[0]?.sourceStart, { num: 51, den: 50 });
		let id = 0;
		const plan = buildTimelineInterchangeProject(document, { createStableId: prefix => [prefix, ++id].join('-') });
		const reopened = createFramescaperProject(PROFILE, { ...plan.project, mixer: plan.production.mixer });
		const camera = reopened.sources[0];
		const cut = reopened.clips[0];
		assert.ok(camera?.kind === 'video' && cut?.kind === 'video');
		assert.equal(camera.sourceFrameCount, 250);
		assert.equal(cut.sourceInFrame, 51);
		assert.equal(cut.sequenceFrameCount, 25);
		assert.ok(plan.report.items.some(({ code }) => code === `${format}.media-missing`));
	});
}
