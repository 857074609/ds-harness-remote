/**
 * QR pairing payload parsing.
 *
 * The Host renders a QR code from `PairingService.payload()`:
 *
 * ```json
 * { "v": 1, "kind": "dshremote-pair", "host": "192.168.1.10", "port": 18888,
 *   "account": "ln", "key": "<base64url 32 bytes>", "url": "wss://…" }
 * ```
 *
 * Everything here is untrusted input from a camera, so each field is validated
 * and anything unexpected drops the whole payload instead of guessing. `url` is
 * only honoured when it is a plain `ws(s)://` origin/path without credentials.
 */

export interface PairingPayload {
  host: string
  port: number
  account: string
  /** One-time-then-per-device pairing key. Never the account password. */
  key: string
  /** Dial URL for a reverse-proxied Host. */
  url?: string
}

const MIN_KEY_LENGTH = 32
const MAX_KEY_LENGTH = 512
const MAX_ACCOUNT_LENGTH = 254

function asPort(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  return value >= 1 && value <= 65535 ? value : undefined
}

function asHost(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const host = value.trim()
  if (host === '' || host.length > 253) return undefined
  // A host carries no scheme or path; those belong to `url`.
  if (/[\s/]/.test(host)) return undefined
  return host
}

function asDialUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!/^wss?:\/\/[^\s]+$/i.test(text)) return undefined
  try {
    const parsed = new URL(text)
    if (parsed.username !== '' || parsed.password !== '') return undefined
    if (parsed.hash !== '') return undefined
    return text
  } catch {
    return undefined
  }
}

/** Parse the scanned text. Returns `undefined` for anything that is not ours. */
export function parsePairingPayload(text: string): PairingPayload | undefined {
  let value: unknown
  try {
    value = JSON.parse(text.trim())
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.v !== 1 || record.kind !== 'dshremote-pair') return undefined

  const host = asHost(record.host)
  const port = asPort(record.port)
  const account = typeof record.account === 'string' ? record.account.trim() : ''
  const key = typeof record.key === 'string' ? record.key : ''
  if (host === undefined || port === undefined) return undefined
  if (account === '' || account.length > MAX_ACCOUNT_LENGTH) return undefined
  if (key.length < MIN_KEY_LENGTH || key.length > MAX_KEY_LENGTH) return undefined

  // A `url` that is present but unusable means the payload is corrupt or was
  // not minted by the Host: reject it instead of silently falling back to the
  // LAN form, which would dial a different address than the QR advertised.
  if (record.url !== undefined && asDialUrl(record.url) === undefined) return undefined
  const url = asDialUrl(record.url)
  return url === undefined ? { host, port, account, key } : { host, port, account, key, url }
}