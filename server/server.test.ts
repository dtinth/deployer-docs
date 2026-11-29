import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ArchiveReader, packDirectory } from './archive'
import { ArchiveCache } from './cache'
import { createHandler } from './handler'
import { DirectoryArchiveStore } from './store'

let root: string
let bucket: string
let clock: number

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docs-preview-test-'))
  bucket = join(root, 'bucket')
  await mkdir(bucket)
  clock = 1_000_000
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function site(name: string, files: Record<string, string | Uint8Array>): Promise<string> {
  const dir = join(root, 'sites', name)
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), body)
  }
  return dir
}

async function publish(subdir: string, pr: number, files: Record<string, string | Uint8Array>) {
  const dir = await site(`${subdir}-${pr}-${Math.random()}`, files)
  await mkdir(join(bucket, subdir), { recursive: true })
  await packDirectory(dir, join(bucket, subdir, `pr-${pr}.sqlite`))
}

async function setup(options: { maxBytes?: number; maxArchiveBytes?: number } = {}) {
  const cache = new ArchiveCache(new DirectoryArchiveStore(bucket), {
    dir: join(root, 'cache'),
    now: () => clock,
    ...options,
  })
  await cache.init()
  const handle = createHandler(cache)
  const get = (path: string, headers: Record<string, string> = {}) =>
    handle(new Request(`http://preview.test${path}`, { headers }))
  return { cache, get }
}

const html = (title: string) => `<!doctype html><title>${title}</title>${'<p>filler</p>'.repeat(50)}`

test('packs text as gzip and binaries as-is', async () => {
  const dir = await site('pack', { 'index.html': html('Home'), 'img.png': new Uint8Array(256) })
  const out = join(root, 'out.sqlite')
  await packDirectory(dir, out)
  const reader = new ArchiveReader(out)
  expect(reader.get('index.html')?.encoding).toBe('gzip')
  expect(reader.get('index.html')?.contentType).toStartWith('text/html')
  expect(reader.get('img.png')?.encoding).toBe('identity')
  expect(reader.get('missing')).toBeNull()
  reader.close()
})

test('serves index.html for the preview root, with noindex', async () => {
  await publish('dotfiles', 10, { 'index.html': html('Home') })
  const { get } = await setup()
  const res = await get('/dotfiles/pr-10/', { 'Accept-Encoding': 'gzip, br' })
  expect(res.status).toBe(200)
  expect(res.headers.get('Content-Encoding')).toBe('gzip')
  expect(res.headers.get('X-Robots-Tag')).toContain('noindex')
  expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer())))).toContain(
    '<title>Home</title>',
  )
})

test('decompresses for clients that do not accept gzip', async () => {
  await publish('dotfiles', 10, { 'index.html': html('Home') })
  const { get } = await setup()
  const res = await get('/dotfiles/pr-10/index.html', { 'Accept-Encoding': 'identity' })
  expect(res.headers.get('Content-Encoding')).toBeNull()
  expect(await res.text()).toContain('<title>Home</title>')
})

test('redirects to add trailing slashes, and 404s unknown paths', async () => {
  await publish('dotfiles', 10, { 'index.html': html('Home'), 'guide/index.html': html('Guide') })
  const { get } = await setup()
  expect((await get('/dotfiles/pr-10')).headers.get('Location')).toBe('/dotfiles/pr-10/')
  expect((await get('/dotfiles/pr-10/guide')).headers.get('Location')).toBe('/dotfiles/pr-10/guide/')
  expect((await get('/dotfiles/pr-10/guide/')).status).toBe(200)
  expect((await get('/dotfiles/pr-10/nope.html')).status).toBe(404)
  expect((await get('/dotfiles/pr-99/')).status).toBe(404)
  expect((await get('/../etc/passwd')).status).toBe(404)
})

test('serves robots.txt disallowing everything', async () => {
  const { get } = await setup()
  expect(await (await get('/robots.txt')).text()).toBe('User-agent: *\nDisallow: /\n')
})

test('answers If-None-Match with 304', async () => {
  await publish('dotfiles', 10, { 'index.html': html('Home') })
  const { get } = await setup()
  const etag = (await get('/dotfiles/pr-10/')).headers.get('ETag')!
  expect((await get('/dotfiles/pr-10/', { 'If-None-Match': etag })).status).toBe(304)
})

test('picks up a new deploy only after the recheck interval', async () => {
  await publish('dotfiles', 10, { 'index.html': html('Old') })
  const { get } = await setup()
  expect(await (await get('/dotfiles/pr-10/')).text()).toContain('Old')
  await Bun.sleep(5) // make sure the stand-in ETag (mtime) changes
  await publish('dotfiles', 10, { 'index.html': html('New') })
  clock += 1000
  expect(await (await get('/dotfiles/pr-10/')).text()).toContain('Old')
  clock += 5000
  expect(await (await get('/dotfiles/pr-10/')).text()).toContain('New')
})

test('evicts least recently used archives to stay under the size cap', async () => {
  await publish('a', 1, { 'index.html': html('A') })
  await publish('b', 1, { 'index.html': html('B') })
  await publish('c', 1, { 'index.html': html('C') })
  const archiveSize = Bun.file(join(bucket, 'a', 'pr-1.sqlite')).size
  const { cache, get } = await setup({ maxBytes: archiveSize * 2 + 10 })
  await get('/a/pr-1/')
  clock += 1
  await get('/b/pr-1/')
  clock += 1
  await get('/a/pr-1/') // a is now more recent than b
  clock += 1
  await get('/c/pr-1/') // must evict b
  expect(cache.totalBytes).toBeLessThanOrEqual(archiveSize * 2 + 10)
  const misses: string[] = []
  const store = new DirectoryArchiveStore(bucket)
  const original = store.download.bind(store)
  ;(cache as any).store = {
    stat: store.stat.bind(store),
    download: (key: string, dest: string) => (misses.push(key), original(key, dest)),
  }
  clock += 10_000
  await get('/a/pr-1/')
  await get('/c/pr-1/')
  expect(misses).toEqual([]) // a and c still cached
  await get('/b/pr-1/')
  expect(misses).toEqual(['b/pr-1.sqlite'])
})

test('refuses archives over the size limit without downloading them', async () => {
  await publish('big', 1, { 'index.html': html('Big') })
  const { get } = await setup({ maxArchiveBytes: 100 })
  expect((await get('/big/pr-1/')).status).toBe(413)
})

test('packer rejects sites over 64 MB', async () => {
  const dir = await site('huge', { 'blob.bin': new Uint8Array(64 * 1024 * 1024 + 1) })
  await expect(packDirectory(dir, join(root, 'huge.sqlite'))).rejects.toThrow(/larger than/)
})
