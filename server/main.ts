// Entry point for the docs-preview server container.

import { ArchiveCache } from './cache'
import { createHandler } from './handler'
import { S3ArchiveStore, s3ClientFromEnv } from './store'

const cache = new ArchiveCache(new S3ArchiveStore(s3ClientFromEnv()), {
  dir: process.env.CACHE_DIR ?? '/tmp/docs-preview-cache',
  maxBytes: Number(process.env.CACHE_MAX_MB ?? 1024) * 1024 * 1024,
})
await cache.init()

const server = Bun.serve({
  port: Number(process.env.PORT ?? 8080),
  fetch: createHandler(cache),
})
console.log(`docs-preview listening on ${server.url}`)
