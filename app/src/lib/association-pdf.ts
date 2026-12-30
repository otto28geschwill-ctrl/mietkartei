import type { PDFDocumentProxy } from 'pdfjs-dist';
import { maxPdfPages, type SourceLine } from './domain/association-import';
import { storedMimeType } from './domain/documents';
import { extractPageLines, groupTextFragments, openPdf, renderPdfPage } from './pdf-reader';

export { groupTextFragments as pageLines };

export async function readAssociationPdf(
	file: File,
	progress: (page: number, count: number) => void
) {
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (storedMimeType('application/pdf', bytes) !== 'application/pdf')
		throw new Error('Bitte wähle eine PDF-Datei aus.');
	let opened: { document: PDFDocumentProxy; destroy: () => Promise<void> } | undefined;
	try {
		opened = await openPdf(bytes, {
			maxPages: maxPdfPages,
			maxPagesMessage: 'Bitte wähle eine Abrechnung mit höchstens ' + maxPdfPages + ' Seiten.'
		});
		const lines: SourceLine[] = [];
		let characters = 0;
		for (let n = 1; n <= opened.document.numPages; n++) {
			progress(n, opened.document.numPages);
			const page = await opened.document.getPage(n);
			try {
				const extracted = await extractPageLines(page, n, {
					maxCharacters: 1_000_000,
					usedCharacters: characters,
					maxCharactersMessage:
						'Die PDF enthält zu viel Text. Wähle nur die Seiten der Einzelabrechnung.'
				});
				characters += extracted.characters;
				lines.push(...extracted.lines);
			} finally {
				page.cleanup();
			}
		}
		return { document: opened.document, lines };
	} catch (error) {
		await opened?.destroy();
		if (error instanceof RangeError) throw error;
		if (error instanceof Error && error.message === 'Bitte wähle eine PDF ohne Passwortschutz.')
			throw error;
		throw new Error('Die PDF konnte nicht gelesen werden. Prüfe, ob du sie öffnen kannst.', {
			cause: error
		});
	}
}

/** Render only the requested page. Bound the canvas even for unusual page sizes. */
export async function showPdfPage(
	document: PDFDocumentProxy,
	number: number,
	canvas: HTMLCanvasElement
) {
	await renderPdfPage(document, number, { canvas, maxWidth: 1600, maxHeight: 2400 });
}
