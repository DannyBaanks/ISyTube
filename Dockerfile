FROM node:24-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg zip curl python3 ca-certificates \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json server.mjs ./
COPY lib ./lib
COPY public ./public

RUN mkdir -p /app/.data/downloads && chown -R node:node /app
USER node

ENV HOST=0.0.0.0
ENV PORT=8742
ENV DOWNLOAD_TTL_MIN=30

EXPOSE 8742

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["node", "server.mjs"]
