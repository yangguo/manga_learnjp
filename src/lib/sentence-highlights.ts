import type { SentenceAnalysis } from './types'
import { getGrammarNotes, grammarSurface } from './analysis-order'

const hasText = new RegExp('[\\p{L}\\p{N}]', 'u')

interface Highlight {
  word?: string
  grammar?: string
}

export function getSentenceHighlights({ sentence, words, grammar, predicates }: SentenceAnalysis, original = sentence) {
  // OCR can insert line breaks inside a word. Match without whitespace but
  // render the original characters, including their line breaks.
  const normalized = original.replace(/\s/g, '')
  if (normalized !== sentence.replace(/\s/g, '')) return []
  const spans = new Map<number, Highlight>()
  function mark(label: string, kind: keyof Highlight, parts: string[], repeat = false) {
    const ranges: [number, number][] = []
    let cursor = 0
    for (const part of parts) {
      if (typeof part !== 'string') return false
      const term = part.replace(/\s/g, '')
      if (!hasText.test(term)) return false
      let start = normalized.indexOf(term, cursor)
      if (start < 0) return false
      do {
        cursor = start + term.length
        ranges.push([start, cursor])
        start = normalized.indexOf(term, cursor)
      } while (repeat && start >= 0)
    }
    for (const [start, end] of ranges) {
      for (let i = start; i < end; i++) {
        const flags = spans.get(i) ?? {}
        flags[kind] ??= label
        spans.set(i, flags)
      }
    }
    return ranges.length > 0
  }
  words.forEach(({ word, surface }) => {
    if (!surface || !mark(word, 'word', [surface])) mark(word, 'word', [word], true)
  })
  getGrammarNotes({ grammar, predicates }).forEach(({ label, surfaceParts, predicate }) => {
    if (!predicate && Array.isArray(surfaceParts) && mark(label, 'grammar', surfaceParts)) return
    const term = grammarSurface(label)
    if (!/[〜～~…]/.test(term)) mark(label, 'grammar', [term], true)
  })
  const segments: (Highlight & { text: string })[] = []
  let index = 0
  for (const char of Array.from(original)) {
    const whitespace = /\s/.test(char)
    const { word, grammar } = whitespace ? {} : spans.get(index) ?? {}
    const previous = segments[segments.length - 1]
    if (previous && previous.word === word && previous.grammar === grammar) previous.text += char
    else segments.push({ text: char, word, grammar })
    if (!whitespace) index += char.length
  }
  return segments
}

export function getHighlightStyles(parts: Highlight[]) {
  const words = new Map<string, string>()
  const grammar = new Map<string, string>()
  const fills = [
    'bg-cyan-300/15 text-cyan-200', 'bg-amber-300/15 text-amber-200',
    'bg-emerald-300/15 text-emerald-200', 'bg-blue-300/15 text-blue-200'
  ]
  const lines = ['decoration-violet-300', 'decoration-rose-300', 'decoration-lime-300', 'decoration-orange-300']
  for (const part of parts) {
    if (part.word && !words.has(part.word)) {
      words.set(part.word, 'rounded-sm ' + fills[words.size % fills.length])
    }
    if (part.grammar && !grammar.has(part.grammar)) {
      grammar.set(part.grammar, 'underline decoration-2 underline-offset-4 ' + lines[grammar.size % lines.length])
    }
  }
  return { words, grammar }
}
