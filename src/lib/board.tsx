import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { useBoard, type Conn } from './api'
import { setWarnDays } from './schedule'
import { confirms, editsAll, type AuditEntry, type BoardState, type Comment, type Option, type Task } from './types'

interface Toast {
  id: number
  text: string
  /** warn: a non-blocking warning (e.g. «جاهز للإطلاق» before the coordination is done) */
  tone: 'ok' | 'warn' | 'error'
}

interface BoardApi {
  state: BoardState | null
  audit: AuditEntry[]
  conn: Conn
  /** the signed-in account; null for a visitor */
  user: BoardState['user']
  /** signed in: may update at least the team's fields (visitors and the VP's office only view the board) */
  canEdit: boolean
  /** the VP's office, the VP or the admin: confirms appointments, enters leave, chooses attendees and stakeholders */
  canConfirm: boolean
  /** the VP or the admin: every field, adding, deleting, dragging and confirming drafts */
  canEditAll: boolean
  isAdmin: boolean
  /** an item's comments, oldest first */
  commentsOf: (taskId: string) => Comment[]
  refresh: () => void
  labelName: (id: string) => string
  labels: Option[]
  /** Open the task drawer (null = new task) */
  openTask: (id: string | null) => void
  editing: { open: boolean; id: string | null }
  closeTask: () => void
  toast: (text: string, tone?: Toast['tone'], ms?: number) => void
  toasts: Toast[]
  /** Runs a save: shows the server's message on failure, refreshes on success. */
  run: <T>(p: () => Promise<T>, done?: string) => Promise<T | undefined>
  /** Optimistic local patch so drags and edits feel instant before the live refresh. */
  patchLocal: (id: string, patch: Partial<Task>) => void
  /** The table shows only the items ready for launch (from the summary tile). */
  readyOnly: boolean
  setReadyOnly: (on: boolean) => void
}

const Ctx = createContext<BoardApi | null>(null)
export const useBoardCtx = () => {
  const c = useContext(Ctx)
  if (!c) throw new Error('BoardProvider missing')
  return c
}

export function BoardProvider({ children }: { children: ReactNode }) {
  const { state, audit, conn, refresh, setState } = useBoard()
  // the colours follow the admin's «أيام التنبيه قبل الموعد»; set before anything below draws
  setWarnDays(state?.settings.warnDays)
  const [editing, setEditing] = useState<{ open: boolean; id: string | null }>({ open: false, id: null })
  const [toasts, setToasts] = useState<Toast[]>([])
  const [readyOnly, setReadyOnly] = useState(false)
  const seq = useRef(0)

  const toast = useCallback((text: string, tone: Toast['tone'] = 'ok', ms = 3200) => {
    const id = ++seq.current
    setToasts((t) => [...t.filter((x) => x.text !== text), { id, text, tone }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms)
  }, [])

  const run = useCallback(
    async <T,>(p: () => Promise<T>, done?: string) => {
      try {
        const r = await p()
        if (done) toast(done)
        refresh()
        return r
      } catch (e) {
        // the server's message (e.g. a session that ended), and back to the saved values
        toast(e instanceof Error ? e.message : 'تعذّر الحفظ.', 'error')
        refresh()
      }
    },
    [refresh, toast],
  )

  const patchLocal = useCallback(
    (id: string, patch: Partial<Task>) => setState((s) => s && { ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }),
    [setState],
  )

  const byTask = useMemo(() => {
    const m = new Map<string, Comment[]>()
    for (const c of state?.comments ?? []) m.set(c.taskId, [...(m.get(c.taskId) ?? []), c])
    return m
  }, [state?.comments])

  const value = useMemo<BoardApi>(() => {
    const labels = state?.settings.labels ?? []
    return {
      state,
      audit,
      conn,
      user: state?.user ?? null,
      canEdit: !!state?.user && state.user.role !== 'office',
      canConfirm: confirms(state?.user?.role),
      canEditAll: editsAll(state?.user?.role),
      isAdmin: state?.user?.role === 'admin',
      commentsOf: (id) => byTask.get(id) ?? [],
      refresh,
      labels,
      labelName: (id) => labels.find((l) => l.id === id)?.name ?? 'بدون مستوى',
      openTask: (id) => setEditing({ open: true, id }),
      editing,
      closeTask: () => setEditing((e) => ({ ...e, open: false })),
      toast,
      toasts,
      run,
      patchLocal,
      readyOnly,
      setReadyOnly,
    }
  }, [state, audit, conn, refresh, editing, toast, toasts, run, patchLocal, readyOnly, byTask])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
