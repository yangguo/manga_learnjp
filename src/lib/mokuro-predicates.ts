import { readPredicates, type Predicate } from './predicates'
import { fetchWithTimeout, CLIENT_ANALYSIS_FETCH_TIMEOUT_MS } from './fetch-timeout'
import type { AIProvider, AnalysisLanguage, SentenceAnalysis } from './types'
import { splitTextIntoSentences } from './text-batching'

export function missingPredicateTargets(bubble: string, rows?: Pick<SentenceAnalysis, 'sentence' | 'predicates'>[]) {
  return rows?.length ? rows.filter(row => row.predicates === undefined).map(row => row.sentence) : splitTextIntoSentences(bubble)
}

export const predicatePageName = (page: number) => `predicates-${String(page + 1).padStart(3, '0')}.json`
type Entry = { bubble: string; sentences: Record<string, Predicate[]> }
type Page = Record<string, Entry>
type Storage = {
  read: (page: number) => Promise<string | null>
  write: (page: number, content: string) => Promise<void>
}

// Serialize updates to the same page so that instant lookups and range fills
// cannot overwrite each other's results. Each book owns its own store.
export function createPredicatePages(storage: Storage) {
  const pages = new Map<number, Page>()
  const pending = new Map<number, Promise<unknown>>()
  async function fill(page: number, block: number, bubble: string, targets: string[], provider: AIProvider, language: AnalysisLanguage, signal?: AbortSignal) {
    const task = (pending.get(page) ?? Promise.resolve()).catch(() => {}).then(async () => {
      signal?.throwIfAborted()
      let data = pages.get(page)
      if (!data) {
        const raw = await storage.read(page)
        data = raw ? JSON.parse(raw) as Page : {}
        pages.set(page, data)
      }
      const key = `${provider}:${language}:${block}`
      const old = data[key]
      const entries = new Map(Object.entries(old?.bubble === bubble ? old.sentences ?? {} : {}))
      for (const target of targets) {
        if (!entries.has(target)) continue
        try { readPredicates(entries.get(target), target) } catch { entries.delete(target) }
      }
      const missing = Array.from(new Set(targets)).filter(s => !entries.has(s))
      if (missing.length) {
        const response = await fetchWithTimeout('/api/analyze', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
          body: JSON.stringify({ predicateOnly: true, text: bubble, targets: missing, provider, analysisLanguage: language })
        }, { timeoutMs: CLIENT_ANALYSIS_FETCH_TIMEOUT_MS })
        if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`)
        const { rows } = await response.json()
        if (!Array.isArray(rows) || rows.length !== missing.length) throw new Error('Incomplete predicate response')
        missing.forEach((s, i) => entries.set(s, readPredicates(rows[i], s)))
        const next = { ...data, [key]: { bubble, sentences: Object.fromEntries(entries) } }
        await storage.write(page, JSON.stringify(next))
        pages.set(page, next)
      }
      return { rows: targets.map(s => readPredicates(entries.get(s), s)), skipped: !missing.length }
    })
    pending.set(page, task)
    try { return await task } finally { if (pending.get(page) === task) pending.delete(page) }
  }
  // Export reads only previously saved rows. Never start an analysis while packing.
  async function snapshot(page: number) {
    await pending.get(page)
    const loaded = pages.get(page)
    if (loaded) return loaded
    const raw = await storage.read(page)
    return raw ? JSON.parse(raw) as Page : {}
  }
  async function lookup(page: number, block: number, bubble: string, sentence: string, provider: AIProvider, language: AnalysisLanguage) {
    const data = await snapshot(page)
    const entry = data[`${provider}:${language}:${block}`]
    if (entry?.bubble !== bubble || !entry.sentences?.[sentence]) return undefined
    return readPredicates(entry.sentences[sentence], sentence)
  }
  return { fill, snapshot, lookup }
}
