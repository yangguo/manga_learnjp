'use client'

import { motion } from 'framer-motion'
import type { ReactNode } from 'react'
import type { getHighlightStyles } from '@/lib/sentence-highlights'
import { BookOpen, Loader2, Quote, Sparkles, Star } from 'lucide-react'
import toast from 'react-hot-toast'
import { getGrammarNotes, getVocabularyInTextOrder, type GrammarNote } from '@/lib/analysis-order'
import { isPersistableAnalysis } from '@/lib/jlpt-calibration'
import { useWordBankStore } from '@/lib/word-bank-store'
import { useGrammarBankStore } from '@/lib/grammar-bank-store'
import { toSavedGrammar } from '@/lib/grammar-bank'
import JLPTBadge from '@/components/JLPTBadge'
import type { AnalysisLanguage, AnalysisResult, WordAnalysis } from '@/lib/types'

interface MokuroAnalysisPanelProps {
  analysisResult: AnalysisResult | null
  isAnalyzing: boolean
  selectedText: string | null
  language: AnalysisLanguage
  hideSelectedText?: boolean
  showTranslation?: boolean
  compact?: boolean
  highlightStyles?: ReturnType<typeof getHighlightStyles>
}

const UI_TEXT = {
  zh: {
    selectedText: '选中文本',
    noTextSelected: '未选择文本',
    noTextSelectedBody: '点击页面上的文字框查看翻译、词汇和语法解析。',
    analyzing: '分析中...',
    analyzingBody: '正在提取所选文本的词汇和语法结构。',
    ready: '等待分析',
    readyBody: '选中文本的分析结果会显示在这里。',
    translation: '翻译',
    vocabulary: '词汇',
    item: '项',
    noVocabulary: '当前文本没有需要显示的词汇。',
    grammar: '语法与活用',
    pattern: '个语法点',
    noGrammar: '没有需要特别学习的语法点。',
    example: '例句',
    jlptUnavailable: 'JLPT 词表暂不可用，当前定级不会写入缓存。',
    grammarSaveError: '保存语法失败，请重试。'
  },
  en: {
    selectedText: 'Selected text',
    noTextSelected: 'No text selected',
    noTextSelectedBody: 'Click a text box to see translation, vocabulary, and grammar analysis.',
    analyzing: 'Analyzing...',
    analyzingBody: 'Extracting vocabulary and grammar patterns from the selected text.',
    ready: 'Ready to analyze',
    readyBody: 'Analysis results will appear here once the selected text has been processed.',
    translation: 'Translation',
    vocabulary: 'Vocabulary',
    item: 'item',
    noVocabulary: 'No vocabulary to display in this selection.',
    grammar: 'Grammar and conjugation',
    pattern: 'pattern',
    noGrammar: 'No grammar patterns need special focus in this selection.',
    example: 'Example',
    jlptUnavailable: 'JLPT data is unavailable. Current classifications will not be saved.',
    grammarSaveError: 'Could not save grammar. Please try again.'
  }
} satisfies Record<AnalysisLanguage, Record<string, string>>

function LearningSection({ compact, title, count, unit, icon, children }: {
  compact: boolean; title: string; count: number; unit: string; icon: ReactNode; children: ReactNode
}) {
  if (compact && !count) return null
  return <section className={compact ? 'border-t border-white/10 pt-2' : 'rounded-2xl border border-white/10 bg-white/5 p-4'}>
    <div className={compact ? 'flex items-center gap-2 text-xs' : 'mb-3 flex items-center gap-2'}>
      {!compact && icon}<h3 className="font-semibold text-white">{title}</h3>
      <span className="ml-auto text-xs text-gray-500">{count} {unit}</span>
    </div>
    {children}
  </section>
}

export default function MokuroAnalysisPanel({
  analysisResult,
  isAnalyzing,
  selectedText,
  language,
  hideSelectedText = false,
  showTranslation = true,
  highlightStyles,
  compact = false
}: MokuroAnalysisPanelProps) {
  const t = UI_TEXT[language]
  const selectedTextHeader = !hideSelectedText && selectedText ? (
    <div className="rounded-2xl border border-white/10 bg-gray-950/40 p-3">
      <p className="text-xs text-gray-500">{t.selectedText}</p>
      <p className="font-japanese text-sm font-medium text-white">{selectedText}</p>
    </div>
  ) : null

  // When hideSelectedText is set, the caller (e.g. TextViewer) wants the full
  // analysis rendered directly with no "select a block" interaction, so the
  // empty-state prompt below does not apply even without a selectedText.
  if (!selectedText && !hideSelectedText) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-center">
        <Quote className="mx-auto mb-3 h-8 w-8 text-gray-500" />
        <h3 className="font-semibold text-white">{t.noTextSelected}</h3>
        <p className="mt-1 text-sm text-gray-400">
          {t.noTextSelectedBody}
        </p>
      </div>
    )
  }

  if (isAnalyzing) {
    return (
      <div className="space-y-4">
        {selectedTextHeader}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="rounded-2xl border border-white/10 bg-white/5 p-6 text-center"
        >
          <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-purple-300" />
          <h3 className="font-semibold text-white">{t.analyzing}</h3>
          <p className="mt-1 text-sm text-gray-400">
            {t.analyzingBody}
          </p>
        </motion.div>
      </div>
    )
  }

  if (!analysisResult) {
    return (
      <div className="space-y-4">
        {selectedTextHeader}
        <div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-center">
          <Sparkles className="mx-auto mb-3 h-8 w-8 text-gray-500" />
          <h3 className="font-semibold text-white">{t.ready}</h3>
          <p className="mt-1 text-sm text-gray-400">
            {t.readyBody}
          </p>
        </div>
      </div>
    )
  }

  const vocabulary = getVocabularyInTextOrder(analysisResult.sentences)
  const persistJLPT = isPersistableAnalysis(analysisResult)

  const learningGrammar = analysisResult.sentences.flatMap(getGrammarNotes)

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className={compact ? 'space-y-2 rounded-xl border border-white/10 bg-gray-950/40 p-2.5' : 'space-y-4'}
    >
      {(!hideSelectedText && selectedText) || (showTranslation && analysisResult.translation) ? (
        <section className={compact ? undefined : 'rounded-2xl border border-white/10 bg-gray-950/40 p-3'}>
          {!hideSelectedText && selectedText && (
            <>
              <p className="mb-1 text-xs text-gray-500">{t.selectedText}</p>
              <p className="font-japanese text-base font-medium leading-relaxed text-white">{selectedText}</p>
            </>
          )}
          {showTranslation && analysisResult.translation && (
            <div className={!hideSelectedText && selectedText ? 'mt-2 border-t border-white/10 pt-2' : ''}>
              <p className="mb-1 text-xs text-gray-500">{t.translation}</p>
              <p className="text-sm leading-relaxed text-gray-100">
                {analysisResult.translation}
              </p>
            </div>
          )}
        </section>
      ) : null}

      {analysisResult.jlptCalibration?.status === 'error' && (
        <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {t.jlptUnavailable}
        </p>
      )}

      <LearningSection compact={compact} title={t.vocabulary} count={vocabulary.length} unit={t.item + (language === 'en' && vocabulary.length !== 1 ? 's' : '')} icon={<BookOpen size={16} className="text-amber-300" />}>
        {vocabulary.length > 0 ? (
          <ul className={compact ? 'divide-y divide-white/10' : 'mt-3 space-y-2'}>
            {vocabulary.map((word, index) => (
              <VocabularyCard
                key={`${word.word}-${word.reading}-${index}`}
                word={word}
                highlight={highlightStyles?.words.get(word.word)}
                language={language}
                sourceSentence={selectedText}
                persistJLPT={persistJLPT}
                compact={compact}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-3 rounded-lg border border-white/10 bg-gray-950/40 p-3 text-sm text-gray-400">
            {t.noVocabulary}
          </p>
        )}
      </LearningSection>

      <LearningSection compact={compact} title={t.grammar} count={learningGrammar.length} unit={t.pattern + (language === 'en' && learningGrammar.length !== 1 ? 's' : '')} icon={<Sparkles size={16} className="text-purple-300" />}>
        {learningGrammar.length > 0 ? (
          <ul className={compact ? 'divide-y divide-white/10' : 'mt-3 space-y-2'}>
            {learningGrammar.map((pattern, index) => (
              <GrammarCard
                key={`${pattern.pattern}-${index}`}
                pattern={pattern}
                highlight={highlightStyles?.grammar.get(pattern.label)}
                language={language}
                sourceSentence={selectedText}
                exampleLabel={t.example}
                saveError={t.grammarSaveError}
                compact={compact}
              />
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border border-white/10 bg-gray-950/40 p-3 text-sm text-gray-400">
            {t.noGrammar}
          </p>
        )}
      </LearningSection>
    </motion.div>
  )
}

const compactNoteClass = 'py-1.5 text-sm leading-snug focus:rounded-md focus:bg-cyan-300/10 focus:outline focus:outline-2 focus:outline-cyan-300'

function GrammarCard({
  highlight,
  pattern,
  language,
  sourceSentence,
  exampleLabel,
  saveError,
  compact
}: {
  pattern: GrammarNote
  highlight?: string
  language: AnalysisLanguage
  sourceSentence: string | null
  exampleLabel: string
  saveError: string
  compact: boolean
}) {
  const { predicate, label } = pattern
  const saved = useGrammarBankStore(state => state.isSaved(pattern.pattern))
  const toggleGrammar = useGrammarBankStore(state => state.toggleGrammar)
  const handleToggle = () => {
    void toggleGrammar(toSavedGrammar(pattern, sourceSentence, language, new Date().toISOString()))
      .catch(() => toast.error(saveError))
  }

  return (
    <li data-grammar-note={highlight && label} tabIndex={highlight ? -1 : undefined}
      className={compact ? compactNoteClass : 'rounded-lg border border-white/10 bg-gray-950/40 p-3'}>
      <div className={compact ? 'flex items-center justify-between gap-2' : 'flex items-start justify-between gap-3'}>
        <p className="min-w-0 break-words font-japanese font-semibold text-white">
          <span className={highlight}>{label}</span>
          {predicate && <span className="ml-2 rounded bg-violet-400/15 px-1 text-xs font-normal text-violet-200">{language === 'zh' ? '谓语' : 'Predicate'}</span>}
          {predicate && label !== pattern.pattern && <span className="ml-2 text-xs font-normal text-gray-400">{pattern.pattern}</span>}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <JLPTBadge classification={pattern.jlpt} language={language} />
          <button
            type="button"
            onClick={handleToggle}
            aria-label={saved ? 'Remove grammar from collection' : 'Save grammar to collection'}
            aria-pressed={saved}
            className={`rounded-full p-1 transition-colors hover:bg-white/10 ${
              saved ? 'text-amber-300' : 'text-gray-500'
            }`}
          >
            <Star size={16} className={saved ? 'fill-current' : ''} />
          </button>
        </div>
      </div>
      {predicate ? (
        <div className="break-words text-sm text-gray-100">
          <p><span className="mr-1 text-xs text-gray-400">{language === 'zh' ? '原形' : 'Base'}</span><span lang="ja">{predicate.lemma}</span> · {predicate.meaning}</p>
          {pattern.explanation && pattern.explanation !== predicate.meaning && <p>{pattern.explanation}</p>}
          <p><span className="mr-1 text-xs text-gray-400">{language === 'zh' ? '活用' : 'Conjugation'}</span>{predicate.conjugation}</p>
        </div>
      ) : <p className={compact ? 'break-words text-gray-100' : 'mt-1 text-sm text-gray-100'}>{pattern.explanation}</p>}
      {pattern.example ? (
        <p className={compact ? 'mt-0.5 break-words text-xs text-gray-400' : 'mt-1 text-xs italic text-gray-500'}>
          {exampleLabel}: <span className="font-japanese text-gray-400">{pattern.example}</span>
        </p>
      ) : null}
    </li>
  )
}

interface VocabularyCardProps {
  highlight?: string
  word: WordAnalysis
  language: AnalysisLanguage
  sourceSentence: string | null
  persistJLPT: boolean
  compact: boolean
}

function VocabularyCard({ word, language, sourceSentence, persistJLPT, compact, highlight }: VocabularyCardProps) {
  return (
    <li data-word-note={highlight && word.word} tabIndex={highlight ? -1 : undefined}
      className={compact ? compactNoteClass : 'rounded-lg border border-white/10 bg-gray-950/40 p-3'}>
      <div className="flex items-start justify-between gap-3">
        <div className={compact ? 'min-w-0 break-words' : undefined}>
          <p className={compact ? 'font-japanese text-white' : 'font-japanese font-semibold text-white'}>
            <strong className={highlight}>{word.word}</strong>
            {compact && word.reading && word.reading !== word.word && <span className="ml-2 text-xs text-gray-400">{word.reading}</span>}
          </p>
          {compact ? (
            <p className="text-gray-100">{word.partOfSpeech && <span className="mr-2 text-xs text-gray-400">{word.partOfSpeech}</span>}{word.meaning}</p>
          ) : <p className="text-xs text-gray-400">{word.reading}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <JLPTBadge classification={word.jlpt} language={language} />
          <WordSaveButton
            word={word}
            sourceSentence={sourceSentence}
            persistJLPT={persistJLPT}
          />
        </div>
      </div>
      {!compact && <>
        <p className="mt-1 text-sm text-gray-100">{word.meaning}</p>
        <p className="mt-0.5 text-xs text-gray-500">{word.partOfSpeech}</p>
      </>}
    </li>
  )
}

interface WordSaveButtonProps {
  word: WordAnalysis
  sourceSentence: string | null
  persistJLPT: boolean
}

function WordSaveButton({ word, sourceSentence, persistJLPT }: WordSaveButtonProps) {
  const saved = useWordBankStore(state => state.isSaved(word.word, word.reading))
  const toggleWord = useWordBankStore(state => state.toggleWord)
  const handleToggle = () => {
    void toggleWord(word, sourceSentence, persistJLPT).catch(() => {
      toast.error('保存生词失败，请重试。')
    })
  }

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label={saved ? 'Remove from word bank' : 'Save to word bank'}
      aria-pressed={saved}
      className={`shrink-0 rounded-full p-1 transition-colors hover:bg-white/10 ${
        saved ? 'text-amber-300' : 'text-gray-500'
      }`}
    >
      <Star size={16} className={saved ? 'fill-current' : ''} />
    </button>
  )
}
