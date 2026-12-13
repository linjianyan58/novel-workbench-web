import { newBook, newChapter, changeProject } from './story.mjs'

export function sampleBook() {
  let book = newBook('潮声档案', '悬疑 · 海港')
  book.id = 'tidal-archive'
  book.premise = '一通来自三十年前的电报，让海图测绘员沈渡回到即将停用的白沙港。'
  book.outline = '第一卷：一封没有发报人的电报。沈渡沿着潮位记录追查失踪的测绘船，发现档案中少了一页。\n第二卷：追查亲历者，并查明谁在改写港口每天的报时记录。'
  book.world = '故事发生在旧港。每日潮位由潮汐站人工记录。旧式电报机只能收发明码，纸带留在收报室。'
  book.characters = [
    { id: 'shen', name: '沈渡', role: '海图测绘员', introducedChapter: 1, profile: '习惯用铅笔在地图边缘记下异常。回港追查失踪的测绘船。' },
    { id: 'wen', name: '温岚', role: '潮汐站值班员', introducedChapter: 2, profile: '熟悉港口所有潮位记录，谈到归航的船时总会停顿一下。' },
  ]
  book.facts = [
    { id: 'fact-alliance', kind: 'relationship', subjectId: 'shen', targetId: 'wen', effectiveChapter: 2, value: '暂时合作' },
    { id: 'fact-break', kind: 'relationship', subjectId: 'shen', targetId: 'wen', effectiveChapter: 4, value: '公开决裂' },
    { id: 'fact-secret', kind: 'knowledge', subjectId: 'shen', targetId: null, effectiveChapter: 2, value: '知道电报时间早于海图上记录的沉船时间。' },
  ]
  const plans = [
    { id: 'chapter-1', title: '退潮之后', goal: '沈渡回港，收到第一段电报。', beats: '在空旷的码头听见从前熟悉的报时声。', cast: ['shen'] },
    { id: 'chapter-2', title: '空白航线', goal: '沈渡和温岚在潮位册上找到异常。', beats: '两人核对相互矛盾的时间记录。', cast: ['shen', 'wen'] },
    { id: 'chapter-3', title: '最后一封电报', goal: '沈渡找到电报原件，并核对时间。', beats: '在停用的收报室发现一段纸带；沈渡追问登记簿为何少了一页。', withhold: '本章保留发报人的身份。', cast: ['shen', 'wen'] },
    { id: 'chapter-4', title: '白沙灯塔', goal: '两人在灯塔处因档案起争执。', beats: '温岚拒绝交出值班日志。', cast: ['shen', 'wen'] },
  ]
  book.chapters = plans.map((plan, index) => ({ ...newChapter(index + 1), ...plan }))
  book = changeProject(book, {
    action: 'finalize', id: 'chapter-1', summary: '沈渡回到白沙港，收到来自旧测绘船的异常电报。',
    text: '退潮以后，白沙港的石阶露出一道道漆黑的缝。沈渡把那张海图折了两次，塞进左边的口袋。码头的报时铃响过，旧电报机却在值班室里多响了一声。',
  }).book
  book = changeProject(book, {
    action: 'finalize', id: 'chapter-2', summary: '沈渡与温岚发现旧电报早于沉船记录，决定核对电报原件。',
    text: '潮位册停在那一页。温岚用掌根压住纸角，指给沈渡看两行时间。旧电报发出的那一刻，海图上的船还没有沉。\n\n沈渡把潮位册合上。最后一班渡船已经离岸，码头上剩下两盏灯，隔着潮水一明一暗。',
  }).book
  book = changeProject(book, {
    action: 'saveDraft', id: 'chapter-3',
    text: '收报室在码头尽头。窗上的盐霜结得太厚，沈渡用袖口擦了两遍，才看见里面一张歪着的椅子。\n\n他记得上一回来的时候，有人在这里煮茶。隔了这么多年，门槛上那块被水浸黑的木头还在。\n\n温岚把钥匙递给他。\n\n“登记簿在靠窗的柜子里。”她说，“如果还在的话。”',
    summary: '',
  }).book
  return book
}
