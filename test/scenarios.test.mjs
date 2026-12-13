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

async function setupScenarioWorkspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'novelweb-scenario-'))
  const captured = []
  const model = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const task = JSON.parse(body)
    const userPayload = JSON.parse(task.messages[1].content)
    captured.push({ system: task.messages[0].content, user: userPayload })

    const isReview = task.messages[0].content.includes('"issues"')
    let content
    if (isReview) {
      const draft = userPayload['当前草稿']
      const sources = userPayload['证据按编号']
      const issues = []
      if (draft.includes('账本藏在灯塔夹层') && sources.plan?.includes('暂缓')) {
        issues.push({
          kind: 'continuity',
          severity: 'high',
          description: '第 2 章提前泄露了第 3 章才应揭晓的灯塔账本秘密。',
          quote: '林深早已知道账本藏在灯塔夹层',
          sourceId: 'plan',
          sourceQuote: '林深尚不知晓账本藏在灯塔夹层',
        })
      }
      const relSource = Object.entries(sources).find(([k, v]) => k !== 'plan' && v.includes('因账本真相彻底反目'))
      if (draft.includes('陆明笑着把后背交给了林深') && relSource) {
        issues.push({
          kind: 'continuity',
          severity: 'high',
          description: '第 4 章两人已彻底反目，草稿仍按信任搭档描写。',
          quote: '陆明笑着把后背交给了林深',
          sourceId: relSource[0],
          sourceQuote: '因账本真相彻底反目',
        })
      }
      const ch1v2 = sources['final-1-2']
      if (draft.includes('那枚银怀表还在他兜里') && ch1v2?.includes('黄铜指南针')) {
        issues.push({
          kind: 'continuity',
          severity: 'high',
          description: '第 1 章重定稿后信物已改为黄铜指南针，第 2 章仍写银怀表。',
          quote: '那枚银怀表还在他兜里',
          sourceId: 'final-1-2',
          sourceQuote: '林深把黄铜指南针放进大衣内袋',
        })
      }
      // Always include one ungrounded issue to verify evidence filtering
      issues.push({
        kind: 'continuity',
        severity: 'medium',
        description: '无依据的臆测问题',
        quote: '原文里并不存在的句子',
        sourceId: 'plan',
        sourceQuote: '不存在的来源',
      })
      content = JSON.stringify({ issues })
    } else {
      const num = userPayload['本章计划'].number
      content = `第 ${num} 章测试模型生成正文。`
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
  })
  const modelUrl = await listen(model)
  const workspace = createWorkspace({
    dbPath: join(root, 'scenario.sqlite'),
    modelConfig: { baseUrl: `${modelUrl}/v1`, model: 'scenario-fixture', key: 'test-key' },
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

test('三场景端到端验证：第3章知情秘密、第4章关系反转、第1章重定稿后第2章复核与大纲自由文本检查', async t => {
  const { call, captured } = await setupScenarioWorkspace(t)

  // 1. 创建新书并写入包含后期秘密的全书大纲与角色档案
  let book = (await call('/api/books', { method: 'POST', body: { title: '雾灯卷宗', genre: '悬疑' } })).value.book
  const base = `/api/books/${book.id}`
  const patch = async data => {
    const res = await call(base, { method: 'PATCH', body: { revision: book.revision, ...data } })
    assert.equal(res.status, 200, JSON.stringify(res.value))
    book = res.value.book
    return res.value.result
  }

  await patch({
    action: 'updateBook',
    title: '雾灯卷宗',
    genre: '悬疑',
    premise: '港务档案员林深追查父亲十年前失踪案。',
    outline: '全书大纲：第 1-2 章林深与陆明联手查案；第 3 章林深才会发现账本藏在灯塔夹层；第 4 章两人因账本真相彻底反目。',
    world: '旧灯塔每月十五停电检修。',
  })

  await patch({
    action: 'saveCharacter',
    name: '林深',
    role: '档案员',
    introducedChapter: 1,
    profile: '严谨克制。后期将在第 3 章揭开灯塔夹层秘密。',
  })
  await patch({
    action: 'saveCharacter',
    name: '陆明',
    role: '灯塔技师',
    introducedChapter: 1,
    profile: '林深旧友，第 4 章会因立场分歧与之反目。',
  })
  const linshen = book.characters.find(c => c.name === '林深')
  const luming = book.characters.find(c => c.name === '陆明')

  // 添加第 2、3、4 章
  const ch1Id = book.chapters[0].id
  const ch2Id = await patch({ action: 'addChapter', title: '潮雾迷踪' })
  const ch3Id = await patch({ action: 'addChapter', title: '夹层账本' })
  const ch4Id = await patch({ action: 'addChapter', title: '灯塔决裂' })

  // 配置各章章纲
  await patch({ action: 'savePlan', id: ch1Id, title: '失踪信物', goal: '林深收到父亲遗留信物。', beats: '码头交接信物。', withhold: '暂缓：林深尚不知晓账本藏在灯塔夹层。', cast: [linshen.id, luming.id] })
  await patch({ action: 'savePlan', id: ch2Id, title: '潮雾迷踪', goal: '两人排查码头仓库。', beats: '核对旧值班表。', withhold: '暂缓：林深尚不知晓账本藏在灯塔夹层。', cast: [linshen.id, luming.id] })
  await patch({ action: 'savePlan', id: ch3Id, title: '夹层账本', goal: '林深发现灯塔夹层里的账本。', beats: '撬开松动石砖。', withhold: '', cast: [linshen.id, luming.id] })
  await patch({ action: 'savePlan', id: ch4Id, title: '灯塔决裂', goal: '两人因账本去留彻底反目。', beats: '灯塔顶层对峙。', withhold: '', cast: [linshen.id, luming.id] })

  // 写入结构化人物事实：
  // - 场景1：林深第 3 章才知道秘密
  await patch({ action: 'saveFact', kind: 'knowledge', subjectId: linshen.id, effectiveChapter: 3, topic: '灯塔账本', value: '林深得知账本藏在灯塔夹层。' })
  // - 场景2：第 1 章信任搭档，第 4 章关系反转
  await patch({ action: 'saveFact', kind: 'relationship', subjectId: linshen.id, targetId: luming.id, effectiveChapter: 1, value: '彼此信任的搭档' })
  await patch({ action: 'saveFact', kind: 'relationship', subjectId: linshen.id, targetId: luming.id, effectiveChapter: 4, value: '因账本真相彻底反目' })

  // --- 场景 1 & 2 检查：逐章生成并核查模型收到的精确上下文 ---
  // 第 1 章生成并定稿 v1
  let gen = await call(`${base}/generate`, { method: 'POST', body: { chapterId: ch1Id, revision: book.revision } })
  assert.equal(gen.status, 200)
  book = gen.value.book
  const ch1Payload = captured.at(-1).user
  assert.equal(ch1Payload['已生效事实'].some(f => f.value.includes('账本藏在灯塔夹层')), false, '第 1 章已生效事实不应包含第 3 章秘密')
  assert.equal(ch1Payload['已生效事实'].some(f => f.value === '彼此信任的搭档'), true)
  assert.equal(ch1Payload['已生效事实'].some(f => f.value.includes('彻底反目')), false, '第 1 章不应包含第 4 章关系反转')
  // 重点检查：全书大纲与角色档案自由文本确实原样传给了模型（存在后期秘密提前暴露给模型的风险）
  assert.match(ch1Payload['项目设定与长期计划'].outline, /第 3 章林深才会发现账本藏在灯塔夹层/)
  assert.match(ch1Payload['出场人物'][0].profile, /第 3 章揭开灯塔夹层秘密/)

  await patch({ action: 'finalize', id: ch1Id, text: '雾夜码头，林深把银怀表放进大衣内袋。', summary: '林深收下银怀表。' })

  // 第 2 章生成、审稿并定稿 v1
  gen = await call(`${base}/generate`, { method: 'POST', body: { chapterId: ch2Id, revision: book.revision } })
  assert.equal(gen.status, 200)
  book = gen.value.book
  const ch2Payload = captured.at(-1).user
  assert.equal(ch2Payload['已生效事实'].some(f => f.value.includes('账本藏在灯塔夹层')), false, '第 2 章已生效事实不应包含第 3 章秘密')
  assert.equal(ch2Payload['前文定稿'].length, 1)
  assert.equal(ch2Payload['前文定稿'][0].sourceId, 'final-1-1')

  // 审稿检测：第 2 章若提前写出秘密，应返回可核验的证据并过滤掉臆测项
  const ch2Review = await call(`${base}/review`, {
    method: 'POST',
    body: { chapterId: ch2Id, revision: book.revision, text: '林深早已知道账本藏在灯塔夹层，却按兵不动。' },
  })
  assert.equal(ch2Review.status, 200)
  assert.equal(ch2Review.value.review.issues.length, 1)
  assert.equal(ch2Review.value.review.omitted, 1)
  assert.equal(ch2Review.value.review.issues[0].sourceId, 'plan')
  assert.equal(ch2Review.value.review.issues[0].sourceLabel, '本章章纲')

  // 定稿第 2 章（引用第 1 章 v1）
  await patch({ action: 'finalize', id: ch2Id, text: '林深摸了摸兜里，那枚银怀表还在他兜里。两人核对了旧值班表。', summary: '林深带银怀表与陆明核对值班表。' })

  // 第 3 章：秘密开始生效，关系仍为搭档
  gen = await call(`${base}/generate`, { method: 'POST', body: { chapterId: ch3Id, revision: book.revision } })
  assert.equal(gen.status, 200)
  book = gen.value.book
  const ch3Payload = captured.at(-1).user
  assert.equal(ch3Payload['已生效事实'].some(f => f.value.includes('账本藏在灯塔夹层')), true, '第 3 章已生效事实应包含灯塔账本秘密')
  assert.equal(ch3Payload['已生效事实'].some(f => f.value === '彼此信任的搭档'), true)
  assert.equal(ch3Payload['已生效事实'].some(f => f.value.includes('彻底反目')), false)
  await patch({ action: 'finalize', id: ch3Id, text: '林深撬开石砖，取出夹层中的账本。', summary: '林深找到夹层账本。' })

  // 第 4 章：关系反转生效，旧关系被替换
  gen = await call(`${base}/generate`, { method: 'POST', body: { chapterId: ch4Id, revision: book.revision } })
  assert.equal(gen.status, 200)
  book = gen.value.book
  const ch4Payload = captured.at(-1).user
  assert.equal(ch4Payload['已生效事实'].some(f => f.value.includes('彻底反目')), true, '第 4 章应生效关系反转')
  assert.equal(ch4Payload['已生效事实'].some(f => f.value === '彼此信任的搭档'), false, '第 4 章旧关系不应继续生效')

  const ch4Review = await call(`${base}/review`, {
    method: 'POST',
    body: { chapterId: ch4Id, revision: book.revision, text: '灯塔顶层，陆明笑着把后背交给了林深。' },
  })
  assert.equal(ch4Review.status, 200)
  assert.equal(ch4Review.value.review.issues.length, 1)
  assert.match(ch4Review.value.review.issues[0].sourceLabel, /自第 4 章生效/)
  assert.equal(ch4Review.value.review.issues[0].sourceQuote, '因账本真相彻底反目')

  // --- 场景 3：第 1 章重新定稿后，第 2 章出现复核提示，并基于新版审稿 ---
  await patch({ action: 'finalize', id: ch1Id, text: '雾夜码头，林深把黄铜指南针放进大衣内袋。', summary: '林深收下黄铜指南针。' })

  const ch2Ctx = await call(`${base}/context?chapter=${ch2Id}`)
  assert.equal(ch2Ctx.status, 200)
  assert.deepEqual(ch2Ctx.value.staleSources.map(s => s.chapterNumber), [1])
  assert.equal(ch2Ctx.value.context.history[0].sourceId, 'final-1-2')

  // 第 2 章审稿对比第 1 章 v2，能定位到银怀表 vs 黄铜指南针冲突
  const ch2ReReview = await call(`${base}/review`, {
    method: 'POST',
    body: { chapterId: ch2Id, revision: book.revision, text: '林深摸了摸兜里，那枚银怀表还在他兜里。' },
  })
  assert.equal(ch2ReReview.status, 200)
  assert.equal(ch2ReReview.value.review.issues.length, 1)
  assert.equal(ch2ReReview.value.review.issues[0].sourceId, 'final-1-2')
  assert.equal(ch2ReReview.value.review.issues[0].sourceLabel, '第 1 章定稿 · v2')

  // 第 2 章未勾选确认最新前情时，直接重定稿应返回 409
  const blocked = await call(base, {
    method: 'PATCH',
    body: { action: 'finalize', revision: book.revision, id: ch2Id, text: '林深摸了摸兜里的黄铜指南针，与陆明核对旧值班表。', summary: '已按第 1 章 v2 修订。' },
  })
  assert.equal(blocked.status, 409)
  assert.match(blocked.value.error, /前情定稿已变/)

  // 确认核对后重定稿成功，staleSources 清空
  await patch({
    action: 'finalize',
    id: ch2Id,
    text: '林深摸了摸兜里的黄铜指南针，与陆明核对旧值班表。',
    summary: '已按第 1 章 v2 修订。',
    confirmUpdatedSources: true,
  })
  const ch2CtxAfter = await call(`${base}/context?chapter=${ch2Id}`)
  assert.deepEqual(ch2CtxAfter.value.staleSources, [])
})
