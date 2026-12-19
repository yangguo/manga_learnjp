import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { BlobReader, ZipReader } from '@zip.js/zip.js'
import sharp from 'sharp'
import { openArchive, type BookFile } from '../src/lib/mokuro-archive'
import {
  createMokuroImageLookup,
  findMokuroPageImageFile,
  parseMokuroFileContent,
  planMokuroDirectoryImport
} from '../src/lib/mokuro'

export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

export function atomic(path: string, data: Buffer | string) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 })
  renameSync(tmp, path)
}

export async function inspectBook(files: BookFile[]) {
  const plan = planMokuroDirectoryImport(files)
  const book = parseMokuroFileContent(await (await plan.mokuroFile.read()).text())
  const lookup = createMokuroImageLookup(plan.imageFiles)
  const hashes: string[] = []
  const used = new Set<BookFile>()
  for (const page of book.pages) {
    const image = findMokuroPageImageFile(page, lookup)
    if (!image || used.has(image)) throw Error('Missing page or duplicate image: ' + page.img_path)
    used.add(image)
    const data = Buffer.from(await (await image.read()).arrayBuffer())
    const { info: meta } = await sharp(data, { failOn: 'warning' }).raw().toBuffer({ resolveWithObject: true })
    if (meta.width !== page.img_width || meta.height !== page.img_height)
      throw Error('Wrong dimensions: ' + image.name)
    hashes.push(digest(data))
  }
  const supplements = files.filter((f) =>
    /(^|\/)mokuro-analysis-cache\/predicates-\d+\.json$/.test(f.webkitRelativePath ?? '')
  )
  return { ...plan, book, hashes, supplements }
}
export type Source = Awaited<ReturnType<typeof inspectBook>>

function directory(dir: string): BookFile[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.(mokuro|json|png|jpe?g|webp|bmp)$/i.test(f.name) && !f.name.startsWith('._'))
    .map((f) => {
      const path = join(f.parentPath, f.name)
      return { name: f.name, webkitRelativePath: path, read: async () => new Blob([readFileSync(path)]) }
    })
}

async function isImageZip(blob: Blob) {
  const reader = new ZipReader(new BlobReader(blob))
  let images = 0
  let total = 0
  let mokuro = false
  try {
    for await (const e of reader.getEntriesGenerator()) {
      const name = e.filename
      if (e.encrypted || /(^\/|:|\\|\0|(^|\/)\.\.(\/|$))/.test(name)) throw Error('Unsafe ZIP path')
      if (e.directory || /(^|\/)(__MACOSX|[.])/.test(name)) continue
      if (/\.mokuro$/i.test(name)) mokuro = true
      if (/\.(png|jpe?g|webp|bmp)$/i.test(name)) images++
      total += e.uncompressedSize
      if (e.uncompressedSize > 64 * 1024 ** 2 || total > 4 * 1024 ** 3) throw Error('ZIP too large')
    }
    if (!mokuro && !images) throw Error('No images')
    return !mokuro
  } finally {
    await reader.close()
  }
}

export async function prepareVolume(input: string, root = 'output/manga') {
  const path = resolve(input)
  let data: Source | null = null
  let fingerprint: string
  if (statSync(path).isDirectory()) {
    data = await inspectBook(directory(path))
    fingerprint = digest(JSON.stringify([data.book, data.hashes]))
  } else {
    const bytes = readFileSync(path)
    fingerprint = digest(bytes)
    if (/\.zip$/i.test(path)) {
      const blob = new Blob([bytes])
      if (!(await isImageZip(blob))) data = await inspectBook(await openArchive(blob))
    } else if (!/\.pdf$/i.test(path) || bytes.toString('ascii', 0, 5) !== '%PDF-')
      throw Error('Expected PDF, ZIP or Mokuro directory')
  }
  return { path, dir: join(root, fingerprint), data, fingerprint }
}

function colab(input: string, output: string) {
  execFileSync('bash', ['scripts/process-mokuro-colab.sh', input, output], { stdio: 'inherit' })
}

export async function withVolume<T>(
  volume: Awaited<ReturnType<typeof prepareVolume>>,
  run: boolean,
  work: (source: Source | null) => Promise<T>,
  convert = colab
) {
  const { dir, path, fingerprint } = volume
  const lock = join(dir, 'lock')
  if (run) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(lock, String(process.pid), { flag: 'wx' })
  }
  try {
    if (volume.data) return await work(volume.data)
    const file = join(dir, 'ocr.zip')
    const cached = existsSync(file)
    if (!cached && !run) return await work(null)
    const tmp = join(dir, randomUUID() + '.zip')
    if (!cached) {
      if (digest(readFileSync(path)) !== fingerprint) throw Error('Source changed: ' + basename(path))
      convert(path, tmp)
    }
    const bytes = readFileSync(cached ? file : tmp)
    const hash = digest(bytes)
    if (cached && readFileSync(file + '.sha256', 'utf8') !== hash) throw Error('OCR digest mismatch')
    const source = await inspectBook(await openArchive(new Blob([bytes])))
    if (!cached) {
      atomic(file + '.sha256', hash)
      renameSync(tmp, file)
    }
    return await work(source)
  } finally {
    if (run) unlinkSync(lock)
  }
}
