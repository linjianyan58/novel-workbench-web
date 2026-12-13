const app = document.querySelector('#app')
const dialog = document.querySelector('#dialog')
const notice = document.querySelector('#notice')
const state = {
  auth: { enabled: false, authenticated: true },
  books: [], book: null, chapterId: null, draft: '', context: null, staleSources: [], review: null,
  model: null, view: 'write', tab: 'context', busy: false, sideOpen: false, contextOpen: false,
  tabs: [], blueprintId: null, blueprintContext: null, writeOptions: false, planEdits: new Map(), inspectorHidden: false, personId: null, personTab: 'profile', factOmitted: new Map(),
}
const factLabels = { relationship: '人物关系', knowledge: '人物知情', location: '所在地点', condition: '身体状态', possession: '物品归属' }
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
const chapter = () => state.book?.chapters.find(item => item.id === state.chapterId)
const last = item => item.versions.at(-1)
const title = item => item?.title || '未命名章节'
const dirty = () => state.draft !== chapter()?.draft && Boolean(chapter())
const count = text => [...text.replace(/\s/gu, '')].length
const base = () => `/api/books/${encodeURIComponent(state.book.id)}`
const button = (label, action, style = '', extra = '') => `<button type="button" class="btn ${style}" data-action="${action}" ${extra}>${label}</button>`
const glyph = name => `<svg class="glyph" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="/paper-icons.svg#${name}"></use></svg>`
const viewLabels = { setup:'设定', outline:'架构', blueprint:'蓝图', write:'正文', characters:'角色名单', history:'版本历史' }
const blueprintChapter = () => state.book.chapters.find(item => item.id === state.blueprintId) ?? chapter()
const currentTab = () => state.view === 'write' ? `write:${state.chapterId}` : state.view
function markView(view) {
  state.view = view
  const key = currentTab()
  if (!state.tabs.includes(key)) state.tabs.push(key)
}
function tabTitle(key) {
  if (!key.startsWith('write:')) return viewLabels[key]
  const item = state.book.chapters.find(item => item.id === key.slice(6))
  return item ? `第 ${item.number} 章 · ${title(item)}` : '正文'
}
const field = (label, name, value = '', options = {}) => {
  const { type = 'text', required = false, placeholder = '', hint = '', rows = 4, max = 16000, min = 1 } = options
  const id = `field-${name}`
  const common = `id="${id}" name="${name}" ${required ? 'required' : ''} placeholder="${esc(placeholder)}"`
  return `<div class="field"><label for="${id}">${esc(label)}</label>${
    type === 'textarea'
      ? `<textarea ${common} rows="${rows}" maxlength="${max}">${esc(value)}</textarea>`
      : `<input ${common} type="${type}" value="${esc(value)}" ${type === 'number' ? `min="${min}" max="${max}"` : `maxlength="${max}"`}>`
  }${hint ? `<small>${esc(hint)}</small>` : ''}</div>`
}
const select = (label, name, options, current = '', attrs = '') => `<div class="field">
  <label for="field-${name}">${label}</label><select id="field-${name}" name="${name}" ${attrs}>${
    options.map(([value, text]) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(text)}</option>`).join('')
  }</select></div>`

let noticeTimer
function notify(message, error = false) {
  clearTimeout(noticeTimer)
  notice.textContent = message
  notice.dataset.error = String(error)
  notice.hidden = false
  noticeTimer = setTimeout(() => { notice.hidden = true }, error ? 6500 : 2800)
}

async function api(path, method = 'GET', data) {
  const response = await fetch(path, {
    method,
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
  })
  const result = await response.json()
  if (response.status === 401 && result.authRequired) {
    state.auth = { enabled: true, authenticated: false }
    state.book = null
    if (dialog.open) dialog.close()
    render()
  }
  if (!response.ok) throw new Error(result.error || '工作台暂不可用。')
  return result
}

async function refreshContext() {
  if (!state.book || !chapter()) return
  const id = state.chapterId
  const bookId = state.book.id
  const result = await api(`${base()}/context?chapter=${encodeURIComponent(id)}`)
  if (id !== state.chapterId || bookId !== state.book.id) return
  state.context = result.context
  state.staleSources = result.staleSources
}

function updateBook(book, updateDraft = false) {
  state.book = book
  if (updateDraft) state.draft = chapter()?.draft ?? ''
  state.books = state.books.map(item => item.id === book.id ? { id: book.id, title: book.title, genre: book.genre } : item)
}

async function change(action, payload, { updateDraft = false } = {}) {
  const result = await api(base(), 'PATCH', { action, revision: state.book.revision, ...payload })
  updateBook(result.book, updateDraft)
  await refreshContext()
  return result.result
}

async function saveDraft() {
  if (!dirty()) return
  await change('saveDraft', { id: state.chapterId, text: state.draft, summary: chapter().summary }, { updateDraft: true })
}

function remember() {
  localStorage.setItem('novelweb:book', state.book.id)
  localStorage.setItem(`novelweb:chapter:${state.book.id}`, state.chapterId)
}

async function openBook(id) {
  if (state.book && state.book.id !== id) {
    for (const [chapterId, plan] of state.planEdits) {
      await change('savePlan', { ...plan, id: chapterId })
      state.planEdits.delete(chapterId)
    }
  }
  const result = await api(`/api/books/${encodeURIComponent(id)}`)
  state.book = result.book
  const remembered = localStorage.getItem(`novelweb:chapter:${id}`)
  state.chapterId = state.book.chapters.find(item => item.id === remembered)?.id
    ?? state.book.chapters.find(item => item.draft && !last(item))?.id
    ?? state.book.chapters[0]?.id
  state.draft = chapter()?.draft ?? ''
  state.tabs = []
  state.planEdits.clear()
  state.factOmitted.clear()
  state.blueprintId = state.chapterId
  state.personId = null
  state.writeOptions = false
  markView('write')
  state.tab = 'context'
  state.context = null
  state.staleSources = []
  state.review = null
  state.sideOpen = false
  remember()
  await refreshContext()
}

async function selectChapter(id) {
  if (id !== state.chapterId) {
    await saveDraft()
    state.chapterId = id
    state.draft = chapter()?.draft ?? ''
    state.review = null
    state.context = null
    state.staleSources = []
    remember()
    await refreshContext()
  }
  markView('write')
  state.tab = 'context'
  state.sideOpen = false
}

function stageStatus(item) {
  const final = last(item)
  if (final && item.draft === final.text) return ['已定稿', 'final']
  if (item.draft) return [final ? '待重定稿' : '草稿', 'draft']
  if (item.candidate) return ['有候选稿', 'draft']
  return ['待写', '']
}

function stageNav(view, text, summary, kind) {
  const active = view === state.view || view === 'outline' && state.view === 'characters'
  return `<button type="button" class="nav-btn stage-nav" data-action="view" data-id="${view}" aria-current="${active ? 'page' : 'false'}">
    <span class="stage-mark ${kind}">${kind === 'done' ? glyph('Check') : ''}</span>
    <span class="stage-name">${text}</span><span class="stage-summary">${summary}</span>
  </button>`
}

function renderChapterList(selected, action, compact = false) {
  return `<div class="chapter-list ${compact ? 'chapter-list-compact' : ''}">${state.book.chapters.map(item => {
    const [label, kind] = stageStatus(item)
    return `<button type="button" class="chapter" data-action="${action}" data-id="${esc(item.id)}" aria-current="${item.id === selected}">
      <span class="number">${item.number}</span><span class="name">${esc(title(item))}</span>
      <span class="small-status ${kind}">${compact && kind === 'final' ? '<span class="final-dot" aria-label="已定稿"></span>' : label}</span></button>`
  }).join('')}</div>`
}

function renderSidebar() {
  const book = state.book
  const ready = [book.premise, book.characters.length, book.world, book.outline].filter(Boolean).length
  const finalCount = book.chapters.filter(item => last(item)).length
  return `<aside class="sidebar ${state.sideOpen ? 'mobile-open' : ''}" aria-label="作品导航">
    <p class="spine-label">创作流程</p>
    <nav class="nav" aria-label="创作流程">
      ${stageNav('setup', '设定', book.genre ? '完成' : '待填写', book.genre ? 'done' : 'todo')}
      ${stageNav('outline', '架构', `${ready} / 4`, ready === 4 ? 'done' : ready ? 'progress' : 'todo')}
      ${stageNav('blueprint', '蓝图', `${book.chapters.length} 章`, book.chapters.some(item => item.goal || item.beats) ? 'done' : 'todo')}
      ${stageNav('write', '正文', `${finalCount} / ${book.chapters.length} 定稿`, finalCount ? 'progress' : 'todo')}
    </nav>
    ${state.view === 'write' ? renderChapterList(state.chapterId, 'chapter', true) : ''}
    <p class="spine-label resources-label">作品资料</p>
    <nav class="nav resources-nav" aria-label="作品资料">
      <button type="button" class="nav-btn" data-action="view" data-id="characters" aria-current="${state.view === 'characters' ? 'page' : 'false'}">${glyph('GitBranch')}<span>人物与关系</span></button>
      <button type="button" class="nav-btn" data-action="showContext">${glyph('BookOpen')}<span>写作上下文</span></button>
      <button type="button" class="nav-btn" data-action="view" data-id="history" aria-current="${state.view === 'history' ? 'page' : 'false'}">${glyph('History')}<span>版本历史</span></button>
    </nav>
    <div class="sidebar-bottom">
      <button class="nav-btn" type="button" data-action="model">${glyph('Settings')}<span>模型设置</span></button>
      ${state.auth?.enabled ? `<button class="nav-btn" type="button" data-action="changePassword">${glyph('Lock')}<span>修改密码</span></button>
      <button class="nav-btn" type="button" data-action="logout">${glyph('LogOut')}<span>退出登录</span></button>` : ''}
    </div>
  </aside>`
}

function renderTabs() {
  return `<div class="workspace-tabs" aria-label="已打开的页面">${state.tabs.map(key => `<div class="workspace-tab ${key === currentTab() ? 'selected' : ''}">
    <button type="button" class="tab-name" data-action="openTab" data-id="${esc(key)}" aria-current="${key === currentTab() ? 'page' : 'false'}">${esc(tabTitle(key))}</button>
    <button type="button" class="tab-close" data-action="closeTab" data-id="${esc(key)}" aria-label="关闭「${esc(tabTitle(key))}」">${glyph('X')}</button>
  </div>`).join('')}</div>`
}

function renderFacts(context) {
  if (!context.cast.length) return '<p class="empty">在章纲中指定出场人物后，这里会显示他们在本章可用的设定。</p>'
  return `<div class="stack">${context.cast.map(person => {
    const facts = context.facts.filter(fact => fact.subjectId === person.id)
    return `<article class="context-card">
      <h3>${esc(person.name)}${person.role ? ` <span class="meta">· ${esc(person.role)}</span>` : ''}</h3>
      ${person.profile ? `<p>${esc(person.profile)}</p>` : ''}
      ${facts.map(fact => `<p><span class="subject">${esc(factLabels[fact.kind])}${fact.targetName ? ` · ${esc(fact.targetName)}` : ''}${fact.topic ? ` · ${esc(fact.topic)}` : ''}</span>
        <span class="meta">· 第 ${fact.effectiveChapter} 章起</span><br>${esc(fact.value)}</p>`).join('')}
    </article>`
  }).join('')}
  ${context.facts.filter(fact => !context.cast.some(person => person.id === fact.subjectId)).map(fact =>
    `<article class="context-card"><h3>${esc(fact.subjectName)} · ${esc(fact.targetName)}</h3><p>${esc(fact.value)}</p><p class="meta">第 ${fact.effectiveChapter} 章起</p></article>`).join('')}</div>`
}

function renderContext(item, context = state.context) {
  if (!context) return '<p class="empty" role="status">正在读取本章资料…</p>'
  const plan = context.plan
  return `<div class="context-heading"><h2>第 ${item.number} 章可用资料</h2><span class="context-badge">按本章取值</span></div>
    ${context.warnings.map(warning => `<div class="warning">${esc(warning)}</div>`).join('')}
    <section class="inspector-section" aria-label="本章章纲">
      <div class="context-card">
        <div class="context-heading"><h3>本章章纲</h3>${button('编辑','plan','small link',`data-chapter="${esc(item.id)}"`)}</div>
        <p class="plan-text">${esc(plan.goal || '尚未设置本章目标。')}</p>
        ${plan.beats ? `<p class="plan-text">${esc(plan.beats)}</p>` : ''}
        ${plan.withhold ? `<p><strong>暂缓揭示</strong><br>${esc(plan.withhold)}</p>` : ''}
        ${context.project.outline || context.project.world ? `<details><summary>全书大纲与世界规则</summary><blockquote>${esc([context.project.outline, context.project.world].filter(Boolean).join('\n\n'))}</blockquote></details>` : ''}
      </div>
    </section>
    <section class="inspector-section" aria-label="人物状态与关系"><h3>人物状态与关系</h3>${renderFacts(context)}</section>
    <section class="inspector-section" aria-label="已定稿前情"><h3>已定稿前情</h3>
    ${context.history.length ? `<div class="stack">${context.history.map(source => `<article class="context-card">
      <h3>第 ${source.chapterNumber} 章 · ${esc(source.title || '未命名章节')} <span class="meta">v${source.version}</span></h3>
      ${source.summary ? `<p>${esc(source.summary)}</p>` : ''}
      <details><summary>查看定稿摘录</summary><blockquote>${esc(source.excerpt)}</blockquote></details>
    </article>`).join('')}</div>` : '<p class="empty">目前没有更早的定稿。</p>'}
    </section>`
}

function renderReview() {
  if (!state.review) return `<p class="empty">对照本章章纲和已生效事实审稿，查看草稿原句与对应来源。</p>${button('检查当前草稿', 'review', 'primary')}`
  const { issues, omitted, text } = state.review
  return `<div class="context-heading"><h2>${issues.length ? `${issues.length} 条有原文依据的问题` : '本次未发现可定位的冲突'}</h2></div>
    ${text !== state.draft ? '<div class="warning">草稿已修改，下面是修改前的审稿结果。</div>' : ''}
    ${omitted ? `<p class="empty">${omitted} 条模型判断未通过原文核验。</p>` : ''}
    ${issues.map(issue => `<article class="context-card">
      <h3>${issue.severity === 'high' ? '优先核对' : '待核对'}</h3>
      <p>${esc(issue.description)}</p><blockquote class="review-quote">${esc(issue.quote)}</blockquote>
      <p class="meta">${esc(issue.sourceLabel)}</p><blockquote>${esc(issue.sourceQuote)}</blockquote>
    </article>`).join('')}
    ${button('重新检查', 'review')}`
}

function renderFactCandidates(item) {
  const latest = last(item)
  if (!latest) {
    return '<p class="empty">请先确认本章定稿。定稿后可从原文提取人物知情、关系变化等事实候选，经你确认后写入时间线。</p>'
  }
  const candidates = item.factCandidates ?? []
  const pending = candidates.filter(entry => entry.status === 'pending')
  const settled = candidates.filter(entry => entry.status !== 'pending')
  const omitted = state.factOmitted.get(item.id) ?? 0
  const staleVersion = candidates.length > 0 && candidates[0].versionId !== latest.id
  const nameOf = id => state.book.characters.find(person => person.id === id)?.name || '未知人物'
  const renderCard = entry => {
    const targetName = entry.targetId ? nameOf(entry.targetId) : ''
    const statusBadge = entry.status === 'confirmed'
      ? '<span class="status final">已确认</span>'
      : entry.status === 'rejected'
        ? '<span class="status">已驳回</span>'
        : `<span class="status">第 ${entry.effectiveChapter} 章起</span>`
    return `<article class="context-card fact-candidate ${entry.status !== 'pending' ? 'fact-settled' : ''}">
      <div class="context-heading">
        <h3>${esc(factLabels[entry.kind] || entry.kind)} · ${esc(nameOf(entry.subjectId))}${targetName ? ` → ${esc(targetName)}` : ''}${entry.topic ? ` · ${esc(entry.topic)}` : ''}</h3>
        ${statusBadge}
      </div>
      <p>${esc(entry.value)}</p>
      ${entry.status !== 'pending' ? `<p class="meta">生效章号：第 ${entry.effectiveChapter} 章起</p>` : ''}
      <p class="meta">原文证据（定稿 v${entry.version}）</p>
      <blockquote>${esc(entry.evidence)}</blockquote>
      ${entry.status === 'pending' ? `<div class="actions candidate-actions">
        ${button('确认写入', 'confirmFact', 'primary small', `data-id="${esc(entry.id)}" ${state.busy ? 'disabled' : ''}`)}
        ${button('编辑', 'editFactCandidate', 'small', `data-id="${esc(entry.id)}" ${state.busy ? 'disabled' : ''}`)}
        ${button('驳回', 'rejectFact', 'small subtle', `data-id="${esc(entry.id)}" ${state.busy ? 'disabled' : ''}`)}
      </div>` : ''}
    </article>`
  }
  return `<div class="context-heading"><h2>从定稿提取事实</h2><span class="context-badge">定稿 v${latest.version}</span></div>
    ${button(state.busy ? '正在提取…' : (candidates.length ? '重新提取事实' : `从定稿 v${latest.version} 提取事实`), 'extractFacts', 'primary', state.busy ? 'disabled' : '')}
    ${staleVersion ? `<div class="warning">以下候选提取自定稿 v${candidates[0].version}，当前最新定稿为 v${latest.version}，建议重新提取。</div>` : ''}
    ${omitted ? `<p class="empty">${omitted} 条模型提案未通过原文证据或人物核验，已忽略。</p>` : ''}
    ${!candidates.length ? `<p class="empty">点击上方按钮，从定稿 v${latest.version} 提取人物事实候选。只有确认后的事实才会写入时间线并进入后续章节上下文。</p>` : ''}
    ${pending.length ? `<section class="inspector-section" aria-label="待确认事实候选"><h3>待确认（${pending.length}）</h3><div class="stack">${pending.map(renderCard).join('')}</div></section>` : ''}
    ${settled.length ? `<section class="inspector-section" aria-label="已处理事实候选"><h3>已处理（${settled.length}）</h3><div class="stack">${settled.map(renderCard).join('')}</div></section>` : ''}`
}

function renderVersions(item) {
  return item.versions.length ? item.versions.toReversed().map((version, index) => `<article class="context-card">
    <div class="context-heading"><h3>定稿 v${version.version}</h3><div class="actions">${index === 0 ? button('提取人物事实','showFacts','small link') : ''}${button('查看正文','version','small link',`data-id="${esc(version.id)}"`)}</div></div>
    <p class="meta">${new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(version.createdAt))}</p>
    ${version.summary ? `<p>${esc(version.summary)}</p>` : ''}</article>`).join('') : '<p class="empty">确认定稿之后，版本会保存在这里。</p>'
}

function renderInspector(item) {
  const pendingCount = (item.factCandidates ?? []).filter(entry => entry.status === 'pending').length
  return `<aside class="inspector ${state.contextOpen ? 'mobile-open' : ''}" aria-label="本章资料">
    <div class="tabbar" role="group" aria-label="章节工具">
    ${[['context','写作上下文'],['review','一致性审稿'],['facts', pendingCount ? `事实提取·${pendingCount}` : '事实提取'],['versions','定稿版本']].map(([id, label]) =>
      `<button class="tab" type="button" data-action="tab" data-id="${id}" aria-pressed="${state.tab === id}">${label}</button>`).join('')}
    ${button(glyph('X'), 'closeInspector', 'icon subtle', 'aria-label="关闭本章资料"')}
    </div><div class="inspector-content">${state.tab === 'review' ? renderReview() : state.tab === 'facts' ? renderFactCandidates(item) : state.tab === 'versions' ? renderVersions(item) : renderContext(item)}</div>
  </aside>`
}

function renderWrite(item) {
  const candidate = item.candidate
  const [label, kind] = stageStatus(item)
  const stale = candidate && state.context && candidate.contextStamp !== state.context.stamp
  const stage = last(item) && item.draft === last(item).text ? 3 : candidate ? 2 : state.review ? 1 : 0
  return `<div class="write-grid ${state.inspectorHidden ? 'sheet-closed' : ''}">
    <section class="manuscript-area" aria-label="章节正文">
      ${state.staleSources.length ? `<div class="warning alerts">第 ${state.staleSources.map(source => source.chapterNumber).join('、')} 章已重定稿。本章旧定稿依赖了旧版本，修订前请核对前情。</div>` : ''}
      <article class="paper">
        <div class="paper-top"><span class="chapter-number">${item.number}</span><span class="chapter-index">第 ${item.number} 章</span></div>
        <div class="paper-title"><h1>${esc(title(item))}</h1>
          ${button(`${label}${last(item) ? ` · v${last(item).version}` : ''} ${glyph('ChevronDown')}`,'showVersions','small version-chip')}</div>
        <div class="life" aria-label="章节进度">${['写作','审稿','修稿','定稿'].map((name, index) =>
          `<span class="${index === stage ? 'now' : index < stage ? 'past' : ''}">${name}</span>`).join('')}</div>
        <div class="paper-actions">
          ${button(glyph('PenLine') + (state.busy ? '正在处理…' : '生成候选稿'),'generate','primary', state.busy ? 'disabled' : '')}
          ${button('审稿','showReview')}
          ${button('保存草稿','saveDraft','',state.busy ? 'disabled' : '')}
          ${button('确认定稿','finalize','',state.busy ? 'disabled' : '')}
          ${button(glyph('PanelRight'),'toggleContext','icon subtle',`aria-label="本章资料" aria-expanded="${window.innerWidth > 1060 ? !state.inspectorHidden : state.contextOpen}"`)}
          ${button('编辑章纲','plan','small subtle')}
        </div>
        <textarea class="editor" id="draft" aria-label="正文草稿" placeholder="在这里写正文，或生成一版候选稿。" spellcheck="false" maxlength="90000" ${state.busy ? 'readonly' : ''}>${esc(state.draft)}</textarea>
        <div class="paper-foot"><span class="wc" id="word-count">${count(state.draft)} 字</span></div>
        ${candidate ? `<section class="candidate" aria-label="AI 候选稿"><h2>AI 候选稿</h2>
          ${stale ? '<p class="warning">生成后写作资料已变化，请基于当前资料重新生成。</p>' : '<p class="meta">采用后进入工作稿。确认定稿后才会供后续章节引用。</p>'}
          <pre>${esc(candidate.text)}</pre><div class="actions">${button('采用到工作稿','adopt','primary', stale || state.busy ? 'disabled' : '')}</div></section>` : ''}
      </article>
    </section>
    ${renderInspector(item)}
  </div>`
}

function renderSetup() {
  const book = state.book
  return `<div class="panel-view"><div class="panel-inner">
    <div class="panel-intro"><div><p class="eyebrow">第一步 · 设定</p><h1>作品设定</h1></div>
      ${button('下一步：架构', 'view','primary','data-id="outline"')}</div>
    <form class="settings-card" data-form="outline">
      <div class="field-grid">${field('书名','title',book.title,{required:true,max:80})}${field('题材','genre',book.genre,{max:45})}</div>
      ${field('故事前提','premise',book.premise,{type:'textarea',rows:3,max:2000})}
      ${field('世界观','world',book.world,{type:'textarea',rows:4})}
      ${field('情节大纲','outline',book.outline,{type:'textarea',rows:5})}
      <button type="submit" class="btn primary">${glyph('Save')}保存设定</button>
    </form>
  </div></div>`
}

function renderOutline() {
  const book = state.book
  const rows = [
    ['i','故事前提','premise',book.premise],
    ['ii','角色名单','characters',book.characters.length ? `${book.characters.length} 位角色：${book.characters.map(person => person.name).join('、')}` : '添加本书的主要人物。'],
    ['iii','世界观','world',book.world],
    ['iv','情节大纲','outline',book.outline],
  ]
  return `<div class="panel-view"><div class="panel-inner">
    <div class="panel-intro arch-intro"><div><p class="eyebrow">架构 · ${[book.premise,book.characters.length,book.world,book.outline].filter(Boolean).length} / 4 已填写</p><h1>故事的骨架</h1>
      <p>前提、角色、世界观和情节大纲。</p></div>
      ${button('下一步：章节蓝图' + glyph('ArrowRight'),'view','primary','data-id="blueprint"')}</div>
    <div class="cards">${rows.map(([number, label, key, value]) => `<article class="settings-card arch-card">
      <span class="arch-number" aria-hidden="true">${number}</span><div><h2>${label}
        <span class="status ${(key === 'characters' ? book.characters.length : value) ? 'final' : ''}">${(key === 'characters' ? book.characters.length : value) ? '已填写' : '待填写'}</span></h2>
        <p>${esc(value || '待填写')}</p></div>
      ${key === 'characters' ? button(glyph('Users') + '打开角色名单','view','subtle','data-id="characters"') :
        button(glyph('PenLine') + '编辑','editSection','subtle',`data-id="${key}" aria-label="编辑${label}"`)}
    </article>`).join('')}</div>
  </div></div>`
}

function castChecks(item) {
  return state.book.characters.map(person => `<label class="check"><input type="checkbox" name="cast" value="${esc(person.id)}"
      ${item.cast.includes(person.id) ? 'checked' : ''}>${esc(person.name)}</label>`).join('') || '<span class="meta">可在角色名单中添加人物。</span>'
}

function renderWritingPreview(item, context) {
  if (!context) return '<p class="empty" role="status">正在读取本章资料…</p>'
  const { plan, cast, facts, history, warnings } = context
  const previous = history.find(source => source.chapterNumber === item.number - 1)
  const planItems = [['本章目的',plan.goal], ['关键事件',plan.beats], ['出场人物',cast.map(person => person.name).join('、')], ['暂缓揭示',plan.withhold]]
  return `<section class="preview-paper">
    <h2>第 ${item.number} 章计划 · ${esc(title(item))}</h2>
    <section aria-label="本章章纲">${planItems.filter(([,value]) => value).map(([label,value]) => `<dl><dt>${label}</dt><dd>${esc(value)}</dd></dl>`).join('')}
      ${button('编辑','plan','small link',`data-chapter="${esc(item.id)}"`)}</section>
    <h3>人物状态与关系</h3>
    ${cast.map(person => `<p><strong>${esc(person.name)}</strong>${person.role ? ` · ${esc(person.role)}` : ''}</p>`).join('')}
    ${facts.map(fact => `<p>${esc(fact.subjectName)}${fact.targetName ? ` · ${esc(fact.targetName)}` : ''} · ${esc(fact.value)}</p>`).join('')}
    ${item.number > 1 ? `<h3>上一章定稿摘录</h3>${previous ? `<p class="meta">第 ${previous.chapterNumber} 章 · 版本 ${previous.version} · ${esc(previous.title)}</p>
      <blockquote>${esc(previous.excerpt.slice(-480))}</blockquote>` : '<p class="empty">上一章暂无定稿。</p>'}` : ''}
    ${warnings.map(warning => `<p class="meta">${esc(warning)}</p>`).join('')}
  </section>`
}

function renderBlueprint() {
  const item = blueprintChapter()
  const [label, kind] = stageStatus(item)
  const plan = state.planEdits.get(item.id) ?? item
  return `<section class="blueprint-page" aria-label="章节蓝图">
    <header class="blueprint-head">
      <p class="blueprint-kicker"><span>iii</span> 第三步 · 蓝图</p>
      <h1>逐章规划</h1>
      <div class="actions blueprint-actions">
        ${button(glyph('Plus') + '新增章节','newChapter')}
        ${button(glyph('BookOpen') + '查看正文','readBlueprint')}
        <div class="write-split">
          ${button(glyph('PenLine') + `写第 ${item.number} 章`,'writeBlueprint','primary',state.busy ? 'disabled' : '')}
          ${button(glyph('ChevronDown'),'writeOptions','primary split-toggle',`aria-label="本次写作选项" aria-expanded="${state.writeOptions}"`)}
          ${state.writeOptions ? `<div class="write-options" role="region" aria-label="本次写作选项">
            ${state.planEdits.has(item.id) ? '<p class="meta">预览依据已保存的章纲。</p>' : ''}
            <details><summary>${glyph('ChevronRight')}本章写作上下文</summary><div class="context-stack">${renderWritingPreview(item, state.blueprintContext)}</div></details>
            <div class="option-model"><span>本次模型</span>${button(esc(state.model?.model || '配置模型'),'model','small')}</div>
            <div class="actions">${button('开始写作','writeBlueprint','primary')}</div>
          </div>` : ''}
        </div>
      </div>
    </header>
    <div class="blueprint-columns">
      <aside class="blueprint-roster" aria-label="章节规划"><p>${state.book.chapters.length} 章</p>
       ${renderChapterList(item.id, 'blueprintChapter')}</aside>
      <form class="blueprint-form" data-form="blueprint">
        <input type="hidden" name="id" value="${esc(item.id)}">
        <div class="blueprint-form-top"><span class="meta">正文 · <span class="${kind}">${label}</span></span><button type="submit" class="btn small">保存此章</button></div>
        <div class="blueprint-chapter-title"><span>${item.number}</span>${field('章节标题','title',plan.title,{max:100,placeholder:'未命名章节'})}</div>
        <div class="field"><span class="field-label">出场人物</span><div class="checks">${castChecks(plan)}</div></div>
        ${field('主角小目标','goal',plan.goal,{type:'textarea',rows:2,max:2500,placeholder:'本章最想解决的事'})}
        ${field('冲突与转折','beats',plan.beats,{type:'textarea',rows:2,max:8000,placeholder:'这一章会发生什么'})}
        ${field('暂缓揭示','withhold',plan.withhold,{type:'textarea',rows:2,max:2500,placeholder:'哪些信息留到后面的章节'})}
      </form>
    </div>
  </section>`
}

function renderCharacters() {
  const book = state.book
  const selected = book.characters.find(person => person.id === state.personId) ?? book.characters[0]
  const facts = selected ? book.facts.filter(item => item.subjectId === selected.id || item.targetId === selected.id) : []
  const visibleFacts = facts.toSorted((a,b) => b.effectiveChapter-a.effectiveChapter).filter(fact => state.personTab === 'relations' ? fact.kind === 'relationship' : fact.kind !== 'relationship')
  return `<section class="cast-page" aria-label="角色名单">
    <aside class="cast-roster"><div class="cast-search">${glyph('Search')}<input type="search" id="cast-search" aria-label="搜索角色" placeholder="搜索角色"></div>
      ${button(glyph('Plus') + '新增人物','addPerson','small')}
      <div class="cast-list">${book.characters.map(person => `<button class="cast-row" type="button" data-action="personSelect" data-id="${esc(person.id)}" data-name="${esc(person.name)}" aria-current="${person.id === selected?.id}">
        <span class="avatar">${esc([...person.name][0])}</span><strong>${esc(person.name)}</strong><small>${esc(person.role)}</small></button>`).join('')}</div>
    </aside><div class="cast-content">
    ${selected ? `<div class="cast-header"><span class="avatar">${esc([...selected.name][0])}</span>
      <div><h1>${esc(selected.name)}</h1><p class="meta">第 ${selected.introducedChapter} 章登场</p></div>
      ${state.personTab === 'profile' ? `<button class="btn primary cast-save" type="submit" form="cast-form">${glyph('Save')}保存角色</button>` : ''}</div>
      <div class="segments" role="group" aria-label="人物资料">${[['profile','基础设定'],['state','人物状态'],['relations','人物关系']].map(([key,label]) =>
        `<button type="button" class="segment" data-action="personTab" data-id="${key}" aria-pressed="${state.personTab===key}">${label}</button>`).join('')}</div>
      ${state.personTab === 'profile' ? `<form id="cast-form" data-form="person">
        <input type="hidden" name="id" value="${esc(selected.id)}">
        <div class="cast-fields">
          ${field('姓名','name',selected.name,{required:true,max:50})}
          ${field('性别','gender',selected.gender,{max:30})}
          ${field('年龄','age',selected.age,{max:30})}
          ${field('定位','role',selected.role,{max:80})}
        </div>
        <div class="field-grid">
          ${field('外貌','appearance',selected.appearance,{type:'textarea',max:2500})}
          ${field('性格','personality',selected.personality,{type:'textarea',max:2500})}
          ${field('背景','background',selected.background,{type:'textarea',max:4000})}
          ${field('动机','motivation',selected.motivation,{type:'textarea',max:2500})}
          ${field('能力','abilities',selected.abilities,{type:'textarea',max:2500})}
          ${field('成长轨迹','arc',selected.arc,{type:'textarea',max:2500})}
        </div>
        ${field('登场章号','introducedChapter',selected.introducedChapter,{type:'number',max:10000,required:true})}
        ${field('人物小传','profile',selected.profile,{type:'textarea',rows:4,max:5000})}
      </form>` : `
      <div class="section-head"><h2>按章生效</h2>${button('记录人物变化','addFact')}</div>
        <div class="cards">${visibleFacts.map(fact => {
          const otherName = book.characters.find(person => person.id === (fact.subjectId === selected.id ? fact.targetId : fact.subjectId))?.name
          return `<article class="settings-card fact-line"><div><strong>${esc(factLabels[fact.kind])}
            ${otherName ? ` · ${esc(otherName)}` : ''}${fact.topic ? ` · ${esc(fact.topic)}` : ''}</strong><p>${esc(fact.value)}</p></div>
            <span class="status">第 ${fact.effectiveChapter} 章起</span></article>`
        }).join('') || '<p class="empty">还没有此类人物记录。</p>'}</div>`}`
      : '<h1>角色名单</h1><p class="empty">新增人物后即可维护角色资料和关系。</p>'}</div></section>`
}

function renderHistory() {
  const items = state.book.chapters.filter(item => item.versions.length)
  return `<div class="panel-view"><div class="panel-inner">
    <div class="panel-intro"><div><p class="eyebrow">作品资料</p><h1>版本历史</h1></div>${button(glyph('Download') + '导出定稿','export')}</div>
    <div class="cards">${items.map(item => `<article class="settings-card">
      <h2 class="history-title">第 ${item.number} 章 · ${esc(title(item))}</h2>
      ${item.versions.toReversed().map(version => `<div class="history-row"><span>定稿 v${version.version}</span>
        <span class="meta">${esc(version.summary)}</span>${button('查看正文','version','small',`data-id="${esc(version.id)}" data-chapter="${esc(item.id)}"`)}</div>`).join('')}
    </article>`).join('') || '<p class="empty">这部作品还没有定稿版本。</p>'}</div>
    </div></div>`
}

function renderLogin() {
  app.innerHTML = `<div class="login-shell">
    <form class="login-card" data-form="login">
      <div class="login-head">
        <span class="brand-mark" aria-hidden="true"></span>
        <div><h1>小说工作台</h1><p class="meta">请输入访问密码以进入工作台</p></div>
      </div>
      <div class="field">
        <label for="field-login-password">访问密码</label>
        <input id="field-login-password" name="password" type="password" required autocomplete="current-password" placeholder="请输入访问密码">
      </div>
      <div class="error" data-form-error role="alert" hidden></div>
      <button type="submit" class="btn primary login-submit">进入工作台</button>
    </form>
  </div>`
  app.querySelector('#field-login-password')?.focus()
}

function render() {
  if (state.auth?.enabled && !state.auth.authenticated) return renderLogin()
  if (!state.book) return
  const modelLabel = state.model?.configured ? '模型设置' : '配置模型'
  const stage = { setup:renderSetup, outline:renderOutline, blueprint:renderBlueprint, characters:renderCharacters, history:renderHistory }
  app.innerHTML = `<div class="shell"><header class="topbar">
    <div class="brand">${button(glyph('Menu'),'toggleSide','icon subtle mobile-nav','aria-label="作品导航"')}
      <span class="brand-mark" aria-hidden="true"></span>
      ${button(esc(state.book.title) + glyph('ChevronDown'),'books','subtle book-menu','aria-label="作品菜单"')}
      <span class="top-location">${viewLabels[state.view]}</span></div>
    ${button(glyph('Search') + '<span>搜索章节、角色，或跳到任意阶段</span><kbd>⌘K</kbd>','search','top-search')}
    <div class="top-actions"><span id="save-status" class="location-badge">${glyph('Check')}${dirty() || state.planEdits.size ? '未保存' : '已保存'}</span>
      ${button(glyph('Settings') + `<span>${modelLabel}</span>`,'model','subtle',`aria-label="${modelLabel}"`)}</div>
    </header><div class="layout">${renderSidebar()}<main class="work">${renderTabs()}
    ${stage[state.view] ? stage[state.view]() : renderWrite(chapter())}</main></div></div>`
}

function showDialog(heading, body, action, label = '保存') {
  dialog.innerHTML = `<form class="modal" data-form="${action}">
    <header class="dialog-head"><h2>${esc(heading)}</h2>${button(glyph('X'),'closeDialog','icon subtle','aria-label="关闭窗口"')}</header>
    ${body}<div class="error" data-form-error role="alert" hidden></div>
    <footer class="dialog-foot">${button(action ? '取消' : '关闭','closeDialog','')}${action ? `<button type="submit" class="btn primary">${esc(label)}</button>` : ''}</footer>
  </form>`
  if (!dialog.open) dialog.showModal()
}

function bookMenu() {
  showDialog('作品菜单', [
    select('当前作品', 'project', state.books.map(item => [item.id, item.title]), state.book.id),
    `<div class="menu-actions">${button(glyph('Plus') + '新建作品','newBook')}${button(glyph('Download') + '导出定稿','export')}</div>`,
  ].join(''), '')
  dialog.querySelector('#field-project').id = 'project-select'
  dialog.querySelector('[for=field-project]').htmlFor = 'project-select'
}

const outlineFields = { premise: ['故事前提', 2000], world: ['世界观', 16000], outline: ['情节大纲', 16000] }
function sectionDialog(key) {
  const selected = outlineFields[key]
  if (!selected) return
  const [label, max] = selected
  showDialog(`编辑${label}`, `<input type="hidden" name="key" value="${key}">` +
    field(label,'value',state.book[key],{type:'textarea',rows:7,max}),'bookSection')
}

function searchDialog() {
  const result = (label, description, target) => `<button type="button" class="search-result" data-action="searchResult"
    data-id="${esc(target)}" data-query="${esc(label + ' ' + description)}"><strong>${esc(label)}</strong><span>${esc(description)}</span></button>`
  const options = [
    ...Object.entries(viewLabels).map(([key, label]) => result(label, '工作区', key)),
    ...state.book.chapters.map(item => result(title(item), `第 ${item.number} 章`, `write:${item.id}`)),
    ...state.book.characters.map(person => result(person.name, '角色', `person:${person.id}`)),
  ]
  showDialog('快速跳转', `<label class="search-field">${glyph('Search')}<input id="command-search" type="search"
    aria-label="搜索章节、角色或阶段" placeholder="搜索章节、角色或阶段"></label><div class="search-results">${options.join('')}</div>`, '')
  dialog.querySelector('#command-search').focus()
}

async function navigate(target) {
  const [destination, id] = target.split(':')
  if (!Object.hasOwn(viewLabels,destination) && destination !== 'person') return
  if (destination === 'write' && id) return selectChapter(id)
  if (target === 'outline' && state.view === 'outline') return
  await saveDraft()
  if (destination === 'person') { state.personId = id; state.personTab = 'profile' }
  if (destination === 'blueprint' && !state.blueprintId) state.blueprintId = state.chapterId
  markView(destination === 'person' ? 'characters' : destination)
  state.writeOptions = false
  state.sideOpen = false
}

async function loadBlueprintContext() {
  const id = blueprintChapter().id
  const bookId = state.book.id
  const result = await api(`${base()}/context?chapter=${encodeURIComponent(id)}`)
  if (state.book.id === bookId && blueprintChapter().id === id && state.writeOptions) {
    state.blueprintContext = result.context
    const stack = app.querySelector('.write-options .context-stack')
    if (stack) stack.innerHTML = renderWritingPreview(blueprintChapter(), state.blueprintContext)
  }
}

function openInspector(tab = state.tab) {
  state.tab = tab
  state.inspectorHidden = false
  state.contextOpen = true
}

function generateDialog() {
  if (!state.model.configured) { modelDialog(); return }
  showDialog('生成候选稿', [
    field('目标字数','target','1500',{type:'number',required:true,min:100,max:5000}),
    field('作者补充','instruction','',{type:'textarea',max:2000,rows:3}),
    '<p class="meta">本章工作稿、章纲和写作上下文会发送到你配置的模型接口。</p>',
  ].join(''),'generate','开始生成')
}

function planDialog(id = state.chapterId) {
  const entry = state.book.chapters.find(item => item.id === id) ?? chapter()
  const item = { ...entry, ...state.planEdits.get(entry.id) }
  const characters = state.book.characters.map(person => `<label class="check"><input type="checkbox" name="cast"
    value="${esc(person.id)}" ${item.cast.includes(person.id) ? 'checked' : ''}>${esc(person.name)} · 第 ${person.introducedChapter} 章起</label>`).join('')
  showDialog(`第 ${item.number} 章章纲`, [
    `<input type="hidden" name="id" value="${esc(item.id)}">`,
    field('章名','title',item.title,{max:100}),
    field('本章目标','goal',item.goal,{type:'textarea',rows:2,max:2500}),
    field('情节点','beats',item.beats,{type:'textarea',rows:3,max:8000}),
    field('暂缓揭示','withhold',item.withhold,{type:'textarea',rows:2,max:2500,placeholder:'例如：本章提到电报的日期，留到下一章揭晓发送人。'}),
    `<fieldset class="context-card"><legend class="field-label">出场人物</legend><div class="checks">${characters || '请先在人物页添加角色。'}</div></fieldset>`,
  ].join(''),'plan')
}

function personDialog(person = {}) {
  showDialog(person.id ? '编辑人物' : '新增人物', [
    `<input type="hidden" name="id" value="${esc(person.id)}">`,
    `<div class="field-grid">${field('人物名','name',person.name,{required:true,max:50})}${field('身份','role',person.role,{max:80})}</div>`,
    field('登场章号','introducedChapter',person.introducedChapter ?? 1,{type:'number',max:10000,required:true}),
    field('人物小传','profile',person.profile,{type:'textarea',max:5000,hint:'适用于该人物登场后的稳定信息。随剧情变化的内容记在人物时间线。'}),
  ].join(''),'person')
}

function factDialog() {
  const people = state.book.characters.map(person => [person.id, person.name])
  showDialog('记录人物变化', [
    select('事实类型','kind',Object.entries(factLabels), people.length > 1 ? 'relationship' : 'knowledge'),
    select('人物','subjectId',people),
    `<div id="relationship-target" ${people.length > 1 ? '' : 'hidden'}>${select('关系对象','targetId',people,people[1]?.[0])}</div>`,
    `<div id="fact-topic" ${people.length > 1 ? 'hidden' : ''}>${field('事实主题','topic','',{max:100,
      placeholder:'例如：收报室钥匙',hint:'可选。同一主题可以在后续章节更新。'})}</div>`,
    field('生效章号','effectiveChapter',chapter()?.number ?? 1,{type:'number',max:10000,required:true}),
    field('事实内容','value','',{type:'textarea',max:1500,required:true}),
  ].join(''),'fact')
}

function editFactCandidateDialog(candidate) {
  const people = state.book.characters.map(person => [person.id, person.name])
  const fallbackTarget = people.find(([id]) => id !== candidate.subjectId)?.[0] ?? people[0]?.[0] ?? ''
  showDialog('编辑事实候选', [
    `<input type="hidden" name="candidateId" value="${esc(candidate.id)}">`,
    select('事实类型', 'kind', Object.entries(factLabels), candidate.kind),
    select('人物', 'subjectId', people, candidate.subjectId),
    `<div id="relationship-target" ${candidate.kind === 'relationship' ? '' : 'hidden'}>${select('关系对象', 'targetId', people, candidate.targetId || fallbackTarget)}</div>`,
    `<div id="fact-topic" ${['knowledge', 'possession'].includes(candidate.kind) ? '' : 'hidden'}>${field('事实主题', 'topic', candidate.topic || '', { max: 100, placeholder: '例如：收报室钥匙', hint: '可选。同一主题可以在后续章节更新。' })}</div>`,
    field('建议生效章号', 'effectiveChapter', candidate.effectiveChapter, { type: 'number', max: 10000, required: true }),
    field('事实内容', 'value', candidate.value, { type: 'textarea', max: 1500, required: true }),
    `<div class="field"><span class="field-label">原文证据（定稿 v${candidate.version}）</span><blockquote class="evidence-preview">${esc(candidate.evidence)}</blockquote></div>`,
  ].join(''), 'editFactCandidate', '保存修改')
}

function modelDialog() {
  const model = state.model
  showDialog('配置 AI 模型', [
    `<div class="field"><span class="field-label">快捷预设</span><div class="menu-actions">${button(glyph('Sparkles') + 'Agnes 3.0 Flash', 'presetAgnes', 'small')}</div></div>`,
    field('接口地址','baseUrl',model.baseUrl,{required:true,max:500,placeholder:'https://api.agnes-ai.cn/v1',hint:'支持 OpenAI 兼容接口。Agnes 3.0 Flash 为 https://api.agnes-ai.cn/v1；本地 Ollama 可用 http://127.0.0.1:11434/v1。'}),
    field('模型名称','model',model.model,{required:true,max:160,placeholder:'agnes-3.0-flash'}),
    field('API Key','key','',{type:'password',max:4096,placeholder:model.hasKey ? '已设置，留空沿用' : '粘贴服务商 API Key（本地免鉴权模型可留空）'}),
    `<label class="checkline"><input type="checkbox" name="enableThinking" ${model.enableThinking ? 'checked' : ''}>启用 Thinking 思考模式（Agnes 3.0 Flash 支持）</label>`,
    `${model.hasKey ? '<label class="checkline"><input type="checkbox" name="clearKey">清除现有密钥</label>' : ''}<p class="meta">模型配置与 API Key 保存在服务端，重启后无需重新填写；密钥不会回传给浏览器。</p>`,
    state.auth?.enabled ? `<div class="menu-actions">${button(glyph('Lock') + '修改登录密码', 'changePassword', 'small')}</div>` : '',
  ].join(''),'model')
}

function changePasswordDialog() {
  showDialog('修改登录密码', [
    field('当前密码', 'currentPassword', '', { type: 'password', required: true, max: 128 }),
    field('新密码', 'newPassword', '', { type: 'password', required: true, max: 128, hint: '长度须为 6 至 128 位字符。修改后其他设备需重新登录。' }),
    field('确认新密码', 'confirmPassword', '', { type: 'password', required: true, max: 128 }),
  ].join(''), 'changePassword', '确认修改')
}

async function busyWork(task, success) {
  if (state.busy) return
  state.busy = true
  render()
  try {
    await task()
    if (success) notify(success)
  } catch (error) {
    notify(error.message, true)
  } finally {
    state.busy = false
    render()
  }
}

function exportFinals() {
  const book = state.book
  const finals = book.chapters.filter(item => last(item))
  if (!finals.length) return notify('这部作品还没有定稿。', true)
  const content = [`# ${book.title}`, ...finals.map(item => `## 第 ${item.number} 章 ${last(item).title || title(item)}\n\n${last(item).text}`)].join('\n\n')
  const href = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = href
  link.download = `${book.title.replace(/[\\/:*?"<>|]/g, '_')}.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(href), 3000)
  notify(`已导出 ${finals.length} 章定稿`)
}

document.addEventListener('click', event => {
  if (state.writeOptions && !event.target.closest('.write-split')) {
    state.writeOptions = false
    app.querySelector('.write-options')?.remove()
    app.querySelector('[data-action=writeOptions]')?.setAttribute('aria-expanded', 'false')
  }
  const target = event.target.closest('[data-action]')
  if (!target) return
  const { action, id } = target.dataset
  switch (action) {
    case 'closeDialog': dialog.close(); return
    case 'toggleSide': state.sideOpen = !state.sideOpen; state.contextOpen = false; render(); return
    case 'toggleContext':
      if (window.innerWidth > 1060) state.inspectorHidden = !state.inspectorHidden
      else state.contextOpen = !state.contextOpen
      render()
      break
    case 'closeInspector':
      state.inspectorHidden = true
      state.contextOpen = false
      render()
      break
    case 'showContext':
      void busyWork(async () => { await navigate('write'); openInspector('context') })
      break
    case 'showReview': openInspector('review'); render(); break
    case 'showFacts': openInspector('facts'); render(); break
    case 'showVersions': openInspector('versions'); render(); break
    case 'tab': openInspector(id); render(); break
    case 'view':
    case 'openTab':
    case 'searchResult':
      if (target.dataset.action === 'searchResult') dialog.close()
      void busyWork(() => navigate(id))
      break
    case 'closeTab':
      void busyWork(async () => {
        await saveDraft()
        state.tabs = state.tabs.filter(key => key !== id)
        if (id === currentTab()) await navigate(state.tabs.at(-1) ?? 'blueprint')
      })
      break
    case 'chapter': void busyWork(() => selectChapter(id)); break
    case 'blueprintChapter':
      if (state.blueprintId !== id) {
        state.blueprintId = id
        state.blueprintContext = null
        state.writeOptions = false
        render()
      }
      break
    case 'readBlueprint':
    case 'writeBlueprint': {
      const writing = target.dataset.action === 'writeBlueprint'
      void busyWork(async () => {
        const selected = blueprintChapter()
        const edited = state.planEdits.get(selected.id)
        if (edited) {
          await change('savePlan', { ...edited, id: selected.id })
          state.planEdits.delete(selected.id)
        }
        await selectChapter(selected.id)
        state.writeOptions = false
        if (writing) generateDialog()
      })
      break
    }
    case 'writeOptions':
      state.writeOptions = !state.writeOptions
      state.blueprintContext = null
      render()
      if (state.writeOptions) void loadBlueprintContext().catch(error => notify(error.message, true))
      break
    case 'personSelect': state.personId = id; state.personTab = 'profile'; render(); break
    case 'personTab': state.personTab = id; render(); break
    case 'search': searchDialog(); break
    case 'books': bookMenu(); break
    case 'editSection': sectionDialog(id); break
    case 'model': modelDialog(); break
    case 'presetAgnes': {
      const urlInput = dialog.querySelector('#field-baseUrl')
      const modelInput = dialog.querySelector('#field-model')
      const keyInput = dialog.querySelector('#field-key')
      if (urlInput) urlInput.value = 'https://api.agnes-ai.cn/v1'
      if (modelInput) modelInput.value = 'agnes-3.0-flash'
      if (keyInput) keyInput.focus()
      break
    }
    case 'changePassword': changePasswordDialog(); break
    case 'logout':
      void busyWork(async () => {
        await saveDraft()
        await api('/api/auth/logout', 'POST')
        state.auth = { enabled: true, authenticated: false }
        state.book = null
        state.sideOpen = false
        state.contextOpen = false
      }, '已退出登录')
      break
    case 'newBook':
      showDialog('新建作品', field('书名','title','',{required:true,max:80}) + field('题材','genre','',{max:45}),'newBook','创建作品')
      break
    case 'newChapter':
      showDialog('新增章节', field('章名','title','',{max:100}),'newChapter','创建章节')
      break
    case 'plan': planDialog(target.dataset.chapter); break
    case 'addPerson': personDialog(); break
    case 'editPerson': personDialog(state.book.characters.find(person => person.id === id)); break
    case 'addFact': factDialog(); break
    case 'saveDraft': void busyWork(saveDraft, '草稿已保存'); break
    case 'generate': generateDialog(); break
    case 'review':
      if (!state.model.configured) { modelDialog(); break }
      if (!state.draft.trim()) { notify('请先写下要核对的正文。', true); break }
      openInspector('review')
      void busyWork(async () => {
        const text = state.draft
        const { review } = await api(`${base()}/review`,'POST',{ chapterId: state.chapterId, text, revision: state.book.revision })
        state.review = { ...review, text }
      })
      break
    case 'extractFacts':
      if (!state.model.configured) { modelDialog(); break }
      if (!last(chapter())) { notify('请先确认本章定稿，再提取人物事实。', true); break }
      openInspector('facts')
      void busyWork(async () => {
        const targetId = state.chapterId
        const result = await api(`${base()}/extract-facts`, 'POST', { chapterId: targetId, revision: state.book.revision })
        updateBook(result.book)
        state.factOmitted.set(targetId, result.omitted ?? 0)
        const countExtracted = (chapter().factCandidates ?? []).length
        notify(countExtracted ? `已提取 ${countExtracted} 条人物事实候选` : '未从本章定稿中提取到新增人物事实')
      })
      break
    case 'editFactCandidate': {
      const candidate = (chapter().factCandidates ?? []).find(entry => entry.id === id)
      if (candidate) editFactCandidateDialog(candidate)
      break
    }
    case 'confirmFact':
      void busyWork(async () => {
        await change('confirmFactCandidate', { id: state.chapterId, candidateId: id })
      }, '已确认并写入人物时间线')
      break
    case 'rejectFact':
      void busyWork(async () => {
        await change('rejectFactCandidate', { id: state.chapterId, candidateId: id })
      }, '已驳回该事实候选')
      break
    case 'adopt':
      if (dirty()) { notify('工作稿有未保存修改。请保存后按最新正文重新生成。', true); break }
      showDialog('采用候选稿', '<p>候选正文会替换工作稿。定稿版本可在版本记录里查看。</p>','adopt','采用到工作稿')
      break
    case 'finalize':
      if (!state.draft.trim()) { notify('请先填写正文。', true); break }
      showDialog(`确认第 ${chapter().number} 章定稿`, [
        '<p>本次会保存一个定稿版本，后续章节可以引用正文和摘要。</p>',
        field('定稿摘要','summary',chapter().summary,{type:'textarea',rows:4,max:2000,placeholder:'记下本章实际发生的事和人物变化'}),
        '<label class="checkline"><input type="checkbox" name="confirmUpdatedSources">我已核对最新前情版本</label>',
      ].join(''),'finalize','保存为定稿')
      break
    case 'version': {
      const selected = state.book.chapters.find(item => item.id === target.dataset.chapter) ?? chapter()
      const version = selected.versions.find(item => item.id === id)
      if (version) showDialog(`第 ${selected.number} 章定稿 v${version.version}`, `<div class="version-prose">${esc(version.text)}</div>`,'')
      break
    }
  }
})

document.addEventListener('input', event => {
  if (event.target.id === 'command-search' || event.target.id === 'cast-search') {
    const query = event.target.value.trim().toLowerCase()
    const rows = event.target.id === 'command-search' ? dialog.querySelectorAll('[data-query]') : app.querySelectorAll('.cast-row')
    for (const row of rows) row.hidden = !(row.dataset.query ?? row.dataset.name).toLowerCase().includes(query)
  }
  const blueprintForm = event.target.closest('[data-form=blueprint]')
  if (blueprintForm) {
    const values = new FormData(blueprintForm)
    const plan = { ...Object.fromEntries(values), cast: values.getAll('cast') }
    state.planEdits.set(plan.id, plan)
    document.querySelector('#save-status').textContent = '未保存'
  }
  if (event.target.id === 'draft') {
    state.draft = event.target.value
    document.querySelector('#word-count').textContent = `${count(state.draft)} 字${dirty() ? ' · 有未保存修改' : ''}`
    document.querySelector('#save-status').textContent = dirty() ? '未保存' : '已保存'
  }
})

document.addEventListener('change', event => {
  if (event.target.id === 'project-select') {
    const requested = event.target.value
    if (requested !== state.book.id) void busyWork(async () => { await saveDraft(); await openBook(requested); dialog.close() })
  }
  if (event.target.id === 'field-kind') {
    document.querySelector('#relationship-target').hidden = event.target.value !== 'relationship'
    document.querySelector('#fact-topic').hidden = !['knowledge','possession'].includes(event.target.value)
  }
})

document.addEventListener('submit', async event => {
  const form = event.target.closest('[data-form]')
  if (!form) return
  event.preventDefault()
  if (!form.dataset.form || state.busy) return
  const values = new FormData(form)
  const data = Object.fromEntries(values)
  const inDialog = form.parentElement === dialog
  const errorBox = form.querySelector('[data-form-error]')
  const submit = event.submitter ?? form.querySelector('[type=submit]')
  state.busy = true
  if (submit) submit.disabled = true
  if (errorBox) errorBox.hidden = true
  let changed = false
  try {
    switch (form.dataset.form) {
      case 'outline': await change('updateBook', data); break
      case 'bookSection': {
        const { title, genre, premise, outline, world } = state.book
        if (Object.hasOwn(outlineFields,data.key)) await change('updateBook', { title, genre, premise, outline, world, [data.key]: data.value })
        break
      }
      case 'blueprint':
        await change('savePlan', { ...data, cast: values.getAll('cast') })
        state.planEdits.delete(data.id)
        state.writeOptions = false
        break
      case 'plan':
        await change('savePlan', { ...data, cast: values.getAll('cast') })
        state.planEdits.delete(data.id)
        state.writeOptions = false
        break
      case 'person': await change('saveCharacter', data); break
      case 'fact': await change('saveFact', data); break
      case 'editFactCandidate': await change('updateFactCandidate', { ...data, id: state.chapterId }); break
      case 'model':
        state.model = await api('/api/model','PUT',{ ...data, clearKey: values.has('clearKey'), enableThinking: values.has('enableThinking') })
        break
      case 'login':
        await api('/api/auth/login', 'POST', { password: data.password })
        state.auth = { enabled: true, authenticated: true }
        await loadWorkspace()
        break
      case 'changePassword':
        if (data.newPassword !== data.confirmPassword) throw new Error('两次输入的新密码不一致。')
        await api('/api/auth/password', 'PUT', { currentPassword: data.currentPassword, newPassword: data.newPassword })
        notify('登录密码已修改')
        break
      case 'newBook': {
        await saveDraft()
        const { book } = await api('/api/books','POST',data)
        state.books.push({ id: book.id, title: book.title, genre: book.genre })
        await openBook(book.id)
        break
      }
      case 'newChapter': {
        await saveDraft()
        const id = await change('addChapter', data)
        state.blueprintId = id
        state.writeOptions = false
        markView('blueprint')
        break
      }
      case 'generate': {
        await saveDraft()
        dialog.close()
        render()
        const { book } = await api(`${base()}/generate`,'POST',{ ...data, chapterId: state.chapterId, revision: state.book.revision })
        updateBook(book)
        notify('候选稿已生成')
        break
      }
      case 'adopt':
        await change('adoptCandidate', { id: state.chapterId, candidateId: chapter().candidate.id }, { updateDraft: true })
        break
      case 'finalize':
        await change('finalize', { id: state.chapterId, text: state.draft, summary: data.summary, confirmUpdatedSources: values.has('confirmUpdatedSources') }, { updateDraft: true })
        openInspector('versions')
        notify('定稿版本已保存')
        break
    }
    changed = true
    if (inDialog && dialog.open) dialog.close()
    if (!['generate','finalize','login','changePassword'].includes(form.dataset.form)) notify('已保存')
  } catch (error) {
    if (errorBox && (dialog.open || form.dataset.form === 'login')) { errorBox.textContent = error.message; errorBox.hidden = false }
    else notify(error.message, true)
  } finally {
    state.busy = false
    if (submit) submit.disabled = false
    if (changed || !dialog.open) render()
  }
})

document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    if (!state.busy && !dialog.open) searchDialog()
  }
  if (event.key === 'Escape' && !dialog.open && state.writeOptions) {
    state.writeOptions = false
    render()
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && state.view === 'write' && !dialog.open) {
    event.preventDefault()
    void busyWork(saveDraft, '草稿已保存')
  }
})

window.addEventListener('beforeunload', event => {
  if (!dirty() && !state.planEdits.size) return
  event.preventDefault()
  event.returnValue = ''
})

async function loadWorkspace() {
  const [{ books }, model] = await Promise.all([api('/api/books'), api('/api/model')])
  state.books = books
  state.model = model
  const previous = localStorage.getItem('novelweb:book')
  await openBook(books.find(item => item.id === previous)?.id ?? books[0].id)
}

try {
  state.auth = await api('/api/auth/status')
  if (!state.auth.enabled || state.auth.authenticated) await loadWorkspace()
  render()
} catch (error) {
  app.innerHTML = `<div class="loading" role="alert">${esc(error.message)} 请重新加载工作台。</div>`
}
