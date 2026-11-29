# Build context is this directory (server/), e.g.
#   docker build server
FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY *.ts ./
RUN rm -f *.test.ts
USER bun
ENV PORT=8080 CACHE_DIR=/tmp/docs-preview-cache CACHE_MAX_MB=1024
EXPOSE 8080
CMD ["bun", "main.ts"]
