// Where archives live. S3 in production, a local directory in tests.

import { copyFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

export type ArchiveInfo = { etag: string; size: number }

export interface ArchiveStore {
  /** Returns null when the archive does not exist. */
  stat(key: string): Promise<ArchiveInfo | null>
  download(key: string, dest: string): Promise<void>
}

export class S3ArchiveStore implements ArchiveStore {
  constructor(private client: Bun.S3Client) {}

  async stat(key: string): Promise<ArchiveInfo | null> {
    try {
      const s = await this.client.file(key).stat()
      return { etag: s.etag, size: s.size }
    } catch (error) {
      if ((error as { code?: string }).code === 'NoSuchKey') return null
      if ((error as { status?: number }).status === 404) return null
      throw error
    }
  }

  async download(key: string, dest: string): Promise<void> {
    await Bun.write(dest, this.client.file(key))
  }
}

export class DirectoryArchiveStore implements ArchiveStore {
  constructor(private root: string) {}

  async stat(key: string): Promise<ArchiveInfo | null> {
    try {
      const s = await stat(join(this.root, key))
      return { etag: `${s.mtimeMs}-${s.size}`, size: s.size }
    } catch {
      return null
    }
  }

  async download(key: string, dest: string): Promise<void> {
    await copyFile(join(this.root, key), dest)
  }
}

export function s3ClientFromEnv(env = process.env): Bun.S3Client {
  const required = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']
  const missing = required.filter((name) => !env[name])
  if (missing.length) throw new Error(`Missing env: ${missing.join(', ')}`)
  return new Bun.S3Client({
    endpoint: env.S3_ENDPOINT,
    bucket: env.S3_BUCKET,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  })
}
