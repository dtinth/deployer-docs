// Packs a built site and uploads it as one preview archive.
// Usage: bun server/upload.ts <site-dir> <subdir> <pr-number>

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packDirectory } from './archive'
import { archiveKey } from './handler'
import { s3ClientFromEnv } from './store'

const [dir, subdir, prNumber] = process.argv.slice(2)
if (!dir || !subdir || !/^[0-9]+$/.test(prNumber ?? '')) {
  console.error('Usage: bun server/upload.ts <site-dir> <subdir> <pr-number>')
  process.exit(2)
}

const out = join(tmpdir(), `preview-${process.pid}.sqlite`)
await packDirectory(dir, out)
const key = archiveKey(subdir, `pr-${prNumber}`)
const bytes = await s3ClientFromEnv().write(key, Bun.file(out))
console.log(`Uploaded ${key} (${bytes} bytes)`)
