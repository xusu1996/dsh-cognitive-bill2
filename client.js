window.__ModuleLoader__.load({
  id: 'dsh-cognitive-bill2',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const panelId = 'cognitive-bill2'
    const api = '/cognitive-bill2-api/v1'
    const actions = new Set(['list', 'sync', 'settings', 'source', 'edit', 'clear', 'savePNG', 'routes', 'probe', 'openSession'])
    const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'"
    const desktop = location.protocol === 'dsh-app:' && location.hostname === 'app' && window === window.top

    function PanelIcon() {
      return h('svg', { width: 18, height: 18, viewBox: '8 8 224 224', fill: 'none', stroke: 'currentColor', strokeWidth: 13, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { display: 'block', flexShrink: 0 } },
        h('path', { d: 'M120 66L78 24Q72 18 66 24L35 55Q29 61 35 67L65 97C78 110 84 121 84 140M84 140C84 109 94 92 113 73L151 35M190 82L175 97C162 110 156 121 156 140V204Q156 218 168 218Q182 218 182 195H156M84 140V203Q84 218 99 218H168M107 119L119 131L143 107M106 169H134' }),
        h('path', { d: 'M176 32C181 13 217 16 212 36C210 47 191 56 175 68H215', strokeWidth: 12 }))
    }

    async function call(method, params, signal) {
      const response = await fetch(api, {
        method: 'POST', cache: 'no-store', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', 'x-cb2-panel': '1' },
        body: JSON.stringify({ method, params })
      })
      const data = await response.json()
      if (!response.ok || data.error) throw new Error(data.error || '请检查本机插件是否启用。')
      return data.result
    }

    // File actions are reserved to the main window. Pass only PNG bytes and a
    // generated name. Never give a path back to the document.
    async function savePNG(bytes) {
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 33 || bytes.byteLength > 64 * 1024 * 1024) return 'error'
      const head = new Uint8Array(bytes, 0, 8)
      if (![137,80,78,71,13,10,26,10].every((n, i) => head[i] === n)) return 'error'
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
      try {
        const name = '认知账单2-' + new Date().toISOString().slice(0, 19).replace(/\D/g, '') + '.png'
        const result = await window.dshDesktop.fileActions.save({ url, name, mediaType: 'image/png', mode: 'saveAs' })
        return ['saved', 'cancelled'].includes(result?.status) ? result.status : 'error'
      } catch {
        return 'error'
      } finally {
        URL.revokeObjectURL(url)
      }
    }

    function Page({host}) {
      const frame = React.useRef(null)
      const [attempt, reload] = React.useReducer(i => i + 1, 0)
      const [html, setHtml] = React.useState('')
      const [error, setError] = React.useState('')
      React.useEffect(() => {
        if (!desktop) return
        const controller = new AbortController()
        const { signal } = controller
        let ready = false, loads = 0, saving = false
        const active = new Set()
        function fail(message) {
          if (signal.aborted) return
          controller.abort()
          setError(message)
          setHtml('')
        }
        // The frame has an opaque origin. Match its WindowProxy as well as its
        // origin, keep replies bound to this mount and invalidate on navigation.
        const onLoad = e => {
          if (e.target === frame.current && ++loads > 1) fail('已经离开账本，请重新打开。')
        }
        const onMessage = async event => {
          if (!ready || signal.aborted || event.origin !== 'null' ||
              !event.source || event.source !== frame.current?.contentWindow) return
          const { channel, id, method, params } = event.data || {}
          if (channel !== 'cb2' || !actions.has(method) ||
              !(Number.isSafeInteger(id) || (typeof id === 'string' && id.length > 0 && id.length <= 128)) ||
              active.has(id)) return
          const reply = { channel, id }
          active.add(id)
          try {
            if (method === 'openSession') {
              const source = await call('locate', {billId:params?.billId, entryId:params?.entryId}, signal)
              if (!source || signal.aborted || !host?.uiWorkspace?.openSession) throw Error('会话不可用，请核对工作区与原话。')
              host.uiWorkspace.openSession(source)
              reply.result = true
            } else if (method === 'savePNG') {
              if (saving) throw new Error('请先完成上一次保存。')
              saving = true
              try { reply.result = await savePNG(params?.bytes) } finally { saving = false }
            } else {
              reply.result = await call(method, params, signal)
            }
          } catch (err) {
            reply.error = err?.message || '操作未完成，请稍后重试。'
          } finally {
            active.delete(id)
          }
          if (!signal.aborted && event.source === frame.current?.contentWindow) {
            event.source.postMessage(reply, '*')
          }
        }
        window.addEventListener('message', onMessage)
        window.addEventListener('load', onLoad, true)
        setError('')
        call('panel', {}, signal).then(doc => {
          if (signal.aborted) return
          if (typeof doc !== 'string' || !/<head\b[^>]*>/i.test(doc)) return fail('本机界面文件不完整。')
          ready = true
          setHtml(doc.replace(/<head\b[^>]*>/i, head =>
            head + '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'))
        }).catch(err => fail('无法打开本机账本。' + (err?.message || '')))
        return () => {
          controller.abort()
          window.removeEventListener('message', onMessage)
          window.removeEventListener('load', onLoad, true)
        }
      }, [attempt])

      if (!desktop) return h('p', { style: { padding: 24 } }, '请在本机 DeepSeek Harness 桌面端打开认知账单2。')
      return h('div', { style: { display: 'flex', width: '100%', height: '100%', flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' } },
        html
          ? h('iframe', { ref: frame, key: attempt, title: '认知账单2', sandbox: 'allow-scripts', referrerPolicy: 'no-referrer', srcDoc: html, style: { display: 'block', width: '100%', height: '100%', flex: 1, border: 0, minWidth: 0, minHeight: 0 } })
          : h('div', { role: 'status', style: { margin: 'auto', textAlign: 'center', fontSize: 14, padding: 26 } },
              h('p', null, error || '正在打开认知账单2…'),
              error ? h('button', { type: 'button', onClick: reload }, '重新连接') : null))
    }

    return {
      inject: ['slots', 'uiWorkspace'],
      apply(ctx) {
        if (!desktop) return
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panelId, order: 21, label: '认知账单2'
        }, PanelIcon))
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panelId }, () => h(Page,{host:ctx})))
      }
    }
  }
})
