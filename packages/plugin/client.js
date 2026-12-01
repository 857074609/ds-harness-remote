/**
 * ds-harness-remote — browser half.
 *
 * Contributes one settings section (`settings.section` id `ds-harness-remote`)
 * that shows the Host's direct-connect listener and lets the operator change
 * the account/password the phone signs in with. Values come from the Host
 * settings document through `configForms`, so a write here lands in the same
 * `cordis.patch.yml` entry the Host reads at startup and hot-applies.
 *
 * Hand-written ModuleLoader bundle: no build step, no dependency beyond the
 * `react` the shell already provides.
 */
window.__ModuleLoader__.load({
  id: 'ds-harness-remote',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { createElement: h, useState, useEffect } = React

    const NS = 'ds-harness-remote'

    const rowStyle = {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
      padding: '10px 0', borderBottom: '1px solid rgba(127,127,127,0.18)', fontSize: 14,
    }
    const labelStyle = { opacity: 0.72 }
    const fieldStyle = {
      width: '100%', padding: '9px 11px', borderRadius: 8, boxSizing: 'border-box',
      border: '1px solid rgba(127,127,127,0.35)', background: 'transparent',
      color: 'inherit', fontSize: 14, outline: 'none',
    }
    const buttonStyle = {
      padding: '9px 18px', borderRadius: 8, border: 'none', background: '#3b82f6',
      color: '#fff', fontSize: 14, cursor: 'pointer',
    }

    function RemoteSection({ ctx, embedded }) {
      const form = React.useMemo(() => ctx.configForms.get(NS), [ctx])
      const [snap, setSnap] = useState(() => form.getSnapshot())
      useEffect(() => form.subscribe(() => setSnap(form.getSnapshot())), [form])

      const value = snap.value || {}
      const listen = value.listen || {}
      const [account, setAccount] = useState('')
      const [password, setPassword] = useState('')
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')

      useEffect(() => {
        if (typeof value.directAccount === 'string' && value.directAccount !== '') setAccount(value.directAccount)
      }, [value.directAccount])

      const save = async () => {
        if (busy) return
        setBusy(true)
        setNote('')
        try {
          const trimmed = account.trim()
          let ok = true
          let changed = false
          if (trimmed !== '' && trimmed !== value.directAccount) {
            ok = (await form.set('directAccount', trimmed)) && ok
            changed = true
          }
          if (password !== '') {
            ok = (await form.set('directPassword', password)) && ok
            changed = true
          }
          if (!changed) setNote('没有改动。')
          else if (!ok) setNote('保存失败，请重试。')
          else {
            setPassword('')
            setNote('已保存。手机端请用新账号重新登录。')
          }
        } catch (error) {
          setNote('保存失败：' + (error && error.message ? error.message : String(error)))
        } finally {
          setBusy(false)
        }
      }

      const status = snap.status === 'loading' ? '读取中…' : snap.status === 'ready' ? '' : '设置不可用'
      return h('div', { style: { maxWidth: 640, padding: embedded ? 0 : '8px 0 24px' } },
        embedded ? null : h('h2', { style: { fontSize: 18, margin: '0 0 4px' } }, '远程访问'),
        h('p', { style: { margin: embedded ? '0 0 14px' : '0 0 18px', opacity: 0.62, fontSize: 13, lineHeight: 1.5 } },
          '手机端用下面的地址和账号登录 DSH Remote。修改账号或密码后，手机端需要重新登录。'),
        h('div', { style: rowStyle }, h('span', { style: labelStyle }, '监听地址'),
          h('span', null, (listen.host || '0.0.0.0') + ':' + (listen.port || 18888))),
        h('div', { style: rowStyle }, h('span', { style: labelStyle }, '当前账号'),
          h('span', null, value.directAccount || '未设置')),
        h('div', { style: rowStyle }, h('span', { style: labelStyle }, '密码'),
          h('span', null, '留空表示不修改')),
        h('div', { style: rowStyle }, h('span', { style: labelStyle }, '设备名'),
          h('span', null, value.deviceName || '默认')),
        h('div', { style: { marginTop: 22, display: 'grid', gap: 8 } },
          h('label', { style: { fontSize: 13, opacity: 0.75 } }, '账号'),
          h('input', {
            style: fieldStyle, value: account, placeholder: '例如 ln',
            onChange: event => setAccount(event.target.value),
          }),
          h('label', { style: { fontSize: 13, opacity: 0.75, marginTop: 8 } }, '新密码（留空表示不修改）'),
          h('input', {
            style: fieldStyle, type: 'password', value: password, placeholder: '输入新密码',
            onChange: event => setPassword(event.target.value),
          }),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 } },
            h('button', { style: buttonStyle, onClick: save, disabled: busy }, busy ? '保存中…' : '保存'),
            note ? h('span', { style: { fontSize: 13, opacity: 0.75 } }, note) : null,
            status ? h('span', { style: { fontSize: 13, opacity: 0.5 } }, status) : null,
          ),
        ),
        h(PairingBlock, null),
      )
    }



    // ── QR pairing ──────────────────────────────────────────────────────────
    // The Host mints a one-time pairing key and renders it as a QR code. A
    // phone that scans it connects without ever learning the account password.
    // Both endpoints live in this plugin (package `pairing-route.ts`).
    // Registered on the Host web server root. A reverse proxy that mounts the
    // shell under a prefix strips it before the Host sees the request, so keep
    // a document-relative fallback and switch to it the first time the
    // root-absolute path answers 404.
    const PAIRING_PATH = 'ds-harness-remote/pairing'
    const PAIRED_PATH = 'ds-harness-remote/paired'
    let useDocumentRelative = false
    const endpoint = path => useDocumentRelative
      ? new URL(path, document.baseURI).href
      : '/' + path
    const notePath = response => {
      if (response.status === 404 && !useDocumentRelative) useDocumentRelative = true
      return response
    }

    const cardStyle = {
      marginTop: 22, padding: '16px 18px', borderRadius: 12,
      border: '1px solid rgba(127,127,127,0.25)', background: 'rgba(127,127,127,0.06)',
    }
    const smallButton = {
      padding: '7px 14px', borderRadius: 8, border: '1px solid rgba(127,127,127,0.4)',
      background: 'transparent', color: 'inherit', fontSize: 13, cursor: 'pointer',
    }

    function formatSeconds(ms) {
      const total = Math.max(0, Math.ceil(ms / 1000))
      const minutes = Math.floor(total / 60)
      const seconds = String(total % 60).padStart(2, '0')
      return minutes + ':' + seconds
    }

    function PairingBlock() {
      const [offer, setOffer] = useState(null)
      const [devices, setDevices] = useState([])
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')
      const [tick, setTick] = useState(Date.now())

      const readJson = async (response) => {
        const text = await response.text()
        try { return text === '' ? {} : JSON.parse(text) }
        catch { return { error: text.slice(0, 200) } }
      }

      const loadDevices = async () => {
        try {
          const response = notePath(await fetch(endpoint(PAIRED_PATH), { credentials: 'same-origin' }))
          const body = await readJson(response)
          setDevices(Array.isArray(body.devices) ? body.devices : [])
        } catch { /* the panel keeps showing the last known list */ }
      }

      const loadOffer = async () => {
        try {
          const response = notePath(await fetch(endpoint(PAIRING_PATH), { credentials: 'same-origin' }))
          const body = await readJson(response)
          setOffer(body.offer || null)
        } catch { /* offline panel: keep whatever is rendered */ }
      }

      useEffect(() => { void loadDevices(); void loadOffer() }, [])
      useEffect(() => {
        const timer = setInterval(() => setTick(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [])

      // A fresh code replaces the previous one, so stop showing an expired QR.
      useEffect(() => {
        if (offer && offer.expiresAt <= tick) setOffer(null)
      }, [tick, offer])

      const mint = async () => {
        if (busy) return
        setBusy(true)
        setNote('')
        try {
          const response = notePath(await fetch(endpoint(PAIRING_PATH), { method: 'POST', credentials: 'same-origin' }))
          const body = await readJson(response)
          if (!response.ok) {
            setNote(body.error || '生成失败。')
            return
          }
          setOffer(body.offer || null)
          setNote('用手机扫描二维码完成配对。')
          await loadDevices()
        } catch (error) {
          setNote('生成失败：' + (error && error.message ? error.message : String(error)))
        } finally {
          setBusy(false)
        }
      }

      const cancel = async () => {
        setBusy(true)
        try {
          await fetch(endpoint(PAIRING_PATH), { method: 'DELETE', credentials: 'same-origin' })
          setOffer(null)
          setNote('已作废当前二维码。')
        } finally {
          setBusy(false)
        }
      }

      const revoke = async (device) => {
        setBusy(true)
        try {
          await fetch(endpoint(PAIRED_PATH), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'revoke', id: device.id }),
          })
          await loadDevices()
          setNote('已解除「' + device.name + '」的配对。')
        } finally {
          setBusy(false)
        }
      }

      const revokeAll = async () => {
        setBusy(true)
        try {
          await fetch(endpoint(PAIRED_PATH), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'revoke-all' }),
          })
          await loadDevices()
          setNote('已解除全部已配对手机。')
        } finally {
          setBusy(false)
        }
      }

      const remaining = offer ? formatSeconds(offer.expiresAt - tick) : ''
      return h('div', { style: cardStyle },
        h('div', { style: { fontSize: 15, fontWeight: 600, marginBottom: 6 } }, '手机扫码配对'),
        h('p', { style: { margin: '0 0 12px', opacity: 0.62, fontSize: 13, lineHeight: 1.5 } },
          '生成二维码后用手机「DSH Remote」扫码即可连接，无需手动输入账号密码。二维码只在有效期内可用，且只能被一台手机领取。'),
        offer
          ? h('div', { style: { display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' } },
              h('div', {
                style: {
                  background: '#fff', padding: 10, borderRadius: 10, lineHeight: 0,
                  width: 280, height: 280, boxSizing: 'border-box',
                },
                // The Host renders the SVG; this panel never builds a QR itself.
                dangerouslySetInnerHTML: { __html: offer.svg },
              }),
              h('div', { style: { fontSize: 13, display: 'grid', gap: 10, minWidth: 190 } },
                h('div', null, '剩余有效期 ', h('strong', null, remaining)),
                h('div', { style: { opacity: 0.7, lineHeight: 1.5 } },
                  '手机打开登录页，点「扫码配对」。同一时间只有这一个二维码处于可用状态。'),
                h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                  h('button', { style: smallButton, onClick: mint, disabled: busy }, '重新生成'),
                  h('button', { style: smallButton, onClick: cancel, disabled: busy }, '作废'),
                ),
              ),
            )
          : h('button', { style: buttonStyle, onClick: mint, disabled: busy }, busy ? '处理中…' : '生成配对二维码'),
        note ? h('div', { style: { fontSize: 13, opacity: 0.75, marginTop: 10 } }, note) : null,
        h('div', { style: { marginTop: 18, fontSize: 13 } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
            h('span', { style: { fontWeight: 600 } }, '已配对手机（' + devices.length + '）'),
            devices.length > 0
              ? h('button', { style: smallButton, onClick: revokeAll, disabled: busy }, '全部解除')
              : null,
          ),
          devices.length === 0
            ? h('div', { style: { opacity: 0.6 } }, '还没有手机完成配对。')
            : h('div', { style: { display: 'grid', gap: 6 } },
                devices.map(device => h('div', {
                  key: device.id,
                  style: {
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
                    padding: '7px 10px', borderRadius: 8, background: 'rgba(127,127,127,0.10)',
                  },
                },
                  h('span', null, device.name + ' · ' + device.account),
                  h('button', { style: smallButton, onClick: () => revoke(device), disabled: busy }, '解除'),
                )),
              ),
        ),
      )
    }

    const monitorIcon = h('svg', {
      width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
    },
      h('rect', { x: 2, y: 3, width: 20, height: 14, rx: 2 }),
      h('path', { d: 'M8 21h8M12 17v4' }),
    )

    /** Sidebar foot entry beside Settings; opens the Remote panel. */
    function RemoteFooterAction({ wide, ctx }) {
      const [open, setOpen] = useState(false)
      return h(React.Fragment, null,
        h('button', {
          type: 'button',
          title: '远程访问',
          onClick: () => setOpen(true),
          style: {
            display: 'flex', alignItems: 'center', gap: 8, width: '100%',
            padding: wide ? '7px 10px' : '7px 0', justifyContent: wide ? 'flex-start' : 'center',
            border: 'none', borderRadius: 8, background: 'transparent',
            color: 'inherit', cursor: 'pointer', fontSize: 14, opacity: 0.85,
          },
        },
          monitorIcon,
          wide ? h('span', null, '远程') : null,
        ),
        open ? h(RemoteOverlay, { ctx, onClose: () => setOpen(false) }) : null,
      )
    }

    function RemoteOverlay({ ctx, onClose }) {
      useEffect(() => {
        const onKey = event => { if (event.key === 'Escape') onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])
      return h('div', {
        onClick: onClose,
        style: {
          position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.55)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
        },
      },
        h('div', {
          onClick: event => event.stopPropagation(),
          style: {
            background: '#1b1b1f', color: '#eee', borderRadius: 14, padding: '20px 22px',
            width: 'min(560px, 100%)', maxHeight: '82vh', overflow: 'auto',
            boxShadow: '0 18px 50px rgba(0,0,0,0.45)',
          },
        },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
            h('h2', { style: { fontSize: 17, margin: 0 } }, '远程访问'),
            h('button', {
              type: 'button', onClick: onClose, title: '关闭',
              style: { border: 'none', background: 'transparent', color: 'inherit', fontSize: 22, lineHeight: 1, cursor: 'pointer' },
            }, '\u00d7'),
          ),
          h(RemoteSection, { ctx, embedded: true }),
        ),
      )
    }

    const inject = ['slots', 'configForms']

    function apply(ctx) {
      if (ctx.configForms === undefined) return
      // Settings page entry (also reachable from the sidebar foot).
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: NS,
        order: 42,
        label: () => '远程',
      }, props => h(RemoteSection, Object.assign({}, props, { ctx }))))
      // Sidebar foot entry beside Settings, as the shipped Remote plugin has.
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: NS,
        order: 40,
        label: () => '远程',
      }, props => h(RemoteFooterAction, Object.assign({}, props, { ctx }))))
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = NS
    return module.exports
  },
})
