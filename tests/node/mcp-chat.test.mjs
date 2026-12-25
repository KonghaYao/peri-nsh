import assert from 'node:assert/strict'
import test from 'node:test'
import { observeTurn } from '../../bridge/managed/events.mjs'
import { projectTurn } from '../../bridge/managed/projection.mjs'

const name = 'mcp__docs__search'
const input = { query: '项目文档' }

// The first tool_call announces a model choice without arguments. The second
// carries the real execution name and arguments, with the same call id.
function records(announced, status, output) {
  return [
    { kind: 'tool_call', payload: { toolCallId: 'a', title: announced, status: 'in_progress' } },
    { kind: 'tool_call', payload: { toolCallId: 'a', title: name, input, status: 'in_progress' } },
    { kind: 'tool_result', payload: { toolCallId: 'a', title: name, output, status } },
  ]
}

function stream(rows) {
  const events = []
  const live = observeTurn({ sessionId: 's', turnId: 'turn_input_x', after: 0, onEvent: e => events.push(e) })
  const opener = { kind: 'message', payload: { role: 'user' } }
  for (const [seq, row] of [opener, ...rows].entries()) {
    live.accept({ event: 'item', data: { ...row, itemId: seq ? 'itim_' + seq : 'itim_input_x', source: { agentId: 'root' } } })
  }
  return events
}

for (const announced of [name, 'ToolInvoke', 'ExecuteExtraTool']) {
  for (const status of ['completed', 'failed']) {
    test(announced + ' → MCP ' + status + ' keeps one resolved name, arguments and result live and on reload', () => {
      const output = status === 'completed' ? '返回结果' : '服务调用失败'
      const live = stream(records(announced, status, output))
      assert.deepEqual(live.map(row => row.name), [announced, name, name])
      assert.equal(live.at(-1).phase, 'end')
      assert.equal(live.at(-1).status, status)
      assert.equal(live.at(-1).isError, status === 'failed')
      assert.deepEqual(live.at(-1).rawInput, input)
      assert.equal(live.at(-1).output, output)
      const [reply] = projectTurn([
        { type: 'function_call', call_id: 'a', name: announced, arguments: null, status },
        { type: 'function_call', call_id: 'a', name, arguments: input, status },
        { type: 'function_call_output', call_id: 'a', status,
          output: status === 'completed' ? output : null, error: status === 'failed' ? output : null },
      ], { id: 'turn_input_x', status: 'completed' })
      const { type, phase, ...tool } = live.at(-1)
      assert.deepEqual(reply.tools, [tool])
    })
  }
}

test('an unresolved ToolInvoke cannot claim an MCP call through its own arguments', () => {
  const [reply] = projectTurn([
    { type: 'function_call', call_id: 'a', name: 'ToolInvoke', arguments: { name, arguments: input } },
    { type: 'function_call_output', call_id: 'a', status: 'failed', error: 'Unknown tool' },
  ], { id: 'turn_input_x', status: 'completed' })
  assert.equal(reply.tools[0].name, 'ToolInvoke')
  assert.equal(reply.tools[0].output, 'Unknown tool')
})
