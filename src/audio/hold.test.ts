import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SEND_DELAY, holdInput, normalizeSendDelay, startSendHold, WAIT_LIMIT_SECONDS } from './hold'

describe('startSendHold', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('counts down and then lets the send go ahead', async () => {
    const ticks: number[] = []
    const hold = startSendHold(left => ticks.push(left), 3)
    expect(ticks).toEqual([3])
    await vi.advanceTimersByTimeAsync(3000)
    expect(ticks).toEqual([3, 2, 1])
    expect(await hold.done).toBe('sent')
  })
  it('honours other lengths', async () => {
    const hold = startSendHold(() => {}, 10)
    await vi.advanceTimersByTimeAsync(9900)
    let result: string | null = null
    void hold.done.then(v => { result = v })
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(result).toBe('sent')
  })
  it('cancelling inside the window means nothing is sent, and stops the clock', async () => {
    const ticks: number[] = []
    const hold = startSendHold(left => ticks.push(left), 3)
    await vi.advanceTimersByTimeAsync(1500)
    hold.cancel()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await hold.done).toBe('cancelled')
    expect(ticks).toEqual([3, 2])
  })
  it('sendNow skips the rest of the wait', async () => {
    const hold = startSendHold(() => {}, 10)
    await vi.advanceTimersByTimeAsync(1200)
    hold.sendNow()
    expect(await hold.done).toBe('sent')
  })
  it('a late cancel or skip changes nothing once it has settled', async () => {
    const hold = startSendHold(() => {}, 1)
    await vi.advanceTimersByTimeAsync(1000)
    hold.cancel()
    expect(await hold.done).toBe('sent')
    const cancelled = startSendHold(() => {}, 3)
    cancelled.cancel()
    cancelled.sendNow()
    expect(await cancelled.done).toBe('cancelled')
  })
  it('pauses while the menu is open and carries on from the same second', async () => {
    const ticks: number[] = []
    const hold = startSendHold(left => ticks.push(left), 3)
    await vi.advanceTimersByTimeAsync(1000)
    hold.pause()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ticks).toEqual([3, 2])
    expect(hold.left).toBe(2)
    hold.resume()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await hold.done).toBe('sent')
  })
  it('does not start a second clock if resumed twice', async () => {
    const ticks: number[] = []
    const hold = startSendHold(left => ticks.push(left), 5)
    hold.resume()
    hold.resume()
    await vi.advanceTimersByTimeAsync(1000)
    expect(ticks).toEqual([5, 4])
    hold.cancel()
  })
})

describe('holdInput: tap, then hold, cancels', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a tap then a hold cancels, even when the hold lands after the countdown would have ended', async () => {
    const hold = startSendHold(() => {}, 1)
    await vi.advanceTimersByTimeAsync(600)
    holdInput(hold, 'tap')
    await vi.advanceTimersByTimeAsync(1500) // the press takes longer than the second that was left
    holdInput(hold, 'longPress')
    expect(await hold.done).toBe('cancelled')
  })
  it('a tap stops the clock, so Cancel in the menu still works however long the menu takes', async () => {
    const ticks: number[] = []
    const hold = startSendHold(left => ticks.push(left), 3)
    await vi.advanceTimersByTimeAsync(1200)
    holdInput(hold, 'tap')
    holdInput(hold, 'foregroundExit') // the menu opens…
    await vi.advanceTimersByTimeAsync(20_000)
    holdInput(hold, 'foregroundEnter') // …and closes: a stopped countdown does not restart
    await vi.advanceTimersByTimeAsync(20_000)
    expect(hold.waiting).toBe(true)
    expect(ticks.at(-1)).toBe(2)
    hold.cancel() // Cancel voice send
    expect(await hold.done).toBe('cancelled')
  })
  it('after a tap, a swipe still sends', async () => {
    const hold = startSendHold(() => {}, 3)
    holdInput(hold, 'tap')
    holdInput(hold, 'swipe')
    expect(await hold.done).toBe('sent')
  })
  it('without a tap, the menu or a notification only pauses the countdown', async () => {
    const hold = startSendHold(() => {}, 2)
    holdInput(hold, 'foregroundExit')
    await vi.advanceTimersByTimeAsync(10_000)
    holdInput(hold, 'foregroundEnter')
    await vi.advanceTimersByTimeAsync(2000)
    expect(await hold.done).toBe('sent')
  })
})

describe('a stopped countdown is bounded', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a tap with nothing after it expires (never sends) once the wait limit passes', async () => {
    const hold = startSendHold(() => {}, 3)
    holdInput(hold, 'tap')
    let result: string | null = null
    void hold.done.then(v => { result = v })
    await vi.advanceTimersByTimeAsync(WAIT_LIMIT_SECONDS * 1000 - 100)
    expect(result).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(result).toBe('expired')
  })
  it('honours a custom wait limit, and a second tap does not extend it', async () => {
    const hold = startSendHold(() => {}, 3, 10)
    holdInput(hold, 'tap')
    await vi.advanceTimersByTimeAsync(9000)
    holdInput(hold, 'tap')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await hold.done).toBe('expired')
  })
  it('a swipe or a hold inside the wait settles it once; the timer cannot fire afterwards', async () => {
    const sent = startSendHold(() => {}, 3, 10)
    holdInput(sent, 'tap')
    holdInput(sent, 'swipe')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await sent.done).toBe('sent')
    const cancelled = startSendHold(() => {}, 3, 10)
    holdInput(cancelled, 'tap')
    holdInput(cancelled, 'longPress')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await cancelled.done).toBe('cancelled')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('normalizeSendDelay', () => {
  it('accepts the offered choices, including off', () => {
    for (const v of [0, 1, 3, 5, 10]) expect(normalizeSendDelay(v)).toBe(v)
  })
  it('falls back to the default for anything else', () => {
    for (const v of [2, -1, 99, '3', null, undefined, NaN]) expect(normalizeSendDelay(v)).toBe(DEFAULT_SEND_DELAY)
  })
})
