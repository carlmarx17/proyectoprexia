/**
 * PREXIA POA 2026-2 · Cliente del sistema.
 * El servidor es el dueño de los datos: aquí solo se muestra el estado que llega en vivo
 * por WebSocket y se envían acciones. Requiere assets/prexia-core.js.
 */
(function (window) {
  // Dirección del sistema publicado. Si alguien abre la copia de GitHub Pages
  // (que no tiene servidor), se le lleva aquí. La escribe scripts/publicar.mjs.
  const URL_SISTEMA = "https://prexia.prexia-unal.workers.dev";

  if (URL_SISTEMA && /\.github\.io$/.test(location.hostname)) {
    const ruta = location.pathname.replace(/^\/proyectoprexia/, "") || "/";
    location.replace(URL_SISTEMA + ruta + location.search + location.hash);
  }

  const CLIENTE = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2);
  const oyentes = new Set();
  let estado = {
    version: 0,
    actualizado: null,
    ultimaAccion: null,
    yo: null,
    db: { meta: { semanaActual: 1 }, usuarios: [] }
  };
  let conexion = "conectando"; // "conectando" | "en-vivo" | "sin-conexion"
  let enLinea = 0;
  let socket = null;
  let reintento = 0;
  let temporizador = null;
  let latido = null;

  function avisar(evento) {
    oyentes.forEach((fn) => fn(evento));
  }

  function aplicar(nuevo, evento) {
    // Una respuesta HTTP lenta no debe pisar un estado más reciente de la misma sesión.
    const mismaSesion = (nuevo.yo && nuevo.yo.id) === (estado.yo && estado.yo.id);
    if (mismaSesion && nuevo.version < estado.version) return;
    estado = nuevo;
    avisar(evento);
  }

  // ── Conexión en vivo ──
  function conectar() {
    clearTimeout(temporizador);
    if (socket) {
      const viejo = socket;
      socket = null;
      viejo.close();
    }
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/ws`);
    let ultimaSenal = Date.now();
    socket = ws;
    ws.addEventListener("open", () => {
      if (socket !== ws) return;
      reintento = 0;
      conexion = "en-vivo";
      clearInterval(latido);
      latido = setInterval(() => {
        // Sin respuesta en 70 s, la red se cayó aunque el navegador no lo sepa.
        if (Date.now() - ultimaSenal > 70000) ws.close();
        else if (ws.readyState === WebSocket.OPEN) ws.send("ping");
      }, 25000);
      avisar({ tipo: "conexion" });
    });
    ws.addEventListener("message", (ev) => {
      ultimaSenal = Date.now();
      if (socket !== ws || ev.data === "pong") return;
      const m = JSON.parse(ev.data);
      if (typeof m.enLinea === "number") enLinea = m.enLinea;
      if (m.tipo === "estado") {
        const inicial = estado.version === 0;
        aplicar(m, { tipo: "estado", externo: !inicial && Boolean(m.origen) && m.origen !== CLIENTE });
      } else {
        avisar(m);
      }
    });
    ws.addEventListener("close", () => {
      if (socket !== ws) return;
      socket = null;
      clearInterval(latido);
      conexion = "sin-conexion";
      avisar({ tipo: "conexion" });
      temporizador = setTimeout(conectar, Math.min(30000, 1000 * 2 ** reintento++) * (0.7 + Math.random() * 0.6));
    });
  }

  async function pedir(ruta, body) {
    let res;
    try {
      res = await fetch(ruta, {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store"
      });
    } catch (e) {
      throw new Error("Sin conexión con el servidor. El cambio no se guardó.");
    }
    const datos = await res.json().catch(() => null);
    if (!datos || !datos.ok) {
      const error = new Error((datos && datos.error) || "El servidor no está disponible en esta dirección.");
      error.status = res.status;
      // La sesión venció o la cerraron desde otro lado: se vuelve a la vista pública.
      if (res.status === 401 && estado.yo) {
        estado = Object.assign({}, estado, { yo: null });
        conectar();
        avisar({ tipo: "sesion" });
      }
      throw error;
    }
    return datos;
  }

  async function iniciar() {
    if (!/^https?:$/.test(location.protocol)) {
      conexion = "sin-conexion";
      avisar({ tipo: "conexion" });
      return;
    }
    conectar();
    window.addEventListener("online", conectar);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && !socket) conectar();
    });
    try {
      aplicar(await pedir("/api/estado"), { tipo: "estado" });
    } catch (e) {
      // El socket sigue reintentando.
    }
  }

  // ── Sesión ──
  // La cookie cambia al entrar o salir, así que el socket se abre de nuevo con ella.
  async function login(usuario, clave) {
    const r = await pedir("/api/entrar", { usuario, clave });
    estado = r.estado;
    conectar();
    avisar({ tipo: "sesion" });
    return estado.yo;
  }

  async function logout() {
    const r = await pedir("/api/salir", {});
    estado = r.estado;
    conectar();
    avisar({ tipo: "sesion" });
  }

  async function cambiarClave(actual, nueva) {
    const r = await pedir("/api/clave", { actual, nueva });
    estado = r.estado;
    avisar({ tipo: "sesion" });
  }

  async function accion(tipo, args) {
    const r = await pedir("/api/accion", { tipo, args, origen: CLIENTE });
    aplicar(r.estado, { tipo: "estado" });
    return { resumen: r.resumen, credencial: r.credencial };
  }

  // Todo texto escrito por personas pasa por aquí antes de entrar a innerHTML.
  function esc(valor) {
    if (typeof valor === "string") {
      return valor.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    }
    if (Array.isArray(valor)) return valor.map(esc);
    if (valor && typeof valor === "object") {
      return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, esc(v)]));
    }
    return valor;
  }

  window.PrexiaDB = Object.assign({}, window.PrexiaCore, {
    iniciar,
    login,
    logout,
    cambiarClave,
    accion,
    esc,
    getDB: () => estado.db,
    getSesion: () => estado.yo,
    getCurrentUser: () => (estado.yo && estado.db.usuarios.find((u) => u.id === estado.yo.id)) || null,
    getEstado: () => ({
      conexion,
      enLinea,
      listo: estado.version > 0,
      actualizado: estado.actualizado,
      ultimaAccion: estado.ultimaAccion
    }),
    onRealtimeUpdate(fn) {
      oyentes.add(fn);
      return () => oyentes.delete(fn);
    },
    panel: () => pedir("/api/panel"),
    enviarContacto: (datos) => pedir("/api/contacto", datos)
  });
})(window);
