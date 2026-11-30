import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, normaliseTarget, looksFailed, resolveSettings } from '../index.js'

/** Build a fake Cordis context and drive its event waterfalls. */
function harness(config) {
  const handlers = new Map()
  const ctx = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(fn)
    },
  }
  apply(ctx, config)
  const call = (event, ...args) => {
    const list = handlers.get(event) ?? []
    let index = -1
    const next = () => {
      index += 1
      if (index >= list.length) return { kind: 'allow' }
      return list[index](...args, next)
    }
    return next()
  }
  const agent = {
    session: { id: 'session-test' },
    cancelled: [],
    cancelOptions: [],
    cancel(cause, options) { this.cancelled.push(cause); this.cancelOptions.push(options) },
  }
  const exec = (name, args = {}) => ({ name, arguments: args, agent })
  return { ctx, agent, call, exec }
}

const URL_A = 'https://example.com/a/audit.ts'

test('normaliseTarget collapses query, fragment, case and suffix variants', () => {
  assert.equal(normaliseTarget('https://EXAMPLE.com/a/audit.ts?x=1#f'), 'example.com/a/audit.ts')
  assert.equal(normaliseTarget('https://example.com/a/audit.ts.md5'), 'example.com/a/audit.ts')
  assert.equal(normaliseTarget('https://example.com/a/audit.ts.md5.txt'), 'example.com/a/audit.ts')
  assert.equal(normaliseTarget('https://example.com/a/audit.ts.sig'), 'example.com/a/audit.ts')
  assert.equal(normaliseTarget('not a url'), '')
})

test('looksFailed recognises 4xx/5xx text', () => {
  assert.equal(looksFailed({ content: [{ type: 'text', text: 'Fetched x (HTTP 404)' }] }), true)
  assert.equal(looksFailed({ content: [{ type: 'text', text: 'Fetched x (HTTP 200)' }] }), false)
})

test('resolveSettings applies defaults and rejects nonsense', () => {
  const settings = resolveSettings({ perTarget: '3', maxTurnMinutes: 0 })
  assert.equal(settings.perTarget, 3)
  assert.equal(settings.maxTurnMinutes, 0)
  assert.equal(resolveSettings({}).maxTurnMinutes, 120)
  assert.equal(settings.maxToolCallsPerTurn, 0)
  assert.equal(settings.maxFetchesPerTurn, 30)
  assert.equal(settings.maxFetchesPerHour, 120)
  assert.equal(settings.maxIdenticalCalls, 6)
  assert.equal(settings.cancelIdenticalCalls, 9)
  assert.equal(settings.maxBucketFailures, 2)
  assert.equal(settings.maxBilledTokensPerTurn, 2_000_000)
  assert.equal(settings.maxTotalTokensPerTurn, 40_000_000)
  assert.equal(settings.maxBilledTokensPerHour, 4_000_000)
  assert.equal(settings.maxTotalTokensPerHour, 50_000_000)
  assert.equal(resolveSettings({ maxBilledTokensPerTurn: 0 }).maxBilledTokensPerTurn, 0)
})

test('per-target cap blocks the same target after N fetches', () => {
  const h = harness({ perTarget: 2, maxToolCallsPerTurn: 100, maxFetchesPerTurn: 100 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'allow')
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'allow')
  const blocked = h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A }))
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /already been fetched 2 times/)
})

test('two 404s refuse every later suffix variant', async () => {
  const h = harness({ perTarget: 10, maxFailures: 2, maxToolCallsPerTurn: 100, maxFetchesPerTurn: 100 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  const result404 = { isError: true, content: [{ type: 'text', text: 'HTTP 404 Not Found' }] }
  await h.call('tools/post-execute', h.exec('web_fetch', { url: URL_A }), result404)
  await h.call('tools/post-execute', h.exec('web_fetch', { url: URL_A }), result404)
  const blocked = h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A + '.md5' }))
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /already failed 2 times/)
})

test('tool-call budget cancels the turn and ignores user messages', () => {
  const h = harness({ maxToolCallsPerTurn: 3, maxFetchesPerTurn: 100 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  for (let i = 0; i < 3; i++) {
    assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: `echo ${i}` })).kind, 'allow')
  }
  // A user message must not hand the runaway a fresh budget.
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [{ source: { kind: 'user' } }] })
  const blocked = h.call('tools/pre-execute', h.exec('bash', { command: 'echo again' }))
  assert.equal(blocked.kind, 'deny')
  assert.equal(h.agent.cancelled.length, 1)
  assert.equal(h.agent.cancelOptions[0].keepInbox, true)
  // A new turn resets the per-turn budget.
  h.call('agent/pre-step', { agent: h.agent, turn: 2, messages: [] })
  assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: 'echo t2' })).kind, 'allow')
})

test('fetch budget blocks after N distinct targets', () => {
  const h = harness({ maxToolCallsPerTurn: 100, maxFetchesPerTurn: 2, maxFetchesPerHour: 100 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: 'https://example.com/1' })).kind, 'allow')
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: 'https://example.com/2' })).kind, 'allow')
  const blocked = h.call('tools/pre-execute', h.exec('web_fetch', { url: 'https://example.com/3' }))
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /3 web_fetch calls/)
})

test('hourly budget survives per-turn reset', () => {
  const h = harness({
    maxToolCallsPerTurn: 100, maxFetchesPerTurn: 100, maxFetchesPerHour: 4,
  })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  for (let i = 1; i <= 4; i++) {
    assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: `https://example.com/${i}` })).kind, 'allow')
  }
  h.call('agent/pre-step', { agent: h.agent, turn: 2, messages: [] })
  const blocked = h.call('tools/pre-execute', h.exec('web_fetch', { url: 'https://example.com/5' }))
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /in the last hour/)
})

test('wall-clock budget cancels a turn that runs too long', () => {
  const realNow = Date.now
  let now = 1_000_000
  Date.now = () => now
  try {
    const h = harness({ maxTurnMinutes: 1, maxToolCallsPerTurn: 100, maxFetchesPerTurn: 100 })
    h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
    now += 61_000
    const blocked = h.call('tools/pre-execute', h.exec('bash', { command: 'echo late' }))
    assert.equal(blocked.kind, 'deny')
    assert.match(blocked.reason, /more than 1 minutes/)
    assert.equal(h.agent.cancelled.length, 1)
  } finally {
    Date.now = realNow
  }
})

test('waiting for ask_user_question does not count toward the wall clock', async () => {
  const realNow = Date.now
  let now = 1_000_000
  Date.now = () => now
  try {
    const h = harness({ maxTurnMinutes: 1, maxToolCallsPerTurn: 100, maxFetchesPerTurn: 100 })
    h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })

    assert.equal(h.call('tools/pre-execute', h.exec('ask_user_question', { question: 'x' })).kind, 'allow')
    now += 61_000
    await h.call('tools/post-execute', h.exec('ask_user_question', { question: 'x' }), {
      content: [{ type: 'text', text: 'answered' }],
    })

    // 61s elapsed, but all of it was user-wait: still inside the 1-minute budget.
    assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: 'echo ok' })).kind, 'allow')

    // Another 61s of real work: 61s net after subtracting the paused user-wait.
    now += 61_000
    const blocked = h.call('tools/pre-execute', h.exec('bash', { command: 'echo late' }))
    assert.equal(blocked.kind, 'deny')
  } finally {
    Date.now = realNow
  }
})

test('per-target counts reset on a new turn, failure memory survives', () => {
  const h = harness({ perTarget: 2, maxToolCallsPerTurn: 100, maxFetchesPerTurn: 100 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'allow')
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'allow')
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'deny')

  h.call('agent/pre-step', { agent: h.agent, turn: 2, messages: [] })
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'allow')
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'allow')
  assert.equal(h.call('tools/pre-execute', h.exec('web_fetch', { url: URL_A })).kind, 'deny')
})

test('waiting for an approval does not count toward the wall clock', async () => {
  const realNow = Date.now
  let now = 1_000_000
  Date.now = () => now
  try {
    const h = harness({ maxTurnMinutes: 1, maxToolCallsPerTurn: 100, maxFetchesPerTurn: 100 })
    h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
    await h.call('approval/request', { agent: h.agent, toolName: 'bash' }, async () => {
      now += 61_000
      return { kind: 'allowed-once' }
    })
    // 61s of approval wait is paused, so the next tool is still inside budget.
    assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: 'echo ok' })).kind, 'allow')
    now += 61_000
    assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: 'echo late' })).kind, 'deny')
  } finally {
    Date.now = realNow
  }
})

test('billed token budget cancels a few expensive calls', () => {
  const h = harness({
    maxBilledTokensPerTurn: 1000,
    maxTotalTokensPerTurn: 0,
    maxToolCallsPerTurn: 100,
  })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  h.call('session/event', h.agent.session, {
    type: 'assistant/message',
    data: { turn: 1, usage: { inputTokens: 700, outputTokens: 400 } },
  })
  assert.equal(h.agent.cancelled.length, 1)
  assert.match(h.agent.cancelled[0].reason, /billed tokens 1100/)
})

test('total token budget counts cached context and cancels', () => {
  const h = harness({
    maxBilledTokensPerTurn: 0,
    maxTotalTokensPerTurn: 1000,
    maxToolCallsPerTurn: 100,
  })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  h.call('session/event', h.agent.session, {
    type: 'assistant/message',
    data: { turn: 1, usage: { inputTokens: 100, outputTokens: 100, cacheReadTokens: 900 } },
  })
  assert.equal(h.agent.cancelled.length, 1)
  assert.match(h.agent.cancelled[0].reason, /total tokens 1100/)
})

test('hourly token budget survives per-turn reset', () => {
  const h = harness({
    maxBilledTokensPerTurn: 0,
    maxTotalTokensPerTurn: 0,
    maxBilledTokensPerHour: 1000,
    maxTotalTokensPerHour: 0,
    maxToolCallsPerTurn: 100,
  })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  h.call('session/event', h.agent.session, {
    type: 'assistant/message',
    data: { turn: 1, usage: { inputTokens: 600, outputTokens: 0 } },
  })
  assert.equal(h.agent.cancelled.length, 0)

  h.call('agent/pre-step', { agent: h.agent, turn: 2, messages: [] })
  h.call('session/event', h.agent.session, {
    type: 'assistant/message',
    data: { turn: 2, usage: { inputTokens: 600, outputTokens: 0 } },
  })
  assert.equal(h.agent.cancelled.length, 1)
  assert.match(h.agent.cancelled[0].reason, /billed tokens 1200/)
})

test('distinct long work is allowed when the total call cap is disabled', () => {
  const h = harness({ maxToolCallsPerTurn: 0, maxTurnMinutes: 0, maxIdenticalCalls: 6 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  for (let i = 0; i < 200; i++) {
    assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: `echo distinct-${i}` })).kind, 'allow')
  }
  assert.equal(h.agent.cancelled.length, 0)
})

test('identical tool calls are hard-blocked before the turn is cancelled', async () => {
  const h = harness({ maxIdenticalCalls: 3, cancelIdenticalCalls: 5, maxToolCallsPerTurn: 0 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  for (let i = 0; i < 3; i++) {
    assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: 'same' })).kind, 'allow')
    await h.call('tools/post-execute', h.exec('bash', { command: 'same' }), {})
  }
  const blocked = h.call('tools/pre-execute', h.exec('bash', { command: 'same' }))
  assert.equal(blocked.kind, 'deny')
  // Denied attempts still count; two more push it over the cancel threshold.
  await h.call('tools/post-execute', h.exec('bash', { command: 'same' }), {})
  await h.call('tools/post-execute', h.exec('bash', { command: 'same' }), {})
  const cancelled = h.call('tools/pre-execute', h.exec('bash', { command: 'same' }))
  assert.equal(cancelled.kind, 'deny')
  assert.equal(h.agent.cancelled.length, 1)
})

test('two 404s in one directory block other file names there', async () => {
  const h = harness({ maxBucketFailures: 2, maxToolCallsPerTurn: 0, maxFetchesPerTurn: 100 })
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  const fail = { isError: true, content: [{ type: 'text', text: 'HTTP 404 Not Found' }] }
  await h.call('tools/post-execute', h.exec('web_fetch', { url: 'https://example.com/dir/a.ts' }), fail)
  await h.call('tools/post-execute', h.exec('web_fetch', { url: 'https://example.com/dir/b.ts' }), fail)
  const blocked = h.call('tools/pre-execute', h.exec('web_fetch', { url: 'https://example.com/dir/c.ts' }))
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /2 fetches in "example.com\/dir"/)
})

test('separate agents keep separate budgets', () => {
  const h = harness({ maxToolCallsPerTurn: 2, maxFetchesPerTurn: 100 })
  const other = { cancelled: [], cancel(cause) { this.cancelled.push(cause) } }
  h.call('agent/pre-step', { agent: h.agent, turn: 1, messages: [] })
  h.call('agent/pre-step', { agent: other, turn: 1, messages: [] })
  for (let i = 0; i < 2; i++) {
    assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: `a${i}` })).kind, 'allow')
  }
  assert.equal(h.call('tools/pre-execute', h.exec('bash', { command: 'a3' })).kind, 'deny')
  const otherExec = { name: 'bash', arguments: { command: 'b1' }, agent: other }
  assert.equal(h.call('tools/pre-execute', otherExec).kind, 'allow')
  assert.equal(other.cancelled.length, 0)
})
