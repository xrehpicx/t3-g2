import { describe, expect, it, vi } from 'vitest'
import { Fleet } from './fleet'
import type { Store } from './t3/session'

const memory = (): Store => {
  const data = new Map<string, string>()
  return { get: async k => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), remove: async k => void data.delete(k) }
}
const net = { fetch: () => { throw new Error('no network') }, WebSocket: class {}, inEven: false } as never

describe('Fleet.openOnGlasses', () => {
  it('says so when no glasses are connected', async () => {
    const fleet = new Fleet(net, memory(), 'test')
    expect(await fleet.openOnGlasses('demo', 'd1')).toBe('no-glasses')
  })
  it('hands the thread to the glasses', async () => {
    const fleet = new Fleet(net, memory(), 'test')
    const seen: Array<[string, string]> = []
    fleet.setOpenHandler((machineId, threadId) => { seen.push([machineId, threadId]); return true })
    expect(await fleet.openOnGlasses('demo', 'd1')).toBe('ok')
    expect(seen).toEqual([['demo', 'd1']])
  })
  it('reports busy when the glasses are mid-recording', async () => {
    const fleet = new Fleet(net, memory(), 'test')
    fleet.setOpenHandler(async () => false)
    expect(await fleet.openOnGlasses('demo', 'd1')).toBe('busy')
  })
  it('stops handing threads over once the glasses disconnect', async () => {
    const fleet = new Fleet(net, memory(), 'test')
    fleet.setOpenHandler(() => true)
    fleet.setOpenHandler(null)
    expect(await fleet.openOnGlasses('demo', 'd1')).toBe('no-glasses')
  })
})

describe('Fleet.setMachineOn', () => {
  const record = (id: string, off?: boolean) => ({
    id, label: id, ...(off ? { off } : {}),
    session: { origin: `https://${id}.test`, accessToken: 't', expiresAt: Date.now() + 86_400_000, scope: 'orchestration:read' },
  })
  const saved = async (store: Store) => JSON.parse((await store.get('t3g2.machines')) ?? '[]') as Array<{ id: string; off?: boolean }>

  it('keeps an off machine paired but out of the machine list, and back on again', async () => {
    vi.useFakeTimers()
    const store = memory()
    await store.set('t3g2.machines', JSON.stringify([record('home', true)]))
    const fleet = new Fleet(net, store, 'test')
    await fleet.init()
    expect(fleet.state.phase).toBe('ready')
    expect(fleet.state.machines).toEqual([])
    expect(fleet.state.offMachines.map(m => [m.id, m.off])).toEqual([['home', true]])
    expect(fleet.machine('home')).toBeUndefined()

    await fleet.setMachineOn('home', true)
    expect(fleet.state.machines.map(m => m.id)).toEqual(['home'])
    expect(fleet.state.offMachines).toEqual([])
    expect(fleet.state.defaultMachineId).toBe('home')
    expect(await saved(store)).toEqual([expect.objectContaining({ id: 'home' })])
    expect((await saved(store))[0].off).toBeUndefined()

    await fleet.setMachineOn('home', false)
    expect(fleet.state.machines).toEqual([])
    expect((await saved(store))[0].off).toBe(true)

    await fleet.remove('home')
    expect(fleet.state.offMachines).toEqual([])
    expect(await saved(store)).toEqual([])
    expect(fleet.state.phase).toBe('unpaired')
    vi.useRealTimers()
  })
})
