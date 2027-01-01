# PREXIA

Portal del semillero y plataforma POA: cuentas con contraseña, roles y datos en tiempo real.

- **Servidor:** Cloudflare Worker + Durable Object con SQLite (`worker/`).
- **Reglas de puntos:** `assets/prexia-core.js`, compartidas por el servidor y el navegador.
- **Datos iniciales:** `data/prexia-users-db.json`. Solo se leen la primera vez; después manda la base del servidor.

## Uso

```bash
npm install
npm run dev        # http://localhost:8787
npm run claves     # en otra terminal: claves temporales para la base local
npm test
```

## Publicar

```bash
npx wrangler login   # una sola vez
npm run publicar
```

La primera publicación crea una clave temporal por cuenta en `credenciales-*.txt`, que no entra a Git.
Cada persona debe cambiarla al entrar.

Si se pierde la clave del maestro: `npm run claves -- https://DIRECCION maestro`

## Manuales

- [Manual de usuario](site/pages/manual-usuario.html), para integrantes.
- [Manual de administrador](site/pages/manual-admin.html), para la coordinación.

## Roles

| | Público | Integrante | Maestro |
|---|---|---|---|
| Ver tablero de progreso | ✓ | ✓ | ✓ |
| Ver expediente completo | | el propio | todos |
| Entregables | | envía a revisión | aprueba o rechaza |
| Horas, multiplicadores, anotaciones, semana, cuentas | | | ✓ |
