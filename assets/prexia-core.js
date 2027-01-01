/**
 * PREXIA POA 2026-2 · Reglas de evaluación (niveles, multiplicadores, liquidación PP).
 * Fuente única: la usan el navegador (para mostrar) y el servidor (para validar y guardar).
 * Basado en "Sistema de Evaluación Prexia: Puntos y Multiplicadores".
 */
(function (root) {
  const PENALTY_CONFIG = {
    id: "incumplimiento_entrega_encuentro",
    nombre: "Incumplimiento de fecha y hora de entrega o encuentro sin justa causa",
    puntosRestaDefault: 50,
    limiteAlertaRoja: 3
  };

  const LEVELS_CONFIG = {
    1: {
      nivel: 1,
      nombre: "Fundamentación",
      rol: "Operativo",
      rangoPct: "0% a 30%",
      minPct: 0,
      maxPct: 30,
      semestres: "Semestres 1 a 3",
      creditosRef: "0 a 52 créditos",
      motivacionPink: "Pertenencia y adaptación rítmica",
      descripcion: "Tareas operativas cortas y concretas; respeta la alta carga de Cálculo, Álgebra Lineal y Física.",
      proyectosTipicos: "Logística de eventos, recopilar cápsulas de conocimiento, gestión de redes sociales.",
      color: "#0f652e",
      badgeBg: "#dcfce7",
      multiplicadores: [
        {
          id: "n1_contenido",
          nombre: "Excelencia en Contenido",
          bono: 3,
          condicion: "Calendario de publicaciones cumplido al 100% sin retrasos (la meta base es 80% o más)."
        },
        {
          id: "n1_valor",
          nombre: "Generación de Valor",
          bono: 4,
          condicion: "Cada cápsula de conocimiento extra recopilada, editada y publicada (meta semestral de 4 o más)."
        },
        {
          id: "n1_cultura",
          nombre: "Cultura Consultor",
          bono: 2,
          condicion: "Participa en el diseño y la publicación de contenido sobre la cultura de un Consultor Prexia."
        }
      ]
    },
    2: {
      nivel: 2,
      nombre: "Transición",
      rol: "Gestor",
      rangoPct: "31% a 60%",
      minPct: 31,
      maxPct: 60,
      semestres: "Semestres 4 a 6",
      creditosRef: "53 a 104 créditos",
      motivacionPink: "Autonomía y coordinación de equipos",
      descripcion: "Liderazgo táctico, proactividad, marketing organizacional y logística de eventos internacionales.",
      proyectosTipicos: "Bienestar y comunidad (Proyecto 3), diseño y web, simulaciones de ventas.",
      color: "#0369a1",
      badgeBg: "#e0f2fe",
      multiplicadores: [
        {
          id: "n2_traccion",
          nombre: "Tracción Web y Redes",
          bono: 5,
          condicion: "Crecimiento de audiencia en redes de la línea del 15% o más."
        },
        {
          id: "n2_convocatoria",
          nombre: "Poder de Convocatoria",
          bono: 4,
          condicion: "Integraciones o eventos con participación del 70% o más de los integrantes."
        },
        {
          id: "n2_bienestar",
          nombre: "Celebración y Bienestar",
          bono: 2,
          condicion: "100% de cumpleaños celebrados y reconocimientos individuales entregados."
        }
      ]
    },
    3: {
      nivel: 3,
      nombre: "Profesionalización",
      rol: "Consultor Junior",
      rangoPct: "61% a 85%",
      minPct: 61,
      maxPct: 85,
      semestres: "Semestres 7 a 9",
      creditosRef: "105 a 147 créditos",
      motivacionPink: "Maestría técnica y rigor analítico",
      descripcion: "Más tareas técnicas que las horas pactadas; meta de +4% de productividad de la línea.",
      proyectosTipicos: "Consultoría a emprendimientos y MiPymes, diseño curricular, simulaciones con datos reales.",
      color: "#4338ca",
      badgeBg: "#e0e7ff",
      multiplicadores: [
        {
          id: "n3_analitica",
          nombre: "Efectividad Analítica",
          bono: 6,
          condicion: "100% de informes finales entregados con calidad profesional, superando expectativas del cliente."
        },
        {
          id: "n3_curricular",
          nombre: "Diseño Curricular",
          bono: 5,
          condicion: "Diseña la estructura del curso o casos de simulación con datos reales del sector."
        },
        {
          id: "n3_productividad",
          nombre: "Productividad Extra",
          bono: 4,
          condicion: "Ejecuta más tareas o vincula más emprendimientos de los pactados."
        }
      ]
    },
    4: {
      nivel: 4,
      nombre: "Cierre y Proyección",
      rol: "Líder",
      rangoPct: "Más de 85%",
      minPct: 86,
      maxPct: 100,
      semestres: "Semestre 10",
      creditosRef: "148 a 172 créditos",
      motivacionPink: "Propósito y legado institucional",
      descripcion: "Gerencia y mentoría; su aporte debe hacer eco en todas las líneas de Prexia.",
      proyectosTipicos: "Liderazgo de línea, vinculación de expertos externos, negociación de retribución.",
      color: "#1f1a3a",
      badgeBg: "#ede9fe",
      multiplicadores: [
        {
          id: "n4_impacto",
          nombre: "Impacto Económico",
          bono: 10,
          condicion: "Cierra negociaciones de retribución sobre utilidades con los emprendimientos y empresas asesoradas."
        },
        {
          id: "n4_relaciones",
          nombre: "Relaciones Públicas",
          bono: 8,
          condicion: "Vincula profesores o expertos externos para dictar el curso (meta de 6 o más sesiones externas)."
        },
        {
          id: "n4_curso",
          nombre: "Finalización de Curso",
          bono: 5,
          condicion: "80% o más de los participantes culminan el curso de consultoría."
        }
      ]
    }
  };

  function calcularNivelPorCreditos(creditosAprobados, creditosTotales = 172) {
    const pct = Math.round((creditosAprobados / creditosTotales) * 100);
    if (pct <= 30) return 1;
    if (pct <= 60) return 2;
    if (pct <= 85) return 3;
    return 4;
  }

  function obtenerMultiplicadorInfo(multId) {
    for (const lvl of [1, 2, 3, 4]) {
      const cfg = LEVELS_CONFIG[lvl];
      const found = cfg.multiplicadores.find((m) => m.id === multId);
      if (found) {
        return {
          ...found,
          nivelOrigen: lvl,
          rolOrigen: cfg.rol,
          nombreNivel: cfg.nombre
        };
      }
    }
    return null;
  }

  function obtenerTodosLosMultiplicadores() {
    const list = [];
    [1, 2, 3, 4].forEach((lvl) => {
      const cfg = LEVELS_CONFIG[lvl];
      cfg.multiplicadores.forEach((m) => {
        list.push({
          ...m,
          nivelOrigen: lvl,
          rolOrigen: cfg.rol,
          nombreNivel: cfg.nombre
        });
      });
    });
    return list;
  }

  function calcularLiquidacionUsuario(user, semanaEval) {
    const semana = Math.min(16, Math.max(1, parseInt(semanaEval || 1, 10)));
    const hsa = Math.max(1, parseInt(user.hsa || 4, 10));
    const basePP = hsa * 100; // Meta base semanal según pacto HSA
    const curvaPct = 100 + (semana - 1); // Sem 1 = 100%, Sem 16 = 115%
    const metaSemanaPP = Math.round(basePP * (curvaPct / 100));

    // La barra de rendimiento arranca desde 0 y avanza a medida que se suman puntos/hora y multiplicadores
    const horasCumplidas = typeof user.horasCumplidas === "number" ? Math.max(0, Number(user.horasCumplidas)) : 0;
    const puntosExtraManual = parseInt(user.puntosExtraManual || 0, 10) || 0;
    const puntosHoraPP = Math.max(0, Math.round(horasCumplidas * 100) + puntosExtraManual);

    const levelCfg = LEVELS_CONFIG[user.nivel] || LEVELS_CONFIG[1];
    let bonoPct = 0;
    const multDetalles = [];

    (user.multiplicadoresActivos || []).forEach((mId) => {
      const mInfo = obtenerMultiplicadorInfo(mId);
      if (mInfo) {
        bonoPct += mInfo.bono;
        multDetalles.push({
          ...mInfo,
          esOtroNivel: mInfo.nivelOrigen !== user.nivel
        });
      }
    });

    // El bono de multiplicadores suma sobre la base pactada (basePP) sin importar el nivel
    const bonoPP = Math.round(basePP * (bonoPct / 100));

    // Resta de puntos: Incumplimiento de fecha y hora de entrega o encuentro sin justa causa
    const anotaciones = Array.isArray(user.anotaciones) ? user.anotaciones : [];
    const numAnotaciones = anotaciones.length;
    const puntosRestadosPP = anotaciones.reduce(
      (acc, item) => acc + Math.max(0, parseInt(item.puntosRestados !== undefined ? item.puntosRestados : PENALTY_CONFIG.puntosRestaDefault, 10)),
      0
    );
    const enAlertaRoja = numAnotaciones >= PENALTY_CONFIG.limiteAlertaRoja; // Se pone en rojo al llevar 3 anotaciones

    const brutoPP = puntosHoraPP + bonoPP;
    const finalPP = Math.max(0, brutoPP - puntosRestadosPP);
    const cumplimientoPct = metaSemanaPP > 0 ? Math.max(0, Math.round((finalPP / metaSemanaPP) * 100)) : 0;
    const barraPct = Math.min(100, Math.max(0, cumplimientoPct));
    const superoMeta = finalPP >= metaSemanaPP && !enAlertaRoja;
    const brechaPP = Math.max(0, metaSemanaPP - finalPP);

    const avanceCarreraPct = typeof user.porcentajeAvance === "number"
      ? user.porcentajeAvance
      : Math.min(100, Math.round(((user.creditosAprobados || 0) / (user.creditosTotales || 172)) * 100));
    const avanceDisplay = user.porcentajeAvanceTexto || (avanceCarreraPct + "%");
    const horasDisplay = user.horasSemanalesTexto || String(hsa);
    const herramientas = user.herramientasHabilidades || user.detalleMaterias || "—";
    const correoHoja = user.correoCaracterizacion || user.email || "—";

    return {
      semana,
      hsa,
      horasCumplidas,
      puntosExtraManual,
      puntosHoraPP,
      basePP,
      curvaPct,
      metaSemanaPP,
      bonoPct,
      bonoPP,
      brutoPP,
      anotaciones,
      numAnotaciones,
      puntosRestadosPP,
      enAlertaRoja,
      finalPP,
      cumplimientoPct,
      barraPct,
      superoMeta,
      brechaPP,
      avanceCarreraPct,
      avanceDisplay,
      horasDisplay,
      herramientas,
      correoHoja,
      levelCfg,
      multDetalles
    };
  }

  root.PrexiaCore = {
    LEVELS_CONFIG,
    PENALTY_CONFIG,
    calcularNivelPorCreditos,
    obtenerMultiplicadorInfo,
    obtenerTodosLosMultiplicadores,
    calcularLiquidacionUsuario
  };
})(globalThis);
