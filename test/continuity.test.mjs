import assert from 'node:assert/strict'
import test from 'node:test'
import { buildContext, changeProject, continuityWarnings } from '../story.mjs'
import { sampleBook } from '../sample.mjs'

const chapter = (book, number) => book.chapters.find(item => item.number === number)
const evolve = (book, action, data) => changeProject(book, { action, ...data })

test('写旧章只读取当时生效的关系和人物知情事实', () => {
  const book = sampleBook()
  const old = buildContext(book, chapter(book, 3).id)
  const later = buildContext(book, chapter(book, 4).id)
  assert.ok(old.facts.some(fact => fact.value === '暂时合作'))
  assert.ok(!old.facts.some(fact => fact.value === '公开决裂'))
  assert.ok(later.facts.some(fact => fact.value === '公开决裂'))
  assert.ok(!later.facts.some(fact => fact.value === '暂时合作'))
  assert.ok(old.facts.some(fact => fact.kind === 'knowledge' && fact.subjectName === '沈渡'))
})

test('候选稿与手写草稿都不进入后章前情，定稿后才进入', () => {
  let book = sampleBook()
  const id = chapter(book, 3).id
  const next = chapter(book, 4).id
  book = evolve(book, 'saveDraft', { id, text: '手稿中的铜钥匙。' }).book
  book = evolve(book, 'addCandidate', { id, text: '候选稿中的铜钥匙。', contextStamp: buildContext(book, id).stamp }).book
  assert.ok(!buildContext(book, next).history.some(item => item.chapterNumber === 3))
  book = evolve(book, 'finalize', { id, text: '经过核对的铜钥匙。', summary: '沈渡拿到铜钥匙。' }).book
  const source = buildContext(book, next).history.find(item => item.chapterNumber === 3)
  assert.equal(source.excerpt, '经过核对的铜钥匙。')
  assert.equal(source.summary, '沈渡拿到铜钥匙。')
  assert.equal(source.version, 1)
})

test('重定稿后后章取用新版本，旧的候选上下文失效', () => {
  let book = sampleBook()
  const source = chapter(book, 2).id
  const next = chapter(book, 3).id
  const before = buildContext(book, next)
  book = evolve(book, 'addCandidate', { id: next, text: '沿用此前定稿的候选。', contextStamp: before.stamp }).book
  const candidate = chapter(book, 3).candidate
  book = evolve(book, 'finalize', { id: source, text: '修订版正文。', summary: '修订版摘要。' }).book
  const after = buildContext(book, next)
  const predecessor = after.history.find(item => item.chapterNumber === 2)
  assert.equal(predecessor.version, 2)
  assert.equal(predecessor.excerpt, '修订版正文。')
  assert.notEqual(after.stamp, before.stamp)
  assert.throws(() => evolve(book, 'adoptCandidate', { id: next, candidateId: candidate.id }), /上下文已变/)
  assert.equal(chapter(book, 2).versions.length, 2)
})

test('已定稿的后章保留版本，并提示它依赖了被改写的上章', () => {
  let book = sampleBook()
  book = evolve(book, 'finalize', { id: chapter(book, 3).id, text: '基于第 2 章写下的定稿。', summary: '' }).book
  book = evolve(book, 'finalize', { id: chapter(book, 2).id, text: '第 2 章的新定稿。', summary: '' }).book
  assert.deepEqual(continuityWarnings(book, chapter(book, 3).id).map(item => item.chapterNumber), [2])
  assert.equal(chapter(book, 3).versions[0].text, '基于第 2 章写下的定稿。')
})

test('记录另一条知情事实不会覆盖先前已经知道的信息', () => {
  let book = sampleBook()
  book = evolve(book, 'saveFact', { kind: 'knowledge', subjectId: 'shen', effectiveChapter: 3, value: '知道收报室换过门锁。' }).book
  book = evolve(book, 'saveFact', { kind: 'knowledge', subjectId: 'shen', effectiveChapter: 3, value: '温岚保管收报室钥匙。' }).book
  const facts = buildContext(book, chapter(book, 3).id).facts.filter(item => item.kind === 'knowledge')
  assert.deepEqual(facts.map(item => item.value), [
    '知道电报时间早于海图上记录的沉船时间。',
    '知道收报室换过门锁。',
    '温岚保管收报室钥匙。',
  ])
})

test('候选稿生成后更新了工作稿，采用时会提示重新生成', () => {
  let book = sampleBook()
  const id = chapter(book, 3).id
  book = evolve(book, 'addCandidate', { id, text: '根据此前草稿生成。', contextStamp: buildContext(book, id).stamp }).book
  const candidate = chapter(book, 3).candidate
  book = evolve(book, 'saveDraft', { id, text: '作者在生成后重写了本章。' }).book
  assert.throws(() => evolve(book, 'adoptCandidate', { id, candidateId: candidate.id }), /工作稿已修改/)
})

test('补充人物字段后仍可从旧入口编辑，细分资料进入对应章的写作上下文', () => {
  const fixture = sampleBook()
  const original = fixture.characters[0]
  const edited = evolve(fixture, 'saveCharacter', { ...original, appearance: '总戴着红框眼镜。', motivation: '想找回受损的记录。' }).book
  const saved = evolve(edited, 'saveCharacter', { ...original, role: '港口测绘员' }).book
  const author = buildContext(saved, chapter(saved, 3).id).cast.find(person => person.id === original.id)
  assert.equal(author.appearance, '总戴着红框眼镜。')
  assert.equal(author.motivation, '想找回受损的记录。')
  assert.equal(author.profile, original.profile)
  assert.equal(author.role, '港口测绘员')
})
