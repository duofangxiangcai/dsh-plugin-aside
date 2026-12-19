/**
 * dsh-plugin-aside — Host half.
 *
 * Registers a loopback-only HTTP route (`POST <routePath>/ask`) that answers a
 * side question by forking the current session's context into a throwaway
 * subagent child:
 *
 *   - provider "fork" seeds the child with the parent's completed turns, so it
 *     sees the full conversation so far;
 *   - `delivery: "caller"` means the child's outcome is returned to this plugin
 *     (and to the right-sidebar panel) instead of being posted back to the
 *     parent as a settlement message — the main agent's model context stays
 *     byte-identical and it keeps working on its own task;
 *   - the child's sandbox mode is pinned to `read-only` right after creation,
 *     so a side question cannot edit files or run mutating commands;
 *   - if the main agent is mid-turn, the visible part of the in-flight turn is
 *     attached to the question (fork seeds only committed turns);
 *   - panel UI text arrives through `locale/*.json`; the browser half lives in
 *     `./lib/client.js` and is declared through `dsh.client` in package.json.
 */

import {
  ASIDE_LABEL_PREFIX,
  buildAsidePrompt,
  clip,
  clipTail,
  collectInFlight,
  describeStopReason,
  errorMessage,
  extractAsideResult,
  normalizeConfig,
} from './lib/core.js'

export const name = 'dsh-plugin-aside'

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_ORIGIN_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const CSRF_HEADER = 'x-dsh-aside'
const CSRF_VALUE = 'dsh-plugin-aside'
const MAX_BODY_BYTES = 256 * 1024

/**
 * @param {object} ctx - Cordis context of this plugin row.
 * @param {object} [rawConfig] - the row's `config` from cordis.patch.yml.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)

  // sessionId -> { attemptId, text }: live text-delta accumulation per agent.
  const liveAttempts = new Map()
  // label -> count of asks currently starting their child (identifies our children).
  const expectedLabels = new Map()

  ctx.effect(() => () => {
    liveAttempts.clear()
    expectedLabels.clear()
  }, 'dsh-plugin-aside: state')

  ctx.on('agent/assistant-stream', (payload) => {
    try {
      trackAssistantStream(payload, liveAttempts, config.maxInFlightChars)
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-plugin-aside] assistant-stream 跟踪失败：${errorMessage(error)}`)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const id = sessionIdOf(agent)
    if (id) liveAttempts.delete(id)
  })

  // Right after a sidekick child is created, pin its sandbox to read-only.
  ctx.on('agent/created', ({ agent }) => {
    try {
      hardenAsideChild(ctx, agent, expectedLabels)
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-plugin-aside] 加固旁路助手失败：${errorMessage(error)}`)
    }
  })

  ctx.inject(['webServer'], (scope) => {
    const handler = createHttpHandler({ ctx, config, liveAttempts, expectedLabels })
    scope.effect(() => {
      const dispose = scope.webServer.register({ kind: 'prefix', path: config.routePath, handler })
      return () => {
        try {
          if (typeof dispose === 'function') dispose()
        } catch (error) {
          ctx.logger?.warn?.(`[dsh-plugin-aside] 卸载路由失败：${errorMessage(error)}`)
        }
      }
    }, 'dsh-plugin-aside: routes')
  })
}

/** Durable agent/session identity of an Agent handle. */
function sessionIdOf(agent) {
  const header = agent && agent.session && agent.session.header
  if (header && typeof header.id === 'string' && header.id) return header.id
  if (agent && typeof agent.id === 'string' && agent.id) return agent.id
  return ''
}

/** Fold `agent/assistant-stream` frames into a per-agent live text buffer. */
function trackAssistantStream(payload, liveAttempts, maxChars) {
  if (!payload || typeof payload !== 'object') return
  const { frame, agent } = payload
  if (!frame || typeof frame !== 'object') return
  const id = sessionIdOf(agent)
  if (!id) return
  if (frame.type === 'start') {
    liveAttempts.set(id, { attemptId: frame.attemptId, text: '' })
    return
  }
  if (frame.type === 'chunk') {
    const entry = liveAttempts.get(id)
    if (!entry || entry.attemptId !== frame.attemptId) return
    const chunk = frame.chunk
    if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      entry.text = clipTail(entry.text + chunk.text, maxChars)
    }
    return
  }
  if (frame.type === 'end') {
    const entry = liveAttempts.get(id)
    if (entry && entry.attemptId === frame.attemptId) liveAttempts.delete(id)
  }
}

/**
 * Pin our own sidekick child to the read-only sandbox. Identification is the
 * descriptor label we chose immediately before `startActivation`, plus the
 * matching in-flight expectation; a child is hardened before it gets its
 * initial prompt because `agent/created` is awaited inside `agents.create`.
 */
function hardenAsideChild(ctx, agent, expectedLabels) {
  const session = agent && agent.session
  const header = session && session.header
  if (!header || header.origin !== 'subagent') return
  if (typeof session.snapshotEvents !== 'function' || typeof session.append !== 'function') return
  const events = session.snapshotEvents()
  const descriptor = events.find((event) => event && event.type === 'subagent/descriptor')
  const label = descriptor && descriptor.data && typeof descriptor.data.label === 'string' ? descriptor.data.label : ''
  if (!label || !label.startsWith(ASIDE_LABEL_PREFIX)) return
  if (!expectedLabels.has(label)) return
  session.append('sandbox/mode', { mode: 'read-only' })
}

/** Build the loopback HTTP handler for `<routePath>/*`. */
function createHttpHandler({ ctx, config, liveAttempts, expectedLabels }) {
  return async function handler(req, res) {
    try {
      const remote = req.socket && req.socket.remoteAddress
      if (!LOOPBACK_ADDRESSES.has(remote)) {
        return sendJson(res, 403, { ok: false, error: '仅限本机访问。' })
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const sub = url.pathname.slice(config.routePath.length).replace(/\/+$/, '') || '/'

      if (req.method === 'POST' && sub === '/ask') {
        const violation = writeGuard(req)
        if (violation) return sendJson(res, 403, { ok: false, error: `请求被拒绝：${violation}` })

        let body
        try {
          body = await readJsonBody(req, MAX_BODY_BYTES)
        } catch (error) {
          return sendJson(res, error.statusCode ?? 400, { ok: false, error: errorMessage(error) })
        }

        // Closing the panel / aborting fetch cancels the sidekick child.
        const abort = new AbortController()
        const onClose = () => {
          if (!res.writableEnded) abort.abort()
        }
        res.on('close', onClose)
        let outcome
        try {
          outcome = await askAside({ ctx, config, liveAttempts, expectedLabels }, {
            sessionId: body.sessionId,
            question: body.question,
            signal: abort.signal,
          })
        } finally {
          res.removeListener('close', onClose)
        }
        if (res.writableEnded) return
        return sendJson(res, outcome.ok === true ? 200 : 400, outcome)
      }

      return sendJson(res, 404, { ok: false, error: '未知路由。' })
    } catch (error) {
      ctx.logger?.error?.('[dsh-plugin-aside] 路由处理失败：', error)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '内部错误，详情见宿主日志。' })
      else if (!res.writableEnded) res.end()
    }
  }
}

/**
 * Answer one side question with a forked, read-only subagent child.
 * @returns {Promise<object>} JSON-serializable outcome for the panel.
 */
async function askAside({ ctx, config, liveAttempts, expectedLabels }, input) {
  const question = typeof input.question === 'string' ? input.question.trim() : ''
  if (!question) return { ok: false, error: '问题不能为空。' }
  if (question.length > config.maxQuestionChars) {
    return { ok: false, error: `问题太长：最多 ${config.maxQuestionChars} 个字符，当前 ${question.length} 个。` }
  }
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
  if (!sessionId) return { ok: false, error: '缺少 sessionId。' }

  const agents = ctx.get('agents')
  const subagents = ctx.get('subagents')
  if (!agents || typeof agents.get !== 'function') {
    return { ok: false, error: '宿主未提供 agents 服务，暂时无法派生旁路助手。' }
  }
  if (!subagents || typeof subagents.startActivation !== 'function') {
    return { ok: false, error: '宿主未提供 subagents 服务，暂时无法派生旁路助手。' }
  }
  const parent = agents.get(sessionId)
  if (!parent) {
    return { ok: false, error: '当前会话未激活：请在要提问的会话中打开「旁路问答」面板后再试。' }
  }
  if (typeof subagents.list === 'function' && !subagents.list().includes(config.provider)) {
    return {
      ok: false,
      error: `未找到 subagent 提供方「${config.provider}」（旁路问答需要 fork 提供方）；请确认 profile 中加载了 @deepseek-ai/dsh-subagent-fork-in-process。`,
    }
  }

  // Fork seeds only completed turns; attach the in-flight turn as a snapshot.
  let inFlight = ''
  if (config.includeInFlight) {
    try {
      const session = parent.session
      const events = session && typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      const entry = liveAttempts.get(sessionId)
      inFlight = collectInFlight(events, entry ? entry.text : '', config.maxInFlightChars)
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-plugin-aside] 读取进行中回合快照失败：${errorMessage(error)}`)
    }
  }

  const prompt = buildAsidePrompt({ question, inFlightText: inFlight })
  const label = ASIDE_LABEL_PREFIX + clip(question.replace(/\s+/g, ' '), 40)

  const callerSignal = input.signal
  const abort = new AbortController()
  const relayAbort = () => abort.abort()
  let relayAttached = false
  if (callerSignal) {
    if (callerSignal.aborted) abort.abort()
    else {
      callerSignal.addEventListener('abort', relayAbort, { once: true })
      relayAttached = true
    }
  }
  const detachRelay = () => {
    if (relayAttached && callerSignal) {
      relayAttached = false
      callerSignal.removeEventListener('abort', relayAbort)
    }
  }

  const startedAt = Date.now()
  expectedLabels.set(label, (expectedLabels.get(label) ?? 0) + 1)
  let activation
  try {
    activation = await subagents.startActivation({
      provider: config.provider,
      label,
      request: { prompt: [{ type: 'text', text: prompt }], parent },
      signal: abort.signal,
      // The outcome returns here (and to the panel); nothing is posted to the
      // parent agent, so the main conversation's model context is untouched.
      delivery: 'caller',
    })
  } catch (error) {
    detachRelay()
    return { ok: false, error: `启动旁路助手失败：${errorMessage(error)}` }
  } finally {
    const left = (expectedLabels.get(label) ?? 1) - 1
    if (left > 0) expectedLabels.set(label, left)
    else expectedLabels.delete(label)
  }

  const childSessionId = activation && typeof activation.childId === 'string' ? activation.childId : ''
  const resultPromise = activation && activation.result
  if (!resultPromise || typeof resultPromise.then !== 'function') {
    detachRelay()
    return { ok: false, error: '旁路助手启动后没有返回结果句柄。', childSessionId }
  }

  let disposed = false
  const disposeOnce = () => {
    if (disposed) return
    disposed = true
    try {
      const pending = typeof activation.dispose === 'function' ? activation.dispose() : undefined
      if (pending && typeof pending.catch === 'function') {
        pending.catch((error) => ctx.logger?.warn?.(`[dsh-plugin-aside] 释放旁路助手失败：${errorMessage(error)}`))
      }
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-plugin-aside] 释放旁路助手失败：${errorMessage(error)}`)
    }
  }
  const onAbort = () => disposeOnce()
  if (abort.signal.aborted) disposeOnce()
  else abort.signal.addEventListener('abort', onAbort, { once: true })

  let result
  try {
    result = await resultPromise
  } catch (error) {
    return { ok: false, error: `旁路助手执行失败：${errorMessage(error)}`, childSessionId }
  } finally {
    abort.signal.removeEventListener('abort', onAbort)
    detachRelay()
  }

  const { answer, stopReason } = extractAsideResult(result)
  const elapsedMs = Date.now() - startedAt
  if (!answer) {
    return { ok: false, error: describeStopReason(stopReason), stopReason, childSessionId, elapsedMs }
  }
  return {
    ok: true,
    answer,
    stopReason,
    incomplete: stopReason !== 'completed',
    childSessionId,
    inFlight: inFlight.length > 0,
    elapsedMs,
  }
}

/** CSRF transport guard shared by write routes (loopback is checked before it). */
function writeGuard(req) {
  const headers = req.headers ?? {}
  const origin = typeof headers.origin === 'string' ? headers.origin : ''
  if (origin !== '' && origin !== 'null') {
    let host = ''
    try {
      host = new URL(origin).hostname
    } catch {
      host = ''
    }
    if (!LOOPBACK_ORIGIN_HOSTS.has(host)) return `Origin 不在本机白名单（收到：${origin}）`
  }
  const contentType = typeof headers['content-type'] === 'string' ? headers['content-type'] : ''
  if (!contentType.toLowerCase().startsWith('application/json')) {
    return '必须使用 Content-Type: application/json'
  }
  if (headers[CSRF_HEADER] !== CSRF_VALUE) return `缺少 ${CSRF_HEADER}: ${CSRF_VALUE} 请求头`
  return null
}

/** Read and parse a bounded JSON object body. */
async function readJsonBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > limit) {
      const error = new Error('请求体过大。')
      error.statusCode = 413
      throw error
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  let value
  try {
    value = JSON.parse(text)
  } catch {
    const error = new Error('请求体不是合法的 JSON。')
    error.statusCode = 400
    throw error
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/** Minimal JSON response helper; never throws after headers are sent. */
function sendJson(res, status, payload) {
  if (res.writableEnded) return
  let body
  try {
    body = JSON.stringify(payload)
  } catch {
    status = 500
    body = JSON.stringify({ ok: false, error: '响应无法序列化。' })
  }
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.end(body)
}

// Exported for tests only; Cordis reads `apply` / `name` from this module.
export const __testing = { askAside, writeGuard, readJsonBody, trackAssistantStream, hardenAsideChild }
