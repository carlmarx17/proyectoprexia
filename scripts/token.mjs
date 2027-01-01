// SETUP_TOKEN: secreto que autoriza crear las claves iniciales. Vive solo en .dev.vars (fuera de Git).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

process.chdir(new URL("..", import.meta.url).pathname);
export function token() {
  if (!existsSync(".dev.vars")) {
    writeFileSync(".dev.vars", `SETUP_TOKEN=${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  }
  const valor = readFileSync(".dev.vars", "utf8").match(/^SETUP_TOKEN=(\w+)$/m)?.[1];
  if (!valor) throw new Error("Falta SETUP_TOKEN en .dev.vars");
  return valor;
}
token();
