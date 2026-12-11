import { afterEach, expect, it, vi } from 'vitest'
import { createPredicatePages } from './mokuro-predicates'

afterEach(() => vi.unstubAllGlobals())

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
