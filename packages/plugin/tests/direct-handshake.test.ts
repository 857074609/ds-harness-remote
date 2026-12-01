import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PROTOCOL_VERSION,
  createControlFrame,
  decodeControlFrame,
  encodeControlFrame,
  type ControlFrame,
} from '@dsh-remote/protocol'
import {
  NoiseXxPskSession,
  createDirectNoisePrologue,
  derivePsk,
  fromBase64Url,
  toBase64Url,
} from '@dsh-remote/crypto'
import { HostDirectServer } from '../src/host-server.js'
import { LocalCredentialStore } from '../src/local-credentials.js'
import { IdentityStore } from '../src/identity-store.js'
import { ConnectionController } from '../src/connection-controller.js'
import { RpcRouter } from '../src/rpc-router.js'
import { SafeLogger } from '../src/logging.js'
import { PairingService } from '../src/pairing.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

const silentLogger = new SafeLogger({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }, 'error')

describe('direct-connect handshake', () => {
  it('completes a Noise XXpsk3 exchange and opens an authenticated channel', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-direct-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    const identityStore = new IdentityStore({ directory: join(dir, 'identity') })
    const hostIdentity = await identityStore.loadOrCreate('host-test')
    const credentials = new LocalCredentialStore({ directory: join(dir, 'direct') })
    await credentials.add('local', 'secret-password')

    const connections = new ConnectionController(identityStore, () => new RpcRouter(), silentLogger)
    const accepted: string[] = []
    const realAccept = connections.accept.bind(connections)
    connections.accept = async channel => {
      accepted.push(channel.peerDeviceId)
      return realAccept(channel)
    }

    const server = new HostDirectServer(
      { host: '127.0.0.1', port: 0 },
      hostIdentity,
      identityStore,
      credentials,
      connections,
      silentLogger,
    )
    await server.start()
    cleanups.push(() => server.stop())
    // start() binds asynchronously; wait for the listening callback to record
    // the bound port before dialling.
    for (let i = 0; i < 100 && server.listenAddress() === undefined; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }

    const listen = server.listenAddress()
    expect(listen).toBeDefined()

    const ws = new WebSocket(`ws://127.0.0.1:${listen!.port}/ws/v1/connect`)
    cleanups.push(() => ws.close())

    const received: ControlFrame[] = []
    const waiters: Array<(f: ControlFrame) => void> = []
    ws.on('message', raw => {
      const frame = decodeControlFrame(String(raw))
      const waiter = waiters.shift()
      if (waiter !== undefined) waiter(frame)
      else received.push(frame)
    })
    const nextFrame = (): Promise<ControlFrame> => {
      const queued = received.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      return new Promise(resolve => waiters.push(resolve))
    }

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })

    const send = (type: Parameters<typeof createControlFrame>[0], payload: unknown): void => {
      ws.send(encodeControlFrame(createControlFrame(type, payload)))
    }

    const clientDeviceId = 'client-test-device'
    send('hello', {
      role: 'client',
      deviceId: clientDeviceId,
      account: 'local',
      password: 'secret-password',
      protocols: [PROTOCOL_VERSION],
      capabilities: ['transport.relay'],
    })
    const ack = await nextFrame()
    expect(ack.type).toBe('hello.ack')
    const connectionId = (ack.payload as { connectionSessionId: string }).connectionSessionId
    const hostDeviceId = (ack.payload as { hostDeviceId: string }).hostDeviceId
    expect(hostDeviceId).toBe(hostIdentity.publicKey)

    send('connect.request', { hostDeviceId, preferredTransports: ['relay'] })
    expect((await nextFrame()).type).toBe('connect.accepted')

    // XXpsk3: initiator sends step 1, responder replies step 2, initiator
    // sends step 3 and only then is its session complete.
    const noise = new NoiseXxPskSession({
      role: 'initiator',
      localPrivateKey: hostIdentity.privateKey,
      localPublicKey: hostIdentity.publicKey,
      psk: derivePsk('secret-password', 'local'),
      prologue: createDirectNoisePrologue('local', connectionId),
    })
    cleanups.push(() => noise.destroy())

    send('secure.handshake', {
      connectionId,
      targetDeviceId: hostDeviceId,
      step: 1,
      data: toBase64Url(noise.writeHandshake()),
    })

    const reply = await nextFrame()
    expect(reply.type).toBe('secure.handshake')
    expect((reply.payload as { step: number }).step).toBe(2)
    noise.readHandshake(fromBase64Url((reply.payload as { data: string }).data))
    expect(noise.complete).toBe(false)

    send('secure.handshake', {
      connectionId,
      targetDeviceId: hostDeviceId,
      step: 3,
      data: toBase64Url(noise.writeHandshake()),
    })
    expect(noise.complete).toBe(true)

    await new Promise(resolve => setTimeout(resolve, 150))
    expect(accepted).toEqual([clientDeviceId])
  }, 20000)
})

describe('direct-connect pairing', () => {
  it('authenticates a hello that carries a QR pairing key instead of a password', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-direct-pair-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    const identityStore = new IdentityStore({ directory: join(dir, 'identity') })
    const hostIdentity = await identityStore.loadOrCreate('host-test')
    // No LocalCredentialStore account is registered: the only way in is the
    // pairing key, which proves the pairing branch stands on its own.
    const credentials = new LocalCredentialStore({ directory: join(dir, 'direct') })
    const pairing = new PairingService({ directory: join(dir, 'direct') })

    const connections = new ConnectionController(identityStore, () => new RpcRouter(), silentLogger)
    const accepted: string[] = []
    const realAccept = connections.accept.bind(connections)
    connections.accept = async channel => {
      accepted.push(channel.peerDeviceId)
      return realAccept(channel)
    }

    const server = new HostDirectServer(
      { host: '127.0.0.1', port: 0 },
      hostIdentity,
      identityStore,
      credentials,
      connections,
      silentLogger,
      () => [],
      undefined,
      undefined,
      pairing,
    )
    await server.start()
    cleanups.push(() => server.stop())
    for (let i = 0; i < 100 && server.listenAddress() === undefined; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }

    const offer = pairing.mint('ln')

    const ws = new WebSocket(`ws://127.0.0.1:${server.listenAddress()!.port}/ws/v1/connect`)
    cleanups.push(() => ws.close())

    const received: ControlFrame[] = []
    const waiters: Array<(f: ControlFrame) => void> = []
    ws.on('message', raw => {
      const frame = decodeControlFrame(String(raw))
      const waiter = waiters.shift()
      if (waiter !== undefined) waiter(frame)
      else received.push(frame)
    })
    const nextFrame = (): Promise<ControlFrame> => {
      const queued = received.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      return new Promise(resolve => waiters.push(resolve))
    }
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })
    const send = (type: Parameters<typeof createControlFrame>[0], payload: unknown): void => {
      ws.send(encodeControlFrame(createControlFrame(type, payload)))
    }

    const clientDeviceId = 'paired-phone'
    send('hello', {
      role: 'client',
      deviceId: clientDeviceId,
      account: offer.account,
      // No password at all: the pairing key is the credential.
      pairingKey: offer.key,
      protocols: [PROTOCOL_VERSION],
      capabilities: ['transport.relay'],
    })

    const ack = await nextFrame()
    expect(ack.type).toBe('hello.ack')
    // The offer was consumed by this handshake.
    expect(pairing.pending()).toBeUndefined()
    expect(await pairing.list()).toHaveLength(1)

    const connectionId = (ack.payload as { connectionSessionId: string }).connectionSessionId
    const hostDeviceId = (ack.payload as { hostDeviceId: string }).hostDeviceId

    send('connect.request', { hostDeviceId, preferredTransports: ['relay'] })
    expect((await nextFrame()).type).toBe('connect.accepted')

    const noise = new NoiseXxPskSession({
      role: 'initiator',
      localPrivateKey: hostIdentity.privateKey,
      localPublicKey: hostIdentity.publicKey,
      // Both sides derive the PSK from the pairing key, not the password.
      psk: derivePsk(offer.key, offer.account),
      prologue: createDirectNoisePrologue(offer.account, connectionId),
    })
    cleanups.push(() => noise.destroy())

    send('secure.handshake', {
      connectionId, targetDeviceId: hostDeviceId, step: 1, data: toBase64Url(noise.writeHandshake()),
    })
    const reply = await nextFrame()
    expect((reply.payload as { step: number }).step).toBe(2)
    noise.readHandshake(fromBase64Url((reply.payload as { data: string }).data))
    send('secure.handshake', {
      connectionId, targetDeviceId: hostDeviceId, step: 3, data: toBase64Url(noise.writeHandshake()),
    })
    expect(noise.complete).toBe(true)

    await new Promise(resolve => setTimeout(resolve, 150))
    expect(accepted).toEqual([clientDeviceId])
  }, 20000)

  it('rejects an unknown pairing key without falling back to the password branch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-direct-badpair-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    const identityStore = new IdentityStore({ directory: join(dir, 'identity') })
    const hostIdentity = await identityStore.loadOrCreate('host-test')
    const credentials = new LocalCredentialStore({ directory: join(dir, 'direct') })
    const pairing = new PairingService({ directory: join(dir, 'direct') })

    const connections = new ConnectionController(identityStore, () => new RpcRouter(), silentLogger)
    const server = new HostDirectServer(
      { host: '127.0.0.1', port: 0 },
      hostIdentity, identityStore, credentials, connections, silentLogger,
      () => [], undefined, undefined, pairing,
    )
    await server.start()
    cleanups.push(() => server.stop())
    for (let i = 0; i < 100 && server.listenAddress() === undefined; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }

    const ws = new WebSocket(`ws://127.0.0.1:${server.listenAddress()!.port}/ws/v1/connect`)
    cleanups.push(() => ws.close())
    const frames: ControlFrame[] = []
    ws.on('message', raw => frames.push(decodeControlFrame(String(raw))))
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })

    ws.send(encodeControlFrame(createControlFrame('hello', {
      role: 'client',
      deviceId: 'intruder',
      account: 'ln',
      pairingKey: 'x'.repeat(43),
      protocols: [PROTOCOL_VERSION],
      capabilities: ['transport.relay'],
    })))

    await new Promise(resolve => setTimeout(resolve, 400))
    expect(frames.map(frame => frame.type)).not.toContain('hello.ack')
    expect(frames.find(frame => frame.type === 'error')).toBeDefined()
  }, 20000)
})
