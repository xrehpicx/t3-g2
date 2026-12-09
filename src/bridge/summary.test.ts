import { describe, expect, it } from 'vitest'
import { emptyInsights, type Insights } from '../t3/insights'
import type { LimitAccount } from '../t3/limits'
import { machineConfigs, tokenScopes } from './server'
import { urgentThread, widgetData, type SummaryThread } from './summary'
import { DEFAULT_DATA, LAYOUT, WIDGET_FIELDS, widgetManifest } from './widget'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

function thread(id: string, over: Partial<SummaryThread> = {}): SummaryThread {
  return {
    machineId: 'home', machineLabel: 'home', id, title: `Thread ${id}`, project: '', status: 'completed',
    needsInput: false, updatedAt: ago(60), runStartedAt: null, pinIndex: null, ...over,
  }
}

const machine = (insights: Partial<Insights> = {}, online = true) => ({ id: 'home', label: 'home', online, insights: { ...emptyInsights(), ...insights } })

const spend = (costUsd: number) => ({
  today: { costUsd, tokens: 2_500_000, cachedShare: 0 }, week: { costUsd: costUsd * 5, tokens: 0, cachedShare: 0 }, models: [],
})

const claude = (usedPercent: number): LimitAccount => ({
  key: 'claude:a', machineId: 'home', driver: 'claude', provider: 'Claude', name: 'a', credits: 0,
  windows: [{ label: 'Weekly', kind: 'weekly', usedPercent, resetsAt: ago(-600) }],
} as LimitAccount)

describe('urgentThread', () => {
  it('picks the newest thread waiting on you first', () => {
    const t = urgentThread([
      thread('run', { status: 'running', updatedAt: ago(1) }),
      thread('old-ask', { needsInput: true, updatedAt: ago(30) }),
      thread('new-ask', { needsInput: true, updatedAt: ago(5) }),
    ])
    expect(t?.id).toBe('new-ask')
  })
  it('then the newest running thread, then the top pinned one', () => {
    expect(urgentThread([thread('a', { status: 'running', updatedAt: ago(9) }), thread('b', { status: 'running', updatedAt: ago(2) })])?.id).toBe('b')
    expect(urgentThread([thread('p2', { pinIndex: 1 }), thread('p1', { pinIndex: 0 }), thread('other')])?.id).toBe('p1')
    expect(urgentThread([thread('other')])).toBeNull()
  })
})

describe('widgetData', () => {
  it('counts, the urgent thread with what it waits on, spend and limits', () => {
    const data = widgetData({
      threads: [
        thread('ask', { title: 'Fix login', needsInput: true, updatedAt: ago(4), pinIndex: 0 }),
        thread('run', { title: 'Ship docs', status: 'running', runStartedAt: ago(3), updatedAt: ago(1) }),
        thread('run2', { status: 'running', runStartedAt: ago(10) }),
      ],
      machines: [machine({ usage: spend(12.4), limits: [claude(38)] })],
      waitingOn: t => (t.id === 'ask' ? 'Run a command? npm test' : ''),
      now: NOW,
    })
    expect(data.status).toBe('★ 1 needs you   ▶ 2 running')
    expect(data.urgent).toBe('★ Fix login\nRun a command? npm test')
    expect(data.spend).toBe('Today $12.40 · 2.5M tokens')
    expect(data.limits).toBe('Claude 62% left')
    expect(data.threads.split('\n')).toEqual([
      '★ Fix login · Run a command? npm test',
      '▶ Ship docs · running 3:00',
      '▶ Thread run2 · running 10:00',
    ])
    expect(data.summary).toBe('★ 1 needs you   ▶ 2 running   Today $12.40 · 2.5M tok')
  })

  it('says all quiet, and leaves spend out without the diagnostics scope', () => {
    const data = widgetData({ threads: [thread('p', { pinIndex: 0, updatedAt: ago(120) })], machines: [machine()], now: NOW })
    expect(data.status).toBe('○ All quiet')
    expect(data.urgent).toBe('○ Thread p\ncompleted · 2h ago')
    expect(data.spend).toBe('')
  })

  it('shows when every machine is offline', () => {
    expect(widgetData({ threads: [], machines: [machine({}, false)], now: NOW }).status).toBe('■ T3 offline')
  })

  it('keeps every field within the 512-byte refresh budget', () => {
    const many = Array.from({ length: 40 }, (_, i) => thread(String(i), { title: 'A very long thread title '.repeat(4), needsInput: true }))
    const data = widgetData({ threads: many, machines: [machine({ usage: spend(1), limits: [claude(50)] })], now: NOW })
    for (const f of WIDGET_FIELDS) expect(new TextEncoder().encode(data[f]).length).toBeLessThanOrEqual(512)
  })
})

describe('widget files', () => {
  it('binds every field to a container in a view, and keeps layout text under 32 bytes', () => {
    const names = [...LAYOUT.card.textObject, ...LAYOUT.expanded.textObject].map(t => t.containerName)
    expect(new Set(names)).toEqual(new Set(WIDGET_FIELDS))
    for (const t of [...LAYOUT.card.textObject, ...LAYOUT.expanded.textObject]) {
      expect(new TextEncoder().encode(t.content).length).toBeLessThanOrEqual(32)
      expect(t.yPosition + t.height).toBeLessThanOrEqual(288)
    }
    const manifest = widgetManifest('https://bridge.test/widget')
    expect(Object.keys(manifest.bindings)).toEqual([...WIDGET_FIELDS])
    expect(manifest.defaultData.response).toEqual(DEFAULT_DATA)
  })
})

describe('tokenScopes', () => {
  it('reads the scopes out of a T3 session token', () => {
    const payload = Buffer.from(JSON.stringify({ scopes: ['orchestration:read', 'diagnostics:read'] })).toString('base64url')
    expect(tokenScopes(`${payload}.sig`)).toBe('orchestration:read diagnostics:read')
    expect(tokenScopes('junk')).toBe('orchestration:read')
  })
})

describe('machineConfigs', () => {
  it('reads one machine from T3_ORIGIN and T3_TOKEN', () => {
    expect(machineConfigs({ T3_ORIGIN: 'http://127.0.0.1:3773', T3_TOKEN: 't' })).toEqual([{ label: 'T3', origin: 'http://127.0.0.1:3773', token: 't' }])
    expect(machineConfigs({})).toEqual([])
  })

  it('reads a list from T3_MACHINES and labels unnamed ones by host', () => {
    const list = [{ origin: 'https://desk.example.ts.net', token: 'a' }, { label: 'mac', origin: 'http://10.0.0.2:3773', token: 'b' }]
    expect(machineConfigs({ T3_MACHINES: JSON.stringify(list) }).map(m => m.label)).toEqual(['desk.example.ts.net', 'mac'])
  })

  it('says which setting is wrong', () => {
    expect(() => machineConfigs({ T3_MACHINES: '{' })).toThrow('not valid JSON')
    expect(() => machineConfigs({ T3_MACHINES: '{}' })).toThrow('JSON list')
    expect(() => machineConfigs({ T3_ORIGIN: 'http://x' })).toThrow('token is missing')
    expect(() => machineConfigs({ T3_ORIGIN: 'x:3773', T3_TOKEN: 't' })).toThrow('origin must start')
    const twice = [{ label: 'a', origin: 'http://x', token: 't' }, { label: 'a', origin: 'http://y', token: 't' }]
    expect(() => machineConfigs({ T3_MACHINES: JSON.stringify(twice) })).toThrow('labelled "a"')
  })
})
