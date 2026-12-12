/* SPDX-License-Identifier: AGPL-3.0-only */

import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import type { ProjectFeatureRequirementsManifest } from '../common/editor/project-feature-requirements.ts';
import type { VideoRetimeCurveRational } from '../common/editor/video-retime-curve.ts';
import {
	normalizeVideoRetimeCurveV16,
	type VideoRetimeCurveV16,
	type VideoRetimeCurveV16Binding,
} from '../common/editor/video-retime-v16.ts';
import type { FramescaperProjectRetime } from './editor-project-retime-validation.ts';
import { visitFramescaperRetimeClipCollections } from './editor-project-retime-clip-collections.ts';
import { conformFramescaperVideoRetimeReplacementSnapshots } from './editor-project-retime-retime-replacement.ts';
import { materializeFramescaperNestedVideoRetimeSequence } from './editor-project-sequence-nested-retime.ts';

export type FramescaperVideoRetimeClipScopeRetime = 'timeline' | 'project-bin';

export interface FramescaperVideoRetimeSnapshotRetime {
	readonly id: string;
	readonly retimeMap: VideoRetimeCurveV16;
}

type DataRecord = Record<string, unknown>;

/** Snapshot non-null retime occurrence curves before an inherited projection. */
export function snapshotFramescaperVideoRetimeMapsRetime(
	project: FramescaperProjectRetime,
): readonly FramescaperVideoRetimeSnapshotRetime[] {
	const result: FramescaperVideoRetimeSnapshotRetime[] = [];
	visitClipCollections(project as unknown as DataRecord, (clip, name) => {
		if (dataProperty(clip, 'kind', name) !== 'video') return;
		const retimeMap = normalizeFramescaperVideoRetimeCurveRetime(
			dataProperty(clip, 'retimeMap', name), framescaperVideoRetimeBindingRetime(clip, name),
		);
		if (retimeMap === null) return;
		result.push(Object.freeze({
			id: identifier(dataProperty(clip, 'id', name), `${name}.id`),
			retimeMap,
		}));
	});
	return Object.freeze(result);
}

/** Hide selected-route retime state from dormant common preservation admission. */
export function clearFramescaperVideoRetimeMapsRetime(project: DataRecord): void {
	visitClipCollections(project, (clip, name) => {
		if (dataProperty(clip, 'kind', name) === 'video') clip.retimeMap = null;
	});
	project.featureRequirements = reconcileProjectOwnedFeatureRequirements(
		project,
		project.featureRequirements as ProjectFeatureRequirementsManifest,
	);
}

/** Restore and revalidate every surviving exact occurrence curve after projection. */
function restoreFramescaperVideoRetimeMapsRetime(
	project: DataRecord,
	snapshots: readonly FramescaperVideoRetimeSnapshotRetime[],
	conformedSequences: ReadonlySet<string>,
): void {
	const byId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));
	visitClipCollections(project, (clip, name) => {
		if (dataProperty(clip, 'kind', name) !== 'video') return;
		const snapshot = byId.get(identifier(dataProperty(clip, 'id', name), `${name}.id`));
		if (!snapshot) return;
		const binding = framescaperVideoRetimeBindingRetime(clip, name);
		const sequenceId = String(clip.sequenceId ?? project.primarySequenceId);
		const authoredCount = snapshot.retimeMap.points.at(-1)!.outerFrame;
		const restored = binding.sequenceFrameCount !== authoredCount && conformedSequences.has(sequenceId)
			? materializeFramescaperNestedVideoRetimeSequence({
				retimeMap: snapshot.retimeMap,
				sourceInFrame: binding.sourceInFrame, sourceFrameCount: binding.sourceFrameCount,
				authoredOuterFrameCount: authoredCount, visibleStartOuterFrame: 0, visibleEndOuterFrame: authoredCount,
				materializedOuterFrameCount: binding.sequenceFrameCount,
			})
			: normalizeFramescaperVideoRetimeCurveRetime(snapshot.retimeMap, binding);
		if (restored === null) throw new TypeError(`${name} lost its exact retime video retime map.`);
		clip.retimeMap = restored;
	});
}

/**
 * Rescale surviving curves onto a re-probed source's corrected frame grid.
 *
 * A re-probe replaces the frame grid the curve's source frames were authored
 * against; the same instant of media keeps its time, so every point scales by
 * the exact rate ratio and clamps into the clip's conformed range — the same
 * conformance the clip's own in/out already received. Without this, restoring
 * the snapshot either persists a curve whose frames mean different pictures
 * on the new grid or fails the whole re-probe when they no longer fit.
 */
export function conformFramescaperVideoRetimeSnapshotsForReprobeRetime(
	before: DataRecord,
	commanded: DataRecord,
	command: DataRecord,
	snapshots: readonly FramescaperVideoRetimeSnapshotRetime[],
): readonly FramescaperVideoRetimeSnapshotRetime[] {
	if (snapshots.length === 0) return snapshots;
	let conformed = snapshots;
	for (const sourceId of sourceCommandIds(command, 'source/reprobe')) {
		conformed = conformReprobedSource(before, commanded, sourceId, conformed);
	}
	return conformed;
}

function conformReprobedSource(
	before: DataRecord,
	commanded: DataRecord,
	sourceId: string,
	snapshots: readonly FramescaperVideoRetimeSnapshotRetime[],
): readonly FramescaperVideoRetimeSnapshotRetime[] {
	const oldRate = videoSourceRate(before, sourceId);
	const newRate = videoSourceRate(commanded, sourceId);
	if (!oldRate || !newRate) return snapshots;
	const rateNumerator = BigInt(newRate.num) * BigInt(oldRate.den);
	const rateDenominator = BigInt(newRate.den) * BigInt(oldRate.num);
	const bindings = new Map<string, Readonly<{ start: number; end: number }>>();
	visitClipCollections(commanded, (clip, name) => {
		if (dataProperty(clip, 'kind', name) !== 'video') return;
		if (dataProperty(clip, 'sourceId', name) !== sourceId) return;
		const start = dataProperty(clip, 'sourceInFrame', name) as number;
		const count = dataProperty(clip, 'sourceFrameCount', name) as number;
		bindings.set(identifier(dataProperty(clip, 'id', name), `${name}.id`), Object.freeze({
			start, end: start + count,
		}));
	});
	if (bindings.size === 0) return snapshots;
	return Object.freeze(snapshots.map((snapshot) => {
		const binding = bindings.get(snapshot.id);
		if (!binding) return snapshot;
		const authoredPoints = snapshot.retimeMap.points;
		const points = authoredPoints.map((point) => Object.freeze({
			...point,
			sourceFrame: clampScaledSourceFrame(
				BigInt(point.sourceFrame.num) * rateNumerator,
				BigInt(point.sourceFrame.den) * rateDenominator,
				binding.start,
				binding.end,
			),
		}));
		const segments = snapshot.retimeMap.segments.map((segment, index) => {
			if (segment.mode === 'freeze') return segment;
			const conformedSpan = sourceSpan(points[index]!.sourceFrame, points[index + 1]!.sourceFrame);
			if (conformedSpan.num === 0n) return Object.freeze({ mode: 'freeze' as const });
			if (segment.mode !== 'ramp-forward' && segment.mode !== 'ramp-reverse') return segment;
			const authoredSpan = sourceSpan(authoredPoints[index]!.sourceFrame, authoredPoints[index + 1]!.sourceFrame);
			// Clamping can shorten this ramp independently of the source rate change.
			const numerator = conformedSpan.num * authoredSpan.den;
			const denominator = conformedSpan.den * authoredSpan.num;
			return Object.freeze({
				...segment,
				startVelocity: scaleVelocity(segment.startVelocity, numerator, denominator),
				endVelocity: scaleVelocity(segment.endVelocity, numerator, denominator),
			});
		});
		return Object.freeze({
			id: snapshot.id,
			retimeMap: Object.freeze({
				...snapshot.retimeMap,
				points: Object.freeze(points),
				segments: Object.freeze(segments),
			}),
		});
	}));
}

function sourceCommandIds(command: DataRecord, type: 'source/reprobe' | 'source/rewrite-media'): ReadonlySet<string> {
	const result = new Set<string>();
	const visit = (candidate: DataRecord): void => {
		if (candidate.type === type) {
			result.add(identifier(candidate.sourceId, `${type}.sourceId`));
		} else if (candidate.type === 'batch') {
			if (!Array.isArray(candidate.commands)) throw new TypeError('batch.commands must be an array.');
			candidate.commands.forEach((child, index) => visit(record(child, `batch.commands[${String(index)}]`)));
		}
	};
	visit(command);
	return result;
}

function videoSourceRate(project: DataRecord, sourceId: string): Readonly<{ num: number; den: number }> | null {
	const sources = dataProperty(project, 'sources', 'Framescaper retime project');
	if (!Array.isArray(sources)) return null;
	const source = sources.find((candidate) => (
		candidate && typeof candidate === 'object'
		&& (candidate as DataRecord).id === sourceId && (candidate as DataRecord).kind === 'video'
	)) as DataRecord | undefined;
	const rate = source?.frameRate as Readonly<{ num?: unknown; den?: unknown }> | undefined;
	return rate && Number.isSafeInteger(rate.num) && Number.isSafeInteger(rate.den)
		&& Number(rate.num) > 0 && Number(rate.den) > 0
		? Object.freeze({ num: Number(rate.num), den: Number(rate.den) })
		: null;
}

function scaleVelocity(value: VideoRetimeCurveRational, numerator: bigint, denominator: bigint): VideoRetimeCurveRational {
	return persistedSourceRational(BigInt(value.num) * numerator, BigInt(value.den) * denominator);
}

function sourceSpan(start: VideoRetimeCurveRational, end: VideoRetimeCurveRational) {
	const startDen = BigInt(start.den);
	const endDen = BigInt(end.den);
	const delta = BigInt(end.num) * startDen - BigInt(start.num) * endDen;
	return { num: delta < 0n ? -delta : delta, den: startDen * endDen };
}

function persistedSourceRational(numerator: bigint, denominator: bigint): VideoRetimeCurveRational {
	const divisor = greatestCommonDivisor(numerator, denominator);
	const num = numerator / divisor;
	const den = denominator / divisor;
	if (num > BigInt(Number.MAX_SAFE_INTEGER) || den > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new RangeError('A conformed retime source frame exceeds its exact domain.');
	}
	return Object.freeze({ num: Number(num), den: Number(den) });
}

function clampScaledSourceFrame(
	numerator: bigint,
	denominator: bigint,
	minimum: number,
	maximum: number,
): VideoRetimeCurveRational {
	if (numerator < BigInt(minimum) * denominator) {
		return Object.freeze({ num: minimum, den: 1 });
	}
	if (numerator > BigInt(maximum) * denominator) {
		return Object.freeze({ num: maximum, den: 1 });
	}
	return persistedSourceRational(numerator, denominator);
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
	let a = left;
	let b = right;
	while (b !== 0n) [a, b] = [b, a % b];
	return a;
}

/** Conform for a re-probe, then restore: the one call inherited commands need. */
export function restoreFramescaperVideoRetimeMapsAfterCommandRetime(
	before: DataRecord,
	commanded: DataRecord,
	command: DataRecord,
	snapshots: readonly FramescaperVideoRetimeSnapshotRetime[],
): void {
	if (!snapshots.length) return;
	const conformed = conformFramescaperVideoRetimeSnapshotsForReprobeRetime(
		before, commanded, command, conformFramescaperVideoRetimeReplacementSnapshots(before, commanded, command, snapshots),
	);
	restoreFramescaperVideoRetimeMapsRetime(
		commanded, rebaseRewrittenSourceCurves(before, commanded, command, conformed),
		changedSequenceRates(before, commanded),
	);
}

function changedSequenceRates(before: DataRecord, after: DataRecord): ReadonlySet<string> {
	type Sequence = FramescaperProjectRetime['sequences'][number];
	const previous = new Map((before.sequences as readonly Sequence[]).map(sequence => [sequence.id, sequence.rate]));
	return new Set((after.sequences as readonly Sequence[]).flatMap(sequence => {
		const rate = previous.get(sequence.id);
		return rate && (rate.num !== sequence.rate.num || rate.den !== sequence.rate.den) ? [sequence.id] : [];
	}));
}

/** A lossless trim preserves each occurrence's contiguous source span on a new origin. */
function rebaseRewrittenSourceCurves(
	before: DataRecord, commanded: DataRecord, command: DataRecord,
	snapshots: readonly FramescaperVideoRetimeSnapshotRetime[],
): readonly FramescaperVideoRetimeSnapshotRetime[] {
	if (!snapshots.length) return snapshots;
	const rewritten = sourceCommandIds(command, 'source/rewrite-media');
	if (!rewritten.size) return snapshots;
	const bindings = (project: DataRecord) => {
		const result = new Map<string, Readonly<{ sourceId: string; start: number }>>();
		visitClipCollections(project, (clip, name) => {
			if (dataProperty(clip, 'kind', name) !== 'video') return;
			result.set(identifier(dataProperty(clip, 'id', name), `${name}.id`), {
				sourceId: identifier(dataProperty(clip, 'sourceId', name), `${name}.sourceId`),
				start: dataProperty(clip, 'sourceInFrame', name) as number,
			});
		});
		return result;
	};
	const oldBindings = bindings(before), newBindings = bindings(commanded);
	return snapshots.map(snapshot => {
		const previous = oldBindings.get(snapshot.id), current = newBindings.get(snapshot.id);
		if (!previous || !current || previous.sourceId !== current.sourceId || !rewritten.has(previous.sourceId)) return snapshot;
		const delta = BigInt(current.start) - BigInt(previous.start);
		if (!delta) return snapshot;
		return { ...snapshot, retimeMap: { ...snapshot.retimeMap, points: snapshot.retimeMap.points.map(point => {
			const num = BigInt(point.sourceFrame.num) + delta * BigInt(point.sourceFrame.den);
			if (num < 0n || num > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('A trimmed retime source point exceeds its exact domain.');
			return { ...point, sourceFrame: { num: Number(num), den: point.sourceFrame.den } };
		}) } };
	});
}

export function findFramescaperVideoClipRetime(
	project: DataRecord,
	scope: FramescaperVideoRetimeClipScopeRetime,
	clipId: string,
): DataRecord {
	let result: DataRecord | null = null;
	visitClipCollections(project, (clip, name, candidateScope) => {
		if (candidateScope !== scope || dataProperty(clip, 'id', name) !== clipId) return;
		if (result) throw new RangeError(`Duplicate ${scope} clip ID ${clipId}.`);
		if (dataProperty(clip, 'kind', name) !== 'video') {
			throw new TypeError(`Clip ${clipId} is not a video occurrence.`);
		}
		result = clip;
	});
	if (!result) throw new ReferenceError(`Unknown ${scope} video clip ${clipId}.`);
	return result;
}

export function framescaperVideoRetimeBindingRetime(
	clip: DataRecord,
	name = 'Framescaper retime video clip',
): VideoRetimeCurveV16Binding {
	return Object.freeze({
		sequenceFrameCount: dataProperty(clip, 'sequenceFrameCount', name) as number,
		sourceInFrame: dataProperty(clip, 'sourceInFrame', name) as number,
		sourceFrameCount: dataProperty(clip, 'sourceFrameCount', name) as number,
	});
}

export function normalizeFramescaperVideoRetimeCurveRetime(
	value: unknown,
	binding: VideoRetimeCurveV16Binding,
): VideoRetimeCurveV16 | null {
	return normalizeVideoRetimeCurveV16(value, binding);
}

function visitClipCollections(
	project: DataRecord,
	visit: (clip: DataRecord, name: string, scope: FramescaperVideoRetimeClipScopeRetime) => void,
): void {
	visitFramescaperRetimeClipCollections(project, visit, { record, dataProperty });
}

function record(value: unknown, name: string): DataRecord {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new TypeError(`${name} must be an object.`);
	}
	return value as DataRecord;
}

function dataProperty(value: DataRecord, key: string, name: string): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
		throw new TypeError(`${name}.${key} must be an own enumerable data property.`);
	}
	return descriptor.value;
}

function identifier(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${name} must be a non-empty string.`);
	return value;
}
