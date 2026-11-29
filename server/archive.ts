// A preview archive is one SQLite file holding a whole built site.
// Text files are stored gzipped so the server can send them as-is.

import { Database } from 'bun:sqlite'
import { readdir, stat, unlink } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024

const SCHEMA = `
  CREATE TABLE files (
    path TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    encoding TEXT NOT NULL CHECK (encoding IN ('gzip', 'identity')),
    etag TEXT NOT NULL,
    body BLOB NOT NULL
  ) WITHOUT ROWID;
`

export type ArchivedFile = {
  contentType: string
  encoding: 'gzip' | 'identity'
  etag: string
  body: Uint8Array
}

function isCompressible(contentType: string): boolean {
  const type = contentType.split(';')[0].trim()
  return (
    type.startsWith('text/') ||
    type === 'application/javascript' ||
    type === 'application/json' ||
    type === 'application/xml' ||
    type === 'image/svg+xml' ||
    type.endsWith('+json') ||
    type.endsWith('+xml')
  )
}

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else if (entry.isFile()) yield full
  }
}

/** Packs every file under `dir` into a new archive at `out`. */
export async function packDirectory(dir: string, out: string): Promise<void> {
  await unlink(out).catch(() => {})
  const db = new Database(out, { create: true })
  try {
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;')
    db.exec(SCHEMA)
    const insert = db.prepare(
      'INSERT INTO files (path, content_type, encoding, etag, body) VALUES (?, ?, ?, ?, ?)',
    )
    let total = 0
    for await (const full of walk(dir)) {
      const path = relative(dir, full).split(sep).join('/')
      const file = Bun.file(full)
      const raw = new Uint8Array(await file.arrayBuffer())
      total += raw.byteLength
      if (total > MAX_ARCHIVE_BYTES) {
        throw new Error(`Site is larger than ${MAX_ARCHIVE_BYTES} bytes`)
      }
      const contentType = file.type || 'application/octet-stream'
      const etag = new Bun.CryptoHasher('sha256').update(raw).digest('hex').slice(0, 32)
      let encoding: ArchivedFile['encoding'] = 'identity'
      let body = raw
      if (isCompressible(contentType)) {
        const gz = Bun.gzipSync(raw, { level: 9 })
        if (gz.byteLength < raw.byteLength) {
          encoding = 'gzip'
          body = gz
        }
      }
      insert.run(path, contentType, encoding, `"${etag}"`, body)
    }
    db.exec('VACUUM')
  } finally {
    db.close()
  }
  const size = (await stat(out)).size
  if (size > MAX_ARCHIVE_BYTES) {
    await unlink(out)
    throw new Error(`Archive is ${size} bytes, over the ${MAX_ARCHIVE_BYTES} byte limit`)
  }
}

/** Read-only view of an archive on local disk. */
export class ArchiveReader {
  private db: Database
  private lookup

  constructor(path: string) {
    this.db = new Database(path, { readonly: true })
    this.lookup = this.db.query<
      { content_type: string; encoding: 'gzip' | 'identity'; etag: string; body: Uint8Array },
      [string]
    >('SELECT content_type, encoding, etag, body FROM files WHERE path = ?')
  }

  get(path: string): ArchivedFile | null {
    const row = this.lookup.get(path)
    if (!row) return null
    return {
      contentType: row.content_type,
      encoding: row.encoding,
      etag: row.etag,
      body: row.body,
    }
  }

  close(): void {
    this.db.close()
  }
}
