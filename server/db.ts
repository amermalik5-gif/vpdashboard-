import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readConfirmations, threadOfRole, type AuditEntry, type Availability, type Comment, type EventItem, type NewFields, type OutputLink, type Role, type Settings, type Stakeholder, type Task, type UserInfo } from '../src/lib/types.ts'
import { AWARD_TITLES, AWARDS_OCT31, realItems, SAMPLE_TITLES, seed } from './seed.ts'

const FILE = process.env.DATABASE_PATH ?? (process.env.NODE_ENV === 'production' ? '/data/vp.db' : './data/vp.db')
mkdirSync(dirname(FILE), { recursive: true })

export const db = new Database(FILE)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '',
    priority INTEGER, urgency INTEGER, expectation TEXT NOT NULL DEFAULT '', effort INTEGER, progress INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '', ready INTEGER NOT NULL DEFAULT 0,
    start TEXT NOT NULL DEFAULT '', "end" TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
    draft INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '',
    team_notes TEXT NOT NULL DEFAULT '', outputs TEXT NOT NULL DEFAULT '[]', links TEXT NOT NULL DEFAULT '[]', sponsor TEXT NOT NULL DEFAULT '',
    actual_end TEXT NOT NULL DEFAULT '', parent_id TEXT NOT NULL DEFAULT '',
    cc_coordinated INTEGER NOT NULL DEFAULT 0, stakeholders TEXT NOT NULL DEFAULT '[]', attendees TEXT NOT NULL DEFAULT '[]',
    confirmations TEXT NOT NULL DEFAULT '[]', office_notes TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, body TEXT NOT NULL, by TEXT NOT NULL, by_id TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL,
    thread TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS comments_task ON comments(task_id, at);
  CREATE TABLE IF NOT EXISTS availability (
    id TEXT PRIMARY KEY, person TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'leave', "from" TEXT NOT NULL, "to" TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, date TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
    draft INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL, entity_title TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL, field TEXT NOT NULL DEFAULT '', old TEXT, new TEXT, by TEXT NOT NULL, at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS audit_at ON audit(at DESC);
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'editor',
    pass TEXT NOT NULL, token_version INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, last_login_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, ver TEXT NOT NULL, expires INTEGER NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
`)

// databases from before items had a type or a status: add the columns in place
const cols = (db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map((c) => c.name)
if (!cols.includes('kind')) db.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT ''")
if (!cols.includes('status')) db.exec("ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT ''")
if (!cols.includes('position')) db.exec('ALTER TABLE tasks ADD COLUMN position INTEGER NOT NULL DEFAULT 0')
if (!cols.includes('ready')) db.exec('ALTER TABLE tasks ADD COLUMN ready INTEGER NOT NULL DEFAULT 0')
// 18 Nov 2026 meeting: team notes, the outputs the VP expects, output links, the sponsor, the actual
// launch date and «جزء من»; existing items start with them empty
for (const [c, def] of [
  ['team_notes', "TEXT NOT NULL DEFAULT ''"],
  ['outputs', "TEXT NOT NULL DEFAULT '[]'"],
  ['links', "TEXT NOT NULL DEFAULT '[]'"],
  ['sponsor', "TEXT NOT NULL DEFAULT ''"],
  ['actual_end', "TEXT NOT NULL DEFAULT ''"],
  ['parent_id', "TEXT NOT NULL DEFAULT ''"],
  // 24 Nov 2026 weekly review: coordination checks, attendees, the office's confirmations and notes
  ['cc_coordinated', 'INTEGER NOT NULL DEFAULT 0'],
  ['stakeholders', "TEXT NOT NULL DEFAULT '[]'"],
  ['attendees', "TEXT NOT NULL DEFAULT '[]'"],
  ['confirmations', "TEXT NOT NULL DEFAULT '[]'"],
  ['office_notes', "TEXT NOT NULL DEFAULT ''"],
])
  if (!cols.includes(c)) db.exec(`ALTER TABLE tasks ADD COLUMN ${c} ${def}`)

// 6 Dec 2026, later: comments sit in the VP's part or the team's part ('' = by the writer's level)
if (!(db.prepare('PRAGMA table_info(comments)').all() as { name: string }[]).some((c) => c.name === 'thread'))
  db.exec("ALTER TABLE comments ADD COLUMN thread TEXT NOT NULL DEFAULT ''")

type Row = Record<string, unknown>
/** A JSON list column (outputs, links); anything unreadable counts as empty. */
const list = <T,>(v: unknown): T[] => {
  try {
    const x = JSON.parse(String(v ?? '[]'))
    return Array.isArray(x) ? x : []
  } catch {
    return []
  }
}

const toTask = (r: Row): Task => ({
  id: r.id as string,
  title: r.title as string,
  kind: (r.kind ?? '') as Task['kind'],
  category: r.category as string,
  label: r.label as string,
  priority: r.priority as number | null,
  urgency: r.urgency as number | null,
  expectation: r.expectation as Task['expectation'],
  effort: r.effort as number | null,
  progress: r.progress as number,
  status: (r.status ?? '') as Task['status'],
  ready: !!r.ready,
  start: r.start as string,
  end: r.end as string,
  owner: r.owner as string,
  notes: r.notes as string,
  teamNotes: (r.team_notes ?? '') as string,
  outputs: list<string>(r.outputs),
  // links from before 24 Nov 2026 have no type and count as drafts
  links: list<Partial<OutputLink>>(r.links).map((l) => ({ name: l.name ?? '', url: l.url ?? '', type: l.type ?? '', final: !!l.final })),
  sponsor: (r.sponsor ?? '') as string,
  actualEnd: (r.actual_end ?? '') as string,
  parentId: (r.parent_id ?? '') as string,
  ccCoordinated: !!r.cc_coordinated,
  stakeholders: list<Stakeholder>(r.stakeholders).map((x) => ({ name: x.name ?? '', confirmed: !!x.confirmed })),
  attendees: list<string>(r.attendees),
  confirmations: readConfirmations(list(r.confirmations)),
  officeNotes: (r.office_notes ?? '') as string,
  draft: !!r.draft,
  position: r.position as number,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
  updatedBy: r.updated_by as string,
})

const toEvent = (r: Row): EventItem => ({
  id: r.id as string,
  name: r.name as string,
  date: r.date as string,
  type: r.type as string,
  notes: r.notes as string,
  draft: !!r.draft,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
  updatedBy: r.updated_by as string,
})

const parse = (v: unknown) => (v == null ? null : JSON.parse(v as string))
const toAudit = (r: Row): AuditEntry => ({
  id: r.id as number,
  entity: r.entity as AuditEntry['entity'],
  entityId: r.entity_id as string,
  entityTitle: r.entity_title as string,
  action: r.action as AuditEntry['action'],
  field: r.field as string,
  old: parse(r.old),
  new: parse(r.new),
  by: r.by as string,
  at: r.at as number,
})

/* ---------- tasks ---------- */
const COLS: Record<string, string> = { end: '"end"', teamNotes: 'team_notes', actualEnd: 'actual_end', parentId: 'parent_id', ccCoordinated: 'cc_coordinated', officeNotes: 'office_notes' }
const col = (k: string) => COLS[k] ?? k
const sqlValue = (v: unknown) => (typeof v === 'boolean' ? Number(v) : Array.isArray(v) ? JSON.stringify(v) : v)

/** In list order: by position (the item's number), then by when it was added. */
export const listTasks = (): Task[] => (db.prepare('SELECT * FROM tasks ORDER BY position, created_at, id').all() as Row[]).map(toTask)
export const getTask = (id: string): Task | undefined => {
  const r = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined
  return r && toTask(r)
}

export function insertTask(
  t: Omit<Task, 'id' | 'createdAt' | 'updatedAt' | 'updatedBy' | 'kind' | 'status' | 'ready' | 'position' | NewFields> &
    Partial<Pick<Task, NewFields>> & {
    kind?: Task['kind']
    status?: Task['status']
    ready?: boolean
    position?: number
    id?: string
    createdAt?: number
    updatedAt?: number
    updatedBy?: string
  },
  by: string,
): Task {
  const now = Date.now()
  const id = t.id ?? randomUUID()
  // a new item goes to the end of the list
  const position = t.position ?? (db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM tasks').get() as { p: number }).p
  db.prepare(
    `INSERT INTO tasks (id,title,kind,category,label,priority,urgency,expectation,effort,progress,status,ready,start,"end",owner,notes,team_notes,outputs,links,sponsor,actual_end,parent_id,cc_coordinated,stakeholders,attendees,confirmations,office_notes,draft,position,created_at,updated_at,updated_by)
     VALUES (@id,@title,@kind,@category,@label,@priority,@urgency,@expectation,@effort,@progress,@status,@ready,@start,@end,@owner,@notes,@team_notes,@outputs,@links,@sponsor,@actual_end,@parent_id,@cc_coordinated,@stakeholders,@attendees,@confirmations,@office_notes,@draft,@position,@created_at,@updated_at,@updated_by)`,
  ).run({
    id,
    title: t.title,
    kind: t.kind ?? '',
    category: t.category,
    label: t.label,
    priority: t.priority,
    urgency: t.urgency,
    expectation: t.expectation,
    effort: t.effort,
    progress: t.progress,
    status: t.status ?? '',
    ready: Number(!!t.ready),
    start: t.start,
    end: t.end,
    owner: t.owner,
    notes: t.notes,
    team_notes: t.teamNotes ?? '',
    outputs: JSON.stringify(t.outputs ?? []),
    links: JSON.stringify(t.links ?? []),
    sponsor: t.sponsor ?? '',
    actual_end: t.actualEnd ?? '',
    parent_id: t.parentId ?? '',
    cc_coordinated: Number(!!t.ccCoordinated),
    stakeholders: JSON.stringify(t.stakeholders ?? []),
    attendees: JSON.stringify(t.attendees ?? []),
    confirmations: JSON.stringify(t.confirmations ?? []),
    office_notes: t.officeNotes ?? '',
    draft: Number(t.draft),
    position,
    created_at: t.createdAt ?? now,
    updated_at: t.updatedAt ?? now,
    updated_by: t.updatedBy ?? by,
  })
  return getTask(id)!
}

export function updateRow(table: 'tasks' | 'events', id: string, patch: Record<string, unknown>, by: string) {
  const keys = Object.keys(patch)
  if (!keys.length) return
  const set = keys.map((k) => `${col(k)} = @${k}`).join(', ')
  const params: Record<string, unknown> = { id, updated_at: Date.now(), updated_by: by }
  for (const k of keys) params[k] = sqlValue(patch[k])
  db.prepare(`UPDATE ${table} SET ${set}, updated_at = @updated_at, updated_by = @updated_by WHERE id = @id`).run(params)
}

export const deleteRow = (table: 'tasks' | 'events', id: string) => db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id)

/**
 * Move an item to number `to` (1-based) and renumber the whole list 1, 2, 3… so the
 * numbers never repeat or skip. Returns the item's number before and after, or null if it is gone.
 */
export function moveTask(id: string, to: number, by: string): [number, number] | null {
  const order = listTasks()
  const from = order.findIndex((t) => t.id === id)
  if (from < 0) return null
  const [t] = order.splice(from, 1)
  const at = Math.min(order.length, Math.max(0, Math.round(to) - 1))
  order.splice(at, 0, t)
  const set = db.prepare('UPDATE tasks SET position = ? WHERE id = ?')
  order.forEach((x, i) => x.position !== i + 1 && set.run(i + 1, x.id))
  if (from !== at) db.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').run(Date.now(), by, id)
  return [from + 1, at + 1]
}

/* ---------- events ---------- */
export const listEvents = (): EventItem[] => (db.prepare('SELECT * FROM events ORDER BY created_at').all() as Row[]).map(toEvent)
export const getEvent = (id: string): EventItem | undefined => {
  const r = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as Row | undefined
  return r && toEvent(r)
}
export function insertEvent(e: Omit<EventItem, 'id' | 'createdAt' | 'updatedAt' | 'updatedBy'> & { id?: string; createdAt?: number }, by: string): EventItem {
  const now = Date.now()
  const id = e.id ?? randomUUID()
  db.prepare(
    `INSERT INTO events (id,name,date,type,notes,draft,created_at,updated_at,updated_by) VALUES (@id,@name,@date,@type,@notes,@draft,@created_at,@updated_at,@updated_by)`,
  ).run({ ...e, id, draft: Number(e.draft), created_at: e.createdAt ?? now, updated_at: now, updated_by: by })
  return getEvent(id)!
}

/* ---------- comments (6 Dec 2026) ---------- */
const toComment = (r: Row): Comment => ({
  id: r.id as string,
  taskId: r.task_id as string,
  thread: r.thread === 'vp' || r.thread === 'team' ? r.thread : threadOfRole((r.role ?? '') as Comment['role']),
  body: r.body as string,
  by: r.by as string,
  byId: r.by_id as string,
  role: (r.role ?? '') as Comment['role'],
  at: r.at as number,
})
export const listComments = (): Comment[] => (db.prepare('SELECT * FROM comments ORDER BY at, id').all() as Row[]).map(toComment)
export const getComment = (id: string): Comment | undefined => {
  const r = db.prepare('SELECT * FROM comments WHERE id = ?').get(id) as Row | undefined
  return r && toComment(r)
}
export function insertComment(c: Omit<Comment, 'id' | 'at'> & { id?: string; at?: number }): Comment {
  const id = c.id ?? randomUUID()
  db.prepare('INSERT INTO comments (id, task_id, thread, body, by, by_id, role, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, c.taskId, c.thread, c.body, c.by, c.byId, c.role, c.at ?? Date.now())
  return getComment(id)!
}
export const deleteComment = (id: string) => db.prepare('DELETE FROM comments WHERE id = ?').run(id)
export const deleteAllComments = () => db.prepare('DELETE FROM comments').run()

/**
 * The note boxes of an item become its first comments: the VP's directions, the team's notes and
 * the VP office's note, each written by whoever last saved it and when (from the change log).
 */
export function notesToComments(t: Task) {
  const BOXES = [
    ['notes', 'vp', 'vp'],
    ['teamNotes', 'team', 'team'],
    ['officeNotes', 'office', 'vp'],
  ] as const
  const last = db.prepare("SELECT by, at FROM audit WHERE entity = 'task' AND entity_id = ? AND field = ? ORDER BY id DESC LIMIT 1")
  const out: Omit<Comment, 'id'>[] = []
  for (const [field, role, thread] of BOXES) {
    const body = String(t[field] ?? '').trim()
    if (!body) continue
    const who = last.get(t.id, field) as { by: string; at: number } | undefined
    out.push({ taskId: t.id, thread, body, by: who?.by ?? t.updatedBy, byId: '', role, at: who?.at ?? t.updatedAt })
  }
  for (const c of out.sort((a, b) => a.at - b.at)) insertComment(c)
}

/* ---------- leave and availability (24 Nov 2026) ---------- */
const toAvailability = (r: Row): Availability => ({
  id: r.id as string,
  person: r.person as string,
  kind: r.kind as Availability['kind'],
  from: r.from as string,
  to: r.to as string,
  note: r.note as string,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
  updatedBy: r.updated_by as string,
})
export const listAvailability = (): Availability[] => (db.prepare('SELECT * FROM availability ORDER BY "from", "to", created_at').all() as Row[]).map(toAvailability)
export const getAvailability = (id: string): Availability | undefined => {
  const r = db.prepare('SELECT * FROM availability WHERE id = ?').get(id) as Row | undefined
  return r && toAvailability(r)
}
export function insertAvailability(a: Omit<Availability, 'id' | 'createdAt' | 'updatedAt' | 'updatedBy'> & { id?: string; createdAt?: number; updatedAt?: number; updatedBy?: string }, by: string): Availability {
  const now = Date.now()
  const id = a.id ?? randomUUID()
  db.prepare('INSERT INTO availability (id, person, kind, "from", "to", note, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id,
    a.person,
    a.kind,
    a.from,
    a.to,
    a.note,
    a.createdAt ?? now,
    a.updatedAt ?? now,
    a.updatedBy ?? by,
  )
  return getAvailability(id)!
}
export const deleteAvailability = (id: string) => db.prepare('DELETE FROM availability WHERE id = ?').run(id)

/* ---------- settings ---------- */
export const DEFAULT_SETTINGS: Settings = {
  weeklyCapacity: 8,
  labels: [
    { id: 'ceo', name: 'الرئيس التنفيذي' },
    { id: 'evp', name: 'نائب الرئيس التنفيذي' },
    { id: 'vp', name: 'نائب الرئيس' },
    { id: 'internal', name: 'داخلي' },
    { id: 'other', name: 'أخرى' },
  ],
  categories: [
    'تصميم العروض',
    'ترجمة العروض',
    'التصميم الجرافيكي',
    'كتابة المحتوى',
    'إدارة الفعاليات وتنسيق الاجتماعات',
    'فيديو',
    'فيديو موشن جرافيك',
    'الإعلانات',
    'أخرى',
  ],
  // «المخرج النهائي المطلوب» (18 Nov 2026); the admin can change the list. «عرض حي» (24 Nov 2026):
  // shown to the President from the live system, with no video or slides
  outputs: ['فيديو', 'عرض تقديمي', 'عرض حي', 'خبر', 'مقال', 'حملة بريد إلكتروني', 'حفل أو فعالية حضورية', 'فعالية عن بُعد (Webex)', 'أخرى'],
  // the types of «روابط المخرجات» (24 Nov 2026)
  linkTypes: ['فيديو', 'عرض تقديمي', 'خبر/إعلان', 'أجندة الزيارة', 'خطة الزيارة', 'سيناريو', 'صور', 'رابط النظام', 'أخرى'],
  // «الجهات المعنية»: a first list, to be completed from Abu Rayan's checklist (one entry per EVP office)
  stakeholderList: [
    { name: 'مكتب الرئيس', en: "President's office" },
    { name: 'الاتصال المؤسسي', en: 'Corporate Communication' },
    { name: 'مكاتب نواب الرئيس التنفيذي', en: 'EVP offices' },
    { name: 'القطاع الأوسط', en: 'Central Sector' },
    { name: 'إدارة الأصول', en: 'Asset Management' },
  ],
  // who attends, and whose leave the VP's office enters: by title, never by name (2 Dec 2026), the
  // same three titles as the board's levels
  people: [
    { name: 'الرئيس التنفيذي', en: 'The President (CEO)' },
    { name: 'نائب الرئيس التنفيذي', en: 'The EVP' },
    { name: 'نائب الرئيس', en: 'The VP' },
  ],
  eventTypes: [
    { id: 'award', name: 'جائزة' },
    { id: 'certification', name: 'شهادة' },
    { id: 'event', name: 'فعالية' },
    { id: 'board', name: 'مجلس الإدارة' },
    { id: 'deadline', name: 'موعد نهائي' },
  ],
}

export function getSettings(): Settings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
  const s: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  for (const r of rows) s[r.key] = JSON.parse(r.value)
  return s as unknown as Settings
}
export const setSetting = (key: keyof Settings, value: unknown) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))

/* ---------- audit ---------- */
export function audit(e: Omit<AuditEntry, 'id' | 'at'>) {
  db.prepare('INSERT INTO audit (entity,entity_id,entity_title,action,field,old,new,by,at) VALUES (?,?,?,?,?,?,?,?,?)').run(
    e.entity,
    e.entityId,
    e.entityTitle,
    e.action,
    e.field,
    e.old === undefined ? null : JSON.stringify(e.old),
    e.new === undefined ? null : JSON.stringify(e.new),
    e.by,
    Date.now(),
  )
}
export const listAudit = (limit: number): AuditEntry[] =>
  (db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit) as Row[]).map(toAudit)
export const allAudit = (): AuditEntry[] => (db.prepare('SELECT * FROM audit ORDER BY id').all() as Row[]).map(toAudit)
/**
 * The log of one item, newest first: its notes and directions (kept, never just overwritten), and
 * since 24 Nov 2026 its appointment (dates, confirmations, attendees) and coordination checks.
 */
export const HISTORY_FIELDS = ['notes', 'teamNotes', 'officeNotes', 'end', 'actualEnd', 'confirmations', 'attendees', 'ccCoordinated', 'stakeholders'] as const
export const itemHistory = (taskId: string): AuditEntry[] =>
  (
    db
      .prepare(`SELECT * FROM audit WHERE entity = 'task' AND entity_id = ? AND field IN (${HISTORY_FIELDS.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 100`)
      .all(taskId, ...HISTORY_FIELDS) as Row[]
  ).map(toAudit)
export const getAudit = (id: number): AuditEntry | undefined => {
  const r = db.prepare('SELECT * FROM audit WHERE id = ?').get(id) as Row | undefined
  return r && toAudit(r)
}

/* first run: the VP's list of tasks and events */
const empty = (db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n === 0 && (db.prepare('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n === 0
if (empty) db.transaction(() => seed(insertTask))()

/* one-time migrations, recorded in settings.migrations so each runs once */
const done = new Set<string>(JSON.parse((db.prepare("SELECT value FROM settings WHERE key = 'migrations'").get() as { value: string } | undefined)?.value ?? '[]'))
const migrate = (id: string, fn: () => void) => {
  if (done.has(id)) return
  db.transaction(() => {
    fn()
    done.add(id)
    db.prepare("INSERT INTO settings (key, value) VALUES ('migrations', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify([...done]))
  })()
}

// categories became the team's services list (drop-down in the task form)
migrate('services-categories', () => {
  const OLD = ['فعالية', 'جائزة', 'شهادة', 'برنامج', 'محتوى', 'مبادرة', 'بند مجلس الإدارة']
  const row = db.prepare("SELECT value FROM settings WHERE key = 'categories'").get() as { value: string } | undefined
  if (row && JSON.stringify(JSON.parse(row.value)) === JSON.stringify(OLD)) db.prepare("DELETE FROM settings WHERE key = 'categories'").run()
  const byTitle: Record<string, string> = { 'فيلم توعوي': 'فيديو', 'الإعلانات والأخبار': 'الإعلانات' }
  const byCategory: Record<string, string> = { فعالية: 'إدارة الفعاليات وتنسيق الاجتماعات', محتوى: 'كتابة المحتوى' }
  for (const t of listTasks()) {
    if (!OLD.includes(t.category)) continue
    const next = byTitle[t.title] ?? byCategory[t.category] ?? 'أخرى'
    db.prepare('UPDATE tasks SET category = ? WHERE id = ?').run(next, t.id)
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'update', field: 'category', old: t.category, new: next, by: 'النظام' })
  }
})

// events and tasks became one list of items with a type (فعالية / إطلاق / أخرى)
migrate('merge-events-into-items', () => {
  for (const e of listEvents()) {
    const t = insertTask(
      { title: e.name, kind: 'event', category: '', label: '', priority: null, urgency: null, expectation: '', effort: null, progress: 0, start: '', end: e.date, owner: '', notes: e.notes, draft: e.draft, createdAt: e.createdAt },
      'النظام',
    )
    db.prepare('DELETE FROM events WHERE id = ?').run(e.id)
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'create', field: '', old: null, new: t, by: 'النظام' })
  }
})

// the VP's real list (30 Oct 2026) replaces the sample rows from the first version
if (!done.has('real-items-2026-10-30') && !empty) {
  // a copy of the database before anything is removed (VACUUM cannot run inside a transaction)
  mkdirSync(join(dirname(FILE), 'backups'), { recursive: true })
  db.prepare('VACUUM INTO ?').run(join(dirname(FILE), 'backups', `before-real-items-${Date.now()}.db`))
}
migrate('real-items-2026-10-30', () => {
  if (empty) return // a fresh database was seeded with the real list already
  for (const t of listTasks()) {
    if (!SAMPLE_TITLES.includes(t.title)) continue
    db.prepare('DELETE FROM tasks WHERE id = ?').run(t.id)
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'delete', field: '', old: t, new: null, by: 'النظام' })
  }
  const have = new Set(listTasks().map((t) => t.title))
  const base = Date.now()
  for (const [i, item] of realItems().entries()) {
    if (have.has(item.title)) continue
    const t = insertTask({ ...item, createdAt: base + i }, 'النظام')
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'create', field: '', old: null, new: t, by: 'النظام' })
  }
})

// items are numbered in the order they were added; the real list went in within one
// millisecond, so put it back in the VP's order (1–12, then the others)
migrate('number-real-items', () => {
  const titles = realItems().map((t) => t.title)
  const rows = listTasks().filter((t) => titles.includes(t.title))
  if (!rows.length) return
  const base = Math.min(...rows.map((t) => t.createdAt))
  for (const t of rows) db.prepare('UPDATE tasks SET created_at = ? WHERE id = ?').run(base + titles.indexOf(t.title), t.id)
})

// 31 Oct 2026 review: the missing awards are added, and every award sits at the president's level
migrate('awards-oct31', () => {
  if (empty) return // a fresh database was seeded with them already
  const have = new Set(listTasks().map((t) => t.title))
  const base = Date.now()
  for (const [i, title] of AWARDS_OCT31.entries()) {
    if (have.has(title)) continue
    const t = insertTask(
      { title, kind: 'event', category: '', label: 'ceo', priority: null, urgency: null, expectation: '', effort: null, progress: 0, start: '', end: '', owner: '', notes: '', draft: false, createdAt: base + i },
      'النظام',
    )
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'create', field: '', old: null, new: t, by: 'النظام' })
  }
  for (const t of listTasks()) {
    if (!AWARD_TITLES.includes(t.title) || t.label) continue
    db.prepare("UPDATE tasks SET label = 'ceo' WHERE id = ?").run(t.id)
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'update', field: 'label', old: t.label, new: 'ceo', by: 'النظام' })
  }
})

// 24 Nov 2026: «عرض حي» joins the outputs list the admin saved (the default list already has it)
migrate('outputs-live-demo', () => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'outputs'").get() as { value: string } | undefined
  if (!row) return
  const old = JSON.parse(row.value) as string[]
  if (old.includes('عرض حي')) return
  const at = old.indexOf('عرض تقديمي')
  const next = at >= 0 ? [...old.slice(0, at + 1), 'عرض حي', ...old.slice(at + 1)] : [...old, 'عرض حي']
  setSetting('outputs', next)
  audit({ entity: 'settings', entityId: 'outputs', entityTitle: 'الإعدادات', action: 'update', field: 'outputs', old, new: next, by: 'النظام' })
})

// 2 Dec 2026: the people on the attendees and leave list carry their titles (Abu Abdulmohsen is the VP,
// Al-Mandeel an EVP), and «نواب الرئيس التنفيذي» becomes the other EVPs. Renamed wherever the old
// names were used: the admin's saved list, the items' attendees and the leave entries.
migrate('people-titles', () => {
  const RENAME: Record<string, { name: string; en: string; oldEn: string }> = {
    'أبو عبدالمحسن': { name: 'أبو عبدالمحسن (نائب الرئيس)', en: 'Abu Abdulmohsen (VP)', oldEn: 'Abu Abdulmohsen (VP)' },
    المنديل: { name: 'المنديل (نائب الرئيس التنفيذي)', en: 'Al-Mandeel (EVP)', oldEn: 'Al-Mandeel (EVP)' },
    'نواب الرئيس التنفيذي': { name: 'نواب الرئيس التنفيذي الآخرون', en: 'The other EVPs', oldEn: 'The EVPs (deputies)' },
  }
  const to = (n: string) => RENAME[n]?.name ?? n
  const row = db.prepare("SELECT value FROM settings WHERE key = 'people'").get() as { value: string } | undefined
  if (row) {
    const old = JSON.parse(row.value) as { name: string; en: string }[]
    // an English name the admin changed is kept
    const next = old.map((p) => (RENAME[p.name] ? { name: RENAME[p.name].name, en: p.en === RENAME[p.name].oldEn ? RENAME[p.name].en : p.en } : p))
    if (JSON.stringify(next) !== row.value) {
      setSetting('people', next)
      audit({ entity: 'settings', entityId: 'people', entityTitle: 'الإعدادات', action: 'update', field: 'people', old, new: next, by: 'النظام' })
    }
  }
  for (const t of listTasks()) {
    if (!t.attendees.some((a) => a in RENAME)) continue
    const next = t.attendees.map(to)
    db.prepare('UPDATE tasks SET attendees = ? WHERE id = ?').run(JSON.stringify(next), t.id)
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'update', field: 'attendees', old: t.attendees, new: next, by: 'النظام' })
  }
  for (const a of listAvailability()) if (a.person in RENAME) db.prepare('UPDATE availability SET person = ? WHERE id = ?').run(to(a.person), a.id)
})

// 2 Dec 2026, later: titles only, no names, and no «other EVPs». The two titled names are renamed
// wherever they were used; «نواب الرئيس التنفيذي الآخرون» leaves the saved list, and any item or
// leave entry that already used it keeps it as it was.
migrate('people-by-title', () => {
  const RENAME: Record<string, { name: string; en: string; oldEn: string }> = {
    'المنديل (نائب الرئيس التنفيذي)': { name: 'نائب الرئيس التنفيذي', en: 'The EVP', oldEn: 'Al-Mandeel (EVP)' },
    'أبو عبدالمحسن (نائب الرئيس)': { name: 'نائب الرئيس', en: 'The VP', oldEn: 'Abu Abdulmohsen (VP)' },
  }
  const DROP = 'نواب الرئيس التنفيذي الآخرون'
  const to = (n: string) => RENAME[n]?.name ?? n
  const row = db.prepare("SELECT value FROM settings WHERE key = 'people'").get() as { value: string } | undefined
  if (row) {
    const old = JSON.parse(row.value) as { name: string; en: string }[]
    const next = old
      .filter((p) => p.name !== DROP)
      .map((p) => (RENAME[p.name] ? { name: RENAME[p.name].name, en: p.en === RENAME[p.name].oldEn ? RENAME[p.name].en : p.en } : p))
    if (next.length && JSON.stringify(next) !== row.value) {
      setSetting('people', next)
      audit({ entity: 'settings', entityId: 'people', entityTitle: 'الإعدادات', action: 'update', field: 'people', old, new: next, by: 'النظام' })
    }
  }
  for (const t of listTasks()) {
    if (!t.attendees.some((a) => a in RENAME)) continue
    const next = t.attendees.map(to)
    db.prepare('UPDATE tasks SET attendees = ? WHERE id = ?').run(JSON.stringify(next), t.id)
    audit({ entity: 'task', entityId: t.id, entityTitle: t.title, action: 'update', field: 'attendees', old: t.attendees, new: next, by: 'النظام' })
  }
  for (const a of listAvailability()) if (a.person in RENAME) db.prepare('UPDATE availability SET person = ? WHERE id = ?').run(to(a.person), a.id)
})

// 6 Dec 2026: comments replace the note boxes; what each box holds now becomes the item's first comments
migrate('comments-from-notes', () => {
  for (const t of listTasks()) notesToComments(t)
})

// items get a place in the list that can be changed by dragging; start from the order they were added
migrate('item-positions', () => {
  const rows = db.prepare('SELECT id FROM tasks ORDER BY created_at, id').all() as { id: string }[]
  const set = db.prepare('UPDATE tasks SET position = ? WHERE id = ?')
  rows.forEach((r, i) => set.run(i + 1, r.id))
})

/* ---------- users (personal accounts; the password hash and session version stay here) ---------- */
export interface UserRow extends UserInfo {
  pass: string
  tokenVersion: number
}
const toUser = (r: Row): UserRow => ({
  id: r.id as string,
  username: r.username as string,
  name: r.name as string,
  role: r.role as Role,
  active: !!r.active,
  createdAt: r.created_at as number,
  lastLoginAt: (r.last_login_at as number | null) ?? null,
  pass: r.pass as string,
  tokenVersion: r.token_version as number,
})
/** Without the password hash, for the admin's list. */
export const publicUser = (u: UserRow): UserInfo => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: u.active, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt })
export const listUsers = (): UserRow[] => (db.prepare('SELECT * FROM users ORDER BY created_at').all() as Row[]).map(toUser)
export const getUser = (id: string): UserRow | undefined => {
  const r = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined
  return r && toUser(r)
}
export const findUser = (username: string): UserRow | undefined => {
  const r = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as Row | undefined
  return r && toUser(r)
}
export function insertUser(u: { username: string; name: string; role: Role; pass: string }): UserRow {
  const id = randomUUID()
  db.prepare('INSERT INTO users (id, username, name, role, pass, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, u.username, u.name, u.role, u.pass, Date.now())
  return getUser(id)!
}
/** A new password or a disabled account bumps the version, which ends the account's sessions. */
export function updateUser(id: string, patch: { name?: string; role?: Role; active?: boolean; pass?: string; bumpVersion?: boolean; lastLoginAt?: number }) {
  const sets: string[] = []
  const params: unknown[] = []
  const set = (sql: string, v: unknown) => {
    sets.push(sql)
    params.push(v)
  }
  if (patch.name !== undefined) set('name = ?', patch.name)
  if (patch.role !== undefined) set('role = ?', patch.role)
  if (patch.active !== undefined) set('active = ?', Number(patch.active))
  if (patch.pass !== undefined) set('pass = ?', patch.pass)
  if (patch.lastLoginAt !== undefined) set('last_login_at = ?', patch.lastLoginAt)
  if (patch.bumpVersion) sets.push('token_version = token_version + 1')
  if (sets.length) db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params, id)
}
export const deleteUser = (id: string) => {
  db.prepare('DELETE FROM users WHERE id = ?').run(id)
  deleteUserSessions(id)
}

/* ---------- sessions (the id is stored hashed; see server/auth.ts) ---------- */
export const createSession = (id: string, userId: string, ver: string, expires: number) =>
  db.prepare('INSERT INTO sessions (id, user_id, ver, expires, created_at) VALUES (?, ?, ?, ?, ?)').run(id, userId, ver, expires, Date.now())
export const getSession = (id: string) => db.prepare('SELECT user_id AS userId, ver, expires FROM sessions WHERE id = ?').get(id) as { userId: string; ver: string; expires: number } | undefined
export const deleteSession = (id: string) => db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
export const deleteUserSessions = (userId: string) => db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
export const pruneSessions = () => db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())

// three levels (5 Nov 2026): the accounts made so far could edit everything, so they become the VP level
migrate('roles-vp-team', () => {
  db.prepare("UPDATE users SET role = 'vp' WHERE role = 'editor'").run()
})

export const DB_FILE = FILE
