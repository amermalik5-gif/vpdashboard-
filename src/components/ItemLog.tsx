import type { HistoryEntry } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fmtDate, fmtTime, toArabicDigits } from '@/lib/format'
import { parseDate } from '@/lib/schedule'
import { CONFIRM_KINDS, confirmChange, type Stakeholder } from '@/lib/types'

const day = (v: unknown) => (typeof v === 'string' && parseDate(v) ? fmtDate(parseDate(v)!) : '')
const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])

/** What changed among the stakeholders: added, removed, confirmed, unconfirmed. */
function stakeholderChange(old: unknown, next: unknown): string {
  const was = new Map(list<Stakeholder>(old).map((s) => [s.name, s.confirmed]))
  const now = new Map(list<Stakeholder>(next).map((s) => [s.name, s.confirmed]))
  const names = (f: (n: string) => boolean, from: Map<string, boolean>) => [...from.keys()].filter(f)
  const parts = [
    ['أُضيفت', names((n) => !was.has(n), now)],
    ['أُزيلت', names((n) => !now.has(n), was)],
    ['أكّدت', names((n) => was.has(n) && now.get(n) === true && !was.get(n), now)],
    ['أُلغي تأكيد', names((n) => was.has(n) && now.get(n) === false && !!was.get(n), now)],
  ] as const
  return parts
    .filter(([, n]) => n.length)
    .map(([verb, n]) => `${verb}: ${n.join('، ')}`)
    .join('؛ ')
}

/** One entry in words: what it is, and what it says. */
function line(h: HistoryEntry): { what: string; text: string; tone: 'vp' | 'office' | 'team' } {
  switch (h.field) {
    case 'notes':
      return { what: 'توجيه نائب الرئيس', text: String(h.new ?? ''), tone: 'vp' }
    case 'teamNotes':
      return { what: 'ملاحظة الفريق', text: String(h.new ?? ''), tone: 'team' }
    case 'officeNotes':
      return { what: 'ملاحظة مكتب النائب', text: String(h.new ?? ''), tone: 'office' }
    case 'end':
      return { what: 'تاريخ الإطلاق المخطط', text: day(h.old) ? `من ${day(h.old)} إلى ${day(h.new) || 'بلا تاريخ'}` : day(h.new) || 'بلا تاريخ', tone: 'office' }
    case 'actualEnd':
      return { what: 'تاريخ الإطلاق الفعلي', text: day(h.new), tone: 'team' }
    case 'confirmations': {
      // with the VP or with the stakeholder (the first and second confirmations of before 3 Dec 2026)
      const { added, removed } = confirmChange(h.old, h.new)
      if (added.length) return { what: 'تأكيد الموعد', text: added.map((c) => `${CONFIRM_KINDS[c.kind].ar} لموعد ${day(c.date)}`).join('؛ '), tone: 'office' }
      return { what: 'تأكيد الموعد', text: removed.length === 1 ? `أُلغي ${CONFIRM_KINDS[removed[0].kind].ar}` : 'أُلغي تأكيد الموعد', tone: 'office' }
    }
    case 'attendees':
      return { what: 'الحضور', text: list<string>(h.new).join('، '), tone: 'office' }
    case 'ccCoordinated':
      return { what: 'التنسيق مع الاتصال المؤسسي', text: h.new ? 'تم التنسيق' : 'أُلغيت علامة التنسيق', tone: 'team' }
    case 'stakeholders':
      return { what: 'الجهات المعنية', text: stakeholderChange(h.old, h.new), tone: 'team' }
    default:
      return { what: h.field, text: typeof h.new === 'string' ? h.new : '', tone: 'team' }
  }
}

/**
 * «سجل البند»: the notes and directions, and the appointment and coordination changes, newest
 * first. Open from the start (24 Nov 2026), so the latest note is seen without a click, on a phone too.
 */
export function ItemLog({ entries }: { entries: HistoryEntry[] }) {
  return (
    <details open className="rounded-xl border border-line-subtle bg-surface p-4">
      <summary className="cursor-pointer text-sm font-medium">سجل الملاحظات والتحديثات ({toArabicDigits(entries.length)})</summary>
      <ol className="mt-3 flex max-h-[28rem] flex-col gap-3 overflow-y-auto">
        {entries.map((h, i) => {
          const l = line(h)
          return (
            <li key={i} className={cn('border-s-2 ps-3', l.tone === 'vp' ? 'border-brand' : l.tone === 'office' ? 'border-teal-500' : 'border-line-subtle')}>
              <p className="text-xs text-fg-tertiary">
                <span className="font-medium text-fg-secondary">{l.what}</span>، {h.by}، {fmtTime(h.at)}
              </p>
              <p className="mt-0.5 whitespace-pre-wrap text-sm text-fg-primary">{l.text || <span className="text-fg-muted">(مُسح)</span>}</p>
            </li>
          )
        })}
      </ol>
    </details>
  )
}
