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

async function setupFactFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'novelweb-facts-'))
  const captured = []
  const model = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const task = JSON.parse(body)
    const userPayload = JSON.parse(task.messages[1].content)
    captured.push({ system: task.messages[0].content, user: userPayload })

    const isExtract = task.messages[0].content.includes('"facts"')
    let content
    if (isExtract) {
      content = JSON.stringify({
        facts: [
          {
            kind: 'knowledge',
            subjectId: 'shen',
            targetId: null,
            topic: '失踪纸带',
            effectiveChapter: 3,
            value: '沈渡得知收报室柜子里的登记簿少了一页。',
            evidence: '沈渡翻开登记簿，发现记录沉船当晚的那一页被人整张撕掉了。',
          },
          {
            kind: 'possession',
            subjectId: '沈渡', // 测试按人物姓名回退匹配
            targetId: null,
            topic: '收报室钥匙',
            effectiveChapter: 3,
            value: '沈渡从温岚手中拿到收报室钥匙。',
            evidence: '温岚把钥匙递给他。',
          },
          {
            kind: 'relationship',
            subjectId: 'shen',
            targetId: 'wen',
            effectiveChapter: 3,
            value: '沈渡开始怀疑温岚隐瞒了登记簿的下落。',
            evidence: '温岚避开了他的视线，没有回答那一页去了哪里。',
          },
          {
            // 编造的原文证据，应被过滤
            kind: 'location',
            subjectId: 'shen',
            targetId: null,
            effectiveChapter: 3,
            value: '沈渡去了白沙灯塔。',
            evidence: '原文中并不存在的句子。',
          },
          {
            // 不存在的人物，应被过滤
            kind: 'knowledge',
            subjectId: 'unknown-person',
            targetId: null,
            effectiveChapter: 3,
            value: '未知人物知道了秘密。',
            evidence: '温岚把钥匙递给他。',
          },
        ],
      })
    } else {
      content = '旧章回写测试正文。'
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
  })
  const modelUrl = await listen(model)
  const dbPath = join(root, 'books.sqlite')
  const workspace = createWorkspace({
    dbPath,
    modelConfig: { baseUrl: `${modelUrl}/v1`, model: 'fact-fixture', key: 'fixture-key' },
  })
  const base = await listen(workspace.server)
  t.after(async () => {
    await workspace.close()
    await new Promise(resolve => model.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  const call = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(base + path, {
      method,
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    return { status: response.status, value: await response.json() }
  }
  return { call, captured }
}

test('从定稿提取人物事实：未定稿拒绝、原文证据核验、编辑/驳回/确认隔离，且回写旧章不提前生效', async t => {
  const { call, captured } = await setupFactFixture(t)
  const base = '/api/books/tidal-archive'
  let { book } = (await call(base)).value
  const ch1Id = book.chapters[0].id
  const ch2Id = book.chapters[1].id
  const ch3Id = book.chapters[2].id
  const ch4Id = book.chapters[3].id

  // 1. 第 3 章尚未定稿时，提取应被拒绝
  const beforeFinalize = await call(`${base}/extract-facts`, {
    method: 'POST',
    body: { chapterId: ch3Id, revision: book.revision },
  })
  assert.equal(beforeFinalize.status, 400)
  assert.match(beforeFinalize.value.error, /先确认本章定稿/)

  // 2. 定稿第 3 章
  const ch3Text = [
    '温岚把钥匙递给他。',
    '沈渡翻开登记簿，发现记录沉船当晚的那一页被人整张撕掉了。',
    '温岚避开了他的视线，没有回答那一页去了哪里。',
  ].join('\n\n')
  let res = await call(base, {
    method: 'PATCH',
    body: { action: 'finalize', revision: book.revision, id: ch3Id, text: ch3Text, summary: '沈渡拿到钥匙并发现登记簿缺页。' },
  })
  assert.equal(res.status, 200)
  book = res.value.book
  const initialFactCount = book.facts.length

  // 3. 从第 3 章定稿提取人物事实：应保留 3 条有原文证据的，过滤 2 条无效的
  const extracted = await call(`${base}/extract-facts`, {
    method: 'POST',
    body: { chapterId: ch3Id, revision: book.revision },
  })
  assert.equal(extracted.status, 200)
  assert.equal(extracted.value.omitted, 2)
  book = extracted.value.book
  const candidates = book.chapters[2].factCandidates
  assert.equal(candidates.length, 3)
  assert.ok(candidates.every(item => item.status === 'pending'))
  // 未确认前，绝不写入 book.facts，也不进入第 4 章上下文
  assert.equal(book.facts.length, initialFactCount)
  const ch4Before = (await call(`${base}/context?chapter=${ch4Id}`)).value.context
  assert.equal(ch4Before.facts.some(f => f.value.includes('登记簿少了一页')), false)

  // 4. 编辑第 1 条候选（修改内容并确认仍为 pending，未写入时间线）
  const [knowledgeCand, possessionCand, relationCand] = candidates
  res = await call(base, {
    method: 'PATCH',
    body: {
      action: 'updateFactCandidate',
      revision: book.revision,
      id: ch3Id,
      candidateId: knowledgeCand.id,
      kind: 'knowledge',
      subjectId: 'shen',
      topic: '失踪纸带',
      effectiveChapter: 3,
      value: '沈渡确认沉船当晚的登记簿被整页撕毁。',
    },
  })
  assert.equal(res.status, 200)
  book = res.value.book
  assert.equal(book.facts.length, initialFactCount, '编辑候选后尚未确认，不应写入时间线')
  assert.equal(book.chapters[2].factCandidates[0].value, '沈渡确认沉船当晚的登记簿被整页撕毁。')
  assert.equal(book.chapters[2].factCandidates[0].status, 'pending')

  // 5. 驳回第 3 条候选（关系怀疑），确认不会写入时间线
  res = await call(base, {
    method: 'PATCH',
    body: { action: 'rejectFactCandidate', revision: book.revision, id: ch3Id, candidateId: relationCand.id },
  })
  assert.equal(res.status, 200)
  book = res.value.book
  assert.equal(book.facts.length, initialFactCount)
  assert.equal(book.chapters[2].factCandidates[2].status, 'rejected')

  // 6. 确认第 1 条和第 2 条候选 -> 写入时间线
  for (const cand of [knowledgeCand, possessionCand]) {
    res = await call(base, {
      method: 'PATCH',
      body: { action: 'confirmFactCandidate', revision: book.revision, id: ch3Id, candidateId: cand.id },
    })
    assert.equal(res.status, 200)
    book = res.value.book
  }
  assert.equal(book.facts.length, initialFactCount + 2)
  assert.equal(book.chapters[2].factCandidates[0].status, 'confirmed')
  assert.equal(book.chapters[2].factCandidates[1].status, 'confirmed')

  // 重复确认应返回 409
  const duplicate = await call(base, {
    method: 'PATCH',
    body: { action: 'confirmFactCandidate', revision: book.revision, id: ch3Id, candidateId: knowledgeCand.id },
  })
  assert.equal(duplicate.status, 409)

  // 7. 验证后续章节（第 4 章）收到新确认的事实，而被驳回的事实不存在
  const ch4After = (await call(`${base}/context?chapter=${ch4Id}`)).value.context
  assert.equal(ch4After.facts.some(f => f.value === '沈渡确认沉船当晚的登记簿被整页撕毁。'), true)
  assert.equal(ch4After.facts.some(f => f.value === '沈渡从温岚手中拿到收报室钥匙。'), true)
  assert.equal(ch4After.facts.some(f => f.value.includes('怀疑温岚')), false)

  // 8. 关键验证：回写旧章（第 1 章、第 2 章）时，第 3 章生效的新事实绝不提前生效
  const ch1Ctx = (await call(`${base}/context?chapter=${ch1Id}`)).value.context
  const ch2Ctx = (await call(`${base}/context?chapter=${ch2Id}`)).value.context
  assert.equal(ch1Ctx.facts.some(f => f.value.includes('登记簿被整页撕毁') || f.value.includes('收报室钥匙')), false)
  assert.equal(ch2Ctx.facts.some(f => f.value.includes('登记簿被整页撕毁') || f.value.includes('收报室钥匙')), false)

  // 实际触发第 2 章生成候选稿，核查发送给模型的已生效事实中不含第 3 章新确认的事实
  const regenCh2 = await call(`${base}/generate`, {
    method: 'POST',
    body: { chapterId: ch2Id, revision: book.revision },
  })
  assert.equal(regenCh2.status, 200)
  const ch2PromptFacts = captured.at(-1).user['已生效事实']
  assert.equal(ch2PromptFacts.some(f => f.value.includes('登记簿被整页撕毁') || f.value.includes('收报室钥匙')), false)
})
