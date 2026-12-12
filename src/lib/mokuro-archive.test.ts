import { expect, it } from 'vitest'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { openArchive, exportArchive } from './mokuro-archive'
import { parseMokuroFileContent, parseMokuroPageAnalysisCacheContent } from './mokuro'
import { createPredicatePages } from './mokuro-predicates'
import type { AnalysisResult } from './types'

const book = parseMokuroFileContent(JSON.stringify({ title:'Sample', pages:[
  { img_path:'p.jpg', img_width:30, img_height:40, blocks:[{box:[0,0,10,10], lines:['見た。']}] }
]}))
const ready = { status:'ready', persistable:true, datasetVersion:'fixture' } as const
const key = 'openai-format:zh:0:0'
const item: AnalysisResult = { provider:'openai-format', extractedText:'見た。', translation:'看了', summary:'',
  sentences:[{ sentence:'見た。', translation:'看了', words:[], grammar:[], context:'' }],
  jlptCalibration:ready, grammarCalibration:ready }
const image = { name:'p.jpg', read:async () => new Blob(['image']) }

async function fixture(names: string[]) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers:false })
  for (const name of names) await writer.add(name, new TextReader(name.endsWith('.mokuro') ? JSON.stringify(book) : 'image'))
  return writer.close()
}

it('opens a nested Colab zip and ignores OCR intermediates and unrelated files', async () => {
  const archive = await fixture(['folder/a.mokuro','folder/a/p.jpg','folder/_ocr/p.json','folder/.env','__MACOSX/._a.mokuro'])
  const files = await openArchive(archive)
  expect(files.map(f=>f.name).sort()).toEqual(['a.mokuro','p.jpg'])
  expect(await (await files.find(f=>f.name === 'p.jpg')!.read()).text()).toBe('image')
})

it('refuses missing pages, ambiguous books, unsafe paths and duplicate cache files', async () => {
  for (const names of [['a.mokuro'], ['a.mokuro','b.mokuro','p.jpg'], ['a.mokuro','../p.jpg'],
    ['a.mokuro','p.jpg','mokuro-analysis-cache/page-001.json','other/mokuro-analysis-cache/page-001.json']]) {
    await expect(openArchive(await fixture(names))).rejects.toThrow()
  }
  await expect(exportArchive(book, [], {}, undefined)).rejects.toThrow()
})

it('round trips the latest in-memory notes and legacy supplements without querying a model', async () => {
  const store = createPredicatePages({
    read:async () => JSON.stringify({ 'openai-format:zh:0':{bubble:'見た。', sentences:{ '見た。':[] }} }),
    write:async () => { throw Error('unexpected write') }
  })
  const output = await exportArchive(book, [image], { [key]: item }, store)
  const files = await openArchive(output)
  const page = files.find(f => f.name === 'page-001.json')!
  const cached = parseMokuroPageAnalysisCacheContent(await (await page.read()).text())
  expect(cached.analyses[key].sentences[0].predicates).toEqual([])
  expect(item.sentences[0].predicates).toBeUndefined()
  expect(cached.analyses[key].translation).toBe('看了')
  expect(await (await files.find(f=>f.name.endsWith('.jpg'))!.read()).text()).toBe('image')
})

it('keeps explicit saved predicates and isolates invalid or mismatched supplemental data', async () => {
  const store = createPredicatePages({
    read: async () => JSON.stringify({ 'openai-format:zh:0':{ bubble:'見た。', sentences:{ '見た。':[{surface:'違う'}] } } }),
    write: async () => {}
  })
  const output = await exportArchive(book, [image], { [key]:item }, store)
  const files = await openArchive(output)
  const page = files.find(f=>f.name === 'page-001.json')!
  const cached = parseMokuroPageAnalysisCacheContent(await (await page.read()).text())
  expect(cached.analyses[key].sentences[0].predicates).toBeUndefined()
})
