/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_VIDEO_CLIP_COMPOSITION } from '../src/common/editor/video-clip-composition.ts';
import { createDefaultDissolveVideoTransitionV1 } from '../src/common/editor/video-transition-registry.ts';
import type { VideoRenderDescription } from '../src/common/editor/video-render-description.ts';
import { createVideoCompositionCommitCommand } from '../src/common/editor/ui/video-composition-dialog-model.ts';
import { resolveVideoCompositionIntervals } from '../src/common/editor/video-timeline.js';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createEditorProjectRuntimeSelection } from '../src/framescaper/editor-project-runtime-selection.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { transitionProjectOptions } from './helpers/framescaper-unified-render-project-fixture.ts';

type Data = Record<string, unknown>;

for (const selectedId of ['incoming-clip', 'outgoing-clip']) test(`editing ${selectedId} keeps both connected dissolves renderable in one history entry`, () => {
	const options = transitionProjectOptions();
	const clips = options.clips as Data[];
	clips.push({ ...clips.at(-1), id: 'last-clip', sequenceStartFrame: 12 },
		{ ...clips.at(-1), id: 'separate-clip', sequenceStartFrame: 22 });
	const track = (options.tracks as Data[])[0]!;
	track.clipIds = ['outgoing-clip', 'incoming-clip', 'last-clip', 'separate-clip'];
	const transitions = options.videoTransitionsByTrackId as Record<string, unknown[]>;
	transitions['video-track']!.push(createDefaultDissolveVideoTransitionV1({ id: 'last-dissolve',
		outgoingClipId: 'incoming-clip', incomingClipId: 'last-clip', durationFrames: 4 }));
	const project = createFramescaperProject(PROFILE, options);
	const runtime = createEditorProjectRuntimeSelection(PROFILE);
	const canvas = { width: 1920, height: 1080 };
	assert.doesNotThrow(() => resolveVideoCompositionIntervals(runtime.projectForRuntimeConsumers(project), { renderCanvas: canvas }));
	const composition = { ...DEFAULT_VIDEO_CLIP_COMPOSITION, opacity: 0.5, blendMode: 'screen' as const, compositingOrder: 3 };
	const command = createVideoCompositionCommitCommand(project, selectedId, DEFAULT_VIDEO_CLIP_COMPOSITION, composition);
	const history = runtime.executeCommand(runtime.createHistory(project), command);
	const edited = history.present;
	assert.equal(edited.revision, project.revision + 1);
	const intervals = resolveVideoCompositionIntervals(runtime.projectForRuntimeConsumers(edited), { renderCanvas: canvas });
	const pairs = intervals.flatMap(interval => interval.layers).filter(layer => layer.clips.length === 2);
	assert.equal(pairs.length, 2);
	assert.deepEqual(pairs.map(layer => layer.clips.map((clip: Readonly<{ renderDescription?: VideoRenderDescription | null }>) =>
		[clip.renderDescription?.blendMode, clip.renderDescription?.compositingOrder])),
		[[['screen', 3], ['screen', 3]], [['screen', 3], ['screen', 3]]]);
	for (const clip of edited.clips.filter(clip => clip.kind === 'video')) {
		assert.deepEqual(clip.videoComposition, clip.id === selectedId ? composition
			: clip.id === 'separate-clip' ? DEFAULT_VIDEO_CLIP_COMPOSITION : { ...composition, opacity: 1 });
	}
	assert.deepEqual(runtime.undo(history).present.clips, project.clips);
});
