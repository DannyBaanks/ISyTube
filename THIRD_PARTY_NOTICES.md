# Third-Party Notices

ISyTube does not bundle npm runtime dependencies. Its backend delegates media resolution, transcoding, metadata embedding, and archive packaging to external system tools installed in the runtime environment or Docker image:

| Component | Role | License | Upstream |
|---|---|---|---|
| Node.js | JavaScript runtime (`node:24-slim`) | MIT | https://nodejs.org |
| yt-dlp | YouTube playlist/metadata resolution and audio download | The Unlicense | https://github.com/yt-dlp/yt-dlp |
| FFmpeg | M4A audio extraction, square 1:1 thumbnail crop, and tag embedding | LGPL / GPL (per distribution build) | https://ffmpeg.org |
| Info-ZIP (`zip`) | Uncompressed (`-0`) batch ZIP packaging | Info-ZIP License | https://infozip.sourceforge.net |

Each external tool remains governed by its own upstream license.
