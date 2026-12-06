export interface JoinInfo { classId: string; className: string; token: string; name: string; mode?: 'edit' | 'view' }
const KEY = 'lecture-board-join'
export function saveJoin(j: JoinInfo) { localStorage.setItem(KEY + ':' + j.classId, JSON.stringify(j)); localStorage.setItem(KEY + ':last', JSON.stringify({ name: j.name })) }
export function loadJoin(classId: string): JoinInfo | null { try { return JSON.parse(localStorage.getItem(KEY + ':' + classId) || 'null') } catch { return null } }
export function clearJoin(classId: string) { localStorage.removeItem(KEY + ':' + classId) }
export function lastName(): string { try { return JSON.parse(localStorage.getItem(KEY + ':last') || '{}').name || '' } catch { return '' } }
const AKEY = 'lecture-board-admin-token'
// Teacher/admin board token (HMAC from the server, not the password). Shared by all tabs on this browser.
export function getAdminToken(): string { try { return localStorage.getItem(AKEY) || '' } catch { return '' } }
export function setAdminToken(t: string) { if (t) localStorage.setItem(AKEY, t); else localStorage.removeItem(AKEY) }
export async function fetchAdminToken(password: string): Promise<string> {
  const r = await fetch('/api/admin/token', { method: 'POST', headers: { authorization: 'Bearer ' + password } })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.adminToken) throw new Error(j.error || '관리자 비밀번호가 올바르지 않습니다.')
  setAdminToken(j.adminToken); return j.adminToken
}
