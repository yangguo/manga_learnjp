import { afterEach, expect, it, vi } from 'vitest'
import { createPredicatePages, missingPredicateTargets } from './mokuro-predicates'

it('never backfills embedded results, even for a sentence with no explicit predicate', () => {
  expect(missingPredicateTargets('え？見た。', [
    { sentence: 'え？', predicates: [] }, { sentence: '見た。' }
  ])).toEqual(['見た。'])
  expect(missingPredicateTargets('え？', [{ sentence: 'え？', predicates: [] }])).toEqual([])
})

afterEach(() => vi.unstubAllGlobals())

it('replaces an invalid cached predicate without reanalyzing valid neighboring rows', async () => {
  const bubble = 'え？見た。'
  const storage = {
    read: async () => JSON.stringify({ 'openai:zh:1': { bubble, sentences: { 'え？': [], '見た。': [{ surface: '違う' }] } } }),
    write: vi.fn(async () => {})
  }
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body)).targets).toEqual(['見た。'])
    return Response.json({ rows: [[]] })
  })
  vi.stubGlobal('fetch', fetcher)
  const result = await createPredicatePages(storage).fill(0, 1, bubble, ['え？', '見た。'], 'openai', 'zh')
  expect(result.rows).toEqual([[], []])
  expect(fetcher).toHaveBeenCalledOnce()
})

it('reopens a saved page, requests only missing sentences with full context, and caches empty answers', async () => {
  const files = new Map<number, string>()
  const storage = {
    read: async (page: number) => files.get(page) ?? null,
    write: async (page: number, data: string) => { files.set(page, data) }
  }
  const calls: { text: string; targets: string[] }[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push(body)
    return Response.json({ rows: body.targets.map(() => []) })
  })
  const bubble = 'ロバート？ねえ聞いてる'
  const args = [23, 13, bubble] as const
  await createPredicatePages(storage).fill(...args, ['ロバート？'], 'openai-format', 'zh')
  const reopened = createPredicatePages(storage)
  const targets = ['ロバート？', 'ねえ聞いてる']
  const fill = () => reopened.fill(...args, targets, 'openai-format', 'zh')
  expect((await Promise.all([fill(), fill()])).map(r => r.skipped)).toEqual([false, true])
  expect(calls.map(c => [c.text, c.targets])).toEqual([[bubble, ['ロバート？']], [bubble, ['ねえ聞いてる']]])
  expect(Array.from(files.keys())).toEqual([23])
})

it('reads a standalone predicate without requests, ignoring another bubble at the same index', async () => {
  const store = createPredicatePages({
    read: async () => JSON.stringify({ 'openai:zh:0': { bubble:'見た。', sentences:{ '見た。':[] } } }),
    write: async () => { throw Error('unexpected write') }
  })
  expect(await store.lookup(0, 0, '見た。', '見た。', 'openai', 'zh')).toEqual([])
  expect(await store.lookup(0, 0, 'また見た。', '見た。', 'openai', 'zh')).toBeUndefined()
})
