import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Same-origin relay for video.twimg.com. The CDN returns 403 when the
 * Referer is this app, which paints a black <video> in WKWebView.
 * Bytes are not written to disk. Production uses preview/api/tw-video.js.
 */
function twitterVideoProxy(): Plugin {
  return {
    name: 'twitter-video-proxy',
    configureServer(server) {
      server.middlewares.use('/tw-video', async (req, res) => {
        const target = new URL(req.url ?? '', 'http://localhost').searchParams.get('url')
        if (!target || !/^https:\/\/video\.twimg\.com\//.test(target)) {
          res.statusCode = 400
          res.end('invalid url')
          return
        }
        try {
          const upstream = await fetch(target, {
            headers: {
              'User-Agent': 'Mozilla/5.0',
              Referer: 'https://x.com/',
              ...(req.headers.range ? { Range: String(req.headers.range) } : {}),
            },
          })
          res.statusCode = upstream.status
          for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
            const value = upstream.headers.get(header)
            if (value) res.setHeader(header, value)
          }
          res.setHeader('cache-control', 'public, max-age=3600')
          if (!upstream.body) {
            res.end()
            return
          }
          const reader = upstream.body.getReader()
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            res.write(value)
          }
          res.end()
        } catch {
          res.statusCode = 502
          res.end('upstream failed')
        }
      })
    },
  }
}

/** PLA-39: dev-server twin of preview/api/ig-media.js (Vercel serves it in production). */
function instagramMediaApi(): Plugin {
  return {
    name: 'instagram-media-api',
    configureServer(server) {
      server.middlewares.use('/api/ig-media', async (req, res) => {
        const mod = await server.ssrLoadModule('/api/ig-media.js')
        const out: Response = await mod.default(new Request('http://localhost' + (req.url ?? '')))
        res.statusCode = out.status
        out.headers.forEach((v, k) => res.setHeader(k, v))
        res.end(await out.text())
      })
    },
  }
}

/** PLA-46: dev-server twin of preview/api/x-media.js (Vercel serves it in production). */
function xMediaApi(): Plugin {
  return {
    name: 'x-media-api',
    configureServer(server) {
      server.middlewares.use('/api/x-media', async (req, res) => {
        const mod = await server.ssrLoadModule('/api/x-media.js')
        const out: Response = await mod.default(new Request('http://localhost/api/x-media' + (req.url ?? '')))
        res.statusCode = out.status
        out.headers.forEach((v, k) => res.setHeader(k, v))
        res.end(await out.text())
      })
    },
  }
}


/** PLA-48: dev-server twin of preview/api/fb-media.js (Vercel serves it in production). */
function facebookMediaApi(): Plugin {
  return {
    name: 'facebook-media-api',
    configureServer(server) {
      server.middlewares.use('/api/fb-media', async (req, res) => {
        const mod = await server.ssrLoadModule('/api/fb-media.js')
        const out: Response = await mod.default(new Request('http://localhost/api/fb-media' + (req.url ?? '')))
        res.statusCode = out.status
        out.headers.forEach((v, k) => res.setHeader(k, v))
        res.end(await out.text())
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), twitterVideoProxy(), instagramMediaApi(), xMediaApi(), facebookMediaApi()],
  // Analytics (src/lib/analytics.ts): tell the client which Vercel environment
  // built it (previews never send events) and which commit it is.
  define: {
    'import.meta.env.VITE_VERCEL_ENV': JSON.stringify(process.env.VERCEL_ENV ?? ''),
    'import.meta.env.VITE_GIT_SHA': JSON.stringify((process.env.VERCEL_GIT_COMMIT_SHA ?? '').slice(0, 7)),
  },
  server: {
    host: true,
    port: 5174,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/tw-syndication': {
        target: 'https://cdn.syndication.twimg.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/tw-syndication/, ''),
      },
    },
  },
})
