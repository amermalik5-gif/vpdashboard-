import { Router, type Request, type Response } from 'express'
import {
  AVAILABILITY_KINDS,
  CONFIRM_KINDS,
  CONFIRM_ORDER,
  readConfirmations,
  confirms,
  editsAll,
  EXPECTATIONS,
  EVENT_FIELDS,
  FIELD_NAMES,
  ITEM_KINDS,
  OFFICE_FIELDS,
  ROLE_LIMITS,
  ROLES,
  TASK_FIELDS,
  TASK_STATUSES,
  TEAM_FIELDS,
  THREADS,
  threadOfRole,
  writesIn,
  type Availability,
  type Comment,
  type AvailabilityKind,
  type Confirmation,
  type ConfirmKind,
  type EventItem,
  type Option,
  type Person,
  type Role,
  type Settings,
  type Stakeholder,
  type Task,
  type Thread,
} from '../src/lib/types.ts'
import * as store from './db.ts'
import { snapshot } from './backup.ts'
import { ADMIN_NAME, ADMIN_USERNAME, checkPassword, currentUser, endSession, hashPassword, rateLimit, requireAdmin, requireConfirmer, requireEditor, requireVP, startSession, upgradeSession, verifyPassword } from './auth.ts'
import { riyadhDay, riyadhTime } from './time.ts'

/* ---------- live updates (Server-Sent Events) ---------- */
let version = Date.now()
const clients = new Set<Response>()
function changed() {
  version = Date.now()
  for (const c of clients) c.write(`event: change\ndata: ${version}\n\n`)
}
setInterval(() => {
  for (const c of clients) c.write(': ping\n\n')
}, 25_000).unref()

/* ---------- validation ---------- */
class Invalid extends Error {}
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** Errors name the field in Arabic, as the form does («التاريخ: تاريخ غير صالح.»). */
const shown = (field: string) => FIELD_NAMES[field] ?? field
const str = (v: unknown, max: number, field: string) => {
  if (v == null) return ''
  if (typeof v !== 'string') throw new Invalid(`${shown(field)}: قيمة غير صالحة.`)
  return v.trim().slice(0, max)
}
const intIn = (v: unknown, lo: number, hi: number, field: string, nullable = true): number | null => {
  if (v === null || v === '' || v === undefined) {
    if (nullable) return null
    throw new Invalid(`${shown(field)}: مطلوب.`)
  }
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Invalid(`${shown(field)}: يجب أن يكون رقمًا.`)
  return Math.round(Math.min(hi, Math.max(lo, n)))
}
/** A real calendar day: «2026-02-31» is refused rather than rolled over to March. */
const realDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
const date = (v: unknown, field: string) => {
  const s = str(v, 10, field)
  if (s && (!DATE.test(s) || !realDay(s))) throw new Invalid(`${shown(field)}: تاريخ غير صالح.`)
  return s
}

function cleanTaskField(k: (typeof TASK_FIELDS)[number], v: unknown): unknown {
  switch (k) {
    case 'title': {
      const s = str(v, 160, 'العنوان')
      if (!s) throw new Invalid('اكتب عنوانًا للمهمة.')
      return s
    }
    case 'kind': {
      const k = str(v, 20, 'النوع')
      if (k && !(k in ITEM_KINDS)) throw new Invalid('نوع غير معروف.')
      return k
    }
    case 'status': {
      const s = str(v, 20, 'الحالة')
      if (s && !(s in TASK_STATUSES)) throw new Invalid('حالة غير معروفة.')
      return s
    }
    case 'category':
    case 'owner':
      return str(v, 80, k)
    case 'label':
      return str(v, 40, k)
    case 'notes':
    case 'teamNotes':
    case 'officeNotes':
      return str(v, 2000, k)
    case 'ccCoordinated':
      return !!v
    case 'attendees':
      return names(v, 30, k)
    case 'stakeholders': {
      if (v == null) return []
      if (!Array.isArray(v) || v.length > 40) throw new Invalid('الجهات المعنية: قائمة غير صالحة.')
      const seen = new Set<string>()
      const out: Stakeholder[] = []
      for (const x of v) {
        const name = str((x as Stakeholder)?.name, 80, k)
        if (!name || seen.has(name)) continue
        seen.add(name)
        out.push({ name, confirmed: !!(x as Stakeholder)?.confirmed })
      }
      return out
    }
    case 'sponsor':
      return str(v, 80, k)
    case 'actualEnd':
      return date(v, k)
    case 'parentId': {
      const s = str(v, 64, k)
      if (s && !/^[\w-]+$/.test(s)) throw new Invalid('جزء من: بند غير معروف.')
      return s
    }
    case 'outputs':
      return names(v, 20, k)
    case 'links':
      return cleanLinks(v)
    case 'priority':
    case 'urgency':
      return intIn(v, 0, 10, k)
    case 'effort':
      return intIn(v, 1, 10, k)
    case 'progress':
      return intIn(v, 0, 100, k, false)
    case 'expectation': {
      const s = str(v, 4, k)
      if (s && !(s in EXPECTATIONS)) throw new Invalid('مدة متوقعة غير معروفة.')
      return s
    }
    case 'start':
    case 'end':
      return date(v, k)
    case 'draft':
    case 'ready':
      return !!v
  }
}

/** A list of names (outputs, attendees): no blanks, no repeats. */
function names(v: unknown, max: number, field: string) {
  if (v == null) return []
  if (!Array.isArray(v) || v.length > max) throw new Invalid(`${shown(field)}: قائمة غير صالحة.`)
  return [...new Set(v.map((x) => str(x, 80, field)).filter(Boolean))]
}

/**
 * «روابط المخرجات»: up to 30 links, each a web address (http or https) with a type, a draft or
 * final tag, and an optional short label (24 Nov 2026).
 */
function cleanLinks(v: unknown) {
  if (v == null) return []
  if (!Array.isArray(v) || v.length > 30) throw new Invalid('روابط المخرجات: قائمة غير صالحة (٣٠ رابطًا على الأكثر).')
  return v.map((l) => {
    const raw = str((l as { url?: unknown })?.url, 1000, 'links')
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      throw new Invalid(`روابط المخرجات: «${raw.slice(0, 60)}» ليس رابطًا. اكتب الرابط كاملًا يبدأ بـ https://`)
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Invalid('روابط المخرجات: يُقبل رابط يبدأ بـ https:// أو http:// فقط.')
    const name = str((l as { name?: unknown })?.name, 120, 'links')
    const type = str((l as { type?: unknown })?.type, 40, 'links')
    return { name, url: url.href, type, final: !!(l as { final?: unknown })?.final }
  })
}

/**
 * «جزء من»: one level only. The main item must exist, must not be the item itself, and must not
 * be a part of something else; an item that has parts can't become a part.
 */
function checkParent(itemId: string | null, parentId: unknown) {
  if (!parentId) return
  const parent = store.getTask(String(parentId))
  if (!parent) throw new Invalid('جزء من: البند الرئيسي غير موجود.')
  if (parent.id === itemId) throw new Invalid('جزء من: لا يكون البند جزءًا من نفسه.')
  if (parent.parentId) throw new Invalid(`جزء من: «${parent.title}» نفسه جزء من بند آخر، فاختر البند الرئيسي.`)
  if (itemId && store.listTasks().some((t) => t.parentId === itemId)) throw new Invalid('جزء من: لهذا البند بنود فرعية، فلا يكون جزءًا من بند آخر.')
}

function cleanEventField(k: (typeof EVENT_FIELDS)[number], v: unknown): unknown {
  switch (k) {
    case 'name': {
      const s = str(v, 160, 'الاسم')
      if (!s) throw new Invalid('اكتب اسمًا للفعالية.')
      return s
    }
    case 'date':
      return date(v, k)
    case 'type':
      return str(v, 40, k)
    case 'notes':
      return str(v, 2000, k)
    case 'draft':
      return !!v
  }
}

function pick<K extends string>(body: unknown, fields: readonly K[], clean: (k: K, v: unknown) => unknown) {
  if (!body || typeof body !== 'object') throw new Invalid('طلب غير صالح.')
  const out: Partial<Record<K, unknown>> = {}
  for (const k of fields) if (k in (body as object)) out[k] = clean(k, (body as Record<string, unknown>)[k])
  return out
}

/** Who made the change: the signed-in account's name (the routes are guarded, so there is one). */
function editor(req: Request): string {
  const u = currentUser(req)
  if (!u) throw new Invalid('سجّل الدخول لتتمكن من التعديل.')
  return u.name
}

const handle = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response) => {
  try {
    fn(req, res)
  } catch (e) {
    if (e instanceof Invalid) return res.status(400).json({ error: e.message })
    console.error(e)
    res.status(500).json({ error: 'تعذّر الحفظ. حاول مرة أخرى بعد قليل.' })
  }
}

/** Fields the VP sets; changing one of them confirms a seeded draft. */
const VP_FIELDS = ['priority', 'urgency', 'expectation', 'category', 'label', 'kind', 'end']

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export const api = Router()
// sessions signed before 5 Nov 2026 move to the server's sessions on the next visit
api.use(upgradeSession)
const writes = rateLimit(120, 60_000, 'تعديلات كثيرة خلال دقيقة. انتظر قليلًا ثم حاول مجددًا.')

api.get('/state', (req, res) => {
  const u = currentUser(req)
  res.json({
    tasks: store.listTasks(),
    events: store.listEvents(),
    settings: store.getSettings(),
    // comments are seen like the notes were: by everyone with the link
    comments: store.listComments(),
    user: u && { id: u.id, name: u.name, role: u.role },
    isAdmin: u?.role === 'admin',
    // leave isn't for every visitor with the link
    availability: u ? store.listAvailability() : [],
    version,
  })
})

api.get('/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  res.write(`retry: 5000\nevent: hello\ndata: ${version}\n\n`)
  clients.add(res)
  req.on('close', () => clients.delete(res))
})

api.get('/audit', requireAdmin, (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
  res.json(store.listAudit(limit))
})

/* ---------- backups (admin): a full JSON copy, and the tasks as a spreadsheet ---------- */
const stamp = () => riyadhDay()

api.get('/backup', requireAdmin, (_req, res) => {
  const body = {
    app: 'vp-dashboard',
    format: 1,
    exportedAt: new Date().toISOString(),
    settings: store.getSettings(),
    tasks: store.listTasks(),
    events: store.listEvents(),
    availability: store.listAvailability(),
    comments: store.listComments(),
    audit: store.allAudit(),
  }
  res.set('Content-Disposition', `attachment; filename="vp-dashboard-backup-${stamp()}.json"`)
  res.type('application/json').send(JSON.stringify(body, null, 2))
})

const csvCell = (v: unknown) => {
  let s = v == null ? '' : String(v)
  // text that starts like a formula (= + - @) would run as one in Excel: keep it as text
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

api.get('/backup/tasks.csv', requireAdmin, (_req, res) => {
  const { labels } = store.getSettings()
  const labelName = (id: string) => labels.find((l) => l.id === id)?.name ?? id
  const head = ['المهمة / الفعالية', 'النوع', 'الفئة', 'المستوى', 'درجة الأهمية', 'مستوى الاستعجال', 'المدة المتوقعة', 'الجهد', 'نسبة الإنجاز', 'الحالة', 'جاهز للإطلاق', 'تاريخ البدء', 'التاريخ', 'تاريخ الإطلاق الفعلي', 'المسؤول', 'الراعي (المدير العام)', 'جزء من', 'المخرج النهائي المطلوب', 'توجيهات نائب الرئيس', 'ملاحظات الفريق', 'روابط المخرجات', 'التنسيق مع الاتصال المؤسسي', 'الجهات المعنية', 'الحضور', 'تأكيد الموعد', 'بانتظار التأكيد', 'آخر تعديل بواسطة', 'آخر تعديل (بتوقيت الرياض)']
  const all = store.listTasks()
  const titleOf = (id: string) => all.find((x) => x.id === id)?.title ?? ''
  // each item's comments in each part, oldest first: «الاسم (الوقت): التعليق»
  const comments = new Map<string, string[]>()
  for (const c of store.listComments()) {
    const k = `${c.taskId}|${c.thread}`
    comments.set(k, [...(comments.get(k) ?? []), `${c.by} (${riyadhTime(c.at)}): ${c.body}`])
  }
  const rows = all.map((t) => [
    t.title,
    t.kind ? ITEM_KINDS[t.kind] : '',
    t.category,
    labelName(t.label),
    t.priority,
    t.urgency,
    t.expectation ? EXPECTATIONS[t.expectation].name : '',
    t.effort,
    t.progress,
    t.status ? TASK_STATUSES[t.status] : '',
    t.ready ? 'نعم' : 'لا',
    t.start,
    t.end,
    t.actualEnd,
    t.owner,
    t.sponsor,
    t.parentId ? titleOf(t.parentId) : '',
    t.outputs.join('، '),
    (comments.get(`${t.id}|vp`) ?? []).join('\n'),
    (comments.get(`${t.id}|team`) ?? []).join('\n'),
    t.links.map((l) => `${[l.type, l.name, l.final ? 'نهائي' : 'مسودة'].filter(Boolean).join('، ')}: ${l.url}`).join('\n'),
    t.ccCoordinated ? 'نعم' : 'لا',
    t.stakeholders.map((x) => `${x.name} (${x.confirmed ? 'أكدت' : 'لم تؤكد'})`).join('، '),
    t.attendees.join('، '),
    t.confirmations.map((c) => CONFIRM_KINDS[c.kind].ar).join('، '),
    t.draft ? 'نعم' : 'لا',
    t.updatedBy,
    riyadhTime(t.updatedAt),
  ])
  // UTF-8 BOM so Excel opens the Arabic text correctly
  const csv = '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')
  res.set('Content-Disposition', `attachment; filename="vp-dashboard-tasks-${stamp()}.csv"`)
  res.type('text/csv; charset=utf-8').send(csv)
})

/** One comment from a backup (its item must be in the same file, or it is dropped on display). */
function cleanComment(raw: unknown, unique: (v: unknown) => string): Comment {
  const r = (raw ?? {}) as Record<string, unknown>
  const body = str(r.body, 2000, 'التعليق')
  if (!body) throw new Invalid('تعليق فارغ في الملف.')
  const role = typeof r.role === 'string' && r.role in ROLES ? (r.role as Role) : ''
  return {
    id: unique(r.id),
    taskId: str(r.taskId, 64, 'التعليق'),
    thread: r.thread === 'vp' || r.thread === 'team' ? r.thread : threadOfRole(role),
    body,
    by: str(r.by, 60, 'التعليق') || 'غير معروف',
    byId: str(r.byId, 64, 'التعليق'),
    role,
    at: typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : Date.now(),
  }
}

/** The confirmations kept in a backup (with the VP and with the stakeholder, each with who, when and the date). */
function cleanConfirmations(v: unknown): Confirmation[] {
  return readConfirmations(Array.isArray(v) ? v.slice(0, 2) : []).flatMap((c) => {
    const d = DATE.test(c.date) && realDay(c.date) ? c.date : ''
    if (!d || !c.at) return []
    return [{ ...c, by: c.by.trim().slice(0, 60), date: d }]
  })
}

/* restore a full JSON backup (admin): a safety copy first, then replace everything in one go */
api.post(
  '/backup/restore',
  requireAdmin,
  handle((req, res) => {
    const by = editor(req)
    const b = req.body as { app?: unknown; format?: unknown; tasks?: unknown; events?: unknown; availability?: unknown; comments?: unknown; settings?: Partial<Settings> }
    if (!b || b.app !== 'vp-dashboard' || b.format !== 1 || !Array.isArray(b.tasks) || !Array.isArray(b.events) || !b.settings)
      throw new Invalid('هذا الملف ليس نسخة احتياطية من هذه اللوحة.')
    if (b.tasks.length > 2000 || b.events.length > 2000) throw new Invalid('الملف أكبر من المتوقع.')
    const id = (v: unknown) => {
      const x = typeof v === 'string' ? v.trim().slice(0, 64) : ''
      if (!/^[\w-]+$/.test(x)) throw new Invalid('معرّف غير صالح في الملف.')
      return x
    }
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Date.now())
    const who = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : by)
    const ids = new Set<string>()
    const unique = (v: unknown) => {
      const x = id(v)
      if (ids.has(x)) throw new Invalid('في الملف بندان بالمعرّف نفسه. هذا الملف ليس نسخة سليمة.')
      ids.add(x)
      return x
    }
    const tasks = b.tasks.map((raw) => {
      const t = pick(raw, TASK_FIELDS, cleanTaskField) as Task
      if (!t.title) throw new Invalid('مهمة بلا عنوان في الملف.')
      const r = raw as Record<string, unknown>
      return {
        ...t,
        id: unique(r.id),
        createdAt: num(r.createdAt),
        updatedAt: num(r.updatedAt),
        updatedBy: who(r.updatedBy),
        position: typeof r.position === 'number' && Number.isFinite(r.position) ? Math.round(r.position) : undefined,
        progress: t.progress ?? 0,
        draft: !!t.draft,
        confirmations: cleanConfirmations(r.confirmations),
      }
    })
    // backups made before 24 Nov 2026 have no leave entries
    // backups made before 6 Dec 2026 have no comments: the items' note boxes become them, as on the server
    const comments = Array.isArray(b.comments) ? b.comments.slice(0, 20_000).map((raw) => cleanComment(raw, unique)) : null
    const availability = (Array.isArray(b.availability) ? b.availability : []).slice(0, 2000).map((raw) => {
      const r = raw as Record<string, unknown>
      return { ...cleanAvailability(raw, null), id: unique(r.id), createdAt: num(r.createdAt), updatedAt: num(r.updatedAt), updatedBy: who(r.updatedBy) }
    })
    const events = b.events.map((raw) => {
      const e = pick(raw, EVENT_FIELDS, cleanEventField) as EventItem
      if (!e.name) throw new Invalid('فعالية بلا اسم في الملف.')
      const r = raw as Record<string, unknown>
      return { ...e, id: unique(r.id), createdAt: num(r.createdAt), updatedAt: num(r.updatedAt), updatedBy: who(r.updatedBy), draft: !!e.draft }
    })
    const st = b.settings
    const settings: Partial<Settings> = {
      weeklyCapacity: intIn(st.weeklyCapacity, 1, 1000, 'الطاقة الأسبوعية', false)!,
      labels: cleanOptions(st.labels, 'المستويات'),
      eventTypes: cleanOptions(st.eventTypes, 'أنواع الفعاليات'),
      categories: Array.isArray(st.categories) ? [...new Set(st.categories.map((c) => str(c, 80, 'الفئة')).filter(Boolean))] : [],
      // backups made before 18 Nov 2026 have no outputs list: keep the default
      ...(Array.isArray(st.outputs) ? { outputs: [...new Set(st.outputs.map((c) => str(c, 80, 'المخرجات')).filter(Boolean))] } : {}),
      // and none of the lists added on 24 Nov 2026
      ...(Array.isArray(st.linkTypes) ? { linkTypes: cleanNames(st.linkTypes, 'أنواع الروابط') } : {}),
      ...(Array.isArray(st.stakeholderList) ? { stakeholderList: cleanPeople(st.stakeholderList, 'قائمة الجهات المعنية') } : {}),
      ...(Array.isArray(st.people) ? { people: cleanPeople(st.people, 'قائمة الحضور والإجازات') } : {}),
    }
    // «جزء من» must point to a main item in the same file
    const byId = new Map(tasks.map((t) => [t.id, t]))
    for (const t of tasks) if (t.parentId && (!byId.has(t.parentId) || byId.get(t.parentId)!.parentId || t.parentId === t.id)) t.parentId = ''
    const safety = snapshot('before-restore')
    store.db.transaction(() => {
      store.db.prepare('DELETE FROM tasks').run()
      store.db.prepare('DELETE FROM events').run()
      store.db.prepare('DELETE FROM availability').run()
      store.deleteAllComments()
      for (const a of availability) store.insertAvailability(a, by)
      for (const t of tasks)
        store.insertTask(
          { id: t.id, createdAt: t.createdAt, title: t.title, kind: t.kind ?? '', category: t.category ?? '', label: t.label ?? '', priority: t.priority ?? null, urgency: t.urgency ?? null, expectation: t.expectation ?? '', effort: t.effort ?? null, progress: t.progress, status: t.status ?? '', ready: !!t.ready, start: t.start ?? '', end: t.end ?? '', owner: t.owner ?? '', notes: t.notes ?? '', teamNotes: t.teamNotes ?? '', outputs: t.outputs ?? [], links: t.links ?? [], sponsor: t.sponsor ?? '', actualEnd: t.actualEnd ?? '', parentId: t.parentId ?? '', ccCoordinated: !!t.ccCoordinated, stakeholders: t.stakeholders ?? [], attendees: t.attendees ?? [], confirmations: t.confirmations, officeNotes: t.officeNotes ?? '', draft: t.draft, position: t.position, updatedAt: t.updatedAt, updatedBy: t.updatedBy },
          by,
        )
      // events from backups made before events and tasks were merged become items of type «فعالية»
      for (const e of events)
        store.insertTask({ id: e.id, createdAt: e.createdAt, title: e.name, kind: 'event', category: '', label: '', priority: null, urgency: null, expectation: '', effort: null, progress: 0, start: '', end: e.date ?? '', owner: '', notes: e.notes ?? '', draft: e.draft, updatedAt: e.updatedAt, updatedBy: e.updatedBy }, by)
      if (comments) for (const c of comments) store.insertComment(c)
      else for (const t of store.listTasks()) store.notesToComments(t)
      for (const [k, v] of Object.entries(settings)) store.setSetting(k as keyof Settings, v)
      store.audit({ entity: 'settings', entityId: 'backup', entityTitle: 'استرجاع نسخة احتياطية', action: 'restore', field: '', old: null, new: { tasks: tasks.length, events: events.length, availability: availability.length }, by })
    })()
    console.log(`[backup] restored ${tasks.length} tasks, ${events.length} events and ${availability.length} leave entries; previous data kept at ${safety}`)
    changed()
    res.json({ ok: true, tasks: tasks.length, events: events.length })
  }),
)

/* ---------- tasks: signed-in accounts add, edit and delete (visitors only view); the admin can restore from the change log ---------- */
api.post(
  '/tasks',
  requireVP,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const f = pick(req.body, TASK_FIELDS, cleanTaskField) as Partial<Task>
    if (!f.title) throw new Invalid('اكتب عنوانًا للمهمة.')
    checkParent(null, f.parentId)
    const task = store.insertTask(
      {
        title: f.title,
        kind: f.kind ?? '',
        category: f.category ?? '',
        label: f.label ?? '',
        priority: f.priority ?? null,
        urgency: f.urgency ?? null,
        expectation: f.expectation ?? '',
        effort: f.effort ?? null,
        progress: f.progress ?? 0,
        status: f.status ?? '',
        ready: !!f.ready,
        start: f.start || riyadhDay(),
        end: f.end ?? '',
        owner: f.owner ?? '',
        notes: f.notes ?? '',
        teamNotes: f.teamNotes ?? '',
        outputs: f.outputs ?? [],
        links: f.links ?? [],
        sponsor: f.sponsor ?? '',
        actualEnd: f.actualEnd ?? '',
        parentId: f.parentId ?? '',
        ccCoordinated: !!f.ccCoordinated,
        stakeholders: f.stakeholders ?? [],
        attendees: f.attendees ?? [],
        officeNotes: f.officeNotes ?? '',
        draft: false,
      },
      by,
    )
    store.audit({ entity: 'task', entityId: task.id, entityTitle: task.title, action: 'create', field: '', old: null, new: task, by })
    changed()
    res.status(201).json(task)
  }),
)

api.patch(
  '/tasks/:id',
  requireEditor,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const before = store.getTask(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم تعد هذه المهمة موجودة.' })
    const f = pick(req.body, TASK_FIELDS, cleanTaskField) as Record<string, unknown>
    const diff: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(f)) if (!same(v, before[k as keyof Task])) diff[k] = v
    const role = currentUser(req)?.role
    const all = editsAll(role)
    // a team account updates the «يحدّثها الفريق» part only, the VP's office the appointment only
    if (!all) {
      const limit = role === 'office' ? 'office' : 'team'
      const allowed: readonly string[] = limit === 'office' ? OFFICE_FIELDS : TEAM_FIELDS
      if (Object.keys(diff).some((k) => !allowed.includes(k))) return res.status(403).json({ error: ROLE_LIMITS[limit] })
    }
    // the team adds and changes the stakeholders (2 Dec 2026); confirming one is for the VP's office,
    // which aligns with them (and the VP and the admin): a new one starts unconfirmed, the others keep theirs
    if ('stakeholders' in diff && !confirms(role)) {
      const was = new Map(before.stakeholders.map((x) => [x.name, x.confirmed]))
      if ((diff.stakeholders as Stakeholder[]).some((x) => x.confirmed !== (was.get(x.name) ?? false)))
        throw new Invalid('تأكيد الجهات المعنية لمكتب النائب، فهو من ينسّق معها. يستطيع الفريق إضافة الجهات وتغييرها.')
    }
    if ('parentId' in diff) checkParent(before.id, diff.parentId)
    // a new planned date needs confirming again
    if ('end' in diff && before.confirmations.length) diff.confirmations = []
    // «بانتظار تأكيد نائب الرئيس» clears when the VP's own values are set, or the VP or the admin confirms
    if (diff.draft === false && !all && !VP_FIELDS.some((k) => k in diff)) delete diff.draft
    if (Object.keys(diff).length) {
      store.db.transaction(() => {
        store.updateRow('tasks', before.id, diff, by)
        for (const [k, v] of Object.entries(diff))
          store.audit({ entity: 'task', entityId: before.id, entityTitle: (diff.title as string) ?? before.title, action: 'update', field: k, old: before[k as keyof Task], new: v, by })
      })()
      changed()
    }
    res.json(store.getTask(before.id))
  }),
)

/*
 * The log of one item (18 Nov 2026: updates are kept, never lost): notes and directions, and since
 * 24 Nov 2026 the appointment (planned date, confirmations, attendees) and the coordination checks.
 */
api.get('/tasks/:id/history', requireEditor, (req, res) => {
  if (!store.getTask(req.params.id)) return res.status(404).json({ error: 'لم تعد هذه المهمة موجودة.' })
  res.json(store.itemHistory(req.params.id).map((e) => ({ field: e.field, old: e.old, new: e.new, by: e.by, at: e.at })))
})

/*
 * «تأكيد الموعد»: the VP's office confirms the planned date with the VP and with the stakeholder
 * (`kind`: vp / owner, 3 Dec 2026), in either order; `undo` takes one back. Without a kind (older
 * screens): the next one, or the latest. Each one goes into the item's log.
 */
api.post(
  '/tasks/:id/confirm',
  requireConfirmer,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const before = store.getTask(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم تعد هذه المهمة موجودة.' })
    const undo = !!req.body?.undo
    const asked = req.body?.kind
    if (asked != null && !(asked in CONFIRM_KINDS)) throw new Invalid('نوع تأكيد غير معروف.')
    const has = (k: ConfirmKind) => before.confirmations.some((c) => c.kind === k)
    let next: Confirmation[]
    if (undo) {
      if (!before.confirmations.length) throw new Invalid('هذا الموعد غير مؤكد بعد.')
      const kind = (asked as ConfirmKind | undefined) ?? before.confirmations[before.confirmations.length - 1].kind
      if (!has(kind)) throw new Invalid(`لم يتم «${CONFIRM_KINDS[kind].ar}» بعد.`)
      next = before.confirmations.filter((c) => c.kind !== kind)
    } else {
      if (!before.end) throw new Invalid('لا يوجد تاريخ إطلاق مخطط لتأكيده. حدّد التاريخ أولًا.')
      const kind = (asked as ConfirmKind | undefined) ?? CONFIRM_ORDER.find((k) => !has(k))
      if (!kind) throw new Invalid('أُكّد هذا الموعد مع النائب ومع صاحب المصلحة بالفعل.')
      if (has(kind)) throw new Invalid(`تم «${CONFIRM_KINDS[kind].ar}» بالفعل.`)
      next = [...before.confirmations, { kind, by, at: Date.now(), date: before.end }].sort((a, b) => CONFIRM_ORDER.indexOf(a.kind) - CONFIRM_ORDER.indexOf(b.kind))
    }
    store.db.transaction(() => {
      store.updateRow('tasks', before.id, { confirmations: next }, by)
      store.audit({ entity: 'task', entityId: before.id, entityTitle: before.title, action: 'update', field: 'confirmations', old: before.confirmations, new: next, by })
    })()
    changed()
    res.json(store.getTask(before.id))
  }),
)

/*
 * Comments (6 Dec 2026): in the VP's part («توجيهات نائب الرئيس»: the VP, his office, the admin) or the
 * team's («ملاحظات الفريق»: the team, the VP, the admin). A comment isn't edited; its writer, or the
 * admin, deletes it. Both go into the change log.
 */
api.post(
  '/tasks/:id/comments',
  requireEditor,
  writes,
  handle((req, res) => {
    const u = currentUser(req)!
    const t = store.getTask(req.params.id)
    if (!t) return res.status(404).json({ error: 'لم تعد هذه المهمة موجودة.' })
    const thread: Thread = req.body?.thread === 'vp' || req.body?.thread === 'team' ? req.body.thread : threadOfRole(u.role)
    if (!writesIn(u.role, thread))
      return res.status(403).json({ error: thread === 'vp' ? 'يكتب «توجيهات نائب الرئيس» نائب الرئيس ومكتبه.' : 'يكتب «ملاحظات الفريق» الفريق ونائب الرئيس.' })
    const body = str(req.body?.body, 2000, THREADS[thread].name)
    if (!body) throw new Invalid('اكتب التعليق أولًا.')
    const c = store.db.transaction(() => {
      const c = store.insertComment({ taskId: t.id, thread, body, by: u.name, byId: u.id, role: u.role })
      store.audit({ entity: 'comment', entityId: c.id, entityTitle: t.title, action: 'create', field: '', old: null, new: c, by: u.name })
      return c
    })()
    changed()
    res.status(201).json(c)
  }),
)

api.delete(
  '/comments/:id',
  requireEditor,
  writes,
  handle((req, res) => {
    const u = currentUser(req)!
    const c = store.getComment(req.params.id)
    if (!c) return res.status(404).json({ error: 'لم يعد هذا التعليق موجودًا.' })
    if (u.role !== 'admin' && (!c.byId || c.byId !== u.id)) return res.status(403).json({ error: 'يحذف التعليقَ كاتبُه أو المشرف فقط.' })
    store.db.transaction(() => {
      store.deleteComment(c.id)
      store.audit({ entity: 'comment', entityId: c.id, entityTitle: store.getTask(c.taskId)?.title ?? 'بند محذوف', action: 'delete', field: '', old: c, new: null, by: u.name })
    })()
    changed()
    res.status(204).end()
  }),
)

/* ---------- leave and availability (24 Nov 2026): entered by the VP's office, seen by signed-in accounts ---------- */
/** One leave or availability entry. `people`: the names allowed (null when restoring a backup). */
function cleanAvailability(body: unknown, people: Person[] | null) {
  if (!body || typeof body !== 'object') throw new Invalid('طلب غير صالح.')
  const b = body as Record<string, unknown>
  const person = str(b.person, 80, 'الشخص')
  if (!person) throw new Invalid('اختر الشخص.')
  if (people && !people.some((p) => p.name === person)) throw new Invalid(`«${person}» ليس في قائمة الحضور والإجازات. يضيفه المشرف من الإعدادات.`)
  const kind = str(b.kind, 20, 'النوع') as AvailabilityKind
  if (!(kind in AVAILABILITY_KINDS)) throw new Invalid('نوع غير معروف.')
  const from = date(b.from, 'من')
  const to = date(b.to, 'إلى') || from
  if (!from) throw new Invalid('اختر تاريخ البداية.')
  if (to < from) throw new Invalid('تاريخ النهاية قبل تاريخ البداية.')
  return { person, kind, from, to, note: str(b.note, 500, 'ملاحظة') }
}

api.get('/availability', requireEditor, (_req, res) => res.json(store.listAvailability()))

api.post(
  '/availability',
  requireConfirmer,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const a = store.insertAvailability(cleanAvailability(req.body, store.getSettings().people), by)
    store.audit({ entity: 'availability', entityId: a.id, entityTitle: a.person, action: 'create', field: '', old: null, new: a, by })
    changed()
    res.status(201).json(a)
  }),
)

api.delete(
  '/availability/:id',
  requireConfirmer,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const before = store.getAvailability(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم يعد هذا القيد موجودًا.' })
    store.db.transaction(() => {
      store.deleteAvailability(before.id)
      store.audit({ entity: 'availability', entityId: before.id, entityTitle: before.person, action: 'delete', field: '', old: before, new: null, by })
    })()
    changed()
    res.status(204).end()
  }),
)

/* drag an item to another place in the list: any signed-in account, like any other edit */
api.post(
  '/tasks/:id/move',
  requireVP,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const to = intIn(req.body?.to, 1, 100_000, 'الترتيب', false)!
    const before = store.getTask(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم تعد هذه المهمة موجودة.' })
    const moved = store.db.transaction(() => {
      const r = store.moveTask(before.id, to, by)!
      if (r[0] !== r[1]) store.audit({ entity: 'task', entityId: before.id, entityTitle: before.title, action: 'update', field: 'position', old: r[0], new: r[1], by })
      return r
    })()
    if (moved[0] !== moved[1]) changed()
    res.json({ from: moved[0], to: moved[1] })
  }),
)

api.delete(
  '/tasks/:id',
  requireVP,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const before = store.getTask(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم تعد هذه المهمة موجودة.' })
    store.db.transaction(() => {
      store.deleteRow('tasks', before.id)
      store.audit({ entity: 'task', entityId: before.id, entityTitle: before.title, action: 'delete', field: '', old: before, new: null, by })
      // its parts stay, as items of their own
      for (const part of store.listTasks().filter((t) => t.parentId === before.id)) {
        store.updateRow('tasks', part.id, { parentId: '' }, by)
        store.audit({ entity: 'task', entityId: part.id, entityTitle: part.title, action: 'update', field: 'parentId', old: before.id, new: '', by })
      }
    })()
    changed()
    res.status(204).end()
  }),
)

/* ---------- events ---------- */
api.post(
  '/events',
  requireVP,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const f = pick(req.body, EVENT_FIELDS, cleanEventField) as Partial<EventItem>
    if (!f.name) throw new Invalid('اكتب اسمًا للفعالية.')
    const ev = store.insertEvent({ name: f.name, date: f.date ?? '', type: f.type ?? 'event', notes: f.notes ?? '', draft: false }, by)
    store.audit({ entity: 'event', entityId: ev.id, entityTitle: ev.name, action: 'create', field: '', old: null, new: ev, by })
    changed()
    res.status(201).json(ev)
  }),
)

api.patch(
  '/events/:id',
  requireVP,
  writes,
  handle((req, res) => {
    const by = editor(req)
    const before = store.getEvent(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم تعد هذه الفعالية موجودة.' })
    const f = pick(req.body, EVENT_FIELDS, cleanEventField) as Record<string, unknown>
    const diff: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(f)) if (!same(v, before[k as keyof EventItem])) diff[k] = v
    // an event is confirmed by the admin, or by setting its date
    if (diff.draft === false && !editsAll(currentUser(req)?.role) && !diff.date) delete diff.draft
    if (Object.keys(diff).length) {
      store.db.transaction(() => {
        store.updateRow('events', before.id, diff, by)
        for (const [k, v] of Object.entries(diff))
          store.audit({ entity: 'event', entityId: before.id, entityTitle: (diff.name as string) ?? before.name, action: 'update', field: k, old: before[k as keyof EventItem], new: v, by })
      })()
      changed()
    }
    res.json(store.getEvent(before.id))
  }),
)

api.delete(
  '/events/:id',
  requireAdmin,
  handle((req, res) => {
    const by = editor(req)
    const before = store.getEvent(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم تعد هذه الفعالية موجودة.' })
    store.deleteRow('events', before.id)
    store.audit({ entity: 'event', entityId: before.id, entityTitle: before.name, action: 'delete', field: '', old: before, new: null, by })
    changed()
    res.status(204).end()
  }),
)

/* ---------- settings (admin) ---------- */
const cleanOptions = (v: unknown, field: string): Option[] => {
  if (!Array.isArray(v) || !v.length || v.length > 30) throw new Invalid(`${field}: قائمة غير صالحة.`)
  const seen = new Set<string>()
  return v.map((o) => {
    const id = str((o as Option)?.id, 40, field).replace(/[^\w-]/g, '')
    const name = str((o as Option)?.name, 60, field)
    if (!id || !name || seen.has(id)) throw new Invalid(`${field}: كل عنصر يحتاج اسمًا فريدًا.`)
    seen.add(id)
    return { id, name }
  })
}

/** A settings list of names (outputs, link types): at least one, no blanks, no repeats. */
const cleanNames = (v: unknown, field: string): string[] => {
  if (!Array.isArray(v) || !v.length || v.length > 40) throw new Invalid(`${field}: قائمة غير صالحة.`)
  const out = [...new Set(v.map((c) => str(c, 80, field)).filter(Boolean))]
  if (!out.length) throw new Invalid(`${field}: أضف عنصرًا واحدًا على الأقل.`)
  return out
}
/** A list of people or offices, each with its English name (the VP's office page is bilingual). */
const cleanPeople = (v: unknown, field: string): Person[] => {
  if (!Array.isArray(v) || !v.length || v.length > 60) throw new Invalid(`${field}: قائمة غير صالحة.`)
  const seen = new Set<string>()
  const out: Person[] = []
  for (const x of v) {
    const name = str((x as Person)?.name, 80, field)
    if (!name) continue
    if (seen.has(name)) throw new Invalid(`${field}: «${name}» مكرر.`)
    seen.add(name)
    out.push({ name, en: str((x as Person)?.en, 80, field) })
  }
  if (!out.length) throw new Invalid(`${field}: أضف عنصرًا واحدًا على الأقل.`)
  return out
}

api.put(
  '/settings',
  requireAdmin,
  handle((req, res) => {
    const by = editor(req)
    const body = (req.body ?? {}) as Partial<Settings>
    const before = store.getSettings()
    const next: Partial<Settings> = {}
    if ('weeklyCapacity' in body) next.weeklyCapacity = intIn(body.weeklyCapacity, 1, 1000, 'الطاقة الأسبوعية', false)!
    if ('labels' in body) next.labels = cleanOptions(body.labels, 'المستويات')
    if ('eventTypes' in body) next.eventTypes = cleanOptions(body.eventTypes, 'أنواع الفعاليات')
    if ('categories' in body) {
      if (!Array.isArray(body.categories) || body.categories.length > 40) throw new Invalid('قائمة الفئات غير صالحة.')
      next.categories = [...new Set(body.categories.map((c) => str(c, 80, 'الفئة')).filter(Boolean))]
    }
    if ('outputs' in body) next.outputs = cleanNames(body.outputs, 'قائمة المخرجات')
    if ('linkTypes' in body) next.linkTypes = cleanNames(body.linkTypes, 'أنواع الروابط')
    if ('stakeholderList' in body) next.stakeholderList = cleanPeople(body.stakeholderList, 'قائمة الجهات المعنية')
    if ('people' in body) next.people = cleanPeople(body.people, 'قائمة الحضور والإجازات')
    let any = false
    store.db.transaction(() => {
      for (const [k, v] of Object.entries(next)) {
        if (same(v, before[k as keyof Settings])) continue
        store.setSetting(k as keyof Settings, v)
        store.audit({ entity: 'settings', entityId: k, entityTitle: 'الإعدادات', action: 'update', field: k, old: before[k as keyof Settings], new: v, by })
        any = true
      }
    })()
    if (any) changed()
    res.json(store.getSettings())
  }),
)

/* ---------- restore from the change log (admin) ---------- */
api.post(
  '/audit/:id/restore',
  requireAdmin,
  handle((req, res) => {
    const by = editor(req)
    const entry = store.getAudit(Number(req.params.id))
    if (!entry) return res.status(404).json({ error: 'لم يُعثر على هذا التعديل.' })
    if (entry.field === 'user') throw new Invalid('تعديلات الحسابات لا تُسترجع من السجل. عدّل الحساب من قائمة المستخدمين.')
    if (entry.entity === 'comment') {
      // a deleted comment can come back, as it was
      if (entry.action !== 'delete') throw new Invalid('التعليقات لا تُعدَّل. يُسترجع التعليق المحذوف فقط.')
      if (store.getComment(entry.entityId)) throw new Invalid('هذا التعليق موجود بالفعل.')
      store.db.transaction(() => {
        store.insertComment(entry.old as Comment)
        store.audit({ ...entry, action: 'restore', old: entry.new, new: entry.old, by })
      })()
      changed()
      return res.json({ ok: true })
    }
    if (entry.entity === 'availability') {
      // a deleted leave entry can come back; anything else is changed on the VP's office page
      if (entry.action !== 'delete') throw new Invalid('أضِف قيود الإجازات أو احذفها من صفحة مكتب النائب.')
      if (store.getAvailability(entry.entityId)) throw new Invalid('هذا القيد موجود بالفعل.')
      const { updatedAt: _at, updatedBy: _by, ...a } = entry.old as Availability
      store.db.transaction(() => {
        store.insertAvailability(a, by)
        store.audit({ ...entry, action: 'restore', old: entry.new, new: entry.old, by })
      })()
      changed()
      return res.json({ ok: true })
    }
    store.db.transaction(() => {
      if (entry.action === 'delete') {
        if (entry.entity === 'task') {
          if (store.getTask(entry.entityId)) throw new Invalid('هذه المهمة موجودة بالفعل.')
          // the restore is the latest change, so it is recorded as the restorer's
          const { updatedAt: _at, updatedBy: _by, ...t } = entry.old as Task
          store.insertTask(t, by)
        } else if (entry.entity === 'event') {
          if (store.getEvent(entry.entityId)) throw new Invalid('هذه الفعالية موجودة بالفعل.')
          const { updatedAt: _at, updatedBy: _by, ...e } = entry.old as EventItem
          store.insertEvent(e, by)
        } else throw new Invalid('لا يمكن استرجاع هذا النوع من التعديلات.')
      } else if ((entry.action === 'update' || entry.action === 'restore') && entry.field) {
        if (entry.entity === 'settings') store.setSetting(entry.field as keyof Settings, entry.old)
        else {
          const table = entry.entity === 'task' ? 'tasks' : 'events'
          const exists = entry.entity === 'task' ? store.getTask(entry.entityId) : store.getEvent(entry.entityId)
          if (!exists) throw new Invalid('العنصر محذوف. استرجع الحذف أولًا.')
          // a place in the list: move it back, renumbering the others
          if (entry.field === 'position') store.moveTask(entry.entityId, Number(entry.old), by)
          else store.updateRow(table, entry.entityId, { [entry.field]: entry.old }, by)
        }
      } else throw new Invalid('لا يمكن استرجاع هذا النوع من التعديلات. احذف العنصر بدلًا من ذلك.')
      store.audit({ ...entry, action: 'restore', old: entry.new, new: entry.old, by })
    })()
    changed()
    res.json({ ok: true })
  }),
)

/* ---------- sign-in: personal accounts, plus the built-in admin ---------- */
// Only failed attempts count. 10 wrong passwords for one account from one address, or 30 from one
// address in all, lock that out for a quarter of an hour: one person's typos in a shared office
// don't lock out colleagues, and nobody can try many accounts.
const failures = new Map<string, { n: number; reset: number }>()
const FAIL_ACCOUNT = 10
const FAIL_ADDRESS = 30
const FAIL_WINDOW = 15 * 60_000
api.post('/login', (req, res) => {
  const now = Date.now()
  const username = typeof req.body?.username === 'string' ? req.body.username.trim().slice(0, 64) : ''
  const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : ''
  const ip = `ip:${req.ip ?? 'unknown'}`
  const pair = `${ip}|${username.toLowerCase()}`
  const count = (k: string) => {
    const f = failures.get(k)
    return f && f.reset > now ? f : undefined
  }
  const forAccount = count(pair)
  const forAddress = count(ip)
  const block = forAccount && forAccount.n >= FAIL_ACCOUNT ? forAccount : forAddress && forAddress.n >= FAIL_ADDRESS ? forAddress : undefined
  if (block) {
    res.setHeader('Retry-After', Math.ceil((block.reset - now) / 1000))
    return res.status(429).json({ error: 'محاولات دخول خاطئة كثيرة. حاول بعد ربع ساعة.' })
  }
  const wrong = () => {
    for (const k of [ip, pair]) {
      const cur = count(k)
      if (cur) cur.n++
      else failures.set(k, { n: 1, reset: now + FAIL_WINDOW })
    }
    if (failures.size > 5000) for (const [k, v] of failures) if (v.reset <= now) failures.delete(k)
    return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' })
  }
  if (!username || !password) return wrong()
  if (username.toLowerCase() === ADMIN_USERNAME) {
    if (!checkPassword(password)) return wrong()
    failures.delete(pair)
    startSession(req, res, ADMIN_USERNAME)
    return res.json({ user: { name: ADMIN_NAME, role: 'admin' } })
  }
  const u = store.findUser(username)
  if (!u || !u.active || !verifyPassword(password, u.pass)) return wrong()
  failures.delete(pair)
  store.updateUser(u.id, { lastLoginAt: Date.now() })
  startSession(req, res, u.id)
  res.json({ user: { name: u.name, role: u.role } })
})
/** Ends the session on the server too, so a copied cookie stops working. */
api.post('/logout', (req, res) => {
  endSession(req, res)
  res.json({ user: null })
})

/* ---------- accounts (admin) ---------- */
const USERNAME = /^[a-z0-9._-]{2,32}$/i
const cleanRole = (v: unknown): Role => {
  if (typeof v !== 'string' || !(v in ROLES)) throw new Invalid('صلاحية غير معروفة.')
  return v as Role
}
const cleanPassword = (v: unknown) => {
  if (typeof v !== 'string' || v.length < 8 || v.length > 200) throw new Invalid('كلمة المرور ٨ أحرف على الأقل.')
  return v
}
const RESERVED_NAMES = [ADMIN_NAME, 'مشرف', 'النظام']
const sameName = (a: string, b: string) => a.replace(/\s+/g, ' ').toLowerCase() === b.replace(/\s+/g, ' ').toLowerCase()
/** The name the change log shows: one per account, so it is always clear who changed what. */
const cleanName = (v: unknown, self?: string) => {
  const name = str(v, 60, 'الاسم').replace(/\s+/g, ' ')
  if (!name) throw new Invalid('اكتب اسمًا يظهر في سجل التعديلات.')
  if (RESERVED_NAMES.some((r) => sameName(r, name))) throw new Invalid(`الاسم «${name}» يستخدمه النظام في سجل التعديلات. اختر اسمًا آخر.`)
  if (store.listUsers().some((u) => u.id !== self && sameName(u.name, name))) throw new Invalid(`الاسم «${name}» لحساب آخر. اختر اسمًا مختلفًا حتى يتضح في السجل من عدّل ماذا.`)
  return name
}
const userLog = (by: string, action: 'create' | 'update' | 'delete', u: { id: string; name: string; username: string; role: Role }, old: unknown, next: unknown) =>
  store.audit({ entity: 'settings', entityId: u.id, entityTitle: u.name, action, field: 'user', old, new: next, by })

api.get('/users', requireAdmin, (_req, res) => res.json(store.listUsers().map(store.publicUser)))

api.post(
  '/users',
  requireAdmin,
  handle((req, res) => {
    const by = editor(req)
    const b = (req.body ?? {}) as Record<string, unknown>
    const username = str(b.username, 32, 'اسم المستخدم')
    if (!USERNAME.test(username)) throw new Invalid('اسم المستخدم من حرفين إلى ٣٢ حرفًا لاتينيًا أو رقمًا (ويمكن . _ -).')
    if (username.toLowerCase() === ADMIN_USERNAME || store.findUser(username)) throw new Invalid('اسم المستخدم هذا لحساب آخر. اختر اسمًا غيره.')
    const u = store.insertUser({ username, name: cleanName(b.name), role: cleanRole(b.role ?? 'team'), pass: hashPassword(cleanPassword(b.password)) })
    userLog(by, 'create', u, null, { username: u.username, name: u.name, role: u.role })
    res.status(201).json(store.publicUser(u))
  }),
)

api.patch(
  '/users/:id',
  requireAdmin,
  handle((req, res) => {
    // who is making the change, taken before it: a new password of one's own ends one's sessions
    const by = editor(req)
    const me = currentUser(req)?.id
    const before = store.getUser(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم يعد هذا الحساب موجودًا.' })
    const b = (req.body ?? {}) as Record<string, unknown>
    const patch: Parameters<typeof store.updateUser>[1] = {}
    if ('name' in b) patch.name = cleanName(b.name, before.id)
    if ('role' in b) patch.role = cleanRole(b.role)
    if ('active' in b) patch.active = !!b.active
    if ('password' in b) patch.pass = hashPassword(cleanPassword(b.password))
    // an admin can't lock themselves out
    if (before.id === me && ((patch.role && patch.role !== 'admin') || patch.active === false)) throw new Invalid('لا يمكنك إيقاف حسابك أو إزالة صلاحية المشرف عنه.')
    // a new password or a stopped account ends its sessions
    if (patch.pass || patch.active === false) patch.bumpVersion = true
    store.db.transaction(() => {
      store.updateUser(before.id, patch)
      if (patch.bumpVersion) store.deleteUserSessions(before.id)
    })()
    // a new password for one's own account keeps this browser signed in (the others are signed out)
    if (patch.bumpVersion && before.id === me) startSession(req, res, before.id)
    const after = store.getUser(before.id)!
    const summary = (u: typeof before) => ({ name: u.name, role: u.role, active: u.active })
    userLog(by, 'update', after, summary(before), { ...summary(after), ...(patch.pass ? { password: 'تغيّرت' } : {}) })
    res.json(store.publicUser(after))
  }),
)

api.delete(
  '/users/:id',
  requireAdmin,
  handle((req, res) => {
    const by = editor(req)
    const before = store.getUser(req.params.id)
    if (!before) return res.status(404).json({ error: 'لم يعد هذا الحساب موجودًا.' })
    if (before.id === currentUser(req)?.id) throw new Invalid('لا يمكنك حذف حسابك.')
    store.deleteUser(before.id)
    userLog(by, 'delete', before, { username: before.username, name: before.name, role: before.role }, null)
    res.status(204).end()
  }),
)

/* ---------- anything else under /api: a JSON answer, never the page ---------- */
api.use((_req, res) => res.status(404).json({ error: 'هذا الطلب غير معروف.' }))
