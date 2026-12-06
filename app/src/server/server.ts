import { spawn } from 'child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { readFile, stat } from 'fs/promises'
import http from 'http'
import { DatabaseSync } from 'node:sqlite'
import { extname, join, resolve } from 'path'
import { WebSocket, WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT || 3000)
const DATA = resolve(process.env.DATA_DIR || './data')
const CLIENT = resolve(process.env.CLIENT_DIR || './dist/client')
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || ''
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || 500) * 1024 * 1024
const TRANSCODE = (process.env.TRANSCODE || '1') === '1'
if (!ADMIN_PASSWORD) { console.error('ADMIN_PASSWORD not set'); process.exit(1) }

for (const d of ['rooms', 'assets']) mkdirSync(join(DATA, d), { recursive: true })
const secretFile = join(DATA, 'secret.key')
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString('hex'), { mode: 0o600 })
const SECRET = readFileSync(secretFile, 'utf8').trim()

// ---------- classes ----------
type Mode = 'edit' | 'view'
interface ClassInfo { id: string; name: string; code: string; createdAt: string; mode?: Mode }
const modeOf = (c: ClassInfo): Mode => (c.mode === 'view' ? 'view' : 'edit') // missing = edit (older classes)
const parseMode = (v: unknown): Mode | null => (v === 'view' || v === 'edit' ? v : null)
const classesFile = join(DATA, 'classes.json')
let classes: ClassInfo[] = existsSync(classesFile) ? JSON.parse(readFileSync(classesFile, 'utf8')) : []
function saveClasses() { writeFileSync(classesFile + '.tmp', JSON.stringify(classes, null, 2)); renameSync(classesFile + '.tmp', classesFile) }
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function randomCode(n = 6) { const b = randomBytes(n); let s = ''; for (let i = 0; i < n; i++) s += CODE_CHARS[b[i] % CODE_CHARS.length]; return s }
function normCode(c: string) { return String(c || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') }
function tokenFor(c: ClassInfo) { return createHmac('sha256', SECRET).update(c.id + ':' + c.code).digest('base64url') }
function checkToken(classId: string, token: string | null) {
  const c = classes.find((x) => x.id === classId); if (!c || !token) return null
  const a = Buffer.from(tokenFor(c)), b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b) ? c : null
}
function checkAdmin(req: http.IncomingMessage) {
  const h = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '')
  const a = createHmac('sha256', SECRET).update(h).digest(), b = createHmac('sha256', SECRET).update(ADMIN_PASSWORD).digest()
  return timingSafeEqual(a, b)
}
// Admin board token: derived from secret + admin password, so changing the password revokes it. Never the password itself.
const ADMIN_TOKEN = createHmac('sha256', SECRET).update('admin-board:' + ADMIN_PASSWORD).digest('base64url')
function checkAdminToken(t: string | null | undefined) {
  if (!t) return false
  const a = createHmac('sha256', SECRET).update(String(t)).digest(), b = createHmac('sha256', SECRET).update(ADMIN_TOKEN).digest()
  return timingSafeEqual(a, b)
}

// ---------- rooms (Excalidraw element sync) ----------
type El = { id: string; version: number; versionNonce: number; [k: string]: unknown }
interface Peer { ws: WebSocket; id: string; name: string; admin: boolean; ptr?: { x: number; y: number; b: string; tool: string; sel?: Record<string, true> }; ptrDirty: boolean; alive: boolean }
const MAX_ELEMENTS = 20000
class BoardRoom {
  els = new Map<string, El>()
  dirty = new Set<string>()
  peers = new Map<string, Peer>()
  db: DatabaseSync
  timer: NodeJS.Timeout
  flushTimer: NodeJS.Timeout
  closed = false
  constructor(public id: string) {
    this.db = new DatabaseSync(join(DATA, 'rooms', `${id}.board.db`))
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS elements (id TEXT PRIMARY KEY, v INTEGER NOT NULL, json TEXT NOT NULL)')
    for (const row of this.db.prepare('SELECT json FROM elements').all() as any[]) { const e = JSON.parse(row.json); this.els.set(e.id, e) }
    this.timer = setInterval(() => this.sendPointers(), 80)
    this.flushTimer = setInterval(() => this.flush(), 1000)
    console.log('room loaded', id, this.els.size, 'elements')
  }
  flush() {
    if (!this.dirty.size) return
    const up = this.db.prepare('INSERT INTO elements (id, v, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET v = excluded.v, json = excluded.json')
    this.db.exec('BEGIN')
    try { for (const id of this.dirty) { const e = this.els.get(id); if (e) up.run(id, e.version, JSON.stringify(e)) } this.db.exec('COMMIT') } catch (err) { this.db.exec('ROLLBACK'); console.error('flush failed', err); return }
    this.dirty.clear()
  }
  send(p: Peer, msg: unknown) { if (p.ws.readyState === WebSocket.OPEN) p.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)) }
  broadcast(msg: unknown, except?: string) { const s = JSON.stringify(msg); for (const p of this.peers.values()) if (p.id !== except) this.send(p, s) }
  sendPointers() {
    const list = [...this.peers.values()].filter((p) => p.ptrDirty && p.ptr).map((p) => { p.ptrDirty = false; return { id: p.id, name: p.name, ...p.ptr } })
    if (!list.length) return
    const s = JSON.stringify({ t: 'ptrs', list })
    for (const p of this.peers.values()) this.send(p, s)
  }
  mode(): Mode { const c = classes.find((x) => x.id === this.id); return c ? modeOf(c) : 'view' }
  canEdit(p: Peer) { return p.admin || this.mode() === 'edit' }
  join(ws: WebSocket, name: string, admin: boolean) {
    const peer: Peer = { ws, id: randomBytes(6).toString('hex'), name, admin, ptrDirty: false, alive: true }
    this.peers.set(peer.id, peer)
    const els = [...this.els.values()].sort((a: any, b: any) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0))
    this.send(peer, { t: 'init', you: peer.id, mode: this.mode(), admin, els, users: [...this.peers.values()].map((p) => ({ id: p.id, name: p.name })) })
    this.broadcast({ t: 'join', id: peer.id, name }, peer.id)
    ws.on('pong', () => (peer.alive = true))
    ws.on('message', (raw) => {
      let m: any; try { m = JSON.parse(String(raw)) } catch { return }
      if (m.t === 'el' && Array.isArray(m.els)) {
        if (!this.canEdit(peer)) {
          rejectedWs++
          // tell the client it is read-only and give it the authoritative versions back so it reverts
          const back = m.els.map((e: any) => e && typeof e.id === 'string' && this.els.get(e.id)).filter(Boolean).slice(0, 2000)
          this.send(peer, { t: 'denied', reason: 'view-only', mode: this.mode() })
          if (back.length) this.send(peer, { t: 'el', els: back })
          return
        }
        const accepted: El[] = []
        for (const e of m.els) {
          if (!e || typeof e.id !== 'string' || e.id.length > 64 || typeof e.version !== 'number') continue
          const cur = this.els.get(e.id)
          if (!cur && this.els.size >= MAX_ELEMENTS) continue
          if (!cur || e.version > cur.version || (e.version === cur.version && e.versionNonce < cur.versionNonce)) { this.els.set(e.id, e); this.dirty.add(e.id); accepted.push(e) }
        }
        if (accepted.length) this.broadcast({ t: 'el', els: accepted }, peer.id)
      } else if (m.t === 'ptr') {
        peer.ptr = { x: +m.x || 0, y: +m.y || 0, b: m.b === 'down' ? 'down' : 'up', tool: m.tool === 'laser' ? 'laser' : 'pointer', sel: m.sel && typeof m.sel === 'object' ? m.sel : undefined }
        peer.ptrDirty = true
      }
    })
    ws.on('close', () => {
      this.peers.delete(peer.id); this.broadcast({ t: 'leave', id: peer.id })
      if (!this.peers.size) this.close()
    })
  }
  ping() { for (const p of this.peers.values()) { if (!p.alive) { p.ws.terminate(); continue } p.alive = false; try { p.ws.ping() } catch {} } }
  close() {
    if (this.closed) return; this.closed = true
    clearInterval(this.timer); clearInterval(this.flushTimer); this.flush()
    for (const p of this.peers.values()) try { p.ws.close(4000, 'room closed') } catch {}
    try { this.db.close() } catch {}
    rooms.delete(this.id); console.log('room closed', this.id)
  }
}
let rejectedWs = 0, rejectedUploads = 0
const rooms = new Map<string, BoardRoom>()
function getRoom(id: string) { let r = rooms.get(id); if (!r || r.closed) { r = new BoardRoom(id); rooms.set(id, r) } return r }
setInterval(() => { for (const r of rooms.values()) r.ping() }, 30000)
function dropRoom(id: string) {
  rooms.get(id)?.close()
  for (const f of [`${id}.board.db`, `${id}.board.db-wal`, `${id}.board.db-shm`, `${id}.db`, `${id}.db-wal`, `${id}.db-shm`]) rmSync(join(DATA, 'rooms', f), { force: true })
  rmSync(join(DATA, 'assets', id), { recursive: true, force: true })
}

// ---------- helpers ----------
function json(res: http.ServerResponse, code: number, body: unknown) {
  const s = JSON.stringify(body); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(s)
}
async function readJson(req: http.IncomingMessage): Promise<any> {
  let size = 0; const chunks: Buffer[] = []
  for await (const c of req) { size += c.length; if (size > 64 * 1024) throw new Error('too large'); chunks.push(c) }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}
const safeName = (s: string) => /^[A-Za-z0-9._-]{1,200}$/.test(s) && !s.startsWith('.')
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain' }

// ---------- transcoding ----------
const queue: Array<{ path: string; meta: string }> = []
let busy = false
function run(cmd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((ok) => { const p = spawn(cmd, args); let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', () => {}); p.on('error', () => ok({ code: -1, out: '' })); p.on('close', (code) => ok({ code: code ?? -1, out })) })
}
async function pump() {
  if (busy) return; const job = queue.shift(); if (!job) return; busy = true
  try {
    const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=format_name', '-of', 'json', job.path])
    if (probe.code !== 0) { console.log('ffprobe failed/skip', job.path); return }
    const info = JSON.parse(probe.out || '{}')
    const v = (info.streams || []).find((s: any) => s.codec_type === 'video'); const a = (info.streams || []).find((s: any) => s.codec_type === 'audio')
    const meta = JSON.parse(readFileSync(job.meta, 'utf8'))
    const isMp4 = meta.type === 'video/mp4'
    const vOk = v?.codec_name === 'h264', aOk = !a || a.codec_name === 'aac' || a.codec_name === 'mp3'
    if (vOk && aOk && meta.type === 'video/mp4' && isMp4) { console.log('video already h264 mp4', job.path); return }
    const tmp = job.path + '.transcode.mp4'
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', job.path, '-map', '0:v:0', '-map', '0:a:0?']
    args.push(...(vOk ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '2']))
    args.push(...(aOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k']), '-movflags', '+faststart', tmp)
    console.log('transcoding', job.path, v?.codec_name, a?.codec_name)
    meta.transcoding = true; writeFileSync(job.meta, JSON.stringify(meta))
    const r = await run('nice', ['-n', '15', 'ffmpeg', ...args])
    if (r.code === 0 && existsSync(tmp)) {
      renameSync(tmp, job.path); meta.type = 'video/mp4'; meta.size = statSync(job.path).size; meta.transcoded = true
      console.log('transcoded ok', job.path)
    } else { rmSync(tmp, { force: true }); console.log('transcode failed', job.path, r.code) }
    delete meta.transcoding; writeFileSync(job.meta, JSON.stringify(meta))
  } catch (e) { console.error('transcode error', e) } finally { busy = false; setImmediate(pump) }
}

// ---------- uploads ----------
async function handleUpload(req: http.IncomingMessage, res: http.ServerResponse, classId: string, name: string, token: string | null, adminToken: string | null) {
  const cls = checkToken(classId, token)
  if (!cls) return json(res, 403, { error: 'forbidden' })
  if (modeOf(cls) === 'view' && !checkAdminToken(adminToken) && !checkAdmin(req)) { rejectedUploads++; req.resume(); return json(res, 403, { error: '보기 전용 수업에서는 업로드할 수 없습니다.', mode: 'view' }) }
  if (!safeName(name)) return json(res, 400, { error: 'bad name' })
  const len = Number(req.headers['content-length'] || 0)
  if (len > MAX_UPLOAD) return json(res, 413, { error: 'file too large', max: MAX_UPLOAD })
  const dir = join(DATA, 'assets', classId); mkdirSync(dir, { recursive: true })
  const path = join(dir, name), tmp = path + '.part'
  if (existsSync(path)) return json(res, 409, { error: 'exists' })
  const type = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0]
  let size = 0, aborted = false
  await new Promise<void>((ok) => {
    const out = createWriteStream(tmp)
    req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_UPLOAD && !aborted) { aborted = true; req.unpipe(out); out.destroy(); json(res, 413, { error: 'file too large', max: MAX_UPLOAD }); req.resume() } })
    req.pipe(out)
    out.on('finish', ok); out.on('close', ok); req.on('aborted', () => { aborted = true; out.destroy(); ok() })
  })
  if (aborted) { rmSync(tmp, { force: true }); if (!res.headersSent) json(res, 400, { error: 'aborted' }); return }
  renameSync(tmp, path)
  const meta = path + '.meta.json'
  writeFileSync(meta, JSON.stringify({ type, size, uploadedAt: new Date().toISOString() }))
  if (TRANSCODE && type.startsWith('video/')) { queue.push({ path, meta }); pump() }
  json(res, 200, { ok: true, size })
}
async function serveFile(req: http.IncomingMessage, res: http.ServerResponse, path: string, type: string, extra: Record<string, string> = {}) {
  let st; try { st = await stat(path) } catch { res.writeHead(404); return res.end('not found') }
  if (!st.isFile()) { res.writeHead(404); return res.end('not found') }
  const headers: Record<string, string | number> = { 'content-type': type, 'accept-ranges': 'bytes', 'last-modified': st.mtime.toUTCString(), ...extra }
  const range = req.headers.range
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    let start = m && m[1] ? Number(m[1]) : NaN, end = m && m[2] ? Number(m[2]) : st.size - 1
    if (m && !m[1] && m[2]) { start = Math.max(0, st.size - Number(m[2])); end = st.size - 1 }
    if (!m || isNaN(start) || start >= st.size || end < start) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end() }
    end = Math.min(end, st.size - 1)
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${st.size}`, 'content-length': end - start + 1 })
    if (req.method === 'HEAD') return res.end()
    return createReadStream(path, { start, end }).pipe(res)
  }
  res.writeHead(200, { ...headers, 'content-length': st.size })
  if (req.method === 'HEAD') return res.end()
  createReadStream(path).pipe(res)
}

// ---------- http ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://x'); const p = url.pathname; const m = req.method || 'GET'
    if (p === '/api/health') return json(res, 200, { ok: true, rooms: rooms.size, queue: queue.length + (busy ? 1 : 0), rejected: { ws: rejectedWs, uploads: rejectedUploads } })
    if (p === '/api/config') return json(res, 200, { maxUploadBytes: MAX_UPLOAD })
    if (p === '/api/join' && m === 'POST') {
      const body = await readJson(req); const code = normCode(body.code); const name = String(body.name || '').trim().slice(0, 40)
      if (!name) return json(res, 400, { error: '이름을 입력하세요.' })
      const c = classes.find((x) => x.code === code)
      if (!c) return json(res, 404, { error: '수업 코드가 올바르지 않습니다.' })
      return json(res, 200, { classId: c.id, className: c.name, token: tokenFor(c), name, mode: modeOf(c) })
    }
    if (p.startsWith('/api/admin/')) {
      if (!checkAdmin(req)) return json(res, 401, { error: '관리자 비밀번호가 올바르지 않습니다.' })
      if (p === '/api/admin/token' && m === 'POST') return json(res, 200, { adminToken: ADMIN_TOKEN })
      if (p === '/api/admin/classes' && m === 'GET') return json(res, 200, classes.map((c) => ({ ...c, mode: modeOf(c), active: rooms.get(c.id)?.peers.size ?? 0 })))
      if (p === '/api/admin/classes' && m === 'POST') {
        const body = await readJson(req); const name = String(body.name || '').trim().slice(0, 80)
        if (!name) return json(res, 400, { error: '수업 이름을 입력하세요.' })
        let code = normCode(body.code) || randomCode()
        if (code.length < 4) return json(res, 400, { error: '코드는 4자 이상이어야 합니다.' })
        if (classes.some((x) => x.code === code)) return json(res, 409, { error: '이미 사용 중인 코드입니다.' })
        const mode = body.mode === undefined ? 'edit' : parseMode(body.mode)
        if (!mode) return json(res, 400, { error: '모드가 올바르지 않습니다.' })
        const c: ClassInfo = { id: 'c' + randomBytes(8).toString('hex'), name, code, createdAt: new Date().toISOString(), mode }
        classes.push(c); saveClasses(); return json(res, 200, c)
      }
      const mm = /^\/api\/admin\/classes\/(c[0-9a-f]{16})$/.exec(p)
      if (mm) {
        const c = classes.find((x) => x.id === mm[1]); if (!c) return json(res, 404, { error: 'not found' })
        if (m === 'PATCH') {
          const body = await readJson(req)
          if (body.name !== undefined) { const n = String(body.name).trim().slice(0, 80); if (!n) return json(res, 400, { error: '수업 이름을 입력하세요.' }); c.name = n }
          if (body.code !== undefined) {
            const code = normCode(body.code) || randomCode()
            if (code.length < 4) return json(res, 400, { error: '코드는 4자 이상이어야 합니다.' })
            if (classes.some((x) => x.code === code && x.id !== c.id)) return json(res, 409, { error: '이미 사용 중인 코드입니다.' })
            c.code = code
          }
          let modeChanged = false
          if (body.mode !== undefined) {
            const md = parseMode(body.mode); if (!md) return json(res, 400, { error: '모드가 올바르지 않습니다.' })
            modeChanged = modeOf(c) !== md; c.mode = md
          }
          saveClasses()
          if (modeChanged) rooms.get(c.id)?.broadcast({ t: 'mode', mode: modeOf(c) }) // live switch for connected boards
          return json(res, 200, { ...c, mode: modeOf(c) })
        }
        if (m === 'DELETE') { classes = classes.filter((x) => x.id !== c.id); saveClasses(); dropRoom(c.id); return json(res, 200, { ok: true }) }
      }
      return json(res, 404, { error: 'not found' })
    }
    const um = /^\/uploads\/(c[0-9a-f]{16})\/([^/]+)$/.exec(p)
    if (um) {
      const name = decodeURIComponent(um[2])
      if (m === 'PUT' || m === 'POST') return handleUpload(req, res, um[1], name, url.searchParams.get('token'), String(req.headers['x-admin-token'] || '') || null)
      if ((m === 'GET' || m === 'HEAD') && safeName(name) && !name.endsWith('.meta.json') && !name.endsWith('.part')) {
        const path = join(DATA, 'assets', um[1], name)
        let type = 'application/octet-stream'
        try { type = JSON.parse(await readFile(path + '.meta.json', 'utf8')).type || type } catch {}
        return serveFile(req, res, path, type, { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' })
      }
      res.writeHead(404); return res.end()
    }
    if (m !== 'GET' && m !== 'HEAD') { res.writeHead(405); return res.end() }
    // static client
    let fp = join(CLIENT, decodeURIComponent(p))
    if (!fp.startsWith(CLIENT) || p.endsWith('/') || !existsSync(fp) || !statSync(fp).isFile()) fp = join(CLIENT, 'index.html')
    const isHtml = fp.endsWith('.html')
    return serveFile(req, res, fp, MIME[extname(fp)] || 'application/octet-stream', { 'cache-control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable' })
  } catch (e) {
    console.error(e); if (!res.headersSent) json(res, 500, { error: 'server error' }); else res.end()
  }
})
server.requestTimeout = 0
server.headersTimeout = 60_000

const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://x')
  const mm = /^\/connect\/(c[0-9a-f]{16})$/.exec(url.pathname)
  const c = mm && checkToken(mm[1], url.searchParams.get('token'))
  const name = String(url.searchParams.get('name') || '').trim().slice(0, 40) || '참여자'
  if (!mm || !c) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy() }
  const admin = checkAdminToken(url.searchParams.get('admin'))
  wss.handleUpgrade(req, socket, head, (ws) => { try { getRoom(c.id).join(ws, name, admin) } catch (e) { console.error(e); ws.close() } })
})

server.listen(PORT, () => console.log(`lecture-board listening on ${PORT}, data=${DATA}, classes=${classes.length}`))
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { for (const r of [...rooms.values()]) { try { r.close() } catch {} } process.exit(0) })
