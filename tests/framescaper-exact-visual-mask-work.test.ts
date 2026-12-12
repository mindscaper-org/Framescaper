/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createExactVisualConsumerCore } from '../src/common/editor/unified-exact-render-visual-consumers-core.ts';
import { createUnifiedExactRenderVisualPreviewConsumerV16 } from '../src/common/editor/unified-exact-render-visual-consumers-v16.ts';
import { FRAMESCAPER_FINISHING_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectFinishing } from '../src/framescaper/editor-project-finishing.ts';
import { createFramescaperProjectUnifiedExactRenderPlanV16 } from '../src/framescaper/editor-project-unified-render-plan-v16.ts';
import { createFramescaperVideoExportVisualFreshnessFinishing } from '../src/framescaper/video-export-visual-freshness-finishing.ts';
import { renderAuthority } from './helpers/framescaper-unified-render-project-fixture.ts';

const LAYER_COUNT = 24;
const FRAME_COUNT = 10;
const RATE = { num: 10, den: 1 };

function programme() {
	const trackIds = Array.from({ length: LAYER_COUNT }, (_value, index) => `picture-${index}`);
	const clips = trackIds.map(trackId => ({ schemaVersion: 1, kind: 'generator', sequenceId: 'main-sequence',
		id: `clip-${trackId}`, sourceId: 'solid', sequenceStartFrame: 0, sequenceFrameCount: FRAME_COUNT,
		sourceInFrame: 0, sourceFrameCount: FRAME_COUNT }));
	const presentations = clips.map(({ id }, index) => ({
		schemaVersion: 1, id: `presentation-${id}`, owner: { kind: 'clip', id }, enabled: true,
		opacity: (index + 1) / LAYER_COUNT, blendMode: 'normal', grade: null, processorStackId: null,
		maskMatteIds: [`mask-${id}`],
	}));
	const masks = clips.map(({ id }) => ({
		schemaVersion: 1, id: `mask-${id}`, kind: 'mask', inputs: [], outputNodeId: 'shape',
		nodes: [{ id: 'shape', kind: 'vector-shape', shape: 'rectangle', x: 0, y: 0, width: 0.75, height: 1 }],
	}));
	const project = createFramescaperProjectFinishing(PROFILE, {
		id: 'programme', primarySequenceId: 'main-sequence', clips,
		tracks: trackIds.map((id, index) => ({ id, name: id, type: 'video', clipIds: [clips[index]!.id] })),
		sequences: [{ id: 'main-sequence', rate: RATE, trackIds }],
		visualModel: { maskMattes: masks, generatorSources: [{ schemaVersion: 1, kind: 'generator', id: 'solid', name: 'Solid',
			width: 8, height: 4, frameRate: RATE, frameCount: FRAME_COUNT, generator: { kind: 'solid', color: '#808080ff' } }] },
		finishing: { visualPresentations: presentations },
	});
	const base = renderAuthority(project, FRAME_COUNT);
	const plan = createFramescaperProjectUnifiedExactRenderPlanV16(PROFILE, project, { ...base,
		visualFreshnessByModelId: createFramescaperVideoExportVisualFreshnessFinishing(project, { startFrame: 0, durationFrames: base.sampleDuration }),
	});
	const consumer = createUnifiedExactRenderVisualPreviewConsumerV16(plan);
	const { sequencePosition: _position, ...first } = consumer.resolveFrame({ sequencePosition: 0 });
	assert.equal(first.layers.length, LAYER_COUNT);
	assert.equal(first.ledger.requestedNodeIds.length, LAYER_COUNT * 2);
	assert.deepEqual(first.ledger.consumedNodeIds, first.ledger.requestedNodeIds);
	assert.deepEqual(first.ledger.omittedNodeIds, []);
	assert.deepEqual(first.layers.flatMap(layer => layer.entries.map(({ opacity, masks }) => [opacity, masks[0]?.id])),
		[...presentations].reverse().map(({ opacity, maskMatteIds }) => [opacity, maskMatteIds[0]]));
	return { plan, first, consumer };
}

test('repeated exact frames resolve all active mask node identities without rescanning visual nodes', context => {
	const { first, consumer } = programme();
	const find = Array.prototype.find;
	let maskPredicates = 0;
	const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'find')!;
	context.after(() => { Object.defineProperty(Array.prototype, 'find', descriptor); });
	Object.defineProperty(Array.prototype, 'find', { ...descriptor,
		value(this: unknown[], predicate: (...args: unknown[]) => unknown, receiver?: unknown): unknown {
			const head = this[0];
			if (!head || typeof head !== 'object' || Reflect.get(head, 'kind') !== 'visual' || this.length !== LAYER_COUNT * 2) {
				return Reflect.apply(find, this, [predicate, receiver]) as unknown;
			}
			return Reflect.apply(find, this, [(...args: unknown[]) => {
				maskPredicates++;
				return Reflect.apply(predicate, receiver, args) as unknown;
			}]) as unknown;
		},
	});
	for (let index = 1; index < FRAME_COUNT; index++) {
		const { sequencePosition: _position, ...frame } = consumer.resolveFrame({ sequencePosition: index });
		assert.deepEqual(frame, first);
	}
	context.diagnostic(`Visual node predicates during mask ledger resolution: ${maskPredicates}`);
	assert.equal(maskPredicates, 0);
});

test('repeated exact frames reuse their immutable visual presentations without filtering the track-wide list', context => {
	const { plan, first, consumer } = programme();
	const finishing = plan.nodes.find(node => node.kind === 'finishing');
	assert.ok(finishing);
	const filter = Array.prototype.filter;
	let presentationPredicates = 0;
	const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'filter')!;
	context.after(() => { Object.defineProperty(Array.prototype, 'filter', descriptor); });
	Object.defineProperty(Array.prototype, 'filter', { ...descriptor,
		value(this: unknown[], predicate: (...args: unknown[]) => unknown, receiver?: unknown): unknown {
			if (this !== finishing.visualPresentations) return Reflect.apply(filter, this, [predicate, receiver]) as unknown;
			return Reflect.apply(filter, this, [(...args: unknown[]) => {
				presentationPredicates++;
				return Reflect.apply(predicate, receiver, args) as unknown;
			}]) as unknown;
		},
	});
	for (let index = 1; index < FRAME_COUNT; index++) {
		const { sequencePosition: _position, ...frame } = consumer.resolveFrame({ sequencePosition: index });
		assert.deepEqual(frame, first);
	}
	context.diagnostic(`Visual presentation predicates during frame resolution: ${presentationPredicates}`);
	assert.equal(presentationPredicates, 0);
});

test('a mutable presentation remains live even when its visual nodes are frozen', () => {
	const { plan } = programme();
	const finishing = plan.nodes.find(node => node.kind === 'finishing');
	assert.ok(finishing);
	const visualPresentations = [...finishing.visualPresentations];
	const original = visualPresentations[0]!;
	const consumer = createExactVisualConsumerCore(Object.freeze({
		...plan, nodes: Object.freeze(plan.nodes.map(node => node === finishing
			? Object.freeze({ ...finishing, visualPresentations }) : node)),
	}));
	const opacity = () => consumer.resolveFrame({ sequencePosition: 0 }).layers
		.flatMap(layer => layer.entries).find(entry => entry.modelId === original.owner.id)?.opacity;
	assert.equal(opacity(), original.opacity);
	visualPresentations[0] = { ...original, opacity: 0 };
	assert.equal(opacity(), 0);
});
