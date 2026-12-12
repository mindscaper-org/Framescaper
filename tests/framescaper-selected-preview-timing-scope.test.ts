/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { createFramescaperSelectedVisualPreviewSessionFinishing as createSession } from '../src/framescaper/editor-selected-finishing-visual-preview.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';

type Data = Readonly<Record<string, unknown>>;
const timingKey = `video-timing-sha256:${'ab'.repeat(32)}`;

function timeline(idle: boolean) {
	const options = framescaperV20Options();
	const sources = options.sources as readonly Data[];
	const clips = options.clips as readonly Data[];
	const sourceId = idle ? 'bin-vfr' : 'video-source';
	const vfr = { ...sources[0], id: sourceId, timingDecision: { mode: 'exact', rate: { num: 10, den: 1 } },
		characteristics: { backend: 'ffmpeg', pixelAspectRatio: { num: 1, den: 1 } }, timingAsset: {
			encoding: 'soundscaper-video-timing-v1', storageKey: timingKey, sha256: 'ab'.repeat(32),
			sourceSha256: '12'.repeat(32), byteLength: 112, frameCount: 10, timescale: 600, finalFrameDurationTicks: '60',
		} };
	return createFramescaperProjectFinishing(PROFILE, { ...options, sources: idle ? [...sources, vfr] : [vfr, ...sources.slice(1)],
		projectBin: { clips: [{ ...clips[0], id: 'bin-clip', binItemId: 'bin-item', sourceId }] } });
}

test('bin-only video timing does not block the placed CFR picture', async (t) => {
	const project = timeline(true);
	const reads: string[] = [];
	const session = await createSession({ profile: PROFILE, project, width: 16, height: 16,
		store: { loadMediaAsset(key: string) { reads.push(key); return Promise.resolve(null); } } as AudioEditorProjectStore,
		createOutput: () => ({ drawable: {}, write() {}, dispose() {} }),
	});
	assert.ok(session?.renderExact);
	t.after(() => session.close?.());
	assert.deepEqual(reads, []);
});

test('missing timing for placed VFR media is still refused', async () => {
	const reads: string[] = [];
	await assert.rejects(() => createSession({ profile: PROFILE, project: timeline(false), width: 16, height: 16,
		store: { loadMediaAsset(key: string) { reads.push(key); return Promise.resolve(null); } } as AudioEditorProjectStore,
	}), /Video source video-source exact timing is not loaded/u);
	assert.deepEqual(reads, [timingKey]);
});
