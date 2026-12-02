// CONFIRMAR_CITAS-046: importar una ruta de TOA (JSON `enruta-ruta-v1` o el antiguo `citafirme-ruta-v1`) a Mis rutas.
// Todo ocurre en el navegador: no hay base de datos, ni servidor, ni red. Solo se conservan los campos
// permitidos; el nombre, el teléfono y el DNI no se leen aunque vinieran en el texto.

// Lista de técnicos que ven «Pegar ruta de TOA». ÚNICO sitio: para ampliarla basta con añadir un código.
export const TOA_PASTE_ALLOWED_CODES = Object.freeze(["Q04780"]);

export function toaPasteAllowed(code) {
  if (typeof code !== "string") return false;
  const normalized = code.trim().replace(/[\s-]+/g, "").toUpperCase();
  return Boolean(normalized) && TOA_PASTE_ALLOWED_CODES.includes(normalized);
}

export const TOA_FORMATS = Object.freeze(["enruta-ruta-v1", "citafirme-ruta-v1"]);
export const TOA_MAX_TEXT = 120_000;
export const TOA_MAX_ACTIVITIES = 60;
export const TOA_FRAGMENT_KEY = "toa";

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const CONTROL = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu;
// Parecido a un teléfono (9 o más cifras seguidas) o a un DNI/NIE: el campo se descarta entero.
const SENSITIVE = /(?:\p{N}[ .()\p{Pd}]*){9,}|\b\d{8}[A-Za-z]\b|\b[XYZxyz]\d{7}[A-Za-z]\b/u;

// Nombres admitidos por campo (el formato actual y alias en español, por si el script los usa).
const ALIASES = {
  start: ["start", "inicio", "hora_inicio", "horaInicio"],
  end: ["end", "fin", "hora_fin", "horaFin"],
  type: ["type", "tipo"],
  postalCode: ["postalCode", "codigoPostal", "codigo_postal", "cp"],
  locality: ["locality", "localidad", "municipality", "poblacion", "population"],
  address: ["address", "direccion", "street", "calle"],
};
const LIST_ALIASES = ["activities", "actividades"];
const FORMAT_ALIASES = ["format", "formato", "schema"];
const DATE_ALIASES = ["date", "fecha", "day", "dia"];

function pick(source, names) {
  for (const name of names) if (Object.hasOwn(source, name)) return source[name];
  return undefined;
}

function cleanText(value, max) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") throw new Error("invalid");
  const text = value.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if ([...text].length > max) throw new Error("invalid");
  return SENSITIVE.test(text) ? "" : text;
}

function cleanTime(value, required) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new Error("invalid");
    return "";
  }
  if (typeof value !== "string") throw new Error("invalid");
  const match = TIME.exec(value.trim());
  if (!match) throw new Error("invalid");
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

export function parseToaRoute(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("No hay ninguna ruta de TOA para cargar. Copia la ruta con el botón «Copiar ruta» del script.");
  if (input.length > TOA_MAX_TEXT) throw new Error("El texto es demasiado largo para ser una ruta de TOA.");
  let data;
  try { data = JSON.parse(input); }
  catch { throw new Error("El texto no es una ruta de TOA válida (no es JSON). Copia la ruta de nuevo con «Copiar ruta»."); }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("El texto no es una ruta de TOA válida.");
  }
  const format = pick(data, FORMAT_ALIASES);
  if (!TOA_FORMATS.includes(format)) {
    throw new Error("Formato no reconocido. Se esperaba «enruta-ruta-v1» o «citafirme-ruta-v1».");
  }
  const list = pick(data, LIST_ALIASES);
  if (!Array.isArray(list) || !list.length) throw new Error("La ruta de TOA no trae ninguna actividad.");
  if (list.length > TOA_MAX_ACTIVITIES) throw new Error("La ruta de TOA trae demasiadas actividades.");
  const rawDate = pick(data, DATE_ALIASES);
  let date = null;
  if (rawDate !== undefined && rawDate !== null && rawDate !== "") {
    if (typeof rawDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      || Number.isNaN(Date.parse(rawDate + "T00:00:00Z"))
      || new Date(rawDate + "T00:00:00Z").toISOString().slice(0, 10) !== rawDate) {
      throw new Error("La fecha de la ruta de TOA no es válida.");
    }
    date = rawDate;
  }
  const rows = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Una actividad de la ruta de TOA no es válida.");
    try {
      const type = cleanText(pick(item, ALIASES.type), 80);
      if (!type) throw new Error("invalid");
      const time = cleanTime(pick(item, ALIASES.start), true);
      const endTime = cleanTime(pick(item, ALIASES.end), false);
      const street = cleanText(pick(item, ALIASES.address), 200);
      const postal = cleanText(pick(item, ALIASES.postalCode), 20).replace(/\s+/g, "");
      const locality = cleanText(pick(item, ALIASES.locality), 100);
      rows.push({
        type, time, end_time: endTime || null,
        // Sin calle no hay dirección: comida, desplazamientos, alianzas y recogidas quedan «sin ubicación».
        full_address: street, postal_code: street && /^\d{5}$/.test(postal) ? postal : "",
        population: street ? locality : "",
      });
    } catch { throw new Error("Una actividad de la ruta de TOA tiene datos no válidos (tipo u hora)."); }
  }
  return { date, rows };
}

// `#toa=<JSON en base64url>`: el fragmento nunca viaja a ningún servidor.
export function decodeToaFragment(hash) {
  if (typeof hash !== "string") return null;
  const match = new RegExp(`^#${TOA_FRAGMENT_KEY}=([A-Za-z0-9_-]+)$`).exec(hash);
  if (!match || match[1].length > TOA_MAX_TEXT) return null;
  try {
    const base64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
  } catch { return null; }
}

export function toaSummary(route) {
  const located = route.rows.filter(row => row.full_address).length;
  return `${route.rows.length} actividades${route.date ? " del " + route.date.split("-").reverse().join("/") : ""}, ${located} con dirección`;
}
