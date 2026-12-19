import { expect, it } from 'vitest'
import { mergeShelfPage, mergePredicatePage, mergePersistablePage } from './mokuro-library-merge'
import { parseMokuroFileContent } from './mokuro'
import type { AnalysisResult } from './types'

const book = parseMokuroFileContent(JSON.stringify({pages:[{img_path:'a.jpg',img_width:10,img_height:10,blocks:[{box:[0,0,1,1],lines:['見た。']}]}]}))
const key = 'openai-format:zh:0:0'
const result = (translation:string, sentence='見た。'):AnalysisResult => ({
  provider:'openai-format',extractedText:sentence,translation,summary:'',
  sentences:[{sentence,translation,words:[],grammar:[],context:''}]
})
it('keeps the saved version and merges only matching predicates',()=>{
  const old = result('旧')
  old.sentences[0].predicates = [{surface:'見た',lemma:'見る',conjugation:'过去式',meaning:'看了'}]
  const saved = result('新')
  const raw = JSON.stringify({version:3,pageIndex:0,savedAt:'2026-12-19',analyses:{[key]:saved}})
  const merged = mergeShelfPage(book,0,{[key]:old},raw,0)
  expect(merged[key].translation).toBe('新')
  expect(merged[key].sentences[0].predicates).toEqual(old.sentences[0].predicates)
})
it('rejects a saved entry with mismatched source or index',()=>{
  const raw = JSON.stringify({version:3,pageIndex:0,savedAt:'2026-12-19',analyses:{[key]:result('错','行く。')}})
  expect(mergeShelfPage(book,0,{[key]:result('原')},raw,0)[key].translation).toBe('原')
})

it('retains old notes when calibration failed',()=>{
  const old = result('旧')
  const raw = JSON.stringify({version:3,pageIndex:0,analyses:{[key]:old}})
  const next = result('新')
  expect(JSON.parse(mergePersistablePage(0,{[key]:next},raw)).analyses[key].translation).toBe('旧')
})

it('merges valid supplements without replacing saved rows',()=>{
  const prior = {surface:'見た',lemma:'見る',conjugation:'过去式',meaning:'看了'}
  const a = JSON.stringify({'openai-format:zh:0':{bubble:'見た。',sentences:{'見た。':[prior]}}})
  const b = JSON.stringify({'openai-format:zh:0':{bubble:'見た。',sentences:{'見た。':[],'見た': [{...prior,meaning:'看见'}],'行く':[prior]}}})
  const merged = JSON.parse(mergePredicatePage(book,0,a,b))
  expect(merged['openai-format:zh:0'].sentences).toEqual({'見た。':[prior],'見た':[{...prior,meaning:'看见'}]})
})
