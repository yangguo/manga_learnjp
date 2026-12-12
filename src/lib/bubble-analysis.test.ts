import { afterEach, expect, it, vi } from 'vitest'
import { AIAnalysisService } from './ai-service'

import { runWithTransientAnalysisRetry } from './transient-analysis'

afterEach(() => vi.unstubAllGlobals())

const predicate = { surface: '見てる', lemma: '見る', conjugation: '見ている 的口语缩约', meaning: '正在看' }
const text = 'え？何？これ？\n見てる。'
const sentences = ['え？', '何？', 'これ？', '見てる。'].map((sentence, i) => ({
  sentence, words: [], grammar: [], translation: '译文', context: '', predicates: i === 3 ? [predicate] : []
}))
const service = new AIAnalysisService('test', { endpoint: 'https://example.invalid', model: 'test' }, { openai: { model: 'test' } })

function reply(rows: unknown[]) {
  const content = JSON.stringify({ extractedText: text, translation: '译文', summary: '', sentences: rows })
  const fetcher = vi.fn(async () => Response.json({ choices: [{ message: { content } }] }))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

it.each(['openai', 'openai-format'] as const)('keeps all sentences of a bubble in one %s request', async provider => {
  const fetcher = reply(sentences)
  const result = await service.analyzeText(text, provider, 'zh', true, true, ['六歳？'])
  expect(fetcher).toHaveBeenCalledTimes(1)
  const request = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body))
  expect(request.messages[1].content).toContain('predicates')
  expect(request.messages[1].content).toContain('見てる。')
  expect(request.messages[1].content).toContain('六歳？')
  expect(result.analysisVersion).toBe(2)
  expect(result.analysisModel).toBe('test')
  expect(result.sentences).toEqual(sentences)
})

it('rejects missing or invented predicates and truncated bubbles instead of caching them', async () => {
  for (const invalid of [undefined, [{ ...predicate, surface: '見ました' }], [{ ...predicate, meaning: '動詞の連用形' }], [{ ...predicate, conjugation: '「難しい」の「い」を取って「すぎる」を付けた形' }]]) {
    reply([...sentences.slice(0, 3), { ...sentences[3], predicates: invalid }])
    await expect(service.analyzeText(text, 'openai-format', 'zh', true, true)).rejects.toThrow()
  }
  reply(sentences.slice(0, 3))
  await expect(service.analyzeText(text, 'openai-format', 'zh', true, true)).rejects.toThrow()
})

it('recovers an empty provider reply but never retries an explicit refusal', async () => {
  const fetcher = reply(sentences)
  const analyze = () => runWithTransientAnalysisRetry(
    () => service.analyzeText(text, 'openai-format', 'zh', true, true), { delayMs: 0 })
  fetcher.mockResolvedValueOnce(Response.json({choices:[{message:{content:''}}]}))
  expect((await analyze()).sentences).toEqual(sentences)
  fetcher.mockResolvedValueOnce(Response.json({choices:[{message:{content:null, refusal:'blocked'}}]}))
  await expect(analyze()).rejects.toThrow()
})
