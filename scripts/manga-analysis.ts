import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { bubblePrompt, validateBubble } from '../src/lib/ai-service'
import { loadJLPTDictionary } from '../src/lib/jlpt-dictionary'
import { loadJLPTGrammarDictionary } from '../src/lib/jlpt-grammar-dictionary'
import { calibrateAnalysisResult } from '../src/lib/jlpt-calibration'
import {
  matchesBubble,
  parseMokuroAnalysisCacheContent,
  parseMokuroPageAnalysisCacheContent,
  shouldAnalyze
} from '../src/lib/mokuro'
import { planBookJobs, type BookJob } from '../src/lib/mokuro-jobs'
import { readPredicates } from '../src/lib/predicates'
import { openArchive, exportArchive } from '../src/lib/mokuro-archive'
import type { AnalysisResult } from '../src/lib/types'
import { atomic, digest, inspectBook, type Source } from './manga-source'

type Notes = Record<string, AnalysisResult>
const options = { provider: 'openai-format', language: 'zh', refresh: true } as const
const checkpoint = (dir: string, key: string) => join(dir, key.replace(/:/g, '-') + '.json')
const model = 'deepseek-flash'

async function imported(source: Source) {
  const legacy = source.legacyCacheFile
  const entries: Notes = legacy ? parseMokuroAnalysisCacheContent(await (await legacy.read()).text()).analyses : {}
  const seen = new Set<number>()
  for (const file of source.cachePageFiles) {
    const { analyses, pageIndex } = parseMokuroPageAnalysisCacheContent(await (await file.read()).text())
    if (
      seen.has(pageIndex) ||
      !source.book.pages[pageIndex] ||
      Number(file.name.slice(5, -5)) !== pageIndex + 1 ||
      Object.keys(analyses).some((k) => Number(k.split(':')[2]) !== pageIndex)
    )
      throw Error('Wrong cache page: ' + file.name)
    seen.add(pageIndex)
    Object.assign(entries, analyses)
  }
  const pages = new Set<number>()
  for (const file of source.supplements) {
    const index = Number(file.name.slice('predicates-'.length, -5)) - 1
    if (!source.book.pages[index] || pages.has(index)) throw Error('Wrong predicate page')
    pages.add(index)
    const data = JSON.parse(await (await file.read()).text())
    for (const job of planBookJobs(source.book, index, {}, options)) {
      const entry = entries[job.key]
      const extra = data['openai-format:zh:' + job.blockIndex]
      if (!entry || extra?.bubble !== job.text || !matchesBubble(job.text, entry)) continue
      for (const row of entry.sentences) {
        if (row.predicates !== undefined) continue
        try {
          row.predicates = readPredicates(extra.sentences?.[row.sentence], row.sentence)
        } catch {
          /* Missing or invalid rows remain eligible for repair. */
        }
      }
    }
  }
  return entries
}

const allJobs = (source: Source) => source.book.pages.flatMap((_, i) => planBookJobs(source.book, i, {}, options))

function valid(job: BookJob, note: AnalysisResult) {
  try {
    if (
      !note ||
      shouldAnalyze(note, 'older') ||
      !matchesBubble(job.text, note) ||
      typeof note.translation !== 'string' ||
      !note.translation.trim() ||
      typeof note.summary !== 'string'
    )
      return false
    validateBubble(note, job.text, 'zh', note.analysisModel ?? '')
    return true
  } catch {
    return false
  }
}

export async function collect(source: Source, dir: string) {
  const entries = await imported(source)
  const notes: Notes = {}
  const local: typeof fetch = async (input) => new Response(readFileSync(join('public', String(input))))
  const [words, grammar] = await Promise.all([loadJLPTDictionary(local), loadJLPTGrammarDictionary(local)])
  if (words.status !== 'ready' || grammar.status !== 'ready') throw Error('Missing JLPT dictionaries')
  const calibrate = (note: AnalysisResult) => calibrateAnalysisResult(note, words, grammar)
  const jobs = allJobs(source).filter((job) => {
    const path = checkpoint(dir, job.key)
    const entry = entries[job.key]
    const note = valid(job, entry) ? entry : existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
    if (!valid(job, note)) return true
    notes[job.key] = calibrate(note)
    return false
  })
  return { jobs, notes, calibrate }
}

type Usage = { calls: number; hit: number; miss: number; output: number; reserved: number }
const cost = (u: Usage) => (u.hit * 0.04 + u.miss * 2 + u.output * 8) / 1e6 + u.reserved
const maxTokens = 4096

export async function analyze(
  state: Awaited<ReturnType<typeof collect>>,
  dir: string,
  concurrency: number,
  budget: number,
  key: string,
  send = fetch
) {
  const file = join(dir, 'usage.json')
  const usage: Usage = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { calls: 0, hit: 0, miss: 0, output: 0, reserved: 0 }
  const initial = usage.calls
  const save = () => atomic(file, JSON.stringify({ ...usage, estimatedCny: cost(usage) }))
  const pending = new Set(state.jobs.map((j) => j.key))
  const progress = () => atomic(join(dir, 'pending.json'), JSON.stringify(Array.from(pending)))
  progress()
  let width = concurrency
  let stopped: unknown
  function prepare(job: BookJob, retry: number) {
    const messages = [
      {
        role: 'system',
        content:
          '用中文解释原形和每一步活用，区分ている、てくる、ていく的口语省略。OCR 存疑时在 context 标明。' +
          (retry ? '逐字核对目标日文、标点、谓语和语法原文。' : '')
      },
      { role: 'user', content: bubblePrompt(job.text, 'zh', job.neighbors) }
    ]
    // Upper estimate: UTF-8 bytes plus chat framing, maximum output, peak pricing.
    const hold = ((Buffer.byteLength(JSON.stringify(messages)) + 256) * 2 + maxTokens * 8) / 1e6
    return { job, hold, messages }
  }
  async function request({ messages, hold, job }: ReturnType<typeof prepare>) {
    usage.reserved += hold
    usage.calls++
    save()
    let response
    try {
      response = await send('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(120000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: maxTokens,
          thinking: { type: 'disabled' },
          response_format: { type: 'json_object' }
        })
      })
    } catch {
      return null
    }
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        usage.reserved = Math.max(0, usage.reserved - hold)
        save()
      }
      if (response.status === 429) width = 1
      else if (response.status < 500 && response.status !== 408) throw Error('DeepSeek HTTP ' + response.status)
      return null
    }
    const data = await response.json().catch(() => null)
    const u = data?.usage
    const hit = u?.prompt_cache_hit_tokens ?? 0
    if (
      [hit, u?.prompt_tokens, u?.completion_tokens].every((n) => Number.isSafeInteger(n) && n >= 0) &&
      hit <= u.prompt_tokens
    ) {
      usage.hit += hit
      usage.miss += u.prompt_tokens - hit
      usage.output += u.completion_tokens
      usage.reserved = Math.max(0, usage.reserved - hold)
      save()
    }
    try {
      const note = JSON.parse(data.choices[0].message.content)
      const result = validateBubble({ ...note, provider: options.provider }, job.text, 'zh', model)
      return valid(job, result) ? state.calibrate(result) : null
    } catch {
      return null
    }
  }
  let queue = state.jobs
  for (let retry = 0; retry < 3 && queue.length; retry++) {
    if (retry) await delay(1000 * retry)
    for (let i = 0; i < queue.length && !stopped; ) {
      const batch = []
      let reserved = cost(usage)
      for (const job of queue.slice(i, i + width)) {
        const item = prepare(job, retry)
        reserved += item.hold
        if (!(reserved <= budget)) break
        batch.push(item)
      }
      if (!batch.length) throw Error('Budget reached; check usage.json')
      i += batch.length
      await Promise.all(
        batch.map(async (item) => {
          const { job } = item
          try {
            const result = await request(item)
            if (!result) return
            atomic(checkpoint(dir, job.key), JSON.stringify(result))
            state.notes[job.key] = result
            pending.delete(job.key)
            progress()
          } catch (error) {
            stopped ??= error
          }
        })
      )
    }
    if (stopped) throw stopped
    queue = queue.filter((job) => pending.has(job.key))
    console.log({ pending: queue.length, calls: usage.calls - initial, estimatedCny: cost(usage) })
  }
  if (pending.size) throw Error('Incomplete: see pending.json')
}

function review(notes: Notes) {
  return Object.entries(notes).flatMap(([key, note]) =>
    note.sentences.flatMap((row) => {
      const reasons = []
      if (/�|存疑|不确定|疑似|模糊/.test(row.sentence + row.context)) reasons.push('OCR')
      if (row.translation === row.sentence || (!row.predicates?.length && /[たるい]。?$/.test(row.sentence)))
        reasons.push('meaning')
      for (const g of row.grammar) {
        let pos = 0
        const parts = g.surfaceParts ?? [g.pattern]
        if (
          !Array.isArray(parts) ||
          !parts.length ||
          parts.some((part) => {
            const at = row.sentence.indexOf(part, pos)
            pos = at + String(part).length
            return !part || at < 0
          })
        )
          reasons.push('grammar: ' + g.pattern)
      }
      const [, , p, b] = key.split(':')
      return reasons.length ? [{ page: Number(p) + 1, block: Number(b) + 1, sentence: row.sentence, reasons }] : []
    })
  )
}

export async function pack(source: Source, notes: Notes, dir: string) {
  const jobs = allJobs(source)
  const flags = review(notes)
  atomic(join(dir, 'review.json'), JSON.stringify(flags, null, 2))
  if (jobs.some((j) => !valid(j, notes[j.key]))) throw Error('Incomplete book')
  const file = join(dir, 'book.mangajp.zip')
  const signature = digest(
    JSON.stringify([source.book, source.hashes, Object.entries(notes).sort(([a], [b]) => a.localeCompare(b))])
  )
  const meta = file + '.json'
  const prior = existsSync(meta) ? JSON.parse(readFileSync(meta, 'utf8')) : null
  if (prior?.signature === signature && existsSync(file) && digest(readFileSync(file)) === prior.hash) {
    return { file, reused: true, flags: flags.length, hash: prior.hash as string }
  }
  const archive = await exportArchive(source.book, source.imageFiles, notes)
  const check = await inspectBook(await openArchive(archive))
  const normalized = (s: Source) => s.book.pages.map((page) => ({ ...page, img_path: '' }))
  if (
    !isDeepStrictEqual(normalized(source), normalized(check)) ||
    !isDeepStrictEqual(source.hashes, check.hashes) ||
    !isDeepStrictEqual(await imported(check), JSON.parse(JSON.stringify(notes)))
  )
    throw Error('Archive verification failed')
  const bytes = Buffer.from(await archive.arrayBuffer())
  const hash = digest(bytes)
  atomic(file, bytes)
  atomic(meta, JSON.stringify({ hash, signature }))
  return { file, reused: false, flags: flags.length, hash }
}
