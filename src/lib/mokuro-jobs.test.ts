import { expect, it } from 'vitest'
import { planBookJobs, runPageJobs } from './mokuro-jobs'
import type { AnalysisResult, MokuroFile } from './types'

const book = { pages: [{ blocks: ['前','．．．','見た。','後'].map(text=>({lines:[text]})) }] } as MokuroFile
const result = (text: string) => ({ extractedText:text, sentences:[{
  sentence:text, translation:'译文', words:[], grammar:[], context:'', predicates:[]
}], provider:'openai-format', analysisVersion:2, summary:'', translation:'译文' } as AnalysisResult)
const key = 'openai-format:zh:0:0'
const plan = (entries:Record<string, AnalysisResult>, refresh = false) =>
  planBookJobs(book, 0, entries, {provider:'openai-format',language:'zh',refresh})

it('skips punctuation and valid hits, offers older entries only on refresh, repairs mismatches', () => {
  const entries = { [key]:{ ...result('前'), analysisVersion:undefined }, 'openai-format:zh:0:2':result('bad') }
  expect(plan(entries).map(j=>j.blockIndex)).toEqual([2,3])
  expect(plan(entries,true).map(j=>j.blockIndex)).toEqual([0,2,3])
  expect(plan(entries)[0].neighbors).toEqual(['前','．．．','後'])
})

it('checkpoints successes even if another request fails, resuming only unfinished work', async () => {
  const saved: Record<string, AnalysisResult> = {}
  const failures = await runPageJobs(plan({}), 2, async job => {
    if (job.text === '見た。') throw Error('interrupted')
    return result(job.text)
  }, (job, value) => { saved[job.key] = value })
  expect(failures.map(j=>j.blockIndex)).toEqual([2])
  expect(plan(saved).map(j=>j.text)).toEqual(['見た。'])
})

it('stops scheduling on checkpoint failure and never reports a successful save', async () => {
  let calls=0
  await expect(runPageJobs(plan({}), 1, async job => { calls++; return result(job.text) },
    () => { throw Error('full') })).rejects.toThrow('full')
  expect(calls).toBe(1)
})
