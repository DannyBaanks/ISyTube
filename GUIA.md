# ISyTube — Guía de uso

PWA limpia con la estética de **ISyMusic** y servidor Node.js sin dependencias para descargar playlists de YouTube en **M4A** (con portada 1:1 y metadatos incrustados), listas para importar en ISyMusic.

- **PWA pública (GitHub Pages):** https://dannybaanks.github.io/ISyTube/
- **Backend público (Render):** https://isytube-api.onrender.com

## 1. Uso inmediato (sin instalar nada)

1. Abre `https://dannybaanks.github.io/ISyTube/` en Safari (iPhone) o navegador de escritorio.
2. En iPhone, pulsa **Compartir → Añadir a pantalla de inicio** para instalarla como PWA.
3. Pega el enlace de cualquier playlist pública o no listada, elige las canciones y pulsa **Descargar**.

## 2. Correr tu propio servidor en local

Requisitos en tu máquina: `node >= 20`, `yt-dlp`, `ffmpeg` y `zip`.

```bash
git clone https://github.com/DannyBaanks/ISyTube.git
cd ISyTube
node server.mjs
```

Escucha en `http://127.0.0.1:8742` (cámbialo con `PORT=8743 node server.mjs`).
Si quieres exponer tu servidor local a tu iPhone por HTTPS usando Tailscale:

```bash
tailscale serve --bg --https=8742 127.0.0.1:8742
```

## 3. Playlists privadas / Me gusta (Google OAuth opcional)

No necesitas cuenta para playlists públicas o no listadas. Si también quieres bajar tus playlists privadas, *Me gusta (YouTube Music)* o *Videos que me gustan*:

1. En Google Cloud Console activa **YouTube Data API v3**.
2. Crea un cliente **OAuth 2.0** de tipo **Aplicación web**.
3. En **URI de redirección autorizados** agrega exactamente el URI mostrado en la pestaña **Cuenta** (por ejemplo `https://isytube-api.onrender.com/api/oauth/callback` o `http://127.0.0.1:8742/api/oauth/callback`).
4. En la pestaña **Cuenta** importa `client_secret_*.json` (o pega Client ID/Secret) y pulsa **Conectar con Google**.

Las credenciales y el `refresh_token` se guardan únicamente en `.data/oauth.json` (ignorado por Git, permisos `0600`).

## 4. Desplegar el backend 24/7 en tu propia nube

El repositorio incluye `Dockerfile` y `render.yaml` con limpieza automática cada 30 min (`DOWNLOAD_TTL_MIN=30`) y límite de concurrencia (`MAX_ACTIVE_JOBS=3`).

1. En Render: **New → Blueprint** → selecciona `DannyBaanks/ISyTube` → **Apply**.
2. Si YouTube muestra verificación anti-bot en una IP de datacenter, exporta `cookies.txt` de una cuenta secundaria en base64 (`base64 -w0 cookies.txt`) y agrégalo como variable de entorno `YTDLP_COOKIES_B64`.
