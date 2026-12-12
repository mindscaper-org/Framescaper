/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseNestedCommandAction, closeWorkspacePanel } from './audio-editor-test-helpers.js';

test('a 120 fps timeline can seek to frame 100 by editing the playhead digits', async ({ page }) => {
	const editor = await bootEditor(page, '/framescaper/en/');
	await page.locator('[data-sidebar] [data-workspace-select]').selectOption('video-editor');
	await expect(editor).toHaveAttribute('data-workspace-preset', 'video-editor');
	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Project properties']);
	const properties = editor.locator('[data-workspace-panel="metadata"]');
	await properties.getByRole('tab', { name: 'Sequence timing', exact: true }).click();
	const rate = properties.getByRole('combobox', { name: 'Frame rate', exact: true });
	await rate.selectOption('custom');
	const customRate = properties.getByRole('textbox', { name: 'Custom frame rate', exact: true });
	await customRate.fill('120');
	await customRate.press('Enter');
	await expect(rate).toHaveAttribute('data-sequence-rate', '120/1');
	await closeWorkspacePanel(editor, 'metadata');

	const playhead = editor.getByRole('group', { name: 'Playhead', exact: true });
	await playhead.focus();
	await page.keyboard.press('Enter');
	for (let digit = 0; digit < 6; digit++) await page.keyboard.press('ArrowRight');
	await page.keyboard.press('1');
	await page.keyboard.press('Enter');
	await expect(editor.locator('[data-sequence-timecode]')).toHaveAttribute('data-sequence-timecode', '00:00:00:100');
});
