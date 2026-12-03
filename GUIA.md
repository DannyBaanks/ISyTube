# ISyTube — Guía de uso

PWA limpia con la estética de **ISyMusic** y servidor Node.js sin dependencias para descargar playlists de YouTube en **M4A** (con portada 1:1 y metadatos incrustados), listas para importar en ISyMusic.

- **URL pública (GitHub Pages):** https://dannybaanks.github.io/ISyTube/

## Requisitos en tu PC
- `node` ≥ 20
- `yt-dlp`, `ffmpeg`, `zip`

## 1. Arrancar el servidor en tu PC

```bash
node server.mjs
```

Escucha en `http://127.0.0.1:8742` (cámbialo con `PORT=8743 node server.mjs`).
El servidor ya incluye CORS para `https://dannybaanks.github.io`, `localhost`/`127.0.0.1` y dominios `*.ts.net` (o un origen extra con `ALLOW_ORIGIN=...`).

## 2. Usar en tu iPhone (con GitHub Pages o directo por Tailscale)

Expón tu servidor por HTTPS con Tailscale:

```bash
tailscale serve --bg --https=8742 127.0.0.1:8742
```

Luego elige cualquiera de las dos formas en Safari (iPhone):
- **Vía GitHub Pages**: abre `https://dannybaanks.github.io/ISyTube/` → **Compartir → Añadir a pantalla de inicio** → en la pestaña **Cuenta**, pega tu URL `https://<tu-pc>.<tu-tailnet>.ts.net:8742` y pulsa **Guardar servidor**.
- **Directo desde Tailscale**: abre `https://<tu-pc>.<tu-tailnet>.ts.net:8742` → **Compartir → Añadir a pantalla de inicio** (no requiere configurar servidor).

## 3. Playlists privadas / Me gusta (Google OAuth opcional)

No necesitas cuenta para playlists públicas o no listadas. Si también quieres bajar tus playlists privadas, *Me gusta (YouTube Music)* o *Videos que me gustan*:

1. En [Google Cloud Console](https://console.cloud.google.com/apis/credentials), activa **YouTube Data API v3**.
2. Crea un cliente **OAuth 2.0** de tipo **Aplicación web**.
3. En **URI de redirección autorizados**, agrega exactamente la URL que muestra la pestaña **Cuenta** de ISyTube (por ejemplo `http://127.0.0.1:8742/api/oauth/callback` o `https://<tu-pc>.ts.net:8742/api/oauth/callback`).
4. En la pestaña **Cuenta**, importa `client_secret_*.json` (o pega Client ID/Secret) y pulsa **Conectar con Google**.

## 4. Desplegar el backend 24/7 en la nube (modo público sin descargar el repo)

El repo ya incluye `Dockerfile` y `render.yaml` con limpieza automática de archivos cada 30 min (`DOWNLOAD_TTL_MIN=30`) y límite de concurrencia (`MAX_ACTIVE_JOBS=3`).

### En Render (gratis, 2 clics)
1. Entra a [dashboard.render.com](https://dashboard.render.com) → **New → Blueprint** → selecciona `DannyBaanks/ISyTube`.
2. Render detecta `render.yaml`, construye el `Dockerfile` (Node 24 + `yt-dlp` + `ffmpeg` + `zip`) y te da una URL HTTPS (ej. `https://isytube-api.onrender.com`).
3. Pon esa URL en `public/config.js` (`export const DEFAULT_API_BASE = 'https://isytube-api.onrender.com';`) y haz `git push`. Desde ese momento cualquier persona que abra `https://dannybaanks.github.io/ISyTube/` podrá descargar directo sin instalar ni configurar nada.

### Si YouTube muestra anti-bot en IP de datacenter
Exporta `cookies.txt` de una cuenta secundaria de YouTube en base64 (`base64 -w0 cookies.txt`) y agrégalo como variable de entorno `YTDLP_COOKIES_B64` en Render / Railway / Fly.io. El servidor la detecta automáticamente.

