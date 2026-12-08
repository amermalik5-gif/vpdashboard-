import { toArabicDigits } from './format'
import { EXPECTATIONS, TASK_STATUSES, type Comment, type Task, type TaskStatus } from './types'

/* ---------- dates (local, day precision) ---------- */
export const parseDate = (s: string): Date | null => {
  if (!s) return null
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
export const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const addDays = (d: Date, n: number) => {
  const r = new Date(d)
  r.setDate(r.getDate() + n)
  return r
}
export const today = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}
/** Saudi work week: weeks start on Sunday. */
export const weekStart = (d: Date) => addDays(d, -d.getDay())
export const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 864e5)

/** The calendar day something was added (for items without a start date). */
const dayOf = (ms: number) => {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d
}

/**
 * Start and end of a task. A date the VP set always counts as it is (even before the start, so
 * it can be late); without one, the end is estimated: start + expected time (2 weeks if none).
 * With no start either, the estimate runs from the day the item was added, never from today,
 * so it doesn't drift and can still fall due.
 */
export function span(t: Task): [Date, Date] {
  const s = parseDate(t.start) ?? dayOf(t.createdAt)
  const e = parseDate(t.end)
  if (e) return [e < s ? e : s, e]
  return [s, addDays(s, t.expectation ? EXPECTATIONS[t.expectation].days : 14)]
}

/* ---------- status ---------- */
/**
 * The colour is worked out from the planned date (8 Dec 2026, «خلّ الكرايتيريا سيمبل»): an item not
 * ticked «جاهز للإطلاق» is red once its date has passed, and orange in the last days before it
 * (Settings.warnDays, 10 at first); everything else is green. Only complete, stopped and cancelled
 * are set by hand. Statuses chosen by hand before (on track, slightly late, late, not started) no
 * longer count.
 */
/** «بلا تاريخ» (8 Dec 2026): worked out, never chosen, for an item with no planned date and no expected time. */
export type Status = Exclude<TaskStatus, ''> | 'no-date'
/** The statuses still set by hand; anything else is worked out. */
export const MANUAL_STATUSES = ['done', 'on-hold', 'cancelled'] as const
export type ManualStatus = (typeof MANUAL_STATUSES)[number]
let warnDays = 10
/** The days before the planned date when a not-ready item turns orange (from the admin's settings). */
export const setWarnDays = (n: number | undefined) => {
  if (typeof n === 'number' && Number.isFinite(n) && n >= 0) warnDays = Math.round(n)
}
export const getWarnDays = () => warnDays
const days = (n: number) => (n === 1 ? 'يوم واحد' : n === 2 ? 'يومان' : n <= 10 ? `${toArabicDigits(n)} أيام` : `${toArabicDigits(n)} يومًا`)
/** The rule in words, for the legends and the form. */
export const statusRule = () =>
  `الألوان تلقائية حسب تاريخ الإطلاق المخطط: أحمر إذا فات التاريخ ولم يُعلَّم «جاهز للإطلاق»، وبرتقالي إذا بقي ${days(warnDays)} أو أقل ولم يُعلَّم، وأخضر غير ذلك، ورمادي «بلا تاريخ» حتى يُحدَّد تاريخ أو مدة متوقعة. «مكتملة» و«متوقفة» و«ملغاة» تُختار يدويًا.`
export const isDone = (t: Task) => t.status === 'done' || (!t.status && t.progress >= 100)
/** «متوقفة»: stopped on someone's direction; neither open nor late. */
export const isOnHold = (t: Task) => t.status === 'on-hold'
/** «ملغاة»: dropped for good; neither open nor late, and off the matrix and the timeline. */
export const isCancelled = (t: Task) => t.status === 'cancelled'
export const isOpen = (t: Task) => !isDone(t) && !isOnHold(t) && !isCancelled(t)
/** Ticked «جاهز للإطلاق» and not launched yet (once complete, the star has done its job). */
export const isReady = (t: Task) => t.ready && isOpen(t)
/** What the status menus show: complete, stopped or cancelled, set by hand; '' = worked out from the date. */
export const chosenStatus = (t: Task): ManualStatus | '' => (isDone(t) ? 'done' : isOnHold(t) ? 'on-hold' : isCancelled(t) ? 'cancelled' : '')
/**
 * The colour from the date: red after it, orange in the last `warnDays` before it, unless ticked
 * ready; grey «بلا تاريخ» while there is no date at all (no planned date, no expected time), so it
 * stands out until someone sets one.
 */
export function autoStatus(t: Task, now = today()): 'on-track' | 'at-risk' | 'late' | 'no-date' {
  if (t.actualEnd) return 'on-track'
  if (!hasDate(t)) return 'no-date'
  if (t.ready) return 'on-track'
  const left = daysBetween(now, span(t)[1])
  return left < 0 ? 'late' : left <= warnDays ? 'at-risk' : 'on-track'
}
/** The status the board shows: the one set by hand (complete, stopped, cancelled), else the worked-out one. */
export const statusOf = (t: Task): Status => chosenStatus(t) || autoStatus(t)
/** `ink`: the colour of a number written on the status colour (navy on the light ones, so it stays readable). */
export const STATUS: Record<Status, { name: string; color: string; ink: string }> = {
  'not-started': { name: TASK_STATUSES['not-started'], color: 'var(--status-not-started)', ink: 'var(--nwc-blue-900)' },
  'on-track': { name: TASK_STATUSES['on-track'], color: 'var(--status-on-track)', ink: 'var(--nwc-blue-900)' },
  'at-risk': { name: TASK_STATUSES['at-risk'], color: 'var(--status-at-risk)', ink: 'var(--nwc-blue-900)' },
  late: { name: TASK_STATUSES.late, color: 'var(--status-late)', ink: '#fff' },
  done: { name: TASK_STATUSES.done, color: 'var(--status-done)', ink: '#fff' },
  'on-hold': { name: TASK_STATUSES['on-hold'], color: 'var(--status-on-hold)', ink: '#fff' },
  cancelled: { name: TASK_STATUSES.cancelled, color: 'var(--status-cancelled)', ink: 'var(--nwc-blue-900)' },
  'no-date': { name: 'بلا تاريخ', color: 'var(--status-no-date)', ink: 'var(--nwc-blue-900)' },
}
/**
 * The patch for a status chosen in a menu: complete also fills the progress; back to «تلقائي» from
 * complete takes the progress to the last stage before the launch, so the item isn't complete again.
 */
export const statusPatch = (status: ManualStatus | '', t?: Pick<Task, 'progress'>): Partial<Task> =>
  status === 'done' ? { status, progress: 100 } : !status && (t?.progress ?? 0) >= 100 ? { status, progress: 90 } : { status }
/** The patch for a new progress: 100% completes the item, going back below reopens it. */
export const progressPatch = (t: Task, progress: number): Partial<Task> =>
  progress >= 100 && t.status && t.status !== 'done' ? { progress, status: 'done' } : progress < 100 && t.status === 'done' ? { progress, status: '' } : { progress }

/** The item has a date: one set by the VP, or one estimated from an expected duration. */
export const hasDate = (t: Task) => !!t.end || !!t.expectation
/** Open, dated, not launched yet (no actual launch date) nor ticked ready, and its day has passed. */
export const isOverdue = (t: Task, now = today()) => isOpen(t) && !t.ready && !t.actualEnd && hasDate(t) && span(t)[1] < now
/**
 * Red or amber with no word from the team on why (18 Nov 2026: every red or amber item says why).
 * Since 6 Dec 2026 the why is a comment by the team (or the admin): the VP's and his office's don't count.
 */
export const needsReason = (t: Task, comments: Comment[] = []) => {
  const s = statusOf(t)
  return (s === 'late' || s === 'at-risk') && !comments.some((c) => c.role !== 'vp' && c.role !== 'office')
}
/**
 * «جاهز للإطلاق» with the coordination still open (24 Nov 2026): a warning only, never a block.
 * `cc`: not coordinated with Corporate Communication; `pending`: stakeholders not confirmed yet.
 */
export function coordIssues(t: Task) {
  const ready = isReady(t)
  const cc = ready && !t.ccCoordinated
  const pending = ready ? t.stakeholders.filter((s) => !s.confirmed).length : 0
  return { cc, pending, total: t.stakeholders.length, any: cc || pending > 0 }
}
/** The warnings in words, for the badges and the message after a save. */
export function coordWarnings(t: Task): string[] {
  const c = coordIssues(t)
  return [
    ...(c.cc ? ['لم يتم التنسيق مع الاتصال المؤسسي'] : []),
    ...(c.pending ? [`جهات معنية لم تؤكد: ${toArabicDigits(c.pending)} من ${toArabicDigits(c.total)}`] : []),
  ]
}
/** All the chosen stakeholders confirmed («تم التأكيد مع الجهات المعنية»); false when none were chosen. */
export const stakeholdersConfirmed = (t: Task) => t.stakeholders.length > 0 && t.stakeholders.every((s) => s.confirmed)

/** The bigger item this one is part of, if it still exists. */
export const parentOf = (t: Task, byId: Map<string, Task>) => (t.parentId ? byId.get(t.parentId) : undefined)
export const daysOverdue = (t: Task, now = today()) => Math.max(0, daysBetween(span(t)[1], now))

/**
 * Each item's number: its place in the list, which anyone can change by dragging it
 * (new items go to the end). The matrix bubbles, the list beside them and the table share it.
 */
export function itemNumbers(tasks: Task[]): Map<string, number> {
  const order = [...tasks].sort((a, b) => a.position - b.position || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  return new Map(order.map((t, i) => [t.id, i + 1]))
}

/* ---------- capacity ---------- */
/**
 * This week's share of the team's effort. Effort is a task's total size (1–10, entered by hand),
 * so what is still left of it (effort × remaining progress) is spread evenly over the weeks left
 * until launch. Overdue work lands entirely in the current week; a task counts nothing before
 * the week it starts.
 */
export function weekShare(t: Task, ws: Date): number {
  if (!isOpen(t) || !t.effort) return 0
  const remaining = (t.effort * (100 - t.progress)) / 100
  const [a, b] = span(t)
  const we = addDays(ws, 6)
  if (b < ws) return remaining
  if (a > we) return 0
  const from = weekStart(a > ws ? a : ws)
  const weeks = Math.floor(daysBetween(from, weekStart(b)) / 7) + 1
  return remaining / Math.max(1, weeks)
}
export const weekLoad = (tasks: Task[], ws: Date): number => tasks.reduce((sum, t) => sum + weekShare(t, ws), 0)
export const loadTone = (pct: number) => (pct > 100 ? 'red' : pct >= 80 ? 'amber' : 'green')

/* ---------- bubble layout ---------- */
export interface Bubble {
  t: Task
  x: number
  y: number
  r: number
}

/**
 * Tasks that land on the same priority/urgency point would hide each other: push overlapping
 * bubbles apart (a few relaxation passes), keeping them inside the plot.
 */
export function spreadBubbles(items: Bubble[], box: { x0: number; x1: number; y0: number; y1: number }): Bubble[] {
  const out = items.map((b) => ({ ...b }))
  for (let it = 0; it < 120; it++) {
    let moved = false
    for (let a = 0; a < out.length; a++)
      for (let b = a + 1; b < out.length; b++) {
        const A = out[a]
        const B = out[b]
        let dx = B.x - A.x
        let dy = B.y - A.y
        let d = Math.hypot(dx, dy)
        const min = A.r + B.r + 3
        if (d >= min) continue
        if (d < 0.01) {
          const ang = b * 2.4
          dx = Math.cos(ang)
          dy = Math.sin(ang)
          d = 1
        }
        const push = (min - d) / 2
        A.x -= (dx / d) * push
        A.y -= (dy / d) * push
        B.x += (dx / d) * push
        B.y += (dy / d) * push
        moved = true
      }
    for (const p of out) {
      p.x = Math.min(box.x1 - p.r * 0.5, Math.max(box.x0 + p.r * 0.5, p.x))
      p.y = Math.min(box.y1 - p.r * 0.5, Math.max(box.y0 + p.r * 0.5, p.y))
    }
    if (!moved) break
  }
  return out
}

/* ---------- timeline rows ---------- */
/**
 * Greedy packing: each item occupies a span of the track (its marker plus its label, as % of the
 * track) and goes on the first row where it overlaps nothing already placed.
 */
export function packRows<T>(items: T[], extent: (o: T) => [number, number]): T[][] {
  const rows: [number, number][][] = []
  const out: T[][] = []
  const sorted = [...items].sort((a, b) => extent(a)[0] - extent(b)[0])
  for (const o of sorted) {
    const [lo, hi] = extent(o)
    let i = rows.findIndex((r) => r.every(([a, b]) => hi + 0.5 < a || lo > b + 0.5))
    if (i < 0) {
      i = rows.length
      rows.push([])
      out.push([])
    }
    rows[i].push([lo, hi])
    out[i].push(o)
  }
  return out
}
