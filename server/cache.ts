// On-disk cache of whole archives, bounded in total size, evicted LRU.

import { mkdir, rename, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { ArchiveReader, MAX_ARCHIVE_BYTES } from './archive'
import type { ArchiveStore } from './store'

export type CacheOptions = {
  dir: string
  maxBytes?: number
  maxArchiveBytes?: number
  recheckMs?: number
  now?: () => number
}

type Entry = {
  key: string
  etag: string
  size: number
  path: string
  reader: ArchiveReader
  lastUsed: number
  checkedAt: number
}

export class ArchiveTooLargeError extends Error {}

export class ArchiveCache {
  private entries = new Map<string, Entry>()
  private pending = new Map<string, Promise<Entry | null>>()
  private maxBytes: number
  private maxArchiveBytes: number
  private recheckMs: number
  private now: () => number
  private counter = 0

  constructor(private store: ArchiveStore, private options: CacheOptions) {
    this.maxBytes = options.maxBytes ?? 1024 * 1024 * 1024
    this.maxArchiveBytes = options.maxArchiveBytes ?? MAX_ARCHIVE_BYTES
    this.recheckMs = options.recheckMs ?? 5000
    this.now = options.now ?? Date.now
  }

  /** Clears leftovers from a previous process; the cache is ephemeral. */
  async init(): Promise<void> {
    await rm(this.options.dir, { recursive: true, force: true })
    await mkdir(this.options.dir, { recursive: true })
  }

  get totalBytes(): number {
    let total = 0
    for (const entry of this.entries.values()) total += entry.size
    return total
  }

  /** Returns a reader for the archive, or null if it does not exist. */
  async get(key: string): Promise<ArchiveReader | null> {
    const entry = this.entries.get(key)
    if (entry && this.now() - entry.checkedAt < this.recheckMs) {
      entry.lastUsed = this.now()
      return entry.reader
    }
    let job = this.pending.get(key)
    if (!job) {
      job = this.refresh(key, entry).finally(() => this.pending.delete(key))
      this.pending.set(key, job)
    }
    const result = await job
    if (result) result.lastUsed = this.now()
    return result?.reader ?? null
  }

  private async refresh(key: string, current: Entry | undefined): Promise<Entry | null> {
    const info = await this.store.stat(key)
    if (!info) {
      if (current) await this.drop(current)
      return null
    }
    if (current && current.etag === info.etag) {
      current.checkedAt = this.now()
      return current
    }
    if (info.size > this.maxArchiveBytes) {
      if (current) await this.drop(current)
      throw new ArchiveTooLargeError(`${key} is ${info.size} bytes`)
    }
    await this.makeRoom(info.size, current)
    const path = join(this.options.dir, `${++this.counter}.sqlite`)
    const tmp = `${path}.part`
    try {
      await this.store.download(key, tmp)
      await rename(tmp, path)
    } catch (error) {
      await unlink(tmp).catch(() => {})
      throw error
    }
    if (current) await this.drop(current)
    const entry: Entry = {
      key,
      etag: info.etag,
      size: info.size,
      path,
      reader: new ArchiveReader(path),
      lastUsed: this.now(),
      checkedAt: this.now(),
    }
    this.entries.set(key, entry)
    return entry
  }

  private async makeRoom(incoming: number, replacing: Entry | undefined): Promise<void> {
    const sorted = [...this.entries.values()]
      .filter((entry) => entry !== replacing)
      .sort((a, b) => a.lastUsed - b.lastUsed)
    let total = this.totalBytes - (replacing?.size ?? 0)
    for (const entry of sorted) {
      if (total + incoming <= this.maxBytes) break
      total -= entry.size
      await this.drop(entry)
    }
  }

  private async drop(entry: Entry): Promise<void> {
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key)
    entry.reader.close()
    await unlink(entry.path).catch(() => {})
  }
}
