import { afterEach, expect, it, vi } from 'vitest'
import { readPredicates, requestPredicates } from './predicates'

const predicate = { surface: '食べてない', lemma: '食べる', conjugation: '食べていない的口语缩约', meaning: '还没吃' }

it('accepts explicit predicates and fragments without predicates', () => {
  expect(readPredicates([predicate], 'まだ食べてない。')).toEqual([predicate])
  expect(readPredicates([], 'あっ！')).toEqual([])
})

it('rejects missing fields and forms absent from the selected sentence', () => {
  expect(() => readPredicates([{ ...predicate, lemma: '' }], predicate.surface)).toThrow()
  expect(() => readPredicates([predicate], '食べた。')).toThrow()
  expect(() => readPredicates(undefined, '雨。')).toThrow()
})

afterEach(() => vi.unstubAllGlobals())

it('retries Japanese explanatory prose once in Chinese mode', async () => {
  const answer = (conjugation: string) => Response.json({ choices: [{ message: { content: JSON.stringify({
    rows: [{ id: 0, predicates: [{ ...predicate, conjugation }] }]
  }) } }] })
  const fetcher = vi.fn().mockResolvedValueOnce(answer('動詞の連用形')).mockResolvedValueOnce(answer('省略了「い」'))
  vi.stubGlobal('fetch', fetcher)
  const result = await requestPredicates('https://example.invalid', 'model', undefined, 'まだ食べてない。', 'zh', [predicate.surface])
  expect(result.rows?.[0][0].conjugation).toBe('省略了「い」')
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('gives a targeted supplement one unambiguous response schema and handles flat single-target replies', async () => {
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body)).messages[0].content
    expect(prompt).not.toContain('Return only JSON {"predicates"')
    expect(prompt).toContain('Return only JSON {"rows"')
    return Response.json({ choices: [{ message: { content: JSON.stringify({ predicates: [predicate] }) } }] })
  })
  vi.stubGlobal('fetch', fetcher)
  const result = await requestPredicates('https://example.invalid', 'model', undefined, 'え？まだ食べてない。', 'zh', ['まだ食べてない。'])
  expect(result.rows).toEqual([[predicate]])
  expect(fetcher).toHaveBeenCalledOnce()
})

it('reads a fenced response from a compatible chat endpoint', async () => {
  const content = ['```json', JSON.stringify({ predicates: [predicate] }), '```'].join('\n')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content } }] })))
  expect(await requestPredicates('https://example.invalid', 'model', undefined, predicate.surface, 'zh'))
    .toEqual({ predicates: [predicate] })
})
