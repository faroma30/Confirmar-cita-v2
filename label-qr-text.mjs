// CONFIRMAR_CITAS-061: «Desde foto» lee el TEXTO impreso de la etiqueta (el QR del sensor es diminuto y en una foto normal falla).
// Módulo puro (sin DOM, sin red): interpreta las líneas que devuelve el OCR local y las compara con el QR si se consigue leer.
// Reglas: nunca se inventa un valor; lo que no se lee con seguridad queda vacío y marcado («missing») o relleno y marcado para
// revisar («doubtful»). Correcciones solo por posición: en referencia, lote y fecha todo son cifras (O→0, I/L→1, S→5, B→8, Z→2); la
// serie admite letras y cifras y no se corrige, solo se marca si hay caracteres confundibles con poca confianza.
import { LABEL_MODELS, buildLabelText } from "./label-qr-core.mjs?v=3routes46";

export const MARK_OK = "ok";
export const MARK_DOUBTFUL = "doubtful";
export const MARK_MISSING = "missing";
export const FIELD_NAMES = ["serial", "model", "reference", "lot", "date"];

/** Lectura vacía: ningún campo leído (todos «missing»). */
export const emptyParse = () => ({ fields: Object.fromEntries(FIELD_NAMES.map(name => [name, ""])), marks: Object.fromEntries(FIELD_NAMES.map(name => [name, MARK_MISSING])), notes: [], filled: 0 });

const DIGIT_FIX = { O: "0", Q: "0", I: "1", L: "1", "|": "1", S: "5", B: "8", Z: "2" };
const CONFUSABLE = /[O0I1L|S5B8Z2]/;
const DOUBT_BELOW = 90;

/** Mayúsculas, sin comillas ni rarezas, espacios simples. Conserva letras, cifras, espacio y - . : / | */
export function normalizeLine(text) {
  return String(text ?? "").normalize("NFKC").toUpperCase()
    .replace(/[‐-―−]/g, "-").replace(/[^A-Z0-9 \-.:/|]/g, " ").replace(/\s+/g, " ").trim();
}

/** Pasa a cifras los caracteres que el OCR confunde con ellas. `ok` solo si todo queda en cifras. */
export function fixDigits(token) {
  const value = String(token ?? "").replace(/[A-Z|]/g, letter => DIGIT_FIX[letter] ?? letter);
  return { value, changed: value !== token, ok: /^\d+$/.test(value) };
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = keep;
    }
  }
  return row[b.length];
}

function validDate(value) {
  if (!/^\d{6}$/.test(value)) return false;
  const month = Number(value.slice(2, 4)), day = Number(value.slice(4, 6));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function weakest(line) {
  const values = [line?.confidence, ...(Array.isArray(line?.words) ? line.words.map(word => word?.confidence) : [])].filter(Number.isFinite);
  return values.length ? Math.min(...values) : undefined;
}

const confidenceOf = entry => Number.isFinite(entry.confidence) ? entry.confidence : null;

// ---------------------------------------------------------------- modelo
function findModel(entries, used) {
  let best = null;
  for (const entry of entries) {
    // La «G» inicial se lee a veces como «C» o «6» y puede venir separada de la «W» («G W-MC3…»).
    const match = entry.text.match(/\b[GC6] ?[WV]{1,2}[- ]?[A-Z0-9]{2,6}(?:[- ][A-Z0-9]{2,8}){0,2}\b/);
    if (!match) continue;
    const full = match[0].replace(/^([GC6]) ([WV])/, "$1$2").replace(/ /g, "-").replace(/^([GC6])V+/, "$1W").replace(/-+/g, "-");
    const parts = full.split("-");
    // El modelo son 2 o 3 trozos separados por guion; lo que venga detrás (por ejemplo una referencia) no es del modelo.
    const options = [2, 3].filter(n => n <= parts.length).map(n => parts.slice(0, n).join("-"));
    let snapped = null, bestDistance = 3, candidate = options.at(-1) ?? full;
    for (const option of options) {
      for (const known of LABEL_MODELS) {
        const d = distance(option, known);
        if (d < bestDistance) { bestDistance = d; snapped = known; candidate = option; }
      }
    }
    // Un «CW-…» o «6W-…» solo vale si se ajusta a un modelo conocido; si no, es otra cosa y se ignora (nada de inventar «GW-»).
    if (!snapped && !/^GW-/.test(candidate)) continue;
    const result = snapped
      ? { value: snapped, mark: bestDistance === 0 && (confidenceOf(entry) ?? 100) >= DOUBT_BELOW ? MARK_OK : MARK_DOUBTFUL, corrected: bestDistance > 0, entry }
      : { value: candidate, mark: MARK_DOUBTFUL, corrected: false, entry };
    if (!best || (result.mark === MARK_OK && best.mark !== MARK_OK)) best = result;
  }
  if (best) used.add(best.entry);
  return best;
}

// ---------------------------------------------------------------- referencia, lote y fecha
const MFG = /^(?:M[FEP][GC6]\.?|MF|MG)$/;
const DATE_WORD = /^(?:D[A4]T[EF3]|DAT[EF]|DATE|DATA)[:.]?$/;

function findNumbers(entries, used) {
  const found = { reference: null, lot: null, date: null };
  for (const entry of entries) {
    if (used.has(entry)) continue;
    const tokens = entry.text.split(" ").filter(Boolean);
    const marker = tokens.findIndex(token => MFG.test(token) || DATE_WORD.test(token));
    const numeric = token => /^[0-9OILSBZQ|]{1,8}$/.test(token);
    let before = [], dateToken = null;
    if (marker >= 0) {
      // Por posición: lo primero antes de «MFG» es la referencia y lo siguiente el lote (aunque un carácter no se lea bien).
      const head = tokens.slice(0, marker);
      before = head.length === 1 && head[0].length <= 3 ? ["", head[0]] : head.slice(0, 2);
      dateToken = [...tokens.slice(marker + 1)].reverse().find(token => /^[0-9OILSBZQ|]{6}$/.test(token)) ?? null;
    } else {
      const trio = tokens.filter(numeric);
      if (trio.length === 3 && trio[0].length >= 4 && trio[1].length <= 3 && trio[2].length === 6) { before = trio.slice(0, 2); dateToken = trio[2]; }
      else continue;
    }
    if (!dateToken && !before.length) continue;
    used.add(entry);
    const confidence = confidenceOf(entry);
    const grade = (token, check) => {
      const fixed = fixDigits(token);
      if (!fixed.ok || !check(fixed.value)) return { value: "", mark: MARK_MISSING, rejected: token };
      return { value: fixed.value, mark: fixed.changed || (confidence !== null && confidence < DOUBT_BELOW) ? MARK_DOUBTFUL : MARK_OK, corrected: fixed.changed };
    };
    if (before[0]) found.reference ??= grade(before[0], value => value.length >= 4 && value.length <= 8);
    if (before[1]) found.lot ??= grade(before[1], value => value.length >= 1 && value.length <= 3);
    if (dateToken) found.date ??= grade(dateToken, validDate);
    break;
  }
  return found;
}

// ---------------------------------------------------------------- serie
function findSerial(entries, used) {
  const candidates = [];
  for (const entry of entries) {
    if (used.has(entry)) continue;
    const stripped = entry.text.replace(/^(?:S\/N|SN|S\.N\.?|SERIAL(?: NO\.?| NUMBER)?|SER\.?)[: ]+/, "").trim();
    const match = stripped.match(/^([A-Z0-9]{4}) ?([A-Z0-9]{4})$/);
    if (!match) continue;
    const value = `${match[1]} ${match[2]}`;
    // Las series de estos dispositivos llevan cifras; dos palabras de cuatro letras («BLUR BLUR») no son una serie.
    if (!/\d/.test(value)) continue;
    candidates.push({ entry, value, hasDigit: true, hasLetter: /[A-Z]/.test(value), size: entry.height });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => Number(b.hasDigit && b.hasLetter) - Number(a.hasDigit && a.hasLetter) || Number(b.hasDigit) - Number(a.hasDigit) || b.size - a.size);
  const best = candidates[0];
  used.add(best.entry);
  const confidence = confidenceOf(best.entry);
  const doubtful = (CONFUSABLE.test(best.value) && (confidence === null || confidence < DOUBT_BELOW));
  return { value: best.value, mark: doubtful ? MARK_DOUBTFUL : MARK_OK, corrected: false };
}

/**
 * Interpreta las líneas del OCR.
 * @param {Array<{text: string, confidence?: number, box?: {y0: number, y1: number}}>} lines
 * @returns {{ fields: Record<string, string>, marks: Record<string, string>, notes: string[], filled: number }}
 */
export function parseLabelOcr(lines) {
  const entries = (Array.isArray(lines) ? lines : []).map(line => ({
    // Confianza conservadora: la de la línea o, si es menor, la de su palabra peor leída (un dígito dudoso en una línea «segura»).
    text: normalizeLine(line?.text), confidence: weakest(line),
    height: line?.box && Number.isFinite(line.box.y1 - line.box.y0) ? line.box.y1 - line.box.y0 : 0,
  })).filter(entry => entry.text);
  const used = new Set();
  const model = findModel(entries, used);
  const numbers = findNumbers(entries, used);
  const serial = findSerial(entries, used);
  const found = { serial, model, ...numbers };
  const fields = {}, marks = {}, notes = [];
  for (const name of FIELD_NAMES) {
    const item = found[name];
    fields[name] = item?.value ?? "";
    marks[name] = item ? item.mark : MARK_MISSING;
    if (item?.corrected) notes.push(`${name}: corregido por su posición`);
    if (item?.mark === MARK_MISSING && item.rejected) notes.push(`${name}: «${item.rejected}» no es válido, escríbelo`);
  }
  return { fields, marks, notes, filled: FIELD_NAMES.filter(name => fields[name]).length };
}

/** Une varias lecturas (varios pasos de mejora): por campo, el valor más repetido; si no coinciden, queda marcado para revisar. */
export function mergeParses(parses) {
  const list = parses.filter(Boolean);
  const fields = {}, marks = {}, notes = [];
  for (const name of FIELD_NAMES) {
    const votes = new Map();
    for (const parse of list) {
      const value = parse.fields[name];
      if (!value) continue;
      const entry = votes.get(value) ?? { count: 0, ok: 0 };
      entry.count++; if (parse.marks[name] === MARK_OK) entry.ok++;
      votes.set(value, entry);
    }
    const ranked = [...votes.entries()].sort((a, b) => b[1].count - a[1].count || b[1].ok - a[1].ok);
    if (!ranked.length) { fields[name] = ""; marks[name] = MARK_MISSING; continue; }
    const [value, info] = ranked[0];
    fields[name] = value;
    marks[name] = ranked.length > 1 || info.ok === 0 ? MARK_DOUBTFUL : MARK_OK;
    if (ranked.length > 1) notes.push(`${name}: las lecturas no coinciden, revísalo`);
  }
  for (const parse of list) for (const note of parse.notes) if (!notes.includes(note)) notes.push(note);
  return { fields, marks, notes, filled: FIELD_NAMES.filter(name => fields[name]).length };
}

export const isComplete = parse => Boolean(parse?.fields.serial && parse.fields.model && parse.fields.date
  && parse.marks.serial !== MARK_MISSING && parse.marks.date === MARK_OK && parse.marks.model !== MARK_MISSING);

// ---------------------------------------------------------------- QR
/** QR de un sensor: `<serie> <modelo> <referencia> <lote> <fecha>` con la serie en dos palabras. Los demás (el mando) devuelven null. */
export function parseLabelQrText(text) {
  const tokens = String(text ?? "").trim().split(/\s+/);
  if (tokens.length < 3 || !/^[A-Z0-9]{4}$/.test(tokens[0]) || !/^[A-Z0-9]{4}$/.test(tokens[1]) || !/^GW-/.test(tokens[2])) return null;
  const built = buildLabelText({ serial: `${tokens[0]} ${tokens[1]}`, model: tokens[2], reference: tokens[3], lot: tokens[4], date: tokens[5] });
  return built.ok && built.text === tokens.join(" ") ? { fields: built.fields, text: built.text } : null;
}

/**
 * Decide qué hacer con la lectura del texto y del QR de la foto.
 * @returns {{ kind: "fields", fields, marks, notes, qrCheck: "match"|"mismatch"|"none", qrFields?: object, source: "text"|"qr" }
 *   | { kind: "qr-text", text: string } | { kind: "manual", fields, marks, notes }}
 */
export function combineReads({ parsed, qr }) {
  const qrParsed = qr?.ok ? parseLabelQrText(qr.text) : null;
  const marks = { ...parsed.marks }, fields = { ...parsed.fields }, notes = [...parsed.notes];
  if (parsed.fields.serial) {
    if (!qrParsed) return { kind: "fields", fields, marks, notes, qrCheck: "none", source: "text" };
    const built = buildLabelText(fields);
    if (built.ok && built.text === qrParsed.text) {
      for (const name of FIELD_NAMES) if (fields[name]) marks[name] = MARK_OK;
      return { kind: "fields", fields, marks, notes, qrCheck: "match", source: "text" };
    }
    // Misma serie: lo que falte en el texto se completa con el QR (que va protegido con corrección de errores).
    if (qrParsed.fields.serial === fields.serial) {
      for (const name of FIELD_NAMES) if (!fields[name] && qrParsed.fields[name]) { fields[name] = qrParsed.fields[name]; marks[name] = MARK_OK; }
      const rebuilt = buildLabelText(fields);
      if (rebuilt.ok && rebuilt.text === qrParsed.text) return { kind: "fields", fields, marks, notes, qrCheck: "match", source: "text" };
    }
    notes.push("El QR de la foto no coincide con el texto leído: revisa los datos.");
    return { kind: "fields", fields, marks, notes, qrCheck: "mismatch", qrFields: qrParsed.fields, source: "text" };
  }
  if (qrParsed) {
    return { kind: "fields", fields: { ...qrParsed.fields }, marks: Object.fromEntries(FIELD_NAMES.map(name => [name, qrParsed.fields[name] ? MARK_OK : MARK_MISSING])),
      notes: [], qrCheck: "match", source: "qr" };
  }
  if (qr?.ok) return { kind: "qr-text", text: qr.text };
  return { kind: "manual", fields, marks, notes };
}
