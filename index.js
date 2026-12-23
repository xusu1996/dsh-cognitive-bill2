import { readFile } from 'node:fs/promises'
import { createEngine } from './engine.js'

export const name = 'cognitive-bill2'
export const inject = [
  'webServer', 'connection:authentication', 'workspaceRegistry', 'sessionQuery',
  'sessionPersistence', 'sessions', 'tools', 'agents', 'llm', 'agentDefaultModel'
]

const PATH = '/cognitive-bill2-api/v1'
const METHODS = new Set(['list', 'sync', 'settings', 'source', 'edit', 'clear', 'routes', 'probe', 'locate'])
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const MAX_REQUEST = 128 * 1024

// An authenticated mobile or web peer can also be an owner. Verify that the
// desktop proxy alone authenticated this exact peer, independent of other headers.
function isDesktop(ctx, req, peer) {
  if (!LOOPBACK.has(req.socket?.remoteAddress) || peer?.principal?.kind !== 'owner' || peer.signal?.aborted) return false
  const { cookie, origin } = req.headers
  if (origin || req.headers['x-cb2-panel'] !== '1' || !/^dsh-desktop-session=[\w-]{43}$/.test(cookie)) return false
  const auth = ctx.get('connection:authentication')
  const verified = auth?.authenticate({ headers: { cookie }, socket: req.socket })
  return verified?.peer?.id === peer.id && !!peer.id
}

function send(res, status, data) {
  if (res.destroyed || res.writableEnded) return
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
  })
  res.end(body)
}

async function requestBody(req) {
  const chunks = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > MAX_REQUEST) return null
    chunks.push(part)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return null }
}

function explanation(err) {
  if (typeof err?.publicMessage === 'string') return err.publicMessage.slice(0, 160)
  const message = err?.message
  if (typeof message === 'string' && /^[\u3400-\u9fff，。？！、：；“”「」（）\d ]{1,120}$/.test(message)) return message
  return '这次操作没有完成，请稍后重试。'
}

export function apply(ctx) {
  const engine = createEngine(ctx)
  ctx.effect(() => () => engine.dispose())
  // Keep registration and collection independent of the renderer lifetime.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: PATH, auth: 'required',
    async handler(req, res, peer) {
      try {
        if (!isDesktop(ctx, req, peer)) return send(res, 403, { error: '仅限本机桌面应用。' })
        if (req.method !== 'POST') return send(res, 405, { error: '请求方式不支持。' })
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
          return send(res, 415, { error: '请求格式不支持。' })
        const call = await requestBody(req)
        if (call?.method === 'panel') {
          return send(res, 200, { result: await readFile(new URL('./index.html', import.meta.url), 'utf8') })
        }
        if (!METHODS.has(call?.method) || (call.params != null &&
            (Array.isArray(call.params) || typeof call.params !== 'object')))
          return send(res, 400, { error: '无效的账本请求。' })
        const result = await engine.call(call.method, call.params ?? {})
        send(res, 200, { result: result ?? null })
      } catch (err) {
        send(res, 500, { error: explanation(err) })
      }
    }
  }))
}
