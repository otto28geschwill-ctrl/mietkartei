import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	PDF_SCAN_WASM_URL,
	extractPageLines,
	extractPdfAttachments,
	groupTextFragments,
	openPdf,
	renderImageToCanvas,
	renderPdfPage,
	withPdf
} from './pdf-reader';

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('pdfjs-dist', () => ({ getDocument, GlobalWorkerOptions: {} }));

const destroy = vi.fn();
const close = vi.fn();
const context = { drawImage: vi.fn(), fillRect: vi.fn() };
const render = vi.fn();

function part(str: string, x: number, y: number, height = 10) {
	return { str, transform: [1, 0, 0, 1, x, y], width: str.length * 5, height };
}

function makePage(items: unknown[] = [], width = 600, height = 800) {
	return {
		getViewport: ({ scale }: { scale: number }) => ({
			width: width * scale,
			height: height * scale,
			convertToViewportPoint: (x: number, y: number) => [x, y]
		}),
		getTextContent: async () => ({ items }),
		render,
		cleanup: vi.fn()
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	render.mockImplementation(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
	vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
	vi.stubGlobal('createImageBitmap', async () => ({ width: 4800, height: 3200, close }));
});

afterEach(() => vi.unstubAllGlobals());

describe('pdf-reader', () => {
	it('groups text fragments by baseline and column with normalized vertical positions', () => {
		const lines = groupTextFragments(2, 1000, [
			{ x: 220, y: 200.5, width: 40, height: 10, text: '650,00 €' },
			{ x: 40, y: 200, width: 30, height: 10, text: 'miete:' },
			{ x: 20, y: 200, width: 20, height: 10, text: 'Kalt' },
			{ x: 10, y: 100, width: 90, height: 10, text: 'Kopfzeile   oben' }
		]);
		expect(lines).toEqual([
			{ page: 2, text: 'Kopfzeile oben', top: 0.09, height: 0.013 },
			{ page: 2, text: 'Kaltmiete: 650,00 €', top: 0.19, height: 0.013 }
		]);
	});

	it('opens PDFs with scan-decoder options, checks maxPages, and maps password errors', async () => {
		const page = makePage([part('Hallo', 10, 20)]);
		getDocument.mockReturnValueOnce({
			promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
			destroy
		});
		const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
		const opened = await openPdf(bytes);
		expect(getDocument).toHaveBeenCalledWith(
			expect.objectContaining({
				useWasm: false,
				wasmUrl: PDF_SCAN_WASM_URL,
				useWorkerFetch: false,
				disableWorkerRendering: true,
				maxImageSize: 16_000_000
			})
		);
		expect((await extractPageLines(page as never, 1)).lines).toEqual([
			{ page: 1, text: 'Hallo', top: 0.0125, height: 0.01625 }
		]);
		await opened.destroy();
		expect(destroy).toHaveBeenCalledOnce();

		getDocument.mockReturnValueOnce({
			promise: Promise.resolve({ numPages: 5, getPage: async () => page }),
			destroy
		});
		await expect(withPdf(bytes, async () => undefined, { maxPages: 3 })).rejects.toThrow(
			'3 Seiten'
		);
		expect(destroy).toHaveBeenCalledTimes(2);

		getDocument.mockReturnValueOnce({
			promise: Promise.reject(Object.assign(new Error('pw'), { name: 'PasswordException' })),
			destroy
		});
		await expect(openPdf(bytes)).rejects.toThrow('Passwortschutz');
		expect(destroy).toHaveBeenCalledTimes(3);
	});

	it('enforces character limits across extracted pages', async () => {
		const page = makePage([part('123456', 0, 10)]);
		await expect(
			extractPageLines(page as never, 1, { maxCharacters: 10, usedCharacters: 6 })
		).rejects.toThrow('viel Text');
	});

	it('extracts attachments up to the size cap and filters XML when requested', async () => {
		const smallXml = new TextEncoder().encode('<rsm:CrossIndustryInvoice/>');
		const bigXml = new Uint8Array(2 * 1024 * 1024 + 1);
		const doc = {
			getAttachments: async () => ({
				'factur-x.xml': { filename: 'factur-x.xml', content: smallXml },
				'huge.xml': { filename: 'huge.xml', content: bigXml },
				'note.txt': { filename: 'note.txt', content: new Uint8Array([1, 2, 3]) }
			})
		};
		expect(await extractPdfAttachments(doc as never, { xmlOnly: true })).toEqual([
			{ name: 'factur-x.xml', filename: 'factur-x.xml', content: smallXml }
		]);
		expect((await extractPdfAttachments(doc as never)).map((a) => a.name)).toEqual([
			'factur-x.xml',
			'note.txt'
		]);
	});

	it('renders PDF pages into provided canvases, supports cancellation, and renders bounded images', async () => {
		const page = makePage([], 1000, 2000);
		const doc = { getPage: async () => page };
		const target = { width: 0, height: 0 } as HTMLCanvasElement;
		const canvas = await renderPdfPage(doc as never, 1, {
			canvas: target,
			maxWidth: 1600,
			maxHeight: 2400
		});
		expect(canvas).toBe(target);
		expect(target.width).toBe(1200);
		expect(target.height).toBe(2400);
		expect(page.cleanup).toHaveBeenCalledOnce();

		const cancel = vi.fn();
		const controller = new AbortController();
		render.mockImplementationOnce(() => ({
			promise: Promise.resolve(),
			cancel
		}));
		controller.abort();
		await renderPdfPage(doc as never, 1, { canvas: target, signal: controller.signal });
		expect(cancel).toHaveBeenCalledOnce();

		const imageCanvas = await renderImageToCanvas(new File(['img'], 'a.jpg'));
		expect(imageCanvas).toMatchObject({ width: 2400, height: 1600 });
		expect(context.fillRect).toHaveBeenCalledWith(0, 0, 2400, 1600);
		expect(context.drawImage).toHaveBeenCalledOnce();
		expect(close).toHaveBeenCalledOnce();
	});
});
