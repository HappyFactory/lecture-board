import { FormEvent, useEffect, useState } from 'react'
import { fetchAdminToken, saveJoin, setAdminToken } from './session'

interface ClassInfo { id: string; name: string; code: string; createdAt: string; active: number; mode: 'edit' | 'view' }
const PKEY = 'lecture-board-admin'

export function AdminPage() {
  const [pw, setPw] = useState(sessionStorage.getItem(PKEY) || '')
  const [authed, setAuthed] = useState(false)
  const [list, setList] = useState<ClassInfo[]>([])
  const [err, setErr] = useState('')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [mode, setMode] = useState<'edit' | 'view'>('edit')

  async function api(path: string, method = 'GET', body?: unknown, pass = pw) {
    const r = await fetch('/api/admin' + path, { method, headers: { authorization: 'Bearer ' + pass, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const j = await r.json().catch(() => ({}))
    if (r.status === 401) { setAuthed(false); sessionStorage.removeItem(PKEY); setAdminToken('') }
    if (!r.ok) throw new Error(j.error || '요청에 실패했습니다.')
    return j
  }
  async function refresh(pass = pw) { setList(await api('/classes', 'GET', undefined, pass)) }
  async function login(e?: FormEvent) {
    e?.preventDefault(); setErr('')
    try { await refresh(pw); setAuthed(true); sessionStorage.setItem(PKEY, pw); await fetchAdminToken(pw).catch(() => {}) } catch (e: any) { setErr(e.message) }
  }
  useEffect(() => { if (pw) login() }, [])
  async function act(fn: () => Promise<unknown>) { setErr(''); try { await fn(); await refresh() } catch (e: any) { setErr(e.message) } }

  if (!authed) return (
    <div className="page"><form className="card" onSubmit={login}>
      <h1>관리자 로그인</h1>
      <label htmlFor="pw">관리자 비밀번호</label>
      <input id="pw" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
      {err && <div className="err">{err}</div>}
      <button className="full" type="submit">로그인</button>
    </form></div>
  )
  const joinUrl = (c: ClassInfo) => `${location.origin}/?code=${c.code}`
  return (
    <div className="page" style={{ alignItems: 'flex-start' }}><div className="card wide">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1>수업 보드 관리</h1>
        <button className="secondary" onClick={() => { sessionStorage.removeItem(PKEY); setAdminToken(''); setPw(''); setAuthed(false) }}>로그아웃</button>
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); act(async () => { await api('/classes', 'POST', { name, code, mode }); setName(''); setCode(''); setMode('edit') }) }}>
        <div><label>수업 이름</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 3학년 2반 미술" /></div>
        <div style={{ maxWidth: 180 }}><label>수업 코드 (비우면 자동 생성)</label><input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="자동" /></div>
        <div style={{ maxWidth: 150 }}><label>학생 권한</label>
          <select className="lb-select" value={mode} onChange={(e) => setMode(e.target.value as 'edit' | 'view')} aria-label="학생 권한">
            <option value="edit">편집 허용</option>
            <option value="view">보기 전용</option>
          </select></div>
        <button type="submit">수업 만들기</button>
      </form>
      {err && <div className="err">{err}</div>}
      <table>
        <thead><tr><th>수업 이름</th><th>수업 코드</th><th>학생 권한</th><th>접속 중</th><th>관리</th></tr></thead>
        <tbody>
          {list.length === 0 && <tr><td colSpan={5} className="muted">아직 수업이 없습니다.</td></tr>}
          {list.map((c) => (
            <tr key={c.id}>
              <td>{c.name}</td>
              <td className="code">{c.code}</td>
              <td><span className={'lb-mode ' + c.mode}>{c.mode === 'view' ? '보기 전용' : '편집 허용'}</span>
                <button className="secondary lb-toggle" title="학생 권한 전환 (접속 중인 학생에게 바로 적용)" onClick={() => act(() => api('/classes/' + c.id, 'PATCH', { mode: c.mode === 'view' ? 'edit' : 'view' }))}>
                  {c.mode === 'view' ? '편집 허용으로' : '보기 전용으로'}</button></td>
              <td>{c.active}명</td>
              <td><div className="actions">
                <button className="secondary" onClick={() => act(async () => {
                  const w = window.open('about:blank', '_blank')
                  const r = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.code, name: '선생님' }) })
                  const j = await r.json(); if (!r.ok) throw new Error(j.error || '입장 실패')
                  await fetchAdminToken(pw); saveJoin(j); if (w) w.location.href = '/board/' + c.id; else location.href = '/board/' + c.id
                })}>보드 열기</button>
                <button className="secondary" onClick={() => navigator.clipboard?.writeText(joinUrl(c)).then(() => alert('입장 링크를 복사했습니다:\n' + joinUrl(c)), () => prompt('입장 링크', joinUrl(c)))}>링크 복사</button>
                <button className="secondary" onClick={() => { const n = prompt('새 수업 이름', c.name); if (n) act(() => api('/classes/' + c.id, 'PATCH', { name: n })) }}>이름 변경</button>
                <button className="secondary" onClick={() => { const n = prompt('새 수업 코드 (비우면 자동 생성)\n코드를 바꾸면 접속 중인 학생은 다시 입장해야 합니다.', ''); if (n !== null) act(() => api('/classes/' + c.id, 'PATCH', { code: n })) }}>코드 변경</button>
                <button className="danger" onClick={() => { if (confirm(`'${c.name}' 수업과 보드 내용을 모두 삭제할까요? 되돌릴 수 없습니다.`)) act(() => api('/classes/' + c.id, 'DELETE')) }}>삭제</button>
              </div></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted" style={{ marginTop: 16 }}>학생은 첫 화면에서 수업 코드와 이름을 입력해 입장합니다. 업로드 한도: 파일당 500MB. '보기 전용' 수업에서 학생은 화면 이동·확대와 동영상 재생만 할 수 있고, 관리자(선생님)는 항상 편집할 수 있습니다.</p>
    </div></div>
  )
}
