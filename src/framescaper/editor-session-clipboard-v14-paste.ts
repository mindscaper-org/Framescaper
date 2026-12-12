/* SPDX-License-Identifier: AGPL-3.0-only */

import { snapshotInertEditorCommand } from '../common/editor/commands/editor-command-snapshot.ts';
import type { CurrentAudioEditorMutationCommandV2 } from '../common/editor/commands/clipboard-command-v2.ts';
import { normalizeAudioEditorClipboardDescriptorV7, type AudioEditorClipboardV7 } from '../common/editor/commands/clipboard-codec-v7.ts';
import { CUBE_LUT_PROFILE_EFFECT_TYPE_V1 } from '../common/editor/video-cube-lut-profile-v1.ts';
import { FRAMESCAPER_TIMELINE_IMAGE_PROJECT_RUNTIME_PROFILE } from './editor-domain-runtime-profile.ts';
import type { FramescaperProjectCommand } from './editor-project-commands.ts';
import { prepareFramescaperSessionClipboardPasteV13, type FramescaperSessionClipboardPasteV13 } from './editor-session-clipboard-v13-paste.ts';
import { framescaperClipboardDescriptorMetadataProjectionV14, framescaperClipboardProjectMetadataProjectionV14 } from './editor-session-clipboard-resource-projection-v14.ts';
import { normalizeFramescaperSessionClipboardV14, framescaperSessionClipboardMetadataProjectionV14, type FramescaperSessionClipboardV14 } from './editor-session-clipboard-v14.ts';

type DataRecord = Record<string, unknown>;
export interface FramescaperSessionClipboardPasteV14 extends Omit<FramescaperSessionClipboardPasteV13, 'command' | 'foundationCommand'> {
	readonly command: FramescaperProjectCommand;
	readonly foundationCommand: FramescaperProjectCommand;
	readonly cubeLuts: FramescaperSessionClipboardV14['cubeLuts'];
}

/** Existing rich metadata allocation is resource-free and transient. Restore
 * the single complete descriptor and its already allocated effect IDs before
 * the named current command owner admits/publishes any authored leaf. */
export function prepareFramescaperSessionClipboardPasteV14(profile: unknown, project: unknown, value: unknown,
	baseValue: CurrentAudioEditorMutationCommandV2, createId: (prefix?: string) => string): FramescaperSessionClipboardPasteV14 {
	const metadataProject = framescaperClipboardProjectMetadataProjectionV14(profile, project);
	const clipboard = normalizeFramescaperSessionClipboardV14(value);
	const base = snapshotInertEditorCommand(baseValue, 'Frame14 clipboard command');
	const pastes = collectPasteCommands(base);
	if (pastes.length !== 1) throw new RangeError('Frame14 paste requires exactly one clipboard command.');
	const paste = pastes[0]!;
	const descriptor = normalizeAudioEditorClipboardDescriptorV7(paste.clipboard);
	if (JSON.stringify(descriptor) !== JSON.stringify(clipboard.descriptor)) throw new RangeError('The Frame14 clipboard and paste descriptors must match exactly.');
	const ids = paste.videoEffectIds as Readonly<Record<string, readonly string[]>>;
	paste.clipboard = framescaperClipboardDescriptorMetadataProjectionV14(descriptor);
	paste.videoEffectIds = Object.fromEntries(descriptor.tracks.flatMap(track => track.clips.map(clip => {
		const key = clip.key as string;
		const effects = (clip.videoEffects ?? []) as readonly Readonly<Record<string, unknown>>[];
		return [key, effects.flatMap((effect, index) => effect.type === CUBE_LUT_PROFILE_EFFECT_TYPE_V1 ? [] : [ids[key]?.[index]])];
	})));
	const prepared = prepareFramescaperSessionClipboardPasteV13(FRAMESCAPER_TIMELINE_IMAGE_PROJECT_RUNTIME_PROFILE,
		metadataProject, framescaperSessionClipboardMetadataProjectionV14(clipboard), base, createId);
	return Object.freeze({ ...prepared,
		command: restoreCommand(prepared.command, descriptor, ids),
		foundationCommand: restoreCommand(prepared.foundationCommand, descriptor, ids), cubeLuts: clipboard.cubeLuts });
}

function restoreCommand(value: unknown, descriptor: AudioEditorClipboardV7,
	ids: Readonly<Record<string, readonly string[]>>): FramescaperProjectCommand {
	const command = structuredClone(value) as DataRecord;
	const full = new Map(descriptor.tracks.flatMap(track => track.clips.map(clip => [clip.key, clip] as const)));
	for (const paste of collectPasteCommands(command)) {
		const projected = paste.clipboard as AudioEditorClipboardV7;
		const tracks = projected.tracks.map(track => ({ ...track, clips: track.clips.map(clip => {
				const original = full.get(clip.key);
				if (!original) throw new ReferenceError('Frame14 prepared paste lost its descriptor binding.');
				return { ...clip, ...(original.videoEffects === undefined ? {} : { videoEffects: original.videoEffects }),
					...(original.videoKeyframes === undefined ? {} : { videoKeyframes: original.videoKeyframes }) };
			}) }));
		paste.clipboard = normalizeAudioEditorClipboardDescriptorV7({ ...projected, schemaVersion: 7, tracks });
		paste.videoEffectIds = Object.fromEntries(projected.tracks.flatMap(track => track.clips.flatMap(clip =>
			Object.hasOwn(ids, clip.key as string) ? [[clip.key, ids[clip.key as string]]] : [])));
	}
	return command as FramescaperProjectCommand;
}

function collectPasteCommands(value: unknown): DataRecord[] {
	const matches: DataRecord[] = [], stack = [value];
	while (stack.length > 0) {
		const command = stack.pop() as DataRecord;
		if (command.type === 'batch') for (const child of command.commands as readonly unknown[]) stack.push(child);
		if (command.type === 'clipboard/paste') matches.push(command);
	}
	return matches;
}
