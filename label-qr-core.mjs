// CONFIRMAR_CITAS-059: pestaña «Etiqueta QR». Núcleo puro (sin DOM, sin red): texto de la etiqueta de un dispositivo y su QR.
// El QR usa el MISMO formato que las etiquetas reales: una línea `<serie> <modelo> <referencia> <lote> <fecha AAMMDD>`, modo
// alfanumérico cuando se puede (si no, bytes), corrección de errores L y la versión mínima (los ejemplos del sensor dan 25×25).
// El generador (`qrcode`) se inyecta: en la app es el que ya trae Wifi Connect (`wifi-connect/vendor/qrcode-generator.js`, MIT, local).
// Nada de lo que se escribe o se lee sale del móvil.

export const LABEL_MODELS = ["GW-MC3-SHOCK", "GW-TAG2-BLK"];
export const LABEL_TEXT_MAX = 300;
const ALPHANUMERIC = /^[0-9A-Z $%*+\-./:]+$/;

/** Mayúsculas, espacios simples y sin espacios en los extremos (el espacio central de la serie se respeta). */
export function normalizeField(value) {
  return String(value ?? "").toUpperCase().replace(/\s+/g, " ").trim();
}

const FIELD_RULES = {
  serial: { label: "Número de serie", required: true, pattern: /^[0-9A-Z]{1,12}( [0-9A-Z]{1,12}){0,3}$/,
    message: "La serie solo lleva letras y números (con un espacio en medio, por ejemplo «3TNR 79EA»)." },
  model: { label: "Modelo", required: true, pattern: /^[0-9A-Z][0-9A-Z.\-]{0,31}$/,
    message: "El modelo solo lleva letras, números, guiones y puntos (por ejemplo «GW-MC3-SHOCK»)." },
  reference: { label: "Referencia", required: false, pattern: /^[0-9A-Z.\-]{1,20}$/,
    message: "La referencia solo lleva letras, números, guiones y puntos." },
  lot: { label: "Lote", required: false, pattern: /^[0-9A-Z.\-]{1,12}$/,
    message: "El lote solo lleva letras, números, guiones y puntos." },
  date: { label: "Fecha de fabricación", required: false, pattern: /^\d{6}$/,
    message: "La fecha va como AAMMDD (seis cifras, por ejemplo 260825)." },
};
export const LABEL_FIELDS = Object.keys(FIELD_RULES);
export const labelFieldLabel = name => FIELD_RULES[name]?.label ?? name;

function validDate(value) {
  const month = Number(value.slice(2, 4)), day = Number(value.slice(4, 6));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/**
 * Texto de la etiqueta a partir de los cinco campos. Los vacíos opcionales se omiten.
 * @returns {{ ok: true, text: string, fields: object } | { ok: false, errors: Record<string, string>, fields: object }}
 */
export function buildLabelText(input = {}) {
  const fields = Object.fromEntries(LABEL_FIELDS.map(name => [name, normalizeField(input[name])]));
  const errors = {};
  for (const [name, rule] of Object.entries(FIELD_RULES)) {
    const value = fields[name];
    if (!value) { if (rule.required) errors[name] = `Falta ${rule.label.toLowerCase()}.`; continue; }
    if (!rule.pattern.test(value) || (name === "date" && !validDate(value))) errors[name] = rule.message;
  }
  if (Object.keys(errors).length) return { ok: false, errors, fields };
  const text = LABEL_FIELDS.map(name => fields[name]).filter(Boolean).join(" ");
  if (text.length > LABEL_TEXT_MAX) return { ok: false, errors: { serial: "Los datos son demasiado largos para una etiqueta." }, fields };
  return { ok: true, text, fields };
}

/** Texto leído de una foto: se conserva tal cual (sin pasar a mayúsculas), solo sin saltos ni caracteres de control. */
export function cleanReadText(value) {
  // eslint-disable-next-line no-control-regex
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, LABEL_TEXT_MAX);
}

export const qrMode = text => ALPHANUMERIC.test(text) ? "Alphanumeric" : "Byte";

/**
 * Codifica `text` con el generador inyectado.
 * @returns {{ text: string, mode: "Alphanumeric"|"Byte", size: number, version: number, isDark: (row: number, col: number) => boolean }}
 */
export function encodeQr(text, qrcode) {
  const clean = String(text ?? "");
  if (!clean || clean.length > LABEL_TEXT_MAX) throw new RangeError("Texto de etiqueta no válido.");
  if (typeof qrcode !== "function") throw new TypeError("Generador de QR no disponible.");
  const mode = qrMode(clean);
  const qr = qrcode(0, "L");
  // Con texto que no es alfanumérico se codifica en UTF-8 (lo que leen las apps); el cambio es solo para esta llamada: el generador
  // se comparte con Wifi Connect y su comportamiento no se toca.
  const previous = qrcode.stringToBytes;
  if (mode === "Byte" && qrcode.stringToBytesFuncs?.["UTF-8"]) qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
  try {
    qr.addData(clean, mode);
    qr.make();
  } finally {
    if (previous) qrcode.stringToBytes = previous;
  }
  const size = qr.getModuleCount();
  const modules = Array.from({ length: size }, (_, row) => Uint8Array.from({ length: size }, (__, col) => qr.isDark(row, col) ? 1 : 0));
  return { text: clean, mode, size, version: (size - 17) / 4, isDark: (row, col) => modules[row]?.[col] === 1 };
}

/** Imagen RGBA (negro sobre blanco) con la zona de silencio de 4 módulos, para leerla de vuelta en las pruebas y para exportar. */
export function qrToPixels(qr, { scale = 8, quiet = 4 } = {}) {
  const modules = qr.size + 2 * quiet;
  const width = modules * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let row = 0; row < qr.size; row++) {
    for (let col = 0; col < qr.size; col++) {
      if (!qr.isDark(row, col)) continue;
      for (let y = 0; y < scale; y++) {
        for (let x = 0; x < scale; x++) {
          const at = (((row + quiet) * scale + y) * width + (col + quiet) * scale + x) * 4;
          data[at] = data[at + 1] = data[at + 2] = 0;
        }
      }
    }
  }
  return { data, width, height: width };
}
