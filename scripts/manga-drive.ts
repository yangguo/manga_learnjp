import { existsSync, readFileSync } from 'node:fs'
import { atomic, digest } from './manga-source'

const base = 'https://www.googleapis.com/drive/v3/files'
const endpoint = 'https://www.googleapis.com/upload/drive/v3/files'
const fields = 'id,name,size,sha256Checksum,shared,trashed,ownedByMe,webViewLink'
type Remote = {
  id: string
  name: string
  size: string
  sha256Checksum: string
  shared: boolean
  trashed: boolean
  ownedByMe: boolean
  webViewLink: string
}
type Transfer = { id: string; name: string; session?: string; link?: string }

export async function upload(file: string, hash: string, name: string, token: string, send = fetch) {
  if (!token) throw Error('Set GOOGLE_DRIVE_ACCESS_TOKEN')
  const data = readFileSync(file)
  if (digest(data) !== hash) throw Error('Local archive changed')
  const path = file + '.' + hash + '.drive.json'
  let state: Transfer = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { id: '', name }
  name = state.name
  const save = () => atomic(path, JSON.stringify(state))
  async function request(url: string, init: RequestInit = {}, allowed: number[] = []) {
    const headers = new Headers(init.headers)
    headers.set('Authorization', 'Bearer ' + token)
    const response = await send(url, {
      ...init,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(120000)
    }).catch(() => {
      throw Error('Drive interrupted; rerun to resume')
    })
    if (!response.ok && !allowed.includes(response.status)) throw Error('Drive HTTP ' + response.status)
    return response
  }
  function verify(remote: Remote) {
    if (
      !remote.id ||
      (state.id && remote.id !== state.id) ||
      remote.name !== name ||
      remote.trashed !== false ||
      remote.shared !== false ||
      !remote.ownedByMe ||
      remote.size !== String(data.length) ||
      remote.sha256Checksum !== hash ||
      !remote.webViewLink
    )
      throw Error('Cannot verify private Drive file or checksum')
    state = { id: remote.id, name, link: remote.webViewLink }
    save()
    return remote.webViewLink
  }
  const lookup = () => request(base + '/' + encodeURIComponent(state.id) + '?fields=' + fields, {}, [404])
  let offset = 0
  if (state.id) {
    const current = await lookup()
    if (current.ok) return verify(await current.json())
    if (state.link) throw Error('Previously verified file inaccessible')
  } else {
    const q = "'root' in parents and trashed=false and name='" + name.replace(/['\\]/g, '\\$&') + "'"
    const query = new URLSearchParams({ q, fields: 'nextPageToken,incompleteSearch,files(' + fields + ')' })
    const list = await (await request(base + '?' + query)).json()
    if (list.incompleteSearch || list.nextPageToken || list.files.length > 1) throw Error('Ambiguous Drive name')
    if (list.files.length) return verify(list.files[0])
    const ids = await (await request(base + '/generateIds?count=1&space=drive')).json()
    state.id = ids.ids[0]
    if (!state.id) throw Error('No Drive ID')
    save()
  }
  const put = (range: string, body?: Uint8Array<ArrayBuffer>) => {
    const url = new URL(state.session!)
    if (url.origin + url.pathname !== endpoint || url.username || url.password)
      throw Error('Invalid Drive session')
    return request(
      url.href,
      { method: 'PUT', headers: { 'Content-Range': 'bytes ' + range + '/' + data.length }, body },
      [308, 404, 410]
    )
  }
  function next(response: Response) {
    const range = response.headers.get('Range')
    if (!range) return 0
    const match = /^bytes=0-(\d+)$/.exec(range)
    if (!match || Number(match[1]) >= data.length) throw Error('Invalid Drive offset')
    return Number(match[1]) + 1
  }
  if (state.session) {
    const probe = await put('*', new Uint8Array())
    if (probe.ok) return verify(await (await lookup()).json())
    if (probe.status === 308) offset = next(probe)
    else delete state.session
  }
  if (!state.session) {
    const start = await request(endpoint + '?uploadType=resumable', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Upload-Content-Type': 'application/zip',
        'X-Upload-Content-Length': String(data.length)
      },
      body: JSON.stringify({ id: state.id, name, parents: ['root'] })
    })
    state.session = start.headers.get('Location') ?? ''
    if (!state.session) throw Error('No Drive session')
    save()
  }
  while (offset < data.length) {
    const end = Math.min(offset + 8 * 1024 * 1024, data.length)
    const response = await put(offset + '-' + (end - 1), new Uint8Array(data.subarray(offset, end)))
    if (response.ok) break
    if (response.status !== 308) throw Error('Session expired; rerun')
    const received = next(response)
    if (received <= offset || received > end) throw Error('Unexpected Drive offset')
    offset = received
  }
  const result = await lookup()
  if (!result.ok) throw Error('Drive file not found after upload')
  return verify(await result.json())
}
