import { describe, expect, it } from 'vitest'
import { parsePairingPayload } from '../src/lib/pairing'

const KEY = 'k'.repeat(43)

function payload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1,
    kind: 'dshremote-pair',
    host: '192.168.1.10',
    port: 18888,
    account: 'ln',
    key: KEY,
    ...overrides,
  })
}

describe('pairing payload', () => {
  it('accepts the LAN and reverse-proxy forms', async () => {
    expect(parsePairingPayload(payload())).toEqual({
      host: '192.168.1.10', port: 18888, account: 'ln', key: KEY,
    })
    expect(parsePairingPayload(payload({ url: 'wss://dsh.example.com/direct' }))?.url)
      .toBe('wss://dsh.example.com/direct')
  })

  it('rejects anything that is not our payload, field by field', async () => {
    const rejected = [
      'not json at all',
      JSON.stringify({ v: 2, kind: 'dshremote-pair', host: 'h', port: 1, account: 'a', key: KEY }),
      payload({ kind: 'something-else' }),
      payload({ host: '' }),
      payload({ host: 'host with space' }),
      payload({ host: 'https://example.com' }),
      payload({ port: 0 }),
      payload({ port: 70000 }),
      payload({ port: '18888' }),
      payload({ account: '' }),
      payload({ key: '' }),
      payload({ key: 'short' }),
      payload({ url: 'http://user:pass@example.com/direct' }),
      payload({ url: 'ftp://example.com' }),
      payload({ url: 'wss://example.com/#fragment' }),
    ]
    for (const text of rejected) {
      expect(parsePairingPayload(text), text.slice(0, 60)).toBeUndefined()
    }
  })
})