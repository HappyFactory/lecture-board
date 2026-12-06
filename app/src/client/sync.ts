// Minimal Excalidraw collaboration client over our own WebSocket protocol.
export type Msg = { t: string; [k: string]: any }
export class SyncSocket {
  ws: WebSocket | null = null
  closed = false
  retry = 0
  onMessage: (m: Msg) => void = () => {}
  onStatus: (s: 'connecting' | 'open' | 'closed' | 'denied') => void = () => {}
  queue: string[] = []
  constructor(public url: string) { this.connect() }
  connect() {
    this.onStatus('connecting')
    const ws = new WebSocket(this.url)
    this.ws = ws
    ws.onopen = () => { this.retry = 0; this.onStatus('open'); for (const q of this.queue.splice(0)) ws.send(q) }
    ws.onmessage = (e) => { try { this.onMessage(JSON.parse(e.data)) } catch (err) { console.error(err) } }
    ws.onclose = (e) => {
      if (this.closed) return
      if (e.code === 4000 || e.code === 1006 && this.retry > 8) { /* fallthrough to retry anyway */ }
      this.onStatus('closed')
      const delay = Math.min(10000, 500 * 2 ** this.retry++)
      setTimeout(() => !this.closed && this.connect(), delay)
    }
  }
  send(m: Msg) { const s = JSON.stringify(m); if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(s); else if (m.t === 'el') this.queue.push(s) }
  close() { this.closed = true; this.ws?.close() }
}
