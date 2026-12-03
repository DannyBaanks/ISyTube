<div align="center">

<img src="docs/assets/hero.png" alt="ISyTube — Descargador de playlists de YouTube en M4A" width="100%">

<h1>ISyTube</h1>

<p>
  <strong>Descargador de playlists de YouTube en M4A con estética ISyMusic, portada 1:1, metadatos incrustados y OAuth2 PKCE opcional.</strong><br>
  <sub>PWA instalable en GitHub Pages + backend Node.js 24 sin dependencias npm desplegado 24/7 en Render.</sub>
</p>

<p>
  <a href="https://dannybaanks.github.io/ISyTube/"><img src="https://img.shields.io/badge/PWA-Live_on_GitHub_Pages-ff5e3a?style=flat-square" alt="PWA Live"></a>
  <a href="https://isytube-api.onrender.com/api/health"><img src="https://img.shields.io/badge/API-Render_Docker-5dd39e?style=flat-square" alt="Render API"></a>
  <img src="https://img.shields.io/badge/Node.js-24_ESM_(0_deps)-f5b841?style=flat-square" alt="Node.js 24">
  <img src="https://img.shields.io/badge/Output-M4A_AAC_%2B_Cover_1%3A1-9c4dff?style=flat-square" alt="Output M4A">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-aba4b5?style=flat-square" alt="MIT License"></a>
</p>

<p>
  <a href="https://dannybaanks.github.io/ISyTube/"><strong>Abrir ISyTube</strong></a>
  &middot;
  <a href="#pilares">Pilares</a>
  &middot;
  <a href="#galeria">Galería</a>
  &middot;
  <a href="#inicio-rapido">Inicio rápido</a>
  &middot;
  <a href="#arquitectura">Arquitectura</a>
  &middot;
  <a href="GUIA.md">Guía completa</a>
</p>

</div>

---

<a id="pilares"></a>
<table>
  <tr>
    <td width="33.3%" valign="top">
      <p><code>01</code></p>
      <h3>Cero instalación para usar</h3>
      <p>Abre <a href="https://dannybaanks.github.io/ISyTube/">dannybaanks.github.io/ISyTube</a> en iPhone (Safari) o escritorio, instálala como PWA, pega cualquier playlist pública o no listada y descarga directo en <code>.m4a</code> o <code>.zip</code>.</p>
    </td>
    <td width="33.3%" valign="top">
      <p><code>02</code></p>
      <h3>Listo para ISyMusic</h3>
      <p>Cada pista sale en <code>M4A</code> (<code>bestaudio</code>), con nombres normalizados, filtro <strong>Solo música</strong>, carátula recortada a formato cuadrado <code>1:1</code>, metadatos incrustados y progreso en tiempo real vía SSE.</p>
    </td>
    <td width="33.3%" valign="top">
      <p><code>03</code></p>
      <h3>Playlists privadas opcionales</h3>
      <p>Sin cuenta funciona de inmediato para enlaces públicos. Si además quieres bajar tus listas privadas, <em>Me gusta (YouTube Music)</em> o <em>Videos que me gustan</em>, conecta Google OAuth2 PKCE desde la pestaña <strong>Cuenta</strong>.</p>
    </td>
  </tr>
</table>

---

<a id="galeria"></a>
## Galería

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screen-youtube.png" alt="Vista principal de ISyTube" width="100%">
      <br><strong>Cámara de descarga</strong>
      <br><sub>Estado inicial con estética editorial ISyMusic y pegado rápido de playlists.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screen-playlist.png" alt="Playlist cargada y selección por lotes" width="100%">
      <br><strong>Selección por lotes y dock flotante</strong>
      <br><sub>Filtro Solo música, estado de pistas ya descargadas y descarga en lote.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screen-downloads.png" alt="Pestaña Descargas con archivos M4A" width="100%">
      <br><strong>Biblioteca de descargas</strong>
      <br><sub>Archivos M4A listos para guardar en Archivos e importar en ISyMusic.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screen-account.png" alt="Pestaña Cuenta con Google OAuth2 PKCE opcional" width="100%">
      <br><strong>Cuenta (OAuth2 PKCE opcional)</strong>
      <br><sub>Importación de <code>client_secret_*.json</code> o captura manual de credenciales.</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>Capturas directas a <code>@2x</code> de la PWA real con Playwright + Google Chrome; las vistas de playlist y descargas usan datos de demostración locales para mostrar el estado poblado.</sub></p>

---

<a id="inicio-rapido"></a>
## Inicio rápido

### Usar la PWA en vivo (sin instalar nada)

1. Abre **[https://dannybaanks.github.io/ISyTube/](https://dannybaanks.github.io/ISyTube/)** en Safari (iPhone) o navegador de escritorio.
2. *(Opcional en iPhone)* Pulsa **Compartir → Añadir a pantalla de inicio** para instalarla como app independiente.
3. Pega una playlist de YouTube o YouTube Music, selecciona las canciones y pulsa **Descargar**.

### Correr tu propia instancia local (Node.js 24, 0 dependencias)

```bash
git clone https://github.com/DannyBaanks/ISyTube.git
cd ISyTube
node server.mjs
```

Abre `http://127.0.0.1:8742`. Requisitos del sistema: `node >= 20`, `yt-dlp`, `ffmpeg` y `zip`.

### Variables de entorno del servidor

| Variable | Por defecto | Descripción |
|---|---|---|
| `HOST` | `127.0.0.1` *(o `0.0.0.0` si `PORT` está definido)* | Interfaz de escucha HTTP. |
| `PORT` | `8742` | Puerto HTTP del servidor. |
| `ALLOW_ORIGIN` | `https://dannybaanks.github.io`, `localhost`, `*.ts.net` | Orígenes CORS adicionales separados por coma. |
| `DOWNLOAD_TTL_MIN` | `30` | Minutos antes de limpiar automáticamente `.m4a` viejos (`0` desactiva). |
| `MAX_ACTIVE_JOBS` | `3` | Máximo de trabajos de descarga simultáneos. |
| `MAX_BATCH_TRACKS` | `60` | Máximo de pistas permitidas por lote. |
| `YTDLP_COOKIES_B64` | *(vacío)* | Contenido base64 opcional de `cookies.txt` para mitigar anti-bot en nube. |

---

<a id="arquitectura"></a>
<details open>
<summary><strong>Arquitectura y mapa de archivos</strong></summary>

<br>
<p align="center">
  <img src="docs/assets/architecture.png" alt="Arquitectura de ISyTube" width="100%">
</p>

| Ruta | Rol |
|---|---|
| `server.mjs` | Servidor HTTP/SSE en Node.js 24 ESM (0 dependencias): resolución de playlists, cola `yt-dlp`/`ffmpeg`/`zip`, OAuth2 PKCE, CORS y limpieza TTL. |
| `public/index.html` | Estructura semántica de la PWA (pestañas YouTube, Descargas y Cuenta). |
| `public/app.css` | Sistema visual editorial ISyMusic (`#0b0a0f`, acento coral `#ff5e3a`, rail escritorio + barra inferior móvil con safe areas). |
| `public/app.js` | Estado cliente, selección por lotes, cliente SSE de progreso, manejo de descargas y flujo OAuth. |
| `public/config.js` | Define `DEFAULT_API_BASE` (`https://isytube-api.onrender.com`) para despliegues estáticos en GitHub Pages. |
| `public/sw.js` | Service Worker que cachea únicamente el shell estático (nunca intercepta `/api/*`). |
| `Dockerfile` / `render.yaml` | Imagen `node:24-slim` (usuario `node` non-root) con `yt-dlp`, `ffmpeg`, `zip` y Blueprint listo para Render. |
| `.github/workflows/pages.yml` | Despliegue automático de `public/` a GitHub Pages en cada push a `main`. |

</details>

<details>
<summary><strong>Despliegue 24/7 en la nube (Render / Docker)</strong></summary>

<br>

1. En Render: **New → Blueprint** → selecciona `DannyBaanks/ISyTube` → **Apply** (usa `render.yaml` y `Dockerfile`).
2. O con Docker en cualquier VPS:
   ```bash
   docker build -t isytube .
   docker run -d --name isytube -p 8742:8742 -e DOWNLOAD_TTL_MIN=30 isytube
   ```
3. Si deseas apuntar tu fork de GitHub Pages a tu propia URL, edita `DEFAULT_API_BASE` en `public/config.js`.

</details>

<details>
<summary><strong>Configurar Google OAuth2 PKCE (opcional, para playlists privadas)</strong></summary>

<br>

1. En Google Cloud Console habilita **YouTube Data API v3**.
2. Crea un cliente **OAuth 2.0** de tipo **Aplicación web**.
3. En **URI de redirección autorizados** agrega el URI mostrado en la pestaña **Cuenta** (ej. `https://isytube-api.onrender.com/api/oauth/callback` o `http://127.0.0.1:8742/api/oauth/callback`).
4. En la pestaña **Cuenta** de ISyTube importa `client_secret_*.json` (o ingresa Client ID/Secret) y pulsa **Conectar con Google**.

Los tokens se guardan localmente en `.data/oauth.json` (permisos `0600`, ignorado por Git).

</details>

<details>
<summary><strong>Matriz de verificación y evidencia</strong></summary>

<br>

| Capacidad | Estado | Evidencia |
|---|---|---|
| Sintaxis JS/ESM (`server.mjs`, `public/app.js`, `public/config.js`, `public/sw.js`) | `DEMONSTRATED` | `node --check` exitoso (exit 0) en todos los módulos. |
| Despliegue PWA en GitHub Pages | `DEMONSTRATED` | `https://dannybaanks.github.io/ISyTube/` verificado `HTTP 200` tras GitHub Actions. |
| Despliegue Docker en Render + CORS | `DEMONSTRATED` | `https://isytube-api.onrender.com/api/health` verificado `HTTP/2 200` con `access-control-allow-origin: https://dannybaanks.github.io`, `yt-dlp` y `ffmpeg` presentes. |
| Descarga masiva en plan gratuito de Render bajo anti-bot estricto de YouTube | `NOT_DEMONSTRATED` | IPs de datacenter pueden requerir `YTDLP_COOKIES_B64`; ejecución local/residencial no tiene esa restricción. |

</details>

<details>
<summary><strong>Solución de problemas</strong></summary>

<br>

| Síntoma | Causa probable | Solución |
|---|---|---|
| La primera petición tarda 30–50 s en Render | El plan gratuito suspende la instancia tras 15 min de inactividad. | Esperar a que despierte el contenedor; las peticiones siguientes responden al instante. |
| Error `Sign in to confirm you're not a bot` en la nube | YouTube bloquea descargas anónimas desde algunas IPs de datacenter. | Configurar `YTDLP_COOKIES_B64` en el panel de Render o ejecutar `node server.mjs` en local. |
| `EADDRINUSE` al iniciar en local | El puerto `8742` está ocupado por otro proceso. | Ejecutar con otro puerto: `PORT=8743 node server.mjs`. |
| Error `redirect_uri_mismatch` en Google OAuth | El URI de callback no coincide exactamente en Google Cloud Console. | Copiar literalmente el URI mostrado en la pestaña **Cuenta** y pegarlo en Google Cloud Console. |

</details>

---

## Seguridad y alcance

- El proyecto es de uso personal para respaldar playlists y escucharlas offline (por ejemplo en ISyMusic). Respeta siempre los derechos de autor y términos aplicables.
- El servidor corre en Docker como usuario sin privilegios (`node`), restringe CORS a orígenes explícitos y nunca versiona `.data/` ni credenciales.
- Licencia: [MIT](LICENSE). Avisos de herramientas de terceros: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<div align="center">
  <br>
  <sub>
    <a href="https://dannybaanks.github.io/ISyTube/">ISyTube PWA</a>
    &middot;
    <a href="https://github.com/DannyBaanks/ISyTube">Repositorio</a>
    &middot;
    <a href="GUIA.md">Guía de uso</a>
    &middot;
    <a href="LICENSE">MIT License</a>
  </sub>
</div>
