import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PairingService, preferredLanAddress } from '../src/pairing.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

async function makeService(options: { ttlMs?: number; now?: () => number } = {}): Promise<{ service: PairingService; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pairing-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return { service: new PairingService({ directory: dir, ...options }), dir }
}

describe('QR pairing', () => {
  it('claims an offer exactly once and then keeps the device paired', async () => {
    const { service } = await makeService()
    const offer = service.mint('ln')
    expect(service.pending()?.key).toBe(offer.key)

    const claimed = await service.authenticate(offer.key)
    expect(claimed?.account).toBe('ln')
    // Single use: the offer is gone, so the same QR cannot be replayed to
    // register a second phone.
    expect(service.pending()).toBeUndefined()

    // The key survives as a per-device credential, so the phone reconnects
    // without pairing again.
    const again = await service.authenticate(offer.key)
    expect(again?.account).toBe('ln')
    expect(await service.list()).toHaveLength(1)
  }, 15000)

  it('rejects unknown keys, revoked devices and expired offers', async () => {
    let clock = 1_000
    const { service } = await makeService({ ttlMs: 60_000, now: () => clock })

    expect(await service.authenticate('not-a-real-key')).toBeUndefined()

    const expired = service.mint('ln')
    clock += 60_001
    expect(service.pending()).toBeUndefined()
    expect(await service.authenticate(expired.key)).toBeUndefined()

    const live = service.mint('ln')
    const claimed = await service.authenticate(live.key)
    expect(claimed).toBeDefined()
    expect(await service.revoke(claimed!.device.id)).toBe(true)
    // A revoked key must stop working immediately.
    expect(await service.authenticate(live.key)).toBeUndefined()
    expect(await service.list()).toHaveLength(0)
  }, 15000)

  it('minting a new offer invalidates the previous one', async () => {
    const { service } = await makeService()
    const first = service.mint('ln')
    const second = service.mint('ln')
    expect(service.pending()?.key).toBe(second.key)
    expect(await service.authenticate(first.key)).toBeUndefined()
    expect(await service.authenticate(second.key)).toBeDefined()
  }, 15000)

  it('persists only key hashes, never the pairing key itself', async () => {
    const { service, dir } = await makeService()
    const offer = service.mint('ln')
    await service.authenticate(offer.key)

    const raw = await readFile(join(dir, 'paired.json'), 'utf8')
    expect(raw).not.toContain(offer.key)
    expect(JSON.parse(raw).devices[0].account).toBe('ln')
    const mode = (await stat(join(dir, 'paired.json'))).mode & 0o777
    expect(mode).toBe(0o600)
  }, 15000)

  it('carries every dial field into the QR payload', async () => {
    const { service } = await makeService()
    const offer = service.mint('ln')

    const lan = JSON.parse(service.payload(offer, { host: '192.168.1.10', port: 18888 }))
    expect(lan).toEqual({
      v: 1, kind: 'dshremote-pair', host: '192.168.1.10', port: 18888,
      account: 'ln', key: offer.key,
    })

    const proxied = JSON.parse(service.payload(offer, {
      host: 'dsh.example.com', port: 443, url: 'wss://dsh.example.com/direct',
    }))
    expect(proxied.url).toBe('wss://dsh.example.com/direct')
  }, 15000)

  it('advertises a private IPv4 rather than the wildcard bind', () => {
    const address = preferredLanAddress({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as never],
      eth0: [
        { address: 'fe80::1', family: 'IPv6', internal: false } as never,
        { address: '10.1.2.3', family: 'IPv4', internal: false } as never,
      ],
      docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false } as never],
    })
    expect(address).toBe('10.1.2.3')
  }, 15000)
})