/**
 * dsh-plugin-aside — browser half (hand-written `__ModuleLoader__` factory, no build step).
 *
 * Registers:
 *   - a right-sidebar tab type `aside` (`sidebarRightTabs.register`) with a guide entry;
 *   - its body in the `sidebar.right.pane.tab` slot (the Q&A panel);
 *   - a "旁问 / Aside" pill button in `conversation.session.header.utilities`
 *     that opens the panel (`ctx.sidebarRight.openTab('aside')`).
 *
 * All data operations go through the Host half's loopback route
 * `POST <routePath>/ask` (see ../index.js); React comes from the shared module
 * table via `require('react')`; no Harness Client package is imported.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-aside',
  factory: (require) => {
    'use strict'

    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'aside'
    const KIND = 'aside'
    const TAB_ID = 'dsh-plugin-aside'
    const ROUTE = '/aside'
    const CSRF_HEADER = 'X-DSH-Aside'
    const CSRF_VALUE = 'dsh-plugin-aside'
    const STORAGE_PREFIX = 'dsh-aside.v1.'
    const MAX_KEPT_ITEMS = 30

    // ── Copy (registered through ctx.locale as namespace "aside") ────────────
    const ZH = {
      'tab.title': '旁路问答',
      'guide.title': '旁路问答',
      'guide.description': '继承主对话上下文随时提问，答案不进入主对话',
      'header.label': '旁问',
      'header.title': '打开旁路问答（继承当前上下文，不写入主对话，不打断主 agent）',
      'panel.badge': '不写入主对话',
      'panel.subtitle': '继承当前主对话的上下文提问；答案只在这里显示，不会写进主对话，主 agent 继续原来的任务。',
      'empty.title': '有不懂的名词、术语或片段？直接问这里。',
      'empty.desc': '旁路助手会带上主对话到目前为止的上下文来回答；你的问题不会进入主对话，也不会打断正在运行的 agent。',
      'empty.example': '例如：“上面说的幂等是什么意思？”、“这个 checkpoint 的作用是什么？”',
      'input.placeholder': '输入不懂的名词、术语或要解释的片段…（Enter 发送，Shift+Enter 换行）',
      'input.aria': '旁路问答的问题输入框',
      'send': '发送',
      'stop': '停止',
      'retry': '重试',
      'clear': '清空记录',
      'you': '你',
      'assistant': '旁路助手',
      'thinking': '旁路助手正在阅读主对话上下文并思考…',
      'footer.hint': '答案不会进入主对话',
      'link.child': '查看子会话记录',
      'meta.inflight': '含进行中回合',
      'meta.context': '基于已完成上下文',
      'meta.incomplete': '未正常结束：{reason}',
      'meta.seconds': '{n} 秒',
      'error.unknown': '请求失败。',
      'error.network': '请求失败：',
      'error.aborted': '已停止。',
    }

    const EN = {
      'tab.title': 'Aside',
      'guide.title': 'Aside',
      'guide.description': 'Ask a side question with the full conversation as context; answers stay out of the main chat',
      'header.label': 'Aside',
      'header.title': 'Open Aside (inherits this conversation, never writes to the main chat, does not interrupt the main agent)',
      'panel.badge': 'Out of main chat',
      'panel.subtitle': 'Ask with this conversation as context. Answers show only here and never enter the main chat, so the main agent keeps working on its task.',
      'empty.title': 'Stuck on a term or a piece of the answer? Ask here.',
      'empty.desc': 'The aside helper answers with the conversation so far as context. Your question never enters the main chat and does not interrupt a running agent.',
      'empty.example': 'e.g. “What does idempotent mean here?”, “What is this checkpoint for?”',
      'input.placeholder': 'Ask about a term or a passage… (Enter to send, Shift+Enter for a new line)',
      'input.aria': 'Aside question input',
      'send': 'Ask',
      'stop': 'Stop',
      'retry': 'Retry',
      'clear': 'Clear',
      'you': 'You',
      'assistant': 'Aside',
      'thinking': 'The aside helper is reading the conversation context…',
      'footer.hint': 'Answers stay out of the main chat',
      'link.child': 'Open subagent transcript',
      'meta.inflight': 'includes in-flight turn',
      'meta.context': 'completed turns only',
      'meta.incomplete': 'ended early: {reason}',
      'meta.seconds': '{n}s',
      'error.unknown': 'Request failed.',
      'error.network': 'Request failed: ',
      'error.aborted': 'Stopped.',
    }

    // ── Styles (theme tokens only; everything prefixed .aside-) ──────────────
    const CSS = [
      '.aside-panel{box-sizing:border-box;height:100%;min-height:0;display:flex;flex-direction:column;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}',
      '.aside-head{flex:none;display:flex;flex-direction:column;gap:4px;padding:12px 14px 10px;border-bottom:.5px solid var(--dsw-alias-border-l3)}',
      '.aside-titleRow{display:flex;align-items:center;gap:8px;min-width:0}',
      '.aside-title{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}',
      '.aside-badge{flex:none;padding:1px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.aside-clear{margin-left:auto;flex:none;border:none;background:none;padding:2px 4px;border-radius:6px;font:inherit;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);cursor:pointer}',
      '.aside-clear:hover:not(:disabled){color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.aside-clear:disabled{opacity:.4;cursor:default}',
      '.aside-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.aside-scroll{flex:1;min-height:0;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:16px}',
      '.aside-empty{margin:auto;display:flex;flex-direction:column;gap:6px;padding:24px 8px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.aside-emptyTitle{font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-secondary)}',
      '.aside-emptyExample{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}',
      '.aside-item{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.aside-q{display:flex;flex-direction:column;align-items:flex-end;gap:3px;min-width:0}',
      '.aside-qLabel{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.aside-qText{max-width:92%;padding:7px 10px;border-radius:12px;background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l2);font-size:13px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}',
      '.aside-a{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.aside-aHead{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.aside-aLabel{font-weight:600;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
      '.aside-tag{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;padding:0 7px;white-space:nowrap}',
      '.aside-tagWarn{color:var(--dsw-alias-state-warn-label);border-color:var(--dsw-alias-state-warn-primary)}',
      '.aside-answer{font-size:13px;line-height:1.65;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;min-width:0}',
      '.aside-p{margin:0 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.aside-p:last-child{margin-bottom:0}',
      '.aside-h{margin:10px 0 6px;font-weight:600;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}',
      '.aside-h:first-child{margin-top:0}',
      '.aside-ul,.aside-ol{margin:0 0 8px;padding-left:20px;display:flex;flex-direction:column;gap:3px}',
      '.aside-li{line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.aside-quote{margin:0 0 8px;padding:2px 0 2px 10px;border-left:2px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}',
      '.aside-code{display:block;margin:6px 0 8px;padding:8px 10px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-markdown-code-block,var(--dsw-alias-bg-layer-2));font-family:var(--dsw-font-markdown-code-block,var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace));font-size:12px;line-height:1.55;overflow-x:auto;white-space:pre;color:var(--dsw-alias-label-primary)}',
      '.aside-inlineCode{padding:0 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px}',
      '.aside-thinking{display:flex;align-items:center;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.aside-dots{display:inline-block;width:16px;text-align:left;animation:aside-pulse 1.2s ease-in-out infinite}',
      '@keyframes aside-pulse{0%,100%{opacity:.25}50%{opacity:1}}',
      '.aside-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;overflow-wrap:anywhere}',
      '.aside-aFoot{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.aside-link{border:none;background:none;padding:0;margin:0;font:inherit;font-size:11px;line-height:16px;color:var(--dsw-alias-state-business-primary);cursor:pointer;display:inline-flex;align-items:center;gap:2px}',
      '.aside-link:hover:not(:disabled){text-decoration:underline}',
      '.aside-link:disabled{opacity:.4;cursor:default;text-decoration:none}',
      '.aside-compose{flex:none;display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px;border-top:.5px solid var(--dsw-alias-border-l3)}',
      '.aside-input{box-sizing:border-box;display:block;width:100%;min-height:62px;max-height:180px;padding:8px 10px;resize:vertical;border:.5px solid var(--dsw-alias-border-l3);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;outline:none}',
      '.aside-input::placeholder{color:var(--dsw-alias-label-dimmed)}',
      '.aside-input:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.aside-composeRow{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}',
      '.aside-hint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}',
      '.aside-composeActions{display:inline-flex;align-items:center;gap:6px;flex:none}',
      '.aside-send{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 12px;border:none;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font:inherit;font-size:12px;font-weight:600;line-height:18px;cursor:pointer;flex:none}',
      '.aside-send:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}',
      '.aside-send:disabled{cursor:not-allowed;opacity:.4}',
      '.aside-stop{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;flex:none}',
      '.aside-stop:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.aside-stop:disabled{cursor:not-allowed;opacity:.4}',
      '.aside-headerBtn{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.aside-headerBtn:hover,.aside-headerBtn:focus-visible{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.aside-headerBtn:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.aside-headerBtn svg{flex:none}',
    ].join('')

    // ── Icons (original artwork, currentColor) ───────────────────────────────
    function AsideGlyph({ size = 16, className }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', className },
        h('path', {
          d: 'M2.5 4.2c0-1.24 1-2.2 2.25-2.2h6.5c1.25 0 2.25.96 2.25 2.2v4.1c0 1.24-1 2.2-2.25 2.2H7.1L4.1 12.9v-2.45c-.93-.2-1.6-1-1.6-1.95V4.2Z',
          stroke: 'currentColor',
          strokeWidth: 1.25,
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 5.7, cy: 6.3, r: 0.85, fill: 'currentColor' }),
        h('circle', { cx: 8, cy: 6.3, r: 0.85, fill: 'currentColor' }),
        h('circle', { cx: 10.3, cy: 6.3, r: 0.85, fill: 'currentColor' })
      )
    }

    // ── Host API (loopback route on the Host half) ───────────────────────────
    async function askHost(sessionId, question, signal) {
      const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, question }),
      }
      init.headers[CSRF_HEADER] = CSRF_VALUE
      if (signal) init.signal = signal
      const res = await fetch(ROUTE + '/ask', init)
      let data
      try {
        data = await res.json()
      } catch (_error) {
        throw new Error('宿主返回了非 JSON 响应（HTTP ' + res.status + '）')
      }
      if (!data || typeof data !== 'object') throw new Error('宿主返回了无法识别的响应')
      return data
    }

    // ── Per-session history (localStorage; best effort) ──────────────────────
    function loadItems(sessionId) {
      try {
        if (!sessionId || typeof window === 'undefined' || !window.localStorage) return []
        const raw = window.localStorage.getItem(STORAGE_PREFIX + sessionId)
        if (!raw) return []
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed
          .filter((it) => it && typeof it.id === 'string' && typeof it.q === 'string' && (it.status === 'done' || it.status === 'error'))
          .slice(-MAX_KEPT_ITEMS)
      } catch (_error) {
        return []
      }
    }

    function saveItems(sessionId, items) {
      try {
        if (!sessionId || typeof window === 'undefined' || !window.localStorage) return
        const kept = items.filter((it) => it && it.status !== 'pending').slice(-MAX_KEPT_ITEMS)
        const key = STORAGE_PREFIX + sessionId
        if (kept.length === 0) window.localStorage.removeItem(key)
        else window.localStorage.setItem(key, JSON.stringify(kept))
      } catch (_error) {
        /* storage full or unavailable: history simply stays in memory */
      }
    }

    // ── Tiny markdown renderer (headings, lists, quotes, fences, **bold**, `code`) ──
    function renderInline(text, keyBase) {
      const out = []
      const re = /(`([^`\n]+)`)|(\*\*([^*\n]+)\*\*)/g
      let last = 0
      let match
      let n = 0
      while ((match = re.exec(text)) !== null) {
        if (match.index > last) out.push(text.slice(last, match.index))
        if (match[2] !== undefined) out.push(h('code', { key: keyBase + '-c' + n++, className: 'aside-inlineCode' }, match[2]))
        else out.push(h('strong', { key: keyBase + '-b' + n++ }, match[4]))
        last = re.lastIndex
      }
      if (last < text.length) out.push(text.slice(last))
      return out
    }

    function renderPlainBlocks(text, out, nextKey) {
      const lines = text.split('\n')
      let paragraph = []
      let list = null // { ordered, items }
      const flushParagraph = () => {
        if (paragraph.length === 0) return
        const joined = paragraph.join('\n').trim()
        paragraph = []
        if (joined) out.push(h('p', { key: 'k' + nextKey(), className: 'aside-p' }, renderInline(joined, 'k' + nextKey())))
      }
      const flushList = () => {
        if (list === null) return
        const current = list
        list = null
        out.push(
          h(
            current.ordered ? 'ol' : 'ul',
            { key: 'k' + nextKey(), className: current.ordered ? 'aside-ol' : 'aside-ul' },
            current.items.map((item, index) => h('li', { key: 'li' + index, className: 'aside-li' }, renderInline(item, 'li' + index)))
          )
        )
      }
      for (const rawLine of lines) {
        const line = rawLine.replace(/\s+$/, '')
        if (line.trim() === '') {
          flushParagraph()
          flushList()
          continue
        }
        const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line)
        if (heading) {
          flushParagraph()
          flushList()
          out.push(h('div', { key: 'k' + nextKey(), className: 'aside-h' }, renderInline(heading[1], 'h' + nextKey())))
          continue
        }
        const bullet = /^\s{0,3}[-*•]\s+(.*)$/.exec(line)
        if (bullet) {
          flushParagraph()
          if (list === null || list.ordered) {
            flushList()
            list = { ordered: false, items: [] }
          }
          list.items.push(bullet[1])
          continue
        }
        const numbered = /^\s{0,3}\d+[.)]\s+(.*)$/.exec(line)
        if (numbered) {
          flushParagraph()
          if (list === null || !list.ordered) {
            flushList()
            list = { ordered: true, items: [] }
          }
          list.items.push(numbered[1])
          continue
        }
        const quote = /^\s{0,3}>\s?(.*)$/.exec(line)
        if (quote) {
          flushParagraph()
          flushList()
          out.push(h('div', { key: 'k' + nextKey(), className: 'aside-quote' }, renderInline(quote[1], 'q' + nextKey())))
          continue
        }
        flushList()
        paragraph.push(line)
      }
      flushParagraph()
      flushList()
    }

    function renderMarkdown(text) {
      const value = typeof text === 'string' ? text : ''
      const out = []
      let key = 0
      const nextKey = () => ++key
      try {
        const fence = /```[^\n`]*\n?([\s\S]*?)```/g
        let last = 0
        let match
        while ((match = fence.exec(value)) !== null) {
          if (match.index > last) renderPlainBlocks(value.slice(last, match.index), out, nextKey)
          const code = match[1].replace(/\n$/, '')
          out.push(h('pre', { key: 'k' + nextKey(), className: 'aside-code' }, h('code', null, code)))
          last = fence.lastIndex
        }
        if (last < value.length) renderPlainBlocks(value.slice(last), out, nextKey)
        if (out.length === 0) out.push(h('p', { key: 'fallback', className: 'aside-p' }, value))
        return out
      } catch (_error) {
        return [h('p', { key: 'fallback', className: 'aside-p' }, value)]
      }
    }

    function formatSeconds(ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return ''
      const seconds = ms / 1000
      return seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds))
    }

    // ── Panel component (sidebar.right.pane.tab, key = TAB_ID) ───────────────
    function AsidePanel({ sessionId, openChild, useTabInfo, t }) {
      const tr = typeof t === 'function' ? t : (key) => key

      const [items, setItems] = useState(() => loadItems(sessionId))
      const [draft, setDraft] = useState('')
      const [pendingId, setPendingId] = useState(null)
      const abortRef = useRef(null)
      const scrollRef = useRef(null)
      const inputRef = useRef(null)
      const sessionRef = useRef(sessionId)
      const pendingIdRef = useRef(null)
      pendingIdRef.current = pendingId

      // Tab visibility (auto-focus + auto-scroll when the user opens the panel).
      let visible = true
      try {
        if (typeof useTabInfo === 'function') {
          const info = useTabInfo()
          if (info && info.tab && typeof info.tab.visible === 'boolean') visible = info.tab.visible
        }
      } catch (_error) {
        visible = true
      }

      // Switching sessions (if the same mounted body ever sees another id).
      useEffect(() => {
        if (sessionRef.current === sessionId) return
        sessionRef.current = sessionId
        if (abortRef.current) {
          try { abortRef.current.abort() } catch (_error) { /* ignore */ }
          abortRef.current = null
        }
        setPendingId(null)
        setDraft('')
        setItems(loadItems(sessionId))
      }, [sessionId])

      // Persist finished history.
      useEffect(() => {
        saveItems(sessionId, items)
      }, [sessionId, items])

      // Abort a running question when the body unmounts.
      useEffect(() => () => {
        if (abortRef.current) {
          try { abortRef.current.abort() } catch (_error) { /* ignore */ }
          abortRef.current = null
        }
      }, [])

      useEffect(() => {
        if (!visible) return
        const input = inputRef.current
        if (input && typeof input.focus === 'function') input.focus()
      }, [visible])

      useEffect(() => {
        const scroller = scrollRef.current
        if (scroller) scroller.scrollTop = scroller.scrollHeight
      }, [items, pendingId, visible])

      const runAsk = useCallback((id, question) => {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
        abortRef.current = controller
        setPendingId(id)
        askHost(sessionId, question, controller ? controller.signal : undefined)
          .then((data) => {
            if (data && data.ok === true && typeof data.answer === 'string') {
              setItems((prev) => prev.map((it) => it.id === id ? {
                ...it,
                status: 'done',
                answer: data.answer,
                error: undefined,
                childSessionId: typeof data.childSessionId === 'string' ? data.childSessionId : undefined,
                stopReason: typeof data.stopReason === 'string' ? data.stopReason : undefined,
                incomplete: data.incomplete === true,
                inFlight: data.inFlight === true,
                elapsedMs: typeof data.elapsedMs === 'number' ? data.elapsedMs : undefined,
              } : it))
            } else {
              const message = data && typeof data.error === 'string' && data.error !== '' ? data.error : tr('error.unknown')
              setItems((prev) => prev.map((it) => it.id === id ? { ...it, status: 'error', error: message, answer: undefined } : it))
            }
          })
          .catch((error) => {
            const aborted = (controller && controller.signal.aborted) || (error && error.name === 'AbortError')
            const message = aborted ? tr('error.aborted') : tr('error.network') + (error && error.message ? error.message : String(error))
            setItems((prev) => prev.map((it) => it.id === id ? { ...it, status: 'error', error: message, answer: undefined } : it))
          })
          .finally(() => {
            if (abortRef.current === controller) abortRef.current = null
            setPendingId((current) => (current === id ? null : current))
          })
      }, [sessionId, tr])

      const pending = pendingId !== null

      const send = () => {
        const question = draft.trim()
        if (!question || pendingIdRef.current !== null) return
        const id = 'q-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
        setDraft('')
        setItems((prev) => [...prev, { id, q: question, status: 'pending', createdAt: Date.now() }])
        runAsk(id, question)
      }

      const stop = () => {
        const controller = abortRef.current
        if (controller) {
          try { controller.abort() } catch (_error) { /* ignore */ }
        }
      }

      const retry = (item) => {
        if (pendingIdRef.current !== null) return
        setItems((prev) => prev.map((it) => it.id === item.id ? { ...it, status: 'pending', error: undefined, answer: undefined } : it))
        runAsk(item.id, item.q)
      }

      const clear = () => {
        if (pendingIdRef.current !== null) return
        setItems([])
      }

      const onInputKeyDown = (event) => {
        if (event.key !== 'Enter' || event.shiftKey) return
        if (event.nativeEvent && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) return
        event.preventDefault()
        send()
      }

      const children = []
      children.push(
        h('div', { key: 'head', className: 'aside-head' },
          h('div', { className: 'aside-titleRow' },
            h('span', { className: 'aside-title' }, tr('tab.title')),
            h('span', { className: 'aside-badge' }, tr('panel.badge')),
            items.length > 0
              ? h('button', { type: 'button', className: 'aside-clear', onClick: clear, disabled: pending }, tr('clear'))
              : null
          ),
          h('div', { className: 'aside-sub' }, tr('panel.subtitle'))
        )
      )

      const listChildren = []
      if (items.length === 0) {
        listChildren.push(
          h('div', { key: 'empty', className: 'aside-empty' },
            h('div', { className: 'aside-emptyTitle' }, tr('empty.title')),
            h('div', null, tr('empty.desc')),
            h('div', { className: 'aside-emptyExample' }, tr('empty.example'))
          )
        )
      } else {
        items.forEach((item) => {
          const qBlock = h('div', { key: 'q', className: 'aside-q' },
            h('span', { className: 'aside-qLabel' }, tr('you')),
            h('div', { className: 'aside-qText' }, item.q)
          )
          let body
          if (item.status === 'pending') {
            body = h('div', { className: 'aside-a' },
              h('div', { className: 'aside-aHead' }, h('span', { className: 'aside-aLabel' }, tr('assistant'))),
              h('div', { className: 'aside-thinking' },
                h('span', { className: 'aside-dots', 'aria-hidden': 'true' }, '•••'),
                h('span', null, tr('thinking'))
              )
            )
          } else if (item.status === 'error') {
            body = h('div', { className: 'aside-a' },
              h('div', { className: 'aside-aHead' }, h('span', { className: 'aside-aLabel' }, tr('assistant'))),
              h('div', { className: 'aside-error' }, item.error || tr('error.unknown')),
              h('div', { className: 'aside-aFoot' },
                h('button', { type: 'button', className: 'aside-link', onClick: () => retry(item), disabled: pending }, tr('retry'))
              )
            )
          } else {
            const foot = []
            if (item.inFlight === true) foot.push(h('span', { key: 'inflight', className: 'aside-tag' }, tr('meta.inflight')))
            else if (item.status === 'done') foot.push(h('span', { key: 'ctx', className: 'aside-tag' }, tr('meta.context')))
            if (item.incomplete === true) {
              foot.push(h('span', { key: 'incomplete', className: 'aside-tag aside-tagWarn' }, tr('meta.incomplete', { reason: String(item.stopReason || 'incomplete') })))
            }
            const seconds = formatSeconds(item.elapsedMs)
            if (seconds !== '') foot.push(h('span', { key: 'sec', className: 'aside-tag' }, tr('meta.seconds', { n: seconds })))
            if (item.childSessionId && typeof openChild === 'function') {
              foot.push(h('button', {
                key: 'child',
                type: 'button',
                className: 'aside-link',
                onClick: () => {
                  try { openChild(item.childSessionId) } catch (error) { console.warn('[dsh-plugin-aside] open child failed', error) }
                },
              }, tr('link.child') + ' ▸'))
            }
            body = h('div', { className: 'aside-a' },
              h('div', { className: 'aside-aHead' }, h('span', { className: 'aside-aLabel' }, tr('assistant'))),
              h('div', { className: 'aside-answer' }, renderMarkdown(item.answer || '')),
              foot.length > 0 ? h('div', { className: 'aside-aFoot' }, foot) : null
            )
          }
          listChildren.push(h('div', { key: item.id, className: 'aside-item' }, qBlock, body))
        })
      }
      children.push(h('div', { key: 'scroll', className: 'aside-scroll', ref: scrollRef }, listChildren))

      children.push(
        h('div', { key: 'compose', className: 'aside-compose' },
          h('textarea', {
            ref: inputRef,
            className: 'aside-input',
            rows: 2,
            value: draft,
            placeholder: tr('input.placeholder'),
            'aria-label': tr('input.aria'),
            spellCheck: false,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: onInputKeyDown,
          }),
          h('div', { className: 'aside-composeRow' },
            h('span', { className: 'aside-hint' }, tr('footer.hint')),
            h('div', { className: 'aside-composeActions' },
              pending ? h('button', { type: 'button', className: 'aside-stop', onClick: stop }, tr('stop')) : null,
              h('button', {
                type: 'button',
                className: 'aside-send',
                onClick: send,
                disabled: pending || draft.trim() === '',
              }, tr('send'))
            )
          )
        )
      )

      return h('div', { className: 'aside-panel' }, children)
    }

    // ── Header pill button (conversation.session.header.utilities) ───────────
    function makeHeaderButton(ctx, tr) {
      return function AsideHeaderButton() {
        return h('button', {
          type: 'button',
          className: 'aside-headerBtn',
          title: tr('header.title'),
          'aria-label': tr('header.title'),
          onClick: () => {
            try {
              ctx.sidebarRight.openTab(KIND)
            } catch (error) {
              console.warn('[dsh-plugin-aside] openTab failed', error)
            }
          },
        },
          h(AsideGlyph, { size: 14 }),
          h('span', null, tr('header.label'))
        )
      }
    }

    // ── Plugin entry ─────────────────────────────────────────────────────────
    const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-plugin-aside: locale')
      const tr = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (key) => key

      ctx.effect(() => {
        if (typeof document === 'undefined') return undefined
        const tagId = 'dsh-plugin-aside/aside.css'
        let style = document.querySelector('style[data-plugin-css=' + JSON.stringify(tagId) + ']')
        if (style === null) {
          style = document.createElement('style')
          style.dataset.plugin = 'dsh-plugin-aside'
          style.dataset.pluginCss = tagId
          style.textContent = CSS
          document.head.appendChild(style)
        }
        return () => {
          if (style && style.parentNode) style.parentNode.removeChild(style)
        }
      }, 'dsh-plugin-aside: styles')

      // The right-sidebar tab type + its guide-page entry.
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: KIND,
        keepMounted: true,
        title: () => tr('tab.title'),
        guide: [{
          id: 'aside',
          order: 30,
          title: () => tr('guide.title'),
          description: () => tr('guide.description'),
          icon: AsideGlyph,
        }],
      }), 'dsh-plugin-aside: tab-type')

      // The panel body inside the right sidebar.
      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: TAB_ID,
        locale: NS,
        inject: (sessionId) => ({
          sessionId,
          openChild: (childSessionId) => {
            const parent = encodeURIComponent(sessionId)
            const child = encodeURIComponent(childSessionId)
            const address = 'dsh-resource://subagentchat/session/' + child + '?parent=' + parent + '&mode=continuable'
            ctx.sidebarRight.openResource(address, { kind: 'subagentchat', preferNewPane: true })
          },
        }),
      }, AsidePanel))

      // One-click opener in the session header.
      const HeaderButton = makeHeaderButton(ctx, tr)
      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
        name: 'conversation.session.header.utilities',
        id: 'dsh-plugin-aside-open',
        order: 8,
        locale: NS,
      }, HeaderButton))
    }

    return { apply, inject }
  },
})
