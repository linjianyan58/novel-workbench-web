import { createHash, randomUUID } from 'node:crypto'

export const factKinds = Object.freeze({
  relationship: '人物关系',
  knowledge: '人物知情',
  location: '所在地点',
  condition: '身体状态',
  possession: '物品归属',
})

export class StoryError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const fail = (message, status) => { throw new StoryError(message, status) }
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const trim = (value, limit, name = '内容') => {
  if (typeof value !== 'string') return ''
  const cleaned = value.trim()
  if (cleaned.length > limit) fail(`${name}最多 ${limit} 字。`)
  return cleaned
}
const requireText = (value, limit, name) => trim(value, limit, name) || fail(`请填写${name}。`)
const requireChapterNumber = value => {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1 || number > 10000) fail('章号须为 1 至 10000 之间的整数。')
  return number
}

export function newChapter(number, title = '') {
  return {
    id: randomUUID(), number, title, goal: '', beats: '', withhold: '', cast: [],
    draft: '', summary: '', draftDependencies: [], candidate: null, review: null, versions: [],
    factCandidates: [],
  }
}

export function newBook(title, genre = '') {
  return {
    id: randomUUID(), revision: 0,
    title: requireText(title, 80, '书名'), genre: trim(genre, 45, '题材'), premise: '', outline: '', world: '',
    characters: [], facts: [], chapters: [newChapter(1)],
  }
}

export function getChapter(book, id) {
  return book.chapters.find(chapter => chapter.id === id) ?? fail('该章节不存在。', 404)
}

const currentVersion = chapter => chapter.versions.at(-1)
const priorFinals = (book, chapter) => book.chapters
  .filter(item => item.number < chapter.number && currentVersion(item))
  .sort((a, b) => a.number - b.number)

function sourceVersions(book, chapter) {
  return priorFinals(book, chapter).map(item => ({
    chapterNumber: item.number,
    chapterId: item.id,
    versionId: currentVersion(item).id,
    version: currentVersion(item).version,
  }))
}

function changedSources(book, chapter, dependencies) {
  const actual = new Map(sourceVersions(book, chapter).map(source => [source.chapterId, source.versionId]))
  return dependencies.filter(source => actual.get(source.chapterId) !== source.versionId)
}

export function continuityWarnings(book, chapterId) {
  const chapter = getChapter(book, chapterId)
  return changedSources(book, chapter, currentVersion(chapter)?.dependencies ?? [])
}

const independentTopics = new Set(['knowledge', 'possession'])
const factKey = fact => JSON.stringify([
  fact.kind, fact.subjectId, fact.targetId,
  independentTopics.has(fact.kind) ? fact.topic || fact.value : null,
])

function activeFacts(book, chapter, eligible, relevant) {
  const active = new Map()
  for (const fact of book.facts) {
    if (fact.effectiveChapter > chapter.number || !eligible.has(fact.subjectId)) continue
    if (fact.targetId && !eligible.has(fact.targetId)) continue
    if (!relevant.has(fact.subjectId) && !relevant.has(fact.targetId)) continue
    const key = factKey(fact)
    const current = active.get(key)
    if (!current || current.effectiveChapter <= fact.effectiveChapter) active.set(key, fact)
  }
  return [...active.values()].map(fact => ({
    ...fact,
    subjectName: eligible.get(fact.subjectId).name,
    targetName: eligible.get(fact.targetId)?.name,
  }))
}

function historyFor(book, chapter, selectedNames) {
  const available = priorFinals(book, chapter).toReversed()
  const recent = available.slice(0, 3)
  const terms = [...new Set([...selectedNames, ...chapter.beats.matchAll(/[\p{Script=Han}]{2}|[A-Za-z]{3,}/gu)].map(term => typeof term === 'string' ? term : term[0]))].slice(0, 32)
  const older = available.slice(3).map(item => {
    const version = currentVersion(item)
    const content = [item.title, version.summary, version.text].join('\n')
    const matches = terms.filter(term => content.includes(term))
    return { item, matches }
  }).filter(entry => entry.matches.length > 0)
    .sort((a, b) => b.matches.length - a.matches.length || b.item.number - a.item.number).slice(0, 4)

  return [...recent.map(item => ({ item, matches: [] })), ...older].map(({ item, matches }) => {
    const version = currentVersion(item)
    const firstMatch = matches.map(term => version.text.indexOf(term)).find(index => index >= 0)
    const excerpt = firstMatch === undefined ? version.text.slice(-1600) : version.text.slice(Math.max(0, firstMatch - 350), firstMatch + 750)
    return {
      sourceId: `final-${item.number}-${version.version}`, chapterId: item.id, chapterNumber: item.number,
      title: version.title ?? item.title, version: version.version,
      excerpt, summary: version.summary,
    }
  })
}

export function buildContext(book, chapterId) {
  const chapter = getChapter(book, chapterId)
  const eligible = new Map(book.characters.filter(person => person.introducedChapter <= chapter.number).map(person => [person.id, person]))
  const cast = chapter.cast.flatMap(id => eligible.has(id) ? [eligible.get(id)] : [])
  const facts = activeFacts(book, chapter, eligible, new Set(cast.map(person => person.id)))
  const history = historyFor(book, chapter, cast.map(person => person.name))
  const project = { title: book.title, genre: book.genre, premise: book.premise, outline: book.outline, world: book.world }
  const plan = { number: chapter.number, title: chapter.title, goal: chapter.goal, beats: chapter.beats, withhold: chapter.withhold }
  const warnings = []
  const future = book.characters.filter(person => chapter.cast.includes(person.id) && !eligible.has(person.id))
  if (future.length) warnings.push(`本章名单里有尚未登场的人物，已从生成资料中排除：${future.map(person => person.name).join('、')}。`)
  if (chapter.number > 1 && !history.some(item => item.chapterNumber === chapter.number - 1)) warnings.push(`第 ${chapter.number - 1} 章暂无定稿，本次前情缺少紧邻章节。`)
  const sourceRefs = sourceVersions(book, chapter)
  const input = { project, plan, cast, facts, history }
  return { ...input, warnings, sourceRefs, stamp: hash({ input, sourceRefs }) }
}

function validateFactInput(book, input) {
  const { kind, subjectId } = input
  const targetId = kind === 'relationship' ? input.targetId : null
  if (!Object.hasOwn(factKinds, kind)) fail('请选择事实类型。')
  const subject = book.characters.find(person => person.id === subjectId)
  const target = book.characters.find(person => person.id === targetId)
  if (!subject || kind === 'relationship' && (!target || target.id === subject.id)) fail('请选择有效的人物。')
  const effectiveChapter = requireChapterNumber(input.effectiveChapter)
  if (effectiveChapter < Math.max(subject.introducedChapter, target?.introducedChapter ?? 1)) fail('生效章须在涉及的人物登场之后或同章。')
  const value = requireText(input.value, 1500, '事实内容')
  const topic = independentTopics.has(kind) ? trim(input.topic, 100, '事实主题') : ''
  return { kind, subjectId, targetId, effectiveChapter, topic, value }
}

function upsertFact(book, fact) {
  const previous = book.facts.find(item => item.effectiveChapter === fact.effectiveChapter && factKey(item) === factKey(fact))
  const saved = { id: previous?.id ?? randomUUID(), ...fact }
  upsert(book.facts, saved)
  return saved
}

function upsert(list, value) {
  const index = list.findIndex(item => item.id === value.id)
  if (index < 0) list.push(value)
  else list[index] = value
}

export function changeProject(current, input) {
  const book = structuredClone(current)
  const { action, id } = input
  let result
  switch (action) {
    case 'updateBook': {
      book.title = requireText(input.title, 80, '书名')
      book.genre = trim(input.genre, 45, '题材')
      book.premise = trim(input.premise, 2000, '故事前提')
      book.outline = trim(input.outline, 16000, '全书大纲')
      book.world = trim(input.world, 16000, '世界规则')
      break
    }
    case 'addChapter': {
      const number = requireChapterNumber(Math.max(0, ...book.chapters.map(item => item.number)) + 1)
      const chapter = newChapter(number, trim(input.title, 100, '章名'))
      book.chapters.push(chapter)
      result = chapter.id
      break
    }
    case 'savePlan': {
      const chapter = getChapter(book, id)
      chapter.title = trim(input.title, 100, '章名')
      chapter.goal = trim(input.goal, 2500, '本章目标')
      chapter.beats = trim(input.beats, 8000, '情节点')
      chapter.withhold = trim(input.withhold, 2500, '暂缓揭示')
      if (!Array.isArray(input.cast)) fail('请使用有效的出场人物名单。')
      const ids = new Set(book.characters.map(person => person.id))
      if (input.cast.some(personId => !ids.has(personId))) fail('出场名单包含不存在的人物。')
      chapter.cast = [...new Set(input.cast)]
      break
    }
    case 'saveCharacter': {
      const name = requireText(input.name, 50, '人物名')
      if (id && !book.characters.some(person => person.id === id)) fail('该人物不存在。', 404)
      if (book.characters.some(person => person.name === name && person.id !== id)) fail('已有同名人物。')
      const previous = book.characters.find(person => person.id === id)
      const fields = { gender: ['性别', 30], age: ['年龄', 30], appearance: ['外貌', 2500], personality: ['性格', 2500],
        background: ['背景', 4000], motivation: ['动机', 2500], abilities: ['能力', 2500], arc: ['成长轨迹', 2500] }
      const details = Object.fromEntries(Object.entries(fields).map(([key, [label, limit]]) =>
        [key, trim(input[key] ?? previous?.[key], limit, label)]))
      upsert(book.characters, { id: id || randomUUID(), name, role: trim(input.role, 80, '身份'), ...details,
        profile: trim(input.profile, 5000, '人物小传'), introducedChapter: requireChapterNumber(input.introducedChapter) })
      break
    }
    case 'saveFact': {
      upsertFact(book, validateFactInput(book, input))
      break
    }
    case 'setFactCandidates': {
      const chapter = getChapter(book, id)
      const latest = currentVersion(chapter)
      if (!latest || latest.id !== input.versionId) fail('定稿版本已变化，请重新提取。', 409)
      if (!Array.isArray(input.candidates)) fail('候选事实列表格式无效。')
      chapter.factCandidates = input.candidates.map(item => {
        const validated = validateFactInput(book, item)
        const evidence = requireText(item.evidence, 500, '原文证据')
        if (!latest.text.includes(evidence)) fail('原文证据未在当前定稿中找到。')
        return {
          id: randomUUID(),
          versionId: latest.id,
          version: latest.version,
          ...validated,
          evidence,
          status: 'pending',
        }
      })
      break
    }
    case 'updateFactCandidate': {
      const chapter = getChapter(book, id)
      const candidates = chapter.factCandidates ?? (chapter.factCandidates = [])
      const item = candidates.find(entry => entry.id === input.candidateId)
      if (!item) fail('该事实候选不存在。', 404)
      if (item.status !== 'pending') fail('只能编辑待处理的事实候选。', 409)
      const validated = validateFactInput(book, input)
      Object.assign(item, validated)
      break
    }
    case 'confirmFactCandidate': {
      const chapter = getChapter(book, id)
      const candidates = chapter.factCandidates ?? (chapter.factCandidates = [])
      const item = candidates.find(entry => entry.id === input.candidateId)
      if (!item) fail('该事实候选不存在。', 404)
      if (item.status !== 'pending') fail('该事实候选已处理。', 409)
      const saved = upsertFact(book, validateFactInput(book, item))
      item.status = 'confirmed'
      item.factId = saved.id
      result = saved.id
      break
    }
    case 'rejectFactCandidate': {
      const chapter = getChapter(book, id)
      const candidates = chapter.factCandidates ?? (chapter.factCandidates = [])
      const item = candidates.find(entry => entry.id === input.candidateId)
      if (!item) fail('该事实候选不存在。', 404)
      if (item.status !== 'pending') fail('该事实候选已处理。', 409)
      item.status = 'rejected'
      break
    }
    case 'saveDraft': {
      const chapter = getChapter(book, id)
      const draft = trim(input.text, 90000, '正文')
      if (!chapter.draft && draft) chapter.draftDependencies = sourceVersions(book, chapter)
      chapter.draft = draft
      chapter.summary = trim(input.summary, 2000, '定稿摘要')
      break
    }
    case 'addCandidate': {
      const chapter = getChapter(book, id)
      const context = buildContext(book, id)
      if (input.contextStamp !== context.stamp) fail('写作资料已变，请重新生成。', 409)
      chapter.candidate = {
        id: randomUUID(), contextStamp: input.contextStamp, draftStamp: hash(chapter.draft),
        text: requireText(input.text, 90000, '候选正文'),
      }
      break
    }
    case 'adoptCandidate': {
      const chapter = getChapter(book, id)
      if (!chapter.candidate || chapter.candidate.id !== input.candidateId) fail('该候选稿已变更，请刷新。', 409)
      const context = buildContext(book, id)
      if (chapter.candidate.contextStamp !== context.stamp) fail('候选稿的上下文已变，请根据当前前情重新生成。', 409)
      if (chapter.candidate.draftStamp !== hash(chapter.draft)) fail('生成后工作稿已修改，请根据最新正文重新生成。', 409)
      chapter.draft = chapter.candidate.text
      chapter.draftDependencies = context.sourceRefs
      chapter.candidate = null
      break
    }
    case 'finalize': {
      const chapter = getChapter(book, id)
      const text = requireText(input.text, 90000, '正文')
      const summary = trim(input.summary, 2000, '定稿摘要')
      const latest = currentVersion(chapter)
      if (latest?.text === text && latest.summary === summary) fail('正文和摘要与现有定稿相同。')
      const sourcesChanged = changedSources(book, chapter, chapter.draftDependencies)
      if (sourcesChanged.length && input.confirmUpdatedSources !== true) {
        fail(`前情定稿已变（第 ${sourcesChanged.map(source => source.chapterNumber).join('、')} 章），请核对后确认定稿。`, 409)
      }
      const dependencies = sourceVersions(book, chapter)
      chapter.versions.push({
        id: randomUUID(), version: (latest?.version ?? 0) + 1, title: chapter.title, text, summary, dependencies,
        createdAt: new Date().toISOString(),
      })
      chapter.draft = text
      chapter.summary = summary
      chapter.draftDependencies = dependencies
      break
    }
    default: fail('未知的操作。')
  }
  book.revision += 1
  return { book, result }
}
