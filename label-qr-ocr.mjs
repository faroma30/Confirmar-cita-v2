// CONFIRMAR_CITAS-061: lectura del TEXTO impreso de la etiqueta con el reconocimiento de texto que ya trae Wifi Connect
// (Tesseract en local: `wifi-connect/vendor/tesseract`, sin red y sin librerías nuevas). Varios pasos de mejora de imagen, cada uno se
// interpreta con `parseLabelOcr` y las lecturas se unen por voto. La foto solo vive en memoria y el motor se cierra al terminar.
import { adaptiveThreshold, denoise, grayToRgba, resize, stretch, toGray } from "./label-qr-reader.mjs?v=3routes46";
import { MARK_OK, isComplete, mergeParses, parseLabelOcr } from "./label-qr-text.mjs?v=3routes46";

export const OCR_LANGUAGES = "eng";
export const OCR_LIMITS = { maxSide: 2400, recognizeTimeoutMs: 25000, initTimeoutMs: 45000, budgetMs: 50000 };

/** Líneas del resultado de Tesseract (`data.blocks`) como `{text, confidence, box (fracciones), words}`. */
export function linesFromBlocks(blocks, width, height) {
  const found = [];
  if (!Array.isArray(blocks) || !(width > 0) || !(height > 0)) return found;
  const box = value => value && [value.x0, value.y0, value.x1, value.y1].every(Number.isFinite) && value.x1 > value.x0 && value.y1 > value.y0
    ? { x0: value.x0 / width, y0: value.y0 / height, x1: value.x1 / width, y1: value.y1 / height } : null;
  for (const block of blocks) for (const paragraph of block?.paragraphs || []) for (const line of paragraph?.lines || []) {
    const area = box(line?.bbox);
    if (!area) continue;
    found.push({ text: String(line.text || "").trim(), confidence: Number.isFinite(line.confidence) ? line.confidence : undefined, box: area,
      words: (line.words || []).map(word => ({ text: String(word.text || ""), confidence: word.confidence })) });
  }
  return found;
}

const defaultPaths = () => ({
  workerPath: new URL("./wifi-connect/vendor/tesseract/core/worker.min.js", import.meta.url).href,
  corePath: new URL("./wifi-connect/vendor/tesseract/core/", import.meta.url).href,
  langPath: new URL("./wifi-connect/vendor/tesseract/lang", import.meta.url).href,
});

/** Pasos de mejora (de más barato a más caro). Cada uno da la imagen RGBA que se le pasa al motor. */
export function ocrPasses(image, maxSide = OCR_LIMITS.maxSide) {
  const side = Math.max(image.width, image.height);
  const gray = toGray(image);
  const base = side > maxSide ? resize(gray, maxSide / side) : gray;
  // «Bloque de texto» (modo 6) es el que lee completa la serie de la etiqueta; «texto suelto» (11) es el último recurso.
  return [
    { name: "foto original", psm: "6", build: () => grayToRgba(base) },
    { name: "contraste ajustado", psm: "6", build: () => grayToRgba(stretch(base)) },
    { name: "ruido quitado", psm: "6", build: () => grayToRgba(stretch(denoise(base))) },
    { name: "luz corregida", psm: "6", build: () => grayToRgba(adaptiveThreshold(stretch(base), { window: Math.max(25, Math.round(Math.min(base.width, base.height) / 10)), bias: 0.05 })) },
    { name: "texto suelto", psm: "11", build: () => grayToRgba(stretch(base)) },
  ];
}

async function imageToBlob(image, doc = globalThis.document) {
  const canvas = doc.createElement("canvas");
  canvas.width = image.width; canvas.height = image.height;
  canvas.getContext("2d").putImageData(new globalThis.ImageData(image.data, image.width, image.height), 0, 0);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error("No se pudo preparar la imagen.");
  return blob;
}

const withTimeout = (promise, ms, label) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Object.assign(new Error(label), { name: "TimeoutError" })), ms);
  promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

/**
 * Lector de texto de etiquetas. `recognize(blob, pass)` y `toBlob(image)` se pueden sustituir en las pruebas.
 * @returns {{ read: (image, options?) => Promise<{ parsed, passes: number, engine: boolean }>, dispose: () => Promise<void> }}
 */
export function createLabelOcr({ loadEngine = () => import("./wifi-connect/vendor/tesseract/tesseract.esm.min.js"), paths = defaultPaths, toBlob = imageToBlob,
  recognize = null, limits = OCR_LIMITS, now = () => Date.now() } = {}) {
  let worker = null, workerPromise = null, currentPsm = null;
  async function getWorker() {
    workerPromise ??= (async () => {
      const loaded = await loadEngine();
      const engine = loaded?.createWorker ? loaded : loaded?.default;
      if (!engine?.createWorker) throw new TypeError("Reconocimiento de texto no disponible.");
      const created = await withTimeout(engine.createWorker(OCR_LANGUAGES, engine.OEM?.LSTM_ONLY ?? 1,
        { ...paths(), workerBlobURL: false, gzip: true, cacheMethod: "none", logger: () => {} }), limits.initTimeoutMs, "El reconocimiento de texto tardó en arrancar.");
      worker = created;
      return created;
    })().catch(error => { workerPromise = null; throw error; });
    return workerPromise;
  }
  async function dispose() {
    const current = worker;
    worker = null; workerPromise = null; currentPsm = null;
    if (current) { try { await current.terminate(); } catch { /* ya cerrado */ } }
  }
  const engineRecognize = recognize ?? (async (blob, pass, image) => {
    const instance = await getWorker();
    if (pass.psm && pass.psm !== currentPsm) { await instance.setParameters?.({ tessedit_pageseg_mode: pass.psm }); currentPsm = pass.psm; }
    const result = await withTimeout(instance.recognize(blob, {}, { text: true, blocks: true }), limits.recognizeTimeoutMs, `La lectura «${pass.name}» tardó demasiado.`);
    return linesFromBlocks(result?.data?.blocks, image.width, image.height);
  });
  return {
    async read(image, { onStep = () => {}, signal = null } = {}) {
      const started = now();
      const parses = [];
      let passes = 0, failure = null;
      try {
        for (const pass of ocrPasses(image, limits.maxSide)) {
          if (signal?.aborted || now() - started > limits.budgetMs) break;
          passes++;
          onStep({ pass: passes, step: pass.name });
          const built = pass.build();
          let lines;
          try { lines = await engineRecognize(await toBlob(built), pass, built); }
          catch (error) { failure = error; if (error?.name === "TimeoutError" && parses.length) break; if (!parses.length) throw error; break; }
          parses.push(parseLabelOcr(lines));
          const merged = mergeParses(parses);
          // Con serie, modelo, referencia, lote y fecha claros en la primera lectura no hace falta seguir.
          if (parses.length === 1 && isComplete(merged) && Object.values(merged.marks).every(mark => mark === MARK_OK)) break;
        }
      } finally { await dispose(); }
      return { parsed: mergeParses(parses), passes, failure: failure ? String(failure.message || failure.name) : null };
    },
    dispose,
  };
}
