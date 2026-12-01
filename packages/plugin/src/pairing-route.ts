import type { IncomingMessage, ServerResponse } from 'node:http'
import QRCode from 'qrcode'
import type { PairingDial, PairingService } from './pairing.js'

/** What the route layer needs from the Host runtime. */
export interface PairingContext {
  service: PairingService
  dial: PairingDial
  /** Account the QR code pairs for; `undefined` when none is configured. */
  account?: string
}

/** Reads the live pairing context, or `undefined` while the listener is down. */
export type PairingContextSource = () => PairingContext | undefined

const ROUTE_BASE = '/ds-harness-remote'

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    // These bodies are one small JSON object; anything larger is not ours.
    if (size > 8 * 1024) throw new Error('request body too large')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return parsed as Record<string, unknown>
  } catch {
    throw new Error('request body is not JSON')
  }
}

/**
 * Same-origin guard. The panel is served from the Host web shell, so a
 * cross-site page must not be able to mint a pairing key on the operator's
 * behalf. Requests without an `Origin` header (curl, the panel's own
 * same-origin `fetch`) are allowed through: only browsers send it, and a
 * browser that sends a mismatched one is rejected.
 */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (origin === undefined) return true
  const host = req.headers.host
  if (host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

async function renderQr(text: string): Promise<string> {
  return QRCode.toString(text, {
    type: 'svg',
    margin: 1,
    width: 260,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  })
}

/**
 * HTTP endpoints behind the "扫码配对" block of the Remote settings panel.
 *
 * `GET /paired` also lists already-paired phones so the operator can revoke one
 * without resetting every device.
 */
export function createPairingRoutes(source: PairingContextSource): Array<{
  path: string
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>
}> {
  return [
    {
      path: `${ROUTE_BASE}/pairing`,
      handle: async (req, res) => {
        if (!sameOrigin(req)) { sendJson(res, 403, { error: 'cross-origin request rejected' }); return }
        const context = source()
        if (context === undefined) { sendJson(res, 503, { error: '直连监听未启动' }); return }

        if (req.method === 'GET') {
          const offer = context.service.pending()
          if (offer === undefined) { sendJson(res, 200, { offer: null }); return }
          const payload = context.service.payload(offer, context.dial)
          sendJson(res, 200, { offer: { payload, svg: await renderQr(payload), expiresAt: offer.expiresAt } })
          return
        }

        if (req.method === 'DELETE') {
          context.service.clear()
          sendJson(res, 200, { offer: null })
          return
        }

        if (req.method === 'POST') {
          const account = context.account
          if (account === undefined || account.trim() === '') {
            sendJson(res, 409, { error: '请先在下方设置账号，再生成配对二维码' })
            return
          }
          const offer = context.service.mint(account.trim())
          const payload = context.service.payload(offer, context.dial)
          sendJson(res, 200, { offer: { payload, svg: await renderQr(payload), expiresAt: offer.expiresAt } })
          return
        }

        res.setHeader('allow', 'GET, POST, DELETE')
        sendJson(res, 405, { error: 'method not allowed' })
      },
    },
    {
      path: `${ROUTE_BASE}/paired`,
      handle: async (req, res) => {
        if (!sameOrigin(req)) { sendJson(res, 403, { error: 'cross-origin request rejected' }); return }
        const context = source()
        if (context === undefined) { sendJson(res, 503, { error: '直连监听未启动' }); return }

        if (req.method === 'GET') {
          const devices = await context.service.list()
          sendJson(res, 200, {
            devices: devices.map(device => ({
              id: device.id,
              name: device.name,
              account: device.account,
              createdAt: device.createdAt,
              lastSeenAt: device.lastSeenAt,
            })),
          })
          return
        }

        if (req.method === 'POST') {
          let body: Record<string, unknown>
          try { body = await readBody(req) } catch (error) {
            sendJson(res, 400, { error: error instanceof Error ? error.message : 'bad request' })
            return
          }
          if (body.action === 'revoke-all') {
            const removed = await context.service.revokeAll()
            sendJson(res, 200, { removed })
            return
          }
          if (body.action === 'revoke' && typeof body.id === 'string') {
            const removed = await context.service.revoke(body.id)
            sendJson(res, removed ? 200 : 404, { removed })
            return
          }
          sendJson(res, 400, { error: 'unknown action' })
          return
        }

        res.setHeader('allow', 'GET, POST')
        sendJson(res, 405, { error: 'method not allowed' })
      },
    },
  ]
}