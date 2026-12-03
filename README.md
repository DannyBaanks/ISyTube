# ISyTube

PWA limpia con la estética editorial / cámara acústica de **ISyMusic** y servidor Node.js sin dependencias para descargar playlists de YouTube en **M4A** (con portada recortada 1:1 y metadatos incrustados), listas para importar en ISyMusic.

- **PWA en GitHub Pages:** https://dannybaanks.github.io/ISyTube/
- **Guía completa:** [GUIA.md](GUIA.md)

## Inicio rápido

```bash
node server.mjs
```

Abre `http://127.0.0.1:8742` en local, o expón el servidor por Tailscale HTTPS (`tailscale serve --bg --https=8742 127.0.0.1:8742`) y conéctalo desde la pestaña **Cuenta** de https://dannybaanks.github.io/ISyTube/.

## Qué incluye
- Descarga de playlists públicas, no listadas, videos individuales o búsquedas vía `yt-dlp` + `ffmpeg`.
- Filtro **Solo música**, selección por lotes, progreso en tiempo real (SSE) y descarga en **`.zip`** o **`.m4a`** individuales.
- **Google OAuth2 PKCE opcional** (YouTube Data API v3) para cargar tus playlists privadas, *Me gusta (YouTube Music)* y *Videos que me gustan*.
- Cero dependencias npm (`node >= 20`).
