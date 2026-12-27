/* SPDX-License-Identifier: AGPL-3.0-only */

import type { PreparedPlaybackActivation } from '../common/editor/controller/source/playback-project-service.ts';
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
