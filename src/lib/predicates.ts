import { fetchWithTimeout } from './fetch-timeout'
import type { AnalysisLanguage } from './types'

export interface Predicate {
  surface: string
  lemma: string
  conjugation: string
  meaning: string
}

export function readPredicates(value: unknown, sentence: string): Predicate[] {
  if (!Array.isArray(value) || !value.every(p => p &&
    ['surface', 'lemma', 'conjugation', 'meaning'].every(k => typeof p[k] === 'string' && p[k].trim()) &&
    sentence.includes(p.surface))) throw new Error('Invalid predicate analysis')
  return value
}

export function readPredicateRows(value: unknown, targets: string[]): Predicate[][] {
  if (!Array.isArray(value) || value.length !== targets.length) throw new Error('Missing sentence analysis')
  return targets.map((target, index) => {
    if (value[index]?.id !== index) throw new Error('Unexpected sentence order')
    return readPredicates(value[index].predicates, target)
  })
}

export async function requestPredicates(url: string, model: string, key: string | undefined, sentence: string, language: AnalysisLanguage, targets?: string[]) {
  for (let attempt = 0; ; attempt++) {
    const result = await generatePredicates(url, model, key, sentence, language, targets, attempt > 0)
    const items = result.rows?.flat() ?? result.predicates ?? []
    const japaneseProse = (v: string) => /の(?:未然形|連用形|終止形|縮約|口語)|(?:動詞|助詞|助動詞)の|を(?:表す|示す)|である/.test(v.replace(/「[^」]*」/g, ''))
    if (language !== 'zh' || !items.some(p => japaneseProse(p.conjugation) || japaneseProse(p.meaning))) return result
    if (attempt) throw new Error('Expected Chinese predicate explanation')
  }
}

async function generatePredicates(url: string, model: string, key: string | undefined, sentence: string, language: AnalysisLanguage, targets: string[] | undefined, retryChinese: boolean) {
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: `Explain the explicit predicates of the supplied Japanese sentence in source order.
Return only JSON {"predicates":[{"surface":"exact inflected substring","lemma":"Japanese dictionary form","conjugation":"formation including contractions","meaning":"meaning in this sentence"}]}.
Include verbal, adjectival and copular predicates. Distinguish tense, aspect, polarity and voice where relevant.
For ambiguous readings explain the uncertainty. Never supply an omitted predicate. Use [] for fragments without a predicate.
Use the entire bubble to resolve the intended meaning, including repeated events, implied subjects and speaker attitude.
Maintain the same discourse referent across clauses unless context signals a change. A topicalized location or object is not necessarily the subject: for omitted subjects prefer a natural subjectless translation over inventing a speaker or a moving location.
For ～てる show the full ～ている form and explain the dropped い. Separate the form from its contextual meaning; avoid imposing European tense labels.
For an i-adjective + すぎる, describe the observable steps: remove final い, add すぎる. The result conjugates as a verb. Avoid unnecessary grammatical terminology.
Explain constructions such as んじゃないか as a whole; nominalizing の is not quotation. Prefer the contextual reading over listing theoretical alternatives.
Keep only Japanese forms and quotations in Japanese. Write ALL explanatory prose (including conjugation) in ${language === 'zh' ? 'Simplified Chinese' : 'English'}.
${targets ? 'For the supplied targets return {"rows":[{"id":0,"predicates":[...]}]} in target order. Each surface must occur verbatim inside its own target. Include rows with empty arrays.' : ''}
${retryChinese ? '上次活用说明夹杂日语说明文。请重新用简体中文讲解每一步，只在「」里保留日语原词或词形。' : ''}` },
        { role: 'user', content: targets ? JSON.stringify({ bubble: sentence, targets: targets.map((text, id) => ({ id, text })) }) : sentence }
      ]
    })
  })
  if (!response.ok) throw new Error(`Predicate analysis failed: ${response.status}`)
  const data = await response.json()
  const content = data.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error('Missing predicate analysis')
  const parsed = JSON.parse(content.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, ''))
  return targets ? { rows: readPredicateRows(parsed.rows, targets) } : { predicates: readPredicates(parsed.predicates, sentence) }
}
