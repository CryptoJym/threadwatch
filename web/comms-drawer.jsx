import { useState, useEffect, useRef } from 'react'
import { Brain, PaperPlaneRight, X, ArrowUpRight, Sparkle } from '@phosphor-icons/react'
import { ago } from './model.mjs'
import { ambientSynth } from './synth.mjs'

/**
 * Floating Section 9 Neon Comms Drawer — direct interactive link to standing Gemini 4 Neon (xhigh)
 * + Hindsight long-term memory without ever leaving the Tactical HUD.
 */
export default function NeonCommsDrawer({
  open,
  onClose,
  onOpenFullFocus,
  draftPrompt = '',
  draftContext = null,
  onClearDraft,
  apiMode = 'single',
}) {
  const [messages, setMessages] = useState([])
  const [pendingCount, setPendingCount] = useState(0)
  const [input, setInput] = useState('')
  const [context, setContext] = useState(null)
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  const etagRef = useRef('')
  const feedRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => {
    if (!open) return
    if (draftPrompt) setInput(draftPrompt)
    if (draftContext) setContext(draftContext)
    setTimeout(() => inputRef.current?.focus(), 40)
  }, [open, draftPrompt, draftContext])

  useEffect(() => {
    if (!open || apiMode !== 'single') return
    let alive = true
    const load = async () => {
      if (document.hidden) return
      try {
        const headers = etagRef.current ? { 'If-None-Match': etagRef.current } : {}
        const r = await fetch('/api/threads/manager/chat', { cache: 'no-cache', headers })
        if (!alive || r.status === 304 || !r.ok) return
        const et = r.headers.get('ETag')
        if (et) etagRef.current = et
        const data = await r.json()
        if (!alive) return
        setMessages(Array.isArray(data.messages) ? data.messages : [])
        setPendingCount(Number(data.pendingCount || 0))
      } catch {}
    }
    load()
    const id = setInterval(load, pendingCount > 0 ? 2500 : 10000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [open, apiMode, pendingCount])

  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight
  }, [messages.length, open])

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const sendText = async (bodyText) => {
    const trimmed = String(bodyText ?? input).trim()
    if (!trimmed || sending || apiMode !== 'single') return
    setSending(true)
    setErr('')
    ambientSynth.playSfx('step')
    try {
      const r = await fetch('/api/threads/manager/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: trimmed, context }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(data.error || 'Could not dispatch to Neon')
      etagRef.current = ''
      setMessages(Array.isArray(data.messages) ? data.messages : [])
      setPendingCount(Number(data.pendingCount || 0))
      setInput('')
      setContext(null)
      onClearDraft?.()
      ambientSynth.playSfx('approve')
    } catch (e) {
      setErr(e?.message || 'Dispatch failed')
    } finally {
      setSending(false)
    }
  }

  return (
    <aside className="commsDrawer" role="dialog" aria-label="Neon Tactical Comms">
      <div className="commsHead">
        <div className="commsTitle">
          <Brain size={16} weight="duotone" className="hudAccentIco" />
          <b>NEON · XHIGH</b>
          <span className="commsBank">HINDSIGHT</span>
        </div>
        <div className="commsHeadBtns">
          <button type="button" onClick={onOpenFullFocus} title="Open full Focus tab">
            <ArrowUpRight size={14} weight="bold" />
          </button>
          <button type="button" onClick={onClose} aria-label="Close Neon comms">
            <X size={14} weight="bold" />
          </button>
        </div>
      </div>

      <div className="commsFeed" ref={feedRef}>
        {messages.length === 0 ? (
          <div className="commsEmpty">
            <Sparkle size={16} weight="duotone" />
            <span>Direct link to Neon Extra High with long-term Hindsight memory.</span>
          </div>
        ) : (
          messages.slice(-10).map((m) => (
            <div className={'commsMsg role-' + m.role} key={m.id}>
              <div className="commsMsgMeta">
                <b>{m.role === 'user' ? 'You' : 'Neon'}</b>
                <span>{ago(m.createdAt)}</span>
              </div>
              <div className="commsMsgBody">{m.body}</div>
              {Array.isArray(m.memoryRefs) && m.memoryRefs.length > 0 && (
                <div className="commsRefs">
                  {m.memoryRefs.slice(0, 2).map((ref, i) => (
                    <span key={i}>{ref}</span>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
        {pendingCount > 0 && <div className="commsPending">Neon xhigh thinking with Hindsight…</div>}
      </div>

      {context && (
        <div className="commsContext">
          <span>{context.title || context.metric || 'Attached context'}</span>
          <button
            type="button"
            onClick={() => {
              setContext(null)
              onClearDraft?.()
            }}
            aria-label="Remove context"
          >
            <X size={11} />
          </button>
        </div>
      )}

      <div className="commsComposer">
        <textarea
          ref={inputRef}
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              sendText()
            }
          }}
          placeholder="Direct Neon xhigh (⌘↵ to send)…"
          disabled={sending || apiMode !== 'single'}
        />
        <button
          type="button"
          className="commsSendBtn"
          disabled={sending || !input.trim() || apiMode !== 'single'}
          onClick={() => sendText()}
          aria-label="Send to Neon"
        >
          <PaperPlaneRight size={15} weight="fill" />
        </button>
      </div>
      {err && <div className="commsErr">{err}</div>}
    </aside>
  )
}
