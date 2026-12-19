import { IDBFactory } from 'fake-indexeddb'
import { expect, it } from 'vitest'
import { createLibrary, prepareLibraryBook } from './mokuro-library'
import type { BookFile } from './mokuro-archive'

const files = (text = '見た。', image = 'image', path = 'p.jpg'): BookFile[] => [
  { name: 'book.mokuro', read: async () => new Blob([JSON.stringify({
    title: 'Sample', volume_uuid: 'same', pages: [{img_path:path,img_width:10,img_height:10,blocks:[{box:[0,0,1,1],lines:[text]}]}]
  })]) },
  { name: path, read: async () => new Blob([image]) }
]
it('uses content rather than names or UUID alone', async () => {
  const original = await prepareLibraryBook(files(), 'one')
  expect((await prepareLibraryBook(files('見た。','image','renamed.jpg'),'two')).meta.id).toBe(original.meta.id)
  expect((await prepareLibraryBook(files('行く。'),'one')).meta.id).not.toBe(original.meta.id)
  expect((await prepareLibraryBook(files('見た。','other'),'one')).meta.id).not.toBe(original.meta.id)
  await expect(prepareLibraryBook(files().slice(0,1),'bad')).rejects.toThrow()
})
it('persists independent notes and progress without overwriting on reimport', async () => {
  const factory = new IDBFactory()
  const first = createLibrary(factory)
  const book = await prepareLibraryBook(files(),'one')
  const id = book.meta.id
  await first.save(book)
  await first.writePage(id,0,'notes')
  await first.writePredicates(id,0,'predicates')
  await first.writeProgress(id,{pageIndex:0,selectedBlockIndex:0})
  const second = createLibrary(factory)
  await second.save(book)
  const reopened = await second.open(id)
  expect(reopened.pages[0]).toBe('notes')
  expect(reopened.predicates[0]).toBe('predicates')
  expect(reopened.meta.progress.selectedBlockIndex).toBe(0)
  expect(reopened.source.kind).toBe('files')
  expect((await second.list()).length).toBe(1)
  await second.remove(id)
  await expect(first.writePage(id,0,'late')).rejects.toThrow()
  expect(await first.list()).toEqual([])
})
it('does not publish metadata if the source cannot be cloned', async () => {
  const library = createLibrary(new IDBFactory())
  const book = await prepareLibraryBook(files(),'one')
  await expect(library.save({...book,source:{kind:'zip',blob: (()=>null) as unknown as Blob}})).rejects.toThrow()
  expect(await library.list()).toEqual([])
})

it('does not overwrite a concurrent update while merging a duplicate import', async () => {
  const library = createLibrary(new IDBFactory())
  const book = await prepareLibraryBook(files(),'one')
  const id = book.meta.id
  await library.save(book)
  await library.writePage(id,0,'old')
  const previous = await library.open(id)
  await library.writePage(id,0,'other tab')
  await expect(library.save({...book,pages:{0:'merged'}},previous)).rejects.toThrow()
  expect((await library.open(id)).pages[0]).toBe('other tab')
})

it('rejects stale page and predicate writes rather than erasing another session', async () => {
  const library = createLibrary(new IDBFactory())
  const book = await prepareLibraryBook(files(),'one')
  const id = book.meta.id
  await library.save(book)
  await library.writePage(id,0,'new page',null)
  await library.writePredicates(id,0,'new predicate',null)
  await expect(library.writePage(id,0,'stale page',null)).rejects.toThrow()
  await expect(library.writePredicates(id,0,'stale predicate',null)).rejects.toThrow()
  expect((await library.open(id)).pages[0]).toBe('new page')
  expect((await library.open(id)).predicates[0]).toBe('new predicate')
})
