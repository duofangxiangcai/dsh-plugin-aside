import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'

import {
  ASIDE_LABEL_PREFIX,
  DEFAULT_CONFIG,
  buildAsidePrompt,
  clip,
  clipTail,
  collectInFlight,
  describeStopReason,
  extractAsideResult,
  normalizeConfig,
} from '../lib/core.js'
import { __testing, apply, name } from '../index.js'

const { writeGuard } = __testing

// ── pure helpers ────────────

test('normalizeConfig: defaults and overrides', () => {
  assert.deepEqual(normalizeConfig(undefined), { ...DEFAULT_CONFIG })
  const custom = normalizeConfig({
    provider: ' my-fork ',
    routePath: '/side-ask/',
    maxQuestionChars: 120,
    maxInFlightChars: 500,
    includeInFlight: false,
  })
  assert.equal(custom.provider, 'my-fork')
  assert.equal(custom.routePath, '/side-ask')
  assert.equal(custom.maxQuestionChars, 120)
  assert.equal(custom.maxInFlightChars, 500)
  assert.equal(custom.includeInFlight, false)
})

test('normalizeConfig: invalid values fail loud', () => {
  assert.throws(() => normalizeConfig({ provider: '' }), /config\.provider/)
  assert.throws(() => normalizeConfig({ provider: 42 }), /config\.provider/)
  assert.throws(() => normalizeConfig({ routePath: 'aside' }), /config\.routePath/)
  assert.throws(() => normalizeConfig({ routePath: '/' }), /config\.routePath/)
  assert.throws(() => normalizeConfig({ routePath: '/a b' }), /config\.routePath/)
  assert.throws(() => normalizeConfig({ maxQuestionChars: 0 }), /maxQuestionChars/)
  assert.throws(() => normalizeConfig({ maxInFlightChars: 1.5 }), /maxInFlightChars/)
  assert.throws(() => normalizeConfig({ includeInFlight: 'yes' }), /includeInFlight/)
})

test('clip / clipTail', () => {
  assert.equal(clip('abcdef', 10), 'abcdef')
  assert.equal(clip('abcdef', 4), 'abc…')
  assert.equal(clipTail('abcdef', 4), '…def')
  assert.equal(clipTail('abcdef', 10), 'abcdef')
})

test('collectInFlight: completed turns are excluded, the in-flight turn + live text are kept', () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一轮的问题' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '第一轮的回答' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '运行时上下文快照' }] } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二轮的问题：解释一下幂等' }] } },
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [
            { type: 'reasoning', text: '内部推理不应出现' },
            { type: 'text', text: '先说结论：幂等就是……' },
            { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{"file_path":"a.md"}' },
          ],
        },
      },
    },
    {
      type: 'tool/result',
      data: { message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: '文件内容片段' }], isError: false } },
    },
  ]
  const snap = collectInFlight(events, '正在流式输出的后半句', 6000)
  assert.match(snap, /第二轮的问题：解释一下幂等/)
  assert.match(snap, /助手：先说结论：幂等就是……/)
  assert.match(snap, /调用工具 read/)
  assert.match(snap, /工具结果（read）：文件内容片段/)
  assert.match(snap, /正在流式输出的后半句/)
  assert.doesNotMatch(snap, /第一轮/)
  assert.doesNotMatch(snap, /运行时上下文快照/)
  assert.doesNotMatch(snap, /内部推理/)
})

test('collectInFlight: empty when nothing is in flight; keeps the newest tail when over budget', () => {
  assert.equal(collectInFlight([], '', 100), '')
  // Events at or before the last turn/end belong to completed turns only.
  assert.equal(collectInFlight([{ type: 'turn/end', data: {} }], '', 100), '')
  // A user message after the last turn/end opens the next (in-flight) turn.
  assert.equal(
    collectInFlight([{ type: 'turn/end', data: {} }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } }], '', 100),
    '用户：hi'
  )
  const long = 'A'.repeat(200) + '最新内容'
  const events = [
    { type: 'turn/end', data: {} },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '问题' }] } },
  ]
  const snap = collectInFlight(events, long, 60)
  assert.match(snap, /最新内容/)
  assert.match(snap, /更早的部分已省略/)
  assert.ok(snap.length <= 60 + 12)
})

test('buildAsidePrompt: preamble + optional snapshot + question', () => {
  const plain = buildAsidePrompt({ question: '  什么是幂等？ ' })
  assert.match(plain, /【旁路问答】/)
  assert.match(plain, /用户的问题：\n什么是幂等？/)
  assert.doesNotMatch(plain, /尚未结束的回合/)

  const withSnapshot = buildAsidePrompt({ question: '什么是幂等？', inFlightText: '助手正在说：幂等是……' })
  assert.match(withSnapshot, /尚未结束的回合/)
  assert.match(withSnapshot, /<<<\n助手正在说：幂等是……\n>>>/)
  assert.ok(withSnapshot.indexOf('尚未结束的回合') < withSnapshot.indexOf('用户的问题：'))
})

test('extractAsideResult / describeStopReason', () => {
  assert.deepEqual(
    extractAsideResult({ output: [{ type: 'text', text: '答案一' }, { type: 'reasoning', text: 'no' }, { type: 'text', text: '答案二' }], stopReason: 'completed' }),
    { answer: '答案一\n答案二', stopReason: 'completed' }
  )
  assert.deepEqual(extractAsideResult({ output: [], stopReason: 'aborted' }), { answer: '', stopReason: 'aborted' })
  assert.deepEqual(extractAsideResult(null), { answer: '', stopReason: 'error' })
  assert.equal(describeStopReason('completed'), '旁路助手已完成。')
  assert.equal(describeStopReason('aborted'), '已停止。')
  assert.match(describeStopReason('max-tokens'), /长度上限/)
  assert.match(describeStopReason('weird'), /weird/)
})

test('writeGuard: requires JSON content-type and the CSRF header, rejects foreign origins', () => {
  assert.equal(writeGuard({ headers: { 'content-type': 'application/json', 'x-dsh-aside': 'dsh-plugin-aside' } }), null)
  assert.equal(writeGuard({ headers: { 'content-type': 'application/json; charset=utf-8', origin: 'http://localhost:3080', 'x-dsh-aside': 'dsh-plugin-aside' } }), null)
  assert.equal(writeGuard({ headers: { 'content-type': 'application/json', origin: 'null', 'x-dsh-aside': 'dsh-plugin-aside' } }), null)
  assert.match(writeGuard({ headers: {} }), /Content-Type/)
  assert.match(writeGuard({ headers: { 'content-type': 'application/json' } }), /x-dsh-aside/)
  assert.match(writeGuard({ headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'x-dsh-aside': 'dsh-plugin-aside' } }), /Origin/)
})

// ── Host plugin with a fake Cordis context ──────────────────────────────────

function makeHarness(options = {}) {
  const listeners = new Map()
  const routes = []
  const effects = []
  const warnings = []
  const logger = { info() {}, warn: (...args) => warnings.push(args.join(' ')), error: (...args) => warnings.push(args.join(' ')) }

  const ctx = {
    logger,
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') effects.push(cleanup)
      return cleanup
    },
    on(event, callback) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(callback)
      return () => {}
    },
    emit(event, payload) {
      for (const callback of [...(listeners.get(event) ?? [])]) callback(payload)
    },
    get(service) {
      if (service === 'agents') return options.agents
      if (service === 'subagents') return options.subagents
      return undefined
    },
    inject(deps, callback) {
      if (deps.includes('webServer') && options.webServer !== undefined) {
        callback({
          webServer: options.webServer,
          effect: ctx.effect,
        })
      }
    },
  }

  const webServer = options.webServer ?? {
    register(route) {
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
  }
  options = { ...options, webServer }

  return { ctx, listeners, routes, warnings, effects, logger }
}

function makeRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headers = {}
  res.writableEnded = false
  res.headersSent = false
  res.setHeader = (key, value) => {
    res.headers[String(key).toLowerCase()] = String(value)
    res.headersSent = true
  }
  res.end = (body) => {
    res.body = body
    res.writableEnded = true
    res.headersSent = true
  }
  return res
}

function makeReq({ method = 'POST', url = '/aside/ask', body, headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  const req = Readable.from(payload.length > 0 ? [payload] : [])
  req.method = method
  req.url = url
  req.headers = headers
  req.socket = { remoteAddress }
  return req
}

const JSON_HEADERS = { 'content-type': 'application/json', 'x-dsh-aside': 'dsh-plugin-aside' }

async function invoke(handler, reqOptions) {
  const req = makeReq(reqOptions)
  const res = makeRes()
  await handler(req, res)
  const json = res.body ? JSON.parse(res.body) : undefined
  return { res, json }
}

function makeFakeWorld({ answer = '幂等就是重复执行结果不变。', stopReason = 'completed' } = {}) {
  const parentCalls = []
  const childSessions = []
  const specs = []
  let disposed = 0
  let childAgent = null

  const parent = {
    id: 'parent-session',
    session: {
      header: { id: 'parent-session', origin: 'top' },
      // Model-surface mutations must never be called by the plugin.
      append: (...args) => parentCalls.push(['parent.session.append', ...args]),
    },
    followup: (...args) => parentCalls.push(['parent.followup', ...args]),
    steer: (...args) => parentCalls.push(['parent.steer', ...args]),
    inject: (...args) => parentCalls.push(['parent.inject', ...args]),
    cancel: (...args) => parentCalls.push(['parent.cancel', ...args]),
  }
  parent.session.snapshotEvents = () => makeFakeWorld.events

  let harnessRef = null
  const subagents = {
    list: () => ['fork', 'spawn'],
    startActivation: async (spec) => {
      specs.push(spec)
      const childSession = {
        header: { id: 'child-1', origin: 'subagent' },
        appended: [],
        snapshotEvents: () => [
          { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: spec.provider, label: spec.label } },
        ],
        append: (type, data) => { childSession.appended.push({ type, data }) },
      }
      childSessions.push(childSession)
      childAgent = { id: 'child-1', session: childSession }
      // The real manager announces agent/created before startActivation resolves.
      harnessRef.ctx.emit('agent/created', { agent: childAgent })
      return {
        childId: 'child-1',
        result: Promise.resolve({ output: stopReason === 'empty' ? [] : [{ type: 'text', text: answer }], stopReason }),
        dispose: async () => { disposed += 1 },
      }
    },
  }

  const harness = makeHarness({ agents: { get: (id) => (id === 'parent-session' ? parent : undefined) }, subagents })
  harnessRef = harness
  return { harness, parent, parentCalls, childSessions, specs, get childAgent() { return childAgent }, get disposed() { return disposed } }
}

makeFakeWorld.events = []

test('apply: registers the prefix route and the three event listeners; name is exported', () => {
  assert.equal(name, 'dsh-plugin-aside')
  const world = makeFakeWorld()
  apply(world.harness.ctx, {})
  assert.equal(world.harness.routes.length, 1)
  assert.equal(world.harness.routes[0].kind, 'prefix')
  assert.equal(world.harness.routes[0].path, '/aside')
  assert.equal(typeof world.harness.routes[0].handler, 'function')
  for (const event of ['agent/assistant-stream', 'agent/created', 'agent/disposed']) {
    assert.equal(world.harness.listeners.get(event)?.length ?? 0, 1, `listener for ${event}`)
  }
})

test('apply: routePath config moves the route and answers a different prefix', async () => {
  const world = makeFakeWorld()
  apply(world.harness.ctx, { routePath: '/side' })
  assert.equal(world.harness.routes[0].path, '/side')
  const { res } = await invoke(world.harness.routes[0].handler, { url: '/side/ask', body: { sessionId: 'parent-session', question: '什么是幂等？' }, headers: JSON_HEADERS })
  assert.equal(res.statusCode, 200)
})

test('POST /aside/ask: forks the parent with delivery caller, returns the answer, leaves the parent untouched', async () => {
  const world = makeFakeWorld()
  apply(world.harness.ctx, {})
  const handler = world.harness.routes[0].handler

  const { res, json } = await invoke(handler, {
    body: { sessionId: 'parent-session', question: '  什么是幂等？ ' },
    headers: JSON_HEADERS,
  })

  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(json.ok, true)
  assert.equal(json.answer, '幂等就是重复执行结果不变。')
  assert.equal(json.stopReason, 'completed')
  assert.equal(json.incomplete, false)
  assert.equal(json.childSessionId, 'child-1')
  assert.equal(json.inFlight, false)

  // Activation request shape: fork provider, caller delivery, exact parent, our prompt.
  assert.equal(world.specs.length, 1)
  const spec = world.specs[0]
  assert.equal(spec.provider, 'fork')
  assert.equal(spec.delivery, 'caller')
  assert.equal(spec.request.parent, world.parent)
  assert.equal(spec.label.startsWith(ASIDE_LABEL_PREFIX), true)
  assert.equal(spec.request.prompt.length, 1)
  assert.equal(spec.request.prompt[0].type, 'text')
  assert.match(spec.request.prompt[0].text, /【旁路问答】/)
  assert.match(spec.request.prompt[0].text, /用户的问题：\n什么是幂等？/)

  // The parent's model surface was never touched (no append/followup/steer/inject/cancel).
  assert.deepEqual(world.parentCalls, [])

  // The child was pinned to the read-only sandbox before it could run.
  assert.equal(world.childSessions.length, 1)
  const appended = world.childSessions[0].appended
  assert.equal(appended.length, 1)
  assert.equal(appended[0].type, 'sandbox/mode')
  assert.equal(appended[0].data.mode, 'read-only')
})

test('POST /aside/ask: attaches the in-flight turn snapshot, then drops it after the stream ends', async () => {
  const world = makeFakeWorld()
  makeFakeWorld.events = [
    { type: 'turn/end', seq: 10, data: { turn: 1 } },
    { type: 'turn/start', seq: 11, data: { turn: 2 } },
    { type: 'user/message', seq: 12, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '解释一下这个概念' }] } },
  ]
  apply(world.harness.ctx, {})
  const handler = world.harness.routes[0].handler
  const parentAgent = { session: { header: { id: 'parent-session' } } }

  // Live streaming text of the in-flight attempt.
  world.harness.ctx.emit('agent/assistant-stream', { agent: parentAgent, frame: { type: 'start', attemptId: 'att-1', turn: 2, step: 1 } })
  world.harness.ctx.emit('agent/assistant-stream', { agent: parentAgent, frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', index: 0, text: '半成品：' } } })
  world.harness.ctx.emit('agent/assistant-stream', { agent: parentAgent, frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', index: 0, text: '正在生成的内容' } } })
  world.harness.ctx.emit('agent/assistant-stream', { agent: parentAgent, frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'reasoning-delta', index: 1, text: '推理不进入快照' } } })

  const first = await invoke(handler, { body: { sessionId: 'parent-session', question: '这个术语什么意思？' }, headers: JSON_HEADERS })
  assert.equal(first.json.ok, true)
  assert.equal(first.json.inFlight, true)
  const prompt = world.specs[0].request.prompt[0].text
  assert.match(prompt, /尚未结束的回合/)
  assert.match(prompt, /用户：解释一下这个概念/)
  assert.match(prompt, /半成品：正在生成的内容/)
  assert.doesNotMatch(prompt, /推理不进入快照/)
  // The completed-turn prefix itself is not duplicated into the prompt.
  assert.doesNotMatch(prompt, /\[用户\]/)

  // After the attempt ends, the live text is gone (the committed message is in the log).
  world.harness.ctx.emit('agent/assistant-stream', { agent: parentAgent, frame: { type: 'end', attemptId: 'att-1' } })
  makeFakeWorld.events = [{ type: 'turn/end', seq: 20, data: { turn: 2 } }]
  const second = await invoke(handler, { body: { sessionId: 'parent-session', question: '还有呢？' }, headers: JSON_HEADERS })
  assert.equal(second.json.ok, true)
  assert.equal(second.json.inFlight, false)
  assert.doesNotMatch(world.specs[1].request.prompt[0].text, /尚未结束的回合/)
  assert.deepEqual(world.parentCalls, [])
})

test('POST /aside/ask: includeInFlight=false omits the snapshot', async () => {
  const world = makeFakeWorld()
  makeFakeWorld.events = [
    { type: 'turn/end', seq: 1, data: {} },
    { type: 'user/message', seq: 2, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '进行中的话' }] } },
  ]
  apply(world.harness.ctx, { includeInFlight: false })
  const { json } = await invoke(world.harness.routes[0].handler, {
    body: { sessionId: 'parent-session', question: '问题' },
    headers: JSON_HEADERS,
  })
  assert.equal(json.ok, true)
  assert.equal(json.inFlight, false)
  assert.doesNotMatch(world.specs[0].request.prompt[0].text, /进行中的话/)
  makeFakeWorld.events = []
})

test('POST /aside/ask: only our own child gets hardened (another forked child stays untouched)', async () => {
  const world = makeFakeWorld()
  apply(world.harness.ctx, {})
  const foreignSession = {
    header: { id: 'child-x', origin: 'subagent' },
    appended: [],
    snapshotEvents: () => [{ type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'fork', label: '调查代码结构' } }],
    append: (type, data) => foreignSession.appended.push({ type, data }),
  }
  world.harness.ctx.emit('agent/created', { agent: { id: 'child-x', session: foreignSession } })
  assert.equal(foreignSession.appended.length, 0)

  // Even a lookalike label outside an in-flight ask is not hardened.
  const lookalike = {
    header: { id: 'child-y', origin: 'subagent' },
    appended: [],
    snapshotEvents: () => [{ type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'fork', label: ASIDE_LABEL_PREFIX + '伪造' } }],
    append: (type, data) => lookalike.appended.push({ type, data }),
  }
  world.harness.ctx.emit('agent/created', { agent: { id: 'child-y', session: lookalike } })
  assert.equal(lookalike.appended.length, 0)
})

test('POST /aside/ask: error outcomes are explicit', async () => {
  const world = makeFakeWorld()
  apply(world.harness.ctx, {})
  const handler = world.harness.routes[0].handler

  const empty = await invoke(handler, { body: { sessionId: 'parent-session', question: '   ' }, headers: JSON_HEADERS })
  assert.equal(empty.res.statusCode, 400)
  assert.equal(empty.json.ok, false)
  assert.match(empty.json.error, /问题不能为空/)

  const unknownSession = await invoke(handler, { body: { sessionId: 'nope', question: '问题' }, headers: JSON_HEADERS })
  assert.equal(unknownSession.json.ok, false)
  assert.match(unknownSession.json.error, /未激活/)
})

test('POST /aside/ask: rejects too-long questions before starting a child', async () => {
  const world = makeFakeWorld()
  apply(world.harness.ctx, { maxQuestionChars: 5 })
  const { res, json } = await invoke(world.harness.routes[0].handler, {
    body: { sessionId: 'parent-session', question: '123456' },
    headers: JSON_HEADERS,
  })
  assert.equal(res.statusCode, 400)
  assert.match(json.error, /问题太长/)
  assert.equal(world.specs.length, 0)
})

test('POST /aside/ask: provider missing / empty answer / no result handle', async () => {
  const world = makeFakeWorld({ stopReason: 'empty' })
  apply(world.harness.ctx, {})
  const empty = await invoke(world.harness.routes[0].handler, { body: { sessionId: 'parent-session', question: '问题' }, headers: JSON_HEADERS })
  assert.equal(empty.json.ok, false)
  assert.match(empty.json.error, /执行出错|未正常结束/) // stopReason is 'empty' -> default branch
  assert.equal(empty.json.childSessionId, 'child-1')

  const noProvider = makeFakeWorld()
  noProvider.harness.ctx.get = (service) => (service === 'agents' ? { get: () => noProvider.parent } : service === 'subagents' ? { list: () => ['spawn'], startActivation: async () => { throw new Error('should not start') } } : undefined)
  apply(noProvider.harness.ctx, {})
  const out = await invoke(noProvider.harness.routes[0].handler, { body: { sessionId: 'parent-session', question: '问题' }, headers: JSON_HEADERS })
  assert.equal(out.json.ok, false)
  assert.match(out.json.error, /未找到 subagent 提供方/)
})

test('POST /aside/ask: non-completed stop reason with partial text is flagged incomplete', async () => {
  const world = makeFakeWorld({ answer: '说到一半……', stopReason: 'max-tokens' })
  apply(world.harness.ctx, {})
  const { json } = await invoke(world.harness.routes[0].handler, { body: { sessionId: 'parent-session', question: '问题' }, headers: JSON_HEADERS })
  assert.equal(json.ok, true)
  assert.equal(json.answer, '说到一半……')
  assert.equal(json.incomplete, true)
  assert.equal(json.stopReason, 'max-tokens')
})

test('POST /aside/ask: closing the connection disposes the in-flight child', async () => {
  let disposed = 0
  let resolveResult
  const parent = { id: 'parent-session', session: { header: { id: 'parent-session' }, snapshotEvents: () => [] } }
  const subagents = {
    list: () => ['fork'],
    startActivation: async () => ({
      childId: 'child-1',
      result: new Promise((resolve) => { resolveResult = resolve }),
      dispose: async () => { disposed += 1; resolveResult({ output: [], stopReason: 'aborted' }) },
    }),
  }
  const harness = makeHarness({ agents: { get: () => parent }, subagents })
  apply(harness.ctx, {})
  const handler = harness.routes[0].handler

  const req = makeReq({ body: { sessionId: 'parent-session', question: '问题' }, headers: JSON_HEADERS })
  const res = makeRes()
  const pending = handler(req, res)
  // Let the handler reach `await activation.result`.
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(disposed, 0)
  res.emit('close')
  await pending
  assert.equal(disposed, 1)
})

test('HTTP guards: loopback only, CSRF header, JSON content type, unknown route/method', async () => {
  const world = makeFakeWorld()
  apply(world.harness.ctx, {})
  const handler = world.harness.routes[0].handler

  const remote = await invoke(handler, { remoteAddress: '10.0.0.8', body: { sessionId: 'parent-session', question: '问题' }, headers: JSON_HEADERS })
  assert.equal(remote.res.statusCode, 403)

  const noHeader = await invoke(handler, { body: { sessionId: 'parent-session', question: '问题' }, headers: { 'content-type': 'application/json' } })
  assert.equal(noHeader.res.statusCode, 403)
  assert.match(noHeader.json.error, /x-dsh-aside/)

  const badOrigin = await invoke(handler, { body: { sessionId: 'parent-session', question: '问题' }, headers: { ...JSON_HEADERS, origin: 'https://evil.example' } })
  assert.equal(badOrigin.res.statusCode, 403)

  const wrongType = await invoke(handler, { body: JSON.stringify({ sessionId: 'parent-session', question: '问题' }), headers: { 'content-type': 'text/plain', 'x-dsh-aside': 'dsh-plugin-aside' } })
  assert.equal(wrongType.res.statusCode, 403)

  const badJson = await invoke(handler, { body: '{not json', headers: JSON_HEADERS })
  assert.equal(badJson.res.statusCode, 400)
  assert.match(badJson.json.error, /JSON/)

  const unknown = await invoke(handler, { url: '/aside/other', body: {}, headers: JSON_HEADERS })
  assert.equal(unknown.res.statusCode, 404)

  const getAsk = await invoke(handler, { method: 'GET', url: '/aside/ask' })
  assert.equal(getAsk.res.statusCode, 404)

  assert.equal(world.specs.length, 0)
})
