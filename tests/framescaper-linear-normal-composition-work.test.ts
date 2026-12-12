/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { compositeLinearPremultipliedRgbaSpanV1 } from '../src/common/editor/imaging/linear-rgba-composite-v1.ts';

const clamp = (value: number) => Math.max(0, Math.min(1, value));

test('normal exact composition reads stored backdrop components only once and keeps the exact span', context => {
	const output = new Float64Array(64 * 4);
	const foreground = new Float64Array(output.length);
	for (let offset = 0; offset < output.length; offset += 4) {
		const targetAlpha = (offset % 44) / 40, sourceAlpha = (offset % 28) / 24;
		output.set([0.125 * targetAlpha, 0.6 * targetAlpha, 0.87 * targetAlpha, targetAlpha], offset);
		foreground.set([0.8125 * sourceAlpha, 0.5 * sourceAlpha, 0.05 * sourceAlpha, sourceAlpha], offset);
	}
	const expected = output.slice();
	for (let offset = 0; offset < expected.length; offset += 4) {
		const targetAlpha = expected[offset + 3]!, sourceAlpha = foreground[offset + 3]!;
		for (let channel = 0; channel < 3; channel++) {
			const index = offset + channel;
			const source = sourceAlpha > 1e-12 ? foreground[index]! / sourceAlpha : 0;
			expected[index] = clamp((1 - sourceAlpha) * expected[index]!
				+ sourceAlpha * ((1 - targetAlpha) * source + targetAlpha * source));
		}
		expected[offset + 3] = sourceAlpha + targetAlpha * (1 - sourceAlpha);
	}
	let backdropReads = 0;
	const observed = new Proxy(output, { get(target, property) {
		if (typeof property === 'string' && /^\d+$/u.test(property) && Number(property) % 4 !== 3) backdropReads++;
		return Reflect.get(target, property, target) as unknown;
	} });
	compositeLinearPremultipliedRgbaSpanV1(observed, foreground, 'normal');
	assert.deepEqual(output, expected);
	context.diagnostic(`${backdropReads} backdrop colour reads across ${output.length / 4} exact pixels`);
	assert.equal(backdropReads, output.length / 4 * 3);
});
