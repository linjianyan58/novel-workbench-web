import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorkspace } from '../server.mjs'

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

test('启用访问密码后拦截未登录接口，支持登录、修改密码、旧会话失效与重启持久化', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novelweb-auth-'))
  const dbPath = join(root, 'books.sqlite')
  let workspace
  try {
    workspace = createWorkspace({ dbPath, authPassword: 'init-password' })
    let base = await listen(workspace.server)

    // 1. 未登录状态：auth/status 公开，业务接口返回 401
    let res = await fetch(`${base}/api/auth/status`)
    assert.deepEqual(await res.json(), { enabled: true, authenticated: false })

    res = await fetch(`${base}/api/books`)
    assert.equal(res.status, 401)
    assert.equal((await res.json()).authRequired, true)

    // 2. 错误密码拒绝
    res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' }),
    })
    assert.equal(res.status, 401)

    // 3. 正确密码登录并获得 HttpOnly Cookie
    res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'init-password' }),
    })
    assert.equal(res.status, 200)
    const setCookie1 = res.headers.get('set-cookie')
    assert.match(setCookie1, /novelweb_session=/)
    assert.match(setCookie1, /HttpOnly/)
    const cookie1 = setCookie1.split(';')[0]

    // 持 Cookie 可访问 /api/books
    res = await fetch(`${base}/api/books`, { headers: { cookie: cookie1 } })
    assert.equal(res.status, 200)

    // 4. 修改密码：当前密码错误 -> 401；新密码过短 -> 400
    res = await fetch(`${base}/api/auth/password`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookie1 },
      body: JSON.stringify({ currentPassword: 'bad', newPassword: 'new-password-123' }),
    })
    assert.equal(res.status, 401)

    res = await fetch(`${base}/api/auth/password`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookie1 },
      body: JSON.stringify({ currentPassword: 'init-password', newPassword: '123' }),
    })
    assert.equal(res.status, 400)

    // 5. 正确修改密码：旧 Cookie 失效，新 Cookie 有效
    res = await fetch(`${base}/api/auth/password`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookie1 },
      body: JSON.stringify({ currentPassword: 'init-password', newPassword: 'new-password-123' }),
    })
    assert.equal(res.status, 200)
    const cookie2 = res.headers.get('set-cookie').split(';')[0]
    assert.notEqual(cookie2, cookie1)

    res = await fetch(`${base}/api/books`, { headers: { cookie: cookie1 } })
    assert.equal(res.status, 401, '修改密码后旧会话应立即失效')

    res = await fetch(`${base}/api/books`, { headers: { cookie: cookie2 } })
    assert.equal(res.status, 200)

    // 6. 重启服务（即使环境变量仍传初始密码），应继续使用 SQLite 中保存的新密码
    await workspace.close()
    workspace = createWorkspace({ dbPath, authPassword: 'init-password' })
    base = await listen(workspace.server)

    res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'init-password' }),
    })
    assert.equal(res.status, 401, '重启后旧密码不应恢复生效')

    res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'new-password-123' }),
    })
    assert.equal(res.status, 200)
  } finally {
    await workspace?.close()
    await rm(root, { recursive: true, force: true })
  }
})
