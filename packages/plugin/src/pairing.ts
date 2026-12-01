import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir, networkInterfaces as osNetworkInterfaces } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

/** Where the phone should dial. `url` wins when the Host sits behind a reverse proxy. */
export interface PairingDial {
  host: string
  port: number
  url?: string
}

/** One unclaimed pairing offer. Lives in memory only: a restart voids it. */
export interface PairingOffer {
  /** One-time pairing secret. Only its hash is persisted, and only once claimed. */
  key: string
  account: string
  /** Label recorded on the Host when the offer is claimed. */
  name: string
  createdAt: number
  expiresAt: number
}

export interface PairedDevice {
  id: string
  name: string
  /** SHA-256 over the pairing key, base64url. The key itself is never stored. */
  keyHash: string
  account: string
  createdAt: number
  lastSeenAt?: number
}

const pairedStoreSchema = z.object({
  schemaVersion: z.literal(1),
  devices: z.array(z.object({
    id: z.string().min(1),
    name: z.string().max(120),
    keyHash: z.string().min(1),
    account: z.string().min(1).max(254),
    createdAt: z.number().int().nonnegative(),
    lastSeenAt: z.number().int().nonnegative().optional(),
  }).strict()),
}).strict()

export interface PairingServiceOptions {
  /** Overrides the credential directory (`<dshHome>/remote/direct`). */
  directory?: string
  env?: NodeJS.ProcessEnv
  homeDirectory?: string
  /** How long a minted offer stays claimable. Default 10 minutes. */
  ttlMs?: number
  /** Injectable clock, for tests. */
  now?: () => number
}

const DEFAULT_TTL_MS = 10 * 60 * 1000

function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('base64url')
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'base64url')
  const right = Buffer.from(b, 'base64url')
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * QR pairing for the serverless direct-connect Host.
 *
 * The operator shows a QR code in the Host settings panel; the phone scans it
 * and connects with the pairing key instead of the account password. Two
 * properties matter:
 *
 * - The key in the QR is **not** the password, so a screenshot of the code
 *   never discloses the Host password.
 * - An offer is claimable only inside its TTL and only once. After the first
 *   successful claim the key becomes a per-device credential, so the phone
 *   reconnects without re-pairing, and the operator can revoke it by device.
 */
export class PairingService {
  private readonly directory: string
  private readonly ttlMs: number
  private readonly now: () => number
  private offer?: PairingOffer
  private devices?: PairedDevice[]

  constructor(options: PairingServiceOptions = {}) {
    const env = options.env ?? process.env
    const dshHome = env.DSH_HOME || join(options.homeDirectory ?? homedir(), '.dsh')
    this.directory = options.directory ?? join(dshHome, 'remote', 'direct')
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.now = options.now ?? Date.now
  }

  /** The currently claimable offer, if it has not expired yet. */
  pending(): PairingOffer | undefined {
    if (this.offer === undefined) return undefined
    if (this.offer.expiresAt <= this.now()) {
      this.offer = undefined
      return undefined
    }
    return this.offer
  }

  /**
   * Mint a fresh offer. Any previous unclaimed offer is replaced, so a QR that
   * was left on screen stops working the moment a new one is generated.
   */
  mint(account: string, name = 'Android'): PairingOffer {
    const now = this.now()
    const offer: PairingOffer = {
      key: randomBytes(32).toString('base64url'),
      account,
      name,
      createdAt: now,
      expiresAt: now + this.ttlMs,
    }
    this.offer = offer
    return offer
  }

  /** Drop the pending offer without claiming it. */
  clear(): void {
    this.offer = undefined
  }

  /**
   * Authenticate a hello that carries a pairing key.
   *
   * A key matching the pending offer is claimed (persisted as a device); a key
   * matching a stored device is accepted and its `lastSeenAt` refreshed.
   * @returns the paired account on success, `undefined` for an unknown or
   * expired key — the caller must fail closed.
   */
  async authenticate(key: string): Promise<{ account: string; device: PairedDevice } | undefined> {
    if (key.length === 0) return undefined
    const hash = hashKey(key)
    const devices = await this.load()
    const known = devices.find(device => sameHash(device.keyHash, hash))
    if (known !== undefined) {
      known.lastSeenAt = this.now()
      await this.save(devices)
      return { account: known.account, device: known }
    }

    const offer = this.pending()
    if (offer === undefined) return undefined
    if (!sameHash(hashKey(offer.key), hash)) return undefined
    const device: PairedDevice = {
      id: randomBytes(9).toString('base64url'),
      name: offer.name,
      keyHash: hash,
      account: offer.account,
      createdAt: this.now(),
      lastSeenAt: this.now(),
    }
    devices.push(device)
    await this.save(devices)
    // Single use: the offer is consumed by the claim that just succeeded.
    this.offer = undefined
    return { account: device.account, device }
  }

  async list(): Promise<PairedDevice[]> {
    return [...(await this.load())]
  }

  async revoke(id: string): Promise<boolean> {
    const devices = await this.load()
    const next = devices.filter(device => device.id !== id)
    if (next.length === devices.length) return false
    await this.save(next)
    return true
  }

  /** Revoke every paired device. */
  async revokeAll(): Promise<number> {
    const devices = await this.load()
    if (devices.length === 0) return 0
    await this.save([])
    return devices.length
  }

  /** The text a QR code carries. Kept short: the whole string must fit a QR. */
  payload(offer: PairingOffer, dial: PairingDial): string {
    return JSON.stringify({
      v: 1,
      kind: 'dshremote-pair',
      host: dial.host,
      port: dial.port,
      ...(dial.url === undefined ? {} : { url: dial.url }),
      account: offer.account,
      key: offer.key,
    })
  }

  private async load(): Promise<PairedDevice[]> {
    if (this.devices !== undefined) return this.devices
    const path = join(this.directory, 'paired.json')
    try {
      const raw = await readFile(path, 'utf8')
      this.devices = pairedStoreSchema.parse(JSON.parse(raw)).devices
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Fail closed on a corrupt store: silently treating it as empty would
        // let a partially-written file invalidate every existing pairing
        // without telling anyone.
        throw new Error('the paired-device store could not be parsed')
      }
      this.devices = []
    }
    return this.devices
  }

  private async save(devices: PairedDevice[]): Promise<void> {
    this.devices = devices
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await chmod(this.directory, 0o700)
    const path = join(this.directory, 'paired.json')
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, `${JSON.stringify({ schemaVersion: 1, devices }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmp, 0o600)
    await rename(tmp, path)
    await chmod(path, 0o600)
  }
}
/**
 * Best-effort LAN address a phone can dial. A Host bound to `0.0.0.0` cannot
 * advertise its wildcard bind in a QR code, and `127.0.0.1` is useless to a
 * phone, so pick the first private IPv4 of a real interface.
 */
export function preferredLanAddress(networkInterfaces = osNetworkInterfaces()): string | undefined {
  const candidates: string[] = []
  for (const addresses of Object.values(networkInterfaces)) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue
      candidates.push(address.address)
    }
  }
  const isPrivate = (ip: string): boolean =>
    ip.startsWith('10.') || ip.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  return candidates.find(isPrivate) ?? candidates[0]
}
