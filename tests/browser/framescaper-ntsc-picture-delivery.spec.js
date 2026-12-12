/* SPDX-License-Identifier: AGPL-3.0-only */

import { BufferSource, Input, WEBM } from 'mediabunny';
import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseDropdown, chooseFileAction, disableNativeSavePicker,
	openExportDialog, readDownloadBytes, waitForProjectActivation,
} from './audio-editor-test-helpers.js';
import { createFramescaperProject } from '../../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperScapeNativeRuntime } from '../../src/framescaper/editor-scape-native.ts';

const rate = { num: 30_000, den: 1001 };

test('a one-picture NTSC programme delivers one WebM packet at the sequence rate', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	const archive = await onePictureArchive();
	const chooser = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await chooser).setFiles({
		name: 'One NTSC picture.fscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()),
	});
	await expect(editor.locator('[data-project-name]')).toHaveText('One NTSC picture');
	await waitForProjectActivation(editor);
	const dialog = await openExportDialog(page, editor, { label: 'Export video' });
	await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'WebM video');
	await dialog.getByRole('spinbutton', { name: 'Frame rate', exact: true }).fill('29.97');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toBeVisible({ timeout: 45_000 });

	const input = new Input({ source: new BufferSource(await readDownloadBytes(page, link)), formats: [WEBM] });
	try {
		const track = await input.getPrimaryVideoTrack();
		expect(track).not.toBeNull();
		expect((await track.computePacketStats()).packetCount).toBe(1);
		expect(await track.getFirstTimestamp()).toBe(0);
		expect(await track.computeDuration()).toBeCloseTo(rate.den / rate.num, 3);
	} finally { input.dispose(); }
});

async function onePictureArchive() {
	const project = createFramescaperProject(PROFILE, {
		id: 'one-ntsc-picture', title: 'One NTSC picture', primarySequenceId: 'programme', sampleRate: 48_000,
		visualModel: { generatorSources: [{
			schemaVersion: 1, kind: 'generator', id: 'solid-source', name: 'Solid', width: 64, height: 64,
			frameRate: rate, frameCount: 1, generator: { kind: 'solid', color: '#ff0000ff' },
		}] },
		clips: [{
			schemaVersion: 1, kind: 'generator', id: 'solid', sourceId: 'solid-source', sequenceId: 'programme',
			sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1,
		}],
		tracks: [{ id: 'video', type: 'video', name: 'Video', clipIds: ['solid'] }],
		sequences: [{ id: 'programme', rate, trackIds: ['video'] }],
	});
	const { blob } = await createFramescaperScapeNativeRuntime(PROFILE).exportScapeProject(project, {
		readSourceChunks() { throw new Error('The one-picture generator has no audio source.'); },
		loadMediaAsset() { throw new Error('The one-picture generator has no retained file.'); },
	});
	expect(blob).toBeInstanceOf(Blob);
	return blob;
}
