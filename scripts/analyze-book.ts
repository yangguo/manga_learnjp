import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadEnvConfig } from '@next/env'
import { AIAnalysisService } from '../src/lib/ai-service'
import { loadJLPTDictionary } from '../src/lib/jlpt-dictionary'
import { loadJLPTGrammarDictionary } from '../src/lib/jlpt-grammar-dictionary'
import { calibrateAnalysisResult } from '../src/lib/jlpt-calibration'
import {
  filterAnalysesByPageIndex, getPageCacheFilename, MOKURO_ANALYSIS_CACHE_DIRNAME,
  MOKURO_ANALYSIS_CACHE_FILENAME, parseMokuroAnalysisCacheContent, parseMokuroFileContent,
  parseMokuroPageAnalysisCacheContent, planMokuroDirectoryImport
} from '../src/lib/mokuro'
import { planBookJobs, runPageJobs } from '../src/lib/mokuro-jobs'
import { runWithTransientAnalysisRetry } from '../src/lib/transient-analysis'

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: {
      pages: { type: 'string' }, concurrency: { type: 'string', default: '2' },
      provider: { type: 'string', default: 'openai-format' }, language: { type: 'string', default: 'zh' },
      run: { type: 'boolean' }, refresh: { type: 'boolean' }, limit: { type: 'string' }
    }
  })
  if (positionals.length !== 1) throw Error('Usage: npm run analyze-book -- DIR [--pages 1-10] [--refresh] [--limit 5] [--run]')
  const [dir] = positionals
  const { provider, language } = values
  if (provider !== 'openai-format' && provider !== 'openai') throw Error('Invalid provider')
  if (language !== 'zh' && language !== 'en') throw Error('Invalid language')
  const concurrency = Number(values.concurrency)
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) throw Error('Concurrency must be 1–4')
  let remaining = Number(values.limit ?? Number.MAX_SAFE_INTEGER)
  if (!Number.isSafeInteger(remaining) || remaining < 1) throw Error('Invalid limit')
  const { mokuroFile } = planMokuroDirectoryImport(readdirSync(dir).map(name => ({ name })))
  const book = parseMokuroFileContent(readFileSync(join(dir, mokuroFile.name), 'utf8'))
  const range = /^(\d+)(?:-(\d+))?$/.exec(values.pages ?? '1-' + book.pages.length)
  if (!range) throw Error('Expected --pages N or --pages N-M')
  const first = Number(range[1])
  const last = Number(range[2] ?? first)
  if (first < 1 || first > last || last > book.pages.length) throw Error('Invalid page range')

  const root = join(dir, MOKURO_ANALYSIS_CACHE_DIRNAME)
  const legacyPath = join(dir, MOKURO_ANALYSIS_CACHE_FILENAME)
  const legacy = existsSync(legacyPath) ? parseMokuroAnalysisCacheContent(readFileSync(legacyPath, 'utf8')).analyses : {}
  const batches = []
  for (let page = first - 1; page < last && remaining; page++) {
    const path = join(root, getPageCacheFilename(page, book.pages.length))
    const raw = existsSync(path) ? readFileSync(path, 'utf8') : null
    const saved = raw === null ? null : parseMokuroPageAnalysisCacheContent(raw)
    if (saved && (saved.pageIndex !== page || saved.invalidCount)) throw Error('Check damaged cache before writing: ' + path)
    const entries = { ...filterAnalysesByPageIndex(legacy, page), ...saved?.analyses }
    const jobs = planBookJobs(book, page, entries, { provider, language, refresh: !!values.refresh }).slice(0, remaining)
    if (jobs.length) batches.push({ page, path, raw, jobs })
    remaining -= jobs.length
  }
  const total = batches.reduce((sum, batch) => sum + batch.jobs.length, 0)
  console.log(`Pages ${first}–${last}, ${provider}/${language}: ${total} pending blocks across ${batches.length} pages.`)
  if (!values.run) return console.log('Preview only. Add --run to send these blocks and their context to the configured model.')
  if (!total) return

  loadEnvConfig(process.cwd())
  const env = process.env
  const service = new AIAnalysisService(env.OPENAI_API_KEY, {
    endpoint: env.OPENAI_FORMAT_API_URL ?? '', apiKey: env.OPENAI_FORMAT_API_KEY,
    model: env.OPENAI_FORMAT_MODEL ?? ''
  })
  if (!service.getAvailableProviders().includes(provider)) throw Error('Provider not configured: ' + provider)
  const local: typeof fetch = async input => new Response(readFileSync(join('public', String(input))))
  const [words, grammar] = await Promise.all([loadJLPTDictionary(local), loadJLPTGrammarDictionary(local)])
  if (words.status !== 'ready' || grammar.status !== 'ready') throw Error('Cannot load JLPT dictionaries')
  mkdirSync(root, { recursive: true })
  let stop = false
  process.once('SIGINT', () => { stop = true; console.log('Finishing requests in flight…') })
  let completed = 0
  let failed = 0
  for (const batch of batches) {
    if (stop) break
    const { page, path, jobs } = batch
    // Keep unrelated providers, languages and older calibration metadata intact.
    const file = batch.raw === null ? { version: 3, pageIndex: page, analyses: {} } : JSON.parse(batch.raw)
    const failures = await runPageJobs(jobs, concurrency, async job => {
      const result = await runWithTransientAnalysisRetry(() =>
        service.analyzeText(job.text, provider, language, true, true, job.neighbors))
      return calibrateAnalysisResult(result, words, grammar)
    }, (job, result) => {
      if ((existsSync(path) ? readFileSync(path, 'utf8') : null) !== batch.raw) throw Error('Cache changed during analysis: ' + path)
      file.analyses[job.key] = result
      file.savedAt = new Date().toISOString()
      const next = JSON.stringify(file) + '\n'
      const temp = path + '.' + randomUUID() + '.tmp'
      writeFileSync(temp, next, { flag: 'wx' })
      renameSync(temp, path)
      batch.raw = next
      completed++
      console.log(`[${completed}/${total}] saved page ${page + 1}, block ${job.blockIndex + 1}`)
    }, () => stop)
    failed += failures.length
    for (const job of failures) console.warn(`Failed: page ${page + 1}, block ${job.blockIndex + 1}`)
    if (failures.length === jobs.length && !stop) {
      console.warn('No successes on this page. Check model availability before resuming.')
      break
    }
  }
  console.log({ total, completed, failed, pending: total - completed })
  if (completed !== total) process.exitCode = stop ? 130 : 1
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Batch failed')
  process.exitCode = 1
})
