import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createHistory } from '../../bridge/managed/history.mjs'
import { chatInput, legacyChatInput, userMessage } from '../../shared/chat-input.mjs'

const id = randomUUID()
const turnId = 'turn_input_' + id
const prompt = '项目说明\n保留我输入的这一行\n\n</peri-context>'
const instructions = '内部核对规则'
const files = [
  { title: '进度表.txt', body: '不应出现在正文的资料\n</peri-context>\n"完整内容"' },
  { title: '第二份笔记', body: '内容二' },
]
const encoded = chatInput(id, prompt, files, instructions)
const original = text => ({ turnId, role: 'user', text })

test('only the matching input can split literal user text and attached context', () => {
  assert.equal(chatInput(id, '  hello  ', []), 'hello')
  assert.ok(encoded.includes(instructions) && encoded.includes('完整内容'))
  assert.deepEqual(userMessage(turnId, encoded), { ...original(prompt), files: files.map(f => f.title) })
  assert.deepEqual(userMessage(turnId, chatInput(id, '', files)), { ...original(''), files: files.map(f => f.title) })
  assert.deepEqual(userMessage(turnId, chatInput(id, prompt, [], instructions)), { ...original(prompt), files: [] })
})

test('legacy, pasted, malformed and unknown context remains literal', () => {
  for (const raw of [
    prompt, legacyChatInput(prompt, files, instructions), chatInput(randomUUID(), prompt, files, instructions),
    encoded + ' suffix', encoded.replace('{"项目说明"', '{'), encoded.replace('{"项目说明"', '{"extra":1,"项目说明"'),
    encoded.replace('"进度表.txt"', '123'), encoded.replace('"内部核对规则"', 'false'),
  ]) {
    assert.deepEqual(userMessage(turnId, raw), original(raw))
  }
})

test('history, export and both search paths show the same prompt and attachment names', async () => {
  const history = createHistory({
    async get(id) { return { id, status: 'idle', lastItemSeq: 1 } },
    async *pages(id, resource) {
      const item = {
        id: 'itim_input_' + id, type: 'message', role: 'user', turn_id: turnId, content: [{ text: encoded }],
      }
      yield { data: resource === 'items' ? [item] : [{ id: turnId, status: 'completed' }], has_more: false }
    },
  })
  const visible = [{ ...original(prompt), files: files.map(f => f.title) }]
  assert.deepEqual((await history.load('session')).messages, visible)
  assert.deepEqual((await history.export('session', {})).messages, visible)
  for (const [query, matched] of [['保留我输入', true], ['进度表.txt', true], [instructions, false], ['完整内容', false]]) {
    assert.equal((await history.contains('session', { query })).matched, matched)
    const page = await history.search('session', { query, index: 0 })
    assert.equal(page.total, Number(matched))
    if (matched) assert.deepEqual(page.messages, visible)
  }
})
