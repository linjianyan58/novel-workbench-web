import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorkspace } from '../server.mjs'

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'novelweb-test-'))
  const prompts = []
  const model = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const task = JSON.parse(body)
    prompts.push(task)
    const review = task.messages[0].content.includes('issues')
    const content = review ? JSON.stringify({ issues: [
      { kind: 'continuity', severity: 'high', description: '核对时间', quote: '草稿原句。', sourceId: 'final-2-1', sourceQuote: '最后一班渡船已经离岸' },
      { kind: 'continuity', severity: 'high', description: '编造的证据', quote: '模型捏造的原文', sourceId: 'final-2-1', sourceQuote: '不存在的内容' },
    ] }) : '来自测试模型的候选正文。'
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
  })
  const modelUrl = await listen(model)
  const workspace = createWorkspace({ dbPath: join(root, 'books.sqlite'), modelConfig: { baseUrl: `${modelUrl}/v1`, model: 'fixture', key: 'fixture-key' } })
  const base = await listen(workspace.server)
  t.after(async () => {
    await workspace.close()
    await new Promise(resolve => model.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  const call = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(base + path, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    return { status: response.status, value: await response.json() }
  }
  return { call, prompts, dbPath: join(root, 'books.sqlite') }
}

test('真实 HTTP 接口调用模型，采用候选只进入工作稿', async t => {
  const { call, prompts } = await fixture(t)
  const base = '/api/books/tidal-archive'
  let book = (await call(base)).value.book
  const target = book.chapters[2].id
  const next = book.chapters[3].id
  const run = await call(base + '/generate', { method: 'POST', body: { chapterId: target, revision: book.revision } })
  assert.equal(run.status, 200)
  book = run.value.book
  const candidate = book.chapters[2].candidate
  assert.equal(candidate.text, '来自测试模型的候选正文。')
  assert.match(prompts[0].messages[1].content, /暂时合作/)
  assert.doesNotMatch(prompts[0].messages[1].content, /公开决裂/)
  assert.equal((await call(base + '/context?chapter=' + next)).value.context.history.some(item => item.chapterNumber === 3), false)
  const adopted = await call(base, { method: 'PATCH', body: { action: 'adoptCandidate', id: target, candidateId: candidate.id, revision: book.revision } })
  assert.equal(adopted.value.book.chapters[2].draft, candidate.text)
  assert.equal(adopted.value.book.chapters[2].versions.length, 0)
  const stale = await call(base, { method: 'PATCH', body: { action: 'saveDraft', id: target, text: '并发覆盖', revision: book.revision } })
  assert.equal(stale.status, 409)
})

test('审稿只保留能逐字定位到草稿与来源的发现', async t => {
  const { call } = await fixture(t)
  const base = '/api/books/tidal-archive'
  const { book } = (await call(base)).value
  const result = await call(base + '/review', { method: 'POST', body: {
    chapterId: book.chapters[2].id, text: '草稿原句。', revision: book.revision,
  } })
  assert.equal(result.status, 200)
  assert.equal(result.value.review.issues.length, 1)
  assert.equal(result.value.review.issues[0].sourceQuote, '最后一班渡船已经离岸')
  assert.equal(result.value.review.omitted, 1)
})

test('接口不返回模型密钥', async t => {
  const { call } = await fixture(t)
  const result = await call('/api/model')
  assert.equal(result.value.configured, true)
  assert.equal(result.value.hasKey, true)
  assert.doesNotMatch(JSON.stringify(result.value), /fixture-key/)
})

test('重启后仍从 SQLite 读取已保存的作品与定稿', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novelweb-persistence-'))
  const dbPath = join(root, 'books.sqlite')
  let workspace
  try {
    workspace = createWorkspace({ dbPath })
    const base = await listen(workspace.server)
    const created = await fetch(base + '/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '保存测试作品', genre: '悬疑' }) }).then(response => response.json())
    const path = '/api/books/' + created.book.id
    const finalized = await fetch(base + path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'finalize', revision: created.book.revision, id: created.book.chapters[0].id, text: '需要在重启后读到的正文。', summary: '保存校验。' }) })
    assert.equal(finalized.status, 200)
    await workspace.close()
    workspace = createWorkspace({ dbPath })
    const reopened = await listen(workspace.server)
    const { book } = await fetch(reopened + path).then(response => response.json())
    assert.equal(book.title, '保存测试作品')
    assert.equal(book.chapters[0].versions[0].text, '需要在重启后读到的正文。')
  } finally {
    await workspace?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('适配 Agnes 3.0 Flash：Thinking 模式透传 chat_template_kwargs 并清理 think 标签', async t => {
  const root = await mkdtemp(join(tmpdir(), 'novelweb-agnes-'))
  const captured = []
  const model = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const task = JSON.parse(body)
    captured.push(task)
    const isReview = task.messages[0].content.includes('"issues"')
    const content = isReview
      ? '<think>正在核对前文时间线...</think>\n```json\n{"issues":[{"kind":"continuity","severity":"high","description":"核对渡船","quote":"草稿原句。","sourceId":"final-2-1","sourceQuote":"最后一班渡船已经离岸"}]}\n```'
      : '<think>先构思本章气氛...</think>\n干净的正文内容。'
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
  })
  const modelUrl = await listen(model)
  const workspace = createWorkspace({ dbPath: join(root, 'books.sqlite') })
  const base = await listen(workspace.server)
  t.after(async () => {
    await workspace.close()
    await new Promise(resolve => model.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  const putModel = await fetch(`${base}/api/model`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseUrl: `${modelUrl}/v1`, model: 'agnes-3.0-flash', key: 'agnes-key', enableThinking: true }),
  }).then(r => r.json())
  assert.equal(putModel.model, 'agnes-3.0-flash')
  assert.equal(putModel.enableThinking, true)

  const { book } = await fetch(`${base}/api/books/tidal-archive`).then(r => r.json())
  const gen = await fetch(`${base}/api/books/tidal-archive/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chapterId: book.chapters[2].id, revision: book.revision }),
  }).then(r => r.json())
  assert.equal(gen.book.chapters[2].candidate.text, '干净的正文内容。')
  assert.deepEqual(captured[0].chat_template_kwargs, { enable_thinking: true })
  assert.equal(captured[0].max_tokens, 32768)

  const rev = await fetch(`${base}/api/books/tidal-archive/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chapterId: book.chapters[2].id, text: '草稿原句。', revision: gen.book.revision }),
  }).then(r => r.json())
  assert.equal(rev.review.issues.length, 1)
  assert.equal(rev.review.issues[0].sourceQuote, '最后一班渡船已经离岸')
})

test('模型配置与 API Key 持久化到服务端，重启后自动恢复且不回传密钥', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novelweb-model-persist-'))
  const dbPath = join(root, 'books.sqlite')
  let workspace
  try {
    workspace = createWorkspace({ dbPath })
    let base = await listen(workspace.server)
    const saved = await fetch(`${base}/api/model`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'https://api.agnes-ai.cn/v1', model: 'agnes-3.0-flash', key: 'secret-persisted-key', enableThinking: true }),
    }).then(r => r.json())
    assert.equal(saved.configured, true)
    assert.equal(saved.hasKey, true)
    assert.doesNotMatch(JSON.stringify(saved), /secret-persisted-key/)

    await workspace.close()
    workspace = createWorkspace({ dbPath })
    base = await listen(workspace.server)
    const restored = await fetch(`${base}/api/model`).then(r => r.json())
    assert.equal(restored.baseUrl, 'https://api.agnes-ai.cn/v1')
    assert.equal(restored.model, 'agnes-3.0-flash')
    assert.equal(restored.enableThinking, true)
    assert.equal(restored.hasKey, true)
    assert.equal(restored.configured, true)
    assert.doesNotMatch(JSON.stringify(restored), /secret-persisted-key/)
  } finally {
    await workspace?.close()
    await rm(root, { recursive: true, force: true })
  }
})
