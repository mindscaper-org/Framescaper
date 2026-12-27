/* SPDX-License-Identifier: AGPL-3.0-only */

export const FRAMESCAPER_VIDEO_PROXY_ADAPTIVE_POLICY_RETIME = Object.freeze({
	minimumDroppedFrameRatio: 0.02,
	minimumDecodeQueueDepth: 2,
	maximumViewportScale: 0.5,
});

export interface FramescaperVideoProxyPressureRetime {
	readonly droppedFrameRatio: number;
	readonly decodeQueueDepth: number;
	readonly viewportScale: number;
}

const PRESSURE_FIELDS = ['droppedFrameRatio', 'decodeQueueDepth', 'viewportScale'];

export function snapshotFramescaperVideoProxyPressureRetime(
	value: unknown,
): Readonly<FramescaperVideoProxyPressureRetime> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new TypeError('Framescaper retime adaptive proxy pressure must be a record or null.');
	}
	const keys = Reflect.ownKeys(value);
	if (keys.length !== PRESSURE_FIELDS.length || keys.some(key => typeof key !== 'string' || !PRESSURE_FIELDS.includes(key))) {
		throw new TypeError('Framescaper retime adaptive proxy pressure must be closed.');
	}
	const droppedFrameRatio = finitePressureField(value, 'droppedFrameRatio', 'dropped-frame ratio');
	const decodeQueueDepth = finitePressureField(value, 'decodeQueueDepth', 'decode queue depth');
	const viewportScale = finitePressureField(value, 'viewportScale', 'viewport scale');
	if (droppedFrameRatio < 0 || droppedFrameRatio > 1 || !Number.isSafeInteger(decodeQueueDepth)
		|| decodeQueueDepth < 0 || viewportScale <= 0 || viewportScale > 1) {
		throw new RangeError('Framescaper retime adaptive proxy pressure is outside its bounds.');
	}
	return Object.freeze({ droppedFrameRatio, decodeQueueDepth, viewportScale });
}

export function framescaperVideoProxyPressureSelectsProxyRetime(
	value: Readonly<FramescaperVideoProxyPressureRetime> | null,
): boolean {
	return value !== null && framescaperVideoProxyPressureExceedsThresholds(snapshotFramescaperVideoProxyPressureRetime(value));
}

export function framescaperVideoProxyPressureExceedsThresholds(pressure: FramescaperVideoProxyPressureRetime | null): boolean {
	return pressure !== null && (
		pressure.droppedFrameRatio >= FRAMESCAPER_VIDEO_PROXY_ADAPTIVE_POLICY_RETIME.minimumDroppedFrameRatio
		|| pressure.decodeQueueDepth >= FRAMESCAPER_VIDEO_PROXY_ADAPTIVE_POLICY_RETIME.minimumDecodeQueueDepth
		|| pressure.viewportScale <= FRAMESCAPER_VIDEO_PROXY_ADAPTIVE_POLICY_RETIME.maximumViewportScale
	);
}

function finitePressureField(value: object, field: string, label: string): number {
	const descriptor = Object.getOwnPropertyDescriptor(value, field);
	if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
		throw new TypeError(`Framescaper retime adaptive proxy pressure.${field} must be an own data property.`);
	}
	const captured: unknown = descriptor.value;
	if (typeof captured !== 'number' || !Number.isFinite(captured)) {
		throw new TypeError(`Framescaper retime proxy ${label} must be finite.`);
	}
	return captured;
}
