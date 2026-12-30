import type { Worker } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import languagePath from '@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz?url';

export interface OcrWorkerOptions {
	timeoutMs?: number;
}

const defaultTimeoutMs = 30_000;

// Bundled worker, WebAssembly and German data. Tesseract appends a language path,
// so put that suffix in a fragment after Vite's complete, hashed asset URL.
export async function createGermanOcrWorker(options: OcrWorkerOptions = {}): Promise<Worker> {
	const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
	const { createWorker } = await import('tesseract.js');
	return new Promise<Worker>((resolve, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			reject(new Error('Texterkennung nicht verfügbar.'));
		}, timeoutMs);
		createWorker('deu', 1, {
			workerPath,
			corePath,
			langPath: languagePath + '#language=',
			workerBlobURL: false,
			errorHandler: (error) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				reject(error);
			}
		}).then(
			(worker) => {
				clearTimeout(timer);
				if (settled) {
					void worker.terminate();
					return;
				}
				settled = true;
				resolve(worker);
			},
			(error) => {
				clearTimeout(timer);
				if (settled) return;
				settled = true;
				reject(error);
			}
		);
	});
}

export async function withGermanOcrWorker<T>(
	run: (worker: Worker) => Promise<T>,
	options: OcrWorkerOptions = {}
): Promise<T> {
	const worker = await createGermanOcrWorker(options);
	try {
		return await run(worker);
	} finally {
		await worker.terminate();
	}
}
