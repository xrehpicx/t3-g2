import { clipWidth, wrapWidth } from '../glasses/font'
import { money, todaySpend, tokens, usageAccounts, type PageMachine } from '../glasses/pages'
import { age, clock, MARK } from '../glasses/screens'
import { isMissing } from '../t3/insights'
import { families } from '../t3/limits'
import { isBusy } from '../t3/pinned'
import type { PinnedThread } from '../t3/types'
import { FIELD_SIZE, type WidgetData, type WidgetField } from './widget'

/** An open thread on some machine, and where it sits in the pinned list (null when not pinned). */
export interface SummaryThread extends PinnedThread {
  pinIndex: number | null
}

export interface SummaryInput {
  threads: SummaryThread[]
  machines: PageMachine[]
  /** What an asking thread is waiting on ("Run a command? npm test"), when known. */
  waitingOn?: (t: SummaryThread) => string
  now: number
}

export const needsYou = (t: PinnedThread) => t.needsInput || t.status === 'waiting'
export const isRunning = (t: PinnedThread) => isBusy(t.status) && !needsYou(t)

const newest = (a: PinnedThread, b: PinnedThread) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)

/**
 * The one thread worth a look: the newest one waiting on you, else the newest one running, else the
 * top pinned thread.
 */
export function urgentThread(threads: SummaryThread[]): SummaryThread | null {
  return [...threads].filter(needsYou).sort(newest)[0]
    ?? [...threads].filter(isRunning).sort(newest)[0]
    ?? [...threads].filter(t => t.pinIndex !== null).sort((a, b) => a.pinIndex! - b.pinIndex!)[0]
    ?? null
}

function markOf(t: PinnedThread): string {
  if (needsYou(t)) return MARK.ask
  if (isRunning(t)) return MARK.run
  if (t.status === 'failed') return MARK.fail
  return MARK.done
}

/** "waiting 4m", "running 3:12", "done 2h ago". */
function stateOf(t: PinnedThread, now: number, waitingOn = ''): string {
  if (needsYou(t)) return waitingOn || `waiting ${age(t.updatedAt, now)}`
  if (isRunning(t)) return t.runStartedAt ? `running ${clock(now - Date.parse(t.runStartedAt))}` : 'running'
  const ago = age(t.updatedAt, now)
  return `${t.status} · ${ago === 'now' ? 'just now' : `${ago} ago`}`
}

/** Lines that fit a field: each clipped to its width, at most its line count. */
function fit(field: WidgetField, lines: string[]): string {
  const { width, lines: max } = FIELD_SIZE[field]
  return lines.filter(Boolean).slice(0, max).map(l => clipWidth(l, width)).join('\n')
}

function pools(machines: PageMachine[]): string[] {
  return families(usageAccounts(machines)).filter(f => f.counted > 0).map(f => {
    const w = f.windows.find(x => x.kind === 'weekly' && !x.label.includes('·')) ?? f.windows[0]
    const left = w ? `${Math.round(100 - w.usedPercent)}% left` : ''
    return f.counted > 1 ? `${f.provider} ${left} · ${f.free}/${f.counted} free` : `${f.provider} ${left}`
  })
}

export function widgetData({ threads, machines, waitingOn = () => '', now }: SummaryInput): WidgetData {
  const asking = threads.filter(needsYou).sort(newest)
  const running = threads.filter(isRunning).sort(newest)
  const offline = machines.filter(m => !m.online).map(m => m.label)

  const counts = [
    asking.length ? `${MARK.ask} ${asking.length} ${asking.length === 1 ? 'needs' : 'need'} you` : '',
    running.length ? `${MARK.run} ${running.length} running` : '',
  ].filter(Boolean)
  const status = offline.length === machines.length && machines.length
    ? `${MARK.fail} T3 offline`
    : counts.length ? counts.join('   ') : `${MARK.done} All quiet`

  const urgent = urgentThread(threads)
  const urgentLines = urgent
    ? [...wrapWidth(`${markOf(urgent)} ${urgent.title}`, FIELD_SIZE.urgent.width).slice(0, 2), stateOf(urgent, now, waitingOn(urgent))]
    : ['Nothing pinned.']

  const today = todaySpend(machines)
  const spends = machines.map(m => m.insights.usage).filter(u => u && !isMissing(u))
  const todayTokens = spends.reduce((s, u) => s + (u && !isMissing(u) ? u.today.tokens : 0), 0)
  const spend = today === null ? '' : `Today ${money(today)} · ${tokens(todayTokens)} tokens`

  const limitLines = pools(machines)

  // Expanded: waiting threads, then running ones, then the rest of the pinned list.
  const listed = new Set<string>()
  const rows: string[] = []
  const add = (t: SummaryThread) => {
    const key = `${t.machineId}:${t.id}`
    if (listed.has(key)) return
    listed.add(key)
    rows.push(`${markOf(t)} ${t.title} · ${stateOf(t, now, waitingOn(t))}`)
  }
  asking.forEach(add)
  running.forEach(add)
  threads.filter(t => t.pinIndex !== null).sort((a, b) => a.pinIndex! - b.pinIndex!).forEach(add)

  const summary = [status, spend ? spend.replace(' tokens', ' tok') : '', offline.length && offline.length < machines.length ? `${offline.join(', ')} offline` : '']
    .filter(Boolean).join('   ')

  return {
    status: fit('status', [status]),
    urgent: fit('urgent', urgentLines),
    spend: fit('spend', [spend]),
    limits: fit('limits', limitLines),
    summary: fit('summary', [summary]),
    threads: fit('threads', rows.length ? rows : ['Nothing pinned.']),
    pools: fit('pools', limitLines.length ? wrapWidth(limitLines.join(' · '), FIELD_SIZE.pools.width) : []),
  }
}
