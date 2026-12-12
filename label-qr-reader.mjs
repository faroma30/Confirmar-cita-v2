// CONFIRMAR_CITAS-059: lector de QR «que mejora la imagen hasta leerla». Núcleo puro (sin DOM, sin red): trabaja sobre píxeles RGBA
// y usa el decodificador que se le inyecta (en la app, el `jsQR` que ya trae Wifi Connect; en el navegador, además, el
// `BarcodeDetector` si existe). Prueba, de más barato a más caro: la imagen tal cual, contraste, umbral local (sombras y reflejos),
// umbral global, quitar ruido, nitidez, otros tamaños y recortes. Nada se guarda ni sale del móvil.

export const READ_MESSAGES = {
  too_small: "La foto es muy pequeña: acércate más para que el QR ocupe buena parte de la imagen.",
  blurry: "La foto está muy borrosa: apoya el móvil, deja que enfoque y vuelve a hacerla.",
  glare: "Hay un reflejo sobre la etiqueta: inclina un poco el móvil o cambia la luz y vuelve a hacerla.",
  low_contrast: "Hay muy poco contraste: usa más luz y vuelve a hacer la foto.",
  not_found: "No he podido leer ningún QR. Acércate más, con buena luz y sin reflejos, y comprueba que el QR sale entero en la foto (si está incompleto o roto no se puede leer).",
};

export const READ_LIMITS = { maxSide: 1600, maxAttempts: 48, budgetMs: 9000 };

// ---------------------------------------------------------------- píxeles
export function toGray({ data, width, height }) {
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
  return { gray, width, height };
}

export function grayToRgba({ gray, width, height }) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) { data[p] = data[p + 1] = data[p + 2] = gray[i]; data[p + 3] = 255; }
  return { data, width, height };
}

function percentile(gray, fraction) {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) histogram[gray[i]]++;
  const target = gray.length * fraction;
  let seen = 0;
  for (let value = 0; value < 256; value++) { seen += histogram[value]; if (seen >= target) return value; }
  return 255;
}

/** Estira el rango entre los percentiles 2 y 98 a 0–255. */
export function stretch(image) {
  const low = percentile(image.gray, 0.02), high = percentile(image.gray, 0.98);
  const span = Math.max(1, high - low);
  const out = new Uint8ClampedArray(image.gray.length);
  for (let i = 0; i < out.length; i++) out[i] = ((image.gray[i] - low) * 255) / span;
  return { gray: out, width: image.width, height: image.height };
}

export function otsuThreshold(gray) {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) histogram[gray[i]]++;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * histogram[t];
  let weightBack = 0, sumBack = 0, best = 0, threshold = 128;
  for (let t = 0; t < 256; t++) {
    weightBack += histogram[t];
    if (!weightBack) continue;
    const weightFront = gray.length - weightBack;
    if (!weightFront) break;
    sumBack += t * histogram[t];
    const between = weightBack * weightFront * ((sumBack / weightBack) - ((sum - sumBack) / weightFront)) ** 2;
    if (between > best) { best = between; threshold = t; }
  }
  return threshold;
}

export function binarize(image, threshold = otsuThreshold(image.gray)) {
  const out = new Uint8ClampedArray(image.gray.length);
  for (let i = 0; i < out.length; i++) out[i] = image.gray[i] > threshold ? 255 : 0;
  return { gray: out, width: image.width, height: image.height };
}

/** Umbral local (media de una ventana con imagen integral): aguanta sombras, degradados de luz y reflejos suaves. */
export function adaptiveThreshold(image, { window: size = Math.max(15, Math.round(Math.min(image.width, image.height) / 8)), bias = 0.07 } = {}) {
  const { gray, width, height } = image;
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) { row += gray[y * width + x]; integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row; }
  }
  const half = size >> 1;
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(height, y + half + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(width, x + half + 1);
      const sum = integral[y1 * stride + x1] - integral[y0 * stride + x1] - integral[y1 * stride + x0] + integral[y0 * stride + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      out[y * width + x] = gray[y * width + x] > mean * (1 - bias) ? 255 : 0;
    }
  }
  return { gray: out, width, height };
}

/** Desenfoque 3×3 (media): quita el ruido de grano antes de umbralizar. */
export function denoise(image) {
  const { gray, width, height } = image;
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx >= 0 && xx < width) { sum += gray[yy * width + xx]; count++; } }
      }
      out[y * width + x] = sum / count;
    }
  }
  return { gray: out, width, height };
}

/** Nitidez (máscara de enfoque con núcleo 3×3). */
export function sharpen(image) {
  const { gray, width, height } = image;
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const up = gray[Math.max(0, y - 1) * width + x], down = gray[Math.min(height - 1, y + 1) * width + x];
      const left = gray[y * width + Math.max(0, x - 1)], right = gray[y * width + Math.min(width - 1, x + 1)];
      out[at] = 5 * gray[at] - up - down - left - right;
    }
  }
  return { gray: out, width, height };
}

/** Cambio de tamaño bilineal. */
export function resize(image, factor) {
  const width = Math.max(1, Math.round(image.width * factor)), height = Math.max(1, Math.round(image.height * factor));
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(image.height - 1, Math.max(0, (y + 0.5) / factor - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(image.height - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(image.width - 1, Math.max(0, (x + 0.5) / factor - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(image.width - 1, x0 + 1), fx = sx - x0;
      const a = image.gray[y0 * image.width + x0], b = image.gray[y0 * image.width + x1];
      const c = image.gray[y1 * image.width + x0], d = image.gray[y1 * image.width + x1];
      out[y * width + x] = a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
    }
  }
  return { gray: out, width, height };
}

export function crop(image, left, top, width, height) {
  const x0 = Math.max(0, Math.round(left)), y0 = Math.max(0, Math.round(top));
  const w = Math.max(1, Math.min(image.width - x0, Math.round(width))), h = Math.max(1, Math.min(image.height - y0, Math.round(height)));
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) out.set(image.gray.subarray((y0 + y) * image.width + x0, (y0 + y) * image.width + x0 + w), y * w);
  return { gray: out, width: w, height: h };
}

// ---------------------------------------------------------------- diagnóstico (por qué no se lee)
/**
 * Medidas sencillas de la foto: tamaño, contraste, reflejo (bloques centrales totalmente saturados: el papel blanco de los bordes no
 * cuenta) y nitidez (varianza del laplaciano normalizada con el contraste).
 */
export function imageStats(image) {
  const small = Math.max(image.width, image.height) > 640 ? resize(image, 640 / Math.max(image.width, image.height)) : image;
  const { gray, width, height } = small;
  const low = percentile(gray, 0.05), high = percentile(gray, 0.95);
  const block = 24;
  let blocks = 0, saturated = 0;
  for (let by = Math.floor(height * 0.2 / block); by * block < height * 0.8 - block; by++) {
    for (let bx = Math.floor(width * 0.2 / block); bx * block < width * 0.8 - block; bx++) {
      let lowest = 255;
      for (let y = 0; y < block && lowest >= 250; y++) for (let x = 0; x < block; x++) lowest = Math.min(lowest, gray[(by * block + y) * width + bx * block + x]);
      blocks++;
      if (lowest >= 250) saturated++;
    }
  }
  let sum = 0, sumSquares = 0, count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x;
      const laplacian = 4 * gray[at] - gray[at - 1] - gray[at + 1] - gray[at - width] - gray[at + width];
      sum += laplacian; sumSquares += laplacian * laplacian; count++;
    }
  }
  const variance = count ? sumSquares / count - (sum / count) ** 2 : 0;
  const contrast = high - low;
  return { width: image.width, height: image.height, contrast, glare: blocks ? saturated / blocks : 0, sharpness: variance / (contrast * contrast + 25) };
}

export function diagnose(stats) {
  if (Math.max(stats.width, stats.height) < 240) return "too_small";
  if (stats.contrast < 45) return "low_contrast";
  // La borrosidad va antes que el reflejo: una etiqueta blanca desenfocada tiene bloques saturados sin ser un reflejo.
  if (stats.sharpness < 0.012) return "blurry";
  if (stats.glare > 0.12) return "glare";
  return "not_found";
}

// ---------------------------------------------------------------- lectura
function limited(image, maxSide) {
  const side = Math.max(image.width, image.height);
  return side > maxSide ? resize(image, maxSide / side) : image;
}

/** Lista de pasos de mejora, de más barato a más caro. Cada paso construye su imagen en el momento de usarse. */
export function enhancementPlan(base) {
  const plan = [
    { name: "imagen original", build: () => base },
    { name: "contraste ajustado", build: () => stretch(base) },
    { name: "luz corregida", build: () => adaptiveThreshold(stretch(base)) },
    { name: "blanco y negro", build: () => binarize(stretch(base)) },
    { name: "ruido quitado", build: () => stretch(denoise(base)) },
    { name: "ruido quitado y luz corregida", build: () => adaptiveThreshold(stretch(denoise(base))) },
    { name: "nitidez", build: () => stretch(sharpen(denoise(base))) },
  ];
  const side = Math.max(base.width, base.height);
  const scales = [0.75, 0.5, 0.35];
  if (side <= 900) scales.unshift(1.5, 2);
  for (const factor of scales) {
    plan.push({ name: `ampliada ×${factor}`, build: () => stretch(resize(base, factor)) });
    plan.push({ name: `ampliada ×${factor} y luz corregida`, build: () => adaptiveThreshold(stretch(resize(base, factor))) });
  }
  for (const [label, fraction, ox, oy] of [["centro", 0.7, 0.15, 0.15], ["centro cerrado", 0.5, 0.25, 0.25], ["arriba izquierda", 0.6, 0, 0],
    ["arriba derecha", 0.6, 0.4, 0], ["abajo izquierda", 0.6, 0, 0.4], ["abajo derecha", 0.6, 0.4, 0.4]]) {
    plan.push({ name: `recorte ${label}`, build: () => {
      const part = crop(base, base.width * ox, base.height * oy, base.width * fraction, base.height * fraction);
      const factor = Math.max(1, Math.min(2, 700 / Math.max(part.width, part.height)));
      return adaptiveThreshold(stretch(factor > 1 ? resize(part, factor) : part));
    } });
  }
  return plan;
}

const idle = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Lee el QR de una imagen RGBA mejorándola paso a paso.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} image
 * @param {{ decode: Function, nativeDetect?: Function|null, onStep?: Function, now?: () => number, yieldControl?: () => Promise<void>,
 *   limits?: object }} options  `decode(rgba, width, height, options)` = jsQR; `nativeDetect(image)` opcional (BarcodeDetector).
 * @returns {Promise<{ ok: true, text: string, attempt: number, step: string, engine: string } | { ok: false, reason: string, message: string, attempts: number }>}
 */
export async function readLabelQr(image, { decode, nativeDetect = null, onStep = () => {}, now = () => Date.now(), yieldControl = idle, limits = READ_LIMITS } = {}) {
  if (typeof decode !== "function") throw new TypeError("Lector de QR no disponible.");
  const started = now();
  const base = limited(toGray(image), limits.maxSide);
  let attempts = 0;
  const found = (text, step, engine) => ({ ok: true, text, attempt: attempts, step, engine });
  if (nativeDetect) {
    attempts++;
    onStep({ attempt: attempts, step: "lector del navegador" });
    try {
      const text = await nativeDetect(image);
      if (typeof text === "string" && text) return found(text, "lector del navegador", "BarcodeDetector");
    } catch { /* el lector del navegador falla o no existe: se sigue con el propio */ }
  }
  for (const step of enhancementPlan(base)) {
    if (attempts >= limits.maxAttempts || now() - started > limits.budgetMs) break;
    attempts++;
    onStep({ attempt: attempts, step: step.name });
    await yieldControl();
    const candidate = step.build();
    const rgba = grayToRgba(candidate);
    const hit = decode(rgba.data, rgba.width, rgba.height, { inversionAttempts: "attemptBoth" });
    if (hit && typeof hit.data === "string" && hit.data) return found(hit.data, step.name, "jsQR");
  }
  const reason = diagnose(imageStats(base));
  return { ok: false, reason, message: READ_MESSAGES[reason], attempts };
}
