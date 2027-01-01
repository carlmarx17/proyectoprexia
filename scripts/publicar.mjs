// Publica el sistema en Cloudflare y, la primera vez, crea las claves de todas las cuentas.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import "./token.mjs";

const wrangler = (...args) => spawnSync("npx", ["wrangler", ...args], { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });

if (/not authenticated/i.test(wrangler("whoami").stdout)) {
  console.error("Primero inicia sesión en Cloudflare:\n\n  npx wrangler login\n");
  process.exit(1);
}
const deploy = wrangler("deploy", "--secrets-file", ".dev.vars");
process.stdout.write(deploy.stdout);
if (deploy.status !== 0) process.exit(deploy.status ?? 1);

const url = deploy.stdout.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
if (!url) {
  console.log("Publicado. Crea las claves con: npm run claves -- https://TU-DIRECCION");
  process.exit(0);
}
// La copia de GitHub Pages redirige aquí.
const cliente = "assets/prexia-db.js";
const antes = readFileSync(cliente, "utf8");
const despues = antes.replace(/const URL_SISTEMA = ".*?";/, `const URL_SISTEMA = "${url}";`);
if (despues !== antes) writeFileSync(cliente, despues);

// El dominio nuevo puede tardar unos segundos en responder.
for (let i = 0; i < 30; i++) {
  if ((await fetch(`${url}/api/estado`).catch(() => null))?.ok) break;
  await new Promise((r) => setTimeout(r, 2000));
}
const claves = spawnSync("node", ["scripts/crear-claves.mjs", url], { stdio: "inherit" });
console.log(`\nSistema en línea: ${url}`);
process.exit(claves.status ?? 1);
