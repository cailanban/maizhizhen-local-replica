// 麦智诊 Service Worker —— 沿用原项目策略：**网络优先，缓存只做离线兜底**。
//
// 不做缓存优先、不做后台异步更新、不做"新版本通知"：
// 这些机制一旦和"每次构建换文件名"配合不当，就会出现
// 「旧首页引用已被替换掉的旧 chunk → 404 → 页面反复刷新 / 点菜单闪回上一页」。
// 现在的策略很直白：只要能连上服务器，就一定用服务器返回的最新文件。
const SHELL = 'mz-shell-v5'
const ASSET = 'mz-asset-v5'
const ASSET_RE = /\.(?:js|css|png|jpe?g|svg|webp|gif|woff2?|ttf|ico|webmanifest)$/

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k !== SHELL && k !== ASSET) await caches.delete(k)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/static/')) return

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL)
      try {
        const net = await fetch(req)
        if (net && net.ok) {
          try { await cache.put('/index.html', net.clone()) } catch {}
        }
        return net
      } catch {
        // 服务不可用时**不返回缓存首页**：那会让浏览器拿旧首页去要已被替换的旧
        // chunk，一路 404。直接给离线说明，用户重新启动服务后刷新即可。
        return new Response(
          '<!doctype html><meta charset="utf-8"><title>服务未启动</title>' +
          '<body style="font-family:system-ui;padding:48px;line-height:1.8">' +
          '<h3>麦智诊服务当前没有响应</h3><p>请先运行 start.bat 启动服务，再刷新本页。</p>' +
          '<button onclick="location.reload()">重新加载</button></body>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
        )
      }
    })())
    return
  }

  if (ASSET_RE.test(url.pathname)) {
    e.respondWith((async () => {
      const cache = await caches.open(ASSET)
      try {
        // 网络优先：连得上就一定用服务器的最新文件
        const net = await fetch(req, { cache: 'no-store' })
        if (net && net.ok) {
          try { await cache.put(req, net.clone()) } catch {}
        }
        return net
      } catch {
        return (await cache.match(req)) || Response.error()
      }
    })())
  }
})
