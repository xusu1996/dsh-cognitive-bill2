// DeepSeek Harness 0.4.0-alpha.1. Only the host may import this module.
// Scope comes from the workspace registry, never from client-supplied paths.
import { stat } from 'node:fs/promises'

const BATCH = 128
// An optimisation only. Keep no message content, session title or path here.
// Restarting, querying an earlier window, or moving a session invalidates it.
const cursors = new WeakMap()
const validOffset = n => Number.isSafeInteger(n) && n >= 0
const ordinary = h => h && typeof h.id === 'string' && h.id &&
  [undefined, 'rewind', 'side'].includes(h.origin) && (h.delegationDepth ?? 0) === 0

function registry(ctx, allowed) {
  if (allowed !== undefined && (!Array.isArray(allowed) || allowed.some(id => typeof id !== 'string'))) {
    throw new TypeError('工作区授权范围无效')
  }
  const ids = allowed === undefined ? null : new Set(allowed)
  const workspaces = [], sources = new Map()
  for (const ws of ctx.workspaceRegistry.list()) {
    const workspace = { id: ws.id, title: ws.title }
    workspaces.push(workspace)
    if (ids && !ids.has(ws.id)) continue
    const headers = ws.getSessionHeaders().filter(ordinary)
    const members = new Map()
    for (const header of headers) {
      const entry = { workspace, header, rewinds: [] }
      members.set(header.id, entry)
      sources.set(header.id, entry)
    }
    // A rewind archives its parent. Keep only the prefix that survived
    // retraction. The child's inherited prefix is skipped in the usual way.
    for (const h of headers) {
      if (h.origin === 'rewind') members.get(h.parentSession)?.rewinds.push(h)
    }
  }
  return { workspaces, sources }
}

function humanMessage(event, source) {
  const data = event?.data
  if (event?.type !== 'user/message' || data?.role !== 'user' ||
      data.source?.kind !== 'user' || data.source.principal !== undefined ||
      event.surfaceOp !== 'append' || event.sourceEventSeqs?.length ||
      !validOffset(event.time) || !validOffset(event.seq) ||
      !Array.isArray(data.content)) return null

  // Ignore attachments, images, tool results and any injected context.
  const text = data.content.filter(b => b?.type === 'text' && typeof b.text === 'string')
    .map(b => b.text).join('\n')
  if (!text.trim()) return null
  const sessionId = source.header.id
  return {
    id: typeof data.id === 'string' && data.id ? data.id : sessionId + ':' + event.seq,
    seq: event.seq, sessionId, sessionTitle: '未命名会话',
    workspaceId: source.workspace.id, workspaceTitle: source.workspace.title,
    time: event.time, text
  }
}

async function observe(ctx, header, signal, fn) {
  signal?.throwIfAborted()
  const cut = await ctx.sessionQuery.observeSession(header.id, { projectionMode: 'none', signal })
  try {
    if (!ordinary(cut.header) || cut.header.id !== header.id ||
        cut.header.createdAt !== header.createdAt || cut.header.cwd !== header.cwd ||
        !validOffset(cut.inheritedEventCount) || !validOffset(cut.cursor + 1)) {
      throw new Error('会话信息发生变化')
    }
    const end = Math.min(cut.cursor + 1, cut.persistedEventCount ?? cut.cursor + 1)
    if (!validOffset(end) || end < cut.inheritedEventCount) throw new Error('会话截点无效')
    return await fn(cut, end)
  } finally {
    cut[Symbol.dispose]()
  }
}

async function bounds(ctx, source, signal, fn) {
  let limit = Infinity
  for (const child of source.rewinds) {
    const prefix = await observe(ctx, child, signal, cut => cut.inheritedEventCount)
    limit = Math.min(limit, prefix)
  }
  return observe(ctx, source.header, signal, (cut, end) =>
    fn(cut.data, cut.inheritedEventCount, Math.min(end, limit)))
}

async function read(data, from, to) {
  const batch = await data.readEvents(from, to)
  if (batch.length !== to - from || batch.some((e, i) => e.seq !== from + i)) {
    throw new Error('会话事件序号不连续')
  }
  return batch
}

// Best-effort cold-log preflight. No log bytes are read from the filesystem.
// Missing services or an uncertain stat always fall back to the host API.
async function stale(ctx, header, since, signal) {
  if (!since || !ctx.get) return false
  try {
    const sessions = ctx.get('sessions')
    if (!sessions) return false
    const attached = sessions.get(header.id)
    if (attached) {
      const meta = ctx.sessionQuery.getListMetadata(attached)
      return meta.lastPromptAt === null || meta.lastPromptAt < since
    }
    const snapshot = await ctx.get('sessionPersistence')?.stat(header.id, { signal })
    if (snapshot?.header?.id !== header.id || snapshot.location?.kind !== 'jsonl') return false
    const info = await stat(snapshot.location.path)
    return info.isFile() && info.mtimeMs + 2000 < since && !sessions.get(header.id)
  } catch {
    signal?.throwIfAborted()
    return false
  }
}

async function scan(ctx, source, since, until, signals, positions) {
  const { id, createdAt } = source.header
  if (await stale(ctx, source.header, since, signals)) return []
  return bounds(ctx, source, signals, async (data, start, end) => {
    if (start >= end) return []
    const previous = positions.get(id)
    // Session logs are append-only. Do not advance past a future event if
    // the call stopped at a historical 'until' or raced with a running turn.
    const reusable = previous && previous.workspace === source.workspace.id &&
      previous.createdAt === createdAt && previous.until <= since &&
      previous.next >= start && previous.next <= end
    let from = reusable ? previous.next : start
    let titleSeq = reusable ? previous.titleSeq : null
    let next = end, nextTitle = titleSeq, title = ''
    const found = []
    for (; from < end; from += BATCH) {
      signals?.throwIfAborted()
      const batch = await read(data, from, Math.min(end, from + BATCH))
      for (const event of batch) {
        if (event.time >= until) {
          next = Math.min(next, event.seq)
          continue
        }
        if (event.type === 'session/title' && typeof event.data?.title === 'string') {
          title = event.data.title
          titleSeq = event.seq
          if (event.seq < next) nextTitle = titleSeq
        }
        if (event.time < since) continue
        const prompt = humanMessage(event, source)
        if (prompt) found.push(prompt)
      }
    }
    if (found.length && !title && titleSeq !== null && titleSeq >= start && titleSeq < end) {
      const [old] = await read(data, titleSeq, titleSeq + 1)
      if (old.type === 'session/title' && old.time < until && typeof old.data?.title === 'string') title = old.data.title
    }
    if (title) for (const msg of found) msg.sessionTitle = title
    positions.set(id, { workspace: source.workspace.id, createdAt, next, until, titleSeq: nextTitle })
    return found
  })
}

/** Read direct owner prompts from [since, until) in local, authorised workspaces.
 * Omit allowed for all workspaces. An empty array always reads none.
 * 'sessions' counts only sessions which contributed an eligible prompt.
 * The workspace catalogue is also returned so a disabled scope can be enabled.
 */
export async function readHistory(ctx, { since, until = Date.now(), progress, allowed, signal }) {
  if (!validOffset(since) || !validOffset(until) || since > until) throw new TypeError('整理时间范围无效')
  signal?.throwIfAborted()
  const { workspaces, sources } = registry(ctx, allowed)
  const positions = cursors.get(ctx) || new Map()
  cursors.set(ctx, positions)
  for (const id of positions.keys()) if (!sources.has(id)) positions.delete(id)
  let done = 0, errors = 0
  const messages = [], seen = new Set(), matched = new Set()
  for (const source of sources.values()) {
    signal?.throwIfAborted()
    try {
      if (since < until && source.header.createdAt < until) {
        const batch = await scan(ctx, source, since, until, signal, positions)
        for (const m of batch) {
          if (seen.has(m.id)) continue
          seen.add(m.id)
          matched.add(m.sessionId)
          messages.push(m)
        }
      }
    } catch {
      signal?.throwIfAborted()
      errors++
    }
    done++
    if (typeof progress === 'function') await progress({ done, total: sources.size })
  }
  signal?.throwIfAborted()
  messages.sort((a, b) => a.time - b.time || a.sessionId.localeCompare(b.sessionId) || a.seq - b.seq)
  return { messages, sessions: matched.size, errors, workspaces }
}

/** Recheck current membership, role, owner and exact message identity. Never
 * return an arbitrary sequence or the surrounding conversation to the client.
 */
export async function readSource(ctx, ref, allowed) {
  const expected = ref?.messageId ?? ref?.id
  if (!expected || !validOffset(ref?.seq) || !ref.workspaceId || !ref.sessionId) return null
  if (allowed !== undefined && (!Array.isArray(allowed) || !allowed.includes(ref.workspaceId))) return null
  try {
    const source = registry(ctx, [ref.workspaceId]).sources.get(ref.sessionId)
    if (!source) return null
    return await bounds(ctx, source, undefined, async (data, start, end) => {
      if (ref.seq < start || ref.seq >= end) return null
      const [event] = await read(data, ref.seq, ref.seq + 1)
      const prompt = humanMessage(event, source)
      if (!prompt || prompt.id !== expected || (ref.time !== undefined && prompt.time !== ref.time)) return null
      return prompt
    })
  } catch {
    return null
  }
}
