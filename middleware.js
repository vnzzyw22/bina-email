// Vercel Routing Middleware: protege todo o painel publicado com usuário e senha (HTTP Basic).
// Sem BINATEK_WEB_USER e BINATEK_WEB_PASSWORD configurados na Vercel, nada é servido.
export const config = { matcher: '/:path*' }

function same(a, b) {
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

export default function middleware(request) {
  // Somente o endpoint de máquina faz sua própria autenticação por código ou credencial revogável.
  if (new URL(request.url).pathname === '/api/agent') return
  const user = process.env.BINATEK_WEB_USER
  const password = process.env.BINATEK_WEB_PASSWORD
  if (!user || !password || password.length < 12) {
    return new Response('Acesso indisponível: configure BINATEK_WEB_USER e BINATEK_WEB_PASSWORD (12+ caracteres).', { status: 503 })
  }
  const header = request.headers.get('authorization') || ''
  let given = ''
  try { given = header.startsWith('Basic ') ? atob(header.slice(6)) : '' } catch {}
  if (same(given, user + ':' + password)) return // segue para o arquivo estático
  return new Response('Autenticação necessária.', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Binatek", charset="UTF-8"', 'Cache-Control': 'no-store' },
  })
}
