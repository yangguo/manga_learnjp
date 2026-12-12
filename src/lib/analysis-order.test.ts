import { describe, expect, it } from 'vitest'
import { getGrammarNotes, getLearningGrammarInTextOrder, getVocabularyInTextOrder } from './analysis-order'
import type { SentenceAnalysis } from './types'

const sentence = (words: SentenceAnalysis['words']): Pick<SentenceAnalysis, 'words'> => ({ words })
const word = (value: string) => ({
  word: value,
  reading: value,
  meaning: value,
  partOfSpeech: 'test'
})

const grammarSentence = (grammar: SentenceAnalysis['grammar']): Pick<SentenceAnalysis, 'grammar'> => ({ grammar })
const grammar = (pattern: string) => ({
  pattern,
  explanation: pattern,
  example: pattern
})

it('folds an exact or suffix grammar match into a predicate without losing the original pattern or its example', () => {
  const predicate = { surface: '難しすぎる', lemma: '難しい', conjugation: '去掉い加すぎる', meaning: '太难' }
  const input = { grammar: [grammar('～すぎる'), grammar('んじゃないか')], predicates: [predicate] }
  expect(getGrammarNotes(input)).toMatchObject([
    { pattern: '～すぎる', example: '～すぎる', predicate, label: '難しすぎる' },
    { pattern: 'んじゃないか', label: 'んじゃないか' }
  ])
  expect(getGrammarNotes({ grammar: [], predicates: [predicate] })).toMatchObject([{ label: '難しすぎる', predicate }])
  expect(getGrammarNotes({ grammar: [grammar('難しすぎる')], predicates: [predicate] })).toHaveLength(1)
  expect(getGrammarNotes({ grammar: [grammar('～る')], predicates: [predicate] })).toHaveLength(2)
  expect(getGrammarNotes({ grammar: [grammar('形容词 + すぎる')], predicates: [predicate] })).toHaveLength(1)
})

it('preserves annotated legacy grammar as a single note with the predicate', () => {
  const predicate = { surface: '戻されてる', lemma: '戻す', conjugation: '被动＋ている', meaning: '被送回' }
  const pattern = '～されてる（口语缩略形）'
  expect(getGrammarNotes({ grammar: [grammar(pattern)], predicates: [predicate] }))
    .toMatchObject([{ pattern, label: '戻されてる', predicate }])
})

it('keeps the full sentence-ending construction instead of splitting its negative copula into a second note', () => {
  const predicate = { surface: 'じゃない', lemma: 'だ', conjugation: '口语缩约', meaning: '是不是' }
  expect(getGrammarNotes({ grammar: [grammar('んじゃないか')], predicates: [predicate] }))
    .toMatchObject([{ pattern: 'んじゃないか', label: 'んじゃないか' }])
})

describe('getVocabularyInTextOrder', () => {
  it('keeps sentence order and word order regardless of JLPT level', () => {
    const input = [
      sentence([{
        ...word('first'),
        jlpt: {
          level: 'N1',
          source: 'open-anki-jlpt-decks',
          datasetVersion: 'test',
          match: 'exact'
        }
      }]),
      sentence([
        {
          ...word('second'),
          jlpt: {
            level: 'N5',
            source: 'open-anki-jlpt-decks',
            datasetVersion: 'test',
            match: 'exact'
          }
        },
        word('third')
      ])
    ]

    expect(getVocabularyInTextOrder(input).map(item => item.word)).toEqual([
      'first',
      'second',
      'third'
    ])
  })

  it('returns a new array without mutating sentence word arrays', () => {
    const input = [sentence([word('one'), word('two')])]
    const snapshot = structuredClone(input)

    const result = getVocabularyInTextOrder(input)

    expect(result).not.toBe(input[0].words)
    expect(input).toEqual(snapshot)
  })
})

describe('getLearningGrammarInTextOrder', () => {
  it('keeps source order while filtering blank grammar patterns', () => {
    const input = [
      grammarSentence([grammar('first'), grammar('   ')]),
      grammarSentence([grammar('second'), grammar('third')])
    ]

    expect(getLearningGrammarInTextOrder(input).map(item => item.pattern)).toEqual([
      'first',
      'second',
      'third'
    ])
  })
})

it('links repeated constructions to the matching predicate even in reverse order', () => {
  const forms = ['戻されてる','移ってる']
  const notes = getGrammarNotes({
    predicates: forms.map(surface => ({surface, lemma:surface, meaning:'含义', conjugation:'活用'})),
    grammar: forms.slice().reverse().map(surface => ({...grammar('～てる'), surfaceParts:[surface]}))
  })
  expect(notes.map(note => note.label)).toEqual(['移ってる','戻されてる'])
})
