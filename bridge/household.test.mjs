import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createTurnRoles, emergencyNotification, saidEmergency, turnRole,
} from './household.mjs'
import { createPolicy, DENY_MESSAGES, roleAllows } from './policy.mjs'
import { createBus } from './bus.mjs'
import { createNotifier } from './notify-policy.mjs'
import { isValid, settingDef } from './settings-registry.mjs'
import { Notification } from '../shared/contracts.ts'

const OWNER_ONLY = [
  'Read', 'Glob', 'Grep', 'Bash', 'Write', 'Agent', 'Task', 'TaskOutput', 'ReadMcpResourceTool',
  'mcp__jarvis_memory__search_memory', 'mcp__jarvis_vault__find_receipt', 'mcp__jarvis_vault__list_receipts',
  'mcp__jarvis_workspace__read_file', 'mcp__jarvis_development__run_command', 'mcp__jarvis_tasks__start_task',
  'mcp__jarvis_workflows__run_workflow', 'mcp__jarvis_connectors__gmail_search', 'mcp__jarvis_chrome__chrome_read_page',
  'mcp__jarvis_eyes__look', 'mcp__jarvis_apps__launch_app', 'mcp__jarvis_webhook__send_webhook', 'mcp__exa__web_search_exa',
]

// Everything the owner's own gate would pass, so a refusal below is the role's.
const openPolicy = (extra = {}) => createPolicy({
  allowWrites: true,
  isMemoryTool: () => true,
  isTaskTool: () => true,
  isWorkflowTool: () => true,
  connectorRule: () => ({ allow: true, rule: 'connector-read' }),
  ...extra,
})

test('a guest cannot reach owner-only tools by any path into the policy engine', async () => {
  const audit = []
  const policy = openPolicy({ audit: (e) => audit.push(e) })
  const guest = policy.forSpeaker(() => 'guest')
  const hook = guest.preToolUse().hooks[0]
  const canUse = guest.canUseTool('voice')
  for (const name of OWNER_ONLY) {
    assert.equal(guest.decide({ kind: 'tool', name }).rule, 'role-limited', name)
    assert.equal(guest.decideTool(name), false, name)
    assert.equal((await hook({ tool_name: name })).hookSpecificOutput.permissionDecision, 'deny', name)
    assert.deepEqual(await canUse(name), { behavior: 'deny', message: DENY_MESSAGES.role }, name)
    assert.equal((await guest.authorize({ name })).refusal, DENY_MESSAGES.role, name)
    assert.equal(guest.forAgent('coder').decideTool(name), false, name)
  }
  assert.ok(audit.every((e) => e.decision.verdict === 'deny'))
  for (const name of ['WebSearch', 'ToolSearch', 'mcp__jarvis__display', 'mcp__jarvis_ui__ui_theme']) {
    assert.equal(guest.decideTool(name), true, name)
  }
  // The owner's own view is untouched.
  assert.equal(policy.decideTool('Read'), true)
})

test('roles narrow in order, unknown ones are guests, and never widen the gate', () => {
  assert.equal(roleAllows('member', 'WebFetch'), true)
  assert.equal(roleAllows('guest', 'WebFetch'), false)
  assert.equal(roleAllows('child', 'WebSearch'), false)
  assert.equal(roleAllows('child', 'mcp__jarvis__display'), true)
  for (const role of ['nonsense', '__proto__', undefined]) assert.equal(roleAllows(role, 'Read'), false, String(role))
  const broken = openPolicy().forSpeaker(() => { throw new Error('no') })
  assert.equal(broken.decideTool('Read'), false)
  assert.equal(openPolicy().forSpeaker(undefined).decideTool('Read'), false)
  const owner = createPolicy().forSpeaker(() => 'owner')
  assert.equal(owner.decideTool('Bash'), false)
  const frozen = openPolicy({ isFrozen: () => true }).forSpeaker(() => 'guest')
  assert.equal(frozen.decide({ kind: 'tool', name: 'WebSearch' }).rule, 'frozen')
})

test('the turn role: guest mode wins, the switch turns recognition limits off', () => {
  const child = { role: 'child' }
  assert.equal(turnRole({ speaker: null }), 'owner')
  assert.equal(turnRole({ speaker: child }), 'child')
  assert.equal(turnRole({ speaker: child, enforce: false }), 'owner')
  assert.equal(turnRole({ guestMode: true, enforce: false, speaker: { role: 'owner' } }), 'guest')
  assert.equal(turnRole({ speaker: { role: 'admin' } }), 'guest')
})

test('queued turns are read at the most restricted role still pending', () => {
  let now = 0
  const roles = createTurnRoles({ clock: () => now, ttlMs: 1000 })
  assert.equal(roles.current(), 'owner')
  roles.start('guest')
  roles.start('owner')
  assert.equal(roles.current(), 'guest')
  roles.finish()
  assert.equal(roles.current(), 'owner')
  roles.finish()
  roles.start('child')
  roles.finish()
  assert.equal(roles.current(), 'child') // stays until the next turn
  roles.start('guest')
  now = 2000
  roles.start('owner')
  assert.equal(roles.current(), 'owner')
})

test('the emergency phrase matches whole words only', () => {
  assert.equal(saidEmergency('Please, HELP me now!', 'help me now'), true)
  assert.equal(saidEmergency('help me nowhere', 'help me now'), false)
  assert.equal(saidEmergency('help me', 'Jarvis, help me'), true)
  assert.equal(saidEmergency('can you help me with this', 'jarvis help me'), false)
  assert.equal(saidEmergency('help', 'help'), false)
  assert.equal(saidEmergency('anything', ''), false)
  assert.equal(saidEmergency('મને મદદ કરો', 'મદદ કરો'), true)
  const def = settingDef('JARVIS_EMERGENCY_PHRASE')
  assert.equal(isValid(def, 'help me now'), true)
  assert.equal(isValid(def, 'help'), false)
  assert.equal(def.default, 'off')
  assert.equal(saidEmergency('turn it off', def.default), false)
})

test('the emergency phrase goes down the urgent alert path, even in quiet hours', async () => {
  const bus = createBus()
  const got = []
  const notifier = createNotifier({ bus, quietHours: () => '00:00-23:59', minute: () => 60 })
  notifier.addChannel((n, d) => got.push({ n, d }))
  if (saidEmergency('jarvis help me now', 'help me now')) notifier.submit(emergencyNotification(1000))
  await new Promise((r) => setImmediate(r)) // the bus delivers on a microtask
  assert.equal(got.length, 1)
  assert.equal(got[0].d.rule, 'urgent')
  assert.equal(got[0].d.redact, false)
  assert.ok(Notification.safeParse(got[0].n).success, JSON.stringify(Notification.safeParse(got[0].n).error))
  notifier.stop()
})
