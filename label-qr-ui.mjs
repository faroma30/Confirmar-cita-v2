// CONFIRMAR_CITAS-059: pestaña «Etiqueta QR». Controlador (lógica, sin DOM: se prueba con una vista falsa) y vista DOM.
// Todo ocurre en el móvil: ni el texto ni las fotos se envían, se suben ni se guardan (solo se recuerdan el modelo y la referencia
// del último uso, en el propio móvil). Sin servicios externos: el QR lo genera y lo lee código local (el que ya trae Wifi Connect).
import { LABEL_FIELDS, LABEL_MODELS, buildLabelText, cleanReadText, encodeQr, labelFieldLabel, normalizeField, qrToPixels } from "./label-qr-core.mjs?v=3routes46";
import { READ_MESSAGES, readLabelQr } from "./label-qr-reader.mjs?v=3routes46";
import { FIELD_NAMES, MARK_DOUBTFUL, MARK_MISSING, MARK_OK, combineReads, emptyParse } from "./label-qr-text.mjs?v=3routes46";
import { createLabelOcr } from "./label-qr-ocr.mjs?v=3routes46";

export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
export const storageKey = userId => `cc-v2-label-qr-${userId}`;
const REMEMBERED = ["model", "reference"];

/**
 * @param {object} deps
 *   view: vista (ver `createLabelQrView`); loadQrcode(): Promise<Function>; loadDecoder(): Promise<Function> (jsQR);
 *   decodeFile(file): Promise<{data,width,height}> (RGBA); nativeDetect(image)?: Promise<string|null>;
 *   shareImage({qr, caption}): Promise<"shared"|"downloaded"|"cancelled"|"error">; storage: {getItem,setItem}|null; userId: string
 */
export const QR_SUPPORT_LIMITS = { maxSide: 1600, maxAttempts: 16, budgetMs: 4000 };

export function createLabelQrController({ view, loadQrcode, loadDecoder, decodeFile, nativeDetect = null, readText = null, shareImage, storage = null, userId = "" }) {
  const state = { mode: "write", fields: Object.fromEntries(LABEL_FIELDS.map(name => [name, ""])), marks: {}, qrFields: null, readText: "", current: null, busy: false, run: 0 };

  function remember() {
    if (!storage || !userId) return;
    try { storage.setItem(storageKey(userId), JSON.stringify(Object.fromEntries(REMEMBERED.map(name => [name, state.fields[name]])))); } catch { /* sin almacenamiento */ }
  }
  function recall() {
    if (!storage || !userId) return;
    try {
      const saved = JSON.parse(storage.getItem(storageKey(userId)) ?? "null");
      if (saved && typeof saved === "object") for (const name of REMEMBERED) if (typeof saved[name] === "string") state.fields[name] = normalizeField(saved[name]).slice(0, 40);
    } catch { /* datos ilegibles: se ignoran */ }
  }

  async function show(text, caption) {
    const run = ++state.run;
    try {
      const qr = encodeQr(text, await loadQrcode());
      if (run !== state.run) return false;
      state.current = { qr, text, caption };
      view.showQr(qr, text, caption);
      return true;
    } catch {
      if (run !== state.run) return false;
      state.current = null;
      view.showQr(null);
      view.status("No se pudo crear el QR. Recarga la app e inténtalo de nuevo.", "error");
      return false;
    }
  }
  function clearQr() { state.run++; state.current = null; view.showQr(null); }

  async function refreshWrite() {
    const built = buildLabelText(state.fields);
    const errors = built.ok ? {} : Object.fromEntries(Object.entries(built.errors).filter(([name]) => state.fields[name]));
    view.showErrors(errors);
    if (!built.ok) { clearQr(); view.status(state.fields.serial ? "" : "Escribe el número de serie para ver el QR.", "info"); return; }
    view.status("", "info");
    await show(built.text, built.fields.serial);
  }

  const api = {
    state,
    async init() {
      recall();
      view.setModels(LABEL_MODELS);
      view.setFields(state.fields);
      view.setMode("write");
      await refreshWrite();
    },
    async setField(name, raw) {
      if (!LABEL_FIELDS.includes(name)) return;
      // La serie conserva el espacio central mientras se escribe; los demás campos quedan en mayúsculas y sin espacios sobrantes.
      const value = String(raw ?? "").toUpperCase().replace(/\s+/g, " ").replace(/^ /, "").slice(0, 60);
      state.fields[name] = value;
      // Al corregir un campo a mano deja de estar «dudoso» o «sin leer».
      if (state.marks[name]) { delete state.marks[name]; view.setMarks(state.marks); }
      view.setFields(state.fields);
      if (REMEMBERED.includes(name)) remember();
      if (state.mode === "write") await refreshWrite();
    },
    async setMode(mode) {
      if (mode !== "write" && mode !== "photo") return;
      state.mode = mode;
      view.setMode(mode);
      if (mode === "write") { view.setReadText(""); await refreshWrite(); }
      else { clearQr(); view.showErrors({}); view.status("Haz una foto de la etiqueta o adjunta una imagen.", "info"); view.setReadText(state.readText); if (state.readText) await show(state.readText, state.readText); }
    },
    /**
     * Foto o imagen adjunta (la foto no se guarda). Lee PRIMERO el texto impreso de la etiqueta y rellena el formulario (con lo dudoso
     * marcado); el QR de la foto es un apoyo: si coincide, «comprobado»; si no, se avisa. Si no hay texto de sensor pero el QR sí
     * (el mando), se usa el QR. Si no se lee nada, se pasa al formulario para terminar a mano.
     */
    async readFile(file) {
      if (state.busy) return;
      if (!file || typeof file.size !== "number" || (file.type && !String(file.type).startsWith("image/"))) { view.status("Eso no es una imagen. Elige una foto.", "error"); return; }
      if (file.size > MAX_PHOTO_BYTES) { view.status("La imagen es demasiado grande (máximo 25 MB).", "error"); return; }
      state.busy = true;
      view.setBusy(true);
      view.showQrCheck(null);
      view.status("Preparando la imagen…", "info");
      let image = null;
      try {
        image = await decodeFile(file);
        const decode = await loadDecoder();
        view.status("Leyendo el texto de la etiqueta… (puede tardar unos segundos)", "info");
        const qrTask = readLabelQr(image, { decode, nativeDetect, limits: QR_SUPPORT_LIMITS }).catch(() => null);
        const textTask = readText
          ? readText(image, { onStep: step => view.status(`Leyendo el texto de la etiqueta: ${step.step}…`, "info") }).catch(() => ({ parsed: emptyParse(), failed: true }))
          : Promise.resolve({ parsed: emptyParse(), failed: true });
        const [qr, text] = await Promise.all([qrTask, textTask]);
        const decision = combineReads({ parsed: text.parsed ?? emptyParse(), qr });
        if (decision.kind === "qr-text") {
          state.readText = cleanReadText(decision.text);
          view.setReadText(state.readText);
          view.status(`QR encontrado · leído al ${qr.attempt}.º intento. Comprueba el texto y, si hace falta, corrígelo.`, "ok");
          await show(state.readText, state.readText);
          return;
        }
        state.readText = "";
        view.setReadText("");
        state.qrFields = decision.qrFields ?? null;
        for (const name of LABEL_FIELDS) state.fields[name] = decision.fields[name] ?? "";
        state.marks = Object.fromEntries(FIELD_NAMES.filter(name => decision.marks[name] && decision.marks[name] !== MARK_OK).map(name => [name, decision.marks[name]]));
        state.mode = "write";
        view.setMode("write");
        view.setFields(state.fields);
        view.setMarks(state.marks);
        view.showQrCheck(decision.qrCheck === "mismatch" ? { fields: decision.qrFields } : null);
        await refreshWrite();
        const doubts = Object.keys(state.marks).length;
        if (decision.kind === "manual") {
          const reason = qr && !qr.ok && ["blurry", "glare", "too_small", "low_contrast"].includes(qr.reason) ? ` ${READ_MESSAGES[qr.reason]}` : "";
          view.status(`No encuentro el número de serie: escríbelo.${reason}`, "error");
        } else if (decision.qrCheck === "mismatch") {
          view.status("El QR de la foto no coincide con el texto leído. Revisa los datos o usa los del QR.", "error");
        } else {
          const origin = decision.source === "qr" ? "He leído los datos del QR" : "He leído los datos impresos en la etiqueta";
          const check = decision.qrCheck === "match" ? " · comprobado con el QR" : "";
          const review = doubts ? ` Revisa los campos marcados (${doubts}).` : " Comprueba que son correctos.";
          view.status(`${origin}${check}.${review}`, doubts ? "info" : "ok");
        }
      } catch {
        view.status("No se pudo abrir la imagen. Prueba con otra foto.", "error");
      } finally {
        image = null; // la foto no se guarda: solo vive durante la lectura
        state.busy = false;
        view.setBusy(false);
        view.clearFileInputs();
      }
    },
    /** «Usar los datos del QR» cuando el QR y el texto no coinciden. */
    async useQrFields() {
      if (!state.qrFields) return;
      for (const name of LABEL_FIELDS) state.fields[name] = state.qrFields[name] ?? "";
      state.marks = {};
      state.qrFields = null;
      view.setFields(state.fields);
      view.setMarks(state.marks);
      view.showQrCheck(null);
      await refreshWrite();
      view.status("Datos del QR aplicados.", "ok");
    },
    async editReadText(raw) {
      state.readText = cleanReadText(raw);
      if (!state.readText) { clearQr(); view.status("Escribe el texto del QR o haz otra foto.", "info"); return; }
      view.status("", "info");
      await show(state.readText, state.readText);
    },
    openFullscreen() {
      if (!state.current) return;
      view.setFullscreen(true, state.current.qr, state.current.caption, state.current.text);
    },
    closeFullscreen() { view.setFullscreen(false); },
    async share() {
      if (!state.current) return;
      const outcome = await shareImage({ qr: state.current.qr, caption: state.current.caption });
      view.status({ shared: "Imagen compartida.", downloaded: "Imagen descargada: búscala en tus descargas.", cancelled: "", error: "No se pudo compartir la imagen." }[outcome] ?? "", outcome === "error" ? "error" : "ok");
    },
    /** «Nuevo dispositivo»: limpia serie, lote, fecha y lo leído; conserva modelo y referencia recordados. */
    async reset() {
      for (const name of LABEL_FIELDS) if (!REMEMBERED.includes(name)) state.fields[name] = "";
      state.readText = ""; state.marks = {}; state.qrFields = null;
      view.setFields(state.fields);
      view.setMarks(state.marks);
      view.showQrCheck(null);
      view.setReadText("");
      view.setFullscreen(false);
      view.showErrors({});
      await api.setMode("write");
    },
    dispose() { state.run++; state.current = null; state.readText = ""; state.marks = {}; state.qrFields = null; view.setFullscreen(false); view.clearFileInputs(); },
  };
  return api;
}

// ---------------------------------------------------------------- navegador (DOM, imágenes, compartir, carga de librerías)
let qrcodePromise = null;
let decoderPromise = null;

/** Generador de QR de Wifi Connect (script clásico, local). */
export function loadQrcodeLocal(doc = globalThis.document) {
  if (typeof globalThis.qrcode === "function") return Promise.resolve(globalThis.qrcode);
  qrcodePromise ??= new Promise((resolve, reject) => {
    const script = doc.createElement("script");
    script.src = new URL("./wifi-connect/vendor/qrcode-generator.js?v=3routes46", import.meta.url).href;
    script.onload = () => typeof globalThis.qrcode === "function" ? resolve(globalThis.qrcode) : reject(new Error("QR no disponible"));
    script.onerror = () => { qrcodePromise = null; reject(new Error("QR no disponible")); };
    doc.head.append(script);
  });
  return qrcodePromise;
}

/** Lector jsQR de Wifi Connect (módulo local). */
export function loadDecoderLocal() {
  decoderPromise ??= import("./wifi-connect/vendor/jsQR.js").then(module => module.default ?? module).catch(error => { decoderPromise = null; throw error; });
  return decoderPromise;
}

/** Foto o archivo → píxeles RGBA (con la orientación de la foto y como mucho 2000 px de lado). Nada se guarda. */
export async function decodeImageFile(file, { maxSide = 2000, doc = globalThis.document } = {}) {
  let bitmap;
  if (typeof globalThis.createImageBitmap === "function") bitmap = await globalThis.createImageBitmap(file);
  else {
    const url = URL.createObjectURL(file);
    try {
      bitmap = await new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error("imagen")); img.src = url; });
    } finally { URL.revokeObjectURL(url); }
  }
  const sourceWidth = bitmap.width || bitmap.naturalWidth, sourceHeight = bitmap.height || bitmap.naturalHeight;
  const factor = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
  const canvas = doc.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sourceWidth * factor));
  canvas.height = Math.max(1, Math.round(sourceHeight * factor));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  canvas.width = canvas.height = 0;
  return { data, width, height };
}

/** Lector nativo (BarcodeDetector) si el navegador lo trae; el iPhone no, y entonces se usa solo el lector incluido. */
export function createNativeDetect(scope = globalThis) {
  if (typeof scope.BarcodeDetector !== "function") return null;
  let detector = null;
  return async image => {
    detector ??= new scope.BarcodeDetector({ formats: ["qr_code"] });
    const found = await detector.detect(new scope.ImageData(image.data, image.width, image.height));
    return found?.[0]?.rawValue ?? null;
  };
}

function drawQr(canvas, qr, { scale, quiet = 4 }) {
  const pixels = qrToPixels(qr, { scale, quiet });
  canvas.width = pixels.width; canvas.height = pixels.height;
  canvas.getContext("2d").putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
}

/** PNG del QR con el texto debajo, por el menú de compartir del móvil (o descarga si no hay). */
export function createShareImage({ doc = globalThis.document, nav = globalThis.navigator } = {}) {
  return async ({ qr, caption }) => {
    try {
      const canvas = doc.createElement("canvas");
      const qrCanvas = doc.createElement("canvas");
      drawQr(qrCanvas, qr, { scale: Math.max(4, Math.floor(640 / (qr.size + 8))) });
      const width = 720, margin = 40;
      const lines = [];
      const probe = canvas.getContext("2d");
      probe.font = "bold 30px system-ui, sans-serif";
      let line = "";
      for (const word of String(caption ?? "").split(" ")) {
        if (line && probe.measureText(`${line} ${word}`).width > width - 2 * margin) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
      }
      if (line) lines.push(line);
      canvas.width = width;
      canvas.height = margin + qrCanvas.height * ((width - 2 * margin) / qrCanvas.width) + 20 + lines.length * 40 + margin;
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingEnabled = false;
      const side = width - 2 * margin;
      context.drawImage(qrCanvas, margin, margin, side, side);
      context.fillStyle = "#000"; context.font = "bold 30px system-ui, sans-serif"; context.textAlign = "center";
      lines.forEach((text, index) => context.fillText(text, width / 2, margin + side + 50 + index * 40));
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob) return "error";
      const file = new File([blob], "etiqueta-qr.png", { type: "image/png" });
      if (nav?.canShare?.({ files: [file] }) && typeof nav.share === "function") {
        try { await nav.share({ files: [file], title: "Etiqueta QR" }); return "shared"; }
        catch (error) { return error?.name === "AbortError" ? "cancelled" : "error"; }
      }
      const url = URL.createObjectURL(blob);
      const link = doc.createElement("a");
      link.href = url; link.download = "etiqueta-qr.png";
      doc.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return "downloaded";
    } catch { return "error"; }
  };
}

function el(doc, tag, props = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

/** Construye la pantalla dentro de `root` y devuelve la vista que usa el controlador y sus manejadores de eventos. */
export function createLabelQrView(root, doc = globalThis.document) {
  root.replaceChildren();
  const tabs = el(doc, "div", { class: "labelqr-tabs", role: "group", "aria-label": "Modo" });
  const writeTab = el(doc, "button", { type: "button", text: "Escribir datos", "aria-pressed": "true" });
  const photoTab = el(doc, "button", { type: "button", text: "Desde foto", "aria-pressed": "false" });
  tabs.append(writeTab, photoTab);

  const status = el(doc, "p", { class: "labelqr-status", role: "status", "aria-live": "polite" });
  const fieldInputs = {}, fieldErrors = {}, fieldHints = {}, fieldBoxes = {};
  const writeBox = el(doc, "div", { class: "labelqr-write" });
  const placeholders = { serial: "3TNR 79EA", model: "GW-MC3-SHOCK", reference: "121295", lot: "40", date: "260423" };
  const models = el(doc, "datalist", { id: "labelQrModels" });
  for (const name of LABEL_FIELDS) {
    const input = el(doc, "input", { id: `labelQr_${name}`, type: "text", autocomplete: "off", autocapitalize: "characters", spellcheck: false,
      maxLength: 60, placeholder: placeholders[name], inputMode: name === "date" ? "numeric" : "text" });
    if (name === "model") input.setAttribute("list", "labelQrModels");
    const error = el(doc, "span", { class: "labelqr-error", role: "alert" });
    const hint = el(doc, "span", { class: "labelqr-hint" });
    const box = el(doc, "label", { class: "labelqr-field", for: input.id }, [el(doc, "span", { text: labelFieldLabel(name) + (name === "date" ? " (AAMMDD)" : "") }), input, hint, error]);
    fieldInputs[name] = input; fieldErrors[name] = error; fieldHints[name] = hint; fieldBoxes[name] = box;
    writeBox.append(box);
  }
  writeBox.append(models);

  const photoBox = el(doc, "div", { class: "labelqr-photo hidden" });
  const cameraInput = el(doc, "input", { type: "file", accept: "image/*", class: "hidden" });
  cameraInput.setAttribute("capture", "environment");
  const fileInput = el(doc, "input", { type: "file", accept: "image/*", class: "hidden" });
  const cameraButton = el(doc, "button", { type: "button", class: "button primary", text: "Hacer foto" });
  const attachButton = el(doc, "button", { type: "button", class: "button secondary", text: "Adjuntar" });
  const readLabel = el(doc, "label", { class: "labelqr-field", for: "labelQrReadText" }, [el(doc, "span", { text: "Texto leído (puedes corregirlo)" })]);
  const readText = el(doc, "textarea", { id: "labelQrReadText", rows: 2, maxLength: 300, spellcheck: false, autocapitalize: "off" });
  readLabel.append(readText);
  photoBox.append(el(doc, "div", { class: "labelqr-actions" }, [cameraButton, attachButton]), cameraInput, fileInput, readLabel,
    el(doc, "p", { class: "fine", text: "La foto se lee en tu móvil y no se guarda ni se envía." }));

  const qrCheck = el(doc, "div", { class: "labelqr-qrcheck hidden" });
  const qrCheckText = el(doc, "p", { class: "labelqr-qrcheck-text" });
  const useQrButton = el(doc, "button", { type: "button", class: "button secondary", text: "Usar los datos del QR" });
  qrCheck.append(qrCheckText, useQrButton);
  const result = el(doc, "div", { class: "labelqr-result hidden" });
  const canvas = el(doc, "canvas", { class: "labelqr-canvas", role: "img", "aria-label": "Código QR de la etiqueta" });
  const caption = el(doc, "p", { class: "labelqr-caption" });
  const fullButton = el(doc, "button", { type: "button", class: "button primary", text: "Pantalla completa" });
  const shareButton = el(doc, "button", { type: "button", class: "button secondary", text: "Compartir imagen" });
  const resetButton = el(doc, "button", { type: "button", class: "button secondary", text: "Nuevo dispositivo" });
  result.append(canvas, caption, el(doc, "div", { class: "labelqr-actions" }, [fullButton, shareButton]), resetButton);

  const full = el(doc, "div", { class: "labelqr-full hidden", role: "dialog", "aria-modal": "true", "aria-label": "QR a pantalla completa" });
  const fullCanvas = el(doc, "canvas", { class: "labelqr-full-canvas" });
  const fullCaption = el(doc, "p", { class: "labelqr-full-caption" });
  const fullClose = el(doc, "button", { type: "button", class: "button secondary", text: "Cerrar" });
  full.append(fullCanvas, fullCaption, el(doc, "p", { class: "labelqr-brightness", text: "Sube el brillo de la pantalla al máximo." }), fullClose);

  root.append(el(doc, "h2", { text: "Etiqueta QR" }), el(doc, "p", { class: "muted", text: "Crea el QR de la etiqueta de un dispositivo. Todo se hace en tu móvil." }),
    tabs, status, qrCheck, writeBox, photoBox, result, full);

  let handlers = {};
  const bind = (node, type, fn) => node.addEventListener(type, fn);
  const view = {
    on(next) { handlers = next; },
    setModels(list) { models.replaceChildren(...list.map(value => el(doc, "option", { value }))); },
    setFields(fields) { for (const name of LABEL_FIELDS) if (fieldInputs[name].value !== fields[name]) fieldInputs[name].value = fields[name]; },
    setMode(mode) {
      writeTab.setAttribute("aria-pressed", String(mode === "write")); photoTab.setAttribute("aria-pressed", String(mode === "photo"));
      writeBox.classList.toggle("hidden", mode !== "write"); photoBox.classList.toggle("hidden", mode !== "photo");
    },
    status(text, kind = "info") { status.textContent = text; status.dataset.kind = kind; status.classList.toggle("hidden", !text); },
    /** Marca de cada campo leído de la foto: «doubtful» (revísalo) o «missing» (escríbelo). */
    setMarks(marks) {
      const hints = { [MARK_DOUBTFUL]: "Revísalo: no estoy seguro de esta lectura.", [MARK_MISSING]: "No se pudo leer: escríbelo." };
      for (const name of LABEL_FIELDS) {
        const mark = marks[name];
        fieldBoxes[name].classList.toggle("labelqr-doubt", mark === MARK_DOUBTFUL);
        fieldBoxes[name].classList.toggle("labelqr-missing", mark === MARK_MISSING);
        fieldHints[name].textContent = hints[mark] ?? "";
      }
    },
    showQrCheck(info) {
      qrCheck.classList.toggle("hidden", !info);
      qrCheckText.textContent = info?.fields ? `El QR de la foto dice: ${LABEL_FIELDS.map(name => info.fields[name]).filter(Boolean).join(" ")}` : "";
    },
    showErrors(errors) { for (const name of LABEL_FIELDS) fieldErrors[name].textContent = errors[name] ?? ""; },
    showQr(qr, text = "", captionText = "") {
      result.classList.toggle("hidden", !qr);
      if (!qr) { canvas.width = canvas.height = 0; caption.textContent = ""; return; }
      drawQr(canvas, qr, { scale: Math.max(4, Math.floor(480 / (qr.size + 8))) });
      canvas.setAttribute("aria-label", `Código QR: ${text}`);
      caption.textContent = text === captionText || !captionText ? text : `${captionText} · ${text}`;
    },
    setReadText(text) { if (readText.value !== text) readText.value = text; },
    setBusy(busy) { for (const node of [cameraButton, attachButton, readText, fullButton, shareButton, resetButton]) node.disabled = busy; photoBox.setAttribute("aria-busy", String(busy)); },
    clearFileInputs() { cameraInput.value = ""; fileInput.value = ""; },
    setFullscreen(open, qr, captionText = "", text = "") {
      full.classList.toggle("hidden", !open);
      doc.documentElement.classList.toggle("labelqr-fullscreen-open", open);
      if (!open || !qr) return;
      drawQr(fullCanvas, qr, { scale: Math.max(4, Math.floor(900 / (qr.size + 8))) });
      fullCaption.textContent = captionText || text;
    },
  };
  bind(writeTab, "click", () => handlers.setMode?.("write"));
  bind(photoTab, "click", () => handlers.setMode?.("photo"));
  for (const name of LABEL_FIELDS) bind(fieldInputs[name], "input", () => handlers.setField?.(name, fieldInputs[name].value));
  bind(cameraButton, "click", () => cameraInput.click());
  bind(attachButton, "click", () => fileInput.click());
  for (const input of [cameraInput, fileInput]) bind(input, "change", () => handlers.readFile?.(input.files?.[0] ?? null));
  bind(readText, "input", () => handlers.editReadText?.(readText.value));
  bind(fullButton, "click", () => handlers.openFullscreen?.());
  bind(fullClose, "click", () => handlers.closeFullscreen?.());
  bind(shareButton, "click", () => handlers.share?.());
  bind(resetButton, "click", () => handlers.reset?.());
  bind(useQrButton, "click", () => handlers.useQr?.());
  bind(full, "keydown", event => { if (event.key === "Escape") handlers.closeFullscreen?.(); });
  return view;
}

/** Monta la pestaña. Devuelve `{ suspend, resume, dispose }` para el cambio de pestaña y el cierre de sesión. */
export async function mountLabelQr(root, userId, { doc = globalThis.document, storage = globalThis.localStorage } = {}) {
  const view = createLabelQrView(root, doc);
  const labelOcr = createLabelOcr();
  const controller = createLabelQrController({
    view, loadQrcode: () => loadQrcodeLocal(doc), loadDecoder: loadDecoderLocal, decodeFile: file => decodeImageFile(file, { doc }),
    nativeDetect: createNativeDetect(), readText: (image, options) => labelOcr.read(image, options), shareImage: createShareImage({ doc }), storage, userId,
  });
  view.on({
    setMode: mode => controller.setMode(mode), setField: (name, value) => controller.setField(name, value),
    readFile: file => controller.readFile(file), editReadText: value => controller.editReadText(value),
    openFullscreen: () => controller.openFullscreen(), closeFullscreen: () => controller.closeFullscreen(),
    share: () => controller.share(), reset: () => controller.reset(), useQr: () => controller.useQrFields(),
  });
  await controller.init();
  // Se precargan las dos librerías locales para poder seguir sin conexión una vez abierta la pestaña.
  void loadDecoderLocal().catch(() => {});
  return {
    suspend() { controller.closeFullscreen(); },
    resume() {},
    dispose() { controller.dispose(); void labelOcr.dispose(); root.replaceChildren(); },
  };
}
