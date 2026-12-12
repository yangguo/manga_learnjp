import { expect, it } from 'vitest'
import { getHighlightStyles, getSentenceHighlights } from './sentence-highlights'

it('links adjacent terms to distinct styles and reuses the same style for repeats', () => {
  const parts = getSentenceHighlights({
    sentence: '昨日東京、昨日。難しすぎるんじゃないか？', translation: '', context: '',
    words: ['東京', '昨日', '昨日', '京都'].map(word => ({ word, reading: '', meaning: '', partOfSpeech: '' })),
    grammar: ['んじゃないか', '～すぎる'].map(pattern => ({ pattern, explanation: '', example: '' }))
  })
  const styles = getHighlightStyles(parts)
  expect(parts.filter(p => p.word).map(p => p.word)).toEqual(['昨日', '東京', '昨日'])
  expect(styles.words.size).toBe(2)
  expect(styles.words.get('昨日')).not.toBe(styles.words.get('東京'))
  expect(styles.grammar.size).toBe(2)
  expect(styles.grammar.get('～すぎる')).not.toBe(styles.grammar.get('んじゃないか'))
})

it('uses the inflected predicate and keeps the adjacent sentence ending clickable', () => {
  const parts = getSentenceHighlights({
    sentence: '難しすぎるんじゃないか', translation: '', context: '', words: [],
    predicates: [{ surface: '難しすぎる', lemma: '難しい', meaning: '太难', conjugation: '去掉い加すぎる' }],
    grammar: ['形容词 + すぎる', '普通形 + んじゃないか'].map(pattern => ({ pattern, explanation: '', example: '' }))
  })
  expect(parts.map(p => [p.text, p.grammar])).toEqual([['難しすぎる', '難しすぎる'], ['んじゃないか', '普通形 + んじゃないか']])
})

it('keeps OCR line breaks and skips mismatched source text', () => {
  const analysis = {
    sentence: '難しすぎる。', translation: '', context: '', words: [],
    grammar: [{ pattern: '～すぎる', explanation: '', example: '' }]
  }
  const source = '難しす\nぎる。'
  const parts = getSentenceHighlights(analysis, source)
  expect(parts.map(p => p.text).join('')).toBe(source)
  expect(parts.filter(p => p.grammar).map(p => p.text).join('')).toBe('すぎる')
  expect(getSentenceHighlights(analysis, '高すぎる。')).toEqual([])
})

it('preserves text and combines overlapping word and grammar marks', () => {
  const parts = getSentenceHighlights({
    sentence: '🍵難しすぎるんじゃないか？難しすぎる。',
    translation: '',
    context: '',
    words: [{ word: '難しすぎる', reading: '', meaning: '', partOfSpeech: '' }],
    grammar: ['～すぎる', 'んじゃないか', '難し〜ないか', '食べる', '？'].map(pattern => ({ pattern, explanation: '', example: '' }))
  })
  expect(parts.map(({ text }) => text).join('')).toBe('🍵難しすぎるんじゃないか？難しすぎる。')
  expect(parts.filter(p => p.word && p.grammar).map(p => p.text)).toEqual(['すぎる', 'すぎる'])
  expect(parts.filter(p => !p.word && p.grammar).map(p => p.text)).toEqual(['んじゃないか'])
})
