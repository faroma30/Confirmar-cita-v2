// CONFIRMAR_CITAS-061: «Desde foto» lee el TEXTO impreso de la etiqueta y rellena los datos; el QR es un apoyo. Sin red, sin Supabase y con
// datos ficticios. El motor de texto (Tesseract) corre en el navegador y no se puede ejecutar aquí: estas pruebas usan las líneas que
// devolvería (con sus confusiones típicas) y comprueban todo lo que hay detrás. La lectura con el motor real se prueba en navegador.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import jsQR from "../wifi-connect/vendor/jsQR.js";
import { encodeQr, qrToPixels } from "../label-qr-core.mjs";
import { FIELD_NAMES, MARK_DOUBTFUL, MARK_MISSING, MARK_OK, combineReads, emptyParse, fixDigits, mergeParses, normalizeLine, parseLabelOcr, parseLabelQrText } from "../label-qr-text.mjs";
import { OCR_LIMITS, createLabelOcr, linesFromBlocks, ocrPasses } from "../label-qr-ocr.mjs";
import { createLabelQrController } from "../label-qr-ui.mjs";
import { degradedCases } from "./label-qr-images.mjs";

const require = createRequire(import.meta.url);
const qrcode = require("../wifi-connect/vendor/qrcode-generator.js");
const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const SENSOR_A = "3TNR 79EA GW-MC3-SHOCK 121295 40 260423";
const SENSOR_B = "3U4P B2LX GW-MC3-SHOCK 121295 41 260825";
const MANDO = "GW-TAG2-BLK 100001 AB12CD34 77 260101"; // código interno ficticio
const L = (text, confidence = 95, y0 = 0.1, y1 = 0.2) => ({ text, confidence, box: { y0, y1 } });
const etiqueta = (serie, modelo, ref, lote, fecha, extra = {}) => [
  L(serie, extra.serie ?? 96, 0.05, 0.2), L(modelo, extra.modelo ?? 95, 0.25, 0.3), L(`${ref} ${lote} MFG Date ${fecha}`, extra.numeros ?? 94, 0.35, 0.4), L("CE FC", 90, 0.5, 0.55), L("Made in China", 90, 0.6, 0.65)];

// ---------------------------------------------------------------- interpretación del texto
test("las dos etiquetas del sensor dan los cinco campos, todos seguros, y el QR igual que «Escribir datos»", () => {
  for (const [lineas, texto] of [[etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "40", "260423"), SENSOR_A], [etiqueta("3U4P B2LX", "GW-MC3-SHOCK", "121295", "41", "260825"), SENSOR_B]]) {
    const lectura = parseLabelOcr(lineas);
    assert.equal(lectura.filled, 5);
    assert.ok(FIELD_NAMES.every(campo => lectura.marks[campo] === MARK_OK), JSON.stringify(lectura.marks));
    const construido = parseLabelQrText(texto);
    assert.deepEqual(lectura.fields, construido.fields);
    assert.deepEqual(qrToPixels(encodeQr(construido.text, qrcode)).data, qrToPixels(encodeQr(texto, qrcode)).data);
  }
});

test("correcciones por posición: en referencia, lote y fecha todo son cifras (O/0, I/1, S/5, B/8, Z/2) y se marcan para revisar", () => {
  assert.deepEqual(fixDigits("12I295"), { value: "121295", changed: true, ok: true });
  assert.deepEqual(fixDigits("4O"), { value: "40", changed: true, ok: true });
  assert.deepEqual(fixDigits("26O4Z3"), { value: "260423", changed: true, ok: true });
  assert.deepEqual(fixDigits("S5B8"), { value: "5588", changed: true, ok: true });
  assert.equal(fixDigits("12G295").ok, false, "una G es 6 o 9: no se adivina");
  const lectura = parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "12I295", "4O", "26O423"));
  assert.deepEqual(lectura.fields, { serial: "3TNR 79EA", model: "GW-MC3-SHOCK", reference: "121295", lot: "40", date: "260423" });
  assert.equal(lectura.marks.reference, MARK_DOUBTFUL);
  assert.equal(lectura.marks.lot, MARK_DOUBTFUL);
  assert.equal(lectura.marks.date, MARK_DOUBTFUL);
  assert.equal(lectura.marks.serial, MARK_OK);
  assert.ok(lectura.notes.some(nota => /corregido por su posición/.test(nota)));
});

test("«MFG Date» mal leído (MEG, DATE, Dale…) o pegado, y lo que se cuela en la línea, no rompe la lectura", () => {
  for (const marcador of ["MFG Date", "MEG Date", "MFG DATE", "MFG. Date:", "MF6 Date"]) {
    const lectura = parseLabelOcr([L("3TNR 79EA"), L("GW-MC3-SHOCK"), L(`121295 40 ${marcador} 260423`)]);
    assert.deepEqual([lectura.fields.reference, lectura.fields.lot, lectura.fields.date], ["121295", "40", "260423"], marcador);
  }
  assert.equal(parseLabelOcr([L("3TNR79EA"), L("GW-MC3-SHOCK")]).fields.serial, "3TNR 79EA", "serie pegada");
  assert.equal(parseLabelOcr([L("S/N 3TNR 79EA"), L("GW-MC3-SHOCK")]).fields.serial, "3TNR 79EA", "con prefijo S/N");
  assert.equal(normalizeLine("  «3tnr — 79ea»  "), "3TNR - 79EA");
});

test("nada se inventa: lo ilegible queda vacío y marcado; un modelo parecido se ajusta al conocido y se marca; uno desconocido se conserva marcado", () => {
  const vacia = parseLabelOcr([L("blur blur"), L("x"), L("Made in China"), L("CE FC")]);
  assert.equal(vacia.filled, 0);
  assert.ok(FIELD_NAMES.every(campo => vacia.marks[campo] === MARK_MISSING));
  // Fecha imposible (mes 13) y referencia con una G: vacíos, no adivinados.
  const parcial = parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "12G295", "40", "261345"));
  assert.equal(parcial.fields.reference, "");
  assert.equal(parcial.fields.date, "");
  assert.equal(parcial.marks.reference, MARK_MISSING);
  assert.equal(parcial.marks.date, MARK_MISSING);
  assert.equal(parcial.fields.lot, "40");
  // Modelo con una cifra por una letra: se ajusta al modelo conocido pero queda para revisar.
  const modelo = parseLabelOcr([L("3TNR 79EA"), L("GW-MC3-SH0CK", 96)]);
  assert.deepEqual([modelo.fields.model, modelo.marks.model], ["GW-MC3-SHOCK", MARK_DOUBTFUL]);
  // Confusiones vistas con el motor real: «CW-MC3-sHocK» y «G W-MC3-SHock» se ajustan al modelo conocido y quedan para revisar.
  for (const leido of ["CW-MC3-sHocK", "G W-MC3-SHock", "6W-MC3-SHOCK"]) {
    const visto = parseLabelOcr([L("3TNR 79EA"), L(leido, 20)]);
    assert.deepEqual([visto.fields.model, visto.marks.model], ["GW-MC3-SHOCK", MARK_DOUBTFUL], leido);
  }
  assert.equal(parseLabelOcr([L("CW-ABCD-XYZW")]).fields.model, "", "un «CW-…» desconocido no se convierte en «GW-…»");
  // Modelo desconocido: se conserva tal cual, para revisar.
  const otro = parseLabelOcr([L("3TNR 79EA"), L("GW-ABC1-XYZ")]);
  assert.deepEqual([otro.fields.model, otro.marks.model], ["GW-ABC1-XYZ", MARK_DOUBTFUL]);
  // La referencia que sigue al modelo en la misma línea no se mete en el modelo.
  assert.equal(parseLabelOcr([L("GW-TAG2-BLK 100001")]).fields.model, "GW-TAG2-BLK");
  // Dos palabras de cuatro letras no son una serie.
  assert.equal(parseLabelOcr([L("MADE INCH"), L("GW-MC3-SHOCK")]).fields.serial, "");
});

test("la serie con caracteres confundibles y poca confianza se marca; con buena confianza no", () => {
  assert.equal(parseLabelOcr(etiqueta("3U4P B2LX", "GW-MC3-SHOCK", "121295", "41", "260825", { serie: 60 })).marks.serial, MARK_DOUBTFUL);
  assert.equal(parseLabelOcr(etiqueta("3U4P B2LX", "GW-MC3-SHOCK", "121295", "41", "260825", { serie: 97 })).marks.serial, MARK_OK);
  assert.equal(parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "40", "260423", { serie: 50 })).marks.serial, MARK_OK, "sin caracteres confundibles");
});

test("varias lecturas se unen por voto; si no coinciden, el campo queda para revisar", () => {
  const buena = parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "40", "260423"));
  const igual = parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "40", "260423"));
  const distinta = parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "41", "260423"));
  const unida = mergeParses([buena, igual, distinta]);
  assert.equal(unida.fields.lot, "40");
  assert.equal(unida.marks.lot, MARK_DOUBTFUL);
  assert.equal(unida.marks.serial, MARK_OK);
  assert.ok(unida.notes.some(nota => /lot: las lecturas no coinciden/.test(nota)));
  // Un campo que falta en una lectura se completa con otra.
  const incompleta = parseLabelOcr([L("3TNR 79EA"), L("GW-MC3-SHOCK")]);
  assert.equal(mergeParses([incompleta, buena]).fields.date, "260423");
  assert.equal(mergeParses([]).filled, 0);
});

// ---------------------------------------------------------------- texto + QR
test("combinar texto y QR: coincide → comprobado; no coincide → aviso con los datos del QR; sin texto pero con QR de sensor → del QR; mando → solo QR; nada → a mano", () => {
  const texto = parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "12I295", "40", "260423"));
  const coincide = combineReads({ parsed: texto, qr: { ok: true, text: SENSOR_A } });
  assert.deepEqual([coincide.kind, coincide.qrCheck, coincide.source], ["fields", "match", "text"]);
  assert.ok(FIELD_NAMES.every(campo => coincide.marks[campo] === MARK_OK), "con el QR de acuerdo, ya no hay dudas");
  const sinQr = combineReads({ parsed: texto, qr: null });
  assert.deepEqual([sinQr.kind, sinQr.qrCheck], ["fields", "none"]);
  assert.equal(sinQr.marks.reference, MARK_DOUBTFUL);
  // Otro dato en el QR.
  const distinto = combineReads({ parsed: parseLabelOcr(etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "41", "260423")), qr: { ok: true, text: SENSOR_A } });
  assert.equal(distinto.qrCheck, "mismatch");
  assert.equal(distinto.qrFields.lot, "40");
  assert.equal(distinto.fields.lot, "41", "manda lo leído hasta que el técnico decida");
  assert.ok(distinto.notes.some(nota => /no coincide/.test(nota)));
  // Texto con la serie y un campo que falta: se completa con el QR si la serie es la misma.
  const completado = combineReads({ parsed: parseLabelOcr([L("3TNR 79EA"), L("GW-MC3-SHOCK")]), qr: { ok: true, text: SENSOR_A } });
  assert.deepEqual([completado.qrCheck, completado.fields.date], ["match", "260423"]);
  // Sin serie en el texto pero con el QR de un sensor.
  const delQr = combineReads({ parsed: emptyParse(), qr: { ok: true, text: SENSOR_B } });
  assert.deepEqual([delQr.kind, delQr.source, delQr.fields.serial], ["fields", "qr", "3U4P B2LX"]);
  // Mando: el QR no es de sensor, se usa tal cual (como en el 059).
  assert.deepEqual(combineReads({ parsed: emptyParse(), qr: { ok: true, text: MANDO } }), { kind: "qr-text", text: MANDO });
  // Nada: formulario a mano con lo poco que haya.
  const manual = combineReads({ parsed: parseLabelOcr([L("GW-MC3-SHOCK")]), qr: { ok: false, reason: "blurry" } });
  assert.deepEqual([manual.kind, manual.fields.model, manual.fields.serial], ["manual", "GW-MC3-SHOCK", ""]);
  assert.equal(parseLabelQrText(MANDO), null);
  assert.equal(parseLabelQrText("hola mundo"), null);
});

// ---------------------------------------------------------------- lector de texto (con un motor simulado)
const imagen = (ancho = 300, alto = 200) => ({ data: new Uint8ClampedArray(ancho * alto * 4).fill(200), width: ancho, height: alto });

test("las líneas de Tesseract se convierten a fracciones y los pasos de mejora son cinco (bloque de texto primero)", () => {
  const bloques = [{ paragraphs: [{ lines: [{ text: " 3TNR 79EA ", bbox: { x0: 10, y0: 20, x1: 110, y1: 60 }, confidence: 91, words: [{ text: "3TNR", confidence: 90 }] },
    { text: "sin caja", bbox: null }] }] }];
  const lineas = linesFromBlocks(bloques, 200, 100);
  assert.equal(lineas.length, 1);
  assert.deepEqual([lineas[0].text, lineas[0].confidence, lineas[0].box], ["3TNR 79EA", 91, { x0: 0.05, y0: 0.2, x1: 0.55, y1: 0.6 }]);
  assert.deepEqual(linesFromBlocks(null, 10, 10), []);
  assert.deepEqual(ocrPasses(imagen()).map(paso => paso.name), ["foto original", "contraste ajustado", "ruido quitado", "luz corregida", "texto suelto"]);
  assert.deepEqual(ocrPasses(imagen()).map(paso => paso.psm), ["6", "6", "6", "6", "11"]);
  const grande = ocrPasses(imagen(4000, 3000), 2400)[0].build();
  assert.equal(Math.max(grande.width, grande.height), 2400, "se reduce a 2400 px de lado");
});

test("lector de texto: con una lectura completa y segura no sigue; con dudas repite y une; cierra el motor siempre", async () => {
  let cierres = 0;
  const motor = lecturas => {
    const cola = [...lecturas];
    return createLabelOcr({ toBlob: async () => ({}), recognize: async () => { const siguiente = cola.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente; }, loadEngine: async () => ({}) });
  };
  const limpia = etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "40", "260423");
  const una = await motor([limpia]).read(imagen());
  assert.equal(una.passes, 1);
  assert.equal(una.parsed.fields.serial, "3TNR 79EA");
  assert.ok(FIELD_NAMES.every(campo => una.parsed.marks[campo] === MARK_OK));
  // Con dudas (O/0) sigue con los otros pasos y se queda con lo más votado.
  const pasos = [];
  const dudosa = await motor([etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "12I295", "4O", "260423"), limpia, limpia, limpia, limpia]).read(imagen(), { onStep: p => pasos.push(p.step) });
  assert.equal(dudosa.passes, 5);
  assert.deepEqual(pasos, ["foto original", "contraste ajustado", "ruido quitado", "luz corregida", "texto suelto"]);
  assert.equal(dudosa.parsed.fields.reference, "121295");
  // Si falla el primer paso, el error sube (el controlador pasa al QR o a mano); si falla uno posterior, se conserva lo leído.
  await assert.rejects(motor([new Error("sin motor")]).read(imagen()), /sin motor/);
  const conservada = await motor([etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "12I295", "4O", "260423"), new Error("tardó demasiado")]).read(imagen());
  assert.equal(conservada.parsed.fields.serial, "3TNR 79EA");
  assert.match(conservada.failure, /tardó demasiado/);
  // Presupuesto de tiempo agotado: no empieza más pasos.
  let reloj = 0;
  const corto = createLabelOcr({ toBlob: async () => ({}), recognize: async () => etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "12I295", "4O", "260423"), now: () => (reloj += OCR_LIMITS.budgetMs) });
  assert.equal((await corto.read(imagen())).passes, 1);
  // Motor real: el trabajador se crea con el texto en inglés y los archivos locales, y se cierra.
  const creados = [];
  const motorReal = createLabelOcr({ toBlob: async () => ({}), paths: () => ({ workerPath: "w", corePath: "c", langPath: "l" }),
    loadEngine: async () => ({ OEM: { LSTM_ONLY: 1 }, createWorker: async (idioma, oem, opciones) => { creados.push([idioma, oem, opciones]);
      return { setParameters: async parametros => creados.push(parametros), recognize: async () => ({ data: { blocks: [{ paragraphs: [{ lines: [{ text: "3TNR 79EA", bbox: { x0: 1, y0: 1, x1: 50, y1: 20 }, confidence: 95 }] }] }] } }),
        terminate: async () => { cierres++; } }; } }) });
  const real = await motorReal.read(imagen());
  assert.equal(real.parsed.fields.serial, "3TNR 79EA");
  assert.deepEqual(creados[0].slice(0, 2), ["eng", 1]);
  assert.equal(creados[0][2].cacheMethod, "none");
  assert.equal(creados[0][2].gzip, true);
  assert.deepEqual(creados[1], { tessedit_pageseg_mode: "6" }, "primero el modo de bloque de texto");
  assert.equal(cierres, 1, "el motor se cierra al terminar");
});

// ---------------------------------------------------------------- controlador
function montar({ lectura, fichero, almacen = new Map() }) {
  const llamadas = { qr: [], estado: [], marcas: [], control: [], campos: [], lectura: [], modo: [] };
  const vista = {
    setMarks(marcas) { llamadas.marcas.push({ ...marcas }); }, showQrCheck(info) { llamadas.control.push(info); }, setModels() {},
    setFields(campos) { llamadas.campos.push({ ...campos }); }, setMode(modo) { llamadas.modo.push(modo); }, status(texto, tipo) { llamadas.estado.push([texto, tipo]); },
    showErrors() {}, showQr(qr, texto, pie) { llamadas.qr.push(qr ? { texto, pie, size: qr.size, pixeles: () => qrToPixels(qr).data } : null); },
    setReadText(texto) { llamadas.lectura.push(texto); }, setBusy() {}, clearFileInputs() {}, setFullscreen() {},
  };
  const controlador = createLabelQrController({
    view: vista, loadQrcode: async () => qrcode, loadDecoder: async () => jsQR, decodeFile: fichero, readText: lectura,
    shareImage: async () => "shared", storage: { getItem: clave => almacen.get(clave) ?? null, setItem: (clave, valor) => almacen.set(clave, valor) }, userId: "usuario-ficticio",
  });
  return { controlador, llamadas, almacen };
}
const fotoConQr = texto => { const qr = encodeQr(texto, qrcode); return degradedCases(qrToPixels(qr, { scale: 10 }), qrToPixels, qr).ruido; };
const fotoSinQr = () => imagen(400, 300);
const ultimo = lista => lista.at(-1);

test("controlador: foto del sensor sin QR legible → formulario relleno por el texto, en «Escribir datos», con su QR idéntico al escrito a mano", async () => {
  const lineas = etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "121295", "40", "260423");
  const { controlador, llamadas } = montar({ fichero: async () => fotoSinQr(), lectura: async () => ({ parsed: parseLabelOcr(lineas) }) });
  await controlador.init();
  await controlador.setMode("photo");
  await controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.equal(ultimo(llamadas.modo), "write");
  assert.deepEqual(controlador.state.fields, { serial: "3TNR 79EA", model: "GW-MC3-SHOCK", reference: "121295", lot: "40", date: "260423" });
  assert.deepEqual(controlador.state.marks, {});
  assert.deepEqual(ultimo(llamadas.qr).pie, "3TNR 79EA");
  const aMano = montar({ fichero: async () => fotoSinQr(), lectura: async () => ({ parsed: emptyParse() }) });
  await aMano.controlador.init();
  for (const [campo, valor] of [["serial", "3TNR 79EA"], ["model", "GW-MC3-SHOCK"], ["reference", "121295"], ["lot", "40"], ["date", "260423"]]) await aMano.controlador.setField(campo, valor);
  assert.deepEqual(ultimo(llamadas.qr).pixeles(), ultimo(aMano.llamadas.qr).pixeles(), "el mismo QR que escribiendo los datos");
  assert.match(ultimo(llamadas.estado)[0], /He leído los datos impresos en la etiqueta\./);
  assert.doesNotMatch(ultimo(llamadas.estado)[0], /comprobado con el QR/);
});

test("controlador: lo dudoso queda marcado y editable (al corregirlo, la marca desaparece); lo ilegible queda vacío y marcado", async () => {
  const lineas = etiqueta("3U4P B2LX", "GW-MC3-SHOCK", "12I295", "41", "261345", { serie: 60 });
  const { controlador, llamadas } = montar({ fichero: async () => fotoSinQr(), lectura: async () => ({ parsed: parseLabelOcr(lineas) }) });
  await controlador.init();
  await controlador.readFile({ size: 1000, type: "image/png" });
  assert.deepEqual(controlador.state.marks, { serial: MARK_DOUBTFUL, reference: MARK_DOUBTFUL, date: MARK_MISSING });
  assert.equal(controlador.state.fields.date, "", "la fecha imposible no se inventa");
  assert.match(ultimo(llamadas.estado)[0], /Revisa los campos marcados \(3\)/);
  assert.equal(ultimo(llamadas.qr).texto, "3U4P B2LX GW-MC3-SHOCK 121295 41", "la fecha es opcional: el QR sale con lo leído y la fecha marcada para escribirla");
  await controlador.setField("date", "260825");
  assert.deepEqual(controlador.state.marks, { serial: MARK_DOUBTFUL, reference: MARK_DOUBTFUL });
  assert.equal(ultimo(llamadas.qr).texto, SENSOR_B);
  await controlador.setField("serial", "3U4P B2LX");
  assert.deepEqual(Object.keys(controlador.state.marks), ["reference"]);
});

test("controlador: con el QR de la foto de acuerdo se marca «comprobado con el QR»; si no coincide se avisa y se puede usar el del QR", async () => {
  const lineas = etiqueta("3TNR 79EA", "GW-MC3-SHOCK", "12I295", "40", "260423");
  const igual = montar({ fichero: async () => fotoConQr(SENSOR_A), lectura: async () => ({ parsed: parseLabelOcr(lineas) }) });
  await igual.controlador.init();
  await igual.controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.match(ultimo(igual.llamadas.estado)[0], /comprobado con el QR/);
  assert.deepEqual(igual.controlador.state.marks, {}, "con el QR de acuerdo no queda ninguna duda");
  assert.equal(ultimo(igual.llamadas.control), null);
  const distinto = montar({ fichero: async () => fotoConQr(SENSOR_B), lectura: async () => ({ parsed: parseLabelOcr(lineas) }) });
  await distinto.controlador.init();
  await distinto.controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.match(ultimo(distinto.llamadas.estado)[0], /no coincide con el texto leído/);
  assert.equal(ultimo(distinto.llamadas.estado)[1], "error");
  assert.equal(distinto.controlador.state.fields.serial, "3TNR 79EA", "manda lo leído hasta que el técnico decida");
  assert.equal(ultimo(distinto.llamadas.control).fields.serial, "3U4P B2LX");
  await distinto.controlador.useQrFields();
  assert.equal(distinto.controlador.state.fields.serial, "3U4P B2LX");
  assert.equal(ultimo(distinto.llamadas.qr).texto, SENSOR_B);
  assert.equal(ultimo(distinto.llamadas.control), null);
});

test("controlador: sensor con el QR legible y el texto no → datos del QR; mando (solo QR) → como antes; motor de texto roto → sigue con el QR", async () => {
  const sensor = montar({ fichero: async () => fotoConQr(SENSOR_B), lectura: async () => ({ parsed: emptyParse() }) });
  await sensor.controlador.init();
  await sensor.controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.equal(sensor.controlador.state.fields.serial, "3U4P B2LX");
  assert.match(ultimo(sensor.llamadas.estado)[0], /He leído los datos del QR · comprobado con el QR/);
  const mando = montar({ fichero: async () => fotoConQr(MANDO), lectura: async () => ({ parsed: emptyParse() }) });
  await mando.controlador.init();
  await mando.controlador.setMode("photo");
  await mando.controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.equal(mando.controlador.state.readText, MANDO);
  assert.equal(ultimo(mando.llamadas.qr).texto, MANDO);
  assert.match(ultimo(mando.llamadas.estado)[0], /QR encontrado/);
  const roto = montar({ fichero: async () => fotoConQr(SENSOR_A), lectura: async () => { throw new Error("no arranca"); } });
  await roto.controlador.init();
  await roto.controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.equal(roto.controlador.state.fields.serial, "3TNR 79EA");
  const ninguno = montar({ fichero: async () => fotoSinQr(), lectura: async () => { throw new Error("no arranca"); } });
  await ninguno.controlador.init();
  await ninguno.controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.match(ultimo(ninguno.llamadas.estado)[0], /No encuentro el número de serie: escríbelo/);
  assert.equal(ultimo(ninguno.llamadas.modo), "write", "siempre se puede terminar a mano");
});

test("controlador: sin serie legible pero con modelo, se deja el modelo, el resto vacío y marcado, y se explica el motivo de la foto", async () => {
  const movida = montar({ fichero: async () => fotoSinQr(), lectura: async () => ({ parsed: parseLabelOcr([L("GW-MC3-SHOCK")]) }) });
  await movida.controlador.init();
  await movida.controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.equal(movida.controlador.state.fields.model, "GW-MC3-SHOCK");
  assert.equal(movida.controlador.state.fields.serial, "");
  assert.equal(movida.controlador.state.marks.serial, MARK_MISSING);
  assert.match(ultimo(movida.llamadas.estado)[0], /No encuentro el número de serie: escríbelo\./);
  // «Nuevo dispositivo» limpia también las marcas y el aviso del QR.
  await movida.controlador.reset();
  assert.deepEqual(movida.controlador.state.marks, {});
  assert.equal(ultimo(movida.llamadas.control), null);
});

// ---------------------------------------------------------------- privacidad y publicación
test("privacidad: los módulos nuevos no usan red ni guardan fotos; el motor de texto es el local y sin caché del navegador", () => {
  for (const archivo of ["label-qr-text.mjs", "label-qr-ocr.mjs", "label-qr-ui.mjs"]) {
    const codigo = leer(archivo).split("\n").filter(linea => !/^\s*\/\//.test(linea)).join("\n");
    assert.doesNotMatch(codigo, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|supabase|\.rpc\(|functions\.invoke|FormData|https?:\/\/(?!www\.w3\.org)/, archivo);
    assert.doesNotMatch(codigo, /indexedDB|sessionStorage|caches\./, archivo);
    if (archivo !== "label-qr-ui.mjs") assert.doesNotMatch(codigo, /localStorage/, archivo);
  }
  const ocr = leer("label-qr-ocr.mjs");
  assert.match(ocr, /\.\/wifi-connect\/vendor\/tesseract\/tesseract\.esm\.min\.js/);
  assert.match(ocr, /\.\/wifi-connect\/vendor\/tesseract\/core\/worker\.min\.js/);
  assert.match(ocr, /\.\/wifi-connect\/vendor\/tesseract\/lang/);
  assert.match(ocr, /cacheMethod: "none"/);
  assert.ok(fs.existsSync(new URL("../wifi-connect/vendor/tesseract/lang/eng.traineddata.gz", import.meta.url)));
  assert.ok(fs.existsSync(new URL("../wifi-connect/vendor/tesseract/core/worker.min.js", import.meta.url)));
  assert.equal([...leer("label-qr-ui.mjs").matchAll(/storage\.setItem\(/g)].length, 1, "solo se guarda el modelo y la referencia");
});

test("los módulos nuevos se publican y la versión es 3routes48", () => {
  const flujo = leer(".github/workflows/pages.yml");
  for (const archivo of ["label-qr-text.mjs", "label-qr-ocr.mjs"]) assert.match(flujo, new RegExp(`^\\s+${archivo.replace(/[.\-]/g, "\\$&")}$`, "m"), archivo);
  assert.match(leer("index.html"), /<meta name="app-build" content="3routes48">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes48";/);
  assert.match(leer("label-qr.css"), /labelqr-doubt/);
});

test("la palabra peor leída de una línea rebaja la confianza de sus campos (un dígito dudoso en una línea «segura» se marca)", () => {
  const linea = { text: "121295 44 MFG Date 260825", confidence: 93, box: { y0: 0.3, y1: 0.4 },
    words: [{ text: "121295", confidence: 96 }, { text: "44", confidence: 62 }, { text: "MFG", confidence: 90 }, { text: "260825", confidence: 95 }] };
  const lectura = parseLabelOcr([L("3U4P B2LX", 97), L("GW-MC3-SHOCK", 97), linea]);
  assert.equal(lectura.marks.lot, MARK_DOUBTFUL);
  assert.equal(lectura.fields.lot, "44", "se rellena y se marca; no se esconde");
  const segura = parseLabelOcr([L("3U4P B2LX", 97), L("GW-MC3-SHOCK", 97), { ...linea, words: linea.words.map(palabra => ({ ...palabra, confidence: 95 })) }]);
  assert.equal(segura.marks.lot, MARK_OK);
});
