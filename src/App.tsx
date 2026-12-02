import { useEffect, useState, type FormEvent } from 'react'
import { CalendarCheck } from 'lucide-react'
import { Header } from '@/components/layout/Header'
import { TaskSheet } from '@/components/TaskSheet'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Section } from '@/components/ui/Section'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { api } from '@/lib/api'
import { BoardProvider, useBoardCtx } from '@/lib/board'
import { cn } from '@/lib/cn'
import { arabicCheck } from '@/lib/forms'
import { AnimatePresence, motion, EASE } from '@/lib/motion'
import { Activity } from '@/sections/Activity'
import { AdminPanel } from '@/sections/AdminPanel'
import { Hero } from '@/sections/Hero'
import { Matrix } from '@/sections/Matrix'
import { Office } from '@/sections/Office'
import { Register } from '@/sections/Register'
import { Timeline } from '@/sections/Timeline'

/** «تأكيد المواعيد»: the page of the VP's office (24 Nov 2026). */
const ON_OFFICE = typeof window !== 'undefined' && /^\/office\/?$/.test(window.location.pathname)

/** Personal accounts, created by the admin; visitors can view without signing in. */
function SignIn({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { refresh, toast } = useBoardCtx()
  const [username, setUsername] = useState('')
  const [pw, setPw] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) {
      setPw('')
      setError('')
    }
  }, [open])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const { user } = await api.login(username.trim(), pw)
      // the VP's office works on its own page
      if (user.role === 'office' && !ON_OFFICE) return window.location.assign('/office')
      onClose()
      toast(`مرحبًا ${user.name}`)
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر الدخول.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog id="signin-title" open={open} onClose={onClose} title="تسجيل الدخول">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed text-fg-secondary">اللوحة للعرض لكل من لديه الرابط. سجّل الدخول بحسابك للتعديل. يُنشئ المشرف الحسابات من إعدادات اللوحة.</p>
        <div>
          <label htmlFor="signin-user" className="field-label">
            اسم المستخدم
          </label>
          <input
            id="signin-user"
            data-autofocus
            className="field"
            dir="ltr"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            {...arabicCheck('اكتب اسم المستخدم.')}
          />
        </div>
        <div>
          <label htmlFor="admin-pw" className="field-label">
            كلمة المرور
          </label>
          <input
            id="admin-pw"
            type="password"
            className="field"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="current-password"
            required
            {...arabicCheck('اكتب كلمة المرور.')}
            aria-invalid={!!error}
            aria-describedby={error ? 'admin-pw-err' : undefined}
          />
          {error && (
            <p id="admin-pw-err" className="mt-1.5 text-sm text-danger-700">
              {error}
            </p>
          )}
        </div>
        <Button type="submit" disabled={busy}>
          دخول
        </Button>
      </form>
    </Dialog>
  )
}

function Toasts() {
  const { toasts } = useBoardCtx()
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[calc(72px+env(safe-area-inset-top)+0.75rem)] z-toast flex flex-col items-center gap-2 px-4">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: EASE }}
            role={t.tone === 'ok' ? undefined : 'alert'}
            className={cn('max-w-md rounded-lg px-4 py-2.5 text-center text-sm font-medium shadow-md', t.tone === 'error' ? 'bg-danger-700 text-white' : t.tone === 'warn' ? 'bg-warning-800 text-white' : 'bg-blue-900 text-white')}
          >
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}

/** The VP's office page, with the same sign-in and messages as the board. */
function OfficePage() {
  const { refresh, toast } = useBoardCtx()
  const [signIn, setSignIn] = useState(false)
  const signOut = async () => {
    await api.logout()
    toast('سجّلت الخروج.')
    refresh()
  }
  return (
    <>
      <Office onSignIn={() => setSignIn(true)} onSignOut={signOut} />
      <SignIn open={signIn} onClose={() => setSignIn(false)} />
      <Toasts />
    </>
  )
}

function Board() {
  const { isAdmin, canEdit, canEditAll, refresh, toast, state, conn, user } = useBoardCtx()
  const [signIn, setSignIn] = useState(false)
  const signOut = async () => {
    await api.logout()
    toast('سجّلت الخروج. اللوحة الآن للعرض فقط.')
    refresh()
  }
  return (
    <>
      <Header onSignIn={() => setSignIn(true)} onSignOut={signOut} />
      <main>
        <Hero />
        {/* the VP's office sees the board for reference; its work is on its own page */}
        {user?.role === 'office' && (
          <div className="border-b border-line-subtle bg-brand-soft">
            <div className="container-page flex flex-wrap items-center gap-3 py-3 text-sm">
              <span className="text-fg-secondary">حساب مكتب النائب: اللوحة هنا للاطلاع. تأكيد المواعيد والإجازات في صفحتك.</span>
              <a href="/office" className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3 font-medium text-white hover:bg-brand-hover">
                <CalendarCheck size={16} aria-hidden />
                تأكيد المواعيد
              </a>
            </div>
          </div>
        )}
        {!state && conn === 'offline' && (
          <div className="container-page py-10">
            <p className="rounded-xl border border-danger-100 bg-danger-50 p-4 text-danger-700">تعذّر تحميل اللوحة. تأكد من الاتصال ثم حدّث الصفحة.</p>
          </div>
        )}
        <Section id="matrix" spacing="none" className="py-8" labelledBy="matrix-title">
          <SectionHeading id="matrix-title" title="الأهمية والاستعجال" className="sr-only" />
          <Matrix />
        </Section>
        <Section id="timeline" tone="soft" spacing="none" className="py-8" labelledBy="timeline-title">
          <SectionHeading id="timeline-title" title="الخط الزمني" />
          <Timeline />
        </Section>
        <Section id="register" spacing="none" className="py-8" labelledBy="register-title">
          <SectionHeading
            id="register-title"
            title="المهام والفعاليات"
            note={canEditAll ? 'عدّل أي قيمة مباشرة في الجدول' : canEdit ? 'حساب الفريق: تحديث حقول الفريق' : user?.role === 'office' ? 'للاطلاع: يؤكد مكتب النائب المواعيد من صفحته' : 'للعرض فقط · سجّل الدخول للتعديل'}
          />
          <Register />
        </Section>
        {isAdmin && (
          <Section id="activity" tone="soft" spacing="none" className="py-8" labelledBy="activity-title">
            <SectionHeading id="activity-title" title="سجل التعديلات" note="آخر ٥٠ تعديلًا ومن قام بها · للمشرف فقط" />
            <Activity />
          </Section>
        )}
        {isAdmin && (
          <Section id="admin" spacing="none" className="py-8" labelledBy="admin-title">
            <SectionHeading id="admin-title" title="إعدادات اللوحة" note="للمشرف فقط" />
            <AdminPanel />
          </Section>
        )}
      </main>
      <footer data-tone="dark" className="bg-brand-dark py-8 text-sm text-white/70">
        <div className="container-page flex flex-wrap items-center justify-between gap-3">
          <span>شركة المياه الوطنية · مكتب نائب الرئيس</span>
          <span>{canEdit ? 'التعديلات تُحفظ فورًا وتظهر لدى الجميع' : 'للعرض فقط · سجّل الدخول للتعديل'}</span>
        </div>
      </footer>
      <TaskSheet />
      <SignIn open={signIn} onClose={() => setSignIn(false)} />
      <Toasts />
    </>
  )
}

export default function App() {
  return <BoardProvider>{ON_OFFICE ? <OfficePage /> : <Board />}</BoardProvider>
}
