import { filterAnalysesByPageIndex, getMokuroBlockText, matchesBubble, parseMokuroPageAnalysisCacheContent, serializeMokuroPageAnalysisCache } from './mokuro'
import { readPredicates, type Predicate } from './predicates'
import type { AnalysisResult, MokuroFile } from './types'

export function mergeShelfPage(book:MokuroFile,page:number,notes:Record<string,AnalysisResult>,raw:string,sourceTimestamp:number) {
  const parsed = parseMokuroPageAnalysisCacheContent(raw)
  if (parsed.pageIndex !== page || !book.pages[page]) throw Error('Wrong saved page')
  const merged = {...notes}
  for (const [key,value] of Object.entries(filterAnalysesByPageIndex(parsed.analyses,page))) {
    const block = book.pages[page].blocks[Number(key.split(':')[3])]
    if (!block || !matchesBubble(getMokuroBlockText(block),value)) continue
    const old = merged[key]
    const newer = !old || Date.parse(parsed.savedAt)>=sourceTimestamp ? value : old
    const older = newer === value ? old : value
    merged[key] = {...newer,sentences:newer.sentences.map(row=>{
      if (row.predicates !== undefined) return row
      const previous = older?.sentences.find(s=>s.sentence===row.sentence)
      try { return {...row,predicates:readPredicates(previous?.predicates,row.sentence)} }
      catch { return row }
    })}
  }
  return merged
}

export function mergePersistablePage(page:number,notes:Record<string,AnalysisResult>,previous?:string) {
  const current = JSON.parse(serializeMokuroPageAnalysisCache(page,notes))
  const old = previous ? parseMokuroPageAnalysisCacheContent(previous).analyses : {}
  current.analyses = {...old,...current.analyses}
  return JSON.stringify(current)
}

export function mergePredicatePage(book:MokuroFile,page:number,...sources:(string|null|undefined)[]) {
  const merged:Record<string,{bubble:string;sentences:Record<string,Predicate[]>}> = {}
  const compact = (value:string)=>value.replace(/\s/g,'')
  for (const raw of sources) {
    if (!raw) continue
    try {
      const data = JSON.parse(raw)
      for (const [key,entry] of Object.entries(data)) {
        const candidate = entry as {bubble:string;sentences:Record<string,unknown>}
        const match = /^(openai|openai-format):(zh|en):(\d+)$/.exec(key)
        const block = match && book.pages[page]?.blocks[Number(match[3])]
        if (!block || candidate?.bubble !== getMokuroBlockText(block)) continue
        const target = merged[key] ??= {bubble:candidate.bubble,sentences:Object.create(null) as Record<string,Predicate[]>}
        for (const [sentence,value] of Object.entries(candidate.sentences ?? {})) {
          if (!sentence.trim() || !compact(candidate.bubble).includes(compact(sentence)) || Object.prototype.hasOwnProperty.call(target.sentences,sentence)) continue
          try { target.sentences[sentence] = readPredicates(value,sentence) } catch { /* Ignore invalid supplement. */ }
        }
      }
    } catch { /* An invalid source is not allowed to erase valid entries. */ }
  }
  return JSON.stringify(merged)
}
