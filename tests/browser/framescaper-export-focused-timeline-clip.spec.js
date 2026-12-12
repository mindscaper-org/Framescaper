/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, importFiles, openExportDialog } from './audio-editor-test-helpers.js';

test('Current selection is offered for a newly imported timeline clip', async ({ page }) => {
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'Insert.wav', duration: .25 })]);
	const dialog = await openExportDialog(page, editor, { label: 'Export video' });
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Output', exact: true }), 'Current selection');
	await expect(dialog.getByRole('button', { name: 'Output: Current selection', exact: true })).toBeVisible();
});
