'use client'

import { useRef, useState, useSyncExternalStore } from 'react'
import { CheckCircle2, FileText, Search } from 'lucide-react'
import MokuroAnalysisPanel from '@/components/MokuroAnalysisPanel'
import { type AnalysisLanguage, type AnalysisResult, type SentenceAnalysis } from '@/lib/types'

const UI_TEXT = {
  zh: {
    title: '文本分析结果',
    subtitle: '选择一句日文，查看词汇和语法。',
    sentences: '句子列表',
    noSentences: '没有识别到句子，建议检查输入文本后重新分析。',
    block: '句子',
    show: '显示译文', hide: '收起译文', previous: '上一句', next: '下一句'
  },
  en: {
    title: 'Text Analysis',
    subtitle: 'Select a sentence to explore its vocabulary and grammar.',
    sentences: 'Sentences',
    noSentences: 'No sentences detected. Check your input and try analyzing again.',
    block: 'Sentence',
    show: 'Show translation', hide: 'Hide translation', previous: 'Previous sentence', next: 'Next sentence'
  }
} satisfies Record<AnalysisLanguage, Record<string, string>>

interface TextViewerProps {
  analysisResult: AnalysisResult
  language: AnalysisLanguage
}

const wideQuery = '(min-width: 1280px)' // Tailwind xl
const subscribeLayout = (update: () => void) => {
  const media = window.matchMedia(wideQuery)
  media.addEventListener('change', update)
  return () => media.removeEventListener('change', update)
}
const isWide = () => window.matchMedia(wideQuery).matches
const preferenceKey = 'text-reader-show-translation'

// Wrap a single SentenceAnalysis as an AnalysisResult so MokuroAnalysisPanel
// (which expects an AnalysisResult and would otherwise flatten every sentence
// via getVocabularyInTextOrder) renders only this one sentence's words/grammar.
const createSentenceAnalysisResult = (
  sentence: SentenceAnalysis,
  analysisResult: AnalysisResult
): AnalysisResult => ({
  extractedText: sentence.sentence,
  sentences: [sentence],
  translation: sentence.translation,
  summary: sentence.context || '',
  provider: analysisResult.provider,
  jlptCalibration: analysisResult.jlptCalibration,
  grammarCalibration: analysisResult.grammarCalibration
})

export default function TextViewer({ analysisResult, language }: TextViewerProps) {
  const t = UI_TEXT[language]
  const [selectedIndex, setSelectedIndex] = useState(0)
  const wide = useSyncExternalStore(subscribeLayout, isWide, () => false)
  const [showTranslation, setShowTranslation] = useState(() => {
    try { return localStorage.getItem(preferenceKey) === 'true' } catch { return false }
  })
  const sentenceButtons = useRef(new Map<number, HTMLButtonElement>())
  const navigate = (index: number) => {
    setSelectedIndex(index)
    requestAnimationFrame(() => {
      const button = sentenceButtons.current.get(index)
      button?.focus({ preventScroll: true })
      button?.scrollIntoView({ block: wide ? 'nearest' : 'start' })
    })
  }

  const effectiveSelectedIndex = analysisResult.sentences.length === 0
    ? null
    : Math.min(selectedIndex, analysisResult.sentences.length - 1)
  const selectedSentence = effectiveSelectedIndex == null ? null : analysisResult.sentences[effectiveSelectedIndex] ?? null
  const selectedAnalysis = selectedSentence ? createSentenceAnalysisResult(selectedSentence, analysisResult) : null
  const details = selectedSentence && selectedAnalysis && effectiveSelectedIndex !== null && (
    <div className="space-y-3 rounded-xl border border-white/10 bg-gray-950/40 p-3">
      {wide && <p lang="ja" className="whitespace-pre-wrap break-words font-japanese leading-relaxed text-white">{selectedSentence.sentence}</p>}
      <div className="flex flex-wrap items-center gap-2 text-sm text-white">
        <button type="button" className="rounded border border-white/20 p-2 disabled:opacity-40" disabled={effectiveSelectedIndex === 0} onClick={() => navigate(effectiveSelectedIndex - 1)}>{t.previous}</button>
        <button type="button" className="rounded border border-white/20 p-2 disabled:opacity-40" disabled={effectiveSelectedIndex === analysisResult.sentences.length - 1} onClick={() => navigate(effectiveSelectedIndex + 1)}>{t.next}</button>
        {selectedSentence.translation && (
          <button type="button" aria-expanded={showTranslation} className="rounded p-2 text-cyan-300" onClick={() => {
            setShowTranslation(!showTranslation)
            try { localStorage.setItem(preferenceKey, String(!showTranslation)) } catch { /* Session preference still applies. */ }
          }}>{showTranslation ? t.hide : t.show}</button>
        )}
      </div>
      <MokuroAnalysisPanel analysisResult={selectedAnalysis} selectedText={selectedSentence.sentence} isAnalyzing={false} language={language} hideSelectedText showTranslation={showTranslation} />
    </div>
  )

  return (
    <div className="w-full max-w-7xl mx-auto space-y-4">
      <div className="flex items-center gap-2 text-white">
        <FileText className="w-5 h-5 text-purple-400" />
        <div>
          <h2 className="text-lg font-semibold">{t.title}</h2>
          <p className="text-sm text-gray-400">{t.subtitle}</p>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <section className="min-w-0 rounded-2xl border border-white/10 bg-white/5 p-4">
          <div className="mb-3 flex items-center gap-2">
            <Search size={16} className="text-cyan-300" />
            <h3 className="font-semibold text-white">{t.sentences}</h3>
            <span className="ml-auto rounded-full border border-white/10 px-2 py-0.5 text-xs text-gray-400">
              {analysisResult.sentences.length}
            </span>
          </div>
          <div className="space-y-2 xl:max-h-[60vh] xl:overflow-auto xl:pr-1">
            {analysisResult.sentences.length > 0 ? analysisResult.sentences.map((sentence, index) => {
              const selected = effectiveSelectedIndex === index
              return (
                <div key={index}>
                <button
                  aria-current={selected || undefined}
                  ref={button => {
                    if (button) sentenceButtons.current.set(index, button)
                    else sentenceButtons.current.delete(index)
                  }}
                  type="button"
                  onClick={() => setSelectedIndex(index)}
                  className={`w-full rounded-lg border p-3 text-left transition-colors ${
                    selected
                      ? 'border-amber-300/70 bg-amber-400/20'
                      : 'border-white/10 bg-gray-950/40 hover:bg-white/10'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between text-xs text-gray-500">
                    <span>{t.block} {index + 1}</span>
                    {selected && <CheckCircle2 size={12} className="text-emerald-300" />}
                  </div>
                  <p lang="ja" className={`whitespace-pre-wrap break-words font-japanese leading-relaxed text-gray-100 ${selected ? '' : 'line-clamp-3 text-sm'}`}>
                    {sentence.sentence}
                  </p>
                </button>
                {selected && !wide && details}
                </div>
              )
            }) : (
              <p className="rounded-lg border border-white/10 bg-gray-950/40 p-3 text-sm text-gray-400">
                {t.noSentences}
              </p>
            )}
          </div>
        </section>

        {wide && details && <aside className="min-w-0 xl:sticky xl:top-4 xl:self-start">{details}</aside>}
      </div>
    </div>
  )
}
