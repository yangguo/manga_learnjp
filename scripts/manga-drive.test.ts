import { test, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { upload } from './manga-drive'
import { digest } from './manga-source'

const session = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=test'
const data = Buffer.from('1234')
const hash = digest(data)
const remote = {
  id: 'id1',
  name: 'sample.zip',
  size: '4',
  sha256Checksum: hash,
  shared: false,
  trashed: false,
  ownedByMe: true,
  webViewLink: 'https://drive.google.com/test'
}
function setup() {
  const file = join(mkdtempSync(join(tmpdir(), 'drive-')), 'sample.zip')
  writeFileSync(file, data)
  const calls: string[] = []
  const queue: (Response | Error)[] = []
  const send: typeof fetch = async (url, init) => {
    calls.push(url === session ? new Headers(init?.headers).get('Content-Range')! : String(url))
    const next = queue.shift()
    if (!(next instanceof Response)) throw Error('network')
    return next
  }
  const start = (name = 'sample.zip') => upload(file, hash, name, 'token', send)
  return { calls, queue, start }
}
const begin = () => [
  Response.json({ files: [] }),
  Response.json({ ids: ['id1'] }),
  new Response(null, { headers: { Location: session } })
]
test('resume after interruption probes persisted session and follows 308 offset', async () => {
  const { queue, calls, start } = setup()
  queue.push(...begin(), new Error())
  await expect(start()).rejects.toThrow()
  queue.push(
    new Response(null, { status: 404 }),
    new Response(null, { status: 308, headers: { Range: 'bytes=0-1' } }),
    Response.json({}),
    Response.json(remote)
  )
  expect(await start()).toBe(remote.webViewLink)
  expect(calls.slice(-3, -1)).toEqual(['bytes */4', 'bytes 2-3/4'])
})
test('lost final response checks ID before retry despite local rename', async () => {
  const { queue, calls, start } = setup()
  queue.push(...begin(), new Error())
  await expect(start()).rejects.toThrow()
  queue.push(Response.json(remote))
  expect(await start('renamed.zip')).toBe(remote.webViewLink)
  expect(calls.at(-1)).toContain('/files/id1?')
})
test.each([{ shared: true }, { sha256Checksum: 'bad' }, { trashed: true }, { id: 'collision', size: '3' }])(
  'refuse unsafe existing names %j',
  async (change) => {
    const { queue, start } = setup()
    queue.push(Response.json({ files: [{ ...remote, ...change }] }))
    await expect(start()).rejects.toThrow(/verify/i)
  }
)
test('expired token stops before uploading', async () => {
  const { queue, start } = setup()
  queue.push(new Response(null, { status: 401 }))
  await expect(start()).rejects.toThrow(/401/)
})
