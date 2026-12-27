/* SPDX-License-Identifier: AGPL-3.0-only */

import type { PreparedPlaybackActivation } from '../common/editor/controller/source/playback-project-service.ts';
import type { VideoTimingMediaStore } from '../common/editor/video-timing-storage.ts';
import { acquireVideoTimingIndex, type RuntimeVideoTimingIndex, type VideoTimingIndexLease } from '../common/editor/video-source-time.ts';

export function acquireFramescaperActivationTiming(
	prepared: readonly { source: object; index: RuntimeVideoTimingIndex }[],
	inherited: PreparedPlaybackActivation | void = undefined,
	signal?: AbortSignal,
): PreparedPlaybackActivation | void {
	const leases: VideoTimingIndexLease[] = [];
	function release(): void {
		try {
			while (leases.length) leases.pop()!.release();
		} finally {
			inherited?.release();
		}
	}
	try {
		signal?.throwIfAborted();
		for (const { source, index } of prepared) leases.push(acquireVideoTimingIndex(source, index));
	} catch (error) {
		release();
		throw error;
	}
	if (leases.length || inherited) return Object.freeze({ release });
}

/** Share immutable body reads during one activation while each source verifies its own reference. */
export function shareFramescaperActivationTimingReads(
	store: Pick<VideoTimingMediaStore, 'loadMediaAsset'>,
	references: readonly unknown[],
): Pick<VideoTimingMediaStore, 'loadMediaAsset'> {
	const remainingReads = new Map<string, number>();
	for (const reference of references) {
		const key = (reference as { storageKey?: unknown } | null | undefined)?.storageKey;
		if (typeof key === 'string') remainingReads.set(key, (remainingReads.get(key) ?? 0) + 1);
	}
	const sharedReads = new Map<string, PromiseLike<unknown>>();
	return {
		loadMediaAsset(key, options) {
			const pending = sharedReads.get(key) ?? store.loadMediaAsset(key, options);
			const remaining = remainingReads.get(key) ?? 0;
			if (remaining > 1) {
				remainingReads.set(key, remaining - 1);
				sharedReads.set(key, pending);
			} else {
				sharedReads.delete(key);
			}
			return pending;
		},
	};
}
