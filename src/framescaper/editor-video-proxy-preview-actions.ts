/* SPDX-License-Identifier: AGPL-3.0-only */

import type { FramescaperVideoProxyActionRuntime, FramescaperVideoProxyPreviewTrust } from './editor-video-proxy-action-runtime.ts';
import type { FramescaperVideoProxyModeRetime } from './editor-video-proxy-use-policy-retime.ts';
import {
	framescaperVideoProxyPressureExceedsThresholds as pressureSelectsProxy,
	snapshotFramescaperVideoProxyPressureRetime as snapshotPressure,
	type FramescaperVideoProxyPressureRetime,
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

interface PreviewSelection<Value> {
	readonly value: Value;
	readonly operation: Promise<void>;
	previous: PreviewSelection<Value> | undefined;
	status: 'pending' | 'applied' | 'failed';
}

const APPLIED_SELECTION = Promise.resolve();

export function createFramescaperVideoProxyPreviewActions(options: VideoProxyPreviewPorts): VideoProxyPreviewActions {
	const modes = new Map<string, PreviewSelection<FramescaperVideoProxyModeRetime>>();
	const pressures = new Map<string, PreviewSelection<Readonly<FramescaperVideoProxyPressureRetime>>>();
	const previewKey = (sourceId: string): string => {
		const projectId = (options.getProject() as Readonly<{ id?: unknown }> | null)?.id;
		return `${typeof projectId === 'string' ? projectId : ''}\u0000${sourceId}`;
	};
	return {
		mode(sourceId: string): FramescaperVideoProxyModeRetime {
			return modes.get(previewKey(identifier(sourceId)))?.value ?? 'auto';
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
			if ((previous?.value ?? 'auto') === mode) return previous?.operation;
			if (mode === 'proxy' && options.canPreviewProxy) {
				const { proxyAttachment } = videoSource(exactProject(options.getProject()), id);
				if (!options.canPreviewProxy(proxyAttachment)) throw createNativeProResProxyPreviewUnavailableError();
			}
			return recordPreviewSelection(modes, key, mode, () => options.refresh(id));
		},
		pressure(sourceId: string): Readonly<FramescaperVideoProxyPressureRetime> | null {
			return pressures.get(previewKey(identifier(sourceId)))?.value ?? null;
		},
		async reportPreviewPressure(
			sourceId: string,
			value: Readonly<FramescaperVideoProxyPressureRetime>,
		): Promise<void> {
			const id = identifier(sourceId);
			const key = previewKey(id);
			const captured = snapshotPressure(value);
			const previous = pressures.get(key);
			const inAuto = (modes.get(key)?.value ?? 'auto') === 'auto';
			if (inAuto && pressureSelectsProxy(previous?.value ?? null) !== pressureSelectsProxy(captured)) {
				return recordPreviewSelection(pressures, key, captured, async () => {
					const { proxyAttachment } = videoSource(exactProject(options.getProject()), id);
					if (proxyAttachment !== null && options.canPreviewProxy?.(proxyAttachment) !== false) await options.refresh(id);
				});
			}
			const pending = inAuto && previous?.status === 'pending' ? previous.operation : undefined;
			return recordPreviewSelection(pressures, key, captured, pending ? () => pending : undefined);
		},
	};
}

/** Hold the optimistic value until its visual refresh succeeds or its predecessor resumes. */
function recordPreviewSelection<Value>(
	selections: Map<string, PreviewSelection<Value>>, key: string, value: Value, apply?: () => Promise<void>,
): Promise<void> {
	if (!apply) {
		selections.set(key, { value, operation: APPLIED_SELECTION, previous: undefined, status: 'applied' });
		return APPLIED_SELECTION;
	}
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const operation = new Promise<void>((complete, fail) => { resolve = complete; reject = fail; });
	const selection: PreviewSelection<Value> = { value, operation, previous: selections.get(key), status: 'pending' };
	selections.set(key, selection);
	const execute = async () => {
		try {
			await apply();
			selection.status = 'applied';
			selection.previous = undefined;
		} catch (error) {
			selection.status = 'failed';
			if (selections.get(key) === selection) {
				let fallback = selection.previous;
				while (fallback?.status === 'failed') fallback = fallback.previous;
				if (fallback) selections.set(key, fallback);
				else selections.delete(key);
			}
			throw error;
		}
	};
	void execute().then(resolve, reject);
	return operation;
}
