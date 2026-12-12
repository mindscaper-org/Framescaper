/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createVideoSource } from '../../src/common/editor/project-media-factory.ts';
import { canonicalizeNativeMediaPlan, fingerprintNativeMediaPlan } from '../../src/common/editor/native-media-plan-canonical-form.ts';
import { currentFramescaperNativeRenderPlanNativeMedia } from '../../src/framescaper/editor-native-render-input-admission.ts';
import { FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE } from '../../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperNativeRenderPlanAuthorityNativeMedia } from '../../src/framescaper/editor-native-render-plan-authority.ts';
import { createFramescaperProjectNativeMedia } from '../../src/framescaper/editor-project-native-media.ts';
import { createFramescaperProjectUnifiedExactRenderPlanNativeMedia } from '../../src/framescaper/editor-project-unified-render-plan-native-media.ts';

type Result = Readonly<{ status: number | null; stdout: string; stderr: string }>;

export function assertNativeNtscCarrierParity(sourceSha256: string, admit: (plan: unknown) => Result): void {
	const rate = { num: 30_000, den: 1001 };
	const options = {
		id: 'native-ntsc', title: 'Native NTSC', primarySequenceId: 'main',
		sources: [createVideoSource({
			id: 'camera', name: 'Camera', storageKey: 'camera', mimeType: 'video/mp4',
			contentSha256: sourceSha256, sampleFrameCount: 9610, sourceFrameCount: 6, frameRate: rate,
			width: 1920, height: 1080,
		})],
		clips: [{ id: 'camera-clip', kind: 'video', sourceId: 'camera', title: 'Camera', sequenceId: 'main',
			sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1 }],
		tracks: [{ id: 'picture', name: 'Picture', type: 'video', clipIds: ['camera-clip'] }],
		sequences: [{ id: 'main', rate, trackIds: ['picture'] }],
	};
	const project = createFramescaperProjectNativeMedia(PROFILE, options);
	const unmanaged = createFramescaperProjectNativeMedia(PROFILE, { ...options,
		finishing: { sourceColorInterpretations: project.videoSourceColorInterpretations.map(
			(value) => ({ ...value, provenance: 'legacy-unmanaged-encoded' }),
		) },
	});
	const build = (authority: Parameters<typeof createFramescaperProjectUnifiedExactRenderPlanNativeMedia>[2], activeProject = project) => createFramescaperProjectUnifiedExactRenderPlanNativeMedia(
		PROFILE, activeProject, authority,
	);
	const aligned = build(createFramescaperNativeRenderPlanAuthorityNativeMedia(project));
	assert.equal(aligned.timebase.pictureCadence, 'sequence-grid-v1');
	assert.equal(aligned.timebase.sampleDuration, 1602);
	assert.equal(aligned.output.frameCount, 1);
	const nativeAligned = admit(aligned);
	assert.equal(nativeAligned.status, 0, nativeAligned.stderr);
	assert.equal(nativeAligned.stdout, '14|carrier|unified-exact-v14-graph\n');
	const direct = build(createFramescaperNativeRenderPlanAuthorityNativeMedia(unmanaged), unmanaged);
	assert.equal(admit(direct).stdout, '14|original-only|unified-exact-v14-graph\n');
	const legacy = build(createFramescaperNativeRenderPlanAuthorityNativeMedia(project, undefined, 1602));
	assert.equal(legacy.timebase.pictureCadence, undefined);
	assert.equal(legacy.output.frameCount, 2);
	const nativeLegacy = admit(legacy);
	assert.equal(nativeLegacy.status, 0, nativeLegacy.stderr);
	assert.equal(nativeLegacy.stdout, '14|carrier|unified-exact-v14-graph\n');
	for (const plan of [aligned, legacy]) {
		const planPayload = canonicalizeNativeMediaPlan(plan);
		const planFingerprint = fingerprintNativeMediaPlan(plan).sha256;
		const rebuilt = currentFramescaperNativeRenderPlanNativeMedia(PROFILE, project, {
			planPayload, planFingerprint, projectId: String(project.id), projectRevision: Number(project.revision),
		});
		assert.equal(canonicalizeNativeMediaPlan(rebuilt), planPayload);
	}
	const different = build({ ...createFramescaperNativeRenderPlanAuthorityNativeMedia(project, undefined, 1602),
		outputRate: { num: 25, den: 1 } });
	assert.equal(different.output.frameCount, 1);
	assert.equal(admit(different).status, 0);
	const wrongCount = admit({ ...aligned, output: { ...aligned.output, frameCount: 2 } });
	assert.equal(wrongCount.status, 65);
	assert.match(wrongCount.stderr, /picture cadence disagrees/u);
	const wrongGrid = admit({ ...different, timebase: { ...different.timebase, pictureCadence: 'sequence-grid-v1' } });
	assert.equal(wrongGrid.status, 65);
	assert.match(wrongGrid.stderr, /picture cadence disagrees/u);
}
