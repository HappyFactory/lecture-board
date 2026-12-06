import { FormEvent, useState } from 'react'
import { lastName, saveJoin } from './session'

export function JoinPage() {
  const params = new URLSearchParams(location.search)
  const [code, setCode] = useState(params.get('code') || '')
  const [name, setName] = useState(lastName())
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setErr('')
    if (!code.trim()) return setErr('수업 코드를 입력하세요.')
    if (!name.trim()) return setErr('이름을 입력하세요.')
    setBusy(true)
    try {
      const r = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name }) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || '입장에 실패했습니다.')
      saveJoin(j); location.href = `/board/${j.classId}`
    } catch (e: any) { setErr(e.message || '입장에 실패했습니다.') } finally { setBusy(false) }
  }
  return (
    <div className="page">
      <form className="card" onSubmit={submit}>
        <h1>수업 화이트보드 입장</h1>
        <label htmlFor="code">수업 코드</label>
        <input id="code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="예: AB12CD" autoCapitalize="characters" autoComplete="off" />
        <label htmlFor="name">이름</label>
        <input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="화면에 표시될 이름" maxLength={40} />
        {err && <div className="err">{err}</div>}
        <button className="full" type="submit" disabled={busy}>{busy ? '입장 중…' : '입장하기'}</button>
        <p className="muted" style={{ marginTop: 16 }}>선생님께 받은 수업 코드와 이름을 입력하세요. 계정은 필요 없습니다.</p>
      </form>
    </div>
  )
}
