import { useState, type Ref } from 'react'
import { Stamp, Trash2 } from 'lucide-react'
import { DateInput } from '@/components/DateInput'
import { Button } from '@/components/ui/Button'
import { api } from '@/lib/api'
import { useBoardCtx } from '@/lib/board'
import { cn } from '@/lib/cn'
import { fmtDate, fmtTime, toArabicDigits } from '@/lib/format'
import { isoDate, parseDate, today } from '@/lib/schedule'
import { ROLE_NAMES, THREADS, writesIn, type Comment, type Role, type Thread } from '@/lib/types'

/** What an approval note can be about (24 Nov 2026: «تم اعتماد الفيديو من النائب بتاريخ …»). */
const APPROVED = ['الفيديو', 'العرض', 'الخطة', 'السيناريو', 'الأجندة', 'الخبر', 'التصميم']

/** The words of each part's list. */
const WORDS: Record<Thread, { add: string; placeholder: string; empty: string; box: string }> = {
  vp: {
    add: 'إضافة توجيه',
    placeholder: 'اكتب توجيهًا للفريق.',
    empty: 'لا توجيهات بعد.',
    box: 'توجيه جديد',
  },
  team: {
    add: 'إضافة ملاحظة',
    placeholder: 'آخر المستجدات: سبب أي تأخير، وما ينتظر الموافقة، وأي دعم مطلوب.',
    empty: 'لا ملاحظات بعد.',
    box: 'ملاحظة جديدة',
  },
}

/** The writer's level beside their name: in the VP's list, his office's comments stand out. */
function RoleTag({ role }: { role: Comment['role'] }) {
  if (!role) return null
  return (
    <span className={cn('rounded px-1.5 py-px text-2xs font-medium', role === 'vp' ? 'bg-blue-50 text-blue-700' : role === 'office' ? 'bg-teal-50 text-teal-700' : 'bg-neutral-100 text-fg-secondary')}>
      {ROLE_NAMES[role as Role]}
    </span>
  )
}

/** «حذف»: the writer, or the admin; asked again in place before it goes. */
function DeleteComment({ c }: { c: Comment }) {
  const { run } = useBoardCtx()
  const [asking, setAsking] = useState(false)
  if (!asking)
    return (
      <button type="button" aria-label="حذف التعليق" title="حذف التعليق" onClick={() => setAsking(true)} className="rounded p-1 text-fg-muted hover:bg-danger-50 hover:text-danger-700">
        <Trash2 size={14} aria-hidden />
      </button>
    )
  return (
    <span className="flex items-center gap-1 text-xs">
      <span className="text-danger-700">حذف التعليق؟</span>
      <button type="button" className="rounded px-1.5 py-0.5 font-medium text-danger-700 hover:bg-danger-50" onClick={() => void run(() => api.deleteComment(c.id).then(() => true), 'حُذف التعليق')}>
        نعم
      </button>
      <button type="button" className="rounded px-1.5 py-0.5 font-medium text-brand hover:bg-blue-50" onClick={() => setAsking(false)}>
        تراجع
      </button>
    </span>
  )
}

/**
 * One part's list of comments (6 Dec 2026): «توجيهات نائب الرئيس» in the VP's part, «ملاحظات الفريق»
 * in the team's. Oldest first, so the newest sits just above the box; each comment is posted on its
 * own with who wrote it and when, and nothing is overwritten.
 */
export function Comments({
  taskId,
  thread,
  reasonNeeded = false,
  inputRef,
}: {
  taskId: string | null
  thread: Thread
  /** red or amber with no reason yet (the team's list) */
  reasonNeeded?: boolean
  inputRef?: Ref<HTMLTextAreaElement>
}) {
  const { user, commentsOf, run, isAdmin } = useBoardCtx()
  const list = taskId ? commentsOf(taskId).filter((c) => c.thread === thread) : []
  const w = WORDS[thread]
  const id = thread === 'team' ? 't-comment' : 't-vp-comment'
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // «ملاحظة اعتماد» (the team's list): what was approved, and the day (today unless changed)
  const [approval, setApproval] = useState<{ what: string; day: string } | null>(null)
  const canWrite = !!user && !!taskId && writesIn(user.role, thread)

  const post = async () => {
    if (!taskId || !text.trim()) return
    setBusy(true)
    const ok = await run(() => api.addComment(taskId, text.trim(), thread), thread === 'vp' ? 'أُضيف التوجيه' : 'أُضيفت الملاحظة')
    setBusy(false)
    if (ok) setText('')
  }
  const insertApproval = () => {
    if (!approval) return
    const note = `تم اعتماد ${approval.what} من النائب بتاريخ ${fmtDate(parseDate(approval.day) ?? today())}`
    setText((x) => (x.trim() ? `${note}\n${x}` : note))
    setApproval(null)
  }

  return (
    <div id={`t-${thread}-comments`} className="sm:col-span-2">
      <p id={`${id}-title`} className="field-label">
        {THREADS[thread].name} {list.length > 0 && <span className="font-normal text-fg-tertiary">({toArabicDigits(list.length)})</span>}
      </p>
      {reasonNeeded && <p className="mb-2 rounded-md bg-danger-50 px-3 py-2 text-xs font-medium text-danger-700">هذا البند بالأحمر أو البرتقالي: اكتب السبب في ملاحظات الفريق.</p>}

      {list.length > 0 ? (
        <ol aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-lg border border-line-subtle bg-surface p-3">
          {list.map((c) => (
            <li key={c.id} className={cn('border-s-2 ps-3', c.role === 'office' ? 'border-teal-500' : thread === 'vp' ? 'border-brand' : 'border-line-subtle')}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-tertiary">
                <span className="font-medium text-fg-secondary">{c.by}</span>
                <RoleTag role={c.role} />
                <span>{fmtTime(c.at)}</span>
                {user && (isAdmin || (!!c.byId && c.byId === user.id)) && (
                  <span className="ms-auto">
                    <DeleteComment c={c} />
                  </span>
                )}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm text-fg-primary">{c.body}</p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-fg-muted">{taskId ? w.empty : 'أضف البند أولًا، ثم اكتب التعليقات.'}</p>
      )}

      {canWrite && (
        <div className="mt-2 flex flex-col gap-2">
          {approval && (
            <div role="group" aria-label="ملاحظة اعتماد" className="flex flex-wrap items-end gap-2 rounded-lg border border-blue-100 bg-brand-soft p-2.5">
              <div>
                <label htmlFor="t-approved-what" className="mb-1 block text-xs text-fg-secondary">
                  ما الذي اعتُمد
                </label>
                <select id="t-approved-what" className="field h-10" value={approval.what} onChange={(e) => setApproval({ ...approval, what: e.target.value })}>
                  {APPROVED.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="t-approved-day" className="mb-1 block text-xs text-fg-secondary">
                  بتاريخ
                </label>
                <DateInput id="t-approved-day" look="field" value={approval.day} onChange={(v) => setApproval({ ...approval, day: v })} />
              </div>
              <Button size="sm" onClick={insertApproval}>
                إدراج الملاحظة
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setApproval(null)}>
                إلغاء
              </Button>
            </div>
          )}
          <textarea
            id={id}
            ref={inputRef}
            aria-label={w.box}
            rows={2}
            maxLength={2000}
            className={cn('field', reasonNeeded && !text.trim() && 'border-danger-500')}
            placeholder={reasonNeeded ? 'اكتب سبب التأخير، وما ينتظر الموافقة، وأي دعم مطلوب.' : w.placeholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Ctrl/⌘ + Enter posts, as in most comment boxes
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void post()
              }
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={busy || !text.trim()} onClick={() => void post()}>
              {w.add}
            </Button>
            {thread === 'team' && !approval && (
              <Button size="sm" variant="ghost" icon={<Stamp size={16} aria-hidden />} onClick={() => setApproval({ what: APPROVED[0], day: isoDate(today()) })}>
                ملاحظة اعتماد
              </Button>
            )}
            <span className="text-xs text-fg-tertiary">تُضاف فورًا، ولا تحتاج إلى «حفظ».</span>
          </div>
        </div>
      )}
    </div>
  )
}
