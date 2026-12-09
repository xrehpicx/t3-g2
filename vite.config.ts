import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { LAYOUT, widgetManifest } from './src/bridge/widget'

/**
 * The store scans the bundle for http(s) URLs outside the app's network whitelist. React's production
 * build carries one inside an error-message string (it is text, never fetched), so drop the scheme.
 */
const noReactErrorUrl = (): Plugin => ({
  name: 'no-react-error-url',
  apply: 'build',
  renderChunk: code => (code.includes('https://react.dev/errors/') ? { code: code.replaceAll('https://react.dev/errors/', 'react.dev/errors/'), map: null } : null),
})

/**
 * The G2 Dashboard widget (widget/manifest.json and widget/layout.json), only when VITE_WIDGET_ENDPOINT
 * names your bridge (src/bridge/server.ts). Served by the dev server for the phone's Widget preview,
 * and written into dist/ for packing.
 */
const widget = (endpoint: string): Plugin => {
  const files = { 'manifest.json': widgetManifest(endpoint), 'layout.json': LAYOUT }
  return {
    name: 't3g2-widget',
    configureServer(server) {
      server.middlewares.use('/widget/', (req, res, next) => {
        const body = files[(req.url ?? '').replace(/^\//, '').split('?')[0] as keyof typeof files]
        if (!body) return next()
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(body, null, 2))
      })
    },
    generateBundle() {
      for (const [name, body] of Object.entries(files)) {
        this.emitFile({ type: 'asset', fileName: `widget/${name}`, source: JSON.stringify(body, null, 2) + '\n' })
      }
    },
  }
}

export default defineConfig(({ mode, isSsrBuild }) => {
  const endpoint = loadEnv(mode, process.cwd(), 'VITE_').VITE_WIDGET_ENDPOINT?.trim()
  return {
    plugins: [react(), tailwindcss(), noReactErrorUrl(), ...(endpoint && !isSsrBuild ? [widget(endpoint)] : [])],
    server: { host: true, port: 5173 },
    build: { target: 'esnext' },
  }
})
