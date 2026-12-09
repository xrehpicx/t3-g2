import { useEffect, useMemo, useState } from 'react'
import { Button } from 'even-toolkit/web/button'
import { Input } from 'even-toolkit/web/input'
import { Select } from 'even-toolkit/web/select'
import { Textarea } from 'even-toolkit/web/textarea'
import { SEND_DELAYS } from '../../audio/hold'
import type { Fleet, FleetState } from '../../fleet'
import { DEFAULT_QUICK_REPLIES, DEFAULT_SETTINGS, MAX_QUICK_REPLIES, MAX_QUICK_REPLY, REPLY_FIT, RUNTIME_MODES, type RuntimeMode } from '../../settings'
import { SCRATCH } from '../../t3/launch'
import type { ServerConfig } from '../../t3/serverConfig'
import { Row, Section, ToggleRow } from '../ui'

/** The canned replies offered in the thread menu on the glasses. Saved a moment after you stop typing. */
function QuickReplies({ fleet, saved }: { fleet: Fleet; saved: string[] }) {
  const [items, setItems] = useState(saved)
  useEffect(() => setItems(saved), [saved.join('\u0000')])
  useEffect(() => {
    const cleaned = items.map(i => i.trim()).filter(Boolean)
    if (cleaned.join('\u0000') === saved.join('\u0000')) return
    const timer = setTimeout(() => void fleet.updateSettings({ quickReplies: cleaned }), 600)
    return () => clearTimeout(timer)
  }, [items])
  const change = (at: number, text: string) => setItems(list => list.map((x, i) => (i === at ? text : x)))
  return (
    <Section
      label="Quick replies"
      note={`In a thread on the glasses, tap then hold opens the menu: pick one and it is sent as a message. Up to ${MAX_QUICK_REPLIES}, short enough for the menu. Empty hides them.`}
      action={items.join() !== DEFAULT_QUICK_REPLIES.join() && <Button size="sm" variant="ghost" onClick={() => setItems([...DEFAULT_QUICK_REPLIES])}>Reset to default</Button>}
    >
      {items.map((text, i) => (
        <div key={i} className="bg-surface px-4 py-2 flex items-center gap-3">
          <Input value={text} maxLength={MAX_QUICK_REPLY} onChange={e => change(i, e.target.value)} aria-label={`Quick reply ${i + 1}`} className="min-w-0 flex-1" />
          <Button size="sm" variant="ghost" onClick={() => setItems(list => list.filter((_, j) => j !== i))}>Remove</Button>
        </div>
      ))}
      {items.length < MAX_QUICK_REPLIES && (
        <div className="bg-surface px-4 py-2 flex justify-end"><Button size="sm" variant="secondary" onClick={() => setItems(list => [...list, ''])}>Add a reply</Button></div>
      )}
    </Section>
  )
}

/** Talking to threads: how voice messages go out, the canned replies, and what new threads start with. */
export function VoiceTab({ fleet, state }: { fleet: Fleet; state: FleetState }) {
  const s = state.settings
  const machine = fleet.defaultMachine
  const multi = state.machines.length > 1
  const readOnly = state.machines.find(m => m.id === machine?.id && !m.canOperate)

  const [voice, setVoice] = useState(s.voicePrompt)
  useEffect(() => setVoice(s.voicePrompt), [s.voicePrompt])
  useEffect(() => {
    if (voice === s.voicePrompt) return
    const timer = setTimeout(() => void fleet.updateSettings({ voicePrompt: voice }), 500)
    return () => clearTimeout(timer)
  }, [voice])

  const [note, setNote] = useState(s.voiceNote)
  useEffect(() => setNote(s.voiceNote), [s.voiceNote])
  useEffect(() => {
    if (note === s.voiceNote) return
    const timer = setTimeout(() => void fleet.updateSettings({ voiceNote: note }), 500)
    return () => clearTimeout(timer)
  }, [note])
  const fit = REPLY_FIT[s.density]

  const [config, setConfig] = useState<ServerConfig | null>(null)
  const [configError, setConfigError] = useState('')
  useEffect(() => {
    setConfig(null)
    setConfigError('')
    if (!machine) return
    let live = true
    machine.config().then(c => live && setConfig(c), e => live && setConfigError(e instanceof Error ? e.message : String(e)))
    return () => { live = false }
  }, [machine?.id])

  const projectOptions = useMemo(() => [
    { value: SCRATCH, label: 'No project' },
    ...(machine?.projects() ?? []).map(p => ({ value: p.id, label: p.title })),
  ], [machine, state])
  const modelOptions = useMemo(() => [
    { value: '', label: config?.defaultModel ? `Default (${config.defaultModel.model})` : 'Server default' },
    ...(config?.models ?? []).map(m => ({ value: `${m.instanceId}\u0000${m.slug}`, label: `${m.name} · ${m.provider}` })),
  ], [config])

  return (
    <>
      <Section label="Voice messages">
        <ToggleRow
          label="Transcribe on my T3 machine"
          hint="Your T3 server turns what you say into text with its own speech model (Settings → Voice in T3), and the text is sent as your message. Nothing goes to Even AI or the agent's model. Off, or if the server can't, the recording is sent for the agent to transcribe."
          checked={s.transcribeOnServer}
          onChange={transcribeOnServer => void fleet.updateSettings({ transcribeOnServer })}
        />
        <Row label="Time to cancel" hint="After you release, wait this long before sending. Swipe to send straight away; tap, then hold, and pick Cancel voice send to cancel.">
          <Select
            value={String(s.sendDelay)}
            options={SEND_DELAYS.map(v => ({ value: String(v), label: v === 0 ? 'Send right away' : `${v} second${v === 1 ? '' : 's'}` }))}
            onValueChange={v => void fleet.updateSettings({ sendDelay: Number(v) })}
          />
        </Row>
      </Section>

      <QuickReplies fleet={fleet} saved={s.quickReplies} />

      <Section
        label="Added to voice messages"
        action={note !== DEFAULT_SETTINGS.voiceNote && <Button size="sm" variant="ghost" onClick={() => setNote(DEFAULT_SETTINGS.voiceNote)}>Reset to default</Button>}
        note={`Sent after what you say, so the agent knows how you read its reply. {lines} and {chars} become how much fits your glasses (now ${fit.lines} lines, ${fit.chars} characters, from the Display tab's density). The glasses hide it again. Leave it empty to send only your words.`}
      >
        <div className="bg-surface p-3">
          <Textarea value={note} onChange={e => setNote(e.target.value)} rows={4} spellCheck={false} aria-label="Text added to voice messages" />
        </div>
      </Section>

      <Section
        label="Sent with a voice recording"
        action={voice !== DEFAULT_SETTINGS.voicePrompt && <Button size="sm" variant="ghost" onClick={() => setVoice(DEFAULT_SETTINGS.voicePrompt)}>Reset to default</Button>}
        note="The fall-back: only used when the recording itself is sent (Transcribe on my T3 machine is off, or the server can't transcribe). The text above is added after it."
      >
        <div className="bg-surface p-3">
          <Textarea value={voice} onChange={e => setVoice(e.target.value)} rows={4} spellCheck={false} aria-label="Instructions sent with voice messages" />
        </div>
      </Section>

      {machine && (
        <Section label="New threads from the glasses">
          {multi && (
            <Row label="Machine">
              <Select value={machine.id} options={state.machines.map(m => ({ value: m.id, label: m.label }))} onValueChange={id => void fleet.setDefaultMachine(id)} />
            </Row>
          )}
          <Row label="Project">
            <Select value={s.projectId} options={projectOptions} onValueChange={projectId => void fleet.updateSettings({ projectId })} />
          </Row>
          <Row label="Model" hint={configError ? `Couldn't load models: ${configError}` : undefined}>
            <Select
              value={s.model ? `${s.instanceId}\u0000${s.model}` : ''}
              options={modelOptions}
              disabled={!config}
              onValueChange={value => {
                const [instanceId = '', model = ''] = value.split('\u0000')
                void fleet.updateSettings({ instanceId, model })
              }}
            />
          </Row>
          <Row label="Permissions">
            <Select value={s.runtimeMode} options={RUNTIME_MODES} onValueChange={runtimeMode => void fleet.updateSettings({ runtimeMode: runtimeMode as RuntimeMode })} />
          </Row>
          {readOnly && <div className="bg-surface px-4 py-3 text-[13px] text-negative">This machine is paired read-only, so the glasses can watch but not send. Pair it again with operate access.</div>}
        </Section>
      )}
    </>
  )
}
