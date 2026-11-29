FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY server/*.ts ./server/
RUN rm -f server/*.test.ts
USER bun
ENV PORT=8080 CACHE_DIR=/tmp/docs-preview-cache CACHE_MAX_MB=1024
EXPOSE 8080
CMD ["bun", "server/main.ts"]
