import { runConcurrentTasks } from './concurrency'
import { createMokuroAnalysisCacheKey, getMokuroBlockText, hasDialogue, matchesBubble, nearbyText, shouldAnalyze } from './mokuro'
import type { AIProvider, AnalysisLanguage, AnalysisResult, MokuroFile } from './types'

export type BookJob = { key: string; blockIndex: number; text: string; neighbors: string[] }

export function planBookJobs(book: MokuroFile, pageIndex: number, entries: Record<string, AnalysisResult>,
  options: { provider: AIProvider; language: AnalysisLanguage; refresh: boolean }): BookJob[] {
  const page = book.pages[pageIndex]
  return page.blocks.flatMap((block, blockIndex) => {
    const text = getMokuroBlockText(block)
    if (!hasDialogue(text)) return []
    const key = createMokuroAnalysisCacheKey({ ...options, pageIndex, blockIndex })
    const entry = entries[key]
    if (entry && matchesBubble(text, entry) && !(options.refresh && shouldAnalyze(entry, 'older'))) return []
    return [{ key, blockIndex, text, neighbors: nearbyText(page, blockIndex) }]
  })
}

// The synchronous checkpoint serializes writes even when requests overlap.
// A write error is fatal; model failures remain eligible on the next run.
export async function runPageJobs(jobs: BookJob[], concurrency: number,
  request: (job: BookJob) => Promise<AnalysisResult>,
  checkpoint: (job: BookJob, result: AnalysisResult) => void,
  stopped = () => false) {
  let fatal: unknown
  const results = await runConcurrentTasks({
    items: jobs, concurrency,
    shouldContinue: () => !fatal && !stopped(),
    task: async job => {
      const result = await request(job)
      if (!matchesBubble(job.text, result)) throw new Error('Incomplete result')
      if (!fatal) {
        try { checkpoint(job, result) } catch (error) { fatal = error }
      }
    }
  })
  if (fatal) throw fatal
  return results.flatMap(r => r.status === 'rejected' ? [r.item] : [])
}
