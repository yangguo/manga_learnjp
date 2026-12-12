import { expect, it } from 'vitest'
import { planMokuroDirectoryImport, readCachedNotes, matchesBubble, nearbyText, queuePageWrites, parseMokuroPageAnalysisCacheContent, pageSnapshot, firstDialogue, shouldAnalyze } from './mokuro'
import { getSentenceHighlights } from './sentence-highlights'
import type { SentenceAnalysis, MokuroPage, AnalysisResult } from './types'

it('refuses ambiguous books before matching page names', () => {
  expect(() => planMokuroDirectoryImport([{name:'A.mokuro'}, {name:'B.mokuro'}])).toThrow()
})

it('rejects dropped dialogue but accepts OCR wrapping', () => {
  const row = { context:'', sentence:'何してる？', words:[], grammar:[], translation:'干嘛？' }
  expect(matchesBubble('何し\nてる？', { extractedText:'何してる？', sentences:[row] })).toBe(true)
  expect(matchesBubble('何してる？', { extractedText:'何してる？', sentences:[{...row, sentence:'？'}] })).toBe(false)
})

it('passes neighbors, not the target itself', () => {
  const page = { blocks:['年齢','むっつ','６歳'].map(text => ({lines:[text]})) } as MokuroPage
  expect(nearbyText(page, 1)).toEqual(['年齢','６歳'])
})

it('marks both halves without marking unrelated earlier occurrences', () => {
  const parts = getSentenceHighlights({sentence:'でもいくら子供でも', words:[], grammar:[{
    pattern:'いくら～でも', surfaceParts:['いくら','でも'], explanation:'让步', example:''
  }]} as SentenceAnalysis)
  expect(parts.filter(p=>p.grammar).map(p=>p.text)).toEqual(['いくら','でも'])
})

it('orders overlapping saves even after a failed write', async () => {
  const save = queuePageWrites()
  const log: number[] = []
  const first = save(0, async () => { await Promise.resolve(); log.push(1); throw Error('quota') })
  const second = save(0, async () => { log.push(2) })
  await expect(first).rejects.toThrow('quota')
  await second
  expect(log).toEqual([1,2])
})

it('counts malformed page records instead of silently overlooking them', () => {
  expect(parseMokuroPageAnalysisCacheContent(JSON.stringify({
    version: 1, pageIndex: 0, analyses: { bad: null }
  })).invalidCount).toBe(1)
})

it('isolates dictionary failures by page without replacing a bad page with an empty file', () => {
  const ready = { status: 'ready', persistable: true }
  const cache = {
    'openai:zh:0:0': { jlptCalibration: ready, grammarCalibration: ready },
    'openai:zh:1:0': {}
  } as Record<string, AnalysisResult>
  expect(Object.keys(pageSnapshot(0, cache))).toEqual(['openai:zh:0:0'])
  expect(() => pageSnapshot(1, cache)).toThrow()
})

it('refuses ambiguous image names instead of showing the last unrelated match', () => {
  expect(() => planMokuroDirectoryImport([
    {name:'one.mokuro'}, {name:'001.jpg', webkitRelativePath:'a/001.jpg'},
    {name:'001.jpg', webkitRelativePath:'b/001.jpg'}
  ])).toThrow()
})

it('refreshes only older analyses, never gaps, current or future versions', () => {
  expect(shouldAnalyze(undefined, 'missing')).toBe(true)
  expect(shouldAnalyze(undefined, 'older')).toBe(false)
  expect(shouldAnalyze({}, 'older')).toBe(true)
  expect(shouldAnalyze({}, 'missing')).toBe(false)
  expect(shouldAnalyze({ analysisVersion: 2 }, 'older')).toBe(false)
  expect(shouldAnalyze({ analysisVersion: 3 }, 'older')).toBe(false)
})

it('opens dialogue after punctuation without removing the punctuation choice', () => {
  expect(firstDialogue(['．．．！？','何してる？'])).toBe(1)
  expect(firstDialogue(['！？'])).toBe(0)
})

it('can read a portable note from another provider, never from a different language or in write mode', () => {
  const other = { translation: '你好' } as AnalysisResult
  const cache = { 'openai-format:zh:1:2': other }
  expect(readCachedNotes(cache, 'openai:zh:1:2', true)).toBe(other)
  expect(readCachedNotes(cache, 'openai:en:1:2', true)).toBeUndefined()
  expect(readCachedNotes(cache, 'openai:zh:1:2', false)).toBeUndefined()
  expect(readCachedNotes(cache, 'openai-format:zh:1:2', false)).toBe(other)
})
