'use client'

import { ChangeEvent, CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  BookOpenCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Languages,
  Layers,
  Loader2,
  Search,
  Trash2,
  Volume2,
  X,
  Zap
} from 'lucide-react'
import toast from 'react-hot-toast'
import { createPortal } from 'react-dom'
import { useTranslationPreference, useWideReader } from './reader-preferences'
import type { Predicate } from '@/lib/predicates'
import { splitTextIntoSentences } from '@/lib/text-batching'
import { getHighlightStyles, getSentenceHighlights } from '@/lib/sentence-highlights'
import { createPredicatePages, missingPredicateTargets, predicatePageName } from '@/lib/mokuro-predicates'
import MokuroAnalysisPanel from '@/components/MokuroAnalysisPanel'
import { useMokuroKeyboardNav } from '@/components/useMokuroKeyboardNav'
import { useSpeech } from '@/components/useSpeech'
import { runWithBatchAwake } from '@/lib/batch-awake'
import { analyzeText } from '@/lib/client-api'
import { calibrateAnalysisRecord } from '@/lib/jlpt-calibration'
import { getJLPTDictionary } from '@/lib/jlpt-dictionary'
import { getJLPTGrammarDictionary } from '@/lib/jlpt-grammar-dictionary'
import { isSpeechCancellation, shouldRemoveVoice } from '@/lib/speech'
import {
  createMokuroProgressKey,
  restoreMokuroProgress,
  serializeMokuroProgress
} from '@/lib/mokuro-progress'
import { runConcurrentTasks } from '@/lib/concurrency'
import {
  MOKURO_ANALYSIS_CACHE_DIRNAME,
  nearbyText,
  shouldAnalyze,
  hasDialogue,
  firstDialogue,
  matchesBubble,
  queuePageWrites,
  pageSnapshot,
  clampPageRange,
  createMokuroAnalysisCacheKey,
  createMokuroImageLookup,
  filterAnalysesByPageIndex,
  findMokuroPageImageFile,
  getMokuroPageAnalysisConcurrency,
  getPageCacheFilename,
  getMokuroBlockText,
  isMokuroPageAnalysisComplete,
  parseMokuroAnalysisCacheContent,
  parseMokuroFileContent,
  parseMokuroPageAnalysisCacheContent,
  planMokuroDirectoryImport,
  serializeMokuroPageAnalysisCache,
  readCachedNotes,
  shouldStopMokuroRangeAfterPageAnalysis
} from '@/lib/mokuro'
import type { BookFile } from '@/lib/mokuro-archive'
import { browserLibrary, prepareLibraryBook, storedFiles, type LibraryBook, type LibraryMeta } from '@/lib/mokuro-library'
import { mergeShelfPage, mergePersistablePage, mergePredicatePage } from '@/lib/mokuro-library-merge'
import MokuroShelf from './MokuroShelf'
import { useAIProviderStore } from '@/lib/store'
import type { AnalysisLanguage, AnalysisResult, MokuroBlock, MokuroFile, MokuroPage } from '@/lib/types'

interface BrowserFileSystemWritableFileStream {
  write: (data: string) => Promise<void>
  close: () => Promise<void>
}

interface BrowserFileSystemFileHandle {
  kind: 'file'
  name: string
  getFile: () => Promise<File>
  createWritable: () => Promise<BrowserFileSystemWritableFileStream>
}

interface BrowserFileSystemDirectoryHandle {
  kind: 'directory'
  name: string
  values: () => AsyncIterableIterator<BrowserFileSystemHandle>
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<BrowserFileSystemDirectoryHandle>
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<BrowserFileSystemFileHandle>
  removeEntry: (name: string, options?: { recursive?: boolean }) => Promise<void>
}

type BrowserFileSystemHandle = BrowserFileSystemFileHandle | BrowserFileSystemDirectoryHandle

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<BrowserFileSystemDirectoryHandle>
}

interface SelectedMokuroBlock {
  pageIndex: number
  blockIndex: number
  text: string
}

interface PageBlock {
  block: MokuroBlock
  blockIndex: number
  text: string
}

interface BatchProgress {
  total: number
  completed: number
  skipped: number
  failed: number
  currentPage?: number
  totalPages?: number
}

interface BatchFailure {
  pageIndex: number
  blockIndex: number
  text: string
  error: string
}

type CacheStorageMode = 'directory' | 'browser'

const DIRECTORY_CACHE_DISPLAY_PATH = `${MOKURO_ANALYSIS_CACHE_DIRNAME}/page-*.json`

// Distance the analysis panel scrolls on each W/S keyboard shortcut.
const ANALYSIS_PANEL_SCROLL_STEP_PX = 160

const UI_TEXT = {
  zh: {
    title: 'Mokuro Reader',
    subtitle: '打开 ZIP 或单本漫画目录，点击气泡查看译文与解析。',
    selectedText: '选中文本',
    reanalyze: '重新分析',
    analyzing: '分析中...',
    focusHint: '点击页面文字框，在此处取词或查看解析。',
    chooseDirectory: '选择 Mokuro 目录',
    reset: '重置',
    pages: '页数',
    matchedImages: '匹配图片',
    blocks: '当前文本块',
    provider: '模型',
    cache: '缓存',
    language: '解释语言',
    chinese: '中文',
    english: 'English',
    page: '第',
    of: '页，共',
    previousPage: '上一页',
    nextPage: '下一页',
    analyzePage: '分析本页全部语句',
    analyzingPage: '正在分析本页...',
    ocrBlocks: 'OCR 文本块',
    emptyBlocks: '这一页没有 OCR 文本块。',
    noImageTitle: '没有匹配到页面图片',
    noImageBody: '目录中需要包含 Mokuro 引用的图片文件：',
    loadStartTitle: '打开漫画开始阅读',
    loadStartBody: 'ZIP 无需解压，默认只读缓存。也可选择包含 .mokuro 和页面图片的目录。',
    noText: '这个文本块没有内容。',
    savedDirectory: '已保存到目录缓存文件',
    savedBrowser: '已保存到浏览器本地缓存',
    loadedDirectory: '目录已加载',
    loadedCache: '已加载历史分析缓存',
    noCache: '暂无缓存',
    unsupportedWrite: '当前浏览器不能直接写回目录，分析结果会保存到浏览器本地缓存。',
    noJapaneseVoice: '未检测到日语语音，请在系统设置中安装日语语音包后再朗读。',
    voiceLabel: '音色',
    voiceAuto: '自动',
    voiceUnavailable: '该音色当前不可用，已从列表移除。',
    voiceValidationFailed: '无法验证该音色，请检查网络或浏览器语音权限后重试。',
    speechFailed: '朗读失败，请检查网络、系统音频或浏览器语音权限后重试。',
    batchComplete: '本页批量分析完成',
    analyzeRange: '批量分析范围',
    analyzingRange: '正在分析范围...',
    cancelBatch: '取消',
    fromPageLabel: '从第',
    toPageLabel: '页到第',
    rangeInvalid: '起始页不能大于结束页',
    rangeComplete: '范围批量分析完成',
    rangeCancelled: '已取消范围批量分析',
    pageIncomplete: '第 {page} 页还有 {count} 条语句未完成。重新运行会跳过已缓存内容。',
    rangeCompleteWithFailures: '范围批量分析完成，{count} 条语句失败。重新运行会重试失败项。',
    failedBlocksTitle: '失败语句',
    failedBlockMeta: '第 {page} 页 · block {block}',
    pageOf: '第 {current} / {total} 页'
  },
  en: {
    title: 'Mokuro Reader',
    subtitle: 'Open a ZIP or a single book folder. Tap a bubble for translation and notes.',
    selectedText: 'Selected text',
    reanalyze: 'Reanalyze',
    analyzing: 'Analyzing...',
    focusHint: 'Click a text box on the page to look up words or view analysis here.',
    chooseDirectory: 'Choose Mokuro Folder',
    reset: 'Reset',
    pages: 'Pages',
    matchedImages: 'Matched Images',
    blocks: 'Current Blocks',
    provider: 'Provider',
    cache: 'Cache',
    language: 'Explanation Language',
    chinese: '中文',
    english: 'English',
    page: 'Page',
    of: 'of',
    previousPage: 'Previous page',
    nextPage: 'Next page',
    analyzePage: 'Analyze All Text On Page',
    analyzingPage: 'Analyzing page...',
    ocrBlocks: 'OCR Blocks',
    emptyBlocks: 'This page has no OCR blocks.',
    noImageTitle: 'No matching page image',
    noImageBody: 'The folder needs to include the image referenced by Mokuro:',
    loadStartTitle: 'Open a book to start reading',
    loadStartBody: 'ZIPs open in cached-only mode. You can also choose a folder containing the .mokuro file and page images.',
    noText: 'This text block has no text.',
    savedDirectory: 'Saved to the folder cache file',
    savedBrowser: 'Saved to browser local cache',
    loadedDirectory: 'Directory loaded',
    loadedCache: 'Loaded saved analysis cache',
    noCache: 'No saved cache yet',
    unsupportedWrite: 'This browser cannot write back to the selected folder, so results are saved to browser local cache.',
    noJapaneseVoice: 'No Japanese voice found. Install a Japanese voice package in your system settings to hear sentences.',
    voiceLabel: 'Voice',
    voiceAuto: 'Auto',
    voiceUnavailable: 'This voice is unavailable and was removed from the list.',
    voiceValidationFailed: 'Could not validate this voice. Check your network or browser speech permissions and try again.',
    speechFailed: 'Speech failed. Check your network, system audio, or browser speech permissions and try again.',
    batchComplete: 'Page batch analysis complete',
    analyzeRange: 'Analyze range',
    analyzingRange: 'Analyzing range...',
    cancelBatch: 'Cancel',
    fromPageLabel: 'From page',
    toPageLabel: 'to page',
    rangeInvalid: 'Start page must not exceed end page',
    rangeComplete: 'Range batch analysis complete',
    rangeCancelled: 'Range batch analysis cancelled',
    pageIncomplete: 'Page {page} still has {count} unfinished sentences. Rerun to skip cached results.',
    rangeCompleteWithFailures: 'Range batch analysis finished with {count} failed sentences. Rerun to retry failures.',
    failedBlocksTitle: 'Failed sentences',
    failedBlockMeta: 'Page {page} · block {block}',
    pageOf: 'Page {current} / {total}'
  }
} satisfies Record<AnalysisLanguage, Record<string, string>>

const getBlockStyle = (block: MokuroBlock, page: MokuroPage): CSSProperties => {
  const [left, top, right, bottom] = block.box
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)

  return {
    left: `${(left / page.img_width) * 100}%`,
    top: `${(top / page.img_height) * 100}%`,
    width: `${(width / page.img_width) * 100}%`,
    height: `${(height / page.img_height) * 100}%`
  }
}

const getBrowserCacheKey = (mokuroName: string | null): string => {
  return `manga-learnjp:mokuro-analysis:${mokuroName ?? 'unknown'}`
}

const getErrorMessage = (error: unknown, fallback = 'Unknown error'): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

const isAbortError = (error: unknown): boolean => {
  return error instanceof DOMException && error.name === 'AbortError'
}

const createImportedFile = (file: File, relativePath?: string): BookFile => {
  const fileWithRelativePath = file as File & { webkitRelativePath?: string }

  return {
    read: async () => file,
    name: file.name,
    webkitRelativePath: relativePath || fileWithRelativePath.webkitRelativePath || file.name
  }
}

const collectDirectoryFiles = async (
  directoryHandle: BrowserFileSystemDirectoryHandle,
  prefix = ''
): Promise<BookFile[]> => {
  const files: BookFile[] = []

  for await (const entry of directoryHandle.values()) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name

    if (entry.kind === 'file') {
      const file = await entry.getFile()
      files.push(createImportedFile(file, relativePath))
    } else {
      files.push(...await collectDirectoryFiles(entry, relativePath))
    }
  }

  return files
}

function HighlightedSentence({ parts, styles, zh, jump }: {
  parts: ReturnType<typeof getSentenceHighlights>
  styles: ReturnType<typeof getHighlightStyles>
  zh: boolean
  jump: (kind: 'word' | 'grammar', label: string) => void
}) {
  const [chooser, setChooser] = useState<number | null>(null)
  return <span className="relative block" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setChooser(null)
  }}>
    {parts.map(({ text, word, grammar }, i) => {
      if (!word && !grammar) return text
      const both = word && grammar
      const wordStyle = word && styles.words.get(word)
      const grammarStyle = grammar && styles.grammar.get(grammar)
      const wordLabel = (zh ? '词汇：' : 'Word: ') + word
      const grammarLabel = (zh ? '语法：' : 'Grammar: ') + grammar
      return <span key={i}>
        <button type="button" data-word-highlight={word} data-grammar-highlight={grammar}
          aria-expanded={both ? chooser === i : undefined}
          title={both ? wordLabel + ' / ' + grammarLabel : word ? wordLabel : grammarLabel}
          className={['select-text text-left hover:bg-white/20 focus-visible:outline', wordStyle, grammarStyle].filter(Boolean).join(' ')}
          onClick={event => {
            if (both) {
              event.currentTarget.focus({ preventScroll: true })
              setChooser(chooser === i ? null : i)
            } else if (word) jump('word', word)
            else if (grammar) jump('grammar', grammar)
          }}>{text}</button>
        {chooser === i && word && grammar && (
          <span className="absolute inset-x-0 z-10 mt-8 flex flex-wrap gap-1 rounded-lg border border-white/20 bg-gray-900 p-1 text-sm text-white shadow-lg"
            onMouseDown={event => event.preventDefault()}>
            <button type="button" className="p-2" onClick={() => jump('word', word)}>
              {zh ? '词汇：' : 'Word: '}<span className={wordStyle}>{word}</span>
            </button>
            <button type="button" className="p-2" onClick={() => jump('grammar', grammar)}>
              {zh ? '语法：' : 'Grammar: '}<span className={grammarStyle}>{grammar}</span>
            </button>
          </span>
        )}
      </span>
    })}
  </span>
}

interface ReaderActions {
  onBookOpen: (open: boolean) => void
  onOpenWordBank: () => void
  onReview: () => void
}

export default function MokuroReader({ onBookOpen, onOpenWordBank, onReview }: ReaderActions) {
  const [moreOpen, setMoreOpen] = useState(false)
  const [mokuroFile, setMokuroFile] = useState<MokuroFile | null>(null)
  const [mokuroName, setMokuroName] = useState<string | null>(null)
  const [directoryName, setDirectoryName] = useState<string | null>(null)
  const [imageFiles, setImageFiles] = useState<BookFile[]>([])
  const [currentPageIndex, setCurrentPageIndex] = useState(0)
  const [selectedBlock, setSelectedBlock] = useState<SelectedMokuroBlock | null>(null)
  const [analysisCache, setAnalysisCache] = useState<Record<string, AnalysisResult>>({})
  const analysisCacheRef = useRef<Record<string, AnalysisResult>>({})
  const wide = useWideReader()
  const [sheetOpen, setSheetOpen] = useState(false)
  const sheetOrigin = useRef(0)
  const openSheet = () => {
    if (!wide && !sheetOpen) sheetOrigin.current = window.scrollY
    setSheetOpen(true)
  }
  const [sentenceIndex, setSentenceIndex] = useState<number | null>(null)
  const [showTranslation, toggleTranslation] = useTranslationPreference()
  const [supplement, setSupplement] = useState<{ key: string; predicates?: Predicate[]; failed?: boolean } | null>(null)
  const predicatePages = useRef<ReturnType<typeof createPredicatePages> | null>(null)
  const [analysisLanguage, setAnalysisLanguage] = useState<AnalysisLanguage>('zh')
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const [isBatchAnalyzing, setIsBatchAnalyzing] = useState(false)
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null)
  const [batchFailures, setBatchFailures] = useState<BatchFailure[]>([])
  const [batchRangeFrom, setBatchRangeFrom] = useState('1')
  const [batchRangeTo, setBatchRangeTo] = useState('1')
  const [cacheStorageMode, setCacheStorageMode] = useState<CacheStorageMode>('browser')
  const [cacheStatus, setCacheStatus] = useState<string>(UI_TEXT.zh.noCache)
  const [error, setError] = useState<string | null>(null)
  const zipInputRef = useRef<HTMLInputElement | null>(null)
  const [archiveStatus, setArchiveStatus] = useState('')
  const [shelf, setShelf] = useState<LibraryMeta[]>([])
  const [shelfError, setShelfError] = useState('')
  const [shelfId, setShelfId] = useState<string | null>(null)
  const [storageWarning, setStorageWarning] = useState('')
  const importBusy = useRef(false)
  const mounted = useRef(false)
  const shelfRevisions = useRef<{pages:Record<number,string>;predicates:Record<number,string>}>({pages:{},predicates:{}})
  useEffect(() => {
    mounted.current = true
    const batch = batchAbortControllerRef
    return () => { mounted.current = false; batch.current?.abort() }
  }, [])
  const [cacheOnly, setCacheOnly] = useState(false)
  const directoryInputRef = useRef<HTMLInputElement | null>(null)
  const bookVersion = useRef(0)
  const [queueWrite] = useState(queuePageWrites)
  const [quality, setQuality] = useState({ rejected: 0, errors: 0, pages: '' })
  const directoryHandleRef = useRef<BrowserFileSystemDirectoryHandle | null>(null)
  const cancelBatchRef = useRef(false)
  const speechHintShownRef = useRef(false)
  const analysisScrollRef = useRef<HTMLDivElement | null>(null)
  const batchAbortControllerRef = useRef<AbortController | null>(null)
  const { selectedProvider } = useAIProviderStore()
  const [voiceId, setVoiceId] = useState<string | null>(null)
  const {
    speak,
    cancel: cancelSpeech,
    supported: speechSupported,
    ready: speechReady,
    candidateVoices,
    validatingVoiceId,
    validateVoice
  } = useSpeech({ voiceId })
  const speakSelection = (text: string) => {
    if (!speechSupported || !text.trim()) return
    void speak(text).then(result => {
      if (result.started || isSpeechCancellation(result.reason)) return
      // Only hint once the browser has populated its list, so asynchronous
      // loading never creates a false warning.
      if (!speechReady || validatingVoiceId || speechHintShownRef.current) return

      speechHintShownRef.current = true
      toast(result.reason === 'no-voice'
        ? UI_TEXT[analysisLanguage].noJapaneseVoice
        : UI_TEXT[analysisLanguage].speechFailed)
    })
  }

  const t = UI_TEXT[analysisLanguage]

  const handleVoiceChange = (nextVoiceId: string) => {
    if (!nextVoiceId) {
      setVoiceId(null)
      return
    }

    void validateVoice(nextVoiceId).then(result => {
      if (result.started) {
        setVoiceId(nextVoiceId)
      } else if (isSpeechCancellation(result.reason) || result.reason === 'validation-in-progress') {
        return
      } else if (shouldRemoveVoice(result.reason)) {
        toast(UI_TEXT[analysisLanguage].voiceUnavailable)
      } else {
        toast(UI_TEXT[analysisLanguage].voiceValidationFailed)
      }
    })
  }

  const imageLookup = useMemo(() => createMokuroImageLookup(imageFiles), [imageFiles])

  const currentPage = mokuroFile?.pages[currentPageIndex] ?? null
  const currentImage = currentPage ? findMokuroPageImageFile(currentPage, imageLookup) : null
  const [loadedImage, setLoadedImage] = useState<{ image: BookFile; url: string } | null>(null)
  useEffect(() => {
    if (!currentImage) return
    let disposed = false
    let url: string | undefined
    currentImage.read().then(blob => {
      if (disposed) return
      url = URL.createObjectURL(blob)
      setLoadedImage({ image: currentImage, url })
    }).catch(() => {
      if (!disposed) setError('无法读取图片 / Cannot load image: ' + currentImage.name)
    })
    return () => {
      disposed = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [currentImage])
  const pageCount = mokuroFile?.pages.length ?? 0
  const matchedPageCount = useMemo(() => {
    if (!mokuroFile) return 0
    return mokuroFile.pages.filter(page => findMokuroPageImageFile(page, imageLookup)).length
  }, [imageLookup, mokuroFile])
  const currentBlocks = useMemo<PageBlock[]>(() => {
    if (!currentPage) return []
    return currentPage.blocks.map((block, blockIndex) => ({
      block,
      blockIndex,
      text: getMokuroBlockText(block)
    }))
  }, [currentPage])

  const mokuroProgressKey = useMemo(() => {
    if (!mokuroFile) return null
    if (shelfId) return 'manga-learnjp:library:' + shelfId
    return createMokuroProgressKey({ mokuro: mokuroFile, mokuroName, directoryName })
  }, [directoryName, mokuroFile, mokuroName, shelfId])

  const refreshShelf = useCallback(async () => {
    try { setShelf(await browserLibrary().list()); setShelfError('') }
    catch { setShelfError('无法读取本地书架 / Local library unavailable') }
  }, [])
  useEffect(() => { void refreshShelf() }, [refreshShelf, mokuroFile])

  useEffect(() => {
    if (!mokuroFile || !mokuroProgressKey) return

    const selectedBlockIndex = selectedBlock?.pageIndex === currentPageIndex
      ? selectedBlock.blockIndex
      : null

    if (shelfId) {
      const version = bookVersion.current
      void browserLibrary().writeProgress(shelfId,{pageIndex:currentPageIndex,selectedBlockIndex}).catch(() => {
        if (version === bookVersion.current) setStorageWarning('阅读进度保存失败 / Progress could not be saved')
      })
      return
    }
    try {
      window.localStorage.setItem(mokuroProgressKey, serializeMokuroProgress({
        pageIndex: currentPageIndex,
        selectedBlockIndex
      }))
    } catch (progressError) {
      console.warn('Failed to persist Mokuro reading progress:', progressError)
    }
  }, [currentPageIndex, mokuroFile, mokuroProgressKey, selectedBlock, shelfId])

  useEffect(() => {
    if (!voiceId) return
    if (!candidateVoices.some(option => option.id === voiceId)) {
      setVoiceId(null)
    }
  }, [candidateVoices, voiceId])

  // Indices of blocks with text on the current page; empty blocks are skipped
  // so keyboard navigation never lands on an unanalyzable target.
  const keyboardBlockIndices = useMemo(
    () => currentBlocks.filter(b => b.text.length > 0).map(b => b.blockIndex),
    [currentBlocks]
  )

  const getCacheKey = useCallback((selection: SelectedMokuroBlock) => {
    return createMokuroAnalysisCacheKey({
      provider: selectedProvider,
      language: analysisLanguage,
      pageIndex: selection.pageIndex,
      blockIndex: selection.blockIndex
    })
  }, [analysisLanguage, selectedProvider])

  const refreshRange = useMemo(() => {
    const from = Number(batchRangeFrom)
    const to = Number(batchRangeTo)
    if (!moreOpen || isBatchAnalyzing || !mokuroFile || !Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > mokuroFile.pages.length) return null
    let count = 0
    for (let pageIndex = from - 1; pageIndex < to; pageIndex++) {
      mokuroFile.pages[pageIndex].blocks.forEach((block, blockIndex) => {
        const text = getMokuroBlockText(block)
        const key = getCacheKey({ pageIndex, blockIndex, text })
        if (hasDialogue(text) && shouldAnalyze(analysisCache[key], 'older')) count++
      })
    }
    return { from, to, count }
  }, [analysisCache, batchRangeFrom, batchRangeTo, getCacheKey, isBatchAnalyzing, mokuroFile, moreOpen])

  const handleWakeLockError = useCallback((wakeLockError: unknown) => {
    console.warn(
      'Mokuro batch wake lock unavailable:',
      wakeLockError instanceof Error ? wakeLockError.message : wakeLockError
    )
  }, [])

  const handleSystemAwakeError = useCallback((systemAwakeError: unknown) => {
    console.warn(
      'Mokuro batch system awake lock unavailable:',
      systemAwakeError instanceof Error ? systemAwakeError.message : systemAwakeError
    )
  }, [])

  const persistPageCache = useCallback(async (
    pageIndex: number,
    nextCache: Record<string, AnalysisResult>,
    sourceMokuroFile = mokuroFile
  ) => {
    const pageAnalyses = pageSnapshot(pageIndex, nextCache, analysisLanguage)
    const directory = directoryHandleRef.current
    const version = bookVersion.current
    const revisions = shelfRevisions.current
    const content = serializeMokuroPageAnalysisCache(pageIndex, pageAnalyses)

    await queueWrite(pageIndex, async () => {
      const key = `${mokuroProgressKey}:analysis:${pageIndex}`
      let shelfFailed = false
      if (shelfId) {
        try {
          await browserLibrary().writePage(shelfId,pageIndex,content,revisions.pages[pageIndex] ?? null)
          revisions.pages[pageIndex] = content
          if (version === bookVersion.current) setCacheStatus(UI_TEXT[analysisLanguage].savedBrowser)
        } catch {
          if (version === bookVersion.current) setStorageWarning('解析保存失败，请导出学习包备份 / Notes save failed; export a backup')
          shelfFailed = true
        }
      }
      if (directory && sourceMokuroFile) {
        try {
          const dir = await directory.getDirectoryHandle(MOKURO_ANALYSIS_CACHE_DIRNAME, { create: true })
          const file = await dir.getFileHandle(getPageCacheFilename(pageIndex, sourceMokuroFile.pages.length), { create: true })
          const writable = await file.createWritable()
          await writable.write(content)
          await writable.close()
          try { localStorage.removeItem(key) } catch { /* Directory save succeeded. */ }
          if (version === bookVersion.current) setCacheStatus(UI_TEXT[analysisLanguage].savedDirectory)
          return
        } catch (error) {
          console.warn('Directory save failed', error)
        }
      }
      if (shelfId) {
        if (shelfFailed) throw Error('本地书架解析保存失败 / Local library save failed')
        return
      }
      try {
        localStorage.setItem(key, content)
      } catch {
        throw new Error(analysisLanguage === 'zh' ? '保存失败，请检查目录权限和浏览器空间' : 'Save failed: check permissions and browser storage')
      }
      if (version === bookVersion.current) setCacheStatus(UI_TEXT[analysisLanguage].savedBrowser)
    })
  }, [analysisLanguage, mokuroFile, mokuroProgressKey, queueWrite, shelfId])

  const selectedKey = selectedBlock ? getCacheKey(selectedBlock) : null
  const notesFor = (key: string) => readCachedNotes(analysisCache, key, cacheOnly)
  const activeAnalysis = selectedKey ? notesFor(selectedKey) : null
  const isAnalyzing = !!selectedKey && pendingKey === selectedKey

  // Reset the analysis panel scroll when the selected block or its analysis
  // state changes, so the translation at the top stays visible instead of
  // remaining scrolled down where the reader left it while browsing vocab.
  useEffect(() => {
    analysisScrollRef.current?.scrollTo({ top: 0 })
  }, [selectedBlock, activeAnalysis, isAnalyzing])

  const importDirectoryFiles = async (
    files: BookFile[],
    selectedDirectoryName: string,
    storageMode: CacheStorageMode,
    bookDirectory: BrowserFileSystemDirectoryHandle | null = null,
    archive = false,
    zip?: Blob,
    reopened?: LibraryBook
  ) => {
    const plan = planMokuroDirectoryImport(files)
    if (batchAbortControllerRef.current) throw new Error('请先结束批处理 / Finish batch first')
    const parsedMokuro = parseMokuroFileContent(await (await plan.mokuroFile.read()).text())
    let prepared: LibraryBook | undefined
    let saved = reopened
    let warning = ''
    if (!reopened) {
      try {
        setArchiveStatus('正在保存到本地书架… / Saving to library…')
        prepared = await prepareLibraryBook(files,selectedDirectoryName,zip)
        const existing = (await browserLibrary().list()).find(b=>b.id===prepared!.meta.id)
        if (existing) saved = await browserLibrary().open(existing.id)
      } catch {
        prepared = undefined
        warning = '漫画未保存到书架，下次需重新导入 / Not saved; re-import next time'
      }
    }
    let loadedCache: Record<string, AnalysisResult> = {}
    let errors = 0
    let rejected = 0
    const affected = new Set<number>()
    const timestamps = new Map<number, number>()

    for (const cachePageFile of plan.cachePageFiles) {
      try {
        const parsed = parseMokuroPageAnalysisCacheContent(await (await cachePageFile.read()).text())
        if (!parsedMokuro.pages[parsed.pageIndex] || Number(cachePageFile.name.slice(5,-5)) !== parsed.pageIndex + 1) {
          throw new Error('Page index mismatch')
        }
        timestamps.set(parsed.pageIndex, Date.parse(parsed.savedAt) || 0)
        const entries = filterAnalysesByPageIndex(parsed.analyses, parsed.pageIndex)
        const invalid = parsed.invalidCount + Object.keys(parsed.analyses).length - Object.keys(entries).length
        if (invalid) {
          rejected += invalid
          affected.add(parsed.pageIndex + 1)
        }
        Object.assign(loadedCache, entries)
      } catch (cacheError) {
        errors++
        console.warn('Failed to parse Mokuro page analysis cache:', cacheError)
      }
    }

    if (plan.legacyCacheFile) {
      try {
        const legacy = parseMokuroAnalysisCacheContent(await (await plan.legacyCacheFile.read()).text())
        loadedCache = { ...legacy.analyses, ...loadedCache }
      } catch (cacheError) {
        errors++
        console.warn('Failed to parse legacy Mokuro analysis cache:', cacheError)
      }
    } else if (!prepared && !saved && !archive && storageMode === 'browser') {
      const browserCache = window.localStorage.getItem(getBrowserCacheKey(plan.mokuroFile.name))
      if (browserCache) {
        try {
          const browser = parseMokuroAnalysisCacheContent(browserCache)
          loadedCache = { ...browser.analyses, ...loadedCache }
        } catch (cacheError) {
          errors++
          console.warn('Failed to parse browser Mokuro analysis cache:', cacheError)
        }
      }
    }

    const progressKey = createMokuroProgressKey({
      mokuro: parsedMokuro,
      mokuroName: plan.mokuroFile.name,
      directoryName: selectedDirectoryName
    })
    for (const [key, value] of Object.entries(loadedCache)) {
      const [, , page, index] = key.split(':')
      const block = parsedMokuro.pages[Number(page)]?.blocks[Number(index)]
      if (!block || !matchesBubble(getMokuroBlockText(block), value)) {
        delete loadedCache[key]
        rejected++
        if (block) affected.add(Number(page) + 1)
      }
    }
    for (let pageIndex = 0; !prepared && !saved && pageIndex < parsedMokuro.pages.length; pageIndex++) {
      const page = parsedMokuro.pages[pageIndex]
      try {
        const local = window.localStorage.getItem(`${progressKey}:analysis:${pageIndex}`)
        if (!local) continue
        const parsed = parseMokuroPageAnalysisCacheContent(local)
        if (parsed.pageIndex !== pageIndex) throw new Error('Wrong browser page')
        rejected += parsed.invalidCount
        for (const [key, value] of Object.entries(filterAnalysesByPageIndex(parsed.analyses, pageIndex))) {
          const block = page.blocks[Number(key.split(':')[3])]
          if (!block || !matchesBubble(getMokuroBlockText(block), value)) {
            rejected++
            affected.add(pageIndex + 1)
          } else if (!loadedCache[key] || Date.parse(parsed.savedAt) > (timestamps.get(pageIndex) ?? 0)) {
            loadedCache[key] = value
          }
        }
      } catch (cacheError) {
        errors++
        console.warn('Failed to read browser page analysis:', cacheError)
      }
    }
    if (saved) {
      for (const [page,raw] of Object.entries(saved.pages)) {
        try { loadedCache = mergeShelfPage(parsedMokuro,Number(page),loadedCache,raw,timestamps.get(Number(page)) ?? 0) }
        catch { errors++ }
      }
    }
    const [loadResult, grammarLoadResult] = await Promise.all([
      getJLPTDictionary(),
      getJLPTGrammarDictionary()
    ])
    loadedCache = calibrateAnalysisRecord(loadedCache, loadResult, grammarLoadResult)
    let restoredProgress = { pageIndex: 0, selectedBlockIndex: null as number | null }
    try {
      restoredProgress = restoreMokuroProgress(saved ? serializeMokuroProgress(saved.meta.progress) : prepared ? null : window.localStorage.getItem(progressKey), parsedMokuro)
    } catch { /* Invalid old progress is ignored. */ }
    const importedPages = new Map(files.filter(f => /(?:^|\/)mokuro-analysis-cache\/predicates-\d+\.json$/.test(f.webkitRelativePath ?? '')).map(f => [f.name, f]))
    if (prepared) {
      try {
        prepared.meta.progress = restoredProgress
        for (let p=0;p<parsedMokuro.pages.length;p++) {
          const entries = filterAnalysesByPageIndex(loadedCache,p)
          if (Object.keys(entries).length) prepared.pages[p] = mergePersistablePage(p,entries,saved?.pages[p])
          const original = importedPages.get(predicatePageName(p))
          const raw = original ? await (await original.read()).text() : null
          if (saved?.predicates[p] || raw) prepared.predicates[p] = mergePredicatePage(parsedMokuro,p,saved?.predicates[p],raw)
        }
        saved = await browserLibrary().save(prepared,saved)
        void navigator.storage?.persist?.().catch(()=>false)
        await refreshShelf()
        toast.success('已保存到本地书架 / Saved to library')
      } catch {
        warning = '漫画或解析未能保存，请导出备份 / Library save failed; export a backup'
      }
    }
    const savedId = saved?.meta.id ?? null
    if (!mounted.current) return
    if (batchAbortControllerRef.current) {
      throw new Error('请先结束批处理 / Finish batch first')
    }
    bookVersion.current++
    const revisions = {pages:{...saved?.pages},predicates:{...saved?.predicates}}
    shelfRevisions.current = revisions
    const version = bookVersion.current
    setShelfId(savedId)
    setStorageWarning(warning)
    directoryHandleRef.current = bookDirectory
    setPendingKey(null)
    setQuality({ rejected, errors, pages: Array.from(affected).sort((a,b) => a-b).join(', ') })
    const localKey = (page: number) => `${progressKey}:${predicatePageName(page)}`
    setSupplement(null)
    predicatePages.current = createPredicatePages({
      read: async page => {
        const file = importedPages.get(predicatePageName(page))
        if (savedId) {
          return revisions.predicates[page] ?? (file ? await (await file.read()).text() : null)
        }
        let local: string | null = null
        try { local = localStorage.getItem(localKey(page)) } catch { /* Read the directory instead. */ }
        return local || (file ? await (await file.read()).text() : null)
      },
      write: async (page, content) => {
        let shelfFailed = false
        if (savedId) {
          try {
            await browserLibrary().writePredicates(savedId,page,content,revisions.predicates[page] ?? null)
            revisions.predicates[page] = content
          }
          catch {
            if (version === bookVersion.current) setStorageWarning('谓语保存失败，请导出备份 / Predicate save failed; export a backup')
            shelfFailed = true
          }
        }
        if (bookDirectory) {
          try {
            const dir = await bookDirectory.getDirectoryHandle(MOKURO_ANALYSIS_CACHE_DIRNAME, { create: true })
            const file = await dir.getFileHandle(predicatePageName(page), { create: true })
            const writer = await file.createWritable()
            await writer.write(content)
            await writer.close()
            try { localStorage.removeItem(localKey(page)) } catch { /* Already saved on disk. */ }
            return
          } catch (error) {
            console.warn('Could not save predicates to directory', error)
          }
        }
        if (!savedId) localStorage.setItem(localKey(page), content)
        else if (shelfFailed) throw Error('Predicate save failed')
      }
    })
    const restoredBlock = restoredProgress.selectedBlockIndex === null
      ? null
      : parsedMokuro.pages[restoredProgress.pageIndex]?.blocks[restoredProgress.selectedBlockIndex]
    const restoredText = restoredBlock ? getMokuroBlockText(restoredBlock) : ''

    // Keep the original legacy file as a backup. New page files supersede it.
    setLoadedImage(null)
    setMokuroFile(parsedMokuro)
    onBookOpen(true)
    setMoreOpen(false)
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    setMokuroName(plan.mokuroFile.name)
    setDirectoryName(selectedDirectoryName)
    setImageFiles(plan.imageFiles)
    setCurrentPageIndex(restoredProgress.pageIndex)
    setSelectedBlock(restoredText
      ? {
          pageIndex: restoredProgress.pageIndex,
          blockIndex: restoredProgress.selectedBlockIndex as number,
          text: restoredText
        }
      : null)
    analysisCacheRef.current = loadedCache
    setAnalysisCache(loadedCache)
    setSheetOpen(false)
    setSentenceIndex(null)
    setBatchProgress(null)
    setBatchFailures([])
    setBatchRangeFrom('1')
    setBatchRangeTo(String(parsedMokuro.pages.length))
    setCacheOnly(archive || !!reopened)
    setCacheStorageMode(storageMode)
    setCacheStatus(Object.keys(loadedCache).length > 0 ? UI_TEXT[analysisLanguage].loadedCache : UI_TEXT[analysisLanguage].noCache)
    setError(null)
    if (!archive) toast.success(`${UI_TEXT[analysisLanguage].loadedDirectory}: ${parsedMokuro.pages.length} pages`)
  }

  const openZip = async (event: ChangeEvent<HTMLInputElement>) => {
    const zip = event.target.files?.[0]
    event.target.value = ''
    if (!zip || importBusy.current) return
    importBusy.current = true
    setArchiveStatus(zh ? '正在打开 ZIP…' : 'Opening ZIP…')
    try {
      const { openArchive } = await import('@/lib/mokuro-archive')
      const files = await openArchive(zip)
      await importDirectoryFiles(files, zip.name, 'browser', null, true, zip)
      toast(zh ? '仅查看缓存，不自动调用模型。可在「更多」中切换。' : 'Cached notes only. Change this under More.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Cannot open ZIP')
    } finally {
      importBusy.current = false
      setArchiveStatus('')
    }
  }

  const openShelfBook = async (id:string) => {
    if (importBusy.current) return
    importBusy.current = true
    setArchiveStatus('正在打开本地漫画… / Opening local book…')
    try {
      const book = await browserLibrary().open(id)
      const files = book.source.kind === 'zip'
        ? await (await import('@/lib/mokuro-archive')).openArchive(book.source.blob)
        : storedFiles(book.source)
      await importDirectoryFiles(files,book.meta.sourceName,'browser',null,true,undefined,book)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Cannot open saved book')
      await refreshShelf()
    } finally { importBusy.current=false; setArchiveStatus('') }
  }

  const removeShelfBook = async (id:string) => {
    if (importBusy.current) return
    importBusy.current = true
    setArchiveStatus('正在删除… / Removing…')
    try { await browserLibrary().remove(id); await refreshShelf() }
    catch { toast.error('删除失败 / Could not remove book') }
    finally { importBusy.current=false; setArchiveStatus('') }
  }

  const downloadBook = async () => {
    if (!mokuroFile) return
    const label = zh ? '打包中' : 'Packing'
    setArchiveStatus(label)
    try {
      const { exportArchive } = await import('@/lib/mokuro-archive')
      const blob = await exportArchive(mokuroFile, imageFiles, analysisCache, predicatePages.current ?? undefined,
        page => setArchiveStatus(`${label} ${page}/${pageCount}`))
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = (mokuroFile.title || mokuroName || 'book').replace(/[^一-鿿ぁ-ヿ\w. -]/g, '_').slice(0, 100) + '.mangajp.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 60000)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Cannot export ZIP')
    } finally {
      setArchiveStatus('')
    }
  }

  const handleChooseDirectory = async () => {
    const pickerWindow = window as WindowWithDirectoryPicker

    if (!pickerWindow.showDirectoryPicker) {
      setCacheStorageMode('browser')
      toast(UI_TEXT[analysisLanguage].unsupportedWrite)
      directoryInputRef.current?.click()
      return
    }
    if (importBusy.current) return
    importBusy.current = true
    setArchiveStatus('正在打开目录… / Opening folder…')
    try {
      const directoryHandle = await pickerWindow.showDirectoryPicker({ mode: 'readwrite' })
      const files = await collectDirectoryFiles(directoryHandle)
      await importDirectoryFiles(files, directoryHandle.name, 'directory', directoryHandle)
    } catch (directoryError) {
      if (directoryError instanceof DOMException && directoryError.name === 'AbortError') {
        return
      }

      const message = directoryError instanceof Error ? directoryError.message : 'Failed to load Mokuro directory'
      setError(message)
      toast.error(message)
    } finally {
      importBusy.current=false
      setArchiveStatus('')
    }
  }

  const handleFallbackDirectoryChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).map(file => createImportedFile(file))
    event.target.value = ''

    if (files.length === 0 || importBusy.current) return
    importBusy.current=true
    setArchiveStatus('正在打开目录… / Opening folder…')

    try {
      setCacheStorageMode('browser')
      await importDirectoryFiles(files, files[0].webkitRelativePath?.split('/')[0] ?? 'Mokuro folder', 'browser')
      toast(UI_TEXT[analysisLanguage].unsupportedWrite)
    } catch (directoryError) {
      const message = directoryError instanceof Error ? directoryError.message : 'Failed to load Mokuro directory'
      setError(message)
      toast.error(message)
    } finally {
      importBusy.current=false
      setArchiveStatus('')
    }
  }

  const goToPage = (pageIndex: number) => {
    if (!mokuroFile) return
    cancelSpeech()
    const nextPage = Math.min(Math.max(pageIndex, 0), mokuroFile.pages.length - 1)
    setCurrentPageIndex(nextPage)
    window.scrollTo({ top: 0, behavior: 'instant' })
    setSheetOpen(false)
    setSelectedBlock(null)
    if (!isBatchAnalyzing) {
      setBatchProgress(null)
    }
    setError(null)
  }

  const analyzeSelection = async (selection: SelectedMokuroBlock, force = false) => {
    const cacheKey = getCacheKey(selection)
    const cached = analysisCache[cacheKey]

    if (selectedKey !== cacheKey) setSentenceIndex(null)
    openSheet()
    setSelectedBlock(selection)
    setError(null)

    // Read the selected sentence aloud. Cached results re-read too, so the
    // user always hears the block they clicked. When the browser supports
    // speech but has no Japanese voice, hint once that a voice pack is needed.
    speakSelection(selection.text)

    if (archiveStatus || isBatchAnalyzing || (!force && cacheOnly)) return
    if (!force && !hasDialogue(selection.text)) return
    if (cached && !force) {
      return
    }

    const version = bookVersion.current
    setPendingKey(cacheKey)

    try {
      const result = await analyzeText(selection.text, {
        mokuroBubble: true,
        neighbors: nearbyText(mokuroFile?.pages[selection.pageIndex], selection.blockIndex),
        provider: selectedProvider,
        language: analysisLanguage
      })
      if (!mounted.current || version !== bookVersion.current) return
      const nextCache = {
        ...analysisCacheRef.current,
        [cacheKey]: result
      }
      analysisCacheRef.current = nextCache
      setAnalysisCache(nextCache)
      await persistPageCache(selection.pageIndex, nextCache)
      if (!mounted.current || version !== bookVersion.current) return
      toast.success(analysisLanguage === 'zh' ? '已完成分析' : 'Analysis complete')
    } catch (analysisError) {
      if (!mounted.current || version !== bookVersion.current) return
      const message = analysisError instanceof Error ? analysisError.message : 'Failed to analyze selected text'
      setError(message)
      toast.error(message)
    } finally {
      if (version === bookVersion.current) setPendingKey(key => key === cacheKey ? null : key)
    }
  }

  const analyzePageBlocks = async ({
    pageIndex,
    blocks,
    progressPageNumber,
    refresh = false,
    progressTotalPages,
    signal
  }: {
    pageIndex: number
    blocks: PageBlock[]
    refresh?: boolean
    progressPageNumber?: number
    progressTotalPages?: number
    signal?: AbortSignal
  }) => {
    let completed = 0
    let skipped = 0
    let failed = 0
    let dirty = false
    const pendingBlocks: PageBlock[] = []
    const failures: BatchFailure[] = []

    const createPageResult = (cancelled: boolean) => ({
      cancelled,
      dirty,
      total: blocks.length,
      completed,
      skipped,
      failed,
      failures,
      complete: isMokuroPageAnalysisComplete({
        total: blocks.length,
        completed,
        skipped,
        failed,
        cancelled
      })
    })

    const publishProgress = () => {
      setBatchProgress({
        total: blocks.length,
        completed,
        skipped,
        failed,
        ...(progressPageNumber && progressTotalPages
          ? {
              currentPage: progressPageNumber,
              totalPages: progressTotalPages
            }
          : {})
      })
    }

    for (const block of blocks) {
      if (cancelBatchRef.current || signal?.aborted) {
        publishProgress()
        return createPageResult(true)
      }

      const cacheKey = getCacheKey({
        pageIndex,
        blockIndex: block.blockIndex,
        text: block.text
      })

      if (!shouldAnalyze(analysisCacheRef.current[cacheKey], refresh ? 'older' : 'missing')) {
        skipped += 1
      } else {
        pendingBlocks.push(block)
      }
    }

    publishProgress()

    await runConcurrentTasks({
      items: pendingBlocks,
      concurrency: getMokuroPageAnalysisConcurrency(pendingBlocks.length),
      shouldContinue: () => !cancelBatchRef.current && !signal?.aborted,
      task: async block => {
        const cacheKey = getCacheKey({
          pageIndex,
          blockIndex: block.blockIndex,
          text: block.text
        })
        const result = await analyzeText(block.text, {
          mokuroBubble: true,
          neighbors: nearbyText(mokuroFile?.pages[pageIndex], block.blockIndex),
          provider: selectedProvider,
          language: analysisLanguage,
          signal
        })

        return { cacheKey, result }
      },
      onSettled: taskResult => {
        if (taskResult.status === 'fulfilled') {
          const nextPageCache = {
            ...analysisCacheRef.current,
            [taskResult.value.cacheKey]: taskResult.value.result
          }
          analysisCacheRef.current = nextPageCache
          setAnalysisCache(nextPageCache)
          completed += 1
          dirty = true
        } else {
          if (cancelBatchRef.current || signal?.aborted || isAbortError(taskResult.reason)) {
            return
          }
          failed += 1
          const failure = {
            pageIndex,
            blockIndex: taskResult.item.blockIndex,
            text: taskResult.item.text,
            error: getErrorMessage(taskResult.reason)
          }
          failures.push(failure)
          setBatchFailures(prev => [...prev, failure])
          console.warn('Failed to analyze Mokuro page block:', taskResult.reason)
        }

        publishProgress()
      }
    })

    return createPageResult(cancelBatchRef.current || signal?.aborted || false)
  }

  const analyzeCurrentPage = async () => {
    if (archiveStatus || !currentPage || currentBlocks.length === 0 || isBatchAnalyzing) return

    const blocksToAnalyze = currentBlocks.filter(block => hasDialogue(block.text))

    cancelBatchRef.current = false
    const batchAbortController = new AbortController()
    batchAbortControllerRef.current = batchAbortController
    setIsBatchAnalyzing(true)
    setBatchProgress({ total: blocksToAnalyze.length, completed: 0, skipped: 0, failed: 0 })
    setBatchFailures([])
    setError(null)

    try {
      await runWithBatchAwake(async () => {
        const result = await analyzePageBlocks({
          pageIndex: currentPageIndex,
          blocks: blocksToAnalyze,
          signal: batchAbortController.signal
        })
        if (result.dirty) {
          await persistPageCache(currentPageIndex, analysisCacheRef.current)
        }
        if (result.cancelled) {
          toast.error(UI_TEXT[analysisLanguage].rangeCancelled)
        } else if (!result.complete) {
          const unfinishedCount = Math.max(0, result.total - result.completed - result.skipped)
          const message = UI_TEXT[analysisLanguage].pageIncomplete
            .replace('{page}', String(currentPageIndex + 1))
            .replace('{count}', String(unfinishedCount))
          setError(message)
          toast.error(message)
        } else {
          toast.success(UI_TEXT[analysisLanguage].batchComplete)
        }
      }, {
        onSystemAwakeError: handleSystemAwakeError,
        onWakeLockError: handleWakeLockError
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save page'
      setError(message)
      toast.error(message)
    } finally {
      if (batchAbortControllerRef.current === batchAbortController) {
        batchAbortControllerRef.current = null
      }
      setIsBatchAnalyzing(false)
      setBatchProgress(null)
    }
  }

  const analyzePageRange = async (mode: 'missing' | 'older' | 'predicates' = 'missing') => {
    if (archiveStatus || !mokuroFile || isBatchAnalyzing) return

    const range = clampPageRange(
      Number(batchRangeFrom),
      Number(batchRangeTo),
      mokuroFile.pages.length
    )
    if (!range) return
    if (mode === 'older') {
      if (!refreshRange?.count) return
      const { from, to, count } = refreshRange
      if (!window.confirm(analysisLanguage === 'zh'
        ? `第 ${from === to ? from : `${from}–${to}`} 页：调用模型更新 ${count} 条旧版解析，可能产生费用。成功后替换旧结果，失败保留。继续？`
        : `Pages ${from}–${to}: refresh ${count} older analyses? Model charges may apply. Only successful results replace originals.`)) return
    }

    const t = UI_TEXT[analysisLanguage]
    cancelBatchRef.current = false
    const batchAbortController = new AbortController()
    batchAbortControllerRef.current = batchAbortController
    setIsBatchAnalyzing(true)
    setBatchProgress({
      total: 0,
      completed: 0,
      skipped: 0,
      failed: 0,
      currentPage: range.from,
      totalPages: range.to - range.from + 1
    })
    setBatchFailures([])
    setError(null)

    let cancelled = false
    let failedSentenceCount = 0
    try {
      await runWithBatchAwake(async () => {
        for (let pageIdx = range.from - 1; pageIdx <= range.to - 1; pageIdx += 1) {
          if (cancelBatchRef.current) {
            cancelled = true
            break
          }

          const page = mokuroFile.pages[pageIdx]
          const blocks = (page?.blocks ?? [])
            .map((block, blockIndex) => ({ block, blockIndex, text: getMokuroBlockText(block) }))
            .filter(block => hasDialogue(block.text))

          setBatchProgress(prev => ({
            ...(prev ?? { completed: 0, skipped: 0, failed: 0, total: blocks.length }),
            total: blocks.length,
            completed: 0,
            skipped: 0,
            failed: 0,
            currentPage: pageIdx + 1
          }))

          if (mode === 'predicates') {
            const store = predicatePages.current
            if (!store) throw new Error('Missing predicate cache')
            let completed = 0
            let skipped = 0
            for (const block of blocks) {
              if (batchAbortController.signal.aborted) { cancelled = true; break }
              const cached = analysisCacheRef.current[getCacheKey({ pageIndex: pageIdx, blockIndex: block.blockIndex, text: block.text })]
              const targets = cached ? missingPredicateTargets(block.text, cached.sentences) : []
              const result = targets.length ? await store.fill(pageIdx, block.blockIndex, block.text, targets, selectedProvider, analysisLanguage, batchAbortController.signal) : null
              if (!result || result.skipped) skipped++
              else completed++
              setBatchProgress({ total: blocks.length, completed, skipped, failed: 0, currentPage: pageIdx + 1, totalPages: range.to - range.from + 1 })
            }
            continue
          }
          const result = await analyzePageBlocks({
            pageIndex: pageIdx,
            blocks,
            refresh: mode === 'older',
            progressPageNumber: pageIdx + 1,
            progressTotalPages: range.to - range.from + 1,
            signal: batchAbortController.signal
          })
          if (result.dirty) {
            await persistPageCache(pageIdx, analysisCacheRef.current)
          }
          failedSentenceCount += result.failures.length
          if (shouldStopMokuroRangeAfterPageAnalysis(result)) {
            cancelled = true
            break
          }
        }
      }, {
        onSystemAwakeError: handleSystemAwakeError,
        onWakeLockError: handleWakeLockError
      })

      if (cancelled) {
        toast.error(t.rangeCancelled)
      } else if (failedSentenceCount > 0) {
        const message = t.rangeCompleteWithFailures.replace('{count}', String(failedSentenceCount))
        setError(message)
        toast.error(message)
      } else {
        toast.success(t.rangeComplete)
      }
    } catch (rangeError) {
      if (batchAbortController.signal.aborted) { toast(t.rangeCancelled); return }
      const message = rangeError instanceof Error ? rangeError.message : 'Failed to analyze page range'
      setError(message)
      toast.error(message)
    } finally {
      if (batchAbortControllerRef.current === batchAbortController) {
        batchAbortControllerRef.current = null
      }
      setIsBatchAnalyzing(false)
      setBatchProgress(null)
    }
  }

  const cancelBatch = () => {
    cancelBatchRef.current = true
    batchAbortControllerRef.current?.abort()
  }

  const selectBlock = (blockIndex: number) => {
    const block = currentBlocks.find(b => b.blockIndex === blockIndex)
    if (!block || !block.text) return
    setSentenceIndex(null)
    openSheet()
    setSelectedBlock({ pageIndex: currentPageIndex, blockIndex, text: block.text })
    // Keyboard navigation highlights a block without analyzing it; read it
    // aloud anyway so moving the highlight speaks the block under it.
    speakSelection(block.text)
  }

  const handleBlockSelect = (blockIndex: number, text: string) => {
    if (!text) {
      toast.error(UI_TEXT[analysisLanguage].noText)
      return
    }

    void analyzeSelection({
      pageIndex: currentPageIndex,
      blockIndex,
      text
    })
  }

  const pageContainerRef = useMokuroKeyboardNav({
    handlers: {
      selectBlock,
      analyzeSelected: () => {
        const targetIndex =
          selectedBlock && selectedBlock.pageIndex === currentPageIndex
            ? selectedBlock.blockIndex
            : keyboardBlockIndices[0] ?? null
        if (targetIndex === null) return
        const block = currentBlocks.find(b => b.blockIndex === targetIndex)
        if (!block || !block.text) return
        void analyzeSelection({
          pageIndex: currentPageIndex,
          blockIndex: targetIndex,
          text: block.text
        })
      },
      goToNextPage: () => goToPage(currentPageIndex + 1),
      goToPreviousPage: () => goToPage(currentPageIndex - 1),
      clearSelection: () => setSelectedBlock(null),
      scrollAnalysisUp: () => {
        analysisScrollRef.current?.scrollBy({ top: -ANALYSIS_PANEL_SCROLL_STEP_PX, behavior: 'smooth' })
      },
      scrollAnalysisDown: () => {
        analysisScrollRef.current?.scrollBy({ top: ANALYSIS_PANEL_SCROLL_STEP_PX, behavior: 'smooth' })
      }
    },
    state: {
      enabled: Boolean(mokuroFile) && !isBatchAnalyzing,
      isAnalyzing,
      blockIndices: keyboardBlockIndices,
      selectedIndex:
        selectedBlock && selectedBlock.pageIndex === currentPageIndex ? selectedBlock.blockIndex : null
    }
  })

  const resetReader = () => {
    cancelSpeech()
    cancelBatchRef.current = true
    batchAbortControllerRef.current?.abort()
    batchAbortControllerRef.current = null
    bookVersion.current++
    directoryHandleRef.current = null
    setShelfId(null)
    setStorageWarning('')
    setMokuroFile(null)
    setCacheOnly(false)
    setLoadedImage(null)
    predicatePages.current = null
    onBookOpen(false)
    setMoreOpen(false)
    setMokuroName(null)
    setDirectoryName(null)
    setImageFiles([])
    setCurrentPageIndex(0)
    setSelectedBlock(null)
    analysisCacheRef.current = {}
    setAnalysisCache({})
    setSheetOpen(false)
    setSentenceIndex(null)
    setBatchProgress(null)
    setBatchRangeFrom('1')
    setBatchRangeTo('1')
    setCacheStatus(UI_TEXT[analysisLanguage].noCache)
    setError(null)
  }

  const dialogueBlocks = currentBlocks.filter(block => hasDialogue(block.text))
  const analyzedCountForCurrentPage = dialogueBlocks.filter(block => notesFor(getCacheKey({
    pageIndex: currentPageIndex,
    blockIndex: block.blockIndex,
    text: block.text
  }))).length

  const zh = analysisLanguage === 'zh'
  const sentences = activeAnalysis?.sentences ?? []
  const choices = sentences.length ? sentences.map(item => item.sentence) : splitTextIntoSentences(selectedBlock?.text ?? '')
  const index = Math.min(sentenceIndex ?? firstDialogue(choices), Math.max(choices.length - 1, 0))
  const text = choices[index] ?? selectedBlock?.text ?? ''
  const original = sentences[index]
  const row = original && {
    ...original,
    words: original.words.filter(word => word.jlpt?.level !== 'N5'),
    grammar: original.grammar.filter(note => note.jlpt?.level !== 'N5')
  }
  const supplementKey = JSON.stringify([mokuroProgressKey, selectedKey, selectedBlock?.text, text])
  const noteProvider = cacheOnly && selectedKey && !analysisCache[selectedKey]
    ? (selectedProvider === 'openai' ? 'openai-format' : 'openai') : selectedProvider
  const needsSupplement = !!row && hasDialogue(text) && row.predicates === undefined && showTranslation && (wide || sheetOpen) && !isAnalyzing
  const currentSupplement = supplement?.key === supplementKey ? supplement : null
  useEffect(() => {
    const store = predicatePages.current
    if (!needsSupplement || !selectedBlock || !store) return
    const controller = new AbortController()
    const { signal } = controller
    const { pageIndex, blockIndex, text: bubble } = selectedBlock
    const request = cacheOnly
      ? store.lookup(pageIndex, blockIndex, bubble, text, noteProvider, analysisLanguage)
      : store.fill(pageIndex, blockIndex, bubble, [text], noteProvider, analysisLanguage, signal).then(({ rows }) => rows[0])
    request
      .then(predicates => {
        if (!signal.aborted) setSupplement({ key: supplementKey, predicates })
      })
      .catch(() => {
        if (!signal.aborted) setSupplement({ key: supplementKey, failed: true })
      })
    return () => controller.abort()
  }, [needsSupplement, selectedBlock, text, noteProvider, analysisLanguage, supplementKey, cacheOnly])
  const sentence = needsSupplement && currentSupplement?.predicates
    ? { ...row, predicates: currentSupplement.predicates }
    : row
  const highlights = showTranslation && !isAnalyzing && sentence
    ? getSentenceHighlights(sentence, choices.length > 1 ? text : selectedBlock?.text)
    : []
  const styles = getHighlightStyles(highlights)
  const jumpToNote = (kind: 'word' | 'grammar', label: string) => {
    const panel = analysisScrollRef.current
    const note = panel?.querySelector<HTMLElement>(`[data-${kind}-note="${CSS.escape(label)}"]`)
    if (!panel || !note) return
    // Keep the manga stationary and leave space for the sticky sheet header.
    note.focus({ preventScroll: true })
    const bounds = note.getBoundingClientRect()
    const top = panel.getBoundingClientRect().top + (panel.firstElementChild?.clientHeight ?? 0) + 8
    const bottom = Math.min(panel.getBoundingClientRect().bottom, window.innerHeight) - 8
    if (bounds.top < top) {
      panel.scrollBy({ top: bounds.top - top })
    } else if (bounds.bottom > bottom) {
      panel.scrollBy({ top: Math.min(bounds.top - top, bounds.bottom - bottom) })
    }
  }
  const highlightedText = styles.words.size || styles.grammar.size
    ? <HighlightedSentence key={text} parts={highlights} styles={styles} zh={zh} jump={jumpToNote} />
    : null
  const scoped = activeAnalysis && sentence
    ? { ...activeAnalysis, extractedText: text, sentences: [sentence], translation: sentence.translation, summary: sentence.context }
    : null
  const currentBlockPosition = keyboardBlockIndices.indexOf(selectedBlock?.blockIndex ?? -1)
  const closeSheet = () => {
    setSheetOpen(false)
    pageContainerRef.current?.querySelector<HTMLButtonElement>(`[data-block-index="${selectedBlock?.blockIndex}"]`)?.focus({ preventScroll: true })
    window.scrollTo({ top: sheetOrigin.current, behavior: 'instant' })
  }
  const panel = (
    <aside ref={analysisScrollRef} aria-label={t.selectedText}
      onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button, summary')) {
          event.stopPropagation()
        }
      }}
      className={wide
      ? 'sticky top-14 max-h-[calc(100vh-4rem)] min-w-0 self-start overflow-y-auto rounded-2xl border border-white/10 bg-gray-950 p-4'
      : 'fixed inset-x-0 bottom-0 z-50 max-h-[62dvh] overflow-y-auto overscroll-contain rounded-t-2xl border border-white/20 bg-gray-950 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-white shadow-xl'}>
      <div className="sticky -top-4 z-20 flex flex-wrap items-center justify-between gap-2 bg-gray-950 py-2 text-sm">
        <span className="text-gray-400">{t.selectedText}</span>
        {!wide && <button type="button" onClick={closeSheet} className="rounded border border-white/20 px-3 py-2">{zh ? '收起' : 'Close'}</button>}
      </div>
      {selectedBlock ? <>
        {choices.length > 1 ? (
          <div className="space-y-1">
            {choices.map((choice, i) => i === index && highlightedText ? (
              <div key={i} lang="ja" aria-current="true" className="whitespace-pre-wrap break-words rounded border-l-2 border-amber-300 bg-amber-400/10 px-2 py-1.5 font-japanese text-lg leading-relaxed text-amber-100">
                {highlightedText}
              </div>
            ) : (
              <button key={i} type="button" lang="ja" aria-pressed={i === index} onClick={() => setSentenceIndex(i)}
                className={`block w-full select-text whitespace-pre-wrap break-words rounded border-l-2 px-2 py-1.5 text-left font-japanese text-lg leading-relaxed ${i === index ? 'border-amber-300 bg-amber-400/10 text-amber-100' : 'border-transparent text-gray-200 hover:bg-white/5'}`}>
                {choice}
              </button>
            ))}
          </div>
        ) : <p lang="ja" className="whitespace-pre-wrap break-words font-japanese text-xl leading-relaxed text-white">{highlightedText ?? selectedBlock.text}</p>}
        {!wide && <div className="my-2 flex gap-4 text-sm">
          {([-1, 1] as const).map(step => {
            const target = keyboardBlockIndices[currentBlockPosition + step]
            return <button key={step} type="button" disabled={target == null} className="py-2 disabled:opacity-40"
              onClick={() => { const block = currentBlocks.find(item => item.blockIndex === target); if (block) handleBlockSelect(target, block.text) }}>
              {step < 0 ? (zh ? '上一气泡' : 'Previous bubble') : (zh ? '下一气泡' : 'Next bubble')}
            </button>
          })}
        </div>}
        <div className="my-2 flex flex-wrap gap-3 text-sm">
          {scoped && <button type="button" aria-controls="mokuro-sentence-notes" aria-expanded={showTranslation} onClick={toggleTranslation} className="py-2 text-cyan-300">
            {showTranslation ? (zh ? '收起译文与解析' : 'Hide translation and notes') : (zh ? '显示译文与解析' : 'Show translation and notes')}
          </button>}
          <button type="button" disabled={!!archiveStatus || isAnalyzing || isBatchAnalyzing} onClick={() => void analyzeSelection(selectedBlock, true)} className="py-2 text-gray-400">
            {isAnalyzing ? t.analyzing : !scoped && cacheOnly ? (zh ? '调用模型分析' : 'Analyze with AI') : t.reanalyze}
          </button>
        </div>
        <div id="mokuro-sentence-notes" hidden={!!scoped && !isAnalyzing && !showTranslation} className="mb-2">
          {!scoped && cacheOnly && !isAnalyzing ? <p className="text-sm text-gray-400">
            {zh ? '没有已保存的解析' : 'No cached notes'}
          </p> : <MokuroAnalysisPanel analysisResult={scoped} isAnalyzing={isAnalyzing} selectedText={text} language={analysisLanguage} hideSelectedText compact highlightStyles={styles} />}
          {!cacheOnly && needsSupplement && !sentence.predicates && <p role="status" className="mt-1 text-xs text-gray-400">
            {currentSupplement?.failed
              ? (zh ? '活用补充失败，重新展开解析可重试。' : 'Could not load conjugations. Reopen notes to retry.')
              : (zh ? '正在补充活用…' : 'Loading conjugations…')}
          </p>}
        </div>
      </> : <p className="text-gray-400">{t.focusHint}</p>}
    </aside>
  )

  return (
    <div className={`w-full max-w-7xl mx-auto ${mokuroFile ? 'space-y-1' : 'space-y-6'}`}>
      {mokuroFile && (
        <nav aria-label={zh ? '漫画阅读' : 'Manga reader'} className="sticky top-0 z-20 flex items-center gap-1 rounded-lg bg-gray-950 px-2 py-1 text-sm text-white sm:gap-3">
          <button type="button" aria-label={zh ? '返回书架' : 'Back to library'} title={zh ? '返回书架' : 'Back to library'} disabled={!!archiveStatus || isBatchAnalyzing || !!pendingKey} onClick={resetReader} className="p-2 disabled:opacity-40"><BookOpenCheck size={18}/></button>
          <h1 className="min-w-0 flex-1 truncate font-semibold" title={mokuroFile.title || mokuroName || ''}>{mokuroFile.title || mokuroName}</h1>
          <button type="button" aria-label={t.previousPage} disabled={currentPageIndex === 0} onClick={() => goToPage(currentPageIndex - 1)} className="p-2.5 disabled:opacity-40"><ChevronLeft size={18} /></button>
          <input type="number" aria-label={t.page} min={1} max={pageCount} value={currentPageIndex + 1} onChange={e => goToPage(Number(e.target.value) - 1)} className="w-14 rounded border border-white/20 bg-gray-950 p-1 text-center" />
          <span className="text-gray-400">/ {pageCount}</span>
          <button type="button" aria-label={t.nextPage} disabled={currentPageIndex >= pageCount - 1} onClick={() => goToPage(currentPageIndex + 1)} className="p-2.5 disabled:opacity-40"><ChevronRight size={18} /></button>
          <button type="button" aria-expanded={moreOpen} aria-controls="mokuro-tools" onClick={() => setMoreOpen(!moreOpen)} className="rounded border border-white/20 px-3 py-2">{zh ? '更多' : 'More'}</button>
        </nav>
      )}
      {storageWarning && <p role="alert" className="rounded bg-amber-950/70 p-2 text-sm text-amber-100">{storageWarning}</p>}
      {!mokuroFile && <MokuroShelf books={shelf} error={shelfError} busy={!!archiveStatus} zh={zh} onOpen={openShelfBook} onRemove={removeShelfBook}/>}
      <div id="mokuro-tools" hidden={!!mokuroFile && !moreOpen} className="rounded-2xl border border-gray-700 bg-white/5 backdrop-blur-xl p-4 md:p-5">
        {mokuroFile && <div className="mb-3 flex gap-4 text-sm text-cyan-200">
          <button type="button" onClick={onOpenWordBank}>{zh ? '生词本' : 'Word bank'}</button>
          <button type="button" onClick={onReview}>{zh ? '复习' : 'Review'}</button>
          <a href="/sources">{zh ? '等级数据来源' : 'JLPT sources'}</a>
        </div>}
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-gradient-to-br from-amber-500 to-orange-500 p-2 text-white">
                <BookOpenCheck size={20} />
              </div>
              <div className="min-w-0">
                <h2 className="text-xl font-semibold text-white">{t.title}</h2>
                <p className="text-sm text-gray-400">{t.subtitle}</p>
                {directoryName && (
                  <p className="mt-1 truncate text-xs text-gray-500" title={directoryName}>
                    {directoryName}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <input type="file" id="mokuro-zip" accept=".zip,application/zip" hidden ref={zipInputRef} onChange={openZip} />
            <button type="button" onClick={() => zipInputRef.current?.click()} disabled={!!archiveStatus || isBatchAnalyzing || !!pendingKey}
              className="rounded-lg bg-cyan-500/20 px-3 py-2 text-sm font-medium text-cyan-100 disabled:opacity-40">
              {zh ? '打开 ZIP' : 'Open ZIP'}
            </button>
            {mokuroFile && <button type="button" onClick={downloadBook}
              disabled={!!archiveStatus || isBatchAnalyzing || !!pendingKey || matchedPageCount !== pageCount}
              className="rounded-lg border border-cyan-300/30 px-3 py-2 text-sm text-cyan-100 disabled:opacity-40">
              {zh ? '导出学习包' : 'Export study ZIP'}
            </button>}
            <button
              onClick={handleChooseDirectory}
              disabled={!!archiveStatus || isBatchAnalyzing || !!pendingKey}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500/20 px-3 py-2 text-sm font-medium text-amber-100 transition-colors hover:bg-amber-500/30"
            >
              <FolderOpen size={16} />
              {t.chooseDirectory}
            </button>
            {mokuroFile && <button
              onClick={resetReader}
              disabled={!!archiveStatus || isBatchAnalyzing || (!mokuroFile && imageFiles.length === 0)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm font-medium text-gray-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 size={16} />
              {zh ? '返回书架' : 'Back to library'}
            </button>}
          </div>
        </div>

        <input
          ref={directoryInputRef}
          id="mokuro-directory-input"
          type="file"
          multiple
          aria-hidden="true"
          tabIndex={-1}
          className="hidden"
          onChange={handleFallbackDirectoryChange}
          {...{ webkitdirectory: '', directory: '' }}
        />

        <div className="mt-5 flex flex-col gap-3">
          {archiveStatus && <p role="status" className="text-sm text-cyan-200">{archiveStatus}</p>}
          {mokuroFile && <label className="flex items-center gap-2 text-sm text-gray-200">
            <input type="checkbox" checked={cacheOnly} onChange={e => setCacheOnly(e.target.checked)} />
            {zh ? '只读缓存（点击气泡不自动调用模型）' : 'Cached notes only (no automatic analysis)'}
          </label>}
          {/* Settings: explanation language + TTS voice */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-gray-950/40 p-1">
              <Languages size={16} className="ml-2 text-cyan-300" />
              <span className="px-1 text-xs text-gray-400">{t.language}</span>
              {(['zh', 'en'] as AnalysisLanguage[]).map(language => (
                <button
                  key={language}
                  type="button"
                  onClick={() => setAnalysisLanguage(language)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    analysisLanguage === language
                      ? 'bg-white text-gray-950'
                      : 'text-gray-300 hover:bg-white/10'
                  }`}
                >
                  {language === 'zh' ? t.chinese : t.english}
                </button>
              ))}
            </div>

            {speechSupported && (
              <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-gray-950/40 py-1 pl-2 pr-1">
                <Volume2 size={16} className="text-cyan-300" />
                <span className="text-xs text-gray-400">{t.voiceLabel}</span>
                <select
                  value={voiceId ?? ''}
                  onChange={event => handleVoiceChange(event.target.value)}
                  aria-label={t.voiceLabel}
                  title={t.voiceLabel}
                  disabled={Boolean(validatingVoiceId) || candidateVoices.length === 0}
                  className="h-7 rounded-md border border-white/10 bg-gray-950 px-2 text-sm text-white"
                >
                  <option value="">{t.voiceAuto}</option>
                  {candidateVoices.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Analysis actions: current page + page range */}
          {mokuroFile && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void analyzeCurrentPage()}
                disabled={!!archiveStatus || isBatchAnalyzing || currentBlocks.length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-purple-500/20 px-3 py-2 text-sm font-medium text-purple-100 transition-colors hover:bg-purple-500/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isBatchAnalyzing ? <Loader2 size={16} className="animate-spin" /> : <Zap size={16} />}
                {isBatchAnalyzing ? t.analyzingPage : t.analyzePage}
              </button>

              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/10 bg-gray-950/40 px-2 py-1.5">
                <Layers size={14} className="text-purple-300" />
                <input
                  type="number"
                  min={1}
                  max={mokuroFile.pages.length}
                  value={batchRangeFrom}
                  onChange={event => setBatchRangeFrom(event.target.value)}
                  disabled={isBatchAnalyzing}
                  aria-label={t.fromPageLabel}
                  className="h-7 w-14 rounded-md border border-white/10 bg-gray-950 px-1.5 text-center text-sm text-white disabled:opacity-50"
                />
                <span className="text-xs text-gray-500">–</span>
                <input
                  type="number"
                  min={1}
                  max={mokuroFile.pages.length}
                  value={batchRangeTo}
                  onChange={event => setBatchRangeTo(event.target.value)}
                  disabled={isBatchAnalyzing}
                  aria-label={t.toPageLabel}
                  className="h-7 w-14 rounded-md border border-white/10 bg-gray-950 px-1.5 text-center text-sm text-white disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => void analyzePageRange()}
                  disabled={!!archiveStatus || isBatchAnalyzing || Number(batchRangeFrom) > Number(batchRangeTo)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md bg-purple-500/20 px-2.5 py-1.5 text-sm font-medium text-purple-100 transition-colors hover:bg-purple-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isBatchAnalyzing ? <Loader2 size={14} className="animate-spin" /> : null}
                  {t.analyzeRange}
                </button>
                <button type="button" disabled={!!archiveStatus || isBatchAnalyzing || Number(batchRangeFrom) > Number(batchRangeTo)}
                  className="rounded-md border border-purple-400/40 px-2 py-1.5 text-sm text-purple-100 disabled:opacity-40"
                  onClick={() => void analyzePageRange('predicates')}>{zh ? '补全范围内谓语' : 'Fill missing predicates'}</button>
                <button type="button" disabled={!!archiveStatus || isBatchAnalyzing || !refreshRange?.count}
                  className="rounded-md border border-amber-400/40 px-2 py-1.5 text-sm text-amber-100 disabled:opacity-40"
                  onClick={() => void analyzePageRange('older')}>
                  {zh ? '更新旧版解析' : 'Refresh older notes'} ({isBatchAnalyzing ? '…' : refreshRange?.count ?? 0})
                </button>
                {Number(batchRangeFrom) > Number(batchRangeTo) && !isBatchAnalyzing && (
                  <span className="text-xs text-red-300">{t.rangeInvalid}</span>
                )}
              </div>

              {isBatchAnalyzing && (
                <button
                  type="button"
                  onClick={cancelBatch}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-200 transition-colors hover:bg-red-500/20"
                >
                  <X size={16} />
                  {t.cancelBatch}
                </button>
              )}
            </div>
          )}
        </div>

        {mokuroFile && (
          <div className="mt-4 grid gap-3 text-sm md:grid-cols-5">
            <div className="rounded-lg border border-white/10 bg-white/5 p-3">
              <p className="text-xs uppercase tracking-wide text-gray-500">{t.pages}</p>
              <p className="mt-1 font-semibold text-white">{mokuroFile.pages.length}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-white/5 p-3">
              <p className="text-xs uppercase tracking-wide text-gray-500">{t.matchedImages}</p>
              <p className="mt-1 font-semibold text-white">{matchedPageCount} / {mokuroFile.pages.length}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-white/5 p-3">
              <p className="text-xs uppercase tracking-wide text-gray-500">{t.blocks}</p>
              <p className="mt-1 font-semibold text-white">{currentBlocks.length}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-white/5 p-3">
              <p className="text-xs uppercase tracking-wide text-gray-500">{t.provider}</p>
              <p className="mt-1 font-semibold text-white">{selectedProvider.toUpperCase()}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-white/5 p-3">
              <p className="text-xs uppercase tracking-wide text-gray-500">{t.cache}</p>
              <p className="mt-1 text-xs font-semibold text-white">
                {cacheStatus}
                {(quality.rejected > 0 || quality.errors > 0) && <span className="block text-amber-300">
                  {zh ? `导入检查：隔离 ${quality.rejected} 条，读取失败 ${quality.errors} 份。可批量补缺。` : `Import: ${quality.rejected} rejected, ${quality.errors} read errors. Run batch to fill gaps.`}
                  {quality.pages && (zh ? ' 页码：' : ' Pages: ') + quality.pages}
                </span>}
              </p>
              <p className="mt-0.5 text-[11px] text-gray-500">
                {shelfId ? 'IndexedDB' : cacheStorageMode === 'directory' ? DIRECTORY_CACHE_DISPLAY_PATH : 'localStorage'}
              </p>
            </div>
          </div>
        )}

        {batchProgress && (
          <div className="mt-4 rounded-lg border border-white/10 bg-gray-950/40 p-3">
            <div className="mb-2 flex items-center justify-between text-xs text-gray-400">
              <span>
                {batchProgress.currentPage
                  ? t.pageOf
                      .replace('{current}', String(batchProgress.currentPage))
                      .replace('{total}', String(batchProgress.totalPages ?? 0))
                  : t.analyzePage}
              </span>
              <span>
                {batchProgress.completed + batchProgress.skipped + batchProgress.failed} / {batchProgress.total}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-gray-800">
              <div
                className="h-full rounded-full bg-purple-400 transition-all"
                style={{
                  width: `${batchProgress.total === 0 ? 0 : ((batchProgress.completed + batchProgress.skipped + batchProgress.failed) / batchProgress.total) * 100}%`
                }}
              />
            </div>
            <p className="mt-2 text-xs text-gray-500">
              completed {batchProgress.completed}, cached {batchProgress.skipped}, failed {batchProgress.failed}
            </p>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-red-300" />
            <p>{error}</p>
          </div>
        </div>
      )}

      {batchFailures.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
          <div className="mb-3 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 flex-shrink-0 text-amber-200" />
            <h3 className="font-semibold">{t.failedBlocksTitle}</h3>
          </div>
          <div className="space-y-2">
            {batchFailures.slice(-12).map(failure => (
              <div
                key={`${failure.pageIndex}:${failure.blockIndex}:${failure.error}`}
                className="rounded-lg border border-amber-300/20 bg-black/20 p-3"
              >
                <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-amber-200">
                  <span>
                    {t.failedBlockMeta
                      .replace('{page}', String(failure.pageIndex + 1))
                      .replace('{block}', String(failure.blockIndex))}
                  </span>
                  <span className="text-amber-300/60">·</span>
                  <span className="break-all text-amber-100/80">{failure.error}</span>
                </div>
                <p className="whitespace-pre-wrap break-words text-xs text-amber-50/90">
                  {failure.text}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {mokuroFile && currentPage ? (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
          <section className="min-w-0">

            <div ref={pageContainerRef} className="overflow-auto rounded-xl bg-gray-950/70">
              {currentImage ? (
                <div
                  className="relative mx-auto overflow-hidden rounded-lg bg-black"
                  style={{ maxWidth: currentPage.img_width }}
                >
                  <img
                    src={currentImage === loadedImage?.image ? loadedImage.url : undefined}
                    style={{ aspectRatio: `${currentPage.img_width} / ${currentPage.img_height}` }}
                    alt={`Mokuro page ${currentPageIndex + 1}`}
                    className="block h-auto w-full select-none"
                  />
                  <div className="absolute inset-0">
                    {currentBlocks.map(({ block, blockIndex, text }) => {
                      const selection = { pageIndex: currentPageIndex, blockIndex, text }
                      const selected = selectedBlock?.pageIndex === currentPageIndex && selectedBlock.blockIndex === blockIndex
                      const analyzed = Boolean(notesFor(getCacheKey(selection)))

                      return (
                        <button
                          key={`${currentPageIndex}-${blockIndex}`}
                          type="button"
                          data-block-index={blockIndex}
                          aria-label={`OCR block ${blockIndex + 1}: ${text}`}
                          title={text || 'Empty OCR block'}
                          onClick={() => handleBlockSelect(blockIndex, text)}
                          style={getBlockStyle(block, currentPage)}
                          className={`absolute rounded-sm border transition-colors ${
                            selected
                              ? 'border-amber-300 bg-amber-300/25 shadow-[0_0_0_2px_rgba(251,191,36,0.35)]'
                              : analyzed
                                ? 'border-emerald-300/80 bg-emerald-300/10 hover:bg-emerald-300/25'
                                : 'border-cyan-300/70 bg-cyan-300/5 hover:bg-cyan-300/20'
                          }`}
                        >
                          <span className="sr-only">{text}</span>
                          {analyzed && (
                            <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-emerald-300 shadow" />
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex min-h-[420px] items-center justify-center rounded-lg border border-dashed border-white/15 bg-gray-950/60 p-8 text-center">
                  <div className="max-w-md">
                    <FolderOpen className="mx-auto mb-3 h-10 w-10 text-gray-500" />
                    <h4 className="font-semibold text-white">{t.noImageTitle}</h4>
                    <p className="mt-2 text-sm text-gray-400">
                      {t.noImageBody} <span className="font-mono text-gray-300">{currentPage.img_path}</span>
                    </p>
                  </div>
                </div>
              )}

              <div className="mt-4 rounded-2xl border border-white/10 bg-white/5 p-4">
                <div className="mb-3 flex items-center gap-2">
                  <Search size={16} className="text-cyan-300" />
                  <h3 className="font-semibold text-white">{t.ocrBlocks}</h3>
                  <span className="ml-auto rounded-full border border-white/10 px-2 py-0.5 text-xs text-gray-400">
                    {analyzedCountForCurrentPage} / {dialogueBlocks.length}
                  </span>
                </div>
                {currentBlocks.length > 0 ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
                    {currentBlocks.map(({ blockIndex, text }) => {
                      const selection = { pageIndex: currentPageIndex, blockIndex, text }
                      const selected = selectedBlock?.pageIndex === currentPageIndex && selectedBlock.blockIndex === blockIndex
                      const analyzed = Boolean(notesFor(getCacheKey(selection)))

                      return (
                        <button
                          key={`block-grid-${blockIndex}`}
                          type="button"
                          data-block-index={blockIndex}
                          onClick={() => handleBlockSelect(blockIndex, text)}
                          disabled={!text}
                          className={`flex h-full flex-col rounded-lg border p-3 text-left transition-colors ${
                            selected
                              ? 'border-amber-300/70 bg-amber-400/20'
                              : analyzed
                                ? 'border-emerald-300/40 bg-emerald-400/10 hover:bg-emerald-400/15'
                                : 'border-white/10 bg-gray-950/40 hover:bg-white/10'
                          } disabled:cursor-not-allowed disabled:opacity-40`}
                        >
                          <div className="mb-1 flex items-center justify-between text-xs text-gray-500">
                            <span>Block {blockIndex + 1}</span>
                            <span className="inline-flex items-center gap-1">
                              {analyzed && <CheckCircle2 size={12} className="text-emerald-300" />}
                              {text.length} chars
                            </span>
                          </div>
                          <p
                            lang="ja"
                            className="font-japanese text-sm leading-relaxed text-gray-100 whitespace-pre-wrap break-words select-text"
                          >
                            {text || 'Empty block'}
                          </p>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="rounded-lg border border-white/10 bg-gray-950/40 p-3 text-sm text-gray-400">
                    {t.emptyBlocks}
                  </p>
                )}
              </div>
            </div>
          </section>

          {wide ? panel : selectedBlock && sheetOpen ? createPortal(panel, document.body) : null}
        </div>
      ) : !shelf.length ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-white/5 p-8 text-center">
          <FolderOpen className="mx-auto mb-3 h-10 w-10 text-gray-500" />
          <h3 className="font-semibold text-white">{t.loadStartTitle}</h3>
          <p className="mt-2 text-sm text-gray-400">{t.loadStartBody}</p>
        </div>
      ) : null}
    </div>
  )
}
