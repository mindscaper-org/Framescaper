/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TestContext } from 'node:test';

type Data = Record<string, unknown>;

interface ContextStub {
	putImageData(image: { data: Uint8ClampedArray }): void;
	clearRect(): void;
	drawImage(): void;
	getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
}

export interface CanvasStub {
	width: number;
	height: number;
	clears: number;
	written: Uint8ClampedArray | null;
	readbacks: Uint8ClampedArray[];
	getContext?: (kind: string, options?: Data) => ContextStub | null;
}

interface ImageStub {
	decoding: string;
	src: string;
	decode(): Promise<void>;
}

/**
 * A canvas that really remembers a written frame, so the strip's readback is the
 * composite the exact render produced. An unwritten canvas answers with `fill`,
 * which is how a test paints the plate its stub decode hands to the compositor.
 */
function canvasStub(fill: number): CanvasStub {
	const canvas: CanvasStub = { width: 0, height: 0, clears: 0, written: null, readbacks: [] };
	canvas.getContext = () => ({
		putImageData: (image: { data: Uint8ClampedArray }) => { canvas.written = image.data; },
		clearRect: () => { canvas.clears += 1; },
		drawImage: () => undefined,
		getImageData: (_x: number, _y: number, width: number, height: number) => {
			const data = canvas.written?.slice() ?? new Uint8ClampedArray(width * height * 4).fill(fill);
			canvas.readbacks.push(data);
			return { data };
		},
	});
	return canvas;
}

interface DomHandles {
	readonly canvases: readonly CanvasStub[];
	readonly images: readonly ImageStub[];
}

/** Install the browser image surfaces the exact preview output and image decode demand. */
export function installFinishingFilmstripDom(t: TestContext, options: Readonly<{
	bitmap?: Readonly<{ width: number; height: number }> | undefined;
	decodeImage?: (image: ImageStub) => Promise<void>;
	plateFill?: number;
}> = {}): DomHandles {
	const root = globalThis as unknown as Data;
	const previous = {
		document: root.document, ImageData: root.ImageData, createImageBitmap: root.createImageBitmap,
	};
	const canvases: CanvasStub[] = [];
	const images: ImageStub[] = [];
	root.document = {
		createElement(tag: string): unknown {
			if (tag === 'img') {
				const image: ImageStub = {
					decoding: '', src: '',
					decode: () => (options.decodeImage ? options.decodeImage(image) : Promise.resolve()),
				};
				images.push(image);
				return image;
			}
			const canvas = canvasStub(options.plateFill ?? 0);
			canvases.push(canvas);
			return canvas;
		},
	};
	root.ImageData = class {
		constructor(
			readonly data: Uint8ClampedArray, readonly width: number, readonly height: number,
		) {}
	};
	const bitmap = options.bitmap;
	if (bitmap) root.createImageBitmap = async () => ({ ...bitmap, close: () => undefined });
	else delete root.createImageBitmap;
	t.after(() => {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete root[name];
			else root[name] = value;
		}
	});
	return { canvases, images };
}
