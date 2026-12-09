import { audioProblem } from '../audio/wav'
import type { Net } from '../net'
import { AuthError } from './http'
import { canOperate } from './launch'
import type { Session } from './session'

/**
 * Speech to text on the user's own T3 server (`POST /api/voice/transcribe`), the same local model
 * T3's composer dictation uses. Nothing goes to a cloud service, Even AI, or the agent's model.
 *
 * The body is: a little-endian uint32 with the length of a JSON options object, that object, then
 * the audio as raw 16 kHz mono Float32 samples (not a WAV).
 */
export const TRANSCRIBE_OPTIONS = {
  speechLanguage: 'en',
  speechTranslateToEnglish: false,
  speechCustomWords: [] as Array<{ term: string; aliases: string[] }>,
  speechRemoveFillerWords: true,
  speechSilenceFiltering: true,
}

/** The first call after the model unloads includes loading it (about 15 s on an old CPU). */
export const TRANSCRIBE_TIMEOUT_MS = 60_000

/** 16-bit little-endian PCM to Float32 little-endian samples in [-1, 1), as bytes. */
export function pcm16ToFloat32(pcm: Uint8Array): Uint8Array {
  const count = pcm.byteLength >> 1
  const view = new DataView(pcm.buffer, pcm.byteOffset, count * 2)
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return new Uint8Array(out.buffer)
}

export function transcribeBody(pcm16: Uint8Array, options: object = TRANSCRIBE_OPTIONS): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(options))
  const audio = pcm16ToFloat32(pcm16)
  const body = new Uint8Array(4 + json.byteLength + audio.byteLength)
  new DataView(body.buffer).setUint32(0, json.byteLength, true)
  body.set(json, 4)
  body.set(audio, 4 + json.byteLength)
  return body
}

/** Why the server could not transcribe. `unsupported` means it never will (old server, no model). */
export class TranscribeError extends Error {
  constructor(readonly reason: 'unsupported' | 'failed', message: string) {
    super(message)
    this.name = 'TranscribeError'
  }
}

/** Returns the words heard (possibly empty). Throws AuthError, or TranscribeError for anything else. */
export async function transcribe(net: Net, session: Session, pcm16: Uint8Array, timeoutMs = TRANSCRIBE_TIMEOUT_MS): Promise<string> {
  if (!canOperate(session)) throw new TranscribeError('unsupported', 'Read-only pairing.')
  if (audioProblem(pcm16)) return ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TranscribeError('failed', 'Transcription timed out.')), timeoutMs)
  })
  try {
    const response = await Promise.race([
      net.fetch(`${session.origin}/api/voice/transcribe`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/octet-stream' },
        body: transcribeBody(pcm16) as BodyInit,
      }),
      timeout,
    ])
    if (response.status === 401) throw new AuthError()
    if (response.status === 404 || response.status === 403) throw new TranscribeError('unsupported', `Server returned ${response.status}.`)
    const body = await Promise.race([response.json().catch(() => null), timeout]) as { text?: unknown; reason?: unknown } | null
    if (!response.ok) {
      const reason = typeof body?.reason === 'string' ? body.reason : String(response.status)
      throw new TranscribeError(reason === 'speech_unavailable' ? 'unsupported' : 'failed', `Transcription failed (${reason}).`)
    }
    if (typeof body?.text !== 'string') throw new TranscribeError('failed', 'Transcription returned no text.')
    return body.text.trim()
  } catch (error) {
    if (error instanceof AuthError || error instanceof TranscribeError) throw error
    throw new TranscribeError('failed', error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
  }
}
