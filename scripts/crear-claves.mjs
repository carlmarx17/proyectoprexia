// Crea claves y las guarda en credenciales-*.txt (fuera de Git).
//   npm run claves                                 cuentas sin clave, en local
//   npm run claves -- https://...                  cuentas sin clave, en el sitio publicado
//   npm run claves -- https://... admin CORREO     crea un administrador, o le da una clave nueva
//   npm run claves -- https://... admin maestro    también sirve con el usuario
import { appendFileSync, chmodSync } from "node:fs";
import { token } from "./token.mjs";

const [destino = "http://localhost:8787", modo = "inicial", usuario] = process.argv.slice(2);
const base = new URL(destino);
const res = await fetch(new URL("/api/instalar", base), {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: token(), modo, usuario }),
});
const r = await res.json();
if (!r.ok) {
  console.error(`No se pudo: ${r.error}`);
  process.exit(1);
}
if (!r.credenciales.length) {
  console.log("Todas las cuentas ya tienen clave. Para cambiar una, usa «Clave temporal» en el panel maestro.");
} else {
  const archivo = `credenciales-${modo === "admin" ? "admin-" : ""}${base.hostname}.txt`;
  const filas = r.credenciales.map((c) => `${c.usuario.padEnd(16)} ${c.clave}   ${c.nombre}${c.rol === "maestro" ? " (ADMINISTRADOR)" : ""}${c.correo ? ` · ${c.correo}` : ""}`);
  appendFileSync(archivo, `# ${base.origin} · ${new Date().toLocaleString("es-CO")} · ${modo === "admin" ? "clave definitiva" : "claves temporales"}\n${filas.join("\n")}\n\n`, { mode: 0o600 });
  chmodSync(archivo, 0o600);
  console.log(`${filas.length} clave(s) guardadas en ${archivo}. Entrégalas en privado y borra el archivo.`);
}
