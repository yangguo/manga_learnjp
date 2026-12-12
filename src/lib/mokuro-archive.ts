import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter } from '@zip.js/zip.js'
import {
  createMokuroImageLookup, findMokuroPageImageFile, getMokuroBlockText, getPageCacheFilename,
  groupAnalysesByPageIndex, hasDialogue, matchesBubble, MOKURO_ANALYSIS_CACHE_DIRNAME,
  pageSnapshot, parseMokuroFileContent, planMokuroDirectoryImport, serializeMokuroPageAnalysisCache
} from './mokuro'
import { readPredicates } from './predicates'
import type { createPredicatePages } from './mokuro-predicates'
import type { AnalysisResult, MokuroFile } from './types'

export interface BookFile {
  name: string
  webkitRelativePath?: string
  read: () => Promise<Blob>
}
type Supplements = ReturnType<typeof createPredicatePages>
const MB = 1024 * 1024
const allowed = /(?:\.mokuro|\.(?:png|jpe?g|webp|bmp)|(?:^|\/)mokuro-analysis-cache\.json|(?:^|\/)mokuro-analysis-cache\/(?:page|predicates)-\d+\.json)$/i

// The archive is never extracted to disk. Images are inflated only when
// displayed or exported, so opening a book does not decode every page.
export async function openArchive(blob: Blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false, checkSignature: true })
  const files: BookFile[] = []
  const seen = new Set<string>()
  let count = 0
  let metadataBytes = 0
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > 12000) throw new Error('ZIP: too many entries')
      const path = entry.filename.replace(/\\/g, '/')
      if (entry.directory || /(^|\/)(__MACOSX|\._|_ocr)/.test(path) || !allowed.test(path)) continue
      if (entry.encrypted || /(^\/|:|\0|(?:^|\/)\.\.(?:\/|$))/.test(path)) throw new Error('Unsupported ZIP entry')
      const name = path.split('/').pop()!
      const lower = name.toLowerCase()
      if (seen.has(lower)) throw new Error('Duplicate ZIP entry: ' + name)
      seen.add(lower)
      if (/\.(?:json|mokuro)$/i.test(name)) metadataBytes += entry.uncompressedSize
      if (metadataBytes > 128 * MB || entry.uncompressedSize > 64 * MB) throw new Error('ZIP entry too large')
      files.push({
        name, webkitRelativePath: path,
        read: async () => {
          const data = await entry.getData(new BlobWriter())
          if (data.size !== entry.uncompressedSize) throw new Error('ZIP size mismatch')
          return data
        }
      })
    }
    const plan = planMokuroDirectoryImport(files)
    const book = parseMokuroFileContent(await (await plan.mokuroFile.read()).text())
    const lookup = createMokuroImageLookup(plan.imageFiles)
    if (book.pages.some(page => !findMokuroPageImageFile(page, lookup))) throw new Error('ZIP 缺少页面图片 / Missing page images')
    return files
  } finally {
    // BlobReader uses random-access slices; no streamed input remains open.
    await reader.close()
  }
}

export async function exportArchive(book: MokuroFile, images: BookFile[], cache: Record<string, AnalysisResult>,
  store?: Supplements, progress?: (page: number) => void) {
  const lookup = createMokuroImageLookup(images)
  const pages = groupAnalysesByPageIndex(cache)
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false })
  const json = (name: string, value: string) => writer.add(name, new TextReader(value))
  const outputPages = []
  const models = new Set<string>()
  const versions = new Set<number>()
  const languages = new Set<string>()
  const report = []
  for (let index = 0; index < book.pages.length; index++) {
    const page = book.pages[index]
    const image = findMokuroPageImageFile(page, lookup)
    if (!image) throw new Error('Missing image: ' + page.img_path)
    const extension = image.name.match(/\.(png|jpe?g|webp|bmp)$/i)?.[1]
    if (!extension) throw new Error('Unsupported page image')
    const id = String(index + 1).padStart(4, '0')
    const path = 'images/page-' + id + '.' + extension
    await writer.add(path, new BlobReader(await image.read()), { level: 0 })
    outputPages.push({ ...page, img_path: path })
    const saved = pages.get(index) ?? {}
    const supplements = await store?.snapshot(index)
    const entries: Record<string, AnalysisResult> = {}
    const covered = new Set<number>()
    let missingPredicates = 0
    for (const [key, value] of Object.entries(saved)) {
      const [provider, language, , block] = key.split(':')
      const source = page.blocks[Number(block)]
      if (!source) continue
      const text = getMokuroBlockText(source)
      if (!matchesBubble(text, value)) continue
      const extra = supplements?.[[provider, language, block].join(':')]
      const sentences = value.sentences.map(row => {
        if (row.predicates !== undefined) return row
        if (extra?.bubble === text && extra.sentences?.[row.sentence] !== undefined) {
          try {
            return { ...row, predicates: readPredicates(extra.sentences[row.sentence], row.sentence) }
          } catch { /* Keep the translation and count the invalid supplement as missing. */ }
        }
        if (hasDialogue(row.sentence)) missingPredicates++
        return row
      })
      entries[key] = { ...value, sentences }
      if (value.analysisModel) models.add(value.analysisModel)
      versions.add(value.analysisVersion ?? 1)
      languages.add(language)
      covered.add(Number(block))
    }
    if (Object.keys(entries).length) {
      const content = serializeMokuroPageAnalysisCache(index, pageSnapshot(index, entries))
      await json(MOKURO_ANALYSIS_CACHE_DIRNAME + '/' + getPageCacheFilename(index, book.pages.length), content)
    }
    const missing = page.blocks.flatMap((block, i) => hasDialogue(getMokuroBlockText(block)) && !covered.has(i) ? [i + 1] : [])
    report.push({ page: index + 1, missing, missingPredicates })
    progress?.(index + 1)
  }
  await json('book.mokuro', JSON.stringify({ ...book, pages: outputPages }))
  await json('quality-report.json', JSON.stringify(report))
  await json('manifest.json', JSON.stringify({
    format: 'mangajp', version: 1, title: book.title, volume: book.volume_uuid, pages: book.pages.length,
    ocrVersion: book.version, models: Array.from(models), languages: Array.from(languages), analysisVersions: Array.from(versions),
    missingBlocks: report.reduce((sum, row) => sum + row.missing.length, 0),
    missingPredicates: report.reduce((sum, row) => sum + row.missingPredicates, 0)
  }))
  return writer.close()
}
