import { filterLearningGrammar } from './analysis-filters'
import type { Predicate } from './predicates'
import type { GrammarPattern, SentenceAnalysis, WordAnalysis } from './types'

export const getVocabularyInTextOrder = (
  sentences: Pick<SentenceAnalysis, 'words'>[]
): WordAnalysis[] => sentences.flatMap(sentence => sentence.words)

export const getLearningGrammarInTextOrder = (
  sentences: Pick<SentenceAnalysis, 'grammar'>[]
): GrammarPattern[] => filterLearningGrammar(sentences.flatMap(sentence => sentence.grammar))

export interface GrammarNote extends GrammarPattern {
  label: string
  predicate?: Predicate
}

export function grammarSurface(pattern: string) {
  return pattern.replace(/\s/g, '').replace(/^(?:普通形|名词|名詞|動詞|动词|[いな]?形容[词詞]|数量[词詞]|N|V|Adj)[+＋]/i, '')
    .replace(/[（(][^()（）]+[）)]$/, '').replace(/^[〜～~]+|[〜～~]+$/g, '')
}

// The label is the clickable surface; retain the dictionary pattern for JLPT and saving.
export function getGrammarNotes({ grammar, predicates }: Pick<SentenceAnalysis, 'grammar' | 'predicates'>): GrammarNote[] {
  const notes: GrammarNote[] = getLearningGrammarInTextOrder([{ grammar }]).map(g => ({ ...g, label: g.pattern }))
  const extra: GrammarNote[] = []
  for (const predicate of predicates ?? []) {
    const surface = predicate.surface.replace(/\s/g, '')
    if (surface === 'じゃない' && notes.some(note => grammarSurface(note.pattern) === 'んじゃないか')) continue
    const matched = notes.filter(note => !note.predicate).map(note => ({
      note, term: Array.isArray(note.surfaceParts) && note.surfaceParts.length && note.surfaceParts.every(p => typeof p === 'string')
        ? note.surfaceParts.join('').replace(/\s/g, '')
        : grammarSurface(note.pattern)
    })).filter(({ term }) => term === surface || (term.length >= 2 && surface.endsWith(term)))
      .sort((a, b) => b.term.length - a.term.length)[0]
    if (matched) {
      matched.note.predicate = predicate
      matched.note.label = predicate.surface
    } else {
      extra.push({ label: predicate.surface, pattern: predicate.surface, predicate, explanation: predicate.meaning, example: '' })
    }
  }
  return [...extra, ...notes]
}
