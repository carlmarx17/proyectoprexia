// Levanta el Worker real con una base vacía y temporal, y lo prueba por HTTP y WebSocket.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const PUERTO = 8799;
const URL_BASE = `http://localhost:${PUERTO}`;
const SETUP = "token-solo-para-pruebas";
const datos = mkdtempSync(join(tmpdir(), "prexia-test-"));
let servidor;
const claves = {};

async function pedir(ruta, { metodo = "POST", body, cookie, origin = URL_BASE } = {}) {
  const res = await fetch(URL_BASE + ruta, {
    method: metodo,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const cookieNueva = res.headers.get("set-cookie");
  return { status: res.status, cookie: cookieNueva?.split(";")[0], setCookie: cookieNueva, ...(await res.json()) };
}

const accion = (cookie, tipo, args) => pedir("/api/accion", { cookie, body: { tipo, args } });

async function entrar(usuario, clave) {
  return pedir("/api/entrar", { body: { usuario, clave } });
}

// Entra con la clave temporal y la cambia, como hace una persona la primera vez.
async function activar(usuario) {
  const r = await entrar(usuario, claves[usuario]);
  assert.equal(r.status, 200);
  const nueva = `Segura-${crypto.randomUUID()}`;
  const c = await pedir("/api/clave", { cookie: r.cookie, body: { actual: claves[usuario], nueva } });
  assert.equal(c.status, 200, c.error);
  claves[usuario] = nueva;
  return r.cookie;
}

function socket(cookie, origin = URL_BASE) {
  const ws = new WebSocket(URL_BASE.replace("http", "ws") + "/api/ws", { headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } });
  const recibidos = [];
  const esperas = [];
  ws.addEventListener("message", (e) => {
    const m = e.data === "pong" ? { tipo: "pong" } : JSON.parse(e.data);
    recibidos.push(m);
    for (const w of [...esperas]) if (w.cond(m)) (esperas.splice(esperas.indexOf(w), 1), w.ok(m));
  });
  const esperar = (cond) =>
    new Promise((ok, mal) => {
      const ya = recibidos.find(cond);
      if (ya) return ok(ya);
      esperas.push({ cond, ok });
      setTimeout(() => mal(new Error("no llegó el mensaje")), 5000).unref();
    });
  return { ws, recibidos, esperar };
}

before(async () => {
  servidor = spawn(
    "npx",
    ["wrangler", "dev", "--port", String(PUERTO), "--persist-to", datos, "--var", `SETUP_TOKEN:${SETUP}`, "--show-interactive-dev-session=false"],
    { stdio: ["ignore", "pipe", "pipe"], detached: true }
  );
  let salida = "";
  servidor.stdout.on("data", (d) => (salida += d));
  servidor.stderr.on("data", (d) => (salida += d));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(URL_BASE + "/api/estado")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("El servidor no arrancó:\n" + salida);
});

after(() => {
  try {
    process.kill(-servidor.pid);
  } catch {}
  rmSync(datos, { recursive: true, force: true });
});

test("sin sesión: tablero público sin datos personales y sin permiso de editar", async () => {
  const r = await pedir("/api/estado", { metodo: "GET" });
  assert.equal(r.db.usuarios.length, 13);
  assert.equal(r.yo, null);
  const crudo = JSON.stringify(r);
  for (const privado of ["@unal.edu.co", "username", "clave", "bitacoraCrecimiento"]) assert.ok(!crudo.includes(privado), privado);
  assert.equal((await accion(null, "horas.ajustar", { userId: "usr-omar", delta: 5 })).status, 401);
  assert.equal((await pedir("/api/panel", { metodo: "GET" })).status, 401);
  assert.equal((await pedir("/api/respaldo", { metodo: "GET" })).status, 401);
});

test("data/ y el código del servidor no se publican", async () => {
  for (const ruta of ["/data/prexia-users-db.json", "/worker/index.mjs", "/.dev.vars", "/package.json"]) {
    assert.equal((await fetch(URL_BASE + ruta)).status, 404, ruta);
  }
  for (const ruta of ["/", "/site/pages/plataforma-prexia", "/assets/prexia-db.js", "/assets/prexia-core.js"]) {
    assert.equal((await fetch(URL_BASE + ruta)).status, 200, ruta);
  }
});

test("nadie entra antes de la instalación, ni con la clave vieja", async () => {
  for (const c of ["123", "", "null"]) assert.notEqual((await entrar("maestro", c)).status, 200);
});

test("la instalación exige el secreto y entrega claves una sola vez", async () => {
  assert.equal((await pedir("/api/instalar", { body: { token: "otro", modo: "inicial" } })).status, 403);
  const r = await pedir("/api/instalar", { body: { token: SETUP, modo: "inicial" } });
  assert.equal(r.credenciales.length, 14);
  r.credenciales.forEach((c) => (claves[c.usuario] = c.clave));
  assert.equal(new Set(Object.values(claves)).size, 14);
  assert.equal((await pedir("/api/instalar", { body: { token: SETUP, modo: "inicial" } })).credenciales.length, 0);
});

let maestro, omar;
test("la clave temporal obliga a cambiarla antes de hacer nada", async () => {
  const r = await entrar("maestro", claves.maestro);
  assert.match(r.setCookie, /HttpOnly/);
  assert.equal(r.estado.yo.debeCambiarClave, true);
  assert.equal((await accion(r.cookie, "semana.fijar", { semana: 3 })).status, 403);
  assert.ok(!JSON.stringify(r.estado).includes("@unal.edu.co"));
  const corta = await pedir("/api/clave", { cookie: r.cookie, body: { actual: claves.maestro, nueva: "corta" } });
  assert.equal(corta.status, 400);
  const mala = await pedir("/api/clave", { cookie: r.cookie, body: { actual: "no-es", nueva: "una-clave-larga-99" } });
  assert.equal(mala.status, 403);
  maestro = await activar("maestro");
  omar = await activar("omar");
  assert.equal((await pedir("/api/estado", { metodo: "GET", cookie: maestro })).yo.rol, "maestro");
});

test("el integrante ve su expediente completo y solo lo público de los demás", async () => {
  const r = await pedir("/api/estado", { metodo: "GET", cookie: omar });
  const yo = r.db.usuarios.find((u) => u.id === "usr-omar");
  const otro = r.db.usuarios.find((u) => u.id === "usr-dana");
  assert.ok(yo.email && yo.bitacoraCrecimiento);
  assert.ok(!otro.email && !otro.bitacoraCrecimiento);
  assert.equal(r.ultimaAccion, null);
});

test("el integrante no puede darse puntos ni administrar", async () => {
  const intentos = [
    ["horas.ajustar", { userId: "usr-omar", delta: 5 }],
    ["mult.alternar", { userId: "usr-omar", multId: "n4_impacto" }],
    ["anotacion.quitar", { userId: "usr-omar" }],
    ["semana.fijar", { semana: 9 }],
    ["usuario.clave", { userId: "usr-dana" }],
    ["usuario.editar", { userId: "usr-omar", nombre: "X", username: "xxx", email: "x@x.co" }],
    ["entregable.agregar", { userId: "usr-dana", titulo: "ajeno", horas: 1 }],
  ];
  for (const [tipo, args] of intentos) assert.equal((await accion(omar, tipo, args)).status, 403, tipo);
  assert.equal((await accion(omar, "constructor", {})).status, 404);
  assert.equal((await pedir("/api/panel", { metodo: "GET", cookie: omar })).status, 403);
  assert.equal((await pedir("/api/respaldo", { metodo: "GET", cookie: omar })).status, 403);
});

test("los cambios del maestro llegan en vivo a cada quien según su rol", async () => {
  const publico = socket();
  const estudiante = socket(omar);
  await publico.esperar((m) => m.tipo === "estado");
  await estudiante.esperar((m) => m.tipo === "estado" && m.yo?.id === "usr-omar");
  const r = await accion(maestro, "horas.ajustar", { userId: "usr-omar", delta: 2.5 });
  assert.equal(r.status, 200, r.error);
  const horas = (m) => m.db?.usuarios.find((u) => u.id === "usr-omar").horasCumplidas === 2.5;
  const mPub = await publico.esperar(horas);
  const mEst = await estudiante.esperar(horas);
  assert.ok(!JSON.stringify(mPub).includes("@unal.edu.co"));
  assert.ok(mEst.db.usuarios.find((u) => u.id === "usr-omar").bitacoraCrecimiento.length > 1);

  await accion(maestro, "anotacion.agregar", { userId: "usr-omar", detalle: "motivo reservado" });
  const con = (m) => m.db?.usuarios.find((u) => u.id === "usr-omar").anotaciones.length === 1;
  assert.ok(!JSON.stringify(await publico.esperar(con)).includes("motivo reservado"));
  assert.ok(JSON.stringify(await estudiante.esperar(con)).includes("motivo reservado"));

  // Por el socket no se aceptan órdenes; el ping sí responde.
  publico.ws.send(JSON.stringify({ tipo: "horas.ajustar", type: "save", db: {} }));
  publico.ws.send("ping");
  await publico.esperar((m) => m.tipo === "pong");
  publico.ws.close();
  estudiante.ws.close();
});

test("cambios simultáneos no se pisan", async () => {
  await Promise.all(Array.from({ length: 20 }, () => accion(maestro, "horas.ajustar", { userId: "usr-dana", delta: 1 })));
  const r = await pedir("/api/estado", { metodo: "GET", cookie: maestro });
  assert.equal(r.db.usuarios.find((u) => u.id === "usr-dana").horasCumplidas, 20);
});

test("entregable: pendiente, sin puntos hasta que el maestro aprueba, y una sola vez", async () => {
  const envio = await accion(omar, "entregable.agregar", {
    userId: "usr-omar", titulo: "Informe <img src=x onerror=alert(1)>", horas: 2, multId: "n3_analitica", estado: "Aprobado",
  });
  assert.equal(envio.status, 200, envio.error);
  let u = envio.estado.db.usuarios.find((x) => x.id === "usr-omar");
  const ent = u.entregables[0];
  assert.equal(ent.estado, "Pendiente");
  assert.equal(u.horasCumplidas, 2.5);
  assert.equal((await accion(omar, "entregable.revisar", { userId: "usr-omar", entregableId: ent.id, aprobar: true })).status, 403);
  const ok = await accion(maestro, "entregable.revisar", { userId: "usr-omar", entregableId: ent.id, aprobar: true });
  u = ok.estado.db.usuarios.find((x) => x.id === "usr-omar");
  assert.equal(u.horasCumplidas, 4.5);
  assert.deepEqual(u.multiplicadoresActivos, ["n3_analitica"]);
  assert.equal((await accion(maestro, "entregable.revisar", { userId: "usr-omar", entregableId: ent.id, aprobar: true })).status, 409);
});

test("crear, editar, restablecer clave y desactivar una cuenta", async () => {
  const base = { nombre: "Ana Prueba", username: "ana.prueba", email: "ana@example.com", carrera: "Ing.", creditosAprobados: 60, hsa: 5 };
  const r = await accion(maestro, "usuario.crear", base);
  assert.equal(r.status, 200, r.error);
  assert.equal((await accion(maestro, "usuario.crear", base)).status, 409);
  const id = r.estado.db.usuarios.find((u) => u.username === "ana.prueba").id;
  claves["ana.prueba"] = r.credencial.clave;
  const ana = await activar("ana.prueba");

  assert.equal((await accion(maestro, "usuario.editar", { ...base, userId: id, username: "omar" })).status, 409);
  assert.equal((await accion(maestro, "usuario.editar", { ...base, userId: id, nombre: "Ana P." })).status, 200);

  const nueva = await accion(maestro, "usuario.clave", { userId: id });
  assert.equal((await pedir("/api/estado", { metodo: "GET", cookie: ana })).yo, null, "la sesión vieja se cierra");
  assert.notEqual((await entrar("ana.prueba", claves["ana.prueba"])).status, 200);
  const otra = await entrar("ANA@example.com", nueva.credencial.clave);
  assert.equal(otra.status, 200);

  await accion(maestro, "usuario.activar", { userId: id, activo: false });
  assert.equal((await pedir("/api/estado", { metodo: "GET", cookie: otra.cookie })).yo, null);
  assert.equal((await entrar("ana.prueba", nueva.credencial.clave)).status, 401);
  assert.equal((await pedir("/api/estado", { metodo: "GET" })).db.usuarios.length, 13);
});

test("el administrador corrige todo, elimina cuentas y nombra a otros administradores", async () => {
  const base = { nombre: "Beto Prueba", username: "beto", email: "beto@example.com", carrera: "Ing.", creditosAprobados: 160, hsa: 5 };
  const r = await accion(maestro, "usuario.crear", base);
  const id = r.estado.db.usuarios.find((u) => u.username === "beto").id;
  const ver = (x) => x.estado.db.usuarios.find((u) => u.id === id);
  assert.equal(ver(r).nivel, 4);

  const e = await accion(maestro, "usuario.editar", {
    ...base, userId: id, creditosAprobados: 40, nivel: 1, hsa: 3, horasCumplidas: 2.5, puntosExtraManual: -30, insignias: "Uno\n\n Dos \nUno",
  });
  assert.equal(e.status, 200, e.error);
  const u = ver(e);
  assert.deepEqual([u.creditosAprobados, u.nivel, u.hsa, u.horasCumplidas, u.puntosExtraManual], [40, 1, 3, 2.5, -30]);
  assert.deepEqual(u.insignias, ["Uno", "Dos"]);
  assert.equal(u.historialQuincenal.at(-1).finalPP, 220);
  assert.equal((await accion(maestro, "usuario.editar", { ...base, userId: id, nivel: 9 })).status, 400);

  const ent = await accion(maestro, "entregable.agregar", { userId: id, titulo: "Prueba", horas: 1 });
  const sin = await accion(maestro, "entregable.eliminar", { userId: id, entregableId: ver(ent).entregables[0].id });
  assert.equal(ver(sin).entregables.length, 0);

  const a = await accion(maestro, "usuario.crear", { rol: "maestro", nombre: "Otra Admin", username: "otra", email: "otra@example.com" });
  assert.equal(a.status, 200, a.error);
  claves.otra = a.credencial.clave;
  const otra = await activar("otra");
  assert.equal((await pedir("/api/panel", { metodo: "GET", cookie: otra })).status, 200);

  const yo = a.estado.yo.id;
  for (const [tipo, args] of [["usuario.eliminar", {}], ["usuario.activar", { activo: false }], ["usuario.clave", {}]]) {
    assert.equal((await accion(maestro, tipo, { userId: yo, ...args })).status, 409, tipo);
  }
  for (const tipo of ["usuario.eliminar", "entregable.eliminar"]) {
    assert.equal((await accion(omar, tipo, { userId: id })).status, 403, tipo);
  }
  assert.equal((await accion(omar, "usuario.crear", { rol: "maestro", nombre: "X", username: "intruso", email: "x@example.com" })).status, 403);

  const otraId = a.estado.db.usuarios.find((x) => x.username === "otra").id;
  await accion(maestro, "usuario.eliminar", { userId: otraId });
  assert.equal((await pedir("/api/panel", { metodo: "GET", cookie: otra })).status, 401, "su sesión se cierra");
  const fin = await accion(maestro, "usuario.eliminar", { userId: id });
  assert.ok(!fin.estado.db.usuarios.some((x) => x.id === id || x.id === otraId));
});

test("la instalación crea o recupera un administrador con clave definitiva", async () => {
  const pedirAdmin = (usuario, token = SETUP) => pedir("/api/instalar", { body: { token, modo: "admin", usuario } });
  assert.equal((await pedirAdmin("jefe@example.com", "otro")).status, 403);
  const [c] = (await pedirAdmin("jefe@example.com")).credenciales;
  assert.equal(c.usuario, "admin");
  assert.ok(c.clave.length >= 24);
  const r = await entrar("jefe@example.com", c.clave);
  assert.equal(r.estado.yo.rol, "maestro");
  assert.equal(r.estado.yo.debeCambiarClave, false);
  assert.equal((await accion(r.cookie, "usuario.editar", { userId: r.estado.yo.id, nombre: "Jefe", username: "admin", email: "jefe@example.com" })).status, 200);

  const [c2] = (await pedirAdmin("jefe@example.com")).credenciales;
  assert.equal((await entrar("admin", c.clave)).status, 401);
  assert.equal((await entrar("admin", c2.clave)).status, 200);
  assert.equal((await pedirAdmin("omar")).status, 409);
});

test("rechaza valores inválidos y orígenes ajenos", async () => {
  for (const [tipo, args] of [
    ["horas.ajustar", { userId: "usr-omar", delta: "abc" }],
    ["horas.fijar", { userId: "usr-omar", horas: -1 }],
    ["hsa.fijar", { userId: "usr-omar", hsa: 99 }],
    ["semana.fijar", { semana: 17 }],
    ["mult.alternar", { userId: "usr-omar", multId: "inventado" }],
  ]) assert.equal((await accion(maestro, tipo, args)).status, 400, tipo);
  const body = { tipo: "semana.fijar", args: { semana: 2 } };
  assert.equal((await pedir("/api/accion", { cookie: maestro, body, origin: "https://malo.example" })).status, 403);
  assert.equal((await pedir("/api/accion", { cookie: maestro, body, origin: null })).status, 403);
  const ajeno = socket(maestro, "https://malo.example");
  await new Promise((r) => ajeno.ws.addEventListener("error", r, { once: true }));
});

test("cerrar sesión la invalida en el servidor", async () => {
  const r = await entrar("omar", claves.omar);
  await pedir("/api/salir", { cookie: r.cookie, body: {} });
  assert.equal((await pedir("/api/estado", { metodo: "GET", cookie: r.cookie })).yo, null);
});

test("contacto: se guarda, el maestro lo ve, y limita el abuso", async () => {
  const m = socket(maestro);
  await m.esperar((x) => x.tipo === "estado");
  const body = { name: "Empresa", email: "e@example.com", topic: "Consultoría", message: "Hola" };
  assert.equal((await pedir("/api/contacto", { body })).status, 201);
  await m.esperar((x) => x.tipo === "contacto" && x.nombre === "Empresa");
  m.ws.close();
  assert.equal((await pedir("/api/contacto", { body: { ...body, email: "no" } })).status, 400);
  const panel = await pedir("/api/panel", { metodo: "GET", cookie: maestro });
  assert.equal(panel.contactos.length, 1);
  assert.ok(panel.bitacora.length > 5);
  for (let i = 0; i < 4; i++) await pedir("/api/contacto", { body });
  assert.equal((await pedir("/api/contacto", { body })).status, 429);
});

test("bloquea tras 5 contraseñas erradas, incluso si son simultáneas", async () => {
  const r = await Promise.all(Array.from({ length: 12 }, () => entrar("dana", "mala-mala-mala")));
  assert.equal(r.filter((x) => x.status === 401).length, 5);
  assert.equal(r.filter((x) => x.status === 429).length, 7);
  assert.equal((await entrar("dana", claves.dana)).status, 429);
});

test("el respaldo no incluye contraseñas", async () => {
  const r = await pedir("/api/respaldo", { metodo: "GET", cookie: maestro });
  assert.equal(r.usuarios.length, 16);
  assert.ok(!/scrypt|clave_hash|token_hash/.test(JSON.stringify(r)));
});
