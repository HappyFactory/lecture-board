import { createRoot } from 'react-dom/client'
import './index.css'
import { AdminPage } from './Admin'
import { BoardPage } from './Board'
import { JoinPage } from './Join'
;(window as any).EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/'

function App() {
  const p = location.pathname
  if (p.startsWith('/admin')) return <AdminPage />
  const m = /^\/board\/(c[0-9a-f]{16})/.exec(p)
  if (m) return <BoardPage classId={m[1]} />
  return <JoinPage />
}
createRoot(document.getElementById('root')!).render(<App />)
