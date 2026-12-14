import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { Reorder, useDragControls } from 'framer-motion'
import { GripVertical } from 'lucide-react'
import { ReadyStar } from '@/components/ReadyStar'
import { Card } from '@/components/ui/Card'
import { FilterChips } from '@/components/ui/FilterChips'
import { api } from '@/lib/api'
import { useBoardCtx } from '@/lib/board'
import { cn } from '@/lib/cn'
import { toArabicDigits } from '@/lib/format'
import { STATUS, isCancelled, isDone, isReady, itemNumbers, spreadBubbles, statusOf, statusRule } from '@/lib/schedule'
import type { Task } from '@/lib/types'

/* plot geometry (SVG units). RTL: urgency grows toward the LEFT, priority toward the top. */
const W = 720
const PLOT_H = 560
const BOX = { x0: 20, x1: W - 52, y0: 40, y1: PLOT_H - 64 }
/* the tray under the plot: items without importance or urgency yet, waiting to be dragged in */
const TRAY = { y: PLOT_H + 8, head: 30, row: 46, pad: 12, step: 44 }
const PER_ROW = Math.floor((BOX.x1 - BOX.x0 - 2 * TRAY.pad) / TRAY.step)
const sx = (u: number) => BOX.x1 - (Math.min(10, Math.max(0, u)) / 10) * (BOX.x1 - BOX.x0)
const sy = (p: number) => BOX.y1 - (Math.min(10, Math.max(0, p)) / 10) * (BOX.y1 - BOX.y0)
// big enough at effort 1 to hold a two-digit number
const rad = (e: number | null) => 11 + Math.min(10, Math.max(1, e ?? 1)) * 2.7

/** A five-pointed star around (cx, cy): the «جاهز للإطلاق» badge on a bubble. */
const starPoints = (cx: number, cy: number, R: number) =>
  Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? R * 0.45 : R
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    return `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`
  }).join(' ')

const QUADRANTS = [
  { name: 'مهمة وطارئة', x: BOX.x0 + 2, y: BOX.y0 - 34, anchor: 'start' as const, hot: true },
  { name: 'مهمة وغير طارئة', x: BOX.x1 - 2, y: BOX.y0 - 34, anchor: 'end' as const },
  { name: 'طارئة وغير مهمة', x: BOX.x0 + 10, y: BOX.y1 - 30, anchor: 'start' as const },
  { name: 'غير مهمة وغير طارئة', x: BOX.x1 - 10, y: BOX.y1 - 30, anchor: 'end' as const },
]

export function Matrix() {
  const { state, labels, openTask, run, patchLocal, canEditAll } = useBoardCtx()
  const [filter, setFilter] = useState<string[]>([])
  // «الراعي (المدير العام)»: other sponsors' items fade, like the level filter
  const [sponsor, setSponsor] = useState('')
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null)
  // the item under the pointer, in the matrix or the list beside it: both highlight it
  const [hover, setHover] = useState<string | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  const start = useRef<{ x: number; y: number; moved: boolean; at: { x: number; y: number } } | null>(null)
  const all = state?.tasks ?? []
  // «جزء من»: for the VP a launch is one item, so its parts don't get bubbles of their own
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t])), [all])
  // «ملغاة»: dropped for good, so no bubble (it keeps its number in the list beside the matrix,
  // and the table has it behind its filter)
  // complete and cancelled items aren't on the matrix (14 Dec 2026), nor in the list beside it; a part
  // whose main item is off the matrix stands on its own
  const tasks = useMemo(() => all.filter((t) => onMatrix(t) && !isPartOnMatrix(t, byId)), [all, byId])
  const partCount = useMemo(() => {
    const m = new Map<string, number>()
    for (const t of all) if (t.parentId && byId.has(t.parentId)) m.set(t.parentId, (m.get(t.parentId) ?? 0) + 1)
    return m
  }, [all, byId])
  const sponsors = useMemo(() => [...new Set(all.map((t) => t.sponsor.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar')), [all])

  // on narrow screens the 720-unit drawing shrinks: scale the text up so it stays readable
  const wrap = useRef<HTMLDivElement>(null)
  const [k, setK] = useState(1)
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setK(Math.min(1.9, Math.max(1, W / e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const placed = useMemo(() => {
    const items = tasks
      .filter((t) => t.priority != null && t.urgency != null)
      .map((t) => ({ t, x: sx(t.urgency!), y: sy(t.priority!), r: rad(t.effort) }))
      .sort((a, b) => b.r - a.r)
    return spreadBubbles(items, BOX)
  }, [tasks])
  const numbers = useMemo(() => itemNumbers(all), [all])
  const byNumber = (a: Task, b: Task) => numbers.get(a.id)! - numbers.get(b.id)!
  // the VP said no item may be missing: unscored ones wait in the tray, in list order
  const tray = useMemo(
    () =>
      tasks
        .filter((t) => t.priority == null || t.urgency == null)
        .sort(byNumber)
        .map((t, i) => ({
          t,
          x: BOX.x1 - TRAY.pad - TRAY.step / 2 - (i % PER_ROW) * TRAY.step,
          y: TRAY.y + TRAY.head + TRAY.row / 2 + Math.floor(i / PER_ROW) * TRAY.row,
          r: Math.min(rad(t.effort), 19),
        })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, numbers],
  )
  const trayH = tray.length ? TRAY.head + Math.ceil(tray.length / PER_ROW) * TRAY.row + 8 : 0
  const H = PLOT_H + (tray.length ? trayH + 16 : 0)

  const toSvg = (e: RPointerEvent) => {
    const pt = svg.current!.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const l = pt.matrixTransform(svg.current!.getScreenCTM()!.inverse())
    return { x: Math.min(W, Math.max(0, l.x)), y: Math.min(H, Math.max(0, l.y)) }
  }
  const inBox = (p: { x: number; y: number }) => p.x >= BOX.x0 && p.x <= BOX.x1 && p.y >= BOX.y0 && p.y <= BOX.y1
  const clamp = (p: { x: number; y: number }) => ({ x: Math.min(BOX.x1, Math.max(BOX.x0, p.x)), y: Math.min(BOX.y1, Math.max(BOX.y0, p.y)) })

  const onDown = (e: RPointerEvent) => {
    start.current = { x: e.clientX, y: e.clientY, moved: false, at: toSvg(e) }
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    setDrag(null)
  }
  const onMove = (e: RPointerEvent, b: { t: Task; x: number; y: number }, scored: boolean) => {
    const s = start.current
    // visitors can only view: a press just opens the item
    if (!s || !canEditAll) return
    if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 5) return
    s.moved = true
    const p = toSvg(e)
    setDrag({ id: b.t.id, ...(scored ? clamp({ x: b.x + p.x - s.at.x, y: b.y + p.y - s.at.y }) : p) })
  }
  const onUp = (e: RPointerEvent, t: Task, scored: boolean) => {
    const s = start.current
    start.current = null
    if (!s?.moved) return openTask(t.id)
    setDrag(null)
    const raw = toSvg(e)
    // an item from the tray only gets values when it is dropped on the plot
    if (!scored && !inBox(raw)) return
    const p = scored ? clamp({ x: sx(t.urgency!) + raw.x - s.at.x, y: sy(t.priority!) + raw.y - s.at.y }) : clamp(raw)
    const urgency = Math.round(((BOX.x1 - p.x) / (BOX.x1 - BOX.x0)) * 10)
    const priority = Math.round(((BOX.y1 - p.y) / (BOX.y1 - BOX.y0)) * 10)
    if (scored && urgency === t.urgency && priority === t.priority) return
    patchLocal(t.id, { priority, urgency })
    run(() => api.updateTask(t.id, { priority, urgency }), `نُقل البند إلى أهمية ${toArabicDigits(priority)} واستعجال ${toArabicDigits(urgency)}`)
  }

  /** One numbered bubble: colour = status, size = effort. */
  const bubble = (b: { t: Task; x: number; y: number; r: number }, scored: boolean) => {
    const t = b.t
    const st = STATUS[statusOf(t)]
    const dim = (filter.length > 0 && !filter.includes(t.label)) || (!!sponsor && t.sponsor.trim() !== sponsor)
    const parts = partCount.get(t.id) ?? 0
    const d = drag?.id === t.id ? drag : null
    const x = d ? d.x : b.x
    const y = d ? d.y : b.y
    const n = toArabicDigits(numbers.get(t.id)!)
    return (
      <g
        key={t.id}
        className={cn(canEditAll ? 'cursor-grab' : 'cursor-pointer', 'transition-opacity duration-base focus:outline-none', d && 'cursor-grabbing')}
        opacity={dim ? 0.25 : 1}
        tabIndex={0}
        role="button"
        aria-label={`${scored ? `${t.title}: أهمية ${t.priority}، استعجال ${t.urgency}، ${st.name}` : `${t.title}: لم تُقيَّم بعد، ${st.name}`}${isReady(t) ? '، جاهز للإطلاق' : ''}${parts ? `، يضم بنودًا فرعية: ${parts}` : ''}`}
        onPointerEnter={() => setHover(t.id)}
        onPointerLeave={() => setHover(null)}
        onFocus={() => setHover(t.id)}
        onBlur={() => setHover(null)}
        onPointerDown={onDown}
        onPointerMove={(e) => onMove(e, b, scored)}
        onPointerUp={(e) => onUp(e, t, scored)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openTask(t.id))}
      >
        <title>{`${n}. ${t.title}، ${st.name}${isReady(t) ? '، ★ جاهز للإطلاق' : ''}${parts ? `\nبنود فرعية: ${toArabicDigits(parts)}` : ''}\n${scored ? `الأهمية ${toArabicDigits(t.priority ?? 0)}، الاستعجال ${toArabicDigits(t.urgency ?? 0)}` : canEditAll ? 'لم تُقيَّم بعد: اسحبها إلى المصفوفة' : 'لم تُقيَّم بعد'}`}</title>
        <circle cx={x} cy={y} r={b.r} fill={st.color} stroke="#fff" strokeWidth={2} />
        {hover === t.id && <circle cx={x} cy={y} r={b.r + 5} fill="none" stroke="var(--nwc-blue-500)" strokeWidth={2.5} />}
        <text x={x} y={y + 4.5 * Math.min(k, 1.4)} textAnchor="middle" fontSize={13 * Math.min(k, 1.4)} fontWeight={700} fill={st.ink} pointerEvents="none">
          {n}
        </text>
        {isReady(t) && (
          <polygon points={starPoints(x + b.r * 0.72, y - b.r * 0.72, 7.5 * Math.min(k, 1.4))} fill="var(--ready)" stroke="#fff" strokeWidth={1.5} strokeLinejoin="round" pointerEvents="none" />
        )}
        {parts > 0 && (
          // «+٤» on the top-left (the ★ takes the top-right): the parts that share this one bubble
          <g pointerEvents="none">
            <rect
              x={x - b.r * 0.72 - 11 * Math.min(k, 1.4)}
              y={y - b.r * 0.72 - 7.5 * Math.min(k, 1.4)}
              width={22 * Math.min(k, 1.4)}
              height={15 * Math.min(k, 1.4)}
              rx={7.5 * Math.min(k, 1.4)}
              fill="#fff"
              stroke="var(--nwc-blue-500)"
              strokeWidth={1.25}
            />
            <text x={x - b.r * 0.72} y={y - b.r * 0.72 + 3.6 * Math.min(k, 1.4)} textAnchor="middle" fontSize={10 * Math.min(k, 1.4)} fontWeight={700} fill="var(--nwc-blue-700)">
              {`+${toArabicDigits(parts)}`}
            </text>
          </g>
        )}
      </g>
    )
  }

  const counts = (id: string) => all.filter((t) => t.label === id && onMatrix(t)).length

  return (
    <Card padding="none" className="min-w-0 p-4 md:p-6">
      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-xl font-medium">الأهمية والاستعجال</h3>
          <p className="text-sm text-fg-tertiary">الرقم = رقم البند في الجدول · الحجم = الجهد · اللون = الحالة{canEditAll && ' · اسحب الفقاعة لتغيير موقعها'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <FilterChips
            label="تصفية حسب المستوى"
            allLabel="الكل"
            multiple
            value={filter}
            onChange={setFilter}
            chips={labels.map((l) => ({ id: l.id, label: l.name, count: counts(l.id) }))}
          />
          {sponsors.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-fg-secondary">
              <span className="shrink-0">الراعي</span>
              <select aria-label="المصفوفة: تصفية حسب الراعي (المدير العام)" className="field h-10 w-44" value={sponsor} onChange={(e) => setSponsor(e.target.value)}>
                <option value="">الكل</option>
                {sponsors.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div ref={wrap} className="min-w-0">
        <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="mx-auto w-full max-w-[880px] touch-none select-none"
          style={{ direction: 'ltr' }} role="group" aria-label="مصفوفة المهام حسب درجة الأهمية ومستوى الاستعجال">
          {/* quadrants */}
          <rect x={BOX.x0} y={BOX.y0} width={sx(5) - BOX.x0} height={sy(5) - BOX.y0} fill="var(--danger-50)" />
          <rect x={sx(5)} y={BOX.y0} width={BOX.x1 - sx(5)} height={sy(5) - BOX.y0} fill="var(--nwc-blue-50)" />
          <rect x={BOX.x0} y={sy(5)} width={sx(5) - BOX.x0} height={BOX.y1 - sy(5)} fill="var(--warning-50)" fillOpacity={0.6} />
          {Array.from({ length: 11 }, (_, i) => (
            <g key={i}>
              <line x1={sx(i)} x2={sx(i)} y1={BOX.y0} y2={BOX.y1} stroke="var(--neutral-200)" strokeWidth={i === 5 ? 1.5 : 0.75} strokeDasharray={i === 5 ? undefined : '3 4'} />
              <line x1={BOX.x0} x2={BOX.x1} y1={sy(i)} y2={sy(i)} stroke="var(--neutral-200)" strokeWidth={i === 5 ? 1.5 : 0.75} strokeDasharray={i === 5 ? undefined : '3 4'} />
              <text x={sx(i)} y={BOX.y1 + 18} textAnchor="middle" fontSize={11 * k} fill="var(--fg-tertiary)">
                {toArabicDigits(i)}
              </text>
              <text x={BOX.x1 + 12} y={sy(i) + 4} textAnchor="start" fontSize={11 * k} fill="var(--fg-tertiary)">
                {toArabicDigits(i)}
              </text>
            </g>
          ))}
          <rect x={BOX.x0} y={BOX.y0} width={BOX.x1 - BOX.x0} height={BOX.y1 - BOX.y0} fill="none" stroke="var(--neutral-200)" />
          <text x={(BOX.x0 + BOX.x1) / 2} y={PLOT_H - 18} textAnchor="middle" direction="rtl" fontSize={12 * k} fontWeight={500} fill="var(--neutral-800)">
            مستوى الاستعجال: ٠ = غير طارئة، ١٠ = طارئة جدًا ←
          </text>
          {k <= 1.3 && (
            <text x={W - 10} y={(BOX.y0 + BOX.y1) / 2} textAnchor="middle" direction="rtl" fontSize={12 * k} fontWeight={500} fill="var(--neutral-800)" transform={`rotate(90 ${W - 10} ${(BOX.y0 + BOX.y1) / 2})`}>
              درجة الأهمية: ٠ إلى ١٠ ←
            </text>
          )}

          {/* bubbles, each with its item number */}
          {placed.map((p) => bubble(p, true))}

          {/* quadrant names on top, so bubbles never hide them */}
          {QUADRANTS.map((q) => (
            <g key={q.name} pointerEvents="none">
              <text
                x={q.x}
                y={q.y + 14}
                textAnchor={q.anchor}
                fontSize={13 * k}
                fontWeight={700}
                fill={q.hot ? 'var(--danger-700)' : 'var(--nwc-blue-700)'}
                stroke="#fff"
                strokeWidth={4}
                paintOrder="stroke"
                opacity={0.9}
              >
                {q.name}
              </text>
            </g>
          ))}

          {tray.length > 0 && (
            <g>
              <rect x={BOX.x0} y={TRAY.y} width={BOX.x1 - BOX.x0} height={trayH} rx={10} fill="var(--neutral-25, #fafbfc)" stroke="var(--neutral-200)" strokeDasharray="4 4" />
              <text x={BOX.x1 - TRAY.pad} y={TRAY.y + 20} textAnchor="start" direction="rtl" fontSize={12 * k} fontWeight={500} fill="var(--neutral-800)">
                لم تُقيَّم بعد ({toArabicDigits(tray.length)}){!canEditAll ? '' : k > 1.3 ? ' — اسحبها إلى المصفوفة' : ' — اسحب أيًّا منها إلى المصفوفة لتحديد أهميتها واستعجالها'}
              </text>
              {tray.filter((b) => drag?.id !== b.t.id).map((b) => bubble(b, false))}
            </g>
          )}
          {/* the bubble being dragged out of the tray, above everything */}
          {tray.filter((b) => drag?.id === b.t.id).map((b) => bubble(b, false))}
        </svg>
      </div>

      <KeyList tasks={all} numbers={numbers} hover={hover} setHover={setHover} />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-fg-secondary">
        {(Object.keys(STATUS) as (keyof typeof STATUS)[]).filter((k) => k !== 'cancelled' && k !== 'not-started' && k !== 'done').map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS[k].color }} />
            {STATUS[k].name}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <ReadyStar size={12} />
          جاهز للإطلاق
        </span>
        <p className="w-full text-fg-tertiary">{statusRule()} البنود المكتملة والملغاة لا تظهر هنا، وتجدها في الجدول.</p>
      </div>
    </Card>
  )
}

/**
 * The key beside the matrix: every item by its number. Dragging the grip (or the arrow keys on
 * it) moves the item; the numbers in the list, the bubbles and the table follow.
 */
/** On the matrix: not complete, not cancelled (they stay in the table, behind its filter). */
const onMatrix = (t: Task) => !isDone(t) && !isCancelled(t)
/** A part that sits with its main item, which is on the matrix. */
const isPartOnMatrix = (t: Task, byId: Map<string, Task>) => !!t.parentId && byId.has(t.parentId) && onMatrix(byId.get(t.parentId)!)

function KeyList({ tasks, numbers, hover, setHover }: { tasks: Task[]; numbers: Map<string, number>; hover: string | null; setHover: (id: string | null) => void }) {
  const { openTask, run, patchLocal, canEditAll } = useBoardCtx()
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  const sorted = useMemo(() => [...tasks].sort((a, b) => numbers.get(a.id)! - numbers.get(b.id)!), [tasks, numbers])
  // «جزء من»: parts sit under their main item and move with it; only main items are dragged
  // complete and cancelled items are left out of the list; the numbers stay the board's
  const isPart = (t: Task) => isPartOnMatrix(t, byId)
  const partsOf = useMemo(() => {
    const m = new Map<string, Task[]>()
    for (const t of sorted) if (onMatrix(t) && isPartOnMatrix(t, byId)) m.set(t.parentId, [...(m.get(t.parentId) ?? []), t])
    return m
  }, [sorted, byId])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const saved = useMemo(() => sorted.filter((t) => onMatrix(t) && !isPart(t)).map((t) => t.id), [sorted, byId])
  const [order, setOrder] = useState(saved)
  const latest = useRef(order)
  latest.current = order
  // follow the board (other people's moves, new items), except while an item is being dragged
  const dragging = useRef(false)
  const savedKey = saved.join(',')
  useEffect(() => {
    if (!dragging.current) setOrder(saved)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey])

  // shown at once (every item renumbered), then saved: the server renumbers the same way. A main
  // item goes right before the main item that now follows it (parts keep their own numbers).
  const commit = (id: string, mains: string[]) => {
    if (mains.join(',') === saved.join(',')) return
    const next = mains[mains.indexOf(id) + 1]
    const ids = sorted.map((t) => t.id).filter((x) => x !== id)
    const at = next ? ids.indexOf(next) : ids.length
    ids.splice(at, 0, id)
    const to = at + 1
    if (to === numbers.get(id)) return
    ids.forEach((x, i) => patchLocal(x, { position: i + 1 }))
    void run(() => api.moveTask(id, to), `نُقل البند إلى الرقم ${toArabicDigits(to)}`)
  }
  // with no parts anywhere, the numbers follow the list live while dragging
  const live = partsOf.size === 0
  const moveBy = (id: string, d: number) => {
    const ids = [...latest.current]
    const i = ids.indexOf(id)
    if (i < 0 || i + d < 0 || i + d >= ids.length) return
    ids.splice(i, 1)
    ids.splice(i + d, 0, id)
    setOrder(ids)
    commit(id, ids)
  }

  return (
    <div className="flex min-w-0 flex-col lg:border-s lg:border-line-subtle lg:ps-4">
      {canEditAll && (
        <p className="mb-1 flex items-center gap-1 px-1 text-2xs text-fg-tertiary">
          اسحب <GripVertical size={12} aria-hidden /> لتغيير ترتيب البنود وأرقامها
        </p>
      )}
      <Reorder.Group as="ol" axis="y" values={order} onReorder={setOrder} layoutScroll className="-m-1 flex flex-col p-1 lg:max-h-[660px] lg:overflow-y-auto" aria-label="أرقام البنود في المصفوفة">
        {order.map((id, i) => {
          const t = byId.get(id)
          if (!t) return null
          return (
            <KeyRow
              key={id}
              t={t}
              n={live ? i + 1 : (numbers.get(id) ?? 0)}
              parts={partsOf.get(id) ?? []}
              numbers={numbers}
              onOpenItem={openTask}
              active={hover === id}
              onHover={(on) => setHover(on ? id : null)}
              onOpen={() => openTask(id)}
              onDragStart={() => (dragging.current = true)}
              onDragEnd={() => {
                dragging.current = false
                commit(id, latest.current)
              }}
              onMoveBy={(d) => moveBy(id, d)}
              canEditAll={canEditAll}
            />
          )
        })}
      </Reorder.Group>
    </div>
  )
}

function KeyRow(p: {
  t: Task
  n: number
  parts: Task[]
  numbers: Map<string, number>
  onOpenItem: (id: string) => void
  active: boolean
  onHover: (on: boolean) => void
  onOpen: () => void
  onDragStart: () => void
  onDragEnd: () => void
  onMoveBy: (d: number) => void
  canEditAll: boolean
}) {
  const controls = useDragControls()
  const st = STATUS[statusOf(p.t)]
  const unscored = p.t.priority == null || p.t.urgency == null
  return (
    <Reorder.Item
      as="li"
      value={p.t.id}
      dragListener={false}
      dragControls={controls}
      onDragStart={p.onDragStart}
      onDragEnd={p.onDragEnd}
      className="relative rounded-md bg-surface"
      whileDrag={{ scale: 1.02, zIndex: 10, boxShadow: '0 6px 16px rgba(16, 24, 40, 0.14)' }}
    >
      <div
        className={cn('flex items-center rounded-md transition-colors duration-fast', p.active ? 'bg-brand-soft' : 'hover:bg-neutral-50')}
        onPointerEnter={() => p.onHover(true)}
        onPointerLeave={() => p.onHover(false)}
      >
        {p.canEditAll && (
        <button
          type="button"
          aria-label={`تغيير ترتيب «${p.t.title}» (الرقم ${toArabicDigits(p.n)}): اسحب، أو استخدم السهمين للأعلى والأسفل`}
          title="اسحب لتغيير الترتيب"
          className="flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-fg-muted hover:text-fg-secondary active:cursor-grabbing"
          onPointerDown={(e) => {
            e.preventDefault()
            controls.start(e)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            e.preventDefault()
            p.onMoveBy(e.key === 'ArrowUp' ? -1 : 1)
          }}
        >
          <GripVertical size={16} aria-hidden />
        </button>
        )}
        <button type="button" onClick={p.onOpen} onFocus={() => p.onHover(true)} onBlur={() => p.onHover(false)} className="flex min-w-0 flex-1 items-center gap-2.5 py-1 pe-2 ps-1 text-start">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular" style={{ background: st.color, color: st.ink }}>
            {toArabicDigits(p.n)}
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="truncate text-sm font-medium text-fg-primary">{p.t.title}</span>
            {isReady(p.t) && <ReadyStar size={13} />}
          </span>
          {unscored && <span className="shrink-0 text-2xs text-fg-tertiary">لم تُقيَّم</span>}
        </button>
      </div>
      {p.parts.length > 0 && (
        <ul aria-label={`البنود الفرعية لـ «${p.t.title}»`} className="mb-1 ms-8 border-s border-line-subtle ps-2">
          {p.parts.map((x) => {
            const xs = STATUS[statusOf(x)]
            return (
              <li key={x.id}>
                <button type="button" onClick={() => p.onOpenItem(x.id)} className="flex w-full min-w-0 items-center gap-2 rounded py-0.5 text-start text-xs text-fg-secondary hover:bg-neutral-50 hover:text-brand">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-2xs font-bold tabular" style={{ background: xs.color, color: xs.ink }}>
                    {toArabicDigits(p.numbers.get(x.id) ?? 0)}
                  </span>
                  <span className="truncate">{x.title}</span>
                  {isReady(x) && <ReadyStar size={11} />}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Reorder.Item>
  )
}
