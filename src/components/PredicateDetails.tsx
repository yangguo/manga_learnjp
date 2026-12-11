'use client'

import { useEffect, useRef, useState } from 'react'
import { fetchWithTimeout, CLIENT_ANALYSIS_FETCH_TIMEOUT_MS } from '@/lib/fetch-timeout'
import { readPredicates, type Predicate } from '@/lib/predicates'
import type { AIProvider, AnalysisLanguage } from '@/lib/types'

interface Props {
  sentence: string
  language: AnalysisLanguage
  provider: AIProvider
  cache: Map<string, Predicate[]>
  cacheKey: string
  load?: (signal: AbortSignal) => Promise<Predicate[]>
}

export default function PredicateDetails({ sentence, language, provider, cache, cacheKey, load }: Props) {
  const zh = language === 'zh'
  const [items, setItems] = useState(() => cache.get(cacheKey))
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  async function toggle() {
    if (pending.current) return
    if (items) { setOpen(!open); return }
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setFailed(false)
    try {
      if (load) {
        const parsed = await load(controller.signal)
        if (!controller.signal.aborted) {
          cache.set(cacheKey, parsed)
          setItems(parsed)
          setOpen(true)
        }
        return
      }
      const response = await fetchWithTimeout('/api/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sentence, analysisLanguage: language, provider, predicateOnly: true }),
        signal: controller.signal
      }, { timeoutMs: CLIENT_ANALYSIS_FETCH_TIMEOUT_MS })
      if (!response.ok) throw new Error('Predicate request failed')
      const parsed = readPredicates((await response.json()).predicates, sentence)
      if (controller.signal.aborted) return
      cache.set(cacheKey, parsed)
      setItems(parsed)
      setOpen(true)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return <section className="space-y-2 text-sm text-gray-100">
    <button type="button" className="rounded border border-white/20 p-2" onClick={toggle} disabled={loading} aria-expanded={open}>
      {loading ? (zh ? '正在分析谓语…' : 'Analyzing predicates…') : (zh ? '本句谓语' : 'Sentence predicates')}
    </button>
    {failed && <p role="alert">{zh ? '分析失败，点击本句谓语重试。' : 'Analysis failed. Select Sentence predicates to retry.'}</p>}
    {open && items?.length === 0 && <p>{zh ? '本句没有明确出现的谓语。' : 'No explicit predicate in this sentence.'}</p>}
    {open && items?.map((p, index) => <div key={index} className="space-y-1 rounded bg-white/5 p-3">
      <strong lang="ja">{p.surface}</strong>
      <p>{zh ? '原形' : 'Dictionary form'} · <span lang="ja">{p.lemma}</span></p>
      <p>{zh ? '活用' : 'Conjugation'} · {p.conjugation}</p>
      <p>{zh ? '本句含义' : 'Meaning here'} · {p.meaning}</p>
    </div>)}
  </section>
}
