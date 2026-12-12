/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeVideoTransitionV1, type VideoTransitionV1 } from '../common/editor/video-transition-v1.ts';

export function retimeFramescaperVideoTransition(transition: VideoTransitionV1, durationFrames: number): VideoTransitionV1 {
	if (transition.durationFrames === durationFrames) return normalizeVideoTransitionV1(transition);
	const scalePosition = (position: Readonly<{ num: number; den: number }>) => scaleRational(
		position.num, position.den, durationFrames, transition.durationFrames,
	);
	return normalizeVideoTransitionV1({
		...transition,
		durationFrames,
		curve: {
			anchors: transition.curve.anchors.map((anchor) => ({ ...anchor, position: scalePosition(anchor.position) })),
			segments: transition.curve.segments.map((segment) => segment.kind !== 'bezier' ? segment : ({
				...segment,
				control1: { ...segment.control1, position: scalePosition(segment.control1.position) },
				control2: { ...segment.control2, position: scalePosition(segment.control2.position) },
			})),
		},
	});
}

function scaleRational(num: number, den: number, numerator: number, denominator: number) {
	let scaledNum = BigInt(num) * BigInt(numerator);
	let scaledDen = BigInt(den) * BigInt(denominator);
	const divisor = gcd(scaledNum < 0n ? -scaledNum : scaledNum, scaledDen);
	scaledNum /= divisor;
	scaledDen /= divisor;
	if (scaledNum > BigInt(Number.MAX_SAFE_INTEGER) || scaledDen > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new RangeError('Scaled transition curve position exceeds the exact rational domain.');
	}
	return Object.freeze({ num: Number(scaledNum), den: Number(scaledDen) });
}

function gcd(left: bigint, right: bigint): bigint {
	let a = left;
	let b = right;
	while (b !== 0n) [a, b] = [b, a % b];
	return a === 0n ? 1n : a;
}
