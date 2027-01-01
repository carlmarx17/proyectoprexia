/** Contraseñas, sesiones y cookies. */
import { scrypt, timingSafeEqual } from "node:crypto";

export const COOKIE = "prexia_sesion";
export const SESION_SEGUNDOS = 7 * 24 * 60 * 60;
export const CLAVE_MINIMA = 10;

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

function derivar(clave, sal) {
  return new Promise((resolve, reject) =>
    scrypt(clave.normalize("NFKC"), sal, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)))
  );
}

export async function crearHash(clave) {
  const sal = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `scrypt$${SCRYPT.N}$${sal}$${hex(await derivar(clave, sal))}`;
}

// Con `guardado` nulo hace el mismo trabajo, para no revelar si el usuario existe.
export async function verificarClave(clave, guardado) {
  const [, , sal, esperado] = (guardado || `x$x$${"0".repeat(32)}$${"0".repeat(64)}`).split("$");
  const calculado = await derivar(clave, sal);
  const igual = timingSafeEqual(calculado, Uint8Array.from(esperado.match(/../g), (h) => parseInt(h, 16)));
  return Boolean(guardado) && igual;
}

export async function sha256(valor) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(valor))));
}

export async function iguales(a, b) {
  return (await sha256(String(a))) === (await sha256(String(b)));
}

export function tokenAleatorio() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

// Sin caracteres que se confunden al copiar a mano (0/O, 1/l/I).
function azar(largo) {
  const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let out = "";
  while (out.length < largo) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 256 - (256 % abc.length)) out += abc[b % abc.length];
  }
  return out;
}

export const claveTemporal = () => `${azar(5)}-${azar(5)}-${azar(4)}`;

// Para administradores: 24 caracteres al azar más símbolos.
export const claveFuerte = () => `${azar(6)}#${azar(6)}-${azar(6)}+${azar(6)}`;

export function leerCookie(request) {
  for (const parte of (request.headers.get("Cookie") || "").split(";")) {
    const [k, v] = parte.trim().split("=");
    if (k === COOKIE && /^[0-9a-f]{64}$/.test(v || "")) return v;
  }
  return null;
}

export function cookieSesion(token, segura) {
  const edad = token ? SESION_SEGUNDOS : 0;
  return `${COOKIE}=${token || ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${edad}${segura ? "; Secure" : ""}`;
}
