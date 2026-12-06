import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { CalendarCheck, CalendarClock, Check, Languages, LayoutDashboard, LogIn, LogOut, MessageSquarePlus, Plus, Trash2, TriangleAlert, UsersRound } from 'lucide-react'
import pattern from '@/assets/brand/bg-pattern.webp'
import logoWhite from '@/assets/brand/logos/logo-white-horizontal-ar.svg'
import { DateInput } from '@/components/DateInput'
import { ReadyStar } from '@/components/ReadyStar'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { api } from '@/lib/api'
import { useBoardCtx } from '@/lib/board'
import { cn } from '@/lib/cn'
import { fmtDay, fmtTime, toArabicDigits } from '@/lib/format'
import { addDays, isOpen, isReady, isoDate, itemNumbers, parseDate, today, weekStart } from '@/lib/schedule'
import { AVAILABILITY_KINDS, CONFIRM_ORDER, ITEM_KINDS, type Availability, type AvailabilityKind, type ConfirmKind, type ItemKind, type Person, type Task } from '@/lib/types'

/**
 * «تأكيد المواعيد» (24 Nov 2026): the page of the VP's office (his assistants). Only the
 * launches and events of the next three weeks (the President's office plans a week at a time), each
 * with its planned date, who attends and «هل الموعد مؤكد؟», with Confirm / Change date / Add note.
 * Every action goes into the item's log. Beside them, the leave and availability of the President,
 * the EVP and the VP (by title, never by name). Arabic or English (Humaira needs English).
 */
type Lang = 'ar' | 'en'
const HORIZON = 21 // days: today and the 20 after it
const LANG_KEY = 'vp-office-lang'

const KIND_EN: Record<Exclude<ItemKind, ''>, string> = {
  event: 'Event',
  launch: 'Launch',
  news: 'News',
  'announce-internal': 'Internal announcement',
  'announce-site': 'Website announcement',
  other: 'Other',
}

const T = {
  ar: {
    title: 'تأكيد المواعيد',
    intro: (a: string, b: string) => `الإطلاقات والفعاليات المخطط لها في الأسابيع الثلاثة القادمة، من ${a} إلى ${b}. مكتب الرئيس يراجع الجدول أسبوعيًا، فلا تظهر المواعيد الأبعد.`,
    other: 'English',
    otherLang: 'en',
    board: 'اللوحة الكاملة',
    signIn: 'تسجيل الدخول',
    signOut: 'تسجيل الخروج',
    needSignIn: 'سجّل الدخول بحسابك لرؤية المواعيد والإجازات.',
    viewOnly: 'للعرض فقط: يؤكد المواعيد مكتب النائب ونائب الرئيس.',
    week: (d: string) => `أسبوع ${d}`,
    thisWeek: 'هذا الأسبوع',
    nextWeek: 'الأسبوع القادم',
    empty: 'لا إطلاقات أو فعاليات مخطط لها في الأسابيع الثلاثة القادمة.',
    stats: { total: 'خلال ٣ أسابيع', none: 'غير مؤكدة', partly: 'مؤكدة جزئيًا', both: 'مؤكدة مع الطرفين' },
    planned: 'التاريخ المخطط',
    attendees: 'الحضور',
    stakeholders: 'الجهات المعنية',
    noAttendees: 'لم يُحدَّد الحضور بعد',
    question: 'هل الموعد مؤكد؟',
    state: { none: 'غير مؤكد', vp: 'مؤكد مع النائب', owner: 'مؤكد مع صاحب المصلحة', both: 'مؤكد مع الطرفين' },
    // the two confirmations (3 Dec 2026), in either order
    kinds: { vp: 'التأكيد مع النائب', owner: 'التأكيد مع صاحب المصلحة' },
    record: { vp: 'التأكيد مع النائب', owner: 'التأكيد مع صاحب المصلحة' },
    undoHint: 'تم. اضغط مرة أخرى لإلغاء هذا التأكيد',
    changeDate: 'تغيير التاريخ',
    addNote: 'إضافة تعليق',
    people: 'الحضور والجهات',
    newDate: 'التاريخ الجديد',
    reason: 'السبب (يُضاف إلى توجيهات نائب الرئيس في البند)',
    reasonPh: 'مثال: حسب جدول الرئيس',
    note: 'تعليق (يُضاف إلى توجيهات نائب الرئيس في البند)',
    movedTo: (d: string) => `تغيّر الموعد إلى ${d}`,
    notePh: 'مثال: بانتظار رد مكتب الرئيس',
    save: 'حفظ',
    cancel: 'إلغاء',
    lastComment: 'آخر تعليق',
    partOf: (x: string) => `جزء من «${x}»`,

    done: {
      confirm: { vp: 'تم التأكيد مع النائب', owner: 'تم التأكيد مع صاحب المصلحة' },
      undo: { vp: 'أُلغي التأكيد مع النائب', owner: 'أُلغي التأكيد مع صاحب المصلحة' },
      date: 'تغيّر التاريخ: يؤكده المكتب من جديد',
      note: 'أُضيف التعليق',
      people: 'حُفظ الحضور والجهات',
      leave: 'أُضيف القيد',
      leaveGone: 'حُذف القيد',
      aligned: 'أُكّدت الجهة',
      unaligned: 'أُلغي تأكيد الجهة',
    },
    alignHint: 'اضغط على الجهة بعد التنسيق معها',
    otherStakeholder: 'جهة أخرى',
    laterTitle: 'جهات معنية بانتظار التنسيق في بنود لاحقة',
    laterNote: 'بنود بعد الأسابيع الثلاثة أو بلا تاريخ، فيها جهات لم يؤكدها المكتب بعد.',
    noDate: 'بلا تاريخ',
    leaveTitle: 'الإجازات والارتباطات',
    leaveNote: 'للرئيس التنفيذي ونائب الرئيس التنفيذي ونائب الرئيس. تظهر عند الحضور في كل موعد يقع فيها.',
    person: 'الشخص',
    kind: 'النوع',
    from: 'من',
    to: 'إلى',
    leaveNoteField: 'ملاحظة (اختيارية)',
    add: 'إضافة',
    remove: 'حذف',
    noLeave: 'لا إجازات أو ارتباطات قادمة.',
    pickPerson: 'اختر',
    clearDate: 'إزالة التاريخ',
    clearPrefix: 'إزالة',
  },
  en: {
    title: 'Appointment confirmation',
    intro: (a: string, b: string) => `Launches and events planned in the next three weeks, ${a} to ${b}. The President's office reviews the schedule weekly, so later dates are not shown.`,
    other: 'العربية',
    otherLang: 'ar',
    board: 'Full board',
    signIn: 'Sign in',
    signOut: 'Sign out',
    needSignIn: 'Sign in with your account to see the appointments and leave.',
    viewOnly: "View only: the VP's office and the VP confirm appointments.",
    week: (d: string) => `Week of ${d}`,
    thisWeek: 'This week',
    nextWeek: 'Next week',
    empty: 'Nothing is planned in the next three weeks.',
    stats: { total: 'In 3 weeks', none: 'Not confirmed', partly: 'Partly confirmed', both: 'Confirmed with both' },
    planned: 'Planned date',
    attendees: 'Attendees',
    stakeholders: 'Stakeholders',
    noAttendees: 'No attendees set yet',
    question: 'Is this date confirmed?',
    state: { none: 'Not confirmed', vp: 'Confirmed with the VP', owner: 'Confirmed with the business owner', both: 'Confirmed with both' },
    kinds: { vp: 'Confirm with the VP', owner: 'Confirm with the business owner' },
    record: { vp: 'Confirmed with the VP', owner: 'Confirmed with the business owner' },
    undoHint: 'Done. Press again to remove this confirmation',
    changeDate: 'Change date',
    addNote: 'Add comment',
    people: 'Attendees & stakeholders',
    newDate: 'New date',
    reason: "Reason (added to the VP's directions on the item)",
    reasonPh: "e.g. per the President's schedule",
    note: "Comment (added to the VP's directions on the item)",
    movedTo: (d: string) => `Date moved to ${d}`,
    notePh: "e.g. waiting for the President's office",
    save: 'Save',
    cancel: 'Cancel',
    lastComment: 'Latest comment',
    partOf: (x: string) => `Part of «${x}»`,

    done: {
      confirm: { vp: 'Confirmed with the VP', owner: 'Confirmed with the business owner' },
      undo: { vp: 'Confirmation with the VP removed', owner: 'Confirmation with the business owner removed' },
      date: 'Date changed: confirm it again',
      note: 'Comment added',
      people: 'Attendees and stakeholders saved',
      leave: 'Entry added',
      leaveGone: 'Entry deleted',
      aligned: 'Stakeholder confirmed',
      unaligned: 'Confirmation removed',
    },
    alignHint: 'Tap a stakeholder once aligned with them',
    otherStakeholder: 'Another stakeholder',
    laterTitle: 'Stakeholders to align with on later items',
    laterNote: "Items after the next three weeks, or without a date, with stakeholders the office hasn't confirmed yet.",
    noDate: 'No date',
    leaveTitle: 'Leave and availability',
    leaveNote: 'For the President, the EVP and the VP. Shown beside the attendees of any appointment it covers.',
    person: 'Person',
    kind: 'Type',
    from: 'From',
    to: 'To',
    leaveNoteField: 'Note (optional)',
    add: 'Add',
    remove: 'Delete',
    noLeave: 'No upcoming leave or commitments.',
    pickPerson: 'Choose',
    clearDate: 'Clear the date',
    clearPrefix: 'Clear',
  },
} as const
type Words = (typeof T)[Lang]

const enDay = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
const enShort = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const enTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const arWeekday = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-arab', { weekday: 'long' })
const dayLong = (d: Date, l: Lang) => (l === 'en' ? enDay.format(d) : `${arWeekday.format(d)} ${fmtDay(d)}`)
const dayShort = (d: Date, l: Lang) => (l === 'en' ? enShort.format(d) : fmtDay(d))
const when = (ms: number, l: Lang) => (l === 'en' ? enTime.format(new Date(ms)) : fmtTime(ms))
const num = (n: number, l: Lang) => (l === 'en' ? String(n) : toArabicDigits(n))

function savedLang(): Lang {
  try {
    return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'ar'
  } catch {
    return 'ar'
  }
}

/** The name in the page's language (the lists in the settings carry an English name). */
const nameIn = (list: Person[], name: string, l: Lang) => (l === 'en' ? list.find((p) => p.name === name)?.en || name : name)

/** The leave or commitment of a person on a day, if any. */
const awayOn = (entries: Availability[], person: string, day: string) => entries.find((a) => a.person === person && a.kind !== 'available' && a.from <= day && a.to >= day)

function OfficeHeader({ l, w, setLang, onSignIn, onSignOut }: { l: Lang; w: Words; setLang: (l: Lang) => void; onSignIn: () => void; onSignOut: () => void }) {
  const { user } = useBoardCtx()
  return (
    <header data-tone="dark" className="fixed inset-x-0 top-0 z-header border-b border-white/10 bg-blue-900 pt-[env(safe-area-inset-top)]">
      <div className="container-page flex h-[71px] items-center gap-3">
        <a href="/office" className="block h-11 w-[128px] shrink-0" aria-label={w.title}>
          <img src={logoWhite} alt="" className="h-full w-auto" />
        </a>
        <div className="ms-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLang(w.otherLang)}
            lang={w.otherLang}
            className="inline-flex h-9 items-center gap-2 rounded-md border border-white/30 px-3 text-sm font-medium text-white transition-colors duration-fast hover:bg-white/10"
          >
            <Languages size={16} aria-hidden />
            {w.other}
          </button>
          <a href="/" className="hidden h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-white/85 transition-colors duration-fast hover:text-white sm:inline-flex">
            <LayoutDashboard size={16} aria-hidden />
            {w.board}
          </a>
          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              title={w.signOut}
              className="inline-flex h-9 max-w-[200px] items-center gap-2 rounded-md border border-white/30 px-3 text-sm font-medium text-white transition-colors duration-fast hover:bg-white/10"
            >
              <span className="truncate" dir="auto">
                {user.name}
              </span>
              <LogOut size={15} aria-hidden className="shrink-0" />
              <span className="sr-only">{w.signOut}</span>
            </button>
          ) : (
            <button type="button" onClick={onSignIn} className="inline-flex h-9 items-center gap-2 rounded-md bg-white px-3 text-sm font-medium text-brand transition-colors duration-fast hover:bg-blue-50">
              <LogIn size={16} aria-hidden />
              {w.signIn}
            </button>
          )}
        </div>
      </div>
      {/* a language switch changes nothing else, so it is announced */}
      <span className="sr-only" aria-live="polite">
        {l === 'en' ? 'English' : 'العربية'}
      </span>
    </header>
  )
}

type Panel = { id: string; kind: 'date' | 'note' | 'people' } | null

/**
 * «الجهات المعنية» of an item (2 Dec 2026): the team adds them, the office aligns with each one and
 * taps it to confirm (tapped again, the confirmation comes off). Each tap goes into the item's log.
 */
function StakeholderToggles({ t, l, w }: { t: Task; l: Lang; w: Words }) {
  const { state, run, canConfirm, toast } = useBoardCtx()
  const list = state?.settings.stakeholderList ?? []
  const toggle = (name: string) => {
    const stakeholders = t.stakeholders.map((s) => (s.name === name ? { ...s, confirmed: !s.confirmed } : s))
    const now = stakeholders.find((s) => s.name === name)!.confirmed
    void run(() => api.updateTask(t.id, { stakeholders })).then((r) => r && toast(now ? w.done.aligned : w.done.unaligned))
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {t.stakeholders.map((s) =>
        canConfirm ? (
          <button
            key={s.name}
            type="button"
            aria-pressed={s.confirmed}
            onClick={() => toggle(s.name)}
            className={cn(
              'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors duration-fast coarse:min-h-11',
              s.confirmed ? 'border-success-500 bg-success-50 text-success-700' : 'border-line-subtle bg-surface text-fg-secondary hover:border-brand hover:text-brand',
            )}
          >
            {s.confirmed ? <Check size={12} aria-hidden /> : <span aria-hidden className="h-3 w-3 rounded-full border border-current" />}
            <bdi>{nameIn(list, s.name, l)}</bdi>
          </button>
        ) : (
          <span key={s.name} className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium', s.confirmed ? 'bg-success-50 text-success-700' : 'bg-neutral-100 text-fg-secondary')}>
            {s.confirmed && <Check size={12} aria-hidden />}
            <bdi>{nameIn(list, s.name, l)}</bdi>
          </span>
        ),
      )}
    </div>
  )
}

function Appointment({ t, n, l, w, panel, setPanel }: { t: Task; n: number; l: Lang; w: Words; panel: Panel; setPanel: (p: Panel) => void }) {
  const { state, run, canConfirm, toast, commentsOf } = useBoardCtx()
  const settings = state?.settings
  const people = settings?.people ?? []
  const stakeholderList = settings?.stakeholderList ?? []
  const leave = state?.availability ?? []
  const main = t.parentId ? state?.tasks.find((x) => x.id === t.parentId) : undefined
  const c = t.confirmations.length
  // the office writes in the VP's part of the item («توجيهات نائب الرئيس»)
  const comments = commentsOf(t.id).filter((c) => c.thread === 'vp')
  const last = comments[comments.length - 1]
  const has = (k: ConfirmKind) => t.confirmations.some((x) => x.kind === k)
  const where = c >= 2 ? 'both' : c === 0 ? 'none' : t.confirmations[0].kind
  const open = panel?.id === t.id ? panel.kind : null
  const [date, setDate] = useState(t.end)
  const [text, setText] = useState('')
  const [attendees, setAttendees] = useState(t.attendees)
  const [chosen, setChosen] = useState(t.stakeholders.map((s) => s.name))
  const [other, setOther] = useState('')
  // the admin's list, then any added on other items
  const stakeholderChoices = [...new Set([...stakeholderList.map((p) => p.name), ...(state?.tasks ?? []).flatMap((x) => x.stakeholders.map((s) => s.name)), ...chosen])]
  const addOther = () => {
    const name = other.trim().replace(/\s+/g, ' ')
    if (name && !chosen.includes(name)) setChosen([...chosen, name])
    setOther('')
  }
  useEffect(() => {
    setDate(t.end)
    setText('')
    setAttendees(t.attendees)
    setChosen(t.stakeholders.map((s) => s.name))
    setOther('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const done = (msg: string) => (r: unknown) => {
    if (r) {
      toast(msg)
      setPanel(null)
    }
  }
  const saveDate = (e: FormEvent) => {
    e.preventDefault()
    if (!date || date === t.end) return setPanel(null)
    // the reason goes into the item's comments, so everyone sees why the date moved
    const reason = text.trim()
    const moved = `${w.movedTo(dayShort(parseDate(date)!, l))}: ${reason}`
    void run(() => api.updateTask(t.id, { end: date }).then((r) => (reason ? api.addComment(t.id, moved, 'vp').then(() => r) : r))).then(done(w.done.date))
  }
  const saveNote = (e: FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return setPanel(null)
    void run(() => api.addComment(t.id, text.trim(), 'vp')).then(done(w.done.note))
  }
  const savePeople = (e: FormEvent) => {
    e.preventDefault()
    const stakeholders = chosen.map((name) => t.stakeholders.find((s) => s.name === name) ?? { name, confirmed: false })
    void run(() => api.updateTask(t.id, { attendees, stakeholders })).then(done(w.done.people))
  }
  const d = parseDate(t.end)!
  const tone = c === 0 ? 'warning' : c === 1 ? 'info' : 'success'
  const toggle = (k: ConfirmKind) => {
    const undo = has(k)
    void run(() => api.confirm(t.id, k, undo), undo ? w.done.undo[k] : w.done.confirm[k])
  }
  const chip = (name: string, on: boolean, toggle: () => void) => (
    <label key={name} className={cn('inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors duration-fast', on ? 'border-brand font-medium text-brand' : 'border-line-subtle text-fg-secondary hover:border-blue-200')}>
      <input type="checkbox" className="h-4 w-4 accent-[var(--nwc-blue-500)]" checked={on} onChange={toggle} />
      <span dir="auto">{name}</span>
    </label>
  )

  return (
    <li className="rounded-xl border border-line-subtle bg-surface p-4 shadow-xsm md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-brand">{dayLong(d, l)}</p>
          {/* the items are written in Arabic, also on the English page */}
          <h3 className="mt-1 text-md font-medium">
            <span className="me-1.5 font-ui tabular text-fg-tertiary">{num(n, l)}.</span>
            <bdi dir="rtl" lang="ar">
              {t.title}
            </bdi>
            {isReady(t) && <ReadyStar className="ms-1.5 align-[-2px]" />}
          </h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {t.kind && (
              <Badge tone="blue" size="xs">
                {l === 'en' ? KIND_EN[t.kind] : ITEM_KINDS[t.kind]}
              </Badge>
            )}
            {main && (
              <span className="text-xs text-fg-tertiary" dir="auto">
                {w.partOf(main.title)}
              </span>
            )}
          </div>
        </div>
        <div className="text-end">
          <p className="text-xs text-fg-tertiary">{w.question}</p>
          <Badge tone={tone} className="mt-1 gap-1">
            {c > 0 && <CalendarCheck size={14} aria-hidden />}
            {w.state[where]}
          </Badge>
        </div>
      </div>

      <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-fg-tertiary">{w.attendees}</dt>
          <dd className="mt-1 flex flex-wrap gap-1.5">
            {t.attendees.length ? (
              t.attendees.map((a) => {
                const away = awayOn(leave, a, t.end)
                return (
                  <span key={a} className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium', away ? 'bg-warning-50 text-warning-800' : 'bg-neutral-100 text-fg-primary')}>
                    {away && <TriangleAlert size={12} aria-hidden />}
                    {nameIn(people, a, l)}
                    {away && ` (${AVAILABILITY_KINDS[away.kind][l]})`}
                  </span>
                )
              })
            ) : (
              <span className="text-fg-muted">{w.noAttendees}</span>
            )}
          </dd>
        </div>
        {t.stakeholders.length > 0 && (
          <div>
            <dt className="text-xs text-fg-tertiary">
              {w.stakeholders}
              {canConfirm && <span className="text-fg-muted"> ({w.alignHint})</span>}
            </dt>
            <dd className="mt-1">
              <StakeholderToggles t={t} l={l} w={w} />
            </dd>
          </div>
        )}
      </dl>

      {(c > 0 || last) && (
        <div className="mt-3 flex flex-col gap-1 border-t border-line-subtle pt-3 text-xs text-fg-secondary">
          {t.confirmations.map((x) => (
            <p key={x.kind}>
              <span className="font-medium text-success-700">{w.record[x.kind]}</span>: <bdi>{x.by}</bdi>
              {l === 'en' ? ', ' : '، '}
              {when(x.at, l)}
            </p>
          ))}
          {last && (
            <p>
              <span className="font-medium text-fg-primary">{w.lastComment}</span> (<bdi>{last.by}</bdi>
              {l === 'en' ? ', ' : '، '}
              {when(last.at, l)}):{' '}
              <span dir="auto" className="whitespace-pre-wrap">
                {last.body}
              </span>
            </p>
          )}
        </div>
      )}

      {canConfirm && (
        <div className="mt-4 flex flex-wrap gap-2">
          {/* one button per confirmation, in either order: green once done, pressed again it comes off */}
          {CONFIRM_ORDER.map((k) =>
            has(k) ? (
              <button
                key={k}
                type="button"
                aria-pressed
                title={w.undoHint}
                onClick={() => toggle(k)}
                className="inline-flex h-9 select-none items-center justify-center gap-2 whitespace-nowrap rounded-md border border-success-500 bg-success-50 px-3.5 text-sm font-medium text-success-700 transition-colors duration-fast hover:bg-success-100"
              >
                <CalendarCheck size={16} aria-hidden />
                <span>{w.kinds[k]}</span>
              </button>
            ) : (
              <Button key={k} size="sm" aria-pressed={false} icon={<Check size={16} aria-hidden />} onClick={() => toggle(k)}>
                {w.kinds[k]}
              </Button>
            ),
          )}
          <Button size="sm" variant="outline" icon={<CalendarClock size={16} aria-hidden />} aria-expanded={open === 'date'} onClick={() => setPanel(open === 'date' ? null : { id: t.id, kind: 'date' })}>
            {w.changeDate}
          </Button>
          <Button size="sm" variant="outline" icon={<MessageSquarePlus size={16} aria-hidden />} aria-expanded={open === 'note'} onClick={() => setPanel(open === 'note' ? null : { id: t.id, kind: 'note' })}>
            {w.addNote}
          </Button>
          <Button size="sm" variant="ghost" icon={<UsersRound size={16} aria-hidden />} aria-expanded={open === 'people'} onClick={() => setPanel(open === 'people' ? null : { id: t.id, kind: 'people' })}>
            {w.people}
          </Button>
        </div>
      )}

      {open === 'date' && (
        <form onSubmit={saveDate} className="mt-3 grid gap-3 rounded-lg border border-blue-100 bg-brand-soft p-3 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:items-end">
          <div>
            <label htmlFor={`o-date-${t.id}`} className="field-label">
              {w.newDate}
            </label>
            <DateInput id={`o-date-${t.id}`} look="field" value={date} onChange={setDate} format={(x) => dayShort(x, l)} clearLabel={w.clearDate} clearPrefix={w.clearPrefix} />
          </div>
          <div>
            <label htmlFor={`o-reason-${t.id}`} className="field-label">
              {w.reason}
            </label>
            <input id={`o-reason-${t.id}`} className="field" dir="auto" maxLength={2000} placeholder={w.reasonPh} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!date || date === t.end}>
              {w.save}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
              {w.cancel}
            </Button>
          </div>
        </form>
      )}
      {open === 'note' && (
        <form onSubmit={saveNote} className="mt-3 flex flex-col gap-2 rounded-lg border border-blue-100 bg-brand-soft p-3">
          <label htmlFor={`o-note-${t.id}`} className="field-label">
            {w.note}
          </label>
          <textarea id={`o-note-${t.id}`} rows={2} className="field" dir="auto" maxLength={2000} placeholder={w.notePh} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!text.trim()}>
              {w.save}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
              {w.cancel}
            </Button>
          </div>
        </form>
      )}
      {open === 'people' && (
        <form onSubmit={savePeople} className="mt-3 flex flex-col gap-3 rounded-lg border border-blue-100 bg-brand-soft p-3">
          <fieldset>
            <legend className="field-label">{w.attendees}</legend>
            <div className="flex flex-wrap gap-2">
              {[...new Set([...people.map((p) => p.name), ...attendees])].map((name) =>
                chip(nameIn(people, name, l), attendees.includes(name), () => setAttendees(attendees.includes(name) ? attendees.filter((x) => x !== name) : [...attendees, name])),
              )}
            </div>
          </fieldset>
          <fieldset>
            <legend className="field-label">{w.stakeholders}</legend>
            <div className="flex flex-wrap gap-2">
              {stakeholderChoices.map((name) =>
                chip(nameIn(stakeholderList, name, l), chosen.includes(name), () => setChosen(chosen.includes(name) ? chosen.filter((x) => x !== name) : [...chosen, name])),
              )}
            </div>
            <div className="mt-2 flex gap-2">
              <input
                aria-label={w.otherStakeholder}
                className="field h-10"
                dir="auto"
                maxLength={80}
                placeholder={w.otherStakeholder}
                value={other}
                onChange={(e) => setOther(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addOther()
                  }
                }}
              />
              <Button size="sm" variant="outline" className="h-10 shrink-0" icon={<Plus size={16} aria-hidden />} disabled={!other.trim()} onClick={addOther}>
                {w.add}
              </Button>
            </div>
          </fieldset>
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              {w.save}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
              {w.cancel}
            </Button>
          </div>
        </form>
      )}
    </li>
  )
}

function Leave({ l, w }: { l: Lang; w: Words }) {
  const { state, run, canConfirm, toast } = useBoardCtx()
  const people = state?.settings.people ?? []
  const now = isoDate(today())
  const entries = (state?.availability ?? []).filter((a) => a.to >= now)
  const blank = { person: '', kind: 'leave' as AvailabilityKind, from: now, to: now, note: '' }
  const [f, setF] = useState(blank)
  const add = async (e: FormEvent) => {
    e.preventDefault()
    const r = await run(() => api.addAvailability({ ...f, to: f.to || f.from, note: f.note.trim() }))
    if (r) {
      toast(w.done.leave)
      setF({ ...blank, person: f.person })
    }
  }
  const range = (a: Availability) => {
    const x = parseDate(a.from)!
    const y = parseDate(a.to)!
    return a.from === a.to ? dayLong(x, l) : `${dayShort(x, l)} – ${dayShort(y, l)}`
  }
  return (
    <Card padding="none" className="p-4 md:p-5">
      <h2 className="text-lg font-medium">{w.leaveTitle}</h2>
      <p className="mt-1 text-xs text-fg-tertiary">{w.leaveNote}</p>
      {canConfirm && (
        <form onSubmit={add} className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-line-subtle bg-neutral-25 p-3">
          <div className="col-span-2">
            <label htmlFor="lv-person" className="field-label">
              {w.person}
            </label>
            <select id="lv-person" className="field" required value={f.person} onChange={(e) => setF({ ...f, person: e.target.value })}>
              <option value="">{w.pickPerson}</option>
              {people.map((p) => (
                <option key={p.name} value={p.name}>
                  {nameIn(people, p.name, l)}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2">
            <label htmlFor="lv-kind" className="field-label">
              {w.kind}
            </label>
            <select id="lv-kind" className="field" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as AvailabilityKind })}>
              {(Object.keys(AVAILABILITY_KINDS) as AvailabilityKind[]).map((k) => (
                <option key={k} value={k}>
                  {AVAILABILITY_KINDS[k][l]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="lv-from" className="field-label">
              {w.from}
            </label>
            <DateInput id="lv-from" look="field" value={f.from} onChange={(v) => setF({ ...f, from: v, to: f.to < v ? v : f.to })} format={(x) => dayShort(x, l)} clearLabel={w.clearDate} clearPrefix={w.clearPrefix} />
          </div>
          <div>
            <label htmlFor="lv-to" className="field-label">
              {w.to}
            </label>
            <DateInput id="lv-to" look="field" value={f.to} onChange={(v) => setF({ ...f, to: v })} format={(x) => dayShort(x, l)} clearLabel={w.clearDate} clearPrefix={w.clearPrefix} />
          </div>
          <div className="col-span-2">
            <label htmlFor="lv-note" className="field-label">
              {w.leaveNoteField}
            </label>
            <input id="lv-note" className="field" dir="auto" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </div>
          <Button type="submit" size="sm" className="col-span-2 justify-self-start" icon={<Plus size={16} aria-hidden />} disabled={!f.person || !f.from}>
            {w.add}
          </Button>
        </form>
      )}
      {entries.length ? (
        <ul className="mt-4 flex flex-col divide-y divide-line-subtle">
          {entries.map((a) => (
            <li key={a.id} className="flex items-start gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{nameIn(people, a.person, l)}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
                  <Badge tone={a.kind === 'available' ? 'success' : a.kind === 'leave' ? 'warning' : 'neutral'} size="xs">
                    {AVAILABILITY_KINDS[a.kind][l]}
                  </Badge>
                  {range(a)}
                </p>
                {a.note && (
                  <p className="mt-1 text-xs text-fg-tertiary" dir="auto">
                    {a.note}
                  </p>
                )}
              </div>
              {canConfirm && (
                <button
                  type="button"
                  aria-label={`${w.remove}: ${nameIn(people, a.person, l)} ${range(a)}`}
                  title={w.remove}
                  onClick={() => void run(() => api.deleteAvailability(a.id).then(() => true)).then((r) => r && toast(w.done.leaveGone))}
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg-tertiary hover:bg-danger-50 hover:text-danger-700"
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm text-fg-muted">{w.noLeave}</p>
      )}
    </Card>
  )
}

export function Office({ onSignIn, onSignOut }: { onSignIn: () => void; onSignOut: () => void }) {
  const { state, user, canConfirm } = useBoardCtx()
  const [l, setL] = useState<Lang>(savedLang)
  const setLang = (v: Lang) => {
    setL(v)
    try {
      localStorage.setItem(LANG_KEY, v)
    } catch {
      /* the choice just isn't remembered */
    }
  }
  const w = T[l]
  const [panel, setPanel] = useState<Panel>(null)
  useEffect(() => {
    document.title = l === 'en' ? 'Appointment confirmation | NWC' : 'تأكيد المواعيد | شركة المياه الوطنية'
  }, [l])

  const now = today()
  const last = addDays(now, HORIZON - 1)
  const numbers = useMemo(() => itemNumbers(state?.tasks ?? []), [state])
  // dated by the VP, still open (not complete, stopped or cancelled), within the next three weeks
  const items = useMemo(() => {
    const a = isoDate(now)
    const b = isoDate(last)
    return (state?.tasks ?? []).filter((t) => t.end && t.end >= a && t.end <= b && isOpen(t)).sort((x, y) => x.end.localeCompare(y.end) || numbers.get(x.id)! - numbers.get(y.id)!)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, numbers, isoDate(now)])
  const weeks = useMemo(() => {
    const m = new Map<string, Task[]>()
    for (const t of items) {
      const k = isoDate(weekStart(parseDate(t.end)!))
      m.set(k, [...(m.get(k) ?? []), t])
    }
    return [...m.entries()]
  }, [items])
  const thisWeek = isoDate(weekStart(now))
  const nextWeek = isoDate(addDays(weekStart(now), 7))
  // not confirmed, confirmed with one of the two, confirmed with both
  const counts = [items.filter((t) => t.confirmations.length === 0).length, items.filter((t) => t.confirmations.length === 1).length, items.filter((t) => t.confirmations.length >= 2).length]
  // the stakeholders of later (or undated) open items still to align with: the office sees them too
  const later = useMemo(() => {
    const shown = new Set(items.map((t) => t.id))
    return (state?.tasks ?? [])
      .filter((t) => !shown.has(t.id) && isOpen(t) && t.stakeholders.some((s) => !s.confirmed))
      .sort((x, y) => (x.end || '9999').localeCompare(y.end || '9999') || numbers.get(x.id)! - numbers.get(y.id)!)
  }, [state, items, numbers])

  return (
    <div dir={l === 'en' ? 'ltr' : 'rtl'} lang={l} className="min-h-screen bg-page">
      <OfficeHeader l={l} w={w} setLang={setLang} onSignIn={onSignIn} onSignOut={onSignOut} />
      <main>
        <section data-tone="dark" className="relative isolate overflow-hidden bg-blue-900 pb-6 pt-[calc(var(--header-h)+20px)] text-white">
          <div aria-hidden className="pattern-watermark absolute inset-0 -z-10 opacity-[0.06]" style={{ ['--pattern-url' as string]: `url(${pattern})` }} />
          <div className="container-page flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0">
              <h1 className="text-display-xs font-medium">{w.title}</h1>
              <p className="mt-1 max-w-prose text-sm text-blue-200">{w.intro(dayShort(now, l), dayShort(last, l))}</p>
            </div>
            {user && (
              <dl className="grid grid-cols-4 gap-2">
                {[
                  { n: items.length, name: w.stats.total },
                  { n: counts[0], name: w.stats.none, hot: true },
                  { n: counts[1], name: w.stats.partly },
                  { n: counts[2], name: w.stats.both },
                ].map((s) => (
                  <div key={s.name} className="min-w-0 rounded-lg border border-white/15 bg-white/[0.07] px-3 py-2 md:min-w-[104px]">
                    <dt className="text-2xs leading-tight text-white/75">{s.name}</dt>
                    <dd className={cn('text-xl font-medium tabular', s.hot && s.n > 0 && 'text-warning-400')}>{num(s.n, l)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </section>

        <div className="container-page py-8">
          {!user ? (
            <Card className="mx-auto max-w-lg text-center">
              <p className="text-fg-secondary">{w.needSignIn}</p>
              <Button className="mt-4" icon={<LogIn size={18} aria-hidden />} onClick={onSignIn}>
                {w.signIn}
              </Button>
            </Card>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
              <div className="flex flex-col gap-6">
                {!canConfirm && <p className="rounded-lg border border-line-subtle bg-surface px-4 py-3 text-sm text-fg-secondary">{w.viewOnly}</p>}
                {weeks.length ? (
                  weeks.map(([k, list]) => (
                    <section key={k} aria-labelledby={`wk-${k}`}>
                      <h2 id={`wk-${k}`} className="mb-3 text-md font-medium text-fg-secondary">
                        {k === thisWeek ? w.thisWeek : k === nextWeek ? w.nextWeek : w.week(dayShort(parseDate(k)!, l))}
                      </h2>
                      <ul className="flex flex-col gap-3">
                        {list.map((t) => (
                          <Appointment key={t.id} t={t} n={numbers.get(t.id) ?? 0} l={l} w={w} panel={panel} setPanel={setPanel} />
                        ))}
                      </ul>
                    </section>
                  ))
                ) : (
                  <Card className="text-center text-fg-tertiary">{w.empty}</Card>
                )}
                {later.length > 0 && (
                  <section aria-labelledby="later-title">
                    <h2 id="later-title" className="text-md font-medium text-fg-secondary">
                      {w.laterTitle}
                    </h2>
                    <p className="mb-3 mt-0.5 text-xs text-fg-tertiary">{w.laterNote}</p>
                    <ul className="flex flex-col divide-y divide-line-subtle rounded-xl border border-line-subtle bg-surface shadow-xsm">
                      {later.map((t) => (
                        <li key={t.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-start sm:gap-4">
                          <div className="min-w-0 sm:w-64 sm:shrink-0">
                            <p className="text-xs font-medium text-brand">{t.end ? dayLong(parseDate(t.end)!, l) : w.noDate}</p>
                            <p className="mt-0.5 text-sm font-medium">
                              <span className="me-1.5 font-ui tabular text-fg-tertiary">{num(numbers.get(t.id) ?? 0, l)}.</span>
                              <bdi dir="rtl" lang="ar">
                                {t.title}
                              </bdi>
                            </p>
                          </div>
                          <StakeholderToggles t={t} l={l} w={w} />
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
              <Leave l={l} w={w} />
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
