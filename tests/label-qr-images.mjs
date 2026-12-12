// Ayudante de las pruebas del 059 (no se publica): genera imágenes de QR degradadas con datos ficticios y un generador pseudoaleatorio fijo.
export function makeRandom(seed = 12345) {
  let state = seed >>> 0;
  const uniform = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
  const gauss = () => { let sum = 0; for (let i = 0; i < 6; i++) sum += uniform(); return (sum - 3) / 0.7071; };
  return { uniform, gauss };
}

export function pad(img, margin, background = 200) {
  const width = img.width + 2 * margin, height = img.height + 2 * margin;
  const data = new Uint8ClampedArray(width * height * 4).fill(background);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const from = (y * img.width + x) * 4, to = ((y + margin) * width + x + margin) * 4;
      data[to] = img.data[from]; data[to + 1] = img.data[from + 1]; data[to + 2] = img.data[from + 2];
    }
  }
  return { data, width, height };
}

/** Aplica `f(valorGris, x, y)` a cada píxel (devuelve gris). */
export function mapGray(img, f) {
  const data = new Uint8ClampedArray(img.data);
  for (let p = 0, i = 0; p < data.length; p += 4, i++) {
    data[p] = data[p + 1] = data[p + 2] = f(data[p], i % img.width, (i / img.width) | 0);
    data[p + 3] = 255;
  }
  return { ...img, data };
}

export function boxBlur(img, radius) {
  const gray = new Float32Array(img.width * img.height);
  for (let i = 0; i < gray.length; i++) gray[i] = img.data[i * 4];
  const out = new Float32Array(gray.length);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      let sum = 0, count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < img.width && yy < img.height) { sum += gray[yy * img.width + xx]; count++; }
        }
      }
      out[y * img.width + x] = sum / count;
    }
  }
  return mapGray(img, (_, x, y) => out[y * img.width + x]);
}

export function rotate(img, degrees, background = 200) {
  const rad = degrees * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const width = Math.ceil(Math.abs(img.width * cos) + Math.abs(img.height * sin));
  const height = Math.ceil(Math.abs(img.width * sin) + Math.abs(img.height * cos));
  const data = new Uint8ClampedArray(width * height * 4).fill(background);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - width / 2, dy = y - height / 2;
      const sx = Math.round(dx * cos + dy * sin + img.width / 2), sy = Math.round(-dx * sin + dy * cos + img.height / 2);
      if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
      const from = (sy * img.width + sx) * 4, to = (y * width + x) * 4;
      data[to] = img.data[from]; data[to + 1] = img.data[from + 1]; data[to + 2] = img.data[from + 2];
    }
  }
  return { data, width, height };
}

export function cropLeft(img, fraction) {
  const width = Math.floor(img.width * fraction), height = img.height;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * img.width + x) * 4, to = (y * width + x) * 4;
      data[to] = img.data[from]; data[to + 1] = img.data[from + 1]; data[to + 2] = img.data[from + 2]; data[to + 3] = 255;
    }
  }
  return { data, width, height };
}

/** Los casos de degradación que usan las pruebas y el experimento. */
export function degradedCases(clean, qrToPixels, qr) {
  const { gauss } = makeRandom(2026);
  return {
    limpio: clean,
    ruido: mapGray(clean, v => v + gauss() * 45),
    ruidoFuerte: mapGray(clean, v => v + gauss() * 70),
    borrosoLeve: boxBlur(clean, 2),
    borroso: boxBlur(clean, 4),
    pocoContraste: mapGray(clean, v => 120 + v * 0.18),
    sombra: mapGray(clean, (v, x) => v * (0.35 + 0.65 * (1 - x / clean.width))),
    giro90: rotate(clean, 90),
    giro180: rotate(clean, 180),
    giro30: rotate(clean, 30),
    giro17ConMarco: rotate(pad(clean, 120), 17),
    pequeno: qrToPixels(qr, { scale: 3 }),
    conMarco: pad(clean, 200),
    combinado: mapGray(boxBlur(rotate(pad(clean, 80), 12), 1), (v, x) => (v * 0.5 + 90) * (0.6 + 0.4 * (x / 600)) + gauss() * 22),
    reflejo: mapGray(clean, (v, x, y) => Math.hypot(x - clean.width * 0.6, y - clean.height * 0.4) < clean.width * 0.22 ? 255 : v),
    ilegible: mapGray(clean, () => 128 + gauss() * 30),
    mitad: cropLeft(clean, 0.55),
  };
}
