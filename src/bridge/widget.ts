/**
 * The G2 Dashboard widget: its layout and manifest, built from one list of fields so the bridge's
 * response, the manifest's responseMap and bindings, and the layout's container names always agree.
 *
 * The Even Realities app (not our code) fetches the widget's data from `endpoint` every minute while it
 * runs, and draws each field into the container of the same name. The endpoint is fixed at build
 * time; the key comes from the phone page (saved under WIDGET_KEY_STORAGE).
 */

export const WIDGET_KEY_STORAGE = 't3g2.widgetKey'

/** Card 352x288 and Expanded 576x288; the firmware font draws 28 px lines. */
const LINE = 28
const CARD_W = 352
const EXPANDED_W = 576

type Box = { name: WidgetField; y: number; lines: number }

const CARD: Box[] = [
  { name: 'status', y: 0, lines: 1 },
  { name: 'urgent', y: 34, lines: 3 },
  { name: 'spend', y: 130, lines: 1 },
  { name: 'limits', y: 164, lines: 4 },
]
const EXPANDED: Box[] = [
  { name: 'summary', y: 0, lines: 1 },
  { name: 'threads', y: 32, lines: 6 },
  { name: 'pools', y: 204, lines: 3 },
]

export const WIDGET_FIELDS = ['status', 'urgent', 'spend', 'limits', 'summary', 'threads', 'pools'] as const
export type WidgetField = (typeof WIDGET_FIELDS)[number]
export type WidgetData = Record<WidgetField, string>

/** Widths and line counts per field, for the bridge to fit its text. */
export const FIELD_SIZE: Record<WidgetField, { width: number; lines: number }> = Object.fromEntries([
  ...CARD.map(b => [b.name, { width: CARD_W, lines: b.lines }]),
  ...EXPANDED.map(b => [b.name, { width: EXPANDED_W, lines: b.lines }]),
]) as Record<WidgetField, { width: number; lines: number }>

/** What shows before the first refresh, and when the key is missing or wrong. */
export const DEFAULT_DATA: WidgetData = {
  status: 'T3 Code',
  urgent: 'Set the widget key on the phone (Display tab).',
  spend: '',
  limits: '',
  summary: 'T3 Code',
  threads: 'Set the widget key on the phone (Display tab).',
  pools: '',
}

/** Text in the layout itself must stay under 32 bytes per container. */
const short = (text: string) => (new TextEncoder().encode(text).length <= 32 ? text : 'T3 Code')

function view(boxes: Box[], width: number) {
  return {
    containerTotalNum: boxes.length,
    textObject: boxes.map((b, i) => ({
      containerID: i + 1,
      containerName: b.name,
      xPosition: 0,
      yPosition: b.y,
      width,
      height: b.lines * LINE,
      content: short(DEFAULT_DATA[b.name] || ' '),
    })),
    imageObject: [],
  }
}

export const LAYOUT = { card: view(CARD, CARD_W), expanded: view(EXPANDED, EXPANDED_W) }

export function widgetManifest(endpoint: string) {
  return {
    layout: 'layout.json',
    config: {
      key: { type: 'string', source: { localStorage: WIDGET_KEY_STORAGE }, required: false },
    },
    data: {
      interval: 60,
      endpoint,
      request: { method: 'GET', query: { key: { from: 'config.key' } } },
      responseMap: Object.fromEntries(WIDGET_FIELDS.map(f => [f, `$.${f}`])),
    },
    defaultData: { config: { key: '' }, response: DEFAULT_DATA },
    bindings: Object.fromEntries(WIDGET_FIELDS.map(f => [f, { from: `data.${f}` }])),
  }
}
