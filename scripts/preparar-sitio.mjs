// Copia a dist/ solo lo que debe ser público. data/, worker/ y scripts/ nunca se publican.
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";

process.chdir(new URL("..", import.meta.url).pathname);
rmSync("dist", { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
mkdirSync("dist");
for (const ruta of ["index.html", "404.html", "assets", "site", "manuales"]) {
  cpSync(ruta, `dist/${ruta}`, { recursive: true, filter: (f) => !f.endsWith(".DS_Store") });
}
// El documento oficial del sistema de puntos está en la raíz y el manual lo enlaza.
for (const pdf of readdirSync(".").filter((f) => /\.pdf$/i.test(f))) cpSync(pdf, `dist/${pdf.normalize("NFC")}`);
writeFileSync(
  "dist/_headers",
  `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Strict-Transport-Security: max-age=31536000
  Referrer-Policy: strict-origin-when-cross-origin
`
);
