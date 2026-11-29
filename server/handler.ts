// HTTP routing for docs-preview: /<subdir>/pr-<N>/<path>

import type { ArchivedFile } from './archive'
import { ArchiveTooLargeError, type ArchiveCache } from './cache'

const ROUTE = /^\/([a-z0-9][a-z0-9._-]*)\/(pr-[0-9]+)(\/.*)?$/

const BASE_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
}

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...headers },
  })
}

export function archiveKey(subdir: string, pr: string): string {
  return `${subdir}/${pr}.sqlite`
}

export function createHandler(cache: ArchiveCache) {
  return async function handle(request: Request): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return text(405, 'Method not allowed', { Allow: 'GET, HEAD' })
    }
    const url = new URL(request.url)
    if (url.pathname === '/robots.txt') {
      return text(200, 'User-agent: *\nDisallow: /\n')
    }
    let pathname: string
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      return text(400, 'Bad request')
    }
    const match = ROUTE.exec(pathname)
    if (!match) return text(404, 'Not found')
    const [, subdir, pr, rest] = match
    if (rest === undefined) {
      return new Response(null, {
        status: 308,
        headers: { ...BASE_HEADERS, Location: `/${subdir}/${pr}/${url.search}` },
      })
    }

    let archive
    try {
      archive = await cache.get(archiveKey(subdir, pr))
    } catch (error) {
      if (error instanceof ArchiveTooLargeError) return text(413, 'Preview is too large to serve')
      console.error(error)
      return text(502, 'Could not load preview')
    }
    if (!archive) return text(404, `No preview for ${subdir} ${pr}`)

    const path = rest.slice(1)
    let file = archive.get(path === '' || path.endsWith('/') ? `${path}index.html` : path)
    if (!file && path !== '' && !path.endsWith('/') && archive.get(`${path}/index.html`)) {
      return new Response(null, {
        status: 308,
        headers: { ...BASE_HEADERS, Location: `/${subdir}/${pr}/${path}/${url.search}` },
      })
    }
    if (!file) {
      file = archive.get('404.html')
      if (file) return respond(request, file, 404)
      return text(404, 'Not found')
    }
    return respond(request, file, 200)
  }
}

function respond(request: Request, file: ArchivedFile, status: number): Response {
  const headers: Record<string, string> = {
    ...BASE_HEADERS,
    'Content-Type': file.contentType,
    'Cache-Control': 'no-cache',
    ETag: file.etag,
    Vary: 'Accept-Encoding',
  }
  if (status === 200 && request.headers.get('If-None-Match') === file.etag) {
    return new Response(null, { status: 304, headers })
  }
  let body: Uint8Array = file.body
  if (file.encoding === 'gzip') {
    if (acceptsGzip(request)) headers['Content-Encoding'] = 'gzip'
    else body = Bun.gunzipSync(file.body)
  }
  headers['Content-Length'] = String(body.byteLength)
  return new Response(request.method === 'HEAD' ? null : body, { status, headers })
}

function acceptsGzip(request: Request): boolean {
  const header = request.headers.get('Accept-Encoding') ?? ''
  return header.split(',').some((part) => {
    const [name, ...params] = part.trim().split(';')
    if (name.trim().toLowerCase() !== 'gzip') return false
    const q = params.find((p) => p.trim().startsWith('q='))
    return !q || Number(q.trim().slice(2)) > 0
  })
}
