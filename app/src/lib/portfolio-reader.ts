import type { Worker } from 'tesseract.js';
import { storedMimeType } from './domain/documents';
import type { Source, SourceLine } from './domain/portfolio-import';
import { createGermanOcrWorker } from './ocr-reader';
import { extractPageLines, renderImageToCanvas, renderPdfPage, withPdf } from './pdf-reader';

type Progress = (message: string) => void;

export const maxBytes = 10 * 1024 * 1024;
const maxPages = 40;
const maxScans = 10;
const maxCharacters = 500_000;

export async function isPdfFile(file: File) {
	if (file.size > maxBytes) throw new Error('Eine Datei darf höchstens 10 MB groß sein.');
	const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
	for (const type of ['application/pdf', 'image/jpeg', 'image/png']) {
		if (storedMimeType(type, header) === type) return type === 'application/pdf';
	}
	throw new Error('Bitte wähle eine PDF-, JPEG- oder PNG-Datei aus.');
}

export async function originalPage(file: File, number: number) {
	return (await isPdfFile(file))
		? withPdf(file, (doc) => renderPdfPage(doc, number, { maxSide: 2200, maxScale: 3 }), {
				maxPages,
				maxPagesMessage: 'Bitte wähle eine PDF mit höchstens 40 Seiten.'
			})
		: renderImageToCanvas(file, { maxSide: 2400 });
}

export async function readPortfolioFile(file: File, source: Source, progress: Progress) {
	const lines: SourceLine[] = [];
	let worker: Worker | undefined;
	let characters = 0;
	let pages = 1;
	let scans = 0;
	const append = (page: number, text: string, scan = false) => {
		characters += text.length;
		if (characters > maxCharacters)
			throw new Error('Die Datei enthält zu viel Text. Bitte teile sie auf.');
		for (const row of text.split(/\r?\n/)) {
			if (row.trim()) lines.push({ source, page, text: row, scan });
		}
	};
	async function recognize(page: number, canvas: HTMLCanvasElement) {
		progress('Texterkennung auf Seite ' + page + ' von ' + pages);
		worker ??= await createGermanOcrWorker();
		const result = await worker.recognize(canvas, { rotateAuto: true });
		append(page, result.data.text, true);
	}
	try {
		if (await isPdfFile(file)) {
			await withPdf(
				file,
				async (pdf) => {
					pages = pdf.numPages;
					for (let n = 1; n <= pages; n++) {
						progress('Seite ' + n + ' von ' + pages);
						const page = await pdf.getPage(n);
						let rendered = false;
						try {
							const extracted = await extractPageLines(page, n, {
								maxCharacters,
								usedCharacters: characters,
								maxCharactersMessage: 'Die Datei enthält zu viel Text. Bitte teile sie auf.'
							});
							const text = extracted.lines.map((line) => line.text).join('\n');
							if (text.trim().length >= 12) append(n, text);
							else if (++scans <= maxScans) {
								rendered = true;
								await recognize(n, await renderPdfPage(pdf, n, { maxSide: 2200, maxScale: 3 }));
							}
						} finally {
							if (!rendered) page.cleanup();
						}
					}
				},
				{ maxPages, maxPagesMessage: 'Bitte wähle eine PDF mit höchstens 40 Seiten.' }
			);
		} else await recognize(1, await renderImageToCanvas(file, { maxSide: 2400 }));
		return { lines, pages, skipped: Math.max(0, scans - maxScans) };
	} finally {
		await worker?.terminate();
	}
}
