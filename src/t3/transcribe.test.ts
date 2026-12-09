import { describe, expect, it } from 'vitest'
import type { Net } from '../net'
import { AuthError } from './http'
import type { Session } from './session'
import { pcm16ToFloat32, transcribe, transcribeBody, TranscribeError, TRANSCRIBE_OPTIONS } from './transcribe'

const session = { origin: 'https://t3.test', accessToken: 'tok', scope: 'orchestration:read orchestration:operate' } as Session

/** Half a second of a loud square wave: audible, long enough to send. */
function speech(): Uint8Array {
  const samples = new Int16Array(8000)
  for (let i = 0; i < samples.length; i++) samples[i] = i % 40 < 20 ? 12000 : -12000
  return new Uint8Array(samples.buffer)
}

function netReturning(response: () => Response | Promise<Response>, seen: Array<{ url: string; init?: RequestInit }> = []): Net {
  return {
    fetch: (async (url: string, init?: RequestInit) => { seen.push({ url, init }); return response() }) as typeof fetch,
    WebSocket: WebSocket,
    inEven: false,
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('pcm16ToFloat32', () => {
  it('scales 16-bit samples to [-1, 1)', () => {
    const out = new Float32Array(pcm16ToFloat32(new Uint8Array(new Int16Array([0, 16384, -32768, 32767]).buffer)).buffer)
    expect(Array.from(out)).toEqual([0, 0.5, -1, 32767 / 32768].map(x => Math.fround(x)))
  })
})

describe('transcribeBody', () => {
  it('is the options length, the options JSON, then Float32 audio', () => {
    const pcm = new Uint8Array(new Int16Array([16384, -16384]).buffer)
    const body = transcribeBody(pcm)
    const length = new DataView(body.buffer).getUint32(0, true)
    expect(JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + length)))).toEqual(TRANSCRIBE_OPTIONS)
    const audio = body.slice(4 + length)
    expect(Array.from(new Float32Array(audio.buffer))).toEqual([0.5, -0.5])
  })
})

describe('transcribe', () => {
  it('posts to the voice endpoint with the bearer token and returns the trimmed text', async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = []
    const text = await transcribe(netReturning(() => json(200, { text: ' Ship it. ' }), seen), session, speech())
    expect(text).toBe('Ship it.')
    expect(seen[0].url).toBe('https://t3.test/api/voice/transcribe')
    expect(seen[0].init?.method).toBe('POST')
    expect((seen[0].init?.headers as Record<string, string>).authorization).toBe('Bearer tok')
  })

  it('returns no words for silence without calling the server', async () => {
    const seen: Array<{ url: string }> = []
    expect(await transcribe(netReturning(() => json(200, { text: 'x' }), seen), session, new Uint8Array(32000))).toBe('')
    expect(seen).toHaveLength(0)
  })

  it('marks a server without speech as unsupported', async () => {
    await expect(transcribe(netReturning(() => json(404, {})), session, speech())).rejects.toMatchObject({ reason: 'unsupported' })
    await expect(transcribe(netReturning(() => json(400, { reason: 'speech_unavailable' })), session, speech())).rejects.toMatchObject({ reason: 'unsupported' })
  })

  it('marks other failures as failed, so a later message tries again', async () => {
    await expect(transcribe(netReturning(() => json(400, { reason: 'speech_busy' })), session, speech())).rejects.toMatchObject({ reason: 'failed' })
    await expect(transcribe(netReturning(() => { throw new TypeError('offline') }), session, speech())).rejects.toBeInstanceOf(TranscribeError)
  })

  it('times out', async () => {
    const never = netReturning(() => new Promise<Response>(() => {}))
    await expect(transcribe(never, session, speech(), 20)).rejects.toMatchObject({ reason: 'failed', message: 'Transcription timed out.' })
  })

  it('reports a lost session', async () => {
    await expect(transcribe(netReturning(() => json(401, {})), session, speech())).rejects.toBeInstanceOf(AuthError)
  })

  it('does not try on a read-only pairing', async () => {
    await expect(transcribe(netReturning(() => json(200, { text: 'x' })), { ...session, scope: 'orchestration:read' }, speech())).rejects.toMatchObject({ reason: 'unsupported' })
  })
})
