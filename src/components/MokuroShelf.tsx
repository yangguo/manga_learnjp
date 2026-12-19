'use client'

import { useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { BookOpen, Trash2 } from 'lucide-react'
import type { LibraryMeta } from '@/lib/mokuro-library'

function Cover({ book }: {book: LibraryMeta}) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(()=>{
    const value = URL.createObjectURL(book.cover)
    if (ref.current) ref.current.src = value
    return ()=>URL.revokeObjectURL(value)
  },[book.cover])
  return <Image ref={ref} src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" unoptimized width={180} height={240} alt="" className="h-full w-full object-contain" />
}
const mb = (bytes:number) => (bytes/1024**2).toFixed(1)+' MB'

export default function MokuroShelf({books,error,busy,zh,onOpen,onRemove}:{
  books:LibraryMeta[]; error:string; busy:boolean; zh:boolean
  onOpen:(id:string)=>void; onRemove:(id:string)=>void
}) {
  const [estimate,setEstimate] = useState<StorageEstimate|null>(null)
  useEffect(()=>{
    void navigator.storage?.estimate?.().then(setEstimate).catch(()=>{})
  },[books])
  return <section aria-label={zh?'本地书架':'Local library'} className="rounded-2xl border border-gray-700 bg-white/5 p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-white"><BookOpen size={20}/>{zh?'本地书架':'Local library'}</h2>
      <span className="text-xs text-gray-400">{books.length} {zh?'卷':'books'}{estimate?.usage !== undefined && ' · '+mb(estimate.usage)}</span>
    </div>
    <p className="mt-1 text-xs leading-relaxed text-gray-400">{zh?'仅保存在当前浏览器。清理网站数据可能丢失，请保留原学习包。':'Saved in this browser only. Keep your original study ZIP as a backup.'}</p>
    {error && <p role="alert" className="mt-3 text-sm text-amber-200">{error}</p>}
    {!books.length && !error && <p className="mt-4 text-sm text-gray-300">{zh?'导入 ZIP 或漫画目录后会自动出现在这里。':'Import a ZIP or folder to add a book automatically.'}</p>}
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {books.map(book=><article key={book.id} className="min-w-0 overflow-hidden rounded-xl border border-white/10 bg-gray-950/70">
        <button type="button" disabled={busy} onClick={()=>onOpen(book.id)} className="block w-full text-left disabled:opacity-50">
          <div className="flex aspect-[3/4] items-center justify-center overflow-hidden bg-black/30"><Cover book={book}/></div>
          <div className="p-2.5">
            <h3 title={book.title} className="truncate text-sm font-medium text-white">{book.title}</h3>
            <div className="mt-1 text-xs text-gray-300">{zh?'第 ': 'Page '}{book.progress.pageIndex+1} / {book.pageCount}{zh?' 页':''}</div>
            <div className="my-2 h-1 overflow-hidden rounded bg-gray-700"><div className="h-full bg-cyan-400" style={{width:Math.min(100,(book.progress.pageIndex+1)/book.pageCount*100)+'%'}}/></div>
            <span className="text-xs font-medium text-cyan-200">{zh?'继续阅读':'Continue reading'}</span>
          </div>
        </button>
        <div className="flex items-center justify-between border-t border-white/10 px-2.5 py-1">
          <span className="text-xs text-gray-400">{mb(book.size)}</span>
          <button type="button" disabled={busy} aria-label={zh?'删除 '+book.title:'Remove '+book.title} className="p-2 text-gray-400 hover:text-red-300"
            onClick={()=>{if(window.confirm(zh?'删除这本漫画的本地副本与解析？原文件不会删除。':'Remove the local copy and notes? The original file is not affected.'))onRemove(book.id)}}><Trash2 size={16}/></button>
        </div>
      </article>)}
    </div>
  </section>
}
