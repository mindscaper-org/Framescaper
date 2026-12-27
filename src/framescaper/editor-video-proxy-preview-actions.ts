/* SPDX-License-Identifier: AGPL-3.0-only */

import type { FramescaperVideoProxyActionRuntime, FramescaperVideoProxyPreviewTrust } from './editor-video-proxy-action-runtime.ts';
import type { FramescaperVideoProxyModeRetime, FramescaperVideoProxyPressureRetime } from './editor-video-proxy-use-policy-retime.ts';
import {
	framescaperVideoProxyPressureSelectsProxyRetime as pressureSelectsProxy,
	snapshotFramescaperVideoProxyPressureRetime as snapshotPressure,
} from './editor-video-proxy-pressure-retime.ts';
import { createNativeProResProxyPreviewUnavailableError } from './editor-video-proxy-preview-media-retime.ts';
import { exactProject, identifier, videoSource } from './editor-video-proxy-action-project.ts';

interface VideoProxyPreviewPorts {
	getProject(): unknown;
	refresh(sourceId: string): Promise<void>;
	canPreviewProxy?(attachment: unknown): boolean;
	previewTrust?(sourceId: string, attachment: unknown): FramescaperVideoProxyPreviewTrust;
}

type VideoProxyPreviewActions = Pick<FramescaperVideoProxyActionRuntime, 'mode' | 'setMode' | 'previewTrust' | 'pressure' | 'reportPreviewPressure'>;

interface PreviewModeSelection {
	readonly mode: FramescaperVideoProxyModeRetime;
	readonly operation: Promise<void>;
	previous: PreviewModeSelection | undefined;
	failed: boolean;
}

export function createFramescaperVideoProxyPreviewActions(options: VideoProxyPreviewPorts): VideoProxyPreviewActions {
	const modes = new Map<string, PreviewModeSelection>();
	const pressures = new Map<string, Readonly<FramescaperVideoProxyPressureRetime>>();
	const previewKey = (sourceId: string): string => {
		const projectId = (options.getProject() as Readonly<{ id?: unknown }> | null)?.id;
		return `${typeof projectId === 'string' ? projectId : ''}\u0000${sourceId}`;
	};
	return {
		mode(sourceId: string): FramescaperVideoProxyModeRetime {
			return modes.get(previewKey(identifier(sourceId)))?.mode ?? 'auto';
		},
		previewTrust(sourceIdValue: string): FramescaperVideoProxyPreviewTrust {
			const sourceId = identifier(sourceIdValue);
			const source = videoSource(exactProject(options.getProject()), sourceId);
			if (source.proxyAttachment === null) return 'unavailable';
			return options.previewTrust?.(sourceId, source.proxyAttachment) ?? 'unverified';
		},
		async setMode(sourceId: string, mode: FramescaperVideoProxyModeRetime): Promise<void> {
			const id = identifier(sourceId);
			if (mode !== 'original' && mode !== 'proxy' && mode !== 'auto') {
				throw new RangeError('The Framescaper video-proxy mode is unsupported.');
			}
			const key = previewKey(id);
			const previous = modes.get(key);
			if ((previous?.mode ?? 'auto') === mode) return previous?.operation;
			if (mode === 'proxy' && options.canPreviewProxy) {
				const { proxyAttachment } = videoSource(exactProject(options.getProject()), id);
				if (!options.canPreviewProxy(proxyAttachment)) throw createNativeProResProxyPreviewUnavailableError();
			}
			let resolve!: () => void;
			let reject!: (error: unknown) => void;
			const operation = new Promise<void>((complete, fail) => { resolve = complete; reject = fail; });
			const selection: PreviewModeSelection = { mode, operation, previous, failed: false };
			modes.set(key, selection);
			const refresh = async () => {
				try {
					await options.refresh(id);
					selection.previous = undefined;
				} catch (error) {
					selection.failed = true;
					if (modes.get(key) === selection) {
						let fallback = selection.previous;
						while (fallback?.failed) fallback = fallback.previous;
						if (fallback) modes.set(key, fallback);
						else modes.delete(key);
					}
					throw error;
				}
			};
			void refresh().then(resolve, reject);
			return operation;
		},
		pressure(sourceId: string): Readonly<FramescaperVideoProxyPressureRetime> | null {
			return pressures.get(previewKey(identifier(sourceId))) ?? null;
		},
		async reportPreviewPressure(
			sourceId: string,
			value: Readonly<FramescaperVideoProxyPressureRetime>,
		): Promise<void> {
			const id = identifier(sourceId);
			const key = previewKey(id);
			const captured = snapshotPressure(value);
			const previous = pressures.get(key);
			const before = pressureSelectsProxy(previous ?? null);
			pressures.set(key, captured);
			try {
				if ((modes.get(key)?.mode ?? 'auto') === 'auto' && before !== pressureSelectsProxy(captured)) {
					const { proxyAttachment } = videoSource(exactProject(options.getProject()), id);
					if (proxyAttachment !== null && options.canPreviewProxy?.(proxyAttachment) !== false) await options.refresh(id);
				}
			} catch (error) {
				if (pressures.get(key) === captured) {
					if (previous === undefined) pressures.delete(key);
					else pressures.set(key, previous);
				}
				throw error;
			}
		},
	};
}
