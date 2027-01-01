/**
 * PREXIA POA · API y sincronización en tiempo real.
 *
 * Un Durable Object con SQLite guarda la cohorte, las credenciales y las sesiones.
 * El navegador nunca envía el estado completo: pide una acción, el servidor valida
 * el rol, la aplica y transmite a cada conexión solo lo que esa persona puede ver.
 */
import { DurableObject } from "cloudflare:workers";
import semilla from "../data/prexia-users-db.json";
import { ACCIONES, ErrorUsuario, correo, normalizar, nuevoAdministrador, texto, vistaPublica } from "./domain.mjs";
import {
  CLAVE_MINIMA,
  SESION_SEGUNDOS,
  claveFuerte,
  claveTemporal,
  cookieSesion,
  crearHash,
  iguales,
  leerCookie,
  sha256,
  tokenAleatorio,
  verificarClave,
} from "./auth.mjs";

const COHORTE = "poa-2026-2";
const MAX_BODY = 64 * 1024;
const MAX_SOCKETS = 1000;
const MIN = 60_000;

function log(nivel, evento, datos = {}) {
  const linea = JSON.stringify({ nivel, evento, servicio: "prexia", ...datos });
  if (nivel === "error") console.error(linea);
  else console.log(linea);
}

const ahora = () => new Date().toISOString();

export class PrexiaHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Los "ping" se responden sin despertar el objeto.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => this.#preparar());
  }

  #preparar() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (clave TEXT PRIMARY KEY, valor TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usuarios (
        id TEXT PRIMARY KEY,
        datos TEXT NOT NULL,
        rol TEXT NOT NULL,
        activo INTEGER NOT NULL DEFAULT 1,
        clave_hash TEXT,
        debe_cambiar INTEGER NOT NULL DEFAULT 1,
        ultimo_ingreso TEXT
      );
      CREATE TABLE IF NOT EXISTS sesiones (
        token_hash TEXT PRIMARY KEY,
        usuario_id TEXT NOT NULL,
        vence INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS intentos (
        clave TEXT PRIMARY KEY,
        total INTEGER NOT NULL,
        hasta INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bitacora (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version INTEGER NOT NULL,
        accion TEXT NOT NULL,
        actor TEXT NOT NULL,
        fecha TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS contactos (
        id TEXT PRIMARY KEY,
        nombre TEXT NOT NULL,
        correo TEXT NOT NULL,
        motivo TEXT NOT NULL,
        mensaje TEXT NOT NULL,
        fecha TEXT NOT NULL
      );
    `);
    if (this.sql.exec("SELECT 1 FROM usuarios LIMIT 1").toArray().length) return;
    this.ctx.storage.transactionSync(() => {
      for (const u of semilla.usuarios) {
        this.sql.exec(
          "INSERT INTO usuarios (id, datos, rol) VALUES (?, ?, ?)",
          u.id,
          JSON.stringify(normalizar(structuredClone(u))),
          u.rolSistema
        );
      }
      const { ultimaActualizacion, ultimoAutor, ultimaAccion, ...meta } = semilla.meta;
      this.#guardarMeta("cohorte", meta);
      this.#guardarMeta("version", 1);
      this.#guardarMeta("actualizado", ahora());
    });
  }

  // ── Lectura y escritura ──
  #guardarMeta(clave, valor) {
    this.sql.exec("INSERT OR REPLACE INTO meta (clave, valor) VALUES (?, ?)", clave, JSON.stringify(valor));
  }

  #meta(clave) {
    const [fila] = this.sql.exec("SELECT valor FROM meta WHERE clave = ?", clave).toArray();
    return fila ? JSON.parse(fila.valor) : null;
  }

  #filas() {
    return this.sql
      .exec("SELECT id, datos, rol, activo, clave_hash IS NOT NULL AS con_clave, debe_cambiar, ultimo_ingreso FROM usuarios")
      .toArray()
      .map((f) => ({ ...f, datos: JSON.parse(f.datos) }));
  }

  #registrar(accion, actor) {
    const version = this.#meta("version") + 1;
    const fecha = ahora();
    this.#guardarMeta("version", version);
    this.#guardarMeta("actualizado", fecha);
    this.sql.exec("INSERT INTO bitacora (version, accion, actor, fecha) VALUES (?, ?, ?, ?)", version, accion, actor, fecha);
    this.sql.exec("DELETE FROM bitacora WHERE id <= (SELECT MAX(id) FROM bitacora) - 1000");
  }

  // Devuelve una función que arma el estado que puede ver cada sesión.
  #vistas() {
    const filas = this.#filas();
    const base = {
      version: this.#meta("version"),
      actualizado: this.#meta("actualizado"),
      meta: this.#meta("cohorte"),
    };
    const [ultima] = this.sql.exec("SELECT accion, actor FROM bitacora ORDER BY id DESC LIMIT 1").toArray();
    const visibles = filas.filter((f) => f.rol !== "maestro" && f.activo);
    const publicos = visibles.map((f) => vistaPublica(f.datos));

    return (sesion) => {
      const propia = sesion && filas.find((f) => f.id === sesion.id);
      const yo = propia
        ? { id: propia.id, nombre: propia.datos.nombre, rol: propia.rol, debeCambiarClave: Boolean(propia.debe_cambiar) }
        : null;
      let usuarios = publicos;
      let ultimaAccion = null;
      // Mientras no cambie la clave temporal solo ve lo público.
      if (yo && !yo.debeCambiarClave) {
        if (yo.rol === "maestro") {
          ultimaAccion = ultima || null;
          usuarios = filas.map((f) => ({
            ...f.datos,
            cuenta: {
              activo: Boolean(f.activo),
              conClave: Boolean(f.con_clave),
              debeCambiar: Boolean(f.debe_cambiar),
              ultimoIngreso: f.ultimo_ingreso,
            },
          }));
        } else {
          usuarios = publicos.map((u) => (u.id === yo.id ? propia.datos : u));
        }
      }
      return { ...base, ultimaAccion, yo, db: { meta: base.meta, usuarios } };
    };
  }

  // ── Sesiones ──
  #sesion(tokenHash) {
    if (!tokenHash) return null;
    const [s] = this.sql
      .exec(
        `SELECT u.id, u.rol, u.debe_cambiar, u.datos FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
         WHERE s.token_hash = ? AND s.vence > ? AND u.activo = 1`,
        tokenHash,
        Date.now()
      )
      .toArray();
    return s ? { id: s.id, rol: s.rol, debeCambiar: Boolean(s.debe_cambiar), nombre: JSON.parse(s.datos).nombre, tokenHash } : null;
  }

  #cerrarSesiones(usuarioId, excepto = "") {
    this.sql.exec("DELETE FROM sesiones WHERE usuario_id = ? AND token_hash <> ?", usuarioId, excepto);
  }

  // ── Límite de intentos ──
  #bloqueado(clave, max) {
    const [f] = this.sql.exec("SELECT total, hasta FROM intentos WHERE clave = ?", clave).toArray();
    return Boolean(f && f.hasta > Date.now() && f.total >= max);
  }

  #contar(clave, ventana) {
    const t = Date.now();
    this.sql.exec("DELETE FROM intentos WHERE hasta <= ?", t);
    this.sql.exec(
      "INSERT INTO intentos (clave, total, hasta) VALUES (?, 1, ?) ON CONFLICT (clave) DO UPDATE SET total = total + 1",
      clave,
      t + ventana
    );
  }

  // ── Tiempo real ──
  #transmitir({ origen = null, saliente = null } = {}) {
    const sockets = this.ctx.getWebSockets().filter((ws) => ws !== saliente);
    const vista = this.#vistas();
    const publico = vista(null);
    for (const ws of sockets) {
      const sesion = this.#sesion(ws.deserializeAttachment()?.tokenHash);
      const estado = sesion ? vista(sesion) : publico;
      this.#enviar(ws, { tipo: "estado", origen, enLinea: sockets.length, ...estado });
    }
  }

  #presencia(saliente = null) {
    const sockets = this.ctx.getWebSockets().filter((ws) => ws !== saliente);
    for (const ws of sockets) this.#enviar(ws, { tipo: "presencia", enLinea: sockets.length });
  }

  #enviar(ws, mensaje) {
    try {
      ws.send(JSON.stringify(mensaje));
    } catch {
      // La conexión ya se cerró; webSocketClose la retira.
    }
  }

  async fetch(request) {
    if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return new Response("Se esperaba WebSocket", { status: 426 });
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return new Response("Demasiadas conexiones", { status: 503 });
    }
    const token = leerCookie(request);
    const tokenHash = token ? await sha256(token) : null;
    const [cliente, servidor] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(servidor);
    servidor.serializeAttachment({ tokenHash });
    this.#enviar(servidor, {
      tipo: "estado",
      origen: null,
      enLinea: this.ctx.getWebSockets().length,
      ...this.#vistas()(this.#sesion(tokenHash)),
    });
    this.#presencia();
    return new Response(null, { status: 101, webSocket: cliente });
  }

  // Los cambios entran solo por HTTP; por el socket no se aceptan órdenes.
  webSocketMessage() {}

  webSocketClose(ws) {
    try {
      ws.close(1000);
    } catch {
      // Ya estaba cerrado.
    }
    this.#presencia(ws);
  }

  webSocketError(ws) {
    this.#presencia(ws);
  }

  // ── Operaciones (RPC). Devuelven { error, status } en vez de lanzar. ──
  async #intentar(fn) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ErrorUsuario) return { error: err.message, status: err.status };
      throw err;
    }
  }

  async estado(token) {
    const sesion = this.#sesion(token && (await sha256(token)));
    return { enLinea: this.ctx.getWebSockets().length, ...this.#vistas()(sesion) };
  }

  entrar({ usuario, clave, ip }) {
    return this.#intentar(async () => {
      const id = texto(usuario, 160).toLowerCase();
      const pass = String(clave ?? "").slice(0, 200);
      if (!id || !pass) throw new ErrorUsuario("Escribe tu usuario y tu contraseña.");
      const limites = [
        [`login:${id}:${ip}`, 5],
        [`login:${id}`, 40],
        [`login-ip:${ip}`, 60],
      ];
      if (limites.some(([k, max]) => this.#bloqueado(k, max))) {
        throw new ErrorUsuario("Demasiados intentos. Espera 15 minutos y vuelve a probar.", 429);
      }
      // Se cuenta antes de verificar, para que intentos simultáneos no se salten el límite.
      limites.forEach(([k]) => this.#contar(k, 15 * MIN));
      const [fila] = this.sql
        .exec(
          `SELECT id, clave_hash FROM usuarios
           WHERE activo = 1 AND (lower(json_extract(datos, '$.username')) = ? OR lower(json_extract(datos, '$.email')) = ?)`,
          id,
          id
        )
        .toArray();
      if (!(await verificarClave(pass, fila?.clave_hash))) {
        throw new ErrorUsuario("Usuario o contraseña incorrectos.", 401);
      }
      limites.forEach(([k]) => this.sql.exec("DELETE FROM intentos WHERE clave = ?", k));
      const token = tokenAleatorio();
      const tokenHash = await sha256(token);
      this.sql.exec("DELETE FROM sesiones WHERE vence <= ?", Date.now());
      this.sql.exec(
        "INSERT INTO sesiones (token_hash, usuario_id, vence) VALUES (?, ?, ?)",
        tokenHash,
        fila.id,
        Date.now() + SESION_SEGUNDOS * 1000
      );
      this.sql.exec("UPDATE usuarios SET ultimo_ingreso = ? WHERE id = ?", ahora(), fila.id);
      return { token, estado: this.#vistas()(this.#sesion(tokenHash)) };
    });
  }

  async salir(token) {
    if (token) this.sql.exec("DELETE FROM sesiones WHERE token_hash = ?", await sha256(token));
    this.#transmitir();
    return { estado: this.#vistas()(null) };
  }

  cambiarClave({ token, actual, nueva }) {
    return this.#intentar(async () => {
      const sesion = this.#exigir(token && (await sha256(token)), { permitirTemporal: true });
      const limite = `clave:${sesion.id}`;
      if (this.#bloqueado(limite, 8)) throw new ErrorUsuario("Demasiados intentos. Espera 15 minutos.", 429);
      const clave = String(nueva ?? "");
      if (clave.length < CLAVE_MINIMA || clave.length > 200) {
        throw new ErrorUsuario(`La nueva contraseña debe tener al menos ${CLAVE_MINIMA} caracteres.`);
      }
      const [fila] = this.sql.exec("SELECT clave_hash, datos FROM usuarios WHERE id = ?", sesion.id).toArray();
      const { username } = JSON.parse(fila.datos);
      if (clave.toLowerCase().includes(username.toLowerCase()) || /^(.)\1*$/.test(clave)) {
        throw new ErrorUsuario("Elige una contraseña que no incluya tu usuario ni repita un solo carácter.");
      }
      this.#contar(limite, 15 * MIN);
      if (!(await verificarClave(String(actual ?? "").slice(0, 200), fila.clave_hash))) {
        throw new ErrorUsuario("La contraseña actual no es correcta.", 403);
      }
      if (clave === actual) throw new ErrorUsuario("La nueva contraseña debe ser distinta de la actual.");
      const hash = await crearHash(clave);
      this.sql.exec("UPDATE usuarios SET clave_hash = ?, debe_cambiar = 0 WHERE id = ?", hash, sesion.id);
      this.sql.exec("DELETE FROM intentos WHERE clave = ?", limite);
      this.#cerrarSesiones(sesion.id, sesion.tokenHash);
      this.#transmitir();
      return { estado: this.#vistas()(this.#sesion(sesion.tokenHash)) };
    });
  }

  #exigir(tokenHash, { rol = null, permitirTemporal = false } = {}) {
    const sesion = this.#sesion(tokenHash);
    if (!sesion) throw new ErrorUsuario("Tu sesión terminó. Vuelve a iniciar sesión.", 401);
    if (sesion.debeCambiar && !permitirTemporal) {
      throw new ErrorUsuario("Primero cambia tu contraseña temporal.", 403);
    }
    if (rol && sesion.rol !== rol) throw new ErrorUsuario("No tienes permiso para hacer esto.", 403);
    return sesion;
  }

  ejecutar({ token, tipo, args, origen }) {
    return this.#intentar(async () => {
      const tokenHash = token && (await sha256(token));
      const accion = Object.hasOwn(ACCIONES, tipo) ? ACCIONES[tipo] : null;
      if (!accion) throw new ErrorUsuario("Acción desconocida.", 404);
      const rol = accion.rol === "maestro" ? "maestro" : null;
      this.#exigir(tokenHash, { rol });
      // El cálculo del hash es asíncrono; se hace antes para que el resto sea atómico.
      const temporal = tipo === "usuario.crear" || tipo === "usuario.clave" ? claveTemporal() : null;
      const hash = temporal ? await crearHash(temporal) : null;

      const resultado = this.ctx.storage.transactionSync(() => {
        const actor = this.#exigir(tokenHash, { rol });
        const db = { meta: this.#meta("cohorte"), usuarios: this.#filas().map((f) => f.datos) };
        const r = accion.run(db, args && typeof args === "object" ? args : {}, { actor });
        for (const id of r.cambiados) {
          const u = db.usuarios.find((x) => x.id === id);
          this.sql.exec(
            `INSERT INTO usuarios (id, datos, rol) VALUES (?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET datos = excluded.datos`,
            id,
            JSON.stringify(u),
            u.rolSistema
          );
        }
        this.#guardarMeta("cohorte", db.meta);
        if (r.cuenta) {
          this.sql.exec("UPDATE usuarios SET activo = ? WHERE id = ?", r.cuenta.activo ? 1 : 0, r.cuenta.id);
          if (!r.cuenta.activo) this.#cerrarSesiones(r.cuenta.id);
        }
        if (r.nuevaClavePara) {
          this.sql.exec("UPDATE usuarios SET clave_hash = ?, debe_cambiar = 1 WHERE id = ?", hash, r.nuevaClavePara);
          this.#cerrarSesiones(r.nuevaClavePara);
        }
        if (r.eliminar) {
          this.#cerrarSesiones(r.eliminar);
          this.sql.exec("DELETE FROM usuarios WHERE id = ?", r.eliminar);
        }
        this.#registrar(r.resumen, actor.nombre);
        return r;
      });

      this.#transmitir({ origen });
      let credencial = null;
      if (resultado.nuevaClavePara) {
        const f = this.#filas().find((x) => x.id === resultado.nuevaClavePara);
        credencial = { nombre: f.datos.nombre, usuario: f.datos.username, clave: temporal };
      }
      return { resumen: resultado.resumen, credencial, estado: this.#vistas()(this.#sesion(tokenHash)) };
    });
  }

  panel(token) {
    return this.#intentar(async () => {
      this.#exigir(token && (await sha256(token)), { rol: "maestro" });
      return {
        bitacora: this.sql.exec("SELECT version, accion, actor, fecha FROM bitacora ORDER BY id DESC LIMIT 60").toArray(),
        contactos: this.sql.exec("SELECT * FROM contactos ORDER BY fecha DESC LIMIT 100").toArray(),
      };
    });
  }

  respaldo(token) {
    return this.#intentar(async () => {
      this.#exigir(token && (await sha256(token)), { rol: "maestro" });
      return {
        exportado: ahora(),
        meta: this.#meta("cohorte"),
        usuarios: this.#filas().map((f) => ({ ...f.datos, activo: Boolean(f.activo) })),
        bitacora: this.sql.exec("SELECT version, accion, actor, fecha FROM bitacora ORDER BY id").toArray(),
        contactos: this.sql.exec("SELECT * FROM contactos ORDER BY fecha").toArray(),
      };
    });
  }

  contacto({ name, email, topic, message, ip }) {
    return this.#intentar(async () => {
      if (this.#bloqueado(`contacto:${ip}`, 5)) {
        throw new ErrorUsuario("Ya recibimos varias solicitudes desde tu conexión. Intenta en una hora.", 429);
      }
      const fila = {
        id: crypto.randomUUID(),
        nombre: texto(name, 160, { campo: "nombre", requerido: true }),
        correo: correo(email),
        motivo: texto(topic, 180) || "Consulta general",
        mensaje: texto(message, 2000, { campo: "mensaje", requerido: true }),
        fecha: ahora(),
      };
      this.#contar(`contacto:${ip}`, 60 * MIN);
      this.sql.exec(
        "INSERT INTO contactos (id, nombre, correo, motivo, mensaje, fecha) VALUES (?, ?, ?, ?, ?, ?)",
        ...Object.values(fila)
      );
      for (const ws of this.ctx.getWebSockets()) {
        const s = this.#sesion(ws.deserializeAttachment()?.tokenHash);
        if (s?.rol === "maestro" && !s.debeCambiar) {
          this.#enviar(ws, { tipo: "contacto", nombre: fila.nombre, motivo: fila.motivo });
        }
      }
      return { radicado: fila.id };
    });
  }

  /**
   * Entrega claves temporales con el secreto SETUP_TOKEN (ver scripts/crear-claves.mjs).
   * "inicial": clave temporal a todas las cuentas que aún no tienen.
   * "admin": clave definitiva y fuerte para un administrador. Si el correo no existe, crea la cuenta.
   */
  instalar({ modo, usuario, ip, autorizado }) {
    return this.#intentar(async () => {
      const limite = `instalar:${ip}`;
      if (this.#bloqueado(limite, 5)) throw new ErrorUsuario("Demasiados intentos.", 429);
      if (!autorizado) {
        this.#contar(limite, 60 * MIN);
        throw new ErrorUsuario("No autorizado.", 403);
      }
      if (modo === "admin") return { credenciales: [await this.#claveAdmin(usuario)] };
      const objetivos = this.#filas().filter((f) => !f.con_clave);
      const credenciales = [];
      for (const f of objetivos) {
        const clave = claveTemporal();
        const hash = await crearHash(clave);
        this.sql.exec("UPDATE usuarios SET clave_hash = ?, debe_cambiar = 1 WHERE id = ?", hash, f.id);
        this.#cerrarSesiones(f.id);
        credenciales.push({ nombre: f.datos.nombre, usuario: f.datos.username, rol: f.rol, clave });
      }
      if (credenciales.length) {
        this.#registrar("Claves iniciales creadas", "Instalación");
      }
      this.#transmitir();
      return { credenciales };
    });
  }

  async #claveAdmin(usuario) {
    const id = texto(usuario, 160).toLowerCase();
    const clave = claveFuerte();
    const hash = await crearHash(clave);
    const credencial = this.ctx.storage.transactionSync(() => {
      const filas = this.#filas();
      let u = filas.map((f) => f.datos).find((d) => d.username.toLowerCase() === id || (d.email || "").toLowerCase() === id);
      const nueva = !u;
      if (u && u.rolSistema !== "maestro") throw new ErrorUsuario("Esa cuenta es de un integrante, no de un administrador.", 409);
      if (nueva) {
        const email = correo(id);
        const libre = !filas.some((f) => f.datos.username.toLowerCase() === "admin");
        const username = libre ? "admin" : `admin-${crypto.randomUUID().slice(0, 6)}`;
        u = nuevoAdministrador({ usuarios: [] }, { nombre: "Administración PREXIA", username, email });
        this.sql.exec("INSERT INTO usuarios (id, datos, rol) VALUES (?, ?, ?)", u.id, JSON.stringify(u), u.rolSistema);
      }
      this.sql.exec("UPDATE usuarios SET clave_hash = ?, debe_cambiar = 0, activo = 1 WHERE id = ?", hash, u.id);
      this.#cerrarSesiones(u.id);
      this.#registrar(nueva ? `Nuevo administrador: ${u.nombre}` : `Clave de ${u.nombre} restablecida`, "Instalación");
      return { nombre: u.nombre, usuario: u.username, correo: u.email, rol: u.rolSistema, clave };
    });
    this.#transmitir();
    return credencial;
  }
}

// ── HTTP ──
function json(datos, status = 200, cookie = null) {
  const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(datos, { status, headers });
}

async function leerJson(request) {
  if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) {
    throw new ErrorUsuario("Se esperaba JSON.", 415);
  }
  const partes = [];
  let total = 0;
  for await (const parte of request.body ?? []) {
    total += parte.byteLength;
    if (total > MAX_BODY) throw new ErrorUsuario("La solicitud es demasiado grande.", 413);
    partes.push(parte);
  }
  try {
    const datos = JSON.parse(await new Blob(partes).text());
    if (datos && typeof datos === "object") return datos;
  } catch {
    // Cae al error de abajo.
  }
  throw new ErrorUsuario("JSON no válido.");
}

function mismoOrigen(request, url) {
  return request.headers.get("Origin") === url.origin;
}

async function api(request, env, url) {
  const hub = env.PREXIA_HUB.getByName(COHORTE);
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const token = leerCookie(request);
  const segura = url.protocol === "https:";
  const ruta = `${request.method} ${url.pathname}`;
  const responder = (r, status = 200) => (r.error ? json({ ok: false, error: r.error }, r.status) : json({ ok: true, ...r }, status));

  if (ruta === "GET /api/ws") {
    if (!mismoOrigen(request, url)) return json({ ok: false, error: "Origen no permitido." }, 403);
    return hub.fetch(request);
  }
  if (ruta === "GET /api/estado") return responder(await hub.estado(token));
  if (ruta === "GET /api/panel") return responder(await hub.panel(token));
  if (ruta === "GET /api/respaldo") {
    const r = await hub.respaldo(token);
    if (r.error) return responder(r);
    const res = json(r);
    res.headers.set("Content-Disposition", `attachment; filename="prexia-respaldo-${r.exportado.slice(0, 10)}.json"`);
    return res;
  }
  if (ruta === "POST /api/instalar") {
    const { token: recibido, modo, usuario } = await leerJson(request);
    const autorizado = Boolean(env.SETUP_TOKEN) && (await iguales(recibido, env.SETUP_TOKEN));
    return responder(await hub.instalar({ modo, usuario, ip, autorizado }));
  }

  if (request.method === "POST") {
    if (!mismoOrigen(request, url)) return json({ ok: false, error: "Origen no permitido." }, 403);
    const body = await leerJson(request);
    switch (url.pathname) {
      case "/api/entrar": {
        const r = await hub.entrar({ usuario: body.usuario, clave: body.clave, ip });
        if (r.error) return responder(r);
        return json({ ok: true, estado: r.estado }, 200, cookieSesion(r.token, segura));
      }
      case "/api/salir":
        return json({ ok: true, ...(await hub.salir(token)) }, 200, cookieSesion(null, segura));
      case "/api/clave":
        return responder(await hub.cambiarClave({ token, actual: body.actual, nueva: body.nueva }));
      case "/api/accion":
        return responder(
          await hub.ejecutar({ token, tipo: String(body.tipo), args: body.args, origen: texto(body.origen, 64) || null })
        );
      case "/api/contacto":
        return responder(await hub.contacto({ ...body, ip }), 201);
    }
  }
  return json({ ok: false, error: "Ruta no encontrada." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Sin cifrado la contraseña viajaría legible. En local se permite http.
    if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, url);
    } catch (err) {
      if (err instanceof ErrorUsuario) return json({ ok: false, error: err.message }, err.status);
      log("error", "api", { ruta: url.pathname, metodo: request.method, error: String(err?.stack || err) });
      return json({ ok: false, error: "Error interno del servidor." }, 500);
    }
  },
};
