import * as sdk from '@evenrealities/even_hub_sdk'
import type { EvenHubEvent } from '@evenrealities/even_hub_sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WAIT_LIMIT_SECONDS } from '../audio/hold'
import type { Fleet, FleetState, OpenHandler } from '../fleet'
import { DEFAULT_SETTINGS } from '../settings'
import type { PinnedThread } from '../t3/types'
import { GlassesController } from './controller'

/**
 * The controller driven end to end through the SDK event handler it registers, as the glasses deliver
 * input: a tap is a text event whose eventType protobuf omits (0), a long press is a sys event, the menu
 * is a menuItemClickEvent. Uploads are counted on the machine's sendVoice.
 */

const T = sdk.OsEventTypeList
const MENU_CANCEL_SEND = 1

/** Any method not given answers with a harmless no-op, so rendering paths need no hand-written stubs. */
const lenient = <O extends object>(base: O): O => new Proxy(base, {
  get(target, prop) {
    if (prop in target) return (target as Record<PropertyKey, unknown>)[prop]
    if (prop === 'then' || typeof prop === 'symbol') return undefined
    return () => undefined
  },
})

const threadOf = (id: string, title: string): PinnedThread => ({
  machineId: 'm1', machineLabel: 'Box', id, title, project: '', status: 'idle', needsInput: false,
  updatedAt: '2026-12-05T10:00:00.000Z', runStartedAt: null,
})

/** One second of a loud tone: audible speech as far as the recorder's checks go. */
const speech = () => {
  const pcm = new Uint8Array(32_000)
  const view = new DataView(pcm.buffer)
  for (let i = 0; i < pcm.length / 2; i++) view.setInt16(i * 2, Math.round(8000 * Math.sin(i / 8)), true)
  return pcm
}

function setup(sendDelay = 3) {
  const threads = new Map<string, PinnedThread>([['a', threadOf('a', 'Thread A')], ['b', threadOf('b', 'Thread B')]])
  const sendVoice = vi.fn(async (_thread: { id: string }, _wav: Uint8Array, _prompt: string) => {})
  /** New threads, by the machine that launched them, with the settings each launch was given. */
  const launch = vi.fn(async (_machineId: string, _input: { settings: { projectId: string; model: string; runtimeMode: string } }) => 'new-thread')
  const makeMachine = (id: string, label: string, projects: { id: string; title: string }[]) => lenient({
    id,
    record: { id, label },
    thread: (threadId: string) => (id === 'm1' ? threads.get(threadId) : undefined),
    openThread: () => ({ close() {} }),
    projects: () => projects,
    config: () => Promise.reject(new Error('offline')),
    sendVoice,
    launch: (input: { settings: { projectId: string; model: string; runtimeMode: string } }) => launch(id, input),
  })
  const machine = makeMachine('m1', 'Box', [{ id: 'p1', title: 'Project One' }])
  const machine2 = makeMachine('m2', 'Other box', [{ id: 'p2', title: 'Project Two' }])
  const machines: Record<string, typeof machine> = { m1: machine, m2: machine2 }
  let handler: (event: EvenHubEvent) => void = () => {}
  const bridge = lenient({
    onEvenHubEvent: (fn: (event: EvenHubEvent) => void) => { handler = fn; return () => {} },
    createStartUpPageContainer: async () => 0,
    rebuildPageContainer: async () => true,
    textContainerUpgrade: async () => true,
    updateImageRawData: async () => 0,
    shutDownPageContainer: async () => true,
    audioControl: async () => true,
  })
  let openHandler: OpenHandler = () => false
  const state: FleetState = {
    phase: 'ready',
    machines: [{ id: 'm1', label: 'Box', host: 'box', link: 'live', error: null, canOperate: true, threadCount: 2 }],
    defaultMachineId: 'm1',
    threads: [...threads.values()],
    others: [],
    settings: { ...DEFAULT_SETTINGS, sendDelay },
    notice: null,
  }
  const fleet = lenient({
    state,
    machine: (id: string | null | undefined) => (id ? machines[id] : undefined),
    get defaultMachine() { return machines[state.defaultMachineId ?? ''] },
    subscribe: () => () => {},
    setOpenHandler: (fn: OpenHandler) => { openHandler = fn },
    updateSettings: (patch: Partial<FleetState['settings']>) => saveSettings(patch),
  }) as unknown as Fleet
  /** Saving settings resolves at once unless a test holds it to act during the save. */
  let saveSettings = async (patch: Partial<FleetState['settings']>) => { state.settings = { ...state.settings, ...patch } }
  const store = { get: async () => null, set: async () => {} }
  const controller = new GlassesController(sdk, bridge as never, fleet, store)
  const peek = controller as unknown as {
    notice: string; hold: unknown; current: PinnedThread | null; screen: string; page: string
    statusRow(busy: boolean): { text: string }
    openCompose(kind: 'thread' | 'page'): Promise<void>
    switchPage(page: string): Promise<void>
    refresh(): Promise<void>
    /** What each text slot on the glasses last showed. */
    sent: Map<string, string>
  }

  const send = async (event: EvenHubEvent) => { handler(event); await vi.advanceTimersByTimeAsync(0) }
  const input = {
    tap: () => send({ textEvent: {} } as EvenHubEvent), // eventType 0 (CLICK) is omitted on the wire
    longPress: () => send({ sysEvent: { eventType: T.LONG_PRESS_EVENT } } as EvenHubEvent),
    release: () => send({ sysEvent: { eventType: T.LONG_PRESS_RELEASE_EVENT } } as EvenHubEvent),
    doubleTap: () => send({ sysEvent: { eventType: T.DOUBLE_CLICK_EVENT } } as EvenHubEvent),
    swipe: () => send({ textEvent: { eventType: T.SCROLL_BOTTOM_EVENT } } as EvenHubEvent),
    foregroundExit: () => send({ sysEvent: { eventType: T.FOREGROUND_EXIT_EVENT } } as EvenHubEvent),
    foregroundEnter: () => send({ sysEvent: { eventType: T.FOREGROUND_ENTER_EVENT } } as EvenHubEvent),
    menu: (itemID: number) => send({ menuItemClickEvent: { itemID } } as EvenHubEvent),
    audio: () => send({ audioEvent: { audioPcm: speech() } } as EvenHubEvent),
  }
  return {
    controller, peek, threads, sendVoice, launch, input, state,
    holdSettingsSave(during: () => Promise<void>) {
      const save = saveSettings
      saveSettings = async patch => { await during(); await save(patch) }
    },
    start: () => controller.start(),
    openFromPhone: (threadId: string) => openHandler('m1', threadId),
    /** Hold, speak, release: the grace period starts. */
    async record() {
      await input.longPress()
      await input.audio()
      await input.release()
    },
  }
}

describe('voice send grace period, through the controller', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('without any input, the countdown sends once to the thread it was recorded in', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    expect(g.peek.hold).not.toBeNull()
    await vi.advanceTimersByTimeAsync(3000)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
    expect(g.sendVoice.mock.calls[0][0].id).toBe('a')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
  })

  it('tap, then hold, cancels even when the hold lands after the 3 s deadline: nothing is uploaded', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    await vi.advanceTimersByTimeAsync(800)
    await g.input.tap()
    await vi.advanceTimersByTimeAsync(4000) // past where the 3 s countdown would have ended
    expect(g.sendVoice).not.toHaveBeenCalled()
    await g.input.longPress()
    expect(g.peek.hold).toBeNull()
    expect(g.peek.notice).toBe('Cancelled. Nothing was sent.')
    await vi.advanceTimersByTimeAsync(WAIT_LIMIT_SECONDS * 2000)
    expect(g.sendVoice).not.toHaveBeenCalled()
  })

  it('Cancel voice send in the menu works however long the menu takes, after the tap that opened it', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    await vi.advanceTimersByTimeAsync(500)
    await g.input.tap()
    await vi.advanceTimersByTimeAsync(3000) // the hold, and the menu appearing, outlast the 3 s countdown
    await g.input.foregroundExit() // the Even menu opens
    await vi.advanceTimersByTimeAsync(20_000)
    await g.input.foregroundEnter()
    await g.input.menu(MENU_CANCEL_SEND)
    expect(g.peek.notice).toBe('Cancelled. Nothing was sent.')
    await vi.advanceTimersByTimeAsync(WAIT_LIMIT_SECONDS * 2000)
    expect(g.sendVoice).not.toHaveBeenCalled()
  })

  it('while waiting, the hint offers a plain hold to cancel, and a swipe sends', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    await g.input.tap()
    expect(g.peek.statusRow(false).text).toBe('● waiting · swipe: send · hold: cancel')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(g.sendVoice).not.toHaveBeenCalled()
    await g.input.swipe()
    await vi.advanceTimersByTimeAsync(0)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
  })

  it('a stray tap with nothing after it discards the message at the wait limit, once, and frees the touchpad', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    await g.input.tap()
    await vi.advanceTimersByTimeAsync(WAIT_LIMIT_SECONDS * 1000 - 500)
    expect(g.peek.hold).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    expect(g.peek.hold).toBeNull()
    expect(g.peek.notice).toBe('Voice message discarded (no action).')
    // The menu's Cancel arriving just after stays quiet rather than saying "Nothing to cancel."
    await g.input.menu(MENU_CANCEL_SEND)
    expect(g.peek.notice).toBe('Voice message discarded (no action).')
    // The swipe after expiry is an ordinary scroll, not a late send.
    await g.input.swipe()
    await vi.advanceTimersByTimeAsync(WAIT_LIMIT_SECONDS * 2000)
    expect(g.sendVoice).not.toHaveBeenCalled()
  })

  it('opening another thread from the phone while the message waits does not redirect it', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    await g.input.tap()
    expect(await g.openFromPhone('b')).toBe(true)
    expect(g.peek.current?.id).toBe('b')
    await g.input.swipe()
    await vi.advanceTimersByTimeAsync(0)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
    expect(g.sendVoice.mock.calls[0][0].id).toBe('a')
    expect(g.peek.notice).toBe('● sent to Thread A')
  })

  it('also when the countdown runs out on its own after switching threads', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    await g.openFromPhone('b')
    await vi.advanceTimersByTimeAsync(3000)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
    expect(g.sendVoice.mock.calls[0][0].id).toBe('a')
  })

  it('a thread missing from the thread list (filtered, not deleted) still gets the message', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    await g.input.tap()
    await g.openFromPhone('b')
    g.threads.delete('a') // e.g. a reconnect brought back a filtered list
    await g.input.swipe()
    await vi.advanceTimersByTimeAsync(0)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
    expect(g.sendVoice.mock.calls[0][0].id).toBe('a')
    expect(g.peek.notice).toBe('● sent to Thread A')
  })

  it('if the server rejects the send because the thread is gone, that is shown', async () => {
    const g = setup()
    await g.start()
    await g.openFromPhone('a')
    await g.record()
    g.threads.delete('a')
    g.sendVoice.mockRejectedValueOnce(new Error('Thread not found.'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
    expect(g.peek.notice).toBe('Thread not found.')
  })
})

describe('a voice message to a page', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const page = { id: 'thread:m1:a' as const, machineId: 'm1', threadId: 'a', title: 'Page A', updates: 'timer' as const }
  const onPage = async () => {
    const g = setup()
    g.state.settings = { ...g.state.settings, threadPages: [page], pages: [...g.state.settings.pages, page.id] }
    await g.start()
    await g.peek.switchPage(page.id)
    return g
  }

  it('is discarded with a notice if the page is removed while it waits', async () => {
    const g = await onPage()
    await g.record()
    await g.input.tap()
    g.state.settings = { ...g.state.settings, threadPages: [], pages: g.state.settings.pages.filter(p => p !== page.id) }
    await g.input.swipe()
    await vi.advanceTimersByTimeAsync(0)
    expect(g.sendVoice).not.toHaveBeenCalled()
    expect(g.peek.notice).toBe('Voice message discarded: its page was removed.')
  })

  it('the discard notice is visible on Pinned after the fleet drops the page', async () => {
    const g = await onPage()
    await g.record()
    await g.input.tap()
    g.state.settings = { ...g.state.settings, threadPages: [], pages: g.state.settings.pages.filter(p => p !== page.id) }
    await g.peek.switchPage(g.state.settings.pages[0])
    await g.input.swipe()
    await vi.advanceTimersByTimeAsync(0)
    await g.peek.refresh()
    expect(g.sendVoice).not.toHaveBeenCalled()
    expect([...g.peek.sent.values()].join(' | ')).toContain('Voice message discarded: its page was removed.')
  })

  it('still goes to the page\'s thread when that thread is missing from the thread list', async () => {
    const g = await onPage()
    await g.record()
    g.threads.delete('a')
    await vi.advanceTimersByTimeAsync(3000)
    expect(g.sendVoice).toHaveBeenCalledTimes(1)
    expect(g.sendVoice.mock.calls[0][0].id).toBe('a')
    expect(g.peek.notice).toBe('● sent, the page will update')
  })
})

describe('a new thread from the compose screen keeps what was set when the recording stopped', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const launchSettings = { projectId: 'p1', model: 'model-one', runtimeMode: 'approval-required' as const }

  it('changing project and machine during the grace period still launches on the captured machine and project', async () => {
    const g = setup()
    g.state.settings = { ...g.state.settings, ...launchSettings }
    await g.start()
    await g.peek.openCompose('thread')
    await g.record()
    // On the phone, mid-countdown: another machine, its project, another model and runtime mode.
    g.state.defaultMachineId = 'm2'
    g.state.settings = { ...g.state.settings, projectId: 'p2', model: 'model-two', runtimeMode: 'full-access' }
    await vi.advanceTimersByTimeAsync(3000)
    expect(g.launch).toHaveBeenCalledTimes(1)
    const [machineId, input] = g.launch.mock.calls[0]
    expect(machineId).toBe('m1')
    expect(input.settings).toMatchObject(launchSettings)
    expect(g.peek.current).toMatchObject({ machineId: 'm1', id: 'new-thread', project: 'Project One' })
  })

  it('the compose screen shows the captured machine, project and model until the send settles', async () => {
    const g = setup()
    g.state.settings = { ...g.state.settings, ...launchSettings }
    await g.start()
    await g.peek.openCompose('thread')
    expect(g.peek.sent.get('body')).toContain('Box · Project One')
    await g.record()
    await g.input.tap()
    g.state.defaultMachineId = 'm2'
    g.state.settings = { ...g.state.settings, projectId: 'p2', model: 'model-two' }
    await g.peek.refresh()
    expect(g.peek.sent.get('body')).toContain('Box · Project One')
    expect(g.peek.sent.get('body')).toContain('model-one')
    // Cancelled: the screen follows the phone again.
    await g.input.longPress()
    await vi.advanceTimersByTimeAsync(0)
    await g.peek.refresh()
    expect(g.peek.sent.get('body')).toContain('Other box · Project Two')
    expect(g.peek.sent.get('body')).toContain('model-two')
    expect(g.launch).not.toHaveBeenCalled()
  })

  it('also after a tap stops the countdown and the message waits for a swipe', async () => {
    const g = setup()
    g.state.settings = { ...g.state.settings, ...launchSettings }
    await g.start()
    await g.peek.openCompose('page')
    await g.record()
    await g.input.tap()
    g.state.settings = { ...g.state.settings, projectId: 'p2', model: 'model-two' }
    await vi.advanceTimersByTimeAsync(20_000)
    await g.input.swipe()
    await vi.advanceTimersByTimeAsync(0)
    expect(g.launch).toHaveBeenCalledTimes(1)
    expect(g.launch.mock.calls[0][0]).toBe('m1')
    expect(g.launch.mock.calls[0][1].settings).toMatchObject(launchSettings)
  })

  it('a thread opened from the phone while the new page is being saved is not replaced by the page', async () => {
    const g = setup()
    await g.start()
    await g.peek.openCompose('page')
    let opened: boolean | undefined
    g.holdSettingsSave(async () => {
      opened = await g.openFromPhone('b')
    })
    await g.record()
    await vi.advanceTimersByTimeAsync(3000)
    await vi.advanceTimersByTimeAsync(0)
    expect(g.launch).toHaveBeenCalledTimes(1)
    expect(g.state.settings.pages).toContain('thread:m1:new-thread')
    // The send still owns the glasses: the phone is told they are busy rather than having its thread
    // opened and then swapped for the page.
    expect(opened).toBe(false)
    expect(g.peek.screen).toBe('list')
    expect(g.peek.page).toBe('thread:m1:new-thread')
  })

  it('leaving the compose screen on the glasses during the page save is not overridden either', async () => {
    const g = setup()
    await g.start()
    await g.peek.openCompose('page')
    const before = g.peek.page
    g.holdSettingsSave(async () => {
      void g.input.doubleTap() // back to the list (the event handler acts synchronously)
      await g.peek.openCompose('thread') // and into a fresh compose screen
    })
    await g.record()
    await vi.advanceTimersByTimeAsync(3000)
    await vi.advanceTimersByTimeAsync(0)
    expect(g.launch).toHaveBeenCalledTimes(1)
    expect(g.peek.screen).toBe('compose')
    expect(g.peek.page).toBe(before)
    expect(g.peek.notice).toBe('● page started')
  })
})
