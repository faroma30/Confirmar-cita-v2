// CONFIRMAR_CITAS-059: pestaña «Etiqueta QR» (crear el QR de un dispositivo escribiendo sus datos o desde una foto). Sin red, sin
// Supabase y con datos ficticios (los dos ejemplos del sensor ya están impresos en sus etiquetas; el mando usa un código inventado).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import jsQR from "../wifi-connect/vendor/jsQR.js";
import { LABEL_MODELS, buildLabelText, cleanReadText, encodeQr, qrMode, qrToPixels } from "../label-qr-core.mjs";
import { READ_MESSAGES, diagnose, imageStats, readLabelQr, toGray } from "../label-qr-reader.mjs";
import { MAX_PHOTO_BYTES, createLabelQrController, storageKey } from "../label-qr-ui.mjs";
import { boxBlur, degradedCases, makeRandom, mapGray } from "./label-qr-images.mjs";

const require = createRequire(import.meta.url);
const qrcode = require("../wifi-connect/vendor/qrcode-generator.js");
const leer = archivo => fs.readFileSync(new URL("../" + archivo, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const SENSOR_A = "3TNR 79EA GW-MC3-SHOCK 121295 40 260423";
const SENSOR_B = "3U4P B2LX GW-MC3-SHOCK 121295 41 260825";
const MANDO = "GW-TAG2-BLK 100001 AB12CD34 77 260101"; // código interno ficticio
const sinPausa = { decode: jsQR, yieldControl: async () => {} };

// ---------------------------------------------------------------- «Escribir datos»
test("los dos ejemplos del sensor dan un QR alfanumérico de 25×25 (versión 2, corrección L) que se lee exactamente igual", () => {
  for (const texto of [SENSOR_A, SENSOR_B]) {
    const qr = encodeQr(texto, qrcode);
    assert.equal(qr.size, 25);
    assert.equal(qr.version, 2);
    assert.equal(qr.mode, "Alphanumeric");
    const leido = jsQR(...(({ data, width, height }) => [data, width, height])(qrToPixels(qr, { scale: 8 })));
    assert.equal(leido?.data, texto);
  }
});

test("los campos se unen con el formato de la etiqueta; mayúsculas automáticas y espacio central respetado", () => {
  const a = buildLabelText({ serial: "3tnr  79ea", model: "gw-mc3-shock", reference: "121295", lot: "40", date: "260423" });
  assert.deepEqual([a.ok, a.text], [true, SENSOR_A]);
  const b = buildLabelText({ serial: " 3u4p b2lx ", model: "GW-MC3-SHOCK", reference: "121295", lot: "41", date: "260825" });
  assert.equal(b.text, SENSOR_B);
  // Los opcionales vacíos se omiten.
  assert.equal(buildLabelText({ serial: "3TNR 79EA", model: "GW-MC3-SHOCK" }).text, "3TNR 79EA GW-MC3-SHOCK");
  assert.ok(LABEL_MODELS.includes("GW-MC3-SHOCK"));
});

test("validación: falta serie o modelo, caracteres raros y fecha mal escrita se explican por campo", () => {
  const vacio = buildLabelText({});
  assert.equal(vacio.ok, false);
  assert.match(vacio.errors.serial, /Falta/);
  assert.match(vacio.errors.model, /Falta/);
  const mal = buildLabelText({ serial: "AB#1", model: "GW MC3", reference: "12 34", lot: "4/0", date: "261345" });
  assert.deepEqual(Object.keys(mal.errors).sort(), ["date", "lot", "model", "reference", "serial"]);
  assert.match(mal.errors.date, /AAMMDD/);
  assert.equal(buildLabelText({ serial: "A1", model: "M1", date: "26082" }).ok, false);
  assert.equal(buildLabelText({ serial: "A1", model: "M1", date: "260230" }).ok, true, "el día se acepta hasta 31 como en la etiqueta");
});

test("modo alfanumérico cuando se puede y bytes si no; mismo QR siempre para el mismo texto", () => {
  assert.equal(qrMode(SENSOR_A), "Alphanumeric");
  assert.equal(qrMode("abc"), "Byte");
  assert.equal(qrMode("Ñandú"), "Byte");
  const a = encodeQr(SENSOR_A, qrcode), b = encodeQr(SENSOR_A, qrcode);
  assert.deepEqual(qrToPixels(a).data, qrToPixels(b).data);
  const bytes = encodeQr("serie con minúsculas ñ", qrcode);
  assert.equal(bytes.mode, "Byte");
  assert.equal(jsQR(...(({ data, width, height }) => [data, width, height])(qrToPixels(bytes)))?.data, "serie con minúsculas ñ");
  assert.throws(() => encodeQr("", qrcode), RangeError);
  assert.throws(() => encodeQr("x".repeat(400), qrcode), RangeError);
  assert.throws(() => encodeQr("A", null), TypeError);
  // El cambio a UTF-8 es solo durante la llamada: el generador compartido con Wifi Connect queda como estaba.
  assert.equal(qrcode.stringToBytes, qrcode.stringToBytesFuncs.default);
});

// ---------------------------------------------------------------- «Desde foto»: imágenes degradadas
test("el lector lee imágenes con ruido, desenfoque leve, giro, bajo contraste, sombra, marco y combinadas", async () => {
  const qr = encodeQr(SENSOR_A, qrcode);
  const limpio = qrToPixels(qr, { scale: 10 });
  const casos = degradedCases(limpio, qrToPixels, qr);
  for (const nombre of ["limpio", "ruido", "ruidoFuerte", "borrosoLeve", "borroso", "pocoContraste", "sombra", "giro90", "giro180", "giro30",
    "giro17ConMarco", "pequeno", "conMarco", "combinado"]) {
    const resultado = await readLabelQr(casos[nombre], sinPausa);
    assert.equal(resultado.ok, true, nombre);
    assert.equal(resultado.text, SENSOR_A, nombre);
    assert.ok(resultado.attempt >= 1 && resultado.step, nombre);
  }
});

test("se cuentan los intentos y los pasos de mejora (lo que muestra la pantalla) y el lector del navegador va primero", async () => {
  const qr = encodeQr(SENSOR_B, qrcode);
  const casos = degradedCases(qrToPixels(qr, { scale: 10 }), qrToPixels, qr);
  const pasos = [];
  const mejorado = await readLabelQr(casos.pocoContraste, { ...sinPausa, onStep: paso => pasos.push(paso) });
  assert.equal(mejorado.text, SENSOR_B);
  assert.equal(mejorado.attempt, 2);
  assert.equal(mejorado.step, "contraste ajustado");
  assert.deepEqual(pasos.map(p => p.attempt), [1, 2]);
  assert.equal(mejorado.engine, "jsQR");
  let llamadas = 0;
  const nativo = await readLabelQr(casos.limpio, { ...sinPausa, decode: () => assert.fail("no hace falta jsQR"), nativeDetect: async () => { llamadas++; return SENSOR_B; } });
  assert.deepEqual([nativo.ok, nativo.text, nativo.engine, llamadas], [true, SENSOR_B, "BarcodeDetector", 1]);
  // Si el lector del navegador falla o no ve nada, se sigue con el propio.
  const respaldo = await readLabelQr(casos.limpio, { ...sinPausa, nativeDetect: async () => { throw new Error("no soportado"); } });
  assert.equal(respaldo.text, SENSOR_B);
  assert.equal(respaldo.attempt, 2);
});

test("lee también el mando (texto distinto, con modelo delante) y rehace el mismo QR", async () => {
  const qr = encodeQr(MANDO, qrcode);
  const leido = await readLabelQr(degradedCases(qrToPixels(qr, { scale: 10 }), qrToPixels, qr).ruido, sinPausa);
  assert.equal(leido.text, MANDO);
  assert.deepEqual(qrToPixels(encodeQr(leido.text, qrcode)).data, qrToPixels(qr).data);
});

test("una imagen ilegible da un motivo claro: reflejo, borrosa, poco contraste, muy pequeña o sin QR/incompleto", async () => {
  const qr = encodeQr(SENSOR_A, qrcode);
  const limpio = qrToPixels(qr, { scale: 10 });
  const { gauss } = makeRandom(7);
  const casos = {
    glare: mapGray(limpio, (v, x, y) => Math.hypot(x - limpio.width * 0.5, y - limpio.height * 0.5) < limpio.width * 0.38 ? 255 : v),
    blurry: boxBlur(limpio, 12),
    low_contrast: mapGray(limpio, () => 125 + gauss() * 4),
    too_small: qrToPixels(qr, { scale: 1 }),
    not_found: mapGray(limpio, () => 128 + gauss() * 30),
  };
  casos.too_small = mapGray(casos.too_small, () => 128 + gauss() * 30);
  for (const [motivo, imagen] of Object.entries(casos)) {
    const resultado = await readLabelQr(imagen, sinPausa);
    assert.equal(resultado.ok, false, motivo);
    assert.equal(resultado.reason, motivo, motivo);
    assert.equal(resultado.message, READ_MESSAGES[motivo]);
  }
  // Con medio QR: «QR incompleto» se dice en el aviso de «no encontrado».
  const mitad = await readLabelQr(degradedCases(limpio, qrToPixels, qr).mitad, sinPausa);
  assert.equal(mitad.reason, "not_found");
  assert.match(mitad.message, /incompleto/);
  assert.match(READ_MESSAGES.too_small, /acércate/i);
  assert.match(READ_MESSAGES.blurry, /borrosa/);
  assert.match(READ_MESSAGES.glare, /reflejo/);
  // El diagnóstico no confunde una etiqueta limpia con un reflejo (el papel blanco no cuenta).
  assert.equal(diagnose(imageStats(toGray(limpio))), "not_found");
});

test("el lector respeta el tope de intentos y de tiempo", async () => {
  const qr = encodeQr(SENSOR_A, qrcode);
  const { gauss } = makeRandom(3);
  const ruido = mapGray(qrToPixels(qr, { scale: 10 }), () => 128 + gauss() * 30);
  const pocos = await readLabelQr(ruido, { ...sinPausa, limits: { maxSide: 1600, maxAttempts: 3, budgetMs: 9000 } });
  assert.equal(pocos.ok, false);
  assert.equal(pocos.attempts, 3);
  let reloj = 0;
  const lento = await readLabelQr(ruido, { ...sinPausa, now: () => (reloj += 5000), limits: { maxSide: 1600, maxAttempts: 48, budgetMs: 9000 } });
  assert.equal(lento.ok, false);
  assert.ok(lento.attempts <= 2, "el reloj simulado agota el tiempo enseguida");
  await assert.rejects(readLabelQr(ruido, {}), TypeError);
});

// ---------------------------------------------------------------- controlador (vista falsa)
function montar({ fichero = async () => qrToPixels(encodeQr(SENSOR_A, qrcode), { scale: 10 }), compartir = async () => "shared", almacen = null } = {}) {
  const llamadas = { qr: [], estado: [], errores: [], lectura: [], pantallaCompleta: [], ocupado: [], campos: [], archivos: 0 };
  const vista = {
    setMarks() {}, showQrCheck() {}, setModels() {}, setFields(campos) { llamadas.campos.push({ ...campos }); }, setMode(modo) { llamadas.modo = modo; },
    status(texto, tipo) { llamadas.estado.push([texto, tipo]); }, showErrors(e) { llamadas.errores.push(e); },
    showQr(qr, texto, pie) { llamadas.qr.push(qr ? { texto, pie, size: qr.size } : null); },
    setReadText(t) { llamadas.lectura.push(t); }, setBusy(b) { llamadas.ocupado.push(b); }, clearFileInputs() { llamadas.archivos++; },
    setFullscreen(abierto, qr, pie, texto) { llamadas.pantallaCompleta.push([abierto, Boolean(qr), pie, texto]); },
  };
  const almacenamiento = almacen ?? new Map();
  const storage = { getItem: clave => almacenamiento.get(clave) ?? null, setItem: (clave, valor) => almacenamiento.set(clave, valor) };
  const controlador = createLabelQrController({
    view: vista, loadQrcode: async () => qrcode, loadDecoder: async () => jsQR, decodeFile: fichero, shareImage: compartir, storage, userId: "usuario-ficticio",
  });
  return { controlador, llamadas, almacenamiento };
}
const ultimo = lista => lista.at(-1);

test("controlador: al escribir los datos se genera al momento el QR con su texto, y sin datos no hay QR ni errores", async () => {
  const { controlador, llamadas } = montar();
  await controlador.init();
  assert.equal(ultimo(llamadas.qr), null);
  assert.match(ultimo(llamadas.estado)[0], /Escribe el número de serie/);
  await controlador.setField("serial", "3tnr 79ea");
  assert.equal(ultimo(llamadas.qr), null, "falta el modelo");
  assert.deepEqual(ultimo(llamadas.errores), {}, "lo que falta no se marca como error mientras se escribe");
  await controlador.setField("model", "gw-mc3-shock");
  await controlador.setField("reference", "121295");
  await controlador.setField("lot", "40");
  await controlador.setField("date", "260423");
  assert.deepEqual(ultimo(llamadas.qr), { texto: SENSOR_A, pie: "3TNR 79EA", size: 25 });
  await controlador.setField("date", "2604");
  assert.equal(ultimo(llamadas.qr), null);
  assert.match(ultimo(llamadas.errores).date, /AAMMDD/);
});

test("controlador: modelo y referencia se recuerdan en el móvil (solo esos) y «Nuevo dispositivo» limpia lo demás", async () => {
  const primero = montar();
  await primero.controlador.init();
  for (const [campo, valor] of [["serial", "3TNR 79EA"], ["model", "GW-MC3-SHOCK"], ["reference", "121295"], ["lot", "40"], ["date", "260423"]]) await primero.controlador.setField(campo, valor);
  const guardado = JSON.parse(primero.almacenamiento.get(storageKey("usuario-ficticio")));
  assert.deepEqual(guardado, { model: "GW-MC3-SHOCK", reference: "121295" });
  assert.doesNotMatch(JSON.stringify([...primero.almacenamiento]), /3TNR|260423/, "ni la serie ni la fecha se guardan");
  await primero.controlador.reset();
  assert.deepEqual(primero.controlador.state.fields, { serial: "", model: "GW-MC3-SHOCK", reference: "121295", lot: "", date: "" });
  assert.equal(ultimo(primero.llamadas.qr), null);
  // Otra vez en el mismo móvil: vuelven el modelo y la referencia.
  const segundo = montar({ almacen: primero.almacenamiento });
  await segundo.controlador.init();
  assert.equal(segundo.controlador.state.fields.model, "GW-MC3-SHOCK");
  assert.equal(segundo.controlador.state.fields.reference, "121295");
  assert.equal(segundo.controlador.state.fields.serial, "");
});

test("controlador: «Desde foto» lee, mejora, muestra lo que ha hecho, deja corregir el texto y rehace el QR limpio sin guardar la foto", async () => {
  const mando = encodeQr(MANDO, qrcode);
  const imagen = degradedCases(qrToPixels(mando, { scale: 10 }), qrToPixels, mando).pocoContraste;
  const { controlador, llamadas, almacenamiento } = montar({ fichero: async () => imagen });
  await controlador.init();
  await controlador.setMode("photo");
  await controlador.readFile({ size: 1000, type: "image/jpeg" });
  assert.equal(controlador.state.readText, MANDO);
  assert.deepEqual(ultimo(llamadas.qr).texto, MANDO);
  const avisos = llamadas.estado.map(([texto]) => texto).join("\n");
  // 061: primero se intenta leer el texto; sin texto de sensor y con QR (el mando), se usa el QR.
  assert.match(avisos, /Leyendo el texto de la etiqueta/);
  assert.match(ultimo(llamadas.estado)[0], /QR encontrado · leído al \d+\.º intento/);
  assert.deepEqual(llamadas.ocupado, [true, false]);
  assert.ok(llamadas.archivos >= 1, "se vacía el selector de archivos");
  assert.equal(almacenamiento.size, 0, "ni la foto ni lo leído se guardan");
  // Se puede corregir el texto leído y el QR se rehace.
  await controlador.editReadText("GW-TAG2-BLK 100001 AB12CD34 78 260101");
  assert.equal(ultimo(llamadas.qr).texto, "GW-TAG2-BLK 100001 AB12CD34 78 260101");
  await controlador.editReadText("");
  assert.equal(ultimo(llamadas.qr), null);
});

test("controlador: una foto ilegible, un archivo que no es imagen o demasiado grande se explican y no dejan nada colgado", async () => {
  const { gauss } = makeRandom(5);
  const ruido = mapGray(qrToPixels(encodeQr(SENSOR_A, qrcode), { scale: 10 }), () => 128 + gauss() * 30);
  const ilegible = montar({ fichero: async () => ruido });
  await ilegible.controlador.init();
  await ilegible.controlador.setMode("photo");
  await ilegible.controlador.readFile({ size: 1000, type: "image/png" });
  // 061: una foto ilegible ya no es un callejón sin salida: se pasa al formulario para terminar a mano.
  assert.equal(ultimo(ilegible.llamadas.estado)[1], "error");
  assert.match(ultimo(ilegible.llamadas.estado)[0], /No encuentro el número de serie: escríbelo/);
  assert.equal(ilegible.llamadas.modo, "write");
  assert.equal(ultimo(ilegible.llamadas.qr), null);
  assert.equal(ilegible.controlador.state.busy, false);
  const otros = montar();
  await otros.controlador.init();
  await otros.controlador.readFile({ size: 10, type: "application/pdf" });
  assert.match(ultimo(otros.llamadas.estado)[0], /no es una imagen/);
  await otros.controlador.readFile({ size: MAX_PHOTO_BYTES + 1, type: "image/jpeg" });
  assert.match(ultimo(otros.llamadas.estado)[0], /demasiado grande/);
  const roto = montar({ fichero: async () => { throw new Error("imagen dañada"); } });
  await roto.controlador.init();
  await roto.controlador.readFile({ size: 10, type: "image/jpeg" });
  assert.match(ultimo(roto.llamadas.estado)[0], /No se pudo abrir la imagen/);
  assert.equal(roto.controlador.state.busy, false);
});

test("controlador: pantalla completa y compartir solo si hay QR; compartir dice el resultado", async () => {
  const { controlador, llamadas } = montar({ compartir: async ({ qr, caption }) => { assert.equal(qr.size, 21); assert.equal(caption, "3TNR 79EA"); return "downloaded"; } });
  await controlador.init();
  controlador.openFullscreen();
  await controlador.share();
  assert.deepEqual(llamadas.pantallaCompleta, [], "sin QR no se abre nada");
  for (const [campo, valor] of [["serial", "3TNR 79EA"], ["model", "GW-MC3-SHOCK"]]) await controlador.setField(campo, valor);
  controlador.openFullscreen();
  assert.deepEqual(llamadas.pantallaCompleta, [[true, true, "3TNR 79EA", "3TNR 79EA GW-MC3-SHOCK"]]);
  controlador.closeFullscreen();
  await controlador.share();
  assert.match(ultimo(llamadas.estado)[0], /Imagen descargada/);
  assert.equal(cleanReadText("  a\nb\u0000c  "), "a b c");
});

// ---------------------------------------------------------------- privacidad, integración y publicación
test("nada sale del móvil: sin red, sin base, sin subir fotos y sin servicios externos ni CDN", () => {
  for (const archivo of ["label-qr-core.mjs", "label-qr-reader.mjs", "label-qr-ui.mjs"]) {
    const codigo = leer(archivo).split("\n").filter(linea => !/^\s*\/\//.test(linea)).join("\n");
    assert.doesNotMatch(codigo, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|supabase|\.rpc\(|\.functions\.invoke|functions\.invoke|FormData|https?:\/\/(?!www\.w3\.org)/, archivo);
    assert.doesNotMatch(codigo, /indexedDB|sessionStorage|caches\./, archivo);
  }
  const ui = leer("label-qr-ui.mjs");
  assert.equal([...ui.matchAll(/storage\.setItem\(/g)].length, 1, "solo se guarda el modelo y la referencia");
  assert.match(ui, /REMEMBERED = \["model", "reference"\]/);
  // Las dos librerías son las locales de Wifi Connect.
  assert.match(ui, /\.\/wifi-connect\/vendor\/qrcode-generator\.js/);
  assert.match(ui, /\.\/wifi-connect\/vendor\/jsQR\.js/);
});

test("la pestaña está en la barra, se carga al tocarla y nunca se abre sola; cierra con la sesión", () => {
  const html = leer("index.html"), app = leer("app.js");
  assert.match(html, /<button id="labelToolTab" type="button" aria-pressed="false" aria-controls="labelQrPanel">Etiqueta QR<\/button>/);
  assert.match(html, /<section id="labelQrPanel" class="hidden labelqr-panel"/);
  assert.match(html, /<link rel="stylesheet" href="\.\/label-qr\.css\?v=3routes48">/);
  const importaciones = app.match(/import\("\.\/label-qr-ui\.mjs[^)]*\)/g) || [];
  assert.equal(importaciones.length, 1);
  assert.ok(!/^import .*label-qr/m.test(app), "sin import estático");
  assert.match(app, /\$\("labelToolTab"\)\.addEventListener\("click", \(\) => \{ void selectTool\("label"\); \}\);/);
  assert.match(app, /labelMountGeneration\+\+;\s*labelInstance\?\.dispose\(\)/);
  // Al arrancar o reabrir siempre se empieza en EnRuta (la elección guardada no abre Etiqueta QR).
  const inicio = app.indexOf("function restoreToolSelection()");
  const funcion = app.slice(inicio, app.indexOf("\nfunction ", inicio + 10));
  assert.match(funcion, /selectTool\("confirmar", \{ push: false \}\)/);
  assert.doesNotMatch(funcion, /label/);
});

test("se publica (HTML, CSS y módulos), y las librerías de QR ya estaban publicadas; las pruebas no", () => {
  const flujo = leer(".github/workflows/pages.yml");
  for (const archivo of ["label-qr.css", "label-qr-core.mjs", "label-qr-reader.mjs", "label-qr-ui.mjs", "wifi-connect/vendor"]) {
    assert.match(flujo, new RegExp(`^\\s+${archivo.replace(/[.\-/]/g, "\\$&")}$`, "m"), archivo);
  }
  assert.doesNotMatch(flujo, /label-qr-images/);
  assert.ok(fs.existsSync(new URL("../wifi-connect/vendor/jsQR.js", import.meta.url)));
  assert.ok(fs.existsSync(new URL("../wifi-connect/vendor/qrcode-generator.js", import.meta.url)));
});

test("versión 3routes48", () => {
  assert.match(leer("index.html"), /<meta name="app-build" content="3routes48">/);
  assert.match(leer("app.js"), /const APP_BUILD = "3routes48";/);
});

// ---------------------------------------------------------------- vista DOM con un documento simulado
import { createLabelQrView } from "../label-qr-ui.mjs";

class Nodo {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.listeners = {}; this.dataset = {}; this.value = ""; this.textContent = ""; this.className = "";
    this.width = 0; this.height = 0; this.files = [];
    const tokens = () => this.className.split(/\s+/).filter(Boolean);
    const poner = lista => { this.className = lista.join(" "); };
    this.classes = { has: clase => tokens().includes(clase) };
    this.classList = {
      toggle: (clase, activo) => { const lista = tokens().filter(c => c !== clase); if (activo ?? !tokens().includes(clase)) lista.push(clase); poner(lista); },
      add: clase => poner([...new Set([...tokens(), clase])]), contains: clase => tokens().includes(clase),
    };
  }
  append(...nodos) { this.children.push(...nodos); }
  replaceChildren(...nodos) { this.children = [...nodos]; }
  setAttribute(clave, valor) { this.attributes[clave] = String(valor); }
  getAttribute(clave) { return this.attributes[clave]; }
  addEventListener(tipo, fn) { (this.listeners[tipo] ??= []).push(fn); }
  dispatch(tipo, evento = {}) { for (const fn of this.listeners[tipo] ?? []) fn(evento); }
  click() { this.dispatch("click"); }
  getContext() { return { putImageData: () => { this.pintado = true; } }; }
  buscar(condicion, salida = []) { if (condicion(this)) salida.push(this); for (const hijo of this.children) hijo.buscar(condicion, salida); return salida; }
}
const documentoFalso = () => ({ createElement: tag => new Nodo(tag), documentElement: new Nodo("html") });
const porTexto = (raiz, texto) => raiz.buscar(n => n.textContent === texto)[0];
const porId = (raiz, id) => raiz.buscar(n => n.attributes.id === id)[0];

test("vista: construye la pantalla, cambia de modo, recoge lo escrito y dibuja el QR y la pantalla completa", async () => {
  globalThis.ImageData = class { constructor(data, width, height) { this.data = data; this.width = width; this.height = height; } };
  const doc = documentoFalso();
  const raiz = new Nodo("section");
  const vista = createLabelQrView(raiz, doc);
  const llamadas = [];
  vista.on({ setMode: m => llamadas.push(["modo", m]), setField: (n, v) => llamadas.push(["campo", n, v]), readFile: f => llamadas.push(["archivo", f]),
    editReadText: v => llamadas.push(["texto", v]), openFullscreen: () => llamadas.push(["completa"]), closeFullscreen: () => llamadas.push(["cerrar"]),
    share: () => llamadas.push(["compartir"]), reset: () => llamadas.push(["nuevo"]) });
  // Los cinco campos, el desplegable de modelos y los botones existen con sus textos.
  for (const nombre of ["serial", "model", "reference", "lot", "date"]) assert.ok(porId(raiz, `labelQr_${nombre}`), nombre);
  assert.equal(porId(raiz, "labelQr_model").getAttribute("list"), "labelQrModels");
  vista.setModels(["GW-MC3-SHOCK", "GW-TAG2-BLK"]);
  assert.deepEqual(porId(raiz, "labelQrModels").children.map(o => o.value), ["GW-MC3-SHOCK", "GW-TAG2-BLK"]);
  for (const texto of ["Escribir datos", "Desde foto", "Hacer foto", "Adjuntar", "Pantalla completa", "Compartir imagen", "Nuevo dispositivo", "Cerrar"]) assert.ok(porTexto(raiz, texto), texto);
  assert.equal(raiz.buscar(n => n.attributes.capture === "environment").length, 1, "la cámara trasera");
  // Modo.
  porTexto(raiz, "Desde foto").click();
  porTexto(raiz, "Escribir datos").click();
  vista.setMode("photo");
  assert.equal(porTexto(raiz, "Desde foto").getAttribute("aria-pressed"), "true");
  assert.ok(raiz.buscar(n => n.classes.has("labelqr-write"))[0].classes.has("hidden"));
  vista.setMode("write");
  // Lo escrito llega al controlador.
  const serie = porId(raiz, "labelQr_serial");
  serie.value = "3tnr 79ea";
  serie.dispatch("input");
  vista.setFields({ serial: "3TNR 79EA", model: "", reference: "", lot: "", date: "" });
  assert.equal(serie.value, "3TNR 79EA");
  vista.showErrors({ date: "La fecha va como AAMMDD" });
  assert.ok(raiz.buscar(n => n.textContent === "La fecha va como AAMMDD").length === 1);
  // QR: se dibuja, aparece el texto y los botones actúan.
  const qr = encodeQr(SENSOR_A, qrcode);
  vista.showQr(qr, SENSOR_A, "3TNR 79EA");
  const lienzo = raiz.buscar(n => n.classes.has("labelqr-canvas"))[0];
  assert.ok(lienzo.pintado && lienzo.width > 100);
  assert.equal(raiz.buscar(n => n.classes.has("labelqr-caption"))[0].textContent, `3TNR 79EA · ${SENSOR_A}`);
  assert.equal(raiz.buscar(n => n.classes.has("labelqr-result"))[0].classes.has("hidden"), false);
  porTexto(raiz, "Pantalla completa").click(); porTexto(raiz, "Compartir imagen").click(); porTexto(raiz, "Nuevo dispositivo").click(); porTexto(raiz, "Cerrar").click();
  vista.setFullscreen(true, qr, "3TNR 79EA", SENSOR_A);
  const completa = raiz.buscar(n => n.classes.has("labelqr-full"))[0];
  assert.equal(completa.classes.has("hidden"), false);
  assert.ok(raiz.buscar(n => n.classes.has("labelqr-full-canvas"))[0].pintado);
  assert.equal(raiz.buscar(n => n.classes.has("labelqr-full-caption"))[0].textContent, "3TNR 79EA");
  assert.match(raiz.buscar(n => n.classes.has("labelqr-brightness"))[0].textContent, /brillo/);
  assert.equal(doc.documentElement.classes.has("labelqr-fullscreen-open"), true);
  vista.setFullscreen(false);
  assert.equal(doc.documentElement.classes.has("labelqr-fullscreen-open"), false);
  vista.showQr(null);
  assert.equal(raiz.buscar(n => n.classes.has("labelqr-result"))[0].classes.has("hidden"), true);
  // Modo foto: archivo adjuntado, texto leído editable, estado y ocupado.
  const adjuntado = { name: "foto.jpg" };
  const entrada = raiz.buscar(n => n.tagName === "INPUT" && n.attributes.type === "file" && n.attributes.capture !== "environment")[0];
  entrada.files = [adjuntado]; entrada.dispatch("change");
  const leido = porId(raiz, "labelQrReadText");
  leido.value = "TEXTO"; leido.dispatch("input");
  vista.status("Mejorando la imagen…", "info");
  assert.equal(raiz.buscar(n => n.classes.has("labelqr-status"))[0].textContent, "Mejorando la imagen…");
  vista.setBusy(true);
  assert.equal(porTexto(raiz, "Hacer foto").disabled, true);
  vista.clearFileInputs();
  assert.equal(entrada.value, "");
  assert.deepEqual(llamadas.filter(l => ["modo", "campo", "archivo", "texto", "completa", "cerrar", "compartir", "nuevo"].includes(l[0])).map(l => l[0] === "archivo" ? ["archivo", l[1].name] : l),
    [["modo", "photo"], ["modo", "write"], ["campo", "serial", "3tnr 79ea"], ["completa"], ["compartir"], ["nuevo"], ["cerrar"], ["archivo", "foto.jpg"], ["texto", "TEXTO"]]);
  delete globalThis.ImageData;
});

test("regresión (3routes44 → 3routes45): los paneles propios de #workspace no se mueven dentro de EnRuta al arrancar (el de Etiqueta QR salía vacío en el iPhone; 060: también la barra del Administrador)", () => {
  const app = leer("app.js"), html = leer("index.html");
  const lista = app.match(/if \(!\[([^\]]+)\]\.includes\(child\.id\)\) confirmarToolContent\.append\(child\);/)?.[1] ?? "";
  const propios = lista.match(/"(\w+)"/g).map(texto => texto.slice(1, -1));
  const espacio = html.slice(html.indexOf('<section id="workspace"'), html.indexOf('<section id="workspaceWelcome"'));
  for (const id of ["adminBar", "toolCategories", "wifiConnectPanel", "labelQrPanel", "confirmarToolContent"]) {
    assert.ok(espacio.includes(`id="${id}"`), `${id} sigue en el HTML`);
    assert.ok(propios.includes(id), `${id} debe quedarse como hijo directo de #workspace`);
  }
  // Orden de los hijos directos: barra del Administrador, pestañas de herramientas y sus paneles.
  const orden = ["adminBar", "toolCategories", "wifiConnectPanel", "labelQrPanel", "confirmarToolContent"].map(id => espacio.indexOf(`id="${id}"`));
  assert.deepEqual([...orden].sort((x, y) => x - y), orden);
});
