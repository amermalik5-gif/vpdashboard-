/** Shared between the server (server/*) and the app. */

export type Expectation = '1w' | '2w' | '1m' | '2m' | 'q' | '6m'

export type ItemKind = '' | 'event' | 'launch' | 'news' | 'announce-internal' | 'announce-site' | 'other'

/** The item's one classification (the VP's list, 31 Oct 2026); «أخرى» for videos, designs… */
export const ITEM_KINDS: Record<Exclude<ItemKind, ''>, string> = {
  event: 'فعالية',
  launch: 'إطلاق',
  news: 'خبر',
  'announce-internal': 'إعلان داخلي',
  'announce-site': 'إعلان على الموقع',
  other: 'أخرى',
}

/** Where the item stands, set by the team ('' = worked out from the progress). */
export type TaskStatus = '' | 'not-started' | 'on-track' | 'at-risk' | 'late' | 'done' | 'on-hold' | 'cancelled'
export const TASK_STATUSES: Record<Exclude<TaskStatus, ''>, string> = {
  'not-started': 'لم تبدأ',
  'on-track': 'على المسار',
  'at-risk': 'متأخرة قليلًا',
  late: 'متأخرة',
  done: 'مكتملة',
  // stopped on someone's direction (18 Nov 2026): never turns red, not counted as open
  'on-hold': 'متوقفة',
  // dropped for good (24 Nov 2026): grey, not open, hidden from the list by default
  cancelled: 'ملغاة',
}

/**
 * A link to something the team delivered (a video, a presentation, an agenda, a Drive folder).
 * 24 Nov 2026: each link has a type and is a draft until it is final (approved).
 */
export interface OutputLink {
  /** optional short label, e.g. «فيديو الإطلاق v2» */
  name: string
  url: string
  /** «النوع», from Settings.linkTypes ('' = not set, links added before 24 Nov 2026) */
  type: string
  /** «نهائي / معتمد»; false = «مسودة» */
  final: boolean
}

/**
 * «الجهات المعنية»: added and changed by anyone who edits the item (2 Dec 2026: the team too);
 * each one is confirmed by the VP's office, which aligns with it.
 */
export interface Stakeholder {
  name: string
  confirmed: boolean
}

/**
 * «تأكيد الموعد» (3 Dec 2026): the VP's office confirms the planned date with the VP and with the
 * stakeholder («صاحب المصلحة»), each once, in either order.
 */
export type ConfirmKind = 'vp' | 'owner'
export const CONFIRM_KINDS: Record<ConfirmKind, { ar: string; en: string }> = {
  vp: { ar: 'التأكيد مع النائب', en: 'Confirm with the VP' },
  owner: { ar: 'التأكيد مع صاحب المصلحة', en: 'Confirm with the business owner' },
}
export const CONFIRM_ORDER: ConfirmKind[] = ['vp', 'owner']
export interface Confirmation {
  kind: ConfirmKind
  by: string
  at: number
  /** the planned date that was confirmed */
  date: string
}
/** What changed between two lists of confirmations: the ones added and the ones taken back. */
export function confirmChange(old: unknown, next: unknown) {
  const was = readConfirmations(old)
  const now = readConfirmations(next)
  return { added: now.filter((c) => !was.some((x) => x.kind === c.kind)), removed: was.filter((x) => !now.some((c) => c.kind === x.kind)) }
}

/**
 * Confirmations as saved, also in the change log: those from before 3 Dec 2026 have no kind, and the
 * first and second confirmations then become the VP's and the stakeholder's. One per kind.
 */
export function readConfirmations(v: unknown): Confirmation[] {
  if (!Array.isArray(v)) return []
  const out: Confirmation[] = []
  v.forEach((c: Partial<Confirmation>, i) => {
    const kind: ConfirmKind = c?.kind === 'vp' || c?.kind === 'owner' ? c.kind : CONFIRM_ORDER[i] ?? 'owner'
    if (!out.some((x) => x.kind === kind)) out.push({ kind, by: String(c?.by ?? ''), at: Number(c?.at) || 0, date: String(c?.date ?? '') })
  })
  return out
}

/** A person on the lists of attendees and of leave (the President, the deputies…), in Arabic and English. */
export interface Person {
  name: string
  en: string
}

export type AvailabilityKind = 'leave' | 'busy' | 'available'
export const AVAILABILITY_KINDS: Record<AvailabilityKind, { ar: string; en: string }> = {
  leave: { ar: 'إجازة', en: 'Leave' },
  busy: { ar: 'غير متاح (ارتباط أو سفر)', en: 'Unavailable (commitment or travel)' },
  available: { ar: 'متاح', en: 'Available' },
}

/** A leave or an availability of one person (24 Nov 2026), entered by the VP's office. */
export interface Availability {
  id: string
  /** a name from Settings.people */
  person: string
  kind: AvailabilityKind
  from: string
  to: string
  note: string
  createdAt: number
  updatedAt: number
  updatedBy: string
}

export interface Task {
  id: string
  title: string
  kind: ItemKind
  category: string
  /** id of an entry in Settings.labels (ceo, evp, vp, internal, other…) */
  label: string
  /** 0–10, set by the VP */
  priority: number | null
  /** 0–10, 10 = act now */
  urgency: number | null
  expectation: Expectation | ''
  /** 1–10, set by the team */
  effort: number | null
  /** 0–100 */
  progress: number
  /** set by the team; decides the colour */
  status: TaskStatus
  /** set by the team: the work is done and the item waits for its launch day (shown with ★) */
  ready: boolean
  start: string
  end: string
  owner: string
  /** «توجيهات نائب الرئيس»: the VP's directions (VP and admin only) */
  notes: string
  /** «ملاحظات الفريق»: the team's latest update, e.g. the reason for a delay (18 Nov 2026) */
  teamNotes: string
  /** «المخرج النهائي المطلوب»: what the VP expects, from Settings.outputs (VP and admin only) */
  outputs: string[]
  /** «روابط المخرجات»: links to what was delivered */
  links: OutputLink[]
  /** «الراعي (المدير العام)»: the general manager who sponsors the item */
  sponsor: string
  /** «تاريخ الإطلاق الفعلي»: the day it really launched; the VP's date never changes */
  actualEnd: string
  /** «جزء من»: the bigger item this one is part of ('' = a main item); one level only */
  parentId: string
  /** «تم التنسيق مع الاتصال المؤسسي» (24 Nov 2026) */
  ccCoordinated: boolean
  /** «الجهات المعنية» and whether each one confirmed */
  stakeholders: Stakeholder[]
  /** «الحضور»: who attends (the President, deputies…), from Settings.people */
  attendees: string[]
  /** «تأكيد الموعد»: with the VP and with the stakeholder, each at most once; a new date clears them */
  confirmations: Confirmation[]
  /** «ملاحظات مكتب النائب»: the office's latest note on the appointment */
  officeNotes: string
  /** Seeded row still waiting for the VP to confirm the values */
  draft: boolean
  /** Place in the list (1, 2, 3…): the item's number, changed by dragging it in the list */
  position: number
  createdAt: number
  updatedAt: number
  updatedBy: string
}

export interface EventItem {
  id: string
  name: string
  /** YYYY-MM-DD or '' when the date is not known yet */
  date: string
  type: string
  notes: string
  draft: boolean
  createdAt: number
  updatedAt: number
  updatedBy: string
}

export interface Option {
  id: string
  name: string
}

export interface Settings {
  weeklyCapacity: number
  labels: Option[]
  categories: string[]
  eventTypes: Option[]
  /** the choices of «المخرج النهائي المطلوب» */
  outputs: string[]
  /** the types of «روابط المخرجات» (فيديو، أجندة الزيارة، سيناريو…) */
  linkTypes: string[]
  /** the choices of «الجهات المعنية» */
  stakeholderList: Person[]
  /** the people who attend and whose leave the office enters (the President, the deputies…) */
  people: Person[]
}

export interface AuditEntry {
  id: number
  entity: 'task' | 'event' | 'settings' | 'availability' | 'comment'
  entityId: string
  entityTitle: string
  action: 'create' | 'update' | 'delete' | 'restore'
  field: string
  old: unknown
  new: unknown
  by: string
  at: number
}

/**
 * The levels (5 Nov 2026): the VP changes anything on the board; the team only the fields in
 * «يحدّثها الفريق»; the admin also runs accounts, settings, backups and the change log.
 * 24 Nov 2026: «مكتب النائب» (the VP's assistants) confirms appointments and enters leave, on its own page.
 */
export type Role = 'vp' | 'team' | 'office' | 'admin'
export const ROLES: Record<Role, string> = { vp: 'نائب الرئيس (كل البنود)', team: 'الفريق (حقول الفريق فقط)', office: 'مكتب النائب (تأكيد المواعيد)', admin: 'مشرف' }
/** The short names, for sentences («تغيّرت صلاحية «سارة» إلى «الفريق»»). */
export const ROLE_NAMES: Record<Role, string> = { vp: 'نائب الرئيس', team: 'الفريق', office: 'مكتب النائب', admin: 'مشرف' }
/** What a team account may change: the «يحدّثها الفريق» part of an item. */
export const TEAM_FIELDS = ['effort', 'progress', 'status', 'ready', 'start', 'owner', 'teamNotes', 'links', 'sponsor', 'actualEnd', 'parentId', 'ccCoordinated', 'stakeholders'] as const
/** What the VP's office may change: the appointment (and it confirms it, see `confirms`). */
export const OFFICE_FIELDS = ['end', 'attendees', 'stakeholders', 'officeNotes', 'ccCoordinated'] as const
/** Why an account can't make a change, by level. */
export const ROLE_LIMITS: Record<'team' | 'office', string> = {
  team: 'حساب الفريق يحدّث حقول الفريق فقط: الجهد ونسبة الإنجاز والحالة وجاهز للإطلاق والتنسيق والجهات المعنية وملاحظات الفريق والمسؤول والراعي وجزء من وتاريخ البدء وروابط المخرجات وتاريخ الإطلاق الفعلي.',
  office: 'حساب مكتب النائب يؤكد المواعيد فقط: تاريخ الإطلاق المخطط والحضور والجهات المعنية والتنسيق وملاحظات المكتب.',
}
/** May change every field, add, delete, drag and confirm the VP's values. */
export const editsAll = (role: Role | undefined | null) => role === 'vp' || role === 'admin'
/** May confirm appointments and stakeholders, and enter leave: the VP's office, the VP and the admin. */
export const confirms = (role: Role | undefined | null) => role === 'office' || editsAll(role)

/**
 * «نسبة الإنجاز» stages the team agreed on (24 Nov 2026, each 10 points lower since 3 Dec 2026): a button
 * for each in the form, by title, never by name. 100% is the launch: «مكتملة».
 */
export const PROGRESS_STAGES: { pct: number; name: string }[] = [
  { pct: 10, name: 'جمع المتطلبات' },
  { pct: 40, name: 'تسليم النسخة الأولى' },
  { pct: 80, name: 'اعتماد المدير العام' },
  { pct: 90, name: 'اعتماد نائب الرئيس' },
]

/** A personal account (the password never leaves the server). */
export interface UserInfo {
  id: string
  username: string
  /** shown in the change log, e.g. «نائب الرئيس» */
  name: string
  role: Role
  active: boolean
  createdAt: number
  lastLoginAt: number | null
}

/**
 * Comments (6 Dec 2026), in place of the note boxes: each one posted on its own, never edited; its
 * writer or the admin can delete it. Two lists per item, each in its part of the form: the VP's
 * («توجيهات نائب الرئيس», also the VP's office) and the team's («ملاحظات الفريق»).
 */
export type Thread = 'vp' | 'team'
export const THREADS: Record<Thread, { name: string; one: string }> = {
  vp: { name: 'توجيهات نائب الرئيس', one: 'توجيه' },
  team: { name: 'ملاحظات الفريق', one: 'ملاحظة' },
}
/** Who writes in each list: the VP's side (the VP, his office, the admin); the team's (the team, the VP, the admin). */
export const writesIn = (role: Role | undefined | null, thread: Thread) => (thread === 'vp' ? confirms(role) : role === 'team' || editsAll(role))
/** The list a comment belongs to by its writer's level (comments from before the two lists). */
export const threadOfRole = (role: Role | ''): Thread => (role === 'vp' || role === 'office' ? 'vp' : 'team')

export interface Comment {
  id: string
  taskId: string
  /** the VP's part or the team's part of the item */
  thread: Thread
  body: string
  /** the writer's name, as the change log shows it */
  by: string
  /** the writer's account ('' for the notes moved in from the note boxes) */
  byId: string
  /** the writer's level when writing (the notes moved in: vp, team or office by box) */
  role: Role | ''
  at: number
}

export interface BoardState {
  tasks: Task[]
  events: EventItem[]
  settings: Settings
  /** every item's comments, oldest first */
  comments: Comment[]
  /** who is signed in; null = a visitor, who can only view */
  user: { id: string; name: string; role: Role } | null
  isAdmin: boolean
  /** leave and availability (signed-in accounts only: the President's leave isn't for every visitor) */
  availability: Availability[]
  version: number
}

export const EXPECTATIONS: Record<Expectation, { name: string; days: number; urgency: number }> = {
  '1w': { name: 'أسبوع', days: 7, urgency: 9 },
  '2w': { name: 'أسبوعان', days: 14, urgency: 8 },
  '1m': { name: 'شهر', days: 30, urgency: 6 },
  '2m': { name: 'شهران', days: 61, urgency: 4 },
  q: { name: 'ربع سنة', days: 89, urgency: 3 }, // a quarter starting on the 1st ends on its last day (1 Jan → 31 Mar)
  '6m': { name: 'ستة أشهر', days: 182, urgency: 1 },
}

/** Editable task fields and how the server validates them. */
export const TASK_FIELDS = [
  'title',
  'kind',
  'category',
  'label',
  'priority',
  'urgency',
  'expectation',
  'effort',
  'progress',
  'status',
  'ready',
  'start',
  'end',
  'owner',
  'notes',
  'teamNotes',
  'outputs',
  'links',
  'sponsor',
  'actualEnd',
  'parentId',
  'ccCoordinated',
  'stakeholders',
  'attendees',
  'officeNotes',
  'draft',
] as const
/** Fields added on 18 and 24 Nov 2026: optional when an item is created (they start empty). */
export type NewFields = 'teamNotes' | 'outputs' | 'links' | 'sponsor' | 'actualEnd' | 'parentId' | 'ccCoordinated' | 'stakeholders' | 'attendees' | 'confirmations' | 'officeNotes'
export const EVENT_FIELDS = ['name', 'date', 'type', 'notes', 'draft'] as const

export const FIELD_NAMES: Record<string, string> = {
  title: 'العنوان',
  kind: 'النوع',
  category: 'الفئة',
  label: 'المستوى',
  priority: 'درجة الأهمية',
  urgency: 'مستوى الاستعجال',
  expectation: 'المدة المتوقعة',
  effort: 'الجهد',
  progress: 'نسبة الإنجاز',
  status: 'الحالة',
  ready: 'جاهز للإطلاق',
  start: 'تاريخ البدء',
  end: 'تاريخ الإطلاق المخطط',
  owner: 'المسؤول',
  notes: 'توجيهات نائب الرئيس',
  teamNotes: 'ملاحظات الفريق',
  outputs: 'المخرج النهائي المطلوب',
  links: 'روابط المخرجات',
  sponsor: 'الراعي (المدير العام)',
  actualEnd: 'تاريخ الإطلاق الفعلي',
  parentId: 'جزء من',
  ccCoordinated: 'التنسيق مع الاتصال المؤسسي',
  stakeholders: 'الجهات المعنية',
  attendees: 'الحضور',
  confirmations: 'تأكيد الموعد',
  officeNotes: 'ملاحظات مكتب النائب',
  draft: 'التأكيد',
  position: 'الترتيب',
  name: 'الاسم',
  date: 'التاريخ',
  type: 'النوع',
  weeklyCapacity: 'الطاقة الأسبوعية',
  labels: 'قائمة المستويات',
  categories: 'قائمة الفئات',
  eventTypes: 'أنواع الفعاليات',
  linkTypes: 'أنواع الروابط',
  stakeholderList: 'قائمة الجهات المعنية',
  people: 'قائمة الحضور والإجازات',
}
