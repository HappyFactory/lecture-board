import { CaptureUpdateAction, convertToExcalidrawElements, Excalidraw, MainMenu, reconcileElements, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clearJoin, fetchAdminToken, getAdminToken, JoinInfo, loadJoin, setAdminToken } from './session'
import { SyncSocket } from './sync'

const MAX = 500 * 1024 * 1024
type API = any

export function BoardPage({ classId }: { classId: string }) {
  const join = loadJoin(classId)
  if (!join) { location.href = '/'; return null }
  return <Board join={join} />
}

function safeObjectName(file: File) {
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? file.name.slice(dot).replace(/[^A-Za-z0-9.]/g, '').slice(0, 10) : ''
  const base = (dot >= 0 ? file.name.slice(0, dot) : file.name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'file'
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}-${base}${ext}`
}
function uploadWithProgress(url: string, file: Blob, type: string, onProgress: (p: number) => void): Promise<void> {
  const adminTok = getAdminToken()
  return new Promise((ok, fail) => {
    const x = new XMLHttpRequest(); x.open('PUT', url); x.setRequestHeader('content-type', type || 'application/octet-stream'); if (adminTok) x.setRequestHeader('x-admin-token', adminTok)
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    x.onload = () => (x.status < 300 || x.status === 409 ? ok() : fail(new Error(x.status === 413 ? '파일은 최대 500MB까지 업로드할 수 있습니다.' : x.status === 403 ? '보기 전용 수업에서는 업로드할 수 없습니다.' : '업로드 실패 (' + x.status + ')')))
    x.onerror = () => fail(new Error('업로드 중 네트워크 오류가 발생했습니다.'))
    x.send(file)
  })
}
const toSrc = (link: string) => { try { const u = new URL(link, location.origin); if (u.pathname.startsWith('/uploads/')) return location.origin + u.pathname } catch {} ; return link }
const fmtSize = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB')

function Board({ join }: { join: JoinInfo }) {
  const [api, setApi] = useState<API | null>(null)
  const apiRef = useRef<API | null>(null)
  const [status, setStatus] = useState<'connecting' | 'open' | 'closed' | 'denied'>('connecting')
  const [users, setUsers] = useState<Map<string, string>>(new Map())
  const [toast, setToast] = useState('')
  const sockRef = useRef<SyncSocket | null>(null)
  const sent = useRef(new Map<string, number>())
  const pending = useRef(new Map<string, any>())
  const flushTimer = useRef<any>(null)
  const myId = useRef('')
  const collabs = useRef(new Map<string, any>())
  const uploadedFiles = useRef(new Set<string>())
  const fetchingFiles = useRef(new Set<string>())
  const fileInput = useRef<HTMLInputElement>(null)
  const lastPtr = useRef(0)
  const initDone = useRef(false)
  const token = encodeURIComponent(join.token)
  const [mode, setMode] = useState<'edit' | 'view'>(join.mode === 'view' ? 'view' : 'edit')
  const [adminTok, setAdminTok] = useState(getAdminToken())
  const [isAdmin, setIsAdmin] = useState(false) // confirmed by the server in 'init'
  const readOnly = mode === 'view' && !isAdmin
  const readOnlyRef = useRef(readOnly); readOnlyRef.current = readOnly

  const fetchMissingFiles = useCallback((api: API) => {
    const have = api.getFiles()
    for (const el of api.getSceneElements()) {
      if (el.type !== 'image' || !el.fileId || have[el.fileId] || fetchingFiles.current.has(el.fileId)) continue
      const id = el.fileId; fetchingFiles.current.add(id)
      const attempt = async (n: number) => {
        try {
          const r = await fetch(`/uploads/${join.classId}/f-${id}`)
          if (!r.ok) throw new Error(String(r.status))
          const blob = await r.blob()
          const dataURL: string = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result as string); fr.readAsDataURL(blob) })
          uploadedFiles.current.add(id)
          api.addFiles([{ id, dataURL, mimeType: blob.type || 'image/png', created: Date.now() }])
        } catch { if (n < 15) setTimeout(() => attempt(n + 1), 2000); else fetchingFiles.current.delete(id) }
      }
      attempt(0)
    }
  }, [join.classId])

  const applyRemote = useCallback((remote: any[]) => {
    const api = apiRef.current; if (!api) return
    for (const e of remote) sent.current.set(e.id, Math.max(sent.current.get(e.id) ?? -1, e.version))
    const local = api.getSceneElementsIncludingDeleted()
    const merged = reconcileElements(local, remote, api.getAppState())
    api.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER })
    fetchMissingFiles(api)
  }, [fetchMissingFiles])

  useEffect(() => {
    if (!api) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const sock = new SyncSocket(`${proto}://${location.host}/connect/${join.classId}?token=${token}&name=${encodeURIComponent(join.name)}${adminTok ? '&admin=' + encodeURIComponent(adminTok) : ''}`)
    sockRef.current = sock
    sock.onStatus = setStatus
    sock.onMessage = (m) => {
      if (m.t === 'init') {
        myId.current = m.you
        const ro = m.mode === 'view' && !m.admin
        readOnlyRef.current = ro; setMode(m.mode === 'view' ? 'view' : 'edit'); setIsAdmin(!!m.admin)
        if (adminTok && !m.admin) { setAdminToken(''); } // stale token (password changed)
        collabs.current = new Map()
        setUsers(new Map(m.users.map((u: any) => [u.id, u.name])))
        applyRemote(m.els)
        if (!initDone.current) { initDone.current = true; api.history?.clear?.(); if (m.els.length) api.scrollToContent(undefined, { fitToContent: true, animate: false }) }
        // re-send anything local that the server may not have (offline edits)
        const mine = api.getSceneElementsIncludingDeleted().filter((e: any) => !m.els.some((r: any) => r.id === e.id && r.version >= e.version))
        if (mine.length && !ro) sock.send({ t: 'el', els: mine })
      } else if (m.t === 'el') applyRemote(m.els)
      else if (m.t === 'mode') { setMode(m.mode === 'view' ? 'view' : 'edit'); setToast(m.mode === 'view' ? '선생님이 보드를 보기 전용으로 바꿨습니다.' : '이제 보드를 편집할 수 있습니다.'); setTimeout(() => setToast(''), 4000) }
      else if (m.t === 'denied') { setMode('view') }
      else if (m.t === 'join') setUsers((u) => new Map(u).set(m.id, m.name))
      else if (m.t === 'leave') {
        setUsers((u) => { const n = new Map(u); n.delete(m.id); return n })
        collabs.current.delete(m.id); api.updateScene({ collaborators: new Map(collabs.current) })
      } else if (m.t === 'ptrs') {
        let changed = false
        for (const p of m.list) {
          if (p.id === myId.current) continue
          collabs.current.set(p.id, { username: p.name, pointer: { x: p.x, y: p.y, tool: p.tool }, button: p.b, selectedElementIds: p.sel || {}, id: p.id, socketId: p.id })
          changed = true
        }
        if (changed) api.updateScene({ collaborators: new Map(collabs.current) })
      }
    }
    return () => sock.close()
  }, [api, applyRemote, join.classId, join.name, token, adminTok])

  // Desktop mouse wheel = zoom around the cursor (like ctrl+wheel). Trackpads keep two-finger pan; pinch already sends ctrl+wheel.
  useEffect(() => {
    const isMouseWheel = (e: WheelEvent) => {
      if (e.deltaMode !== 0) return true // line/page units: classic mouse wheel (Firefox)
      if (e.deltaX !== 0) return false // two-finger trackpad pans often carry horizontal motion
      const wd = (e as any).wheelDeltaY as number | undefined
      if (wd && wd % 120 === 0) return true // Chrome/Edge/Safari report 120 per wheel notch
      return Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 100 // Windows: 100px per notch
    }
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (!(t instanceof HTMLCanvasElement) || !t.closest('.excalidraw')) return // only the canvas, not videos/menus
      if (!isMouseWheel(e)) return
      e.preventDefault(); e.stopImmediatePropagation()
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY
      t.dispatchEvent(new WheelEvent('wheel', { deltaX: 0, deltaY: dy, deltaMode: 0, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, ctrlKey: true, bubbles: true, cancelable: true, composed: true }))
    }
    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => window.removeEventListener('wheel', onWheel, { capture: true } as any)
  }, [])

  const onChange = useCallback((elements: readonly any[], _app: any, files: any) => {
    if (!sockRef.current || !initDone.current) return
    if (readOnlyRef.current) { for (const e of elements) sent.current.set(e.id, Math.max(sent.current.get(e.id) ?? -1, e.version)); return }
    for (const e of elements) {
      if ((sent.current.get(e.id) ?? -1) < e.version) { sent.current.set(e.id, e.version); pending.current.set(e.id, e) }
    }
    if (pending.current.size && !flushTimer.current) {
      flushTimer.current = setTimeout(() => {
        flushTimer.current = null
        const els = [...pending.current.values()]; pending.current.clear()
        sockRef.current?.send({ t: 'el', els })
      }, 50)
    }
    // upload newly added image files (Excalidraw keeps them as dataURLs locally)
    for (const id of Object.keys(files || {})) {
      if (uploadedFiles.current.has(id)) continue
      const f = files[id]; if (!f?.dataURL?.startsWith('data:')) continue
      uploadedFiles.current.add(id)
      fetch(f.dataURL).then((r) => r.blob()).then((blob) => uploadWithProgress(`/uploads/${join.classId}/f-${id}?token=${token}`, blob, f.mimeType, () => {}))
        .catch((e) => { uploadedFiles.current.delete(id); console.error(e) })
    }
  }, [join.classId, token])

  const onPointerUpdate = useCallback((p: any) => {
    const now = performance.now(); if (now - lastPtr.current < 60) return; lastPtr.current = now
    const sel = apiRef.current?.getAppState().selectedElementIds
    sockRef.current?.send({ t: 'ptr', x: p.pointer.x, y: p.pointer.y, tool: p.pointer.tool, b: p.button, sel })
  }, [])

  function addElements(els: any[], select = true) {
    const api = apiRef.current; if (!api) return
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...els],
      appState: select ? { selectedElementIds: Object.fromEntries(els.filter((e) => !e.containerId).map((e) => [e.id, true])) } : undefined,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
  }
  function viewCenter() {
    const st = apiRef.current.getAppState()
    return viewportCoordsToSceneCoords({ clientX: st.width / 2 + st.offsetLeft, clientY: st.height / 2 + st.offsetTop }, st)
  }
  function addFileCard(src: string, file: File, at?: { x: number; y: number }) {
    const isVideo = file.type.startsWith('video/')
    const c = at || viewCenter()
    const w = isVideo ? 480 : 320, h = isVideo ? 300 : 120
    const [rect] = convertToExcalidrawElements([{ type: 'rectangle', x: c.x - w / 2, y: c.y - h / 2, width: w, height: h, strokeColor: '#495057', backgroundColor: 'transparent', roughness: 0, strokeWidth: 1 } as any])
    addElements([{ ...rect, type: 'embeddable', link: src, roundness: null, customData: { kind: isVideo ? 'video' : 'file', name: file.name, size: file.size, mime: file.type } }])
  }
  async function uploadAndPlace(files: File[], at?: { x: number; y: number }) {
    let i = 0
    for (const file of files) {
      if (file.size > MAX) { alert(`'${file.name}': 파일은 최대 500MB까지 업로드할 수 있습니다.`); continue }
      const name = safeObjectName(file)
      const path = `/uploads/${join.classId}/${encodeURIComponent(name)}`
      try {
        setToast(`'${file.name}' 업로드 중… 0%`)
        await uploadWithProgress(`${path}?token=${token}`, file, file.type, (p) => setToast(`'${file.name}' 업로드 중… ${Math.round(p * 100)}%`))
        addFileCard(location.origin + path, file, at && { x: at.x + i * 40, y: at.y + i * 40 }); i++
        setToast(file.type.startsWith('video/') && !/mp4/.test(file.type) ? `'${file.name}' 업로드 완료 (MP4 변환 중일 수 있습니다)` : `'${file.name}' 업로드 완료`)
      } catch (e: any) { alert(e.message) }
    }
    setTimeout(() => setToast(''), 4000)
  }
  // Drop handler: images go to Excalidraw (native image elements); video & other files become cards.
  function onDropCapture(e: React.DragEvent) {
    if (readOnlyRef.current) { e.preventDefault(); e.stopPropagation(); return } // view-only: no drops at all
    const files = [...(e.dataTransfer?.files || [])]
    if (!files.length) return
    const others = files.filter((f) => !f.type.startsWith('image/') || f.size > 4 * 1024 * 1024 || f.type === 'image/gif' && false)
    if (!others.length) return
    e.preventDefault(); e.stopPropagation()
    const st = apiRef.current.getAppState()
    const at = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, st)
    uploadAndPlace(others, at)
  }

  const renderEmbeddable = useCallback((el: any) => {
    const d = el.customData || {}
    const src = toSrc(el.link || '')
    if (d.kind === 'video') return <video src={src} controls preload="metadata" playsInline style={{ width: '100%', height: '100%', background: '#000', display: 'block' }} />
    return (
      <div style={{ width: '100%', height: '100%', boxSizing: 'border-box', padding: 12, background: '#fff', display: 'flex', alignItems: 'center', gap: 12, fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ fontSize: 36 }}>📄</div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name || '파일'}</div>
          <div style={{ color: '#6b7280', fontSize: 13 }}>{d.size ? fmtSize(d.size) : ''}</div>
          <a href={src} target="_blank" rel="noreferrer" download={d.name}>열기 / 다운로드</a>
        </div>
      </div>
    )
  }, [])
  const validateEmbeddable = useCallback((link: string) => { try { return new URL(link, location.origin).pathname.startsWith('/uploads/') || undefined } catch { return undefined } }, [])

  const initialData = useMemo(() => ({ appState: { currentItemFontFamily: 1 } }), [])
  const userCount = users.size
  const statusLabel = status === 'open' ? `접속 ${userCount}명` : status === 'connecting' ? '연결 중…' : '연결 끊김 - 재연결 중…'

  return (
    <div className={readOnly ? 'lb-readonly' : undefined} style={{ position: 'fixed', inset: 0 }} onDropCapture={onDropCapture} onDragOverCapture={(e) => { if (readOnlyRef.current) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'none' } }}
      onPasteCapture={(e) => { if (readOnlyRef.current) { e.preventDefault(); e.stopPropagation() } }}>
      <Excalidraw
        excalidrawAPI={(a: API) => { apiRef.current = a; (window as any).__lbApi = a; setApi(a) }}
        initialData={initialData}
        onChange={onChange}
        viewModeEnabled={readOnly}
        onPointerUpdate={onPointerUpdate}
        isCollaborating={true}
        langCode="ko-KR"
        renderEmbeddable={renderEmbeddable}
        validateEmbeddable={validateEmbeddable}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, clearCanvas: false, export: { saveFileToDisk: false } }, tools: { image: true } }}
        renderTopRightUI={() => (
          <div className="lb-top">
            <span className={'lb-dot ' + status} />
            <strong>{join.className}</strong>
            <span className="muted">{join.name} · {statusLabel}</span>
            {readOnly && <span className="lb-badge" title="이 수업은 선생님만 편집할 수 있습니다">보기 전용</span>}
            {isAdmin && <span className="lb-badge admin" title="관리자로 접속 중: 항상 편집할 수 있습니다">선생님</span>}
            {!readOnly && <button className="lb-btn" onClick={() => fileInput.current?.click()} title="동영상이나 파일을 보드에 올립니다">동영상·파일 올리기</button>}
            {readOnly && <button className="lb-linkbtn" title="선생님(관리자) 비밀번호로 편집 권한 얻기" onClick={async () => {
              const pw = prompt('관리자 비밀번호'); if (!pw) return
              try { setAdminTok(await fetchAdminToken(pw)) } catch (e: any) { alert(e.message) }
            }}>선생님 로그인</button>}
            <button className="lb-btn secondary" onClick={() => { clearJoin(join.classId); location.href = '/' }}>나가기</button>
          </div>
        )}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
      {toast && <div className="lb-toast">{toast}</div>}
      <input ref={fileInput} type="file" multiple hidden accept="video/*,image/*,application/pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.hwp,.hwpx,.zip,.txt" onChange={(e) => {
        const files = [...(e.target.files || [])]; e.target.value = ''
        const imgs = files.filter((f) => f.type.startsWith('image/') && f.size <= 4 * 1024 * 1024)
        const rest = files.filter((f) => !imgs.includes(f))
        if (imgs.length) insertImages(imgs)
        if (rest.length) uploadAndPlace(rest)
      }} />
    </div>
  )

  async function insertImages(files: File[]) {
    const api = apiRef.current; const c = viewCenter(); let i = 0
    for (const file of files) {
      const dataURL: string = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result as string); fr.readAsDataURL(file) })
      const dims: { w: number; h: number } = await new Promise((ok) => { const im = new Image(); im.onload = () => ok({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => ok({ w: 400, h: 300 }); im.src = dataURL })
      const scale = Math.min(1, 600 / Math.max(dims.w, dims.h))
      const id = (crypto.randomUUID?.() || String(Math.random()).slice(2)).replace(/-/g, '')
      api.addFiles([{ id, dataURL, mimeType: file.type, created: Date.now() }])
      const els = convertToExcalidrawElements([{ type: 'image', fileId: id, x: c.x - (dims.w * scale) / 2 + i * 30, y: c.y - (dims.h * scale) / 2 + i * 30, width: dims.w * scale, height: dims.h * scale } as any])
      addElements(els); i++
    }
  }
}
