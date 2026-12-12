/* SPDX-License-Identifier: AGPL-3.0-only */

import type {
	WebVcrCaptureStateRequestV1,
	WebVcrCapability,
	WebVcrCapabilityReason,
	WebVcrDispatchResultV1,
	WebVcrHostCaptureState,
	WebVcrNormalizedCrop,
	WebVcrResolution,
	WebVcrSessionReferenceV1,
	WebVcrSnapshot,
	WebVcrTargetSummary,
} from './framescaper-web-vcr-contract.ts';
import type {
	FramescaperWebVcrElectronWindow,
	FramescaperWebVcrRuntimeBrowserSession,
} from './framescaper-web-vcr-electron-window.ts';
import type { FramescaperWebVcrCaptureAuthorityV1 } from './framescaper-web-vcr-capture-authority.ts';
import type { FramescaperWebVcrHostLifecycleV1 } from './framescaper-web-vcr-host.ts';
import type {
	FramescaperWebVcrTargetObserverV1,
	createFramescaperWebVcrTargetObserverV1,
} from './framescaper-web-vcr-target-observer.ts';
import { admitFramescaperWebVcrUrl } from './framescaper-web-vcr-security-policy.ts';

export interface FramescaperWebVcrRuntimeOptionsV1 {
	readonly productId: string;
	readonly enabled: boolean;
	readonly unavailableReason?: WebVcrCapabilityReason;
	readonly now: () => number;
	readonly createOpaqueId: () => string;
	readonly createWindow: (value: unknown) => FramescaperWebVcrElectronWindow;
	readonly browserSession: FramescaperWebVcrRuntimeBrowserSession;
	readonly createTargetObserver?: typeof createFramescaperWebVcrTargetObserverV1;
	readonly emitSnapshot: (owner: object, snapshot: Readonly<WebVcrSnapshot>) => void;
}

export interface FramescaperWebVcrRuntimeSessionV1 {
	readonly owner: object;
	readonly reference: Readonly<WebVcrSessionReferenceV1>;
	readonly window: FramescaperWebVcrElectronWindow;
	readonly observer: FramescaperWebVcrTargetObserverV1;
	readonly popups: Set<FramescaperWebVcrElectronWindow>;
	resolution: WebVcrResolution;
	captureState: WebVcrHostCaptureState | 'failed';
	visible: boolean;
	aspect: WebVcrSnapshot['aspect'];
	crop: Readonly<WebVcrNormalizedCrop>;
	autoCrop: boolean;
	monitorMuted: boolean;
	autoStop: boolean;
	activeRecordingToken: string | null;
	targetEndedRecordingToken: string | null;
	captureTransitionPending: boolean;
	captureTransitionInvalidated: boolean;
	navigation: WebVcrSnapshot['navigation'];
	target: Readonly<WebVcrTargetSummary> | null;
	failure: string | null;
}

export type FramescaperWebVcrRuntimePreferencesV1 = Pick<FramescaperWebVcrRuntimeSessionV1,
	'aspect' | 'crop' | 'autoCrop' | 'monitorMuted' | 'autoStop'>;

export function createFramescaperWebVcrRuntimeSessionStateV1(
	guest: Pick<FramescaperWebVcrRuntimeSessionV1, 'owner' | 'reference' | 'window' | 'observer' | 'resolution'>,
	preferences?: Readonly<FramescaperWebVcrRuntimePreferencesV1>,
): FramescaperWebVcrRuntimeSessionV1 {
	return {
		...guest,
		popups: new Set(),
		captureState: 'ready',
		visible: true,
		aspect: preferences?.aspect ?? 'free',
		crop: preferences?.crop ?? Object.freeze({ x: 0, y: 0, width: 1, height: 1 }),
		autoCrop: preferences?.autoCrop ?? true,
		monitorMuted: preferences?.monitorMuted ?? false,
		autoStop: preferences?.autoStop ?? false,
		activeRecordingToken: null,
		targetEndedRecordingToken: null,
		captureTransitionPending: false,
		captureTransitionInvalidated: false,
		navigation: Object.freeze({
			generation: 1, url: 'about:blank', canGoBack: false, canGoForward: false, isLoading: false,
		}),
		target: null,
		failure: null,
	};
}

const TRANSITIONS: Readonly<Record<WebVcrHostCaptureState, readonly WebVcrHostCaptureState[]>> = Object.freeze({
	ready: Object.freeze<WebVcrHostCaptureState[]>(['preparing']),
	preparing: Object.freeze<WebVcrHostCaptureState[]>(['recording', 'finalizing', 'recovery']),
	recording: Object.freeze<WebVcrHostCaptureState[]>(['finalizing', 'recovery']),
	finalizing: Object.freeze<WebVcrHostCaptureState[]>(['ready', 'recovery']),
	recovery: Object.freeze<WebVcrHostCaptureState[]>(['ready']),
});
const commandLoadGenerations = new WeakMap<FramescaperWebVcrRuntimeSessionV1, number>();

export function webVcrCaptureStateTransitionAllowed(
	current: FramescaperWebVcrRuntimeSessionV1['captureState'],
	next: WebVcrCaptureStateRequestV1['state'],
): boolean {
	return current !== 'failed' && TRANSITIONS[current].includes(next);
}

export function framescaperWebVcrSnapshotResult(
	snapshot: Readonly<WebVcrSnapshot>,
): Readonly<WebVcrDispatchResultV1> {
	return Object.freeze({ version: 1, kind: 'snapshot', snapshot });
}

export async function finishFramescaperWebVcrBrowserDataClearV1(
	clearing: Promise<void>,
	options: Readonly<{
		isCurrent(): boolean;
		closed(): Readonly<WebVcrSnapshot>;
		emitClosed(snapshot: Readonly<WebVcrSnapshot>): void;
		replace(): Promise<Readonly<WebVcrSnapshot> | null>;
	}>,
): Promise<Readonly<WebVcrDispatchResultV1>> {
	const superseded = (storageCleared: boolean) => Object.freeze({
		version: 1 as const, kind: 'data-clear-superseded' as const, snapshot: options.closed(), storageCleared,
	});
	try { await clearing; }
	catch (error) {
		if (!options.isCurrent()) return superseded(false);
		options.emitClosed(options.closed());
		throw error;
	}
	if (!options.isCurrent()) return superseded(true);
	try {
		const replacement = await options.replace();
		return replacement && options.isCurrent() ? framescaperWebVcrSnapshotResult(replacement) : superseded(true);
	} catch (error) {
		if (!options.isCurrent()) return superseded(true);
		throw error;
	}
}

export function configureFramescaperWebVcrRuntimePopupV1(
	state: FramescaperWebVcrRuntimeSessionV1,
	popup: FramescaperWebVcrElectronWindow,
	recover: (message: string) => void,
): void {
	popup.webContents.setAudioMuted(true);
	popup.webContents.setWindowOpenHandler(() => Object.freeze({ action: 'deny' }));
	const preventUnsafe = (...args: unknown[]): void => {
		const navigation = framescaperWebVcrPreventableNavigation(args);
		if (!navigation) return;
		if (framescaperWebVcrCaptureSetupLocked(state)) {
			navigation.prevent();
			recover('Authentication popup navigation was attempted during capture.');
			return;
		}
		let allowed = state.captureState === 'ready';
		try { if (admitFramescaperWebVcrUrl(navigation.url).url === 'about:blank') allowed = false; } catch { allowed = false; }
		if (!allowed) navigation.prevent();
	};
	popup.webContents.on('will-navigate', preventUnsafe);
	popup.webContents.on('will-redirect', preventUnsafe);
	popup.webContents.on('render-process-gone', () => popup.destroy());
}

export function liveFramescaperWebVcrPopupCount(state: FramescaperWebVcrRuntimeSessionV1): number {
	let count = 0;
	for (const popup of state.popups) {
		if (popup.isDestroyed()) state.popups.delete(popup);
		else count += 1;
	}
	return count;
}

export function validateFramescaperWebVcrRuntimeOptionsV1(
	value: FramescaperWebVcrRuntimeOptionsV1,
): FramescaperWebVcrRuntimeOptionsV1 {
	if (!value || typeof value !== 'object' || typeof value.productId !== 'string'
		|| typeof value.enabled !== 'boolean' || typeof value.now !== 'function'
		|| (value.unavailableReason !== undefined && typeof value.unavailableReason !== 'string')
		|| typeof value.createOpaqueId !== 'function' || typeof value.createWindow !== 'function'
		|| !value.browserSession || typeof value.browserSession.clearAuthCache !== 'function'
		|| typeof value.browserSession.clearCache !== 'function'
		|| typeof value.browserSession.clearStorageData !== 'function'
		|| (value.createTargetObserver !== undefined && typeof value.createTargetObserver !== 'function')
		|| typeof value.emitSnapshot !== 'function') {
		throw new TypeError('Web VCR runtime seams are invalid.');
	}
	return value;
}

export function framescaperWebVcrReference(value: unknown, label: string): object {
	if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
		throw new TypeError(`Web VCR ${label} must be a reference.`);
	}
	return value;
}

export function assertFramescaperWebVcrBrowserMutationIdle(
	state: FramescaperWebVcrRuntimeSessionV1,
): void {
	if (state.captureState !== 'ready' || state.captureTransitionPending) {
		throw new Error('Web VCR browser mutation is locked during capture.');
	}
}

export function assertFramescaperWebVcrCaptureReady(
	state: FramescaperWebVcrRuntimeSessionV1,
): void {
	if (state.captureState !== 'ready' || state.captureTransitionPending || state.navigation.isLoading
		|| !state.visible || state.window.isDestroyed()) {
		throw new Error('Web VCR guest is not idle, settled, and visible for capture.');
	}
}

export function assertFramescaperWebVcrResolutionAvailable(
	capability: Readonly<WebVcrCapability>,
	resolution: WebVcrResolution,
): void {
	if (capability.status !== 'available' || resolution === '4k'
		|| !capability.resolutions.includes(resolution)) {
		throw new Error('Web VCR resolution is unavailable.');
	}
}

export function framescaperWebVcrCaptureIsActive(
	phase: FramescaperWebVcrRuntimeSessionV1['captureState'],
): boolean {
	return phase === 'preparing' || phase === 'recording'
		|| phase === 'finalizing' || phase === 'recovery';
}

export function framescaperWebVcrCaptureSetupLocked(
	state: FramescaperWebVcrRuntimeSessionV1,
): boolean {
	return state.captureTransitionPending || state.captureState === 'preparing'
		|| state.captureState === 'recording' || state.captureState === 'finalizing';
}

export function retireFramescaperWebVcrFailedGuest(
	state: FramescaperWebVcrRuntimeSessionV1,
	message: string,
	captureAuthority: Pick<FramescaperWebVcrCaptureAuthorityV1, 'revokeOwner'>,
	host: Pick<FramescaperWebVcrHostLifecycleV1, 'setPhase'>,
): void {
	try { state.observer.dispose(); } catch { /* Guest loss can also close the debugger port. */ }
	captureAuthority.revokeOwner(state.owner);
	state.activeRecordingToken = null;
	state.targetEndedRecordingToken = null;
	state.failure = message;
	if (state.captureState === 'ready') {
		state.captureState = 'failed';
		host.setPhase(state.owner, state.reference, 'failed');
	} else if (state.captureState !== 'failed' && state.captureState !== 'recovery') {
		state.captureState = 'recovery';
		host.setPhase(state.owner, state.reference, 'recovery');
	}
	for (const popup of state.popups) if (!popup.isDestroyed()) popup.destroy();
	if (!state.window.isDestroyed()) state.window.destroy();
}

export interface FramescaperWebVcrStartedNavigationV1 {
	readonly url: string;
	readonly isMainFrame: boolean;
	readonly isSameDocument: boolean;
}

export function framescaperWebVcrStartedNavigation(
	args: readonly unknown[],
): Readonly<FramescaperWebVcrStartedNavigationV1> | null {
	const details = [...args].reverse().find((entry) => entry && typeof entry === 'object'
		&& Object.hasOwn(entry, 'url')) as
		| Readonly<{ url?: unknown; isMainFrame?: unknown; isSameDocument?: unknown }> | undefined;
	const url = details?.url ?? args[1];
	if (typeof url !== 'string') return null;
	return Object.freeze({
		url,
		isMainFrame: (details?.isMainFrame ?? args[3]) !== false,
		isSameDocument: (details?.isSameDocument ?? args[2]) === true,
	});
}

export function framescaperWebVcrPreventableNavigation(args: readonly unknown[]): Readonly<{
	readonly url: string;
	prevent(): void;
}> | null {
	const navigation = framescaperWebVcrStartedNavigation(args);
	if (!navigation || !navigation.isMainFrame || navigation.isSameDocument) return null;
	const event = args[0] as Readonly<{ preventDefault?: () => void }> | undefined;
	return Object.freeze({
		url: navigation.url,
		prevent: () => { event?.preventDefault?.(); },
	});
}

export function framescaperWebVcrCommittedNavigation(
	args: readonly unknown[],
	sameDocument: boolean,
): string | null {
	if (sameDocument && args[2] !== true) return null;
	const url = args[1] ?? args.find((entry) => typeof entry === 'string');
	return typeof url === 'string' ? url : null;
}

export function framescaperWebVcrNavigationState(
	state: FramescaperWebVcrRuntimeSessionV1,
	change: Partial<WebVcrSnapshot['navigation']>,
): WebVcrSnapshot['navigation'] {
	return Object.freeze({
		...state.navigation,
		...change,
		canGoBack: state.window.webContents.navigationHistory.canGoBack(),
		canGoForward: state.window.webContents.navigationHistory.canGoForward(),
	});
}

export function framescaperWebVcrFailedLoadDisposition(
	state: FramescaperWebVcrRuntimeSessionV1,
	args: readonly unknown[],
	isCurrent: boolean,
): 'ignored' | 'aborted' | 'failed' {
	if (args[4] !== true) return 'ignored';
	if (!webVcrNavigationWasAborted(args[1])) return 'failed';
	// Abort events carry no command generation, so even a matching URL may
	// belong to a superseded load. The current command's promise owns settlement.
	if (commandLoadGenerations.get(state) === state.navigation.generation) return 'ignored';
	const failedUrl = args[3];
	if (isCurrent && typeof failedUrl === 'string' && state.navigation.url === failedUrl) {
		state.navigation = framescaperWebVcrNavigationState(state, { isLoading: false });
	}
	return 'aborted';
}

export async function loadFramescaperWebVcrNavigation(
	state: FramescaperWebVcrRuntimeSessionV1,
	urlValue: string,
	isCurrent: () => boolean,
	onFailure: () => void,
): Promise<void> {
	const url = admitFramescaperWebVcrUrl(urlValue).url;
	const generation = state.navigation.generation + 1;
	const ownsNavigation = (): boolean => isCurrent() && state.navigation.generation === generation;
	state.navigation = framescaperWebVcrNavigationState(state, {
		generation,
		url,
		isLoading: true,
	});
	state.target = null;
	commandLoadGenerations.set(state, generation);
	try { await state.window.loadURL(url); }
	catch (error) {
		if (!ownsNavigation()) return;
		if (webVcrNavigationWasAborted(error)) {
			if (state.navigation.url === url) {
				state.navigation = framescaperWebVcrNavigationState(state, { isLoading: false });
			}
			return;
		}
		onFailure();
		throw error;
	} finally {
		if (commandLoadGenerations.get(state) === generation) commandLoadGenerations.delete(state);
	}
	if (ownsNavigation()) {
		state.navigation = framescaperWebVcrNavigationState(state, { isLoading: false });
	}
}

function webVcrNavigationWasAborted(value: unknown): boolean {
	if (value === -3) return true;
	if (value === null || typeof value !== 'object') return false;
	const error = value as Readonly<{ code?: unknown; errno?: unknown; message?: unknown }>;
	return error.code === 'ERR_ABORTED' || error.code === -3 || error.errno === -3
		|| typeof error.message === 'string' && /(?:^|\W)ERR_ABORTED(?:\W|$)/u.test(error.message);
}

export function markFramescaperWebVcrNavigationPending(
	state: FramescaperWebVcrRuntimeSessionV1,
): void {
	state.navigation = framescaperWebVcrNavigationState(state, {
		generation: state.navigation.generation + 1,
		isLoading: true,
	});
	state.target = null;
}

export function beginFramescaperWebVcrHistoryNavigation(
	state: FramescaperWebVcrRuntimeSessionV1,
	direction: 'back' | 'forward',
): void {
	const history = state.window.webContents.navigationHistory;
	const available = direction === 'back' ? history.canGoBack() : history.canGoForward();
	if (!available) throw new Error(`Web VCR history has no ${direction === 'back' ? 'previous' : 'next'} page.`);
	markFramescaperWebVcrNavigationPending(state);
	if (direction === 'back') history.goBack();
	else history.goForward();
}
