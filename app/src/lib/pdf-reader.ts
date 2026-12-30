import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export interface PdfTextFragment {
	x: number;
	y: number;
	width: number;
	height: number;
	text: string;
}

export interface PdfTextLine {
	page: number;
	text: string;
	top: number;
	height: number;
}

export interface PdfAttachment {
	name: string;
	filename: string;
	content: Uint8Array;
}

export interface OpenPdfOptions {
	maxPages?: number;
	maxPagesMessage?: string;
}

export interface ExtractPageLinesLimits {
	maxCharacters?: number;
	usedCharacters?: number;
	maxCharactersMessage?: string;
}

export interface RenderPdfPageOptions {
	canvas?: HTMLCanvasElement;
	maxSide?: number;
	maxWidth?: number;
	maxHeight?: number;
	maxScale?: number;
	signal?: AbortSignal;
}

// PDF.js also uses wasmUrl for its JavaScript decoders for CCITT, JBIG2 and JPEG 2000.
export const PDF_SCAN_WASM_URL = import.meta.env.DEV ? '/node_modules/pdfjs-dist/wasm/' : '/pdfjs/';

/** A PDF table often draws each column separately, in column order. Group by baseline first. */
export function groupTextFragments(
	page: number,
	pageHeight: number,
	fragments: PdfTextFragment[]
): PdfTextLine[] {
	const safeHeight = pageHeight > 0 ? pageHeight : 1;
	const rows: PdfTextFragment[][] = [];
	for (const part of [...fragments].sort((a, b) => a.y - b.y)) {
		const last = rows.at(-1);
		if (last && part.y - last[0].y <= Math.max(1, part.height * 0.3)) last.push(part);
		else rows.push([part]);
	}
	return rows.flatMap((row) => {
		row.sort((a, b) => a.x - b.x);
		let text = '';
		let right = 0;
		for (const part of row) {
			if (text && part.x - right > part.height * 0.15) text += ' ';
			text += part.text;
			right = part.x + part.width;
		}
		const normalized = text.replace(/\s+/g, ' ').trim();
		if (!normalized) return [];
		const first = row[0];
		return [
			{
				page,
				text: normalized,
				top: Math.max(0, (first.y - first.height) / safeHeight),
				height: (1.3 * first.height) / safeHeight
			}
		];
	});
}

async function toBytes(source: File | Uint8Array | ArrayBuffer): Promise<Uint8Array> {
	if (source instanceof Uint8Array) return source.slice();
	if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
	return new Uint8Array(await source.arrayBuffer());
}

export async function openPdf(
	source: File | Uint8Array | ArrayBuffer,
	options: OpenPdfOptions = {}
): Promise<{ document: PDFDocumentProxy; destroy: () => Promise<void> }> {
	const pdf = await import('pdfjs-dist');
	pdf.GlobalWorkerOptions.workerSrc = pdfWorker;
	const data = await toBytes(source);
	const task = pdf.getDocument({
		data,
		useWasm: false,
		wasmUrl: PDF_SCAN_WASM_URL,
		useWorkerFetch: false,
		disableWorkerRendering: true,
		maxImageSize: 16_000_000
	});
	try {
		const document = await task.promise;
		if (options.maxPages !== undefined && document.numPages > options.maxPages) {
			throw new RangeError(
				options.maxPagesMessage ?? `Bitte wähle eine PDF mit höchstens ${options.maxPages} Seiten.`
			);
		}
		return {
			document,
			destroy: () => task.destroy()
		};
	} catch (error) {
		await task.destroy();
		if (error instanceof Error && error.name === 'PasswordException') {
			throw new Error('Bitte wähle eine PDF ohne Passwortschutz.', { cause: error });
		}
		throw error;
	}
}

export async function withPdf<T>(
	source: File | Uint8Array | ArrayBuffer,
	read: (document: PDFDocumentProxy) => Promise<T>,
	options: OpenPdfOptions = {}
): Promise<T> {
	const { document, destroy } = await openPdf(source, options);
	try {
		return await read(document);
	} finally {
		await destroy();
	}
}

export async function extractPageLines(
	page: PDFPageProxy,
	pageNumber: number,
	limits: ExtractPageLinesLimits = {}
): Promise<{ lines: PdfTextLine[]; characters: number }> {
	const viewport = page.getViewport({ scale: 1 });
	const { items } = await page.getTextContent();
	const fragments: PdfTextFragment[] = [];
	let characters = 0;
	const used = limits.usedCharacters ?? 0;
	for (const item of items) {
		if (!('str' in item) || !item.str.trim()) continue;
		characters += item.str.length;
		if (limits.maxCharacters !== undefined && used + characters > limits.maxCharacters) {
			throw new RangeError(
				limits.maxCharactersMessage ?? 'Die Datei enthält zu viel Text. Bitte teile sie auf.'
			);
		}
		const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
		fragments.push({ x, y, width: item.width, height: item.height, text: item.str });
	}
	return {
		lines: groupTextFragments(pageNumber, viewport.height, fragments),
		characters
	};
}

export async function extractPdfAttachments(
	document: PDFDocumentProxy,
	options: { maxBytes?: number; xmlOnly?: boolean } = {}
): Promise<PdfAttachment[]> {
	const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
	const attachments = await document.getAttachments?.();
	if (!attachments) return [];
	const result: PdfAttachment[] = [];
	for (const [name, entry] of Object.entries(attachments)) {
		if (!entry?.content || !(entry.content instanceof Uint8Array)) continue;
		if (entry.content.byteLength > maxBytes) continue;
		const filename = entry.filename || name;
		if (options.xmlOnly && !/\.xml$/i.test(filename) && !/\.xml$/i.test(name)) continue;
		result.push({ name, filename, content: entry.content });
	}
	return result;
}

/** Render only the requested page into the given canvas or a new offscreen canvas. */
export async function renderPdfPage(
	pdfDocument: PDFDocumentProxy,
	pageNumber: number,
	options: RenderPdfPageOptions = {}
): Promise<HTMLCanvasElement> {
	const page = await pdfDocument.getPage(pageNumber);
	try {
		const { width, height } = page.getViewport({ scale: 1 });
		const maxScale = options.maxScale ?? 3;
		const scale =
			options.maxWidth !== undefined || options.maxHeight !== undefined
				? Math.min(
						maxScale,
						(options.maxWidth ?? Infinity) / width,
						(options.maxHeight ?? Infinity) / height
					)
				: Math.min(maxScale, (options.maxSide ?? 2200) / Math.max(width, height));
		const viewport = page.getViewport({ scale });
		const canvas = options.canvas ?? document.createElement('canvas');
		canvas.width = Math.ceil(viewport.width);
		canvas.height = Math.ceil(viewport.height);
		const task = page.render({ canvas, viewport });
		const onAbort = () => task.cancel();
		if (options.signal) {
			if (options.signal.aborted) {
				task.cancel();
			} else {
				options.signal.addEventListener('abort', onAbort, { once: true });
			}
		}
		try {
			await task.promise;
		} finally {
			options.signal?.removeEventListener('abort', onAbort);
		}
		return canvas;
	} finally {
		page.cleanup();
	}
}

export async function renderImageToCanvas(
	file: File,
	options: { maxSide?: number } = {}
): Promise<HTMLCanvasElement> {
	const maxSide = options.maxSide ?? 2400;
	const bitmap = await createImageBitmap(file);
	try {
		const canvas = document.createElement('canvas');
		const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
		canvas.width = Math.round(bitmap.width * scale);
		canvas.height = Math.round(bitmap.height * scale);
		const context = canvas.getContext('2d')!;
		context.fillStyle = '#fff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas;
	} finally {
		bitmap.close();
	}
}
