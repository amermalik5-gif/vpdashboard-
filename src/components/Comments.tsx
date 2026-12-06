import { useState, type Ref } from 'react'
import { MessageSquare, Stamp, Trash2 } from 'lucide-react'
import { DateInput } from '@/components/DateInput'
import { Button } from '@/components/ui/Button'
import { api } from '@/lib/api'
import { useBoardCtx } from '@/lib/board'
import { cn } from '@/lib/cn'
import { fmtDate, fmtTime, toArabicDigits } from '@/lib/format'
import { isoDate, parseDate, today } from '@/lib/schedule'
import { ROLE_NAMES, type Comment, type Role } from '@/lib/types'

/** What an approval note can be about (24 Nov 2026: «تم اعتماد الفيديو من النائب بتاريخ …»). */
const APPROVED = ['الفيديو', 'العرض', 'الخطة', 'السيناريو', 'الأجندة', 'الخبر', 'التصميم']

/** The writer's level beside their name; the VP's and his office's comments stand out. */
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
 * «التعليقات» (6 Dec 2026): one thread per item for everyone, oldest first, so the newest sits just
 * above the box. Each comment is posted on its own, with who wrote it and when; nothing is overwritten.
 */
export function Comments({ taskId, reasonNeeded, inputRef }: { taskId: string | null; reasonNeeded: boolean; inputRef?: Ref<HTMLTextAreaElement> }) {
  const { user, commentsOf, run, isAdmin } = useBoardCtx()
  const list = taskId ? commentsOf(taskId) : []
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // «ملاحظة اعتماد»: what was approved, and the day (today unless changed)
  const [approval, setApproval] = useState<{ what: string; day: string } | null>(null)

  const post = async () => {
    if (!taskId || !text.trim()) return
    setBusy(true)
    const ok = await run(() => api.addComment(taskId, text.trim()), 'أُضيف التعليق')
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
    <section id="t-comments" aria-labelledby="t-comments-title" className="rounded-xl border border-line-subtle bg-surface p-4 md:p-5">
      <h3 id="t-comments-title" className="flex items-center gap-2 text-md font-medium">
        <MessageSquare size={18} aria-hidden className="text-brand" />
        التعليقات {list.length > 0 && <span className="text-sm font-normal text-fg-tertiary">({toArabicDigits(list.length)})</span>}
      </h3>
      {reasonNeeded && <p className="mt-2 rounded-md bg-danger-50 px-3 py-2 text-xs font-medium text-danger-700">هذا البند بالأحمر أو البرتقالي: اكتب السبب في تعليق من الفريق.</p>}

      {list.length > 0 ? (
        <ol aria-label="تعليقات البند" className="mt-3 flex flex-col gap-3">
          {list.map((c) => (
            <li key={c.id} className={cn('border-s-2 ps-3', c.role === 'vp' ? 'border-brand' : c.role === 'office' ? 'border-teal-500' : 'border-line-subtle')}>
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
        <p className="mt-2 text-sm text-fg-muted">{taskId ? 'لا تعليقات بعد.' : 'أضف البند أولًا، ثم اكتب التعليقات.'}</p>
      )}

      {user && taskId ? (
        <div className="mt-4 flex flex-col gap-2 border-t border-line-subtle pt-4">
          {approval && (
            <div role="group" aria-label="ملاحظة اعتماد" className="flex flex-wrap items-end gap-2 rounded-lg border border-blue-100 bg-brand-soft p-2.5">
              <div>
                <label htmlFor="t-approved-what" className="mb-1 block text-xs text-fg-secondary">
                  ما الذي اعتُمد
                </label>
                <select id="t-approved-what" className="field h-10" value={approval.what} onChange={(e) => setApproval({ ...approval, what: e.target.value })}>
                  {APPROVED.map((w) => (
                    <option key={w} value={w}>
                      {w}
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
          <label htmlFor="t-comment" className="sr-only">
            تعليق جديد
          </label>
          <textarea
            id="t-comment"
            ref={inputRef}
            rows={3}
            maxLength={2000}
            className={cn('field', reasonNeeded && !text.trim() && 'border-danger-500')}
            placeholder={reasonNeeded ? 'اكتب سبب التأخير، وما ينتظر الموافقة، وأي دعم مطلوب.' : 'اكتب تعليقًا: آخر المستجدات، أو ما ينتظر الموافقة، أو أي دعم مطلوب.'}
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
            <Button size="sm" disabled={busy || !text.trim()} onClick={() => void post()}>
              إضافة تعليق
            </Button>
            {!approval && (
              <Button size="sm" variant="ghost" icon={<Stamp size={16} aria-hidden />} onClick={() => setApproval({ what: APPROVED[0], day: isoDate(today()) })}>
                ملاحظة اعتماد
              </Button>
            )}
            <span className="text-xs text-fg-tertiary">يُضاف التعليق فورًا ويراه الجميع، ولا يحتاج إلى «حفظ».</span>
          </div>
        </div>
      ) : (
        !user && <p className="mt-3 text-xs text-fg-tertiary">سجّل الدخول لإضافة تعليق.</p>
      )}
    </section>
  )
}
