import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { PairingService } from '../src/pairing.js'
import { createPairingRoutes } from '../src/pairing-route.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

interface Recorded {
  status: number
  body: string
  headers: Record<string, string>
}

/** Minimal ServerResponse stand-in: the handlers only write JSON. */
function createResponse(): { res: ServerResponse; recorded: Recorded } {
  const recorded: Recorded = { status: 0, body: '', headers: {} }
  const res = {
    setHeader: (name: string, value: string) => { recorded.headers[name.toLowerCase()] = value },
    writeHead: (status: number, headers: Record<string, string>) => {
      recorded.status = status
      for (const [name, value] of Object.entries(headers)) recorded.headers[name.toLowerCase()] = value
      return res
    },
    end: (body?: string) => { recorded.body = body ?? '' },
  } as unknown as ServerResponse
  return { res, recorded }
}

function createRequest(method: string, headers: Record<string, string> = {}): IncomingMessage {
  return { method, headers } as unknown as IncomingMessage
}

async function makeRoutes() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pair-route-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const service = new PairingService({ directory: dir })
  const routes = createPairingRoutes(() => ({
    service,
    dial: { host: '192.168.1.10', port: 18888 },
    account: 'ln',
  }))
  const route = (path: string) => routes.find(item => item.path === path)!
  return { service, service2: route('/ds-harness-remote/pairing'), paired: route('/ds-harness-remote/paired') }
}

describe('pairing routes', () => {
  it('mints a QR code, reports the pending offer and clears it on request', async () => {
    const { service2 } = await makeRoutes()

    const minted = createResponse()
    await service2.handle(createRequest('POST') as never, minted.res)
    expect(minted.recorded.status).toBe(200)
    const offer = JSON.parse(minted.recorded.body).offer
    expect(offer.svg).toContain('<svg')
    expect(JSON.parse(offer.payload).account).toBe('ln')

    const read = createResponse()
    await service2.handle(createRequest('GET') as never, read.res)
    expect(JSON.parse(read.recorded.body).offer.payload).toBe(offer.payload)

    const cleared = createResponse()
    await service2.handle(createRequest('DELETE') as never, cleared.res)
    const after = createResponse()
    await service2.handle(createRequest('GET') as never, after.res)
    expect(JSON.parse(after.recorded.body).offer).toBeNull()
  }, 15000)

  it('refuses to mint without a configured account', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-pair-noacct-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const routes = createPairingRoutes(() => ({
      service: new PairingService({ directory: dir }),
      dial: { host: '10.0.0.2', port: 18888 },
      account: undefined,
    }))
    const response = createResponse()
    await routes[0].handle(createRequest('POST') as never, response.res)
    expect(response.recorded.status).toBe(409)
  }, 15000)

  it('rejects a cross-origin mint and lists paired devices for revocation', async () => {
    const { service, service2, paired } = await makeRoutes()

    // A page on another origin must not be able to mint a pairing key.
    const crossOrigin = createResponse()
    await service2.handle(createRequest('POST', {
      origin: 'https://evil.example', host: '192.168.1.10:3080',
    }) as never, crossOrigin.res)
    expect(crossOrigin.recorded.status).toBe(403)
    expect(service.pending()).toBeUndefined()

    // Same-origin is allowed through.
    const sameOrigin = createResponse()
    await service2.handle(createRequest('POST', {
      origin: 'http://192.168.1.10:3080', host: '192.168.1.10:3080',
    }) as never, sameOrigin.res)
    expect(sameOrigin.recorded.status).toBe(200)

    const offer = service.pending()!
    const claimed = await service.authenticate(offer.key)
    expect(claimed).toBeDefined()

    const list = createResponse()
    await paired.handle(createRequest('GET') as never, list.res)
    expect(JSON.parse(list.recorded.body).devices).toHaveLength(1)

    const revokeResponse = createResponse()
    const revokeRequest = createRequest('POST') as IncomingMessage & { [Symbol.asyncIterator]?: unknown }
    // The handler reads a JSON body from the stream; feed it one chunk.
    Object.assign(revokeRequest, {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ action: 'revoke', id: claimed!.device.id }))
      },
    })
    await paired.handle(revokeRequest as never, revokeResponse.res)
    expect(revokeResponse.recorded.status).toBe(200)
    expect(await service.list()).toHaveLength(0)
  }, 15000)
})