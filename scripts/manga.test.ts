import { test, expect, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import sharp from 'sharp'
import { ZipWriter, BlobWriter, TextReader } from '@zip.js/zip.js'
import { prepareVolume, withVolume } from './manga-source'
import { analyze, collect, pack } from './manga-analysis'

const temp = () => mkdtempSync(join(tmpdir(), 'manga-'))

test('reject truncated page even with readable dimensions', async () => {
  const path = await fixture()
  const file = join(path, '1.png')
  const bytes = readFileSync(file)
  const truncated = bytes.subarray(0, bytes.indexOf('IDAT') + 5)
  writeFileSync(file, truncated)
  expect((await sharp(truncated).metadata()).width).toBe(1)
  await expect(prepareVolume(path)).rejects.toThrow()
})

test('matching predicate supplement avoids paid request; mismatched bubble does not', async () => {
  const path = await fixture(['走った', '走った'])
  const cache = join(path, 'mokuro-analysis-cache')
  mkdirSync(cache)
  const old = note('走った')
  Reflect.deleteProperty(old.sentences[0], 'predicates')
  writeFileSync(
    join(cache, 'page-001.json'),
    JSON.stringify({
      version: 3,
      pageIndex: 0,
      analyses: {
        'openai-format:zh:0:0': old,
        'openai-format:zh:0:1': old
      }
    })
  )
  const sentences = { 走った: [{ surface: '走った', lemma: '走る', conjugation: '过去式', meaning: '跑了' }] }
  writeFileSync(
    join(cache, 'predicates-001.json'),
    JSON.stringify({
      'openai-format:zh:0': { bubble: '走った', sentences },
      'openai-format:zh:1': { bubble: '別', sentences }
    })
  )
  const { data, dir } = await prepareVolume(path, temp())
  const state = await collect(data!, dir)
  expect(state.jobs.map((j) => j.blockIndex)).toEqual([1])
  expect(state.notes['openai-format:zh:0:0'].sentences[0].predicates).toEqual(sentences['走った'])
})

test('release temporary reservations before stopping on budget', async () => {
  const { data, dir } = await prepareVolume(await fixture(['行け', '行け']), temp())
  mkdirSync(dir)
  const state = await collect(data!, dir)
  await analyze(state, dir, 2, 0.055, 'fake', async () => response('行け'))
  expect(Object.keys(state.notes)).toHaveLength(2)
})

test('Colab adapter never stops a failed session; image input uses natural page order', async () => {
  const dir = temp()
  const input = join(dir, 'pages.zip')
  const writer = new ZipWriter(new BlobWriter())
  for (const n of [10, 2]) await writer.add('chapter/' + n + '.jpg', new TextReader(String(n)))
  writeFileSync(input, Buffer.from(await (await writer.close()).arrayBuffer()))
  const mock = `colab() {
    case "$1" in
      new) return "$CREATE_STATUS" ;;
      exec) cat "$5"; return 7 ;;
      stop) touch "$MOCK_ROOT/stopped" ;;
    esac
  }
  source scripts/process-mokuro-colab.sh`
  const run = (status: string) =>
    spawnSync('bash', ['-c', mock, 'test', input, join(dir, 'out.zip')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, MOCK_ROOT: dir, CREATE_STATUS: status }
    })
  expect(run('1').status).toBe(1)
  expect(existsSync(join(dir, 'stopped'))).toBe(false)
  const captured = run('0')
  expect(captured.status).toBe(7)
  expect(existsSync(join(dir, 'stopped'))).toBe(true)
  const script = captured.stdout.slice(captured.stdout.indexOf('import inspect')).split('if __name__')[0]
  const check = spawnSync(
    'python3',
    [
      '-c',
      script +
        `
PDF_PATH = Path(sys.argv[1])
WORK_DIR = PDF_PATH.parent / 'work'
VOLUME_DIR = WORK_DIR / 'volume'
run_command = lambda *a, **kw: None
sys.modules['mokuro.run'] = None
try:
    main()
except ModuleNotFoundError:
    assert [p.read_text() for p in sorted(VOLUME_DIR.iterdir())] == ['2','10']
`,
      input
    ],
    { encoding: 'utf8' }
  )
  expect(check.status, check.stderr).toBe(0)
})
async function fixture(lines = ['走った']) {
  const dir = join(temp(), 'book')
  mkdirSync(dir)
  const blocks = lines.map((text) => ({ lines: [text], box: [0, 0, 1, 1] }))
  writeFileSync(
    join(dir, 'book.mokuro'),
    JSON.stringify({ pages: [{ img_path: '1.png', img_width: 1, img_height: 1, blocks }] })
  )
  await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } })
    .png()
    .toFile(join(dir, '1.png'))
  return dir
}

test('preview isolates same-name books without writes or conversion', async () => {
  const root = join(temp(), 'out')
  const a = await prepareVolume(await fixture(), root)
  const b = await prepareVolume(await fixture(['待て']), root)
  expect(a.dir).not.toBe(b.dir)
  await withVolume(a, false, async (data) => expect(data?.book.pages).toHaveLength(1))
  expect(existsSync(root)).toBe(false)
})

test('missing page and unsafe image zip fail before conversion', async () => {
  const path = join(temp(), 'book.zip')
  for (const name of ['book.mokuro', '../page.jpg']) {
    const writer = new ZipWriter(new BlobWriter())
    await writer.add(
      name,
      new TextReader('{"pages":[{"img_path":"1.png","img_width":1,"img_height":1,"blocks":[]}]}')
    )
    writeFileSync(path, Buffer.from(await (await writer.close()).arrayBuffer()))
    await expect(prepareVolume(path)).rejects.toThrow(/Missing page|unsafe/i)
  }
})

test('interrupted conversion does not publish partial OCR or retain lock', async () => {
  const path = join(temp(), 'book.pdf')
  writeFileSync(path, '%PDF-1.7')
  const v = await prepareVolume(path, temp())
  const fail = vi.fn(() => {
    throw Error('interrupted')
  })
  await withVolume(v, false, async (data) => expect(data).toBeNull(), fail)
  expect(fail).not.toHaveBeenCalled()
  for (let i = 0; i < 2; i++)
    await expect(withVolume(v, true, async () => {}, fail)).rejects.toThrow('interrupted')
  expect(existsSync(join(v.dir, 'ocr.zip'))).toBe(false)
})

const note = (sentence: string) => ({
  analysisVersion: 2,
  analysisModel: 'prior',
  provider: 'openai-format',
  extractedText: sentence,
  translation: '译文',
  summary: '',
  sentences: [{ sentence, translation: '译文', words: [], grammar: [], context: 'OCR 存疑', predicates: [] }]
})
const response = (text: string) =>
  Response.json({
    usage: { prompt_tokens: 100, completion_tokens: 50 },
    choices: [{ message: { content: JSON.stringify(note(text)) } }]
  })
test('only invalid and outdated entries are billed, checkpoint survives failed second request and ZIP round trips', async () => {
  const path = await fixture(['走った', '待て', '来い'])
  mkdirSync(join(path, 'mokuro-analysis-cache'))
  const bad = note('待て')
  bad.sentences[0].predicates = [{}] as never[]
  writeFileSync(
    join(path, 'mokuro-analysis-cache/page-001.json'),
    JSON.stringify({
      version: 3,
      pageIndex: 0,
      analyses: {
        'openai-format:zh:0:0': note('走った'),
        'openai-format:zh:0:1': bad,
        'openai-format:zh:0:2': { ...note('来い'), analysisVersion: 1 }
      }
    })
  )
  const { data, dir } = await prepareVolume(path, temp())
  mkdirSync(dir)
  const state = await collect(data!, dir)
  expect(state.jobs.map((j) => j.text)).toEqual(['待て', '来い'])
  const send = vi
    .fn()
    .mockResolvedValueOnce(response('待て'))
    .mockResolvedValueOnce(new Response(null, { status: 402 }))
  await expect(analyze(state, dir, 1, 1, 'fake', send)).rejects.toThrow(/402/)
  const resumed = await collect(data!, dir)
  expect(resumed.jobs.map((j) => j.text)).toEqual(['来い'])
  await analyze(resumed, dir, 1, 1, 'fake', async () => response('来い'))
  const result = await pack(data!, resumed.notes, dir)
  expect((await pack(data!, resumed.notes, dir)).reused).toBe(true)
  expect((await prepareVolume(result.file)).data?.hashes).toEqual(data!.hashes)
  expect(readFileSync(join(dir, 'review.json'), 'utf8')).toContain('OCR')
})

test('parallel workers reserve before sending and retain uncertain charge after lost response', async () => {
  const { data, dir } = await prepareVolume(await fixture(['行け', '行け']), temp())
  mkdirSync(dir)
  const state = await collect(data!, dir)
  const send = vi.fn(async () => {
    throw Error('lost')
  })
  for (let i = 0; i < 2; i++) await expect(analyze(state, dir, 2, 0.055, 'fake', send)).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(1)
})
