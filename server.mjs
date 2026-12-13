import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { buildContext, changeProject, continuityWarnings, getChapter, newBook, StoryError } from './story.mjs'
import { extractFacts, generateDraft, reviewDraft, validateModelConfig } from './model.mjs'
import { sampleBook } from './sample.mjs'

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/paper-ink.css', ['paper-ink.css', 'text/css; charset=utf-8']],
  ['/paper-icons.svg', ['paper-icons.svg', 'image/svg+xml']],
  ['/pagekin-mark.svg', ['pagekin-mark.svg', 'image/svg+xml']],
  ['/instrument-serif-italic.woff2', ['instrument-serif-italic.woff2', 'font/woff2']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
])
const actions = new Set([
  'updateBook', 'addChapter', 'savePlan', 'saveCharacter', 'saveFact', 'saveDraft', 'adoptCandidate', 'finalize',
  'updateFactCandidate', 'confirmFactCandidate', 'rejectFactCandidate',
])
const securityHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}
const json = (response, status, value, extraHeaders = {}) => {
  response.writeHead(status, { ...securityHeaders, ...extraHeaders, 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

const sessionCookieName = 'novelweb_session'
const sessionTtlMs = 14 * 24 * 60 * 60 * 1000

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const derived = scryptSync(password, salt, 64).toString('hex')
  return `${salt}:${derived}`
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false
  const [salt, hashHex] = stored.split(':')
  if (!salt || !hashHex) return false
  const derived = scryptSync(password, salt, 64)
  const expected = Buffer.from(hashHex, 'hex')
  return derived.length === expected.length && timingSafeEqual(derived, expected)
}

function parseCookies(header = '') {
  const map = new Map()
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 1) continue
    map.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
  }
  return map
}

function signSession(secret, version) {
  const payload = Buffer.from(JSON.stringify({ v: version, exp: Date.now() + sessionTtlMs })).toString('base64url')
  const sig = createHmac('sha256', secret).update(payload).digest('base64url')
  return `${payload}.${sig}`
}

function verifySession(token, secret, expectedVersion) {
  if (typeof token !== 'string' || !secret) return false
  const [payload, sig] = token.split('.')
  if (!payload || !sig) return false
  const expected = createHmac('sha256', secret).update(payload).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return data.v === expectedVersion && typeof data.exp === 'number' && data.exp > Date.now()
  } catch {
    return false
  }
}

function cookieHeader(request, value, maxAge) {
  const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
  return `${sessionCookieName}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`
}

async function parseBody(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new StoryError('需要 JSON 请求。', 415)
  const parts = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 700000) throw new StoryError('请求内容过长。', 413)
    parts.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (body && typeof body === 'object' && !Array.isArray(body)) return body
  } catch { /* handled below */ }
  throw new StoryError('请求格式无效。')
}

export function createWorkspace({ dbPath = fileURLToPath(new URL('./data/workspace.sqlite', import.meta.url)), modelConfig = {}, allowedHosts = [], authPassword = '' } = {}) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA busy_timeout = 4000; PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)
  const insert = db.prepare('INSERT OR IGNORE INTO books(id, revision, body) VALUES (?, ?, ?)')
  const select = db.prepare('SELECT body FROM books WHERE id = ?')
  const update = db.prepare('UPDATE books SET revision = ?, body = ? WHERE id = ? AND revision = ?')
  const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?')
  const setMeta = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  if (!db.prepare('SELECT 1 FROM books LIMIT 1').get()) {
    const demo = sampleBook()
    insert.run(demo.id, demo.revision, JSON.stringify(demo))
  }
  const readMeta = key => getMeta.get(key)?.value ?? ''
  if (!readMeta('auth_password_hash') && typeof authPassword === 'string' && authPassword.trim()) {
    setMeta.run('auth_password_hash', hashPassword(authPassword.trim()))
    setMeta.run('auth_version', '1')
    setMeta.run('auth_secret', randomBytes(32).toString('hex'))
  }
  if (readMeta('auth_password_hash')) {
    if (!readMeta('auth_version')) setMeta.run('auth_version', '1')
    if (!readMeta('auth_secret')) setMeta.run('auth_secret', randomBytes(32).toString('hex'))
  }
  const authEnabled = () => Boolean(readMeta('auth_password_hash'))
  const isAuthenticated = request => {
    if (!authEnabled()) return true
    const token = parseCookies(request.headers.cookie).get(sessionCookieName)
    return verifySession(token, readMeta('auth_secret'), Number(readMeta('auth_version') || '1'))
  }
  const loginFailures = new Map()
  const clientIp = request => String(request.headers['x-forwarded-for'] || request.socket.remoteAddress || 'local').split(',')[0].trim()
  const checkLoginLimit = ip => {
    const now = Date.now()
    const recent = (loginFailures.get(ip) ?? []).filter(ts => now - ts < 5 * 60 * 1000)
    if (recent.length >= 10) throw new StoryError('密码错误次数过多，请 5 分钟后再试。', 429)
    loginFailures.set(ip, recent)
  }
  const recordLoginFailure = ip => {
    const list = loginFailures.get(ip) ?? []
    list.push(Date.now())
    loginFailures.set(ip, list)
  }
  let model = { baseUrl: '', model: '', key: '', enableThinking: false }
  if (modelConfig.baseUrl && modelConfig.model) {
    model = validateModelConfig(modelConfig)
  } else {
    const savedModel = readMeta('model_config')
    if (savedModel) {
      try {
        const parsed = JSON.parse(savedModel)
        if (parsed?.baseUrl && parsed?.model) model = validateModelConfig(parsed)
      } catch { /* ignore invalid saved config */ }
    }
  }
  const status = () => ({
    baseUrl: model.baseUrl, model: model.model, hasKey: Boolean(model.key),
    enableThinking: Boolean(model.enableThinking), configured: Boolean(model.baseUrl && model.model),
  })

  function readBook(id) {
    const row = select.get(id)
    if (!row) throw new StoryError('该作品不存在。', 404)
    return JSON.parse(row.body)
  }
  function assertRevision(book, revision) {
    if (book.revision !== revision) throw new StoryError('作品已在其他窗口更新，请刷新后重试。', 409)
  }
  function commit(book, input) {
    const changed = changeProject(book, input)
    const written = update.run(changed.book.revision, JSON.stringify(changed.book), book.id, book.revision)
    if (!written.changes) throw new StoryError('作品已在其他窗口更新，请刷新后重试。', 409)
    return changed
  }

  const allowed = new Set(allowedHosts.map(item => String(item).trim().toLowerCase()).filter(Boolean))

  async function handle(request, response) {
    const host = request.headers.host ?? ''
    const hostLower = host.toLowerCase()
    const hostName = hostLower.replace(/:\d+$/, '')
    const isLocal = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)
    if (!isLocal && !allowed.has(hostLower) && !allowed.has(hostName)) throw new StoryError('该工作台仅监听本机。', 403)
    const origin = request.headers.origin
    if (origin && origin !== `http://${host}` && origin !== `https://${host}`) throw new StoryError('请求来源与工作台地址不一致。', 403)
    const url = new URL(request.url, 'http://localhost')
    const method = request.method
    if (assets.has(url.pathname) && (method === 'GET' || method === 'HEAD')) {
      const [file, contentType] = assets.get(url.pathname)
      response.writeHead(200, { ...securityHeaders, 'Content-Type': contentType })
      response.end(method === 'HEAD' ? '' : readFileSync(new URL(`./public/${file}`, import.meta.url)))
      return
    }
    if (url.pathname === '/api/auth/status' && method === 'GET') {
      return json(response, 200, { enabled: authEnabled(), authenticated: isAuthenticated(request) })
    }
    if (url.pathname === '/api/auth/login' && method === 'POST') {
      if (!authEnabled()) return json(response, 200, { ok: true })
      const ip = clientIp(request)
      checkLoginLimit(ip)
      const { password } = await parseBody(request)
      if (!verifyPassword(password, readMeta('auth_password_hash'))) {
        recordLoginFailure(ip)
        throw new StoryError('密码不正确，请重试。', 401)
      }
      loginFailures.delete(ip)
      const token = signSession(readMeta('auth_secret'), Number(readMeta('auth_version') || '1'))
      return json(response, 200, { ok: true }, { 'Set-Cookie': cookieHeader(request, token, Math.floor(sessionTtlMs / 1000)) })
    }
    if (url.pathname === '/api/auth/logout' && method === 'POST') {
      return json(response, 200, { ok: true }, { 'Set-Cookie': cookieHeader(request, '', 0) })
    }
    if (url.pathname.startsWith('/api/') && !isAuthenticated(request)) {
      return json(response, 401, { error: '请先登录工作台。', authRequired: true })
    }
    if (url.pathname === '/api/auth/password' && method === 'PUT') {
      if (!authEnabled()) throw new StoryError('当前未启用密码登录。', 400)
      const { currentPassword, newPassword } = await parseBody(request)
      if (!verifyPassword(currentPassword, readMeta('auth_password_hash'))) {
        throw new StoryError('当前密码不正确。', 401)
      }
      if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 128) {
        throw new StoryError('新密码长度须为 6 至 128 位字符。')
      }
      const nextVersion = Number(readMeta('auth_version') || '1') + 1
      const nextSecret = randomBytes(32).toString('hex')
      setMeta.run('auth_password_hash', hashPassword(newPassword))
      setMeta.run('auth_version', String(nextVersion))
      setMeta.run('auth_secret', nextSecret)
      const token = signSession(nextSecret, nextVersion)
      return json(response, 200, { ok: true }, { 'Set-Cookie': cookieHeader(request, token, Math.floor(sessionTtlMs / 1000)) })
    }
    if (url.pathname === '/api/model') {
      if (method === 'GET') return json(response, 200, status())
      if (method === 'PUT') {
        const input = await parseBody(request)
        model = validateModelConfig({ ...input, key: input.clearKey ? '' : input.key?.trim?.() || model.key })
        setMeta.run('model_config', JSON.stringify(model))
        return json(response, 200, status())
      }
    }
    if (url.pathname === '/api/books') {
      if (method === 'GET') {
        const books = db.prepare('SELECT body FROM books ORDER BY rowid').all().map(row => {
          const item = JSON.parse(row.body)
          return { id: item.id, title: item.title, genre: item.genre }
        })
        return json(response, 200, { books })
      }
      if (method === 'POST') {
        const { title, genre } = await parseBody(request)
        const book = newBook(title, genre)
        insert.run(book.id, book.revision, JSON.stringify(book))
        return json(response, 201, { book })
      }
    }
    const route = /^\/api\/books\/([\w-]+)(?:\/(context|generate|review|extract-facts))?$/.exec(url.pathname)
    if (!route) throw new StoryError('页面不存在。', 404)
    const [, bookId, operation] = route
    if (method === 'GET') {
      const book = readBook(bookId)
      if (!operation) return json(response, 200, { book })
      if (operation === 'context') {
        const id = url.searchParams.get('chapter')
        const context = buildContext(book, id)
        return json(response, 200, { context, staleSources: continuityWarnings(book, id) })
      }
    }
    if (method === 'PATCH' && !operation || method === 'POST' && ['generate', 'review', 'extract-facts'].includes(operation)) {
      const input = await parseBody(request)
      const book = readBook(bookId)
      assertRevision(book, input.revision)
      if (method === 'PATCH') {
        if (!actions.has(input.action)) throw new StoryError('未知的写入操作。')
        return json(response, 200, commit(book, input))
      }
      const chapter = getChapter(book, input.chapterId)
      const context = buildContext(book, chapter.id)
      if (operation === 'generate') {
        if (!chapter.title && !chapter.goal && !chapter.beats) throw new StoryError('请先填写章名或本章章纲。')
        const target = Number(input.target ?? 1500)
        if (!Number.isSafeInteger(target) || target < 100 || target > 5000) throw new StoryError('目标字数须为 100 至 5000 的整数。')
        const instruction = typeof input.instruction === 'string' ? input.instruction.trim().slice(0, 2000) : ''
        const candidate = await generateDraft(model, context, { draft: chapter.draft.slice(-18000), instruction, target })
        return json(response, 200, commit(book, { action: 'addCandidate', id: chapter.id, contextStamp: context.stamp, text: candidate }))
      }
      if (operation === 'extract-facts') {
        const latest = chapter.versions.at(-1)
        if (!latest) throw new StoryError('请先确认本章定稿，再从定稿提取人物事实。')
        if (!book.characters.length) throw new StoryError('请先在角色名单中添加人物，再提取人物事实。')
        const extracted = await extractFacts(model, { chapter, version: latest, characters: book.characters, existingFacts: context.facts })
        const changed = commit(book, { action: 'setFactCandidates', id: chapter.id, versionId: latest.id, candidates: extracted.facts })
        return json(response, 200, { book: changed.book, omitted: extracted.omitted })
      }
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      if (!text || text.length > 30000) throw new StoryError('审稿需要 1 至 30000 字的正文。')
      const review = await reviewDraft(model, context, text)
      assertRevision(readBook(bookId), book.revision)
      return json(response, 200, { review })
    }
    throw new StoryError('该接口不支持此操作。', 405)
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(error => {
      if (error instanceof StoryError) return json(response, error.status, { error: error.message })
      console.error(error.code || error.name || 'UNEXPECTED_ERROR')
      if (!response.headersSent) json(response, 500, { error: '工作台遇到错误，请刷新后重试。' })
      else response.destroy()
    })
  })
  return { server, close: () => new Promise(resolveClose => server.close(() => { db.close(); resolveClose() })) }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.NOVELWEB_PORT || 4176)
  const allowedHosts = (process.env.NOVELWEB_ALLOWED_HOSTS || '').split(',').map(item => item.trim()).filter(Boolean)
  const workspace = createWorkspace({
    dbPath: process.env.NOVELWEB_DB || undefined,
    modelConfig: {
      baseUrl: process.env.NOVELWEB_MODEL_URL,
      model: process.env.NOVELWEB_MODEL,
      key: process.env.NOVELWEB_API_KEY,
      enableThinking: process.env.NOVELWEB_ENABLE_THINKING === 'true',
    },
    allowedHosts,
    authPassword: process.env.NOVELWEB_PASSWORD || '',
  })
  workspace.server.listen(port, '127.0.0.1', () => console.log(`小说工作台 · http://127.0.0.1:${workspace.server.address().port}`))
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void workspace.close() })
}
