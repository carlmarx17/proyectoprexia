/**
 * Acciones del sistema POA. Solo se ejecutan en el servidor.
 * Cada acción recibe (db, args, ctx), modifica `db` y devuelve
 * { cambiados: [ids], resumen, ...datos }.
 */
import "../assets/prexia-core.js";

const {
  LEVELS_CONFIG,
  PENALTY_CONFIG,
  calcularNivelPorCreditos,
  obtenerMultiplicadorInfo,
  calcularLiquidacionUsuario,
} = globalThis.PrexiaCore;

const CREDITOS_TOTALES = 172;
const MAX_BITACORA = 200;

export class ErrorUsuario extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ── Validación ──
export function texto(valor, max, { campo, requerido = false } = {}) {
  const limpio = String(valor ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max);
  if (requerido && !limpio) throw new ErrorUsuario(`Falta completar: ${campo}.`);
  return limpio;
}

function numero(valor, min, max, campo) {
  const n = typeof valor === "string" && valor.trim() === "" ? NaN : Number(valor);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ErrorUsuario(`${campo} debe ser un número entre ${min} y ${max}.`);
  }
  return n;
}

function entero(valor, min, max, campo) {
  return Math.round(numero(valor, min, max, campo));
}

export function correo(valor) {
  const limpio = texto(valor, 160).toLowerCase();
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(limpio)) {
    throw new ErrorUsuario("El correo no es válido.");
  }
  return limpio;
}

function nombreUsuario(valor) {
  const limpio = texto(valor, 40).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(limpio)) {
    throw new ErrorUsuario("El usuario debe tener entre 3 y 40 letras sin tilde, números, puntos o guiones.");
  }
  return limpio;
}

// ── Utilidades ──
const una = (n) => Math.round(n * 10) / 10;

// La fecha de la bitácora es la de Colombia, no la UTC del servidor.
function hoy() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
}

function integrante(db, userId) {
  const u = db.usuarios.find((x) => x.id === userId && x.rolSistema !== "maestro");
  if (!u) throw new ErrorUsuario("Ese integrante no existe.", 404);
  return u;
}

// Cualquier cuenta, incluidos otros administradores.
function cuentaDe(db, userId) {
  const u = db.usuarios.find((x) => x.id === userId);
  if (!u) throw new ErrorUsuario("Ese usuario no existe.", 404);
  return u;
}

// Nadie puede quedarse sin acceso por error: así siempre queda al menos un administrador.
function noPropia(u, actor, mensaje) {
  if (u.id === actor.id) throw new ErrorUsuario(mensaje, 409);
}

function anotar(user, evento) {
  user.bitacoraCrecimiento.unshift({ fecha: hoy(), evento });
  user.bitacoraCrecimiento.length = Math.min(user.bitacoraCrecimiento.length, MAX_BITACORA);
}

function snapshot(user, semana) {
  const liq = calcularLiquidacionUsuario(user, semana);
  const entry = {
    semana,
    horasCumplidas: liq.horasCumplidas,
    puntosHoraPP: liq.puntosHoraPP,
    basePP: liq.basePP,
    metaPP: liq.metaSemanaPP,
    bonoPct: liq.bonoPct,
    bonoPP: liq.bonoPP,
    puntosRestadosPP: liq.puntosRestadosPP,
    numAnotaciones: liq.numAnotaciones,
    finalPP: liq.finalPP,
    cumplimiento: liq.cumplimientoPct,
  };
  const idx = user.historialQuincenal.findIndex((h) => h.semana === semana);
  if (idx >= 0) user.historialQuincenal[idx] = entry;
  else user.historialQuincenal.push(entry);
  user.historialQuincenal.sort((a, b) => a.semana - b.semana);
  user.puntosAcumuladosSemestre = user.historialQuincenal.reduce((acc, h) => acc + (h.finalPP || 0), 0);
}

function etiquetaMult(user, m) {
  return `${m.nivelOrigen !== user.nivel ? `[Tarea N${m.nivelOrigen}] ` : ""}${m.nombre} (+${m.bono}%)`;
}

function infoMult(multId) {
  const m = obtenerMultiplicadorInfo(String(multId));
  if (!m) throw new ErrorUsuario("Ese multiplicador no existe.");
  return m;
}

function activarMult(user, m) {
  if (user.multiplicadoresActivos.includes(m.id)) return false;
  user.multiplicadoresActivos.push(m.id);
  const insignia = etiquetaMult(user, m);
  if (!user.insignias.includes(insignia)) user.insignias.push(insignia);
  return true;
}

// Acredita las horas, el multiplicador y la insignia de un entregable aprobado.
function acreditarEntregable(db, user, ent) {
  const partes = [];
  if (ent.horas > 0) {
    user.horasCumplidas = una(user.horasCumplidas + ent.horas);
    partes.push(`+${ent.horas}h = +${Math.round(ent.horas * 100)} PP`);
  }
  if (ent.multId) {
    const m = infoMult(ent.multId);
    if (activarMult(user, m)) partes.push(`multiplicador ${m.nombre} +${m.bono}%`);
  }
  if (ent.insignia && !user.insignias.includes(ent.insignia)) user.insignias.push(ent.insignia);
  ent.estado = "Aprobado";
  anotar(user, `Entregable aprobado en Semana ${db.meta.semanaActual}: "${ent.titulo}"${partes.length ? ` (${partes.join(" · ")})` : ""}.`);
}

const listo = (user, resumen, extra = {}) => ({ cambiados: [user.id], resumen, ...extra });

// ── Acciones ──
export const ACCIONES = {
  "horas.ajustar": {
    rol: "maestro",
    run(db, { userId, delta }) {
      const u = integrante(db, userId);
      const d = numero(delta, -100, 100, "El ajuste de horas");
      u.horasCumplidas = Math.min(500, Math.max(0, una(u.horasCumplidas + d)));
      anotar(u, `Puntos/Hora actualizados: ${u.horasCumplidas}h cumplidas (${Math.round(u.horasCumplidas * 100)} PP por horas de ${u.hsa * 100} PP pactados).`);
      snapshot(u, db.meta.semanaActual);
      return listo(u, `Horas de ${u.nombre}: ${u.horasCumplidas}h`);
    },
  },

  "horas.fijar": {
    rol: "maestro",
    run(db, { userId, horas }) {
      const u = integrante(db, userId);
      u.horasCumplidas = una(numero(horas, 0, 500, "Las horas"));
      anotar(u, `Registro directo de Puntos/Hora: ${u.horasCumplidas}h acreditadas (${Math.round(u.horasCumplidas * 100)} PP).`);
      snapshot(u, db.meta.semanaActual);
      return listo(u, `Horas de ${u.nombre} fijadas en ${u.horasCumplidas}h`);
    },
  },

  "puntos.ajustar": {
    rol: "maestro",
    run(db, { userId, delta, motivo }) {
      const u = integrante(db, userId);
      const d = entero(delta, -5000, 5000, "El ajuste de puntos");
      const m = texto(motivo, 200) || "Ajuste de puntos por actividad";
      u.puntosExtraManual += d;
      const signo = d > 0 ? "+" : "";
      anotar(u, `Ajuste de puntos (${signo}${d} PP): ${m}.`);
      snapshot(u, db.meta.semanaActual);
      return listo(u, `Ajuste de ${signo}${d} PP para ${u.nombre}`);
    },
  },

  "mult.alternar": {
    rol: "maestro",
    run(db, { userId, multId }) {
      const u = integrante(db, userId);
      const m = infoMult(multId);
      const activado = activarMult(u, m);
      if (activado) {
        anotar(u, `Multiplicador acreditado en Semana ${db.meta.semanaActual}: ${etiquetaMult(u, m)}.`);
      } else {
        u.multiplicadoresActivos = u.multiplicadoresActivos.filter((id) => id !== m.id);
        u.insignias = u.insignias.filter((i) => i !== etiquetaMult(u, m));
        anotar(u, `Multiplicador removido en Semana ${db.meta.semanaActual}: ${m.nombre}.`);
      }
      snapshot(u, db.meta.semanaActual);
      return listo(u, `Multiplicador ${m.nombre} ${activado ? "acreditado a" : "retirado de"} ${u.nombre}`);
    },
  },

  "anotacion.agregar": {
    rol: "maestro",
    run(db, { userId, detalle }) {
      const u = integrante(db, userId);
      const puntosRestados = PENALTY_CONFIG.puntosRestaDefault;
      const nota = texto(detalle, 300);
      u.anotaciones.push({
        id: "anot-" + crypto.randomUUID().slice(0, 8),
        fecha: hoy(),
        semana: db.meta.semanaActual,
        motivo: PENALTY_CONFIG.nombre,
        detalle: nota,
        puntosRestados,
      });
      const total = u.anotaciones.length;
      const roja = total >= PENALTY_CONFIG.limiteAlertaRoja;
      anotar(u, `${roja ? "🚨 ALERTA ROJA" : "⚠️ Resta de puntos"} (anotación ${total}/3 · -${puntosRestados} PP): ${nota || PENALTY_CONFIG.nombre}.`);
      snapshot(u, db.meta.semanaActual);
      return listo(u, `Anotación ${total}/3 registrada a ${u.nombre} (-${puntosRestados} PP)${roja ? " · ALERTA ROJA" : ""}`);
    },
  },

  "anotacion.quitar": {
    rol: "maestro",
    run(db, { userId, anotacionId }) {
      const u = integrante(db, userId);
      const idx = anotacionId
        ? u.anotaciones.findIndex((a) => a.id === anotacionId)
        : u.anotaciones.length - 1;
      if (idx < 0) throw new ErrorUsuario("Esa anotación ya no existe.", 404);
      const [quitada] = u.anotaciones.splice(idx, 1);
      anotar(u, `Anotación de incumplimiento removida (+${quitada.puntosRestados} PP restituidos). Total actual: ${u.anotaciones.length}/3.`);
      snapshot(u, db.meta.semanaActual);
      return listo(u, `Anotación retirada a ${u.nombre} (${u.anotaciones.length}/3)`);
    },
  },

  "progreso.reiniciar": {
    rol: "maestro",
    run(db, { userId }) {
      const objetivos =
        userId === "todos"
          ? db.usuarios.filter((u) => u.rolSistema !== "maestro")
          : [integrante(db, userId)];
      for (const u of objetivos) {
        u.horasCumplidas = 0;
        u.puntosExtraManual = 0;
        u.multiplicadoresActivos = [];
        u.anotaciones = [];
        u.puntosAcumuladosSemestre = 0;
        u.historialQuincenal = [];
        anotar(u, "Barra de rendimiento reiniciada a 0 PP (0 horas, 0 multiplicadores, 0 anotaciones).");
      }
      return {
        cambiados: objetivos.map((u) => u.id),
        resumen:
          userId === "todos"
            ? "Todas las barras reiniciadas a 0 PP"
            : `Barra de ${objetivos[0].nombre} reiniciada a 0 PP`,
      };
    },
  },

  "hsa.fijar": {
    rol: "maestro",
    run(db, { userId, hsa }) {
      const u = integrante(db, userId);
      u.hsa = entero(hsa, 1, 12, "El pacto de horas");
      u.horasSemanalesTexto = String(u.hsa);
      anotar(u, `Actualización de Pacto HSA: ${u.hsa} horas semanales (${u.hsa * 100} PP meta base).`);
      snapshot(u, db.meta.semanaActual);
      return listo(u, `Pacto de ${u.nombre}: ${u.hsa} HSA`);
    },
  },

  "creditos.avanzar": {
    rol: "maestro",
    run(db, { userId, ascender }) {
      const u = integrante(db, userId);
      const extra = 18;
      const antes = u.nivel;
      if (ascender) {
        if (u.nivel >= 4) throw new ErrorUsuario(`${u.nombre} ya está en el nivel más alto.`);
        const nuevo = u.nivel + 1;
        const minimos = Math.ceil((LEVELS_CONFIG[nuevo].minPct / 100) * CREDITOS_TOTALES);
        u.creditosAprobados = Math.min(CREDITOS_TOTALES, Math.max(u.creditosAprobados + extra, minimos));
        u.nivel = nuevo;
        u.semestre = Math.min(10, Math.max(u.semestre + 1, { 2: 4, 3: 7, 4: 10 }[nuevo]));
      } else {
        if (u.creditosAprobados >= CREDITOS_TOTALES) {
          throw new ErrorUsuario(`${u.nombre} ya completó los ${CREDITOS_TOTALES} créditos.`);
        }
        u.creditosAprobados = Math.min(CREDITOS_TOTALES, u.creditosAprobados + extra);
        u.semestre = Math.min(10, Math.max(1, Math.ceil((u.creditosAprobados / CREDITOS_TOTALES) * 10)));
        // Un ascenso decidido por el maestro no se pierde al sumar créditos.
        u.nivel = Math.max(antes, calcularNivelPorCreditos(u.creditosAprobados, CREDITOS_TOTALES));
      }
      u.porcentajeAvance = Math.min(100, Math.round((u.creditosAprobados / CREDITOS_TOTALES) * 100));
      u.porcentajeAvanceTexto = u.porcentajeAvance + "%";
      let resumen;
      if (u.nivel > antes) {
        const cfg = LEVELS_CONFIG[u.nivel];
        u.cargo = `${cfg.rol} · ${cfg.nombre}`;
        const insignia = `Ascenso a Nivel ${u.nivel}: ${cfg.rol}`;
        if (!u.insignias.includes(insignia)) u.insignias.push(insignia);
        anotar(u, `¡ASCENSO! De Nivel ${antes} a Nivel ${u.nivel} (${cfg.nombre} · ${cfg.rol}) con ${u.creditosAprobados}/${CREDITOS_TOTALES} créditos.`);
        resumen = `${u.nombre} ascendió a Nivel ${u.nivel} (${cfg.rol})`;
      } else {
        anotar(u, `Avance académico: ${u.creditosAprobados}/${CREDITOS_TOTALES} créditos · Semestre ${u.semestre}.`);
        resumen = `Avance de ${u.nombre}: ${u.creditosAprobados}/${CREDITOS_TOTALES} créditos`;
      }
      snapshot(u, db.meta.semanaActual);
      return listo(u, resumen);
    },
  },

  // El maestro registra entregables ya aprobados; el integrante los envía a revisión.
  "entregable.agregar": {
    rol: "cualquiera",
    run(db, { userId, titulo, horas, multId, insignia }, { actor }) {
      const esMaestro = actor.rol === "maestro";
      if (!esMaestro && userId !== actor.id) {
        throw new ErrorUsuario("Solo puedes registrar tus propios entregables.", 403);
      }
      const u = integrante(db, userId);
      if (!esMaestro && u.entregables.filter((e) => e.estado === "Pendiente").length >= 20) {
        throw new ErrorUsuario("Tienes 20 entregables pendientes. Espera a que los revisen.");
      }
      const m = multId ? infoMult(multId) : null;
      const ent = {
        id: "ent-" + crypto.randomUUID().slice(0, 8),
        semana: db.meta.semanaActual,
        titulo: texto(titulo, 200, { campo: "título del entregable", requerido: true }),
        tipo: m ? `Multiplicador N${m.nivelOrigen} (+${m.bono}%)` : `Entregable Nivel ${u.nivel}`,
        estado: "Pendiente",
        horas: una(numero(horas || 0, 0, 12, "Las horas")),
        multId: m ? m.id : null,
        insignia: texto(insignia, 80),
      };
      u.entregables.unshift(ent);
      if (esMaestro) {
        acreditarEntregable(db, u, ent);
        snapshot(u, db.meta.semanaActual);
        return listo(u, `Entregable registrado y aprobado para ${u.nombre}`);
      }
      anotar(u, `Entregable enviado a revisión: "${ent.titulo}".`);
      return listo(u, `${u.nombre} envió un entregable a revisión`);
    },
  },

  "entregable.revisar": {
    rol: "maestro",
    run(db, { userId, entregableId, aprobar }) {
      const u = integrante(db, userId);
      const ent = u.entregables.find((e) => e.id === entregableId);
      if (!ent) throw new ErrorUsuario("Ese entregable no existe.", 404);
      if (ent.estado !== "Pendiente") throw new ErrorUsuario("Ese entregable ya fue revisado.", 409);
      if (aprobar === true) {
        acreditarEntregable(db, u, ent);
        snapshot(u, db.meta.semanaActual);
      } else {
        ent.estado = "Rechazado";
        anotar(u, `Entregable no aprobado: "${ent.titulo}".`);
      }
      return listo(u, `Entregable de ${u.nombre} ${aprobar === true ? "aprobado" : "rechazado"}`);
    },
  },

  "semana.fijar": {
    rol: "maestro",
    run(db, { semana }) {
      const s = entero(semana, 1, 16, "La semana");
      db.meta.semanaActual = s;
      const est = db.usuarios.filter((u) => u.rolSistema !== "maestro");
      est.forEach((u) => snapshot(u, s));
      return { cambiados: est.map((u) => u.id), resumen: `Corte en Semana ${s} (meta ${99 + s}%)` };
    },
  },

  "usuario.crear": {
    rol: "maestro",
    run(db, args) {
      const nombre = texto(args.nombre, 120, { campo: "nombre", requerido: true });
      const username = nombreUsuario(args.username);
      const email = correo(args.email);
      verificarUnico(db, { username, email });
      if (args.rol === "maestro") {
        const u = nuevoAdministrador(db, { nombre, username, email });
        return listo(u, `Nuevo administrador: ${nombre}`, { nuevaClavePara: u.id });
      }
      const creditos = entero(args.creditosAprobados, 0, CREDITOS_TOTALES, "Los créditos");
      const hsa = entero(args.hsa, 1, 12, "El pacto de horas");
      const nivel = calcularNivelPorCreditos(creditos, CREDITOS_TOTALES);
      const cfg = LEVELS_CONFIG[nivel];
      const pct = Math.round((creditos / CREDITOS_TOTALES) * 100);
      const habilidades = texto(args.habilidades, 400) || "—";
      const u = {
        id: "usr-" + crypto.randomUUID().slice(0, 12),
        ordenHoja: Math.max(0, ...db.usuarios.map((x) => x.ordenHoja || 0)) + 1,
        username,
        nombre,
        email,
        correoCaracterizacion: email,
        rolSistema: "estudiante",
        cargo: `${cfg.rol} · ${cfg.nombre}`,
        carrera: texto(args.carrera, 120) || "Por registrar",
        linea: "Línea de Consultoría 2026-2",
        avatar: iniciales(nombre),
        nivel,
        semestre: Math.min(10, Math.max(1, Math.ceil((creditos / CREDITOS_TOTALES) * 10))),
        porcentajeAvance: pct,
        porcentajeAvanceTexto: pct + "%",
        creditosAprobados: creditos,
        creditosTotales: CREDITOS_TOTALES,
        materiasAltoImpacto: nivel === 1,
        detalleMaterias: habilidades,
        herramientasHabilidades: habilidades,
        horasSemanalesTexto: String(hsa),
        hsa,
        horasCumplidas: 0,
        puntosExtraManual: 0,
        multiplicadoresActivos: [],
        anotaciones: [],
        puntosAcumuladosSemestre: 0,
        insignias: [`Ingreso Nivel ${nivel} (${cfg.rol})`],
        entregables: [],
        historialQuincenal: [],
        bitacoraCrecimiento: [],
      };
      anotar(u, `Vinculación en Nivel ${nivel} (${cfg.nombre} · ${cfg.rol}) con pacto de ${hsa} HSA. Barra en 0 PP.`);
      db.usuarios.push(u);
      return listo(u, `Nuevo integrante: ${nombre} (Nivel ${nivel})`, { nuevaClavePara: u.id });
    },
  },

  "usuario.editar": {
    rol: "maestro",
    run(db, args) {
      const u = cuentaDe(db, args.userId);
      const nombre = texto(args.nombre, 120, { campo: "nombre", requerido: true });
      const username = nombreUsuario(args.username);
      const email = correo(args.email);
      verificarUnico(db, { username, email, excepto: u.id });
      Object.assign(u, { nombre, username, email, correoCaracterizacion: email, avatar: iniciales(nombre) });
      if (u.rolSistema === "maestro") return listo(u, `Datos de ${nombre} actualizados`);
      u.carrera = texto(args.carrera, 120) || "Por registrar";
      u.herramientasHabilidades = texto(args.habilidades, 400) || "—";
      corregirProgreso(db, u, args);
      return listo(u, `Datos de ${nombre} actualizados`);
    },
  },

  // No se puede deshacer. Para conservar el expediente está usuario.activar.
  "usuario.eliminar": {
    rol: "maestro",
    run(db, { userId }, { actor }) {
      const u = cuentaDe(db, userId);
      noPropia(u, actor, "No puedes eliminar tu propia cuenta.");
      return { cambiados: [], resumen: `Cuenta de ${u.nombre} eliminada`, eliminar: u.id };
    },
  },

  // Quita el registro. Los puntos que ya sumó se corrigen aparte.
  "entregable.eliminar": {
    rol: "maestro",
    run(db, { userId, entregableId }) {
      const u = integrante(db, userId);
      const idx = u.entregables.findIndex((e) => e.id === entregableId);
      if (idx < 0) throw new ErrorUsuario("Ese entregable no existe.", 404);
      const [ent] = u.entregables.splice(idx, 1);
      anotar(u, `Entregable eliminado: "${ent.titulo}".`);
      return listo(u, `Entregable de ${u.nombre} eliminado`);
    },
  },

  // `cuenta` lo aplica el almacén, porque las credenciales no viven en el expediente.
  "usuario.activar": {
    rol: "maestro",
    run(db, { userId, activo }, { actor }) {
      const u = cuentaDe(db, userId);
      if (activo !== true) noPropia(u, actor, "No puedes desactivar tu propia cuenta.");
      return listo(u, `Cuenta de ${u.nombre} ${activo === true ? "activada" : "desactivada"}`, {
        cuenta: { id: u.id, activo: activo === true },
      });
    },
  },

  "usuario.clave": {
    rol: "maestro",
    run(db, { userId }, { actor }) {
      const u = cuentaDe(db, userId);
      noPropia(u, actor, "Para tu propia cuenta usa «Cambiar contraseña».");
      return listo(u, `Nueva clave temporal para ${u.nombre}`, { nuevaClavePara: u.id });
    },
  },
};

export function nuevoAdministrador(db, { nombre, username, email }) {
  const u = normalizar({
    id: "usr-" + crypto.randomUUID().slice(0, 12),
    username,
    nombre,
    email,
    correoCaracterizacion: email,
    rolSistema: "maestro",
    cargo: "Administración",
    avatar: iniciales(nombre),
  });
  db.usuarios.push(u);
  return u;
}

// Corrección directa de nivel, créditos, puntos e insignias. Solo toca los campos que llegan.
function corregirProgreso(db, u, args) {
  const llega = (k) => args[k] !== undefined && args[k] !== null;
  const cambios = [];
  if (llega("creditosAprobados")) {
    const c = entero(args.creditosAprobados, 0, CREDITOS_TOTALES, "Los créditos");
    if (c !== u.creditosAprobados) {
      u.creditosAprobados = c;
      u.porcentajeAvance = Math.round((c / CREDITOS_TOTALES) * 100);
      u.porcentajeAvanceTexto = u.porcentajeAvance + "%";
      u.semestre = Math.min(10, Math.max(1, Math.ceil((c / CREDITOS_TOTALES) * 10)));
      cambios.push(`${c}/${CREDITOS_TOTALES} créditos`);
    }
  }
  if (llega("nivel")) {
    const n = entero(args.nivel, 1, 4, "El nivel");
    if (n !== u.nivel) {
      u.nivel = n;
      u.cargo = `${LEVELS_CONFIG[n].rol} · ${LEVELS_CONFIG[n].nombre}`;
      cambios.push(`Nivel ${n}`);
    }
  }
  if (llega("hsa")) {
    const h = entero(args.hsa, 1, 12, "El pacto de horas");
    if (h !== u.hsa) {
      u.hsa = h;
      u.horasSemanalesTexto = String(h);
      cambios.push(`pacto de ${h} horas`);
    }
  }
  if (llega("horasCumplidas")) {
    const h = una(numero(args.horasCumplidas, 0, 500, "Las horas"));
    if (h !== u.horasCumplidas) {
      u.horasCumplidas = h;
      cambios.push(`${h}h acreditadas`);
    }
  }
  if (llega("puntosExtraManual")) {
    const p = entero(args.puntosExtraManual, -5000, 5000, "Los puntos extra");
    if (p !== u.puntosExtraManual) {
      u.puntosExtraManual = p;
      cambios.push(`${p} PP extra`);
    }
  }
  if (llega("insignias")) {
    const lista = [...new Set(String(args.insignias).split("\n").map((i) => texto(i, 80)).filter(Boolean))].slice(0, 60);
    if (lista.join("\n") !== u.insignias.join("\n")) {
      u.insignias = lista;
      cambios.push("insignias");
    }
  }
  if (!cambios.length) return;
  anotar(u, `Corrección de la coordinación: ${cambios.join(", ")}.`);
  snapshot(u, db.meta.semanaActual);
}

function iniciales(nombre) {
  const p = nombre.split(/\s+/);
  return ((p[0]?.[0] || "P") + (p[1]?.[0] || p[0]?.[1] || "X")).toUpperCase();
}

function verificarUnico(db, { username, email, excepto }) {
  const otros = db.usuarios.filter((u) => u.id !== excepto);
  if (otros.some((u) => u.username.toLowerCase() === username)) {
    throw new ErrorUsuario(`El usuario "${username}" ya existe.`, 409);
  }
  if (otros.some((u) => (u.email || "").toLowerCase() === email)) {
    throw new ErrorUsuario(`El correo ${email} ya está registrado.`, 409);
  }
}

export function normalizar(u) {
  for (const k of ["horasCumplidas", "puntosExtraManual"]) if (typeof u[k] !== "number") u[k] = 0;
  for (const k of ["multiplicadoresActivos", "anotaciones", "insignias", "entregables", "historialQuincenal", "bitacoraCrecimiento"]) {
    if (!Array.isArray(u[k])) u[k] = [];
  }
  return u;
}

// ── Qué ve cada quien ──
// Tablero público: progreso sin correos, usuarios, motivos de anotaciones ni bitácoras.
export function vistaPublica(u) {
  return {
    id: u.id,
    ordenHoja: u.ordenHoja,
    rolSistema: u.rolSistema,
    nombre: u.nombre,
    avatar: u.avatar,
    cargo: u.cargo,
    carrera: u.carrera,
    nivel: u.nivel,
    semestre: u.semestre,
    porcentajeAvance: u.porcentajeAvance,
    porcentajeAvanceTexto: u.porcentajeAvanceTexto,
    hsa: u.hsa,
    horasSemanalesTexto: u.horasSemanalesTexto,
    horasCumplidas: u.horasCumplidas,
    puntosExtraManual: u.puntosExtraManual,
    multiplicadoresActivos: u.multiplicadoresActivos,
    herramientasHabilidades: u.herramientasHabilidades,
    insignias: u.insignias,
    anotaciones: u.anotaciones.map((a) => ({ puntosRestados: a.puntosRestados })),
  };
}
