import type { BookFile } from './mokuro-archive'
import type { MokuroReadingProgress } from './mokuro-progress'
import {
  createMokuroImageLookup, findMokuroPageImageFile, parseMokuroFileContent, planMokuroDirectoryImport
} from './mokuro'

export type SavedFile = { name: string; webkitRelativePath?: string; blob: Blob }
export type LibrarySource = { kind: 'zip'; blob: Blob } | { kind: 'files'; files: SavedFile[] }
export interface LibraryMeta {
  id: string
  title: string
  sourceName: string
  pageCount: number
  size: number
  cover: Blob
  progress: MokuroReadingProgress
  lastOpened: number
}
export interface LibraryBook {
  meta: LibraryMeta
  source: LibrarySource
  pages: Record<number, string>
  predicates: Record<number, string>
}

async function hash(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)),
    n => n.toString(16).padStart(2,'0')).join('')
}

export async function prepareLibraryBook(files: BookFile[], sourceName: string, zip?: Blob): Promise<LibraryBook> {
  const plan = planMokuroDirectoryImport(files)
  const book = parseMokuroFileContent(await (await plan.mokuroFile.read()).text())
  const lookup = createMokuroImageLookup(plan.imageFiles)
  const saved: SavedFile[] = []
  const fingerprints: string[] = []
  let cover: Blob | undefined
  const add = async (file: BookFile, blob?: Blob) => {
    const value = blob ?? await file.read()
    saved.push({ name:file.name, webkitRelativePath:file.webkitRelativePath, blob:value })
  }
  for (const page of book.pages) {
    const file = findMokuroPageImageFile(page,lookup)
    if (!file) throw Error('Missing page image: '+page.img_path)
    const blob = await file.read()
    if (!blob.size) throw Error('Empty page image')
    if (!cover) cover = blob
    fingerprints.push(await hash(await blob.arrayBuffer()))
    if (!zip && !saved.some(f=>f.name===file.name)) await add(file,blob)
  }
  if (!cover) throw Error('Empty book')
  const normalized = book.pages.map(page=>({...page,img_path:''}))
  const id = await hash(new TextEncoder().encode(JSON.stringify([normalized,fingerprints])).buffer)
  if (!zip) {
    await add(plan.mokuroFile)
    for (const f of [...plan.cachePageFiles, ...(plan.legacyCacheFile ? [plan.legacyCacheFile] : []),
      ...files.filter(f=>/(?:^|\/)mokuro-analysis-cache\/predicates-\d+\.json$/.test(f.webkitRelativePath ?? ''))]) await add(f)
  }
  return {
    meta:{id,title:book.title || sourceName,sourceName,pageCount:book.pages.length,
      size:zip?.size ?? saved.reduce((n,f)=>n+f.blob.size,0),cover,
      progress:{pageIndex:0,selectedBlockIndex:null},lastOpened:Date.now()},
    source:zip ? {kind:'zip',blob:zip} : {kind:'files',files:saved}, pages:{},predicates:{}
  }
}

const request = <T>(req: IDBRequest<T>): Promise<T> => new Promise((resolve,reject)=>{
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})

type Note = { id:string; kind:'pages'|'predicates'; page:number; content:string }

export function createLibrary(factory: IDBFactory, name = 'manga-learnjp-library') {
  async function connect() {
    const req = factory.open(name,1)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('books',{keyPath:'id'})
      db.createObjectStore('sources')
      db.createObjectStore('notes',{keyPath:['id','kind','page']}).createIndex('book','id')
    }
    const db = await request(req)
    db.onversionchange = () => db.close()
    return db
  }
  async function transaction<T>(stores:string[], mode:IDBTransactionMode, work:(tx:IDBTransaction)=>Promise<T>) {
    const db = await connect()
    const tx = db.transaction(stores,mode)
    const done = new Promise<void>((resolve,reject)=>{
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? Error('Storage transaction aborted'))
      tx.onerror = () => reject(tx.error ?? Error('Storage transaction failed'))
    })
    // Handle abort even if a concurrent request fails first.
    void done.catch(()=>{})
    try {
      const result = await work(tx)
      await done
      return result
    } catch(error) {
      try { tx.abort() } catch { /* Already completed/aborted. */ }
      await done.catch(()=>{})
      throw error
    } finally { db.close() }
  }
  const find = async (tx:IDBTransaction,id:string):Promise<LibraryMeta> => {
    const meta = await request(tx.objectStore('books').get(id))
    if (!meta) throw Error('Book not found')
    return meta
  }
  return {
    list: () => transaction(['books'],'readonly',async tx=>{
      const books:LibraryMeta[] = await request(tx.objectStore('books').getAll())
      return books.sort((a,b)=>b.lastOpened-a.lastOpened)
    }),
    save: (book:LibraryBook, previous?:LibraryBook) => transaction(['books','sources','notes'],'readwrite',async tx=>{
      const id = book.meta.id
      const old:LibraryMeta|undefined = await request(tx.objectStore('books').get(id))
      if (previous && !old) throw Error('Book removed during import')
      if (!old) {
        await request(tx.objectStore('books').add(book.meta))
        await request(tx.objectStore('sources').add(book.source,id))
      }
      const notes = tx.objectStore('notes')
      for (const kind of ['pages','predicates'] as const) {
        for (const [page,content] of Object.entries(book[kind])) {
          const key = [id,kind,Number(page)]
          const existing:Note|undefined = await request(notes.get(key))
          if (previous && existing?.content !== previous[kind][Number(page)]) throw Error('Book changed during import')
          if (!existing || previous) await request(notes.put({id,kind,page:Number(page),content}))
        }
      }
      const result:LibraryBook = {meta:old ?? book.meta,source:book.source,pages:{},predicates:{}}
      for (const note of await request(notes.index('book').getAll(id)) as Note[]) result[note.kind][note.page] = note.content
      return result
    }),
    open: (id:string) => transaction(['books','sources','notes'],'readonly',async tx=>{
      const meta = await find(tx,id)
      const source:LibrarySource = await request(tx.objectStore('sources').get(id))
      if (!source) throw Error('Missing local book files')
      const notes:Note[] = await request(tx.objectStore('notes').index('book').getAll(id))
      const result:LibraryBook = {meta,source,pages:{},predicates:{}}
      for (const note of notes) result[note.kind][note.page] = note.content
      return result
    }),
    writePage: (id:string,page:number,content:string,expected?:string|null) => writeNote(id,'pages',page,content,expected),
    writePredicates: (id:string,page:number,content:string,expected?:string|null) => writeNote(id,'predicates',page,content,expected),
    writeProgress: (id:string,progress:MokuroReadingProgress) => transaction(['books'],'readwrite',async tx=>{
      const meta = await find(tx,id)
      await request(tx.objectStore('books').put({...meta,progress,lastOpened:Date.now()}))
    }),
    remove: (id:string) => transaction(['books','sources','notes'],'readwrite',async tx=>{
      const notes = tx.objectStore('notes')
      for (const key of await request(notes.index('book').getAllKeys(id))) await request(notes.delete(key))
      await request(tx.objectStore('sources').delete(id))
      await request(tx.objectStore('books').delete(id))
    })
  }
  function writeNote(id:string,kind:Note['kind'],page:number,content:string,expected?:string|null) {
    return transaction(['books','notes'],'readwrite',async tx=>{
      const meta = await find(tx,id)
      if (!Number.isInteger(page) || page<0 || page>=meta.pageCount) throw Error('Invalid page')
      const notes = tx.objectStore('notes')
      const old:Note|undefined = await request(notes.get([id,kind,page]))
      if (expected !== undefined && (old?.content ?? null) !== expected) throw Error('Notes changed in another session')
      await request(notes.put({id,kind,page,content}))
    })
  }
}

export const browserLibrary = () => createLibrary(window.indexedDB)
export function storedFiles(source: Extract<LibrarySource,{kind:'files'}>): BookFile[] {
  return source.files.map(f=>({name:f.name,webkitRelativePath:f.webkitRelativePath,read:async()=>f.blob}))
}
