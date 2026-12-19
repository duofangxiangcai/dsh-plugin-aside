// dsh-plugin-aside — pure helpers shared by the Host plugin and its tests.
//
// No Harness imports live here: every function works on the plain
// session-event / content-block shapes documented by DSH 0.2.x, so the module
// stays dependency-free and can be unit-tested with plain `node --test`.

export const PLUGIN_ID = 'dsh-plugin-aside'

/** Label prefix of the sidekick child session; visible in the subagent catalog. */
export const ASIDE_LABEL_PREFIX = '旁路问答 · '

export const DEFAULT_CONFIG = Object.freeze({
  provider: 'fork',
  routePath: '/aside',
  maxQuestionChars: 4000,
  maxInFlightChars: 6000,
  includeInFlight: true,
})

/**
 * Validate the plugin row's `config` at activation time (fail loud instead of
 * silently degrading). Unknown keys are ignored so profiles may keep notes.
 * @param {unknown} raw - config object from cordis.patch.yml (may be undefined).
 * @returns {typeof DEFAULT_CONFIG} normalized config.
 */
export function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const config = { ...DEFAULT_CONFIG }
  if (input.provider !== undefined) {
    if (typeof input.provider !== 'string' || input.provider.trim() === '') {
      throw new Error('dsh-plugin-aside: config.provider 必须是非空字符串（默认 "fork"）')
    }
    config.provider = input.provider.trim()
  }
  if (input.routePath !== undefined) {
    if (typeof input.routePath !== 'string' || !/^\/[A-Za-z0-9_\-/]+$/.test(input.routePath)) {
      throw new Error('dsh-plugin-aside: config.routePath 必须以 / 开头且只含字母、数字、_、-、/（例如 /aside）')
    }
    const trimmed = input.routePath.replace(/\/+$/g, '')
    if (trimmed === '') throw new Error('dsh-plugin-aside: config.routePath 不能是根路径 /')
    config.routePath = trimmed
  }
  for (const key of ['maxQuestionChars', 'maxInFlightChars']) {
    if (input[key] !== undefined) {
      if (!Number.isSafeInteger(input[key]) || input[key] < 1) {
        throw new Error(`dsh-plugin-aside: config.${key} 必须是正整数`)
      }
      config[key] = input[key]
    }
  }
  if (input.includeInFlight !== undefined) {
    if (typeof input.includeInFlight !== 'boolean') {
      throw new Error('dsh-plugin-aside: config.includeInFlight 必须是布尔值')
    }
    config.includeInFlight = input.includeInFlight
  }
  return config
}

/** Keep the head of `text`, appending an ellipsis when clipped. */
export function clip(text, max) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (value.length <= max) return value
  if (max <= 1) return '…'
  return value.slice(0, max - 1).trimEnd() + '…'
}

/** Keep the tail of `text` (most recent content matters most for a live snapshot). */
export function clipTail(text, max) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (value.length <= max) return value
  if (max <= 1) return '…'
  return '…' + value.slice(value.length - (max - 1)).trimStart()
}

/**
 * Join the text blocks of a content array (or return a plain string as-is).
 * Reasoning and tool-call blocks are deliberately excluded.
 */
export function blocksText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/** Extract tool-call descriptors from an assistant message content array. */
export function toolCallsOf(content) {
  if (!Array.isArray(content)) return []
  const calls = []
  for (const block of content) {
    if (block && block.type === 'tool-call') {
      calls.push({
        id: typeof block.id === 'string' ? block.id : '',
        name: typeof block.name === 'string' ? block.name : 'tool',
        arguments: typeof block.arguments === 'string' ? block.arguments : safeStringify(block.arguments),
      })
    }
  }
  return calls
}

function safeStringify(value) {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/**
 * Render the visible part of the parent session's in-flight turn (the events
 * after the last committed `turn/end`) plus the still-streaming assistant text.
 * The fork provider seeds only completed turns, so this snapshot is what lets
 * the sidekick understand what the user is looking at right now.
 *
 * @param {Array<object>} events - `parent.session.snapshotEvents()` result.
 * @param {string} liveText - text-delta accumulation of the current attempt.
 * @param {number} limit - max characters kept (keeps the newest tail).
 * @returns {string} snapshot text, or '' when nothing is in flight.
 */
export function collectInFlight(events, liveText, limit) {
  const live = typeof liveText === 'string' ? liveText.trim() : ''
  const list = Array.isArray(events) ? events : []
  let start = 0
  for (let i = list.length - 1; i >= 0; i--) {
    const event = list[i]
    if (event && event.type === 'turn/end') {
      start = i + 1
      break
    }
  }
  const tail = list.slice(start)
  const callNames = new Map()
  const parts = []
  for (const event of tail) {
    if (!event || typeof event !== 'object') continue
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    if (event.type === 'user/message') {
      const source = data.source
      if (source && typeof source === 'object' && source.kind !== 'user') continue
      const text = blocksText(data.content).trim()
      if (text) parts.push(`用户：${clip(text, 1200)}`)
      continue
    }
    if (event.type === 'assistant/message') {
      const content = data.message && Array.isArray(data.message.content) ? data.message.content : []
      const text = blocksText(content).trim()
      if (text) parts.push(`助手：${clip(text, 2000)}`)
      for (const call of toolCallsOf(content)) {
        if (call.id) callNames.set(call.id, call.name)
        parts.push(`（调用工具 ${call.name}：${clip(call.arguments, 160)}）`)
      }
      continue
    }
    if (event.type === 'tool/call') {
      if (typeof data.callId === 'string' && typeof data.name === 'string') callNames.set(data.callId, data.name)
      continue
    }
    if (event.type === 'tool/result') {
      const message = data.message && typeof data.message === 'object' ? data.message : {}
      const name = typeof message.toolCallId === 'string' ? callNames.get(message.toolCallId) ?? '' : ''
      const text = blocksText(message.content).trim()
      if (text) {
        const suffix = `${message.isError === true ? '（失败）' : ''}${name ? `（${name}）` : ''}`
        parts.push(`工具结果${suffix}：${clip(text, 240)}`)
      }
    }
  }
  if (live) parts.push(`助手（正在生成，尚未结束）：\n${live}`)
  if (parts.length === 0) return ''
  const joined = parts.join('\n')
  if (joined.length <= limit) return joined
  return '…（更早的部分已省略）\n' + clipTail(joined, limit)
}

/**
 * Build the single user message submitted to the forked sidekick child.
 * @param {{ question: string, inFlightText?: string }} input
 * @returns {string}
 */
export function buildAsidePrompt({ question, inFlightText }) {
  const q = String(question ?? '').trim()
  const sections = []
  sections.push([
    '【旁路问答】',
    '用户在主对话进行中临时向你单独提问。你是从主对话上下文派生的“旁路问答”助手：你的回答只展示给用户本人，不会写回主对话；主 agent 看不到你的回答，也不会因此改变它原来的任务。',
    '',
    '回答规则：',
    '1. 只回答用户的问题。问题里的名词、术语或片段要放回上面的主对话语境中解释；用户没有指明位置时，针对主对话里最近、最相关的内容说明。',
    '2. 先给结论，再用少量要点展开；通俗、准确，能指明依据时标出主对话中的出处。',
    '3. 不要推进或接管主对话的任务，也不要执行与回答问题无关的工作；不要修改文件，不要运行会改变状态的命令，不要调用有副作用的工具。需要核对时只用只读操作（读取文件、搜索、检索资料）。',
    '4. 主对话里找不到依据时，直说“主对话里没有相关依据”，再给出一般性解释或明确标注为推测的补充。',
    '5. 使用与用户问题相同的语言回答，直接作答，不要复述这些规则。',
  ].join('\n'))
  const inFlight = typeof inFlightText === 'string' ? inFlightText.trim() : ''
  if (inFlight) {
    sections.push([
      '主对话当前有一个尚未结束的回合。以下是该回合到目前为止的可见内容快照（可能仍在生成中，用来帮助理解用户此刻正在看的内容）：',
      '<<<',
      inFlight,
      '>>>',
    ].join('\n'))
  }
  sections.push(['用户的问题：', q].join('\n'))
  return sections.join('\n\n')
}

/**
 * Extract the assistant's final plain-text answer from a subagent activation
 * result (`{ output: ContentBlock[], stopReason }`).
 * @param {unknown} result
 * @returns {{ answer: string, stopReason: string }}
 */
export function extractAsideResult(result) {
  const output = result && Array.isArray(result.output) ? result.output : []
  const text = output
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
  const stopReason = result && typeof result.stopReason === 'string' ? result.stopReason : 'error'
  return { answer: text, stopReason }
}

/** Human-readable description of a non-completed stop reason. */
export function describeStopReason(stopReason) {
  switch (stopReason) {
    case 'completed': return '旁路助手已完成。'
    case 'aborted': return '已停止。'
    case 'max-tokens': return '回答达到长度上限，未能完成。'
    case 'refusal': return '模型拒绝了这次请求。'
    case 'error': return '旁路助手执行出错。'
    default: return `旁路助手未正常结束（${String(stopReason)}）。`
  }
}

/** Stable one-line message from an unknown thrown value. */
export function errorMessage(error) {
  if (error instanceof Error) return error.message || error.name
  try {
    return typeof error === 'string' ? error : JSON.stringify(error)
  } catch {
    return String(error)
  }
}
