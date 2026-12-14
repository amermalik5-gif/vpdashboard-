import { readFileSync } from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

/* the board is read-only for visitors: every change needs a signed-in account */
const ADMIN = { username: 'admin', password: 'e2e-secret' }
type Who = { username: string; password: string }

/** Sign in through the header, as the built-in admin unless told otherwise. */
async function signIn(page: Page, who: Who = ADMIN) {
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click()
  await page.getByLabel('اسم المستخدم').fill(who.username)
  await page.getByLabel('كلمة المرور').fill(who.password)
  await page.getByRole('button', { name: 'دخول', exact: true }).click()
  await expect(page.getByRole('button', { name: 'تسجيل الدخول' })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
}
/** Sign an API context in (it keeps the session cookie for the following calls). */
async function apiSignIn(request: APIRequestContext, who: Who = ADMIN) {
  expect((await request.post('/api/login', { data: who })).status()).toBe(200)
}
/** A day relative to today, in local time (as the board counts days). */
const iso = (days: number) => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const tasksOf = async (request: APIRequestContext) => (await (await request.get('/api/state')).json()).tasks as Record<string, unknown>[]
type CommentRow = { id: string; taskId: string; body: string; by: string; role: string }
/** An item's comments, oldest first. */
const commentsOf = async (request: APIRequestContext, taskId: string) =>
  ((await (await request.get('/api/state')).json()).comments as CommentRow[]).filter((c) => c.taskId === taskId)

test('renders right-to-left with the seeded board and no errors', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.getByRole('heading', { name: 'لوحة أولويات نائب الرئيس' })).toBeVisible()
  await expect(page.locator('table').getByText('اليوم الرقمي', { exact: true })).toBeVisible()
  // the separate events panel and the capacity meter are gone: one list of items
  await expect(page.getByText('الطاقة الاستيعابية')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('the matrix comes first, then the timeline, and the table last', async ({ page }) => {
  await page.goto('/')
  const order = await page.evaluate(() => Array.from(document.querySelectorAll('main section[id]'), (s) => s.id))
  expect(order).toEqual(['top', 'matrix', 'timeline', 'register'])
  await expect(page.getByRole('navigation', { name: 'أقسام اللوحة' }).getByRole('link')).toHaveText(['المصفوفة', 'الخط الزمني', 'المهام والفعاليات'])
})

test('visitors can only view: no editing controls, and every write is refused', async ({ page, request }) => {
  await page.goto('/')
  await expect(page.getByText('للعرض فقط').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'إضافة مهمة أو فعالية' })).toHaveCount(0)
  await expect(page.locator('table select, table input:not([type=checkbox])')).toHaveCount(0)
  await expect(page.locator('table input[type=checkbox]').first()).toBeDisabled()
  await expect(page.getByRole('button', { name: /^تغيير ترتيب/ })).toHaveCount(0)
  // an item opens as read-only details
  await page.locator('table').getByRole('button', { name: 'اليوم الرقمي' }).click()
  await expect(page.getByRole('heading', { name: 'تفاصيل البند' })).toBeVisible()
  await expect(page.getByLabel('المهمة / الفعالية', { exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'حفظ', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'حذف', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'إغلاق', exact: true }).last().click()

  const id = (await tasksOf(request))[0].id
  expect((await request.post('/api/tasks', { data: { title: 'زائر' } })).status()).toBe(401)
  expect((await request.patch(`/api/tasks/${id}`, { data: { notes: 'x' } })).status()).toBe(401)
  expect((await request.post(`/api/tasks/${id}/move`, { data: { to: 2 } })).status()).toBe(401)
  expect((await request.delete(`/api/tasks/${id}`)).status()).toBe(401)
  // a name typed into the old header is no credential
  expect((await request.patch(`/api/tasks/${id}`, { headers: { 'x-editor': encodeURIComponent('المشرف') }, data: { notes: 'x' } })).status()).toBe(401)
})

test('the admin creates the VP’s account; the VP signs in, edits, and the log names him', async ({ page, browser }) => {
  await page.goto('/')
  await signIn(page)
  await page.getByLabel('الاسم (يظهر في السجل)').fill('نائب الرئيس')
  await page.locator('#u-username').fill('vp')
  await page.locator('#u-password').fill('vp-pass-123')
  await expect(page.locator('#u-role')).toHaveValue('team')
  await page.locator('#u-role').selectOption('vp')
  await page.getByRole('button', { name: 'إضافة حساب' }).click()
  await expect(page.locator('#admin').getByRole('cell', { name: 'نائب الرئيس', exact: true })).toBeVisible()

  const vp = await browser.newPage()
  await vp.goto('/')
  // a wrong password is refused
  await vp.getByRole('button', { name: 'تسجيل الدخول' }).click()
  await vp.getByLabel('اسم المستخدم').fill('vp')
  await vp.getByLabel('كلمة المرور').fill('wrong-password')
  await vp.getByRole('button', { name: 'دخول', exact: true }).click()
  await expect(vp.getByText('اسم المستخدم أو كلمة المرور غير صحيحة.')).toBeVisible()
  await vp.getByLabel('كلمة المرور').fill('vp-pass-123')
  await vp.getByRole('button', { name: 'دخول', exact: true }).click()
  await expect(vp.getByRole('button', { name: 'تسجيل الدخول' })).toHaveCount(0)
  await expect(vp.getByRole('dialog')).toHaveCount(0)
  // the VP is no admin: no settings
  await expect(vp.getByRole('heading', { name: 'إعدادات اللوحة' })).toHaveCount(0)
  await vp.getByLabel('تعليق جديد — حفل نهاية السنة', { exact: true }).fill('يحدد المكان لاحقًا')
  await vp.getByLabel('تعليق جديد — حفل نهاية السنة', { exact: true }).press('Enter')
  await expect(vp.getByLabel('آخر تعليق — حفل نهاية السنة', { exact: true })).toContainText('يحدد المكان لاحقًا')

  await page.reload()
  await expect(page.locator('#activity')).toContainText('نائب الرئيس علّق على البند «حفل نهاية السنة»')
  await expect(page.locator('#activity')).toContainText('المشرف أنشأ حساب «نائب الرئيس»')
})

test('a new password or a stopped account ends that account’s sessions', async ({ page, playwright }) => {
  await page.goto('/')
  await signIn(page)
  const admin = page.request
  const made = await (await admin.post('/api/users', { data: { username: 'temp.user', name: 'مؤقت', role: 'team', password: 'first-pass-1' } })).json()
  const temp = await playwright.request.newContext({ baseURL: 'http://localhost:3099' })
  await apiSignIn(temp, { username: 'temp.user', password: 'first-pass-1' })
  const id = (await tasksOf(temp))[0].id
  expect((await temp.patch(`/api/tasks/${id}`, { data: { owner: 'مؤقت' } })).status()).toBe(200)
  // the admin resets the password: the old session no longer works
  expect((await admin.patch(`/api/users/${made.id}`, { data: { password: 'second-pass-2' } })).status()).toBe(200)
  expect((await temp.patch(`/api/tasks/${id}`, { data: { owner: 'مؤقت ٢' } })).status()).toBe(401)
  // a stopped account can't sign in
  expect((await admin.patch(`/api/users/${made.id}`, { data: { active: false } })).status()).toBe(200)
  expect((await temp.post('/api/login', { data: { username: 'temp.user', password: 'second-pass-2' } })).status()).toBe(401)
  // only the admin manages accounts; nobody can take the built-in name
  expect((await temp.get('/api/users')).status()).toBe(401)
  expect((await admin.post('/api/users', { data: { username: 'admin', name: 'x', role: 'admin', password: 'xxxxxxxx' } })).status()).toBe(400)
  await temp.dispose()
})

test('a VP-level account adds and edits an item; the change log names them', async ({ page }) => {
  await page.goto('/')
  await signIn(page)
  await page.request.post('/api/users', { data: { username: 'sara', name: 'سارة', role: 'vp', password: 'sara-pass-1' } })
  await page.getByRole('button', { name: /المشرف/ }).first().click() // sign out
  await signIn(page, { username: 'sara', password: 'sara-pass-1' })

  await page.locator('#register').getByRole('button', { name: 'إضافة مهمة' }).click()
  await page.getByLabel('المهمة / الفعالية', { exact: true }).fill('مهمة اختبار')
  // one classification only (31 Oct 2026): no separate category any more
  const kind = page.getByLabel('النوع', { exact: true })
  await expect(kind.locator('option', { hasText: 'إعلان داخلي' })).toHaveCount(1)
  await kind.selectOption('news')
  await expect(page.getByLabel('الفئة', { exact: true })).toHaveCount(0)
  await page.getByLabel('المسؤول', { exact: true }).fill('منصور')
  await page.getByRole('button', { name: 'إضافة', exact: true }).click()
  await expect(page.locator('table').getByText('مهمة اختبار')).toBeVisible()

  await page.locator('table').getByText('مهمة اختبار').click()
  await page.getByLabel('المسؤول', { exact: true }).fill('فريق الاتصال')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()

  // the change log is the admin's only, on the page and in the API
  await expect(page.locator('#activity')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'سجل التعديلات' })).toHaveCount(0)
  expect((await page.request.get('/api/audit')).status()).toBe(401)

  await page.getByRole('button', { name: /سارة/ }).first().click() // sign out
  await signIn(page)
  await expect(page.locator('#activity')).toContainText('سارة غيّر المسؤول في البند «مهمة اختبار»')
})

test('a team account updates only the team\u2019s fields', async ({ page, request }) => {
  await apiSignIn(request)
  expect((await request.post('/api/users', { data: { username: 'noor', name: 'نور (الفريق)', role: 'team', password: 'noor-pass-1' } })).status()).toBe(201)
  await page.goto('/')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  // (renamed later by the live-update test)
  const name = 'فيديو جيرا'
  // the team's columns are editable, the VP's are plain text
  await expect(page.getByLabel(`الجهد — ${name}`, { exact: true })).toHaveJSProperty('tagName', 'SELECT')
  await expect(page.getByLabel(`الحالة — ${name}`, { exact: true })).toHaveJSProperty('tagName', 'SELECT')
  await expect(page.getByLabel(`درجة الأهمية — ${name}`, { exact: true })).toHaveJSProperty('tagName', 'SPAN')
  // anyone signed in comments straight from the table
  await expect(page.getByLabel(`تعليق جديد — ${name}`, { exact: true })).toHaveJSProperty('tagName', 'INPUT')
  await expect(page.getByLabel(`جاهز للإطلاق — ${name}`, { exact: true })).toBeEnabled()
  // no adding, deleting or dragging
  await expect(page.getByRole('button', { name: 'إضافة مهمة أو فعالية' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^تغيير ترتيب/ })).toHaveCount(0)
  await page.getByLabel(`نسبة الإنجاز — ${name}`, { exact: true }).selectOption('40')
  await expect.poll(async () => (await tasksOf(request)).find((t) => t.title === name)!.progress).toBe(40)
  // the form: the VP's part is locked, the team's part saves
  await page.locator('table').getByRole('button', { name }).click()
  await expect(page.getByRole('heading', { name: 'تحديث حقول الفريق' })).toBeVisible()
  await expect(page.getByLabel('المهمة / الفعالية', { exact: true })).toBeDisabled()
  await expect(page.getByLabel('النوع', { exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'حذف', exact: true })).toHaveCount(0)
  await page.getByLabel('المسؤول', { exact: true }).fill('نور')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect.poll(async () => (await tasksOf(request)).find((t) => t.title === name)!.owner).toBe('نور')
  // and the server holds the line
  const id = (await tasksOf(request)).find((t) => t.title === name)!.id
  const team = page.request
  expect((await team.patch(`/api/tasks/${id}`, { data: { priority: 9 } })).status()).toBe(403)
  expect((await team.patch(`/api/tasks/${id}`, { data: { notes: 'x' } })).status()).toBe(403)
  expect((await team.post('/api/tasks', { data: { title: 'من الفريق' } })).status()).toBe(403)
  expect((await team.post(`/api/tasks/${id}/move`, { data: { to: 1 } })).status()).toBe(403)
  expect((await team.delete(`/api/tasks/${id}`)).status()).toBe(403)
  expect((await team.patch(`/api/tasks/${id}`, { data: { status: 'on-track', effort: 3 } })).status()).toBe(200)
})

test('a VP-level account deletes an item; settings need the admin', async ({ page, request }) => {
  await apiSignIn(request)
  const added = await (await request.post('/api/tasks', { data: { title: 'بند للحذف' } })).json()
  await request.post('/api/users', { data: { username: 'deleter', name: 'محرر', role: 'vp', password: 'del-pass-1' } })

  await page.goto('/')
  await signIn(page, { username: 'deleter', password: 'del-pass-1' })
  await page.locator('table').getByRole('button', { name: 'بند للحذف' }).click()
  await page.getByRole('button', { name: 'حذف', exact: true }).click()
  await page.getByRole('button', { name: 'نعم، احذف' }).click()
  await expect(page.locator('table').getByText('بند للحذف')).toHaveCount(0)
  expect((await tasksOf(request)).some((t) => t.id === added.id)).toBe(false)
  // an editor is not the admin
  expect((await page.request.put('/api/settings', { data: { weeklyCapacity: 30 } })).status()).toBe(401)
  expect((await page.request.get('/api/backup')).status()).toBe(401)
  expect((await request.put('/api/settings', { data: { weeklyCapacity: 30 } })).status()).toBe(200)
})

test('a save in one tab shows up live in another', async ({ browser }) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  await a.goto('/')
  await b.goto('/')
  await expect(b.getByText('مباشر', { exact: true })).toBeVisible()
  await apiSignIn(a.request)
  const t = (await tasksOf(a.request)).find((x) => x.title === 'فيديو جيرا')!
  await a.request.patch(`/api/tasks/${t.id}`, { data: { title: 'فيديو جيرا محدّث' } })
  await expect(b.locator('table').getByText('فيديو جيرا محدّث')).toBeVisible({ timeout: 10_000 })
})

test('admin can download a full backup and a tasks spreadsheet', async ({ page, request }) => {
  expect((await request.get('/api/backup')).status()).toBe(401)
  expect((await request.get('/api/backup/tasks.csv')).status()).toBe(401)

  await page.goto('/')
  await signIn(page)

  const [json] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /نسخة احتياطية كاملة/ }).click()])
  expect(json.suggestedFilename()).toMatch(/^vp-dashboard-backup-\d{4}-\d{2}-\d{2}\.json$/)
  const backup = JSON.parse(readFileSync(await json.path(), 'utf8'))
  expect(backup.tasks.length).toBeGreaterThan(0)
  expect(backup.settings.labels.length).toBe(5)
  expect(Array.isArray(backup.audit)).toBe(true)
  // accounts and password hashes are never in a backup file
  expect(JSON.stringify(backup)).not.toContain('scrypt$')

  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Excel/ }).click()])
  const text = readFileSync(await csv.path(), 'utf8')
  expect(text.charCodeAt(0)).toBe(0xfeff)
  expect(text).toContain('النوع')
  expect(text).toContain('اليوم الرقمي')
})

test('an overdue task stays visible with a badge and a count', async ({ page, request }) => {
  await apiSignIn(request)
  await request.post('/api/tasks', { data: { title: 'مهمة متأخرة للاختبار', priority: 9, urgency: 9, effort: 6, progress: 30, start: iso(-60), end: iso(-10) } })
  await page.goto('/')
  await expect(page.locator('table').getByText('مهمة متأخرة للاختبار')).toBeVisible()
  await expect(page.locator('table tr', { hasText: 'مهمة متأخرة للاختبار' }).getByText(/متأخرة \d|متأخرة [٠-٩]/)).toBeVisible()
  const tile = page.locator('#top dl > div').filter({ has: page.locator('dt', { hasText: /^متأخرة$/ }) })
  await expect(tile.locator('dd')).not.toHaveText('٠')
  await expect(page.locator('#timeline').getByText('مهمة متأخرة للاختبار')).toBeVisible()
})

test('team saves keep the VP draft flag; the VP confirms it', async ({ request, playwright }) => {
  await apiSignIn(request, { username: 'noor', password: 'noor-pass-1' })
  const [first, second] = (await tasksOf(request)).filter((t) => t.draft)
  // a team save: the draft flag stays, and the team can't clear it
  expect((await request.patch(`/api/tasks/${first.id}`, { data: { progress: 15 } })).status()).toBe(200)
  expect((await request.patch(`/api/tasks/${first.id}`, { data: { draft: false } })).status()).toBe(403)
  const after = (await tasksOf(request)).find((t) => t.id === first.id)!
  expect(after.draft).toBe(true)
  expect(after.updatedBy).toBe('نور (الفريق)')
  // the VP's own values confirm it; so does the VP's «تأكيد القيم» on its own
  const vp = await playwright.request.newContext({ baseURL: 'http://localhost:3099' })
  await apiSignIn(vp, { username: 'sara', password: 'sara-pass-1' })
  await vp.patch(`/api/tasks/${first.id}`, { data: { priority: 3, draft: false } })
  await vp.patch(`/api/tasks/${second.id}`, { data: { draft: false } })
  const now = await tasksOf(request)
  expect(now.find((t) => t.id === first.id)!.draft).toBe(false)
  expect(now.find((t) => t.id === second.id)!.draft).toBe(false)
  await vp.dispose()
})

test('admin settings being typed survive someone else saving a task', async ({ page, request }) => {
  await page.goto('/')
  await signIn(page)
  await page.getByLabel('اسم أخرى', { exact: true }).fill('مستوى قيد الكتابة')
  await apiSignIn(request, { username: 'sara', password: 'sara-pass-1' })
  await request.patch(`/api/tasks/${(await tasksOf(request))[0].id}`, { data: { owner: `x-${Date.now()}` } })
  await page.waitForTimeout(1500)
  await expect(page.getByLabel('اسم مستوى قيد الكتابة', { exact: true })).toHaveValue('مستوى قيد الكتابة')
})

test('a downloaded backup can be restored', async ({ page }) => {
  await page.goto('/')
  await signIn(page)
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /نسخة احتياطية كاملة/ }).click()])
  const file = await dl.path()
  const before = JSON.parse(readFileSync(file, 'utf8')).tasks.map((t: { title: string }) => t.title).sort()
  // change the board, then restore
  const added = await page.request.post('/api/tasks', { data: { title: 'ستختفي بعد الاسترجاع' } })
  expect(added.status()).toBe(201)
  await page.locator('#restore-file').setInputFiles(file)
  await page.getByRole('button', { name: 'نعم، استرجع' }).click()
  await expect(page.getByText('تم الاسترجاع من النسخة الاحتياطية')).toBeVisible()
  const now = (await tasksOf(page.request)).map((t) => t.title as string).sort()
  expect(now).toEqual(before)
  // accounts are untouched by a restore
  expect((await (await page.request.get('/api/users')).json()).some((u: { username: string }) => u.username === 'vp')).toBe(true)
})

test('two quick saves in a row both reach another open screen', async ({ browser }) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  await b.goto('/')
  await expect(b.getByText('مباشر', { exact: true })).toBeVisible()
  await apiSignIn(a.request)
  const t = (await tasksOf(a.request))[0]
  await a.request.post(`/api/tasks/${t.id}/comments`, { data: { body: 'أولى' } })
  await a.request.post(`/api/tasks/${t.id}/comments`, { data: { body: 'الثانية' } })
  await expect(b.getByLabel(`آخر تعليق — ${t.title}`)).toContainText('الثانية', { timeout: 10_000 })
})

test('the VP edits importance, urgency, date and notes straight from the table', async ({ page, request }) => {
  await page.goto('/')
  await signIn(page, { username: 'vp', password: 'vp-pass-123' })
  const name = 'فيديو الدرونز'
  await page.getByLabel(`درجة الأهمية — ${name}`).selectOption('3')
  await page.getByLabel(`مستوى الاستعجال — ${name}`).selectOption('9')
  await page.getByLabel(`النوع — ${name}`).selectOption('launch')
  await page.getByLabel(`تاريخ الإطلاق المخطط — ${name}`).fill('2026-12-01')
  await page.getByLabel(`تعليق جديد — ${name}`).fill('بعد اعتماد السيناريو')
  await page.getByLabel(`تعليق جديد — ${name}`).press('Enter')
  await expect
    .poll(async () => {
      const t = (await tasksOf(request)).find((x) => x.title === name)!
      const last = (await commentsOf(request, t.id as string)).at(-1)
      return [t.priority, t.urgency, t.kind, t.end, t.updatedBy, last?.body, last?.by].join('|')
    })
    .toBe('3|9|launch|2026-12-01|نائب الرئيس|بعد اعتماد السيناريو|نائب الرئيس')
  // undated items are listed under the timeline instead of being guessed
  await expect(page.locator('#timeline')).toContainText('بلا تاريخ')
})

test('matrix bubbles are numbered like the table, with a numbered key beside them', async ({ page }) => {
  await page.goto('/')
  const key = page.getByRole('list', { name: 'أرقام البنود في المصفوفة' })
  // the VP's own list keeps its numbering: item 9 is the CEO's visit
  await expect(key.getByRole('button', { name: /^٩ زيارة الرئيس لجامعة الأميرة نورة/ })).toBeVisible()
  await expect(page.locator('table tr', { hasText: 'زيارة الرئيس لجامعة الأميرة نورة' }).locator('td').first()).toHaveText('٩')
  await expect(page.locator('#matrix svg g[role="button"]', { hasText: '٩' }).first()).toBeVisible()
})

test('every item is in the matrix and on the timeline; awards sit at the president level', async ({ page, request }) => {
  const tasks = await tasksOf(request)
  expect(tasks.find((t) => t.title === 'جائزة أزري')?.label).toBe('ceo')
  expect(tasks.find((t) => t.title === 'جوائز Gartner')!.label).toBe('ceo')
  await page.goto('/')
  // every item has a numbered bubble: the unscored ones wait in the tray under the plot
  // complete and cancelled items aren't on the matrix
  const open = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled' && !(!t.status && (t.progress as number) >= 100))
  await expect(page.locator('#matrix svg g[role="button"]')).toHaveCount(open.length)
  await expect(page.getByRole('group', { name: 'مصفوفة المهام حسب درجة الأهمية ومستوى الاستعجال' })).toContainText('لم تُقيَّم بعد')
  await expect(page.getByRole('list', { name: 'أرقام البنود في المصفوفة' }).getByRole('listitem')).toHaveCount(open.length)
  // the legend has the colours only
  await expect(page.locator('#matrix')).not.toContainText('الجهد غير محدد')
  await expect(page.locator('#matrix')).not.toContainText('بانتظار الموافقة')
  // undated items get their own row on the timeline
  await expect(page.getByLabel('بنود بلا تاريخ').getByRole('button', { name: 'جائزة أزري' })).toBeVisible()
})

test('the colour is worked out from the date and «جاهز للإطلاق»; complete, stopped and cancelled are chosen', async ({ page, request }) => {
  await apiSignIn(request)
  const t = async (title: string, data: Record<string, unknown>) => (await request.post('/api/tasks', { data: { title, owner: 'نور', ...data } })).json()
  const past = await t('بند فات موعده', { end: iso(-2) })
  const soon = await t('بند موعده قريب', { end: iso(5) })
  const far = await t('بند موعده بعيد', { end: iso(30) })
  const ready = await t('بند قريب وجاهز', { end: iso(5), ready: true })
  // no planned date and no expected time: grey «بلا تاريخ»; an expected time gives an estimated date
  const undated = await t('بند بلا تاريخ', {})
  const estimated = await t('بند بمدة متوقعة', { expectation: 'q' })
  await page.goto('/')
  const colour = (title: string) => page.locator('table tr', { hasText: title }).locator('td').first().locator('[title]')
  await expect(colour('بند فات موعده')).toHaveAttribute('title', 'متأخرة')
  await expect(colour('بند موعده قريب')).toHaveAttribute('title', 'متأخرة قليلًا')
  await expect(colour('بند موعده بعيد')).toHaveAttribute('title', 'على المسار')
  await expect(colour('بند قريب وجاهز')).toHaveAttribute('title', 'على المسار')
  await expect(colour('بند بلا تاريخ')).toHaveAttribute('title', 'بلا تاريخ')
  await expect(colour('بند بمدة متوقعة')).toHaveAttribute('title', 'على المسار')
  await expect(page.getByRole('group', { name: 'تصفية حسب الحالة' }).getByRole('button', { name: /^بلا تاريخ/ })).toBeVisible()
  // the rule is in the legend
  await expect(page.locator('#matrix')).toContainText('أحمر إذا فات التاريخ ولم يُعلَّم «جاهز للإطلاق»')
  // the admin's «أيام التنبيه قبل الموعد»: 3 days, so 5 days away is green
  expect((await request.put('/api/settings', { data: { warnDays: 3 } })).status()).toBe(200)
  await expect(colour('بند موعده قريب')).toHaveAttribute('title', 'على المسار')
  expect((await request.put('/api/settings', { data: { warnDays: 10 } })).status()).toBe(200)
  for (const x of [past, soon, far, ready, undated, estimated]) await request.delete(`/api/tasks/${x.id}`)

  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  const name = 'فيديو الذكاء الاصطناعي'
  const status = page.getByLabel(`الحالة — ${name}`, { exact: true })
  // the menu: the worked-out status, or complete, stopped, cancelled
  await expect(status).toHaveValue('')
  await expect(status.locator('option')).toHaveCount(4)
  // complete is always green, and fills the progress
  await status.selectOption('done')
  await expect
    .poll(async () => {
      const t = (await tasksOf(request)).find((x) => x.title === name)!
      return `${t.status}|${t.progress}`
    })
    .toBe('done|100')
  // once complete, it leaves the matrix and the list beside it
  await expect(page.getByRole('list', { name: 'أرقام البنود في المصفوفة' }).getByRole('button', { name: new RegExp(name) })).toHaveCount(0)
  await expect(page.locator('#matrix')).toContainText('البنود المكتملة والملغاة لا تظهر هنا')
  expect((await page.request.patch(`/api/tasks/${(await tasksOf(request))[0].id}`, { data: { status: 'nope' } })).status()).toBe(400)
})

test('a VP-level account drags the list beside the matrix to change the order and the numbers', async ({ page, request }) => {
  await page.goto('/')
  await signIn(page, { username: 'sara', password: 'sara-pass-1' })
  const key = page.getByRole('list', { name: 'أرقام البنود في المصفوفة' })
  // an earlier test completed item 3, which takes it off the matrix: open it again for this one
  await apiSignIn(request)
  const third = (await tasksOf(request)).find((t) => t.title === 'فيديو الذكاء الاصطناعي')!
  await request.patch(`/api/tasks/${third.id}`, { data: { status: '', progress: 0 } })
  const order = async () => (await tasksOf(request)).sort((a, b) => (a.position as number) - (b.position as number)).map((t) => t.title as string)
  const before = await order()
  // keyboard: the up arrow on item 3's grip makes it item 2
  await key.getByRole('button', { name: `تغيير ترتيب «${before[2]}»` }).press('ArrowUp')
  await expect.poll(order).toEqual([before[0], before[2], before[1], ...before.slice(3)])
  // the table (in list order, every status shown) and the bubbles follow
  await page.getByRole('button', { name: 'كل الحالات' }).click()
  const row2 = page.locator('table tbody tr').nth(1)
  await expect(row2.locator('td').first()).toHaveText('٢')
  await expect(row2).toContainText(before[2])
  await expect(key.getByRole('button', { name: new RegExp(`^٢ ${before[2]}`) })).toBeVisible()

  // mouse: drag item 1 below item 4 (the list back in view after the table's filter)
  const now = await order()
  await key.getByRole('listitem').nth(3).scrollIntoViewIfNeeded()
  const grip = (await key.getByRole('button', { name: `تغيير ترتيب «${now[0]}»` }).boundingBox())!
  const target = (await key.getByRole('listitem').nth(3).boundingBox())!
  const x = grip.x + grip.width / 2
  const y0 = grip.y + grip.height / 2
  const y1 = target.y + target.height * 0.8
  await page.mouse.move(x, y0)
  await page.mouse.down()
  // a hand-paced drag: the list reorders frame by frame
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(x, y0 + ((y1 - y0) * i) / 20)
    await page.waitForTimeout(16)
  }
  await page.mouse.up()
  await expect.poll(async () => (await order()).indexOf(now[0])).toBe(3)
  // numbers stay 1…n with no gaps
  const positions = (await tasksOf(request)).map((t) => t.position as number).sort((a, b) => a - b)
  expect(positions).toEqual(positions.map((_, i) => i + 1))
})

test('the timeline can switch to a month calendar', async ({ page, request }) => {
  await apiSignIn(request)
  await request.post('/api/tasks', { data: { title: 'فعالية في التقويم', kind: 'event', end: iso(0) } })
  await page.goto('/')
  const tl = page.locator('#timeline')
  await tl.getByRole('tab', { name: 'تقويم' }).click()
  const cal = tl.getByRole('region', { name: /^تقويم/ })
  // the calendar: the CEO's items red, events green, the rest by level (the timeline: by status)
  await expect(tl.getByLabel('دليل الألوان')).toContainText('الرئيس التنفيذي')
  await expect(tl.getByLabel('دليل الألوان')).toContainText('فعالية')
  const chip = cal.getByRole('button', { name: 'فعالية في التقويم' })
  await expect(chip).toHaveCSS('border-inline-start-color', 'rgb(21, 162, 96)')
  await expect(cal.getByRole('button', { name: 'فعالية في التقويم' })).toBeVisible()
  await tl.getByRole('button', { name: 'الشهر التالي' }).click()
  await expect(cal.getByRole('button', { name: 'فعالية في التقويم' })).toHaveCount(0)
  await tl.getByRole('button', { name: 'اليوم', exact: true }).click()
  await cal.getByRole('button', { name: 'فعالية في التقويم' }).click()
  await expect(page.getByLabel('المهمة / الفعالية', { exact: true })).toHaveValue('فعالية في التقويم')
  // the choice is remembered on this browser
  await page.reload()
  await expect(page.locator('#timeline').getByRole('tab', { name: 'تقويم' })).toHaveAttribute('aria-selected', 'true')
})

test('the calendar shows a whole year, and exports as a PDF', async ({ page }) => {
  await page.goto('/')
  const tl = page.locator('#timeline')
  await tl.getByRole('tab', { name: 'تقويم' }).click()
  await tl.getByRole('tab', { name: 'سنة' }).click()
  const year = new Date().getFullYear()
  const cal = tl.getByRole('region', { name: /^تقويم/ })
  // January to December, each with its items listed under the month
  await expect(cal.locator('section')).toHaveCount(12)
  await expect(cal.locator('section').first()).toHaveAccessibleName(/^يناير/)
  const thisMonth = cal.locator('section').nth(new Date().getMonth())
  await expect(thisMonth.getByRole('button', { name: /فعالية في التقويم/ })).toBeVisible()
  // the PDF: a real file, for visitors too
  const [pdf] = await Promise.all([page.waitForEvent('download'), tl.getByRole('button', { name: 'تصدير PDF' }).click()])
  expect(pdf.suggestedFilename()).toBe(`vp-calendar-${year}.pdf`)
  expect(readFileSync(await pdf.path()).subarray(0, 5).toString()).toBe('%PDF-')
  // clicking a month's name opens it
  await cal.locator('section').nth(0).getByRole('button', { name: 'يناير' }).click()
  await expect(tl.getByRole('tab', { name: 'شهر' })).toHaveAttribute('aria-selected', 'true')
  await expect(tl.getByRole('heading', { name: new RegExp('يناير') })).toBeVisible()
})

test('the team marks an item ready for launch: a star by it, and a tile that lists the ready ones', async ({ page, request }) => {
  const name = 'فيديو الدرونز'
  const ready = async () => (await tasksOf(request)).find((t) => t.title === name)!.ready
  await page.goto('/')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  const tile = page.locator('#top dl > div').filter({ has: page.locator('dt', { hasText: 'جاهزة للإطلاق' }) })
  await expect(tile.locator('dd')).toHaveText('٠')
  // tick it straight in the table, as a team account
  await page.getByLabel(`جاهز للإطلاق — ${name}`, { exact: true }).check()
  await expect.poll(ready).toBe(true)
  await expect(tile.locator('dd')).toHaveText('١')
  // a star next to it in the table and in the list beside the matrix
  await expect(page.locator('table tr', { hasText: name }).locator('[title="جاهز للإطلاق"]')).toHaveCount(1)
  await expect(page.getByRole('list', { name: 'أرقام البنود في المصفوفة' }).getByRole('button', { name: new RegExp(`${name}.*جاهز للإطلاق`) })).toHaveCount(1)
  // the tile shows just the ready items, until «عرض الكل»
  await tile.getByRole('link').click()
  await expect(page.locator('table tbody tr')).toHaveCount(1)
  await page.getByRole('button', { name: 'عرض الكل' }).click()
  await expect.poll(async () => page.locator('table tbody tr').count()).toBeGreaterThan(1)
  // the form shows it ticked; unticking takes the star away
  await page.locator('table').getByRole('button', { name, exact: true }).click()
  const box = page.getByRole('checkbox', { name: 'جاهز للإطلاق', exact: true })
  await expect(box).toBeChecked()
  await box.uncheck()
  await page.getByLabel('المسؤول', { exact: true }).fill('نور')
  // it is overdue, and the VP's comment isn't the team's reason: the team writes one first
  await page.locator('#t-comment').fill('ننتظر موعدًا جديدًا من مكتب الرئيس')
  await page.getByRole('button', { name: 'إضافة تعليق' }).click()
  await expect(page.getByRole('list', { name: 'تعليقات البند' })).toContainText('ننتظر موعدًا جديدًا')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect.poll(ready).toBe(false)
  await expect(tile.locator('dd')).toHaveText('٠')
})

test('in the calendar, dragging an item to another day changes its date', async ({ page, request }) => {
  const title = 'فعالية للسحب'
  const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const now = new Date()
  // a day in the same week, so it is always in the grid on screen
  const next = new Date(now)
  next.setDate(now.getDate() + (now.getDay() === 6 ? -1 : 1))
  await apiSignIn(request)
  await request.post('/api/tasks', { data: { title, kind: 'event', end: day(now) } })
  const end = async () => (await tasksOf(request)).find((t) => t.title === title)!.end

  // tall enough that the month and the undated row are both on screen while dragging
  await page.setViewportSize({ width: 1280, height: 1400 })
  await page.goto('/')
  await signIn(page, { username: 'sara', password: 'sara-pass-1' })
  const tl = page.locator('#timeline')
  await tl.getByRole('tab', { name: 'تقويم' }).click()
  await tl.getByRole('tab', { name: 'شهر' }).click()
  await tl.scrollIntoViewIfNeeded()
  const cal = tl.getByRole('region', { name: /^تقويم/ })
  await cal.getByRole('button', { name: title }).dragTo(cal.locator(`[data-day="${day(next)}"]`))
  await expect.poll(end).toBe(day(next))
  await expect(cal.locator(`[data-day="${day(next)}"]`).getByRole('button', { name: title })).toBeVisible()

  // onto «بلا تاريخ بعد»: the date goes; from there onto a day: it comes back
  await cal.getByRole('button', { name: title }).dragTo(tl.getByLabel('بنود بلا تاريخ'))
  await expect.poll(end).toBe('')
  await tl.getByLabel('بنود بلا تاريخ').getByRole('button', { name: title }).dragTo(cal.locator(`[data-day="${day(now)}"]`))
  await expect.poll(end).toBe(day(now))
})

/* ---------- the audit fixes (5 Nov 2026) ---------- */
const BASE = 'http://localhost:3099'

test('deleting from the drawer closes it, and nothing becomes a new item', async ({ page, request }) => {
  await apiSignIn(request)
  const title = 'بند يُحذف من النافذة'
  await request.post('/api/tasks', { data: { title } })
  await page.goto('/')
  await signIn(page)
  await page.locator('table').getByRole('button', { name: title, exact: true }).click()
  await page.getByRole('button', { name: 'حذف', exact: true }).click()
  await page.getByRole('button', { name: 'نعم، احذف' }).click()
  await expect(page.getByRole('heading', { name: 'مهمة أو فعالية جديدة' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'نعم، احذف' })).toHaveCount(0)
  await expect(page.locator('#t-title')).toHaveCount(0)
  expect((await tasksOf(request)).some((t) => t.title === title)).toBe(false)
})

test('an item deleted on another screen while open is never saved back as a new one', async ({ page, request }) => {
  await apiSignIn(request)
  const title = 'بند يُحذف من شاشة أخرى'
  const made = await (await request.post('/api/tasks', { data: { title } })).json()
  await page.goto('/')
  await signIn(page)
  await page.locator('table').getByRole('button', { name: title, exact: true }).click()
  await page.locator('#t-title').fill(`${title} معدّل`)
  expect((await request.delete(`/api/tasks/${made.id}`)).status()).toBe(204)
  await expect(page.getByText('حُذف هذا البند، فلا يمكن حفظ التغييرات عليه')).toBeVisible()
  await expect(page.getByRole('button', { name: 'حفظ', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'إغلاق' }).last().click()
  expect((await tasksOf(request)).some((t) => String(t.title).startsWith(title))).toBe(false)
})

test('a save sends only what was changed, so an edit made meanwhile on another screen stays', async ({ page, request }) => {
  await apiSignIn(request)
  const title = 'بند يعدّله شخصان'
  const made = await (await request.post('/api/tasks', { data: { title, notes: 'الملاحظة الأولى' } })).json()
  await page.goto('/')
  await signIn(page)
  await page.locator('table').getByRole('button', { name: title, exact: true }).click()
  // someone else changes the notes while this drawer is open
  await request.patch(`/api/tasks/${made.id}`, { data: { notes: 'ملاحظة من شاشة أخرى' } })
  await page.getByLabel('المسؤول', { exact: true }).fill('سلمى')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect.poll(async () => (await tasksOf(request)).find((t) => t.id === made.id)!.owner).toBe('سلمى')
  expect((await tasksOf(request)).find((t) => t.id === made.id)!.notes).toBe('ملاحظة من شاشة أخرى')
})

test('signing out ends the session on the server, so a copied cookie stops working', async ({ playwright }) => {
  const a = await playwright.request.newContext({ baseURL: BASE })
  await apiSignIn(a)
  const b = await playwright.request.newContext({ baseURL: BASE, storageState: { cookies: (await a.storageState()).cookies, origins: [] } })
  expect((await (await b.get('/api/state')).json()).user).not.toBeNull()
  await a.post('/api/logout')
  expect((await (await b.get('/api/state')).json()).user).toBeNull()
  expect((await b.patch('/api/tasks/x', { data: { owner: 'x' } })).status()).toBe(401)
  // a garbled cookie is just a visitor, never an error
  const c = await playwright.request.newContext({ baseURL: BASE, extraHTTPHeaders: { cookie: 'vp_session=%E0%A4%A' } })
  const st = await c.get('/api/state')
  expect(st.status()).toBe(200)
  expect((await st.json()).user).toBeNull()
  await Promise.all([a.dispose(), b.dispose(), c.dispose()])
})

test('a new password for one’s own account keeps this browser signed in and signs the others out', async ({ request, playwright }) => {
  await apiSignIn(request)
  const boss = await (await request.post('/api/users', { data: { username: 'boss', name: 'مشرف ثان', role: 'admin', password: 'boss-pass-1' } })).json()
  const here = await playwright.request.newContext({ baseURL: BASE })
  const there = await playwright.request.newContext({ baseURL: BASE })
  await apiSignIn(here, { username: 'boss', password: 'boss-pass-1' })
  await apiSignIn(there, { username: 'boss', password: 'boss-pass-1' })
  expect((await here.patch(`/api/users/${boss.id}`, { data: { password: 'boss-pass-2' } })).status()).toBe(200)
  expect((await here.get('/api/users')).status()).toBe(200)
  expect((await there.get('/api/users')).status()).toBe(401)
  // the change log names who made the change
  const log = await (await request.get('/api/audit?limit=5')).json()
  expect(log.some((e: { field: string; by: string; entityTitle: string }) => e.field === 'user' && e.entityTitle === 'مشرف ثان' && e.by === 'مشرف ثان')).toBe(true)
  await Promise.all([here.dispose(), there.dispose()])
})

test('each account has its own name, and the names the system writes are reserved', async ({ request }) => {
  await apiSignIn(request)
  const add = (username: string, name: string) => request.post('/api/users', { data: { username, name, role: 'team', password: 'some-pass-1' } })
  const reserved = await add('fake.admin', 'المشرف')
  expect(reserved.status()).toBe(400)
  expect((await reserved.json()).error).toContain('يستخدمه النظام')
  expect((await add('twin.one', 'ريم')).status()).toBe(201)
  expect((await add('twin.two', ' ريم ')).status()).toBe(400)
  const other = await (await add('twin.three', 'ريما')).json()
  expect((await request.patch(`/api/users/${other.id}`, { data: { name: 'ريم' } })).status()).toBe(400)
  expect((await request.patch(`/api/users/${other.id}`, { data: { name: 'ريما' } })).status()).toBe(200)
})

test('impossible dates are refused, and unknown API paths answer in JSON', async ({ request }) => {
  await apiSignIn(request)
  const id = (await tasksOf(request))[0].id
  const bad = await request.patch(`/api/tasks/${id}`, { data: { end: '2026-02-31' } })
  expect(bad.status()).toBe(400)
  expect((await bad.json()).error).toBe('تاريخ الإطلاق المخطط: تاريخ غير صالح.')
  expect((await request.patch(`/api/tasks/${id}`, { data: { start: '2028-02-29' } })).status()).toBe(200)
  const nope = await request.get('/api/nothing-here')
  expect(nope.status()).toBe(404)
  expect(nope.headers()['content-type']).toContain('application/json')
  const broken = await request.post('/api/login', { headers: { 'content-type': 'application/json' }, data: '{not json' })
  expect(broken.status()).toBe(400)
  expect((await broken.json()).error).toBeTruthy()
})

test('the page is served with security headers', async ({ request }) => {
  const h = (await request.get('/')).headers()
  expect(h['content-security-policy']).toContain("default-src 'self'")
  expect(h['content-security-policy']).toContain("frame-ancestors 'self'")
  expect(h['x-content-type-options']).toBe('nosniff')
  expect(h['referrer-policy']).toBe('same-origin')
})

test('the spreadsheet keeps formula-like text as plain text', async ({ request }) => {
  await apiSignIn(request)
  const made = await (await request.post('/api/tasks', { data: { title: 'بند بصيغة', owner: '=HYPERLINK("http://x")' } })).json()
  const csv = await (await request.get('/api/backup/tasks.csv')).text()
  expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`)
  expect(csv).not.toMatch(/(^|,)=HYPERLINK/m)
  await request.delete(`/api/tasks/${made.id}`)
})

test('a restore keeps who changed each item last, and refuses a file with a repeated id', async ({ request }) => {
  await apiSignIn(request)
  const backup = await (await request.get('/api/backup')).json()
  const twice = { ...backup, tasks: [...backup.tasks, backup.tasks[0]] }
  const refused = await request.post('/api/backup/restore', { data: twice })
  expect(refused.status()).toBe(400)
  expect((await refused.json()).error).toContain('بالمعرّف نفسه')
  expect((await request.post('/api/backup/restore', { data: backup })).status()).toBe(200)
  const after = await tasksOf(request)
  for (const t of backup.tasks) {
    const now = after.find((x) => x.id === t.id)!
    expect(now.updatedBy).toBe(t.updatedBy)
    expect(now.updatedAt).toBe(t.updatedAt)
  }
})

test('account changes are never replayed from the change log', async ({ request }) => {
  await apiSignIn(request)
  const u = await (await request.post('/api/users', { data: { username: 'gone.soon', name: 'سيُحذف', role: 'team', password: 'gone-pass-1' } })).json()
  await request.delete(`/api/users/${u.id}`)
  const entry = (await (await request.get('/api/audit?limit=10')).json()).find((e: { field: string; action: string; entityId: string }) => e.field === 'user' && e.action === 'delete' && e.entityId === u.id)
  expect(entry).toBeTruthy()
  const r = await request.post(`/api/audit/${entry.id}/restore`)
  expect(r.status()).toBe(400)
  expect((await (await request.get('/api/users')).json()).some((x: { username: string }) => x.username === 'gone.soon')).toBe(false)
})

test('wrong passwords lock out that account from that address only', async ({ request }) => {
  for (let i = 0; i < 10; i++) expect((await request.post('/api/login', { data: { username: 'lock.me', password: 'wrong' } })).status()).toBe(401)
  expect((await request.post('/api/login', { data: { username: 'lock.me', password: 'wrong' } })).status()).toBe(429)
  // colleagues on the same address still sign in
  expect((await request.post('/api/login', { data: ADMIN })).status()).toBe(200)
})

test('a small nudge of a bubble keeps its values; a real drag changes them', async ({ page, request }) => {
  await apiSignIn(request)
  const title = 'فقاعة للسحب'
  const made = await (await request.post('/api/tasks', { data: { title, priority: 3, urgency: 1, effort: 2 } })).json()
  await page.goto('/')
  await signIn(page)
  const bubble = page.locator(`#matrix svg g[role="button"][aria-label^="${title}:"]`)
  const drag = async (dx: number, dy: number) => {
    await bubble.scrollIntoViewIfNeeded()
    const b = (await bubble.boundingBox())!
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(x + (dx * i) / 10, y + (dy * i) / 10)
    await page.mouse.up()
  }
  await drag(6, 4)
  await page.waitForTimeout(500)
  let t = (await tasksOf(request)).find((x) => x.id === made.id)!
  expect([t.priority, t.urgency]).toEqual([3, 1])
  // urgency grows to the left: a quarter of the plot is about two and a half steps
  const w = (await page.getByRole('group', { name: 'مصفوفة المهام حسب درجة الأهمية ومستوى الاستعجال' }).boundingBox())!.width
  await drag(-w * 0.2, 0)
  await expect.poll(async () => (await tasksOf(request)).find((x) => x.id === made.id)!.urgency as number).toBeGreaterThanOrEqual(3)
  t = (await tasksOf(request)).find((x) => x.id === made.id)!
  expect(t.priority).toBe(3)
  await expect(page.getByText(/^نُقل البند إلى أهمية/)).toBeVisible()
  await request.delete(`/api/tasks/${made.id}`)
})

test('an overdue item turns red by itself, with the overdue badge, until it is ticked ready', async ({ page, request }) => {
  await apiSignIn(request)
  const title = 'بند فات تاريخه'
  // a status chosen by hand before 8 Dec 2026 no longer counts
  const made = await (await request.post('/api/tasks', { data: { title, start: iso(-20), end: iso(-3), status: 'on-track', progress: 30 } })).json()
  await page.goto('/')
  await signIn(page)
  const status = page.getByLabel(`الحالة — ${title}`, { exact: true })
  await expect(status).toHaveValue('')
  await expect(status.locator('option:checked')).toHaveText('متأخرة')
  const row = page.locator('table tr').filter({ hasText: title })
  await expect(row.getByText('متأخرة ٣ أيام')).toBeVisible()
  await page.locator('table').getByRole('button', { name: title, exact: true }).click()
  await expect(page.locator('#t-status option:checked')).toHaveText('متأخرة (تلقائي)')
  await page.keyboard.press('Escape')
  // ticked ready: never red or orange
  await request.patch(`/api/tasks/${made.id}`, { data: { ready: true } })
  await expect(row.getByText('متأخرة ٣ أيام')).toHaveCount(0)
  await expect(status.locator('option:checked')).toHaveText('على المسار')
  await request.delete(`/api/tasks/${made.id}`)
})

test('on a phone, the timeline opens as the calendar the first time', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ar-SA' })
  const page = await ctx.newPage()
  await page.goto('/')
  await expect(page.locator('#timeline').getByRole('tab', { name: 'تقويم' })).toHaveAttribute('aria-selected', 'true')
  await ctx.close()
})

/* ---------- the 18 Nov 2026 meeting: directions and team notes, outputs, owners, sponsors, parts ---------- */

test('a team account updates the team notes, links, sponsor, actual launch date and «جزء من», but not the VP’s fields', async ({ request, playwright }) => {
  await apiSignIn(request)
  const made = await (await request.post('/api/tasks', { data: { title: 'بند لحقول الفريق', owner: 'نور' } })).json()
  const team = await playwright.request.newContext({ baseURL: BASE })
  await apiSignIn(team, { username: 'noor', password: 'noor-pass-1' })
  const patch = (data: object) => team.patch(`/api/tasks/${made.id}`, { data })
  expect((await patch({ teamNotes: 'بانتظار موافقة المكتب', sponsor: 'عمار', actualEnd: '2026-11-18', links: [{ name: 'الفيديو', url: 'https://drive.google.com/x' }] })).status()).toBe(200)
  expect((await patch({ outputs: ['فيديو'] })).status()).toBe(403)
  expect((await patch({ notes: 'توجيه' })).status()).toBe(403)
  // «جزء من» is the team's too (19 Nov 2026), with the same one-level rules
  const main = (await tasksOf(request)).find((x) => !x.parentId && x.id !== made.id)!
  expect((await patch({ parentId: main.id })).status()).toBe(200)
  expect((await patch({ parentId: made.id })).status()).toBe(400)
  expect((await patch({ parentId: '' })).status()).toBe(200)
  // links must be web addresses
  const bad = await request.patch(`/api/tasks/${made.id}`, { data: { links: [{ name: 'x', url: 'javascript:alert(1)' }] } })
  expect(bad.status()).toBe(400)
  const t = (await tasksOf(request)).find((x) => x.id === made.id)!
  expect([t.teamNotes, t.sponsor, t.actualEnd, (t.links as { url: string }[])[0].url].join('|')).toBe('بانتظار موافقة المكتب|عمار|2026-11-18|https://drive.google.com/x')
  await team.dispose()
  await request.delete(`/api/tasks/${made.id}`)
})

test('the form asks for an owner, and for a reason when an item is red or amber', async ({ page, request, playwright }) => {
  await apiSignIn(request)
  const title = 'بند متأخر قليلًا بلا سبب'
  // orange: five days to go, and not ticked ready
  const made = await (await request.post('/api/tasks', { data: { title, end: iso(5) } })).json()
  // the VP's comment is no reason: the team says why
  const vp = await playwright.request.newContext({ baseURL: 'http://localhost:3099' })
  await apiSignIn(vp, { username: 'vp', password: 'vp-pass-123' })
  expect((await vp.post(`/api/tasks/${made.id}/comments`, { data: { body: 'لماذا تأخر؟' } })).status()).toBe(201)
  await vp.dispose()
  await page.goto('/')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  // the table says what is missing
  const row = page.locator('table tr').filter({ hasText: title })
  await expect(row.getByText('بلا مسؤول')).toBeVisible()
  await expect(page.getByLabel(`تعليق جديد — ${title}`, { exact: true })).toHaveAttribute('placeholder', 'أضف السبب')
  // the form won't save without them
  await page.locator('table').getByRole('button', { name: title, exact: true }).click()
  await expect(page.getByText('هذا البند بالأحمر أو البرتقالي: اكتب السبب في تعليق من الفريق.')).toBeVisible()
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect(page.locator('#t-owner')).toHaveJSProperty('validationMessage', 'اكتب المسؤول عن البند: من يتابعه نائب الرئيس معه.')
  await page.locator('#t-owner').fill('أريج')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'اكتب السبب في تعليق' })).toBeVisible()
  await expect(page.locator('#t-comment')).toBeFocused()
  // the reason is a comment, posted at once
  await page.locator('#t-comment').fill('بانتظار اعتماد التصميم من المكتب')
  await page.getByRole('button', { name: 'إضافة تعليق' }).click()
  await expect(page.getByRole('list', { name: 'تعليقات البند' })).toContainText('بانتظار اعتماد التصميم من المكتب')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect.poll(async () => (await tasksOf(request)).find((t) => t.id === made.id)!.owner).toBe('أريج')
  await expect(row.getByText('بلا مسؤول')).toHaveCount(0)
  await expect(page.getByLabel(`تعليق جديد — ${title}`, { exact: true })).toHaveAttribute('placeholder', 'أضف تعليقًا')
  await request.delete(`/api/tasks/${made.id}`)
})

test('«متوقفة» never turns red, and an actual launch date ends «متأخرة»', async ({ page, request }) => {
  await apiSignIn(request)
  const held = await (await request.post('/api/tasks', { data: { title: 'بند متوقف', owner: 'نور', end: iso(-5), status: 'on-hold' } })).json()
  const late = await (await request.post('/api/tasks', { data: { title: 'بند فات تاريخه وأُطلق', owner: 'نور', end: iso(-5) } })).json()
  await page.goto('/')
  const heldRow = page.locator('table tr').filter({ hasText: 'بند متوقف' })
  const lateRow = page.locator('table tr').filter({ hasText: 'بند فات تاريخه وأُطلق' })
  await expect(heldRow.locator('[title="متوقفة"]')).toHaveCount(1)
  await expect(heldRow.getByText(/^متأخرة /)).toHaveCount(0)
  await expect(lateRow.getByText(/^متأخرة /)).toBeVisible()
  await request.patch(`/api/tasks/${late.id}`, { data: { actualEnd: iso(-1) } })
  await expect(lateRow.getByText(/^متأخرة /)).toHaveCount(0)
  await expect(lateRow.getByText(/^أُطلق في/)).toBeVisible()
  await request.delete(`/api/tasks/${held.id}`)
  await request.delete(`/api/tasks/${late.id}`)
})

test('parts of a bigger launch share its bubble in the matrix and sit under it in the table', async ({ page, request }) => {
  await apiSignIn(request)
  const main = await (await request.post('/api/tasks', { data: { title: 'إطلاق رئيسي للتجربة', owner: 'عامر', priority: 6, urgency: 4 } })).json()
  const p1 = await (await request.post('/api/tasks', { data: { title: 'جزء أول للتجربة', owner: 'عامر', priority: 2, urgency: 2, parentId: main.id } })).json()
  const p2 = await (await request.post('/api/tasks', { data: { title: 'جزء ثان للتجربة', owner: 'عامر', priority: 3, urgency: 1 } })).json()
  expect((await request.patch(`/api/tasks/${p2.id}`, { data: { parentId: main.id } })).status()).toBe(200)
  // one level only
  expect((await request.patch(`/api/tasks/${main.id}`, { data: { parentId: p1.id } })).status()).toBe(400)
  await page.goto('/')
  const svg = page.getByRole('group', { name: 'مصفوفة المهام حسب درجة الأهمية ومستوى الاستعجال' })
  await expect(svg.locator('g[role="button"][aria-label^="جزء أول للتجربة:"]')).toHaveCount(0)
  await expect(svg.locator('g[role="button"][aria-label^="إطلاق رئيسي للتجربة:"]')).toHaveAttribute('aria-label', /يضم بنودًا فرعية: 2/)
  await expect(page.getByRole('list', { name: 'البنود الفرعية لـ «إطلاق رئيسي للتجربة»' }).getByRole('button')).toHaveCount(2)
  // the table: the parts follow their main item, marked as parts
  const titles = await page.locator('table tbody tr td:nth-child(2) button:first-of-type').allTextContents()
  const at = titles.findIndex((x) => x.includes('إطلاق رئيسي للتجربة'))
  expect(titles.slice(at + 1, at + 3).map((x) => x.trim())).toEqual(['جزء أول للتجربة', 'جزء ثان للتجربة'])
  await expect(page.locator('table tr').filter({ hasText: 'جزء أول للتجربة' }).getByLabel('بند فرعي')).toHaveCount(1)
  // deleting the main item keeps its parts, as items of their own
  await request.delete(`/api/tasks/${main.id}`)
  expect((await tasksOf(request)).filter((t) => t.id === p1.id || t.id === p2.id).map((t) => t.parentId)).toEqual(['', ''])
  await request.delete(`/api/tasks/${p1.id}`)
  await request.delete(`/api/tasks/${p2.id}`)
})

test('the VP’s directions, the final output and the team notes keep a history', async ({ page, request }) => {
  await apiSignIn(request)
  const made = await (await request.post('/api/tasks', { data: { title: 'بند بسجل ملاحظات', owner: 'منصور' } })).json()
  await request.patch(`/api/tasks/${made.id}`, { data: { notes: 'التوجيه الأول', outputs: ['فيديو', 'خبر'] } })
  await request.patch(`/api/tasks/${made.id}`, { data: { teamNotes: 'التحديث الأول' } })
  await request.patch(`/api/tasks/${made.id}`, { data: { teamNotes: 'التحديث الثاني' } })
  // visitors see the current state only
  const visitor = await page.request.get(`/api/tasks/${made.id}/history`)
  expect(visitor.status()).toBe(401)
  await page.goto('/')
  await signIn(page)
  await page.locator('table').getByRole('button', { name: 'بند بسجل ملاحظات', exact: true }).click()
  await expect(page.getByRole('group', { name: 'المخرج النهائي المطلوب' }).getByRole('checkbox', { name: 'فيديو' })).toBeChecked()
  await expect(page.getByRole('group', { name: 'المخرج النهائي المطلوب' }).getByRole('checkbox', { name: 'مقال' })).not.toBeChecked()
  // open from the start: the latest update is seen without a click (24 Nov 2026)
  const log = page.locator('details', { hasText: 'سجل التحديثات' })
  await expect(log).toHaveAttribute('open', '')
  await expect(log).toContainText('التحديث الأول')
  await expect(log).toContainText('التحديث الثاني')
  await expect(log).toContainText('توجيه نائب الرئيس، المشرف')
  await request.delete(`/api/tasks/${made.id}`)
})

test('the table filters by sponsor, and output links open from the table', async ({ page, request }) => {
  await apiSignIn(request)
  const a = await (await request.post('/api/tasks', { data: { title: 'بند لراعٍ أول', owner: 'عامر', sponsor: 'راعٍ للتجربة' } })).json()
  const b = await (await request.post('/api/tasks', { data: { title: 'بند لراعٍ آخر', owner: 'عامر', sponsor: 'راعٍ آخر للتجربة' } })).json()
  await request.patch(`/api/tasks/${a.id}`, { data: { links: [{ name: 'العرض', url: 'https://example.com/deck' }] } })
  await page.goto('/')
  await page.getByLabel('تصفية حسب الراعي (المدير العام)', { exact: true }).selectOption('راعٍ للتجربة')
  await expect(page.locator('table tbody tr')).toHaveCount(1)
  const link = page.locator('table tbody tr').getByRole('link', { name: 'العرض' })
  await expect(link).toHaveAttribute('href', 'https://example.com/deck')
  await expect(link).toHaveAttribute('target', '_blank')
  await page.getByLabel('تصفية حسب الراعي (المدير العام)', { exact: true }).selectOption('')
  await expect.poll(async () => page.locator('table tbody tr').count()).toBeGreaterThan(2)
  // the admin manages the output choices
  expect((await page.request.put('/api/settings', { data: { outputs: ['فيديو'] } })).status()).toBe(401)
  const st = await (await request.put('/api/settings', { data: { outputs: ['فيديو', 'عرض تقديمي', 'تقرير'] } })).json()
  expect(st.outputs).toEqual(['فيديو', 'عرض تقديمي', 'تقرير'])
  await request.delete(`/api/tasks/${a.id}`)
  await request.delete(`/api/tasks/${b.id}`)
})

test('a team account sets «جزء من» in the team part of the form', async ({ page, request }) => {
  await apiSignIn(request)
  const main = await (await request.post('/api/tasks', { data: { title: 'إطلاق رئيسي للفريق', owner: 'نور' } })).json()
  const part = await (await request.post('/api/tasks', { data: { title: 'بند يربطه الفريق', owner: 'نور' } })).json()
  await page.goto('/')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  await page.locator('table').getByRole('button', { name: 'بند يربطه الفريق', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'تحديث حقول الفريق' })).toBeVisible()
  // in the team's part, and enabled for a team account
  await expect(page.getByRole('group', { name: 'يحدّثها الفريق' }).getByLabel('جزء من', { exact: true })).toBeEnabled()
  await page.getByLabel('جزء من', { exact: true }).selectOption(main.id)
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect.poll(async () => (await tasksOf(request)).find((t) => t.id === part.id)!.parentId).toBe(main.id)
  await expect(page.locator('table tr').filter({ hasText: 'بند يربطه الفريق' }).getByLabel('بند فرعي')).toHaveCount(1)
  await request.delete(`/api/tasks/${part.id}`)
  await request.delete(`/api/tasks/${main.id}`)
})

/* ---------- weekly review, 24 Nov 2026 ---------- */

test('complete and cancelled items are hidden on a fresh load, and come back from the status filter', async ({ page, request }) => {
  await apiSignIn(request)
  const done = await (await request.post('/api/tasks', { data: { title: 'بند مكتمل للتصفية', owner: 'عامر', status: 'done', progress: 100 } })).json()
  const gone = await (await request.post('/api/tasks', { data: { title: 'بند ملغى للتصفية', owner: 'عامر', end: iso(-10), priority: 7, urgency: 7 } })).json()
  // «ملغاة»: not open, so never late, even with a passed date
  const cancelled = await (await request.patch(`/api/tasks/${gone.id}`, { data: { status: 'cancelled' } })).json()
  expect(cancelled.status).toBe('cancelled')
  await page.goto('/')
  const table = page.locator('table')
  await expect(table.getByText('اليوم الرقمي', { exact: true })).toBeVisible()
  await expect(table.getByText('بند مكتمل للتصفية')).toHaveCount(0)
  await expect(table.getByText('بند ملغى للتصفية')).toHaveCount(0)
  const chips = page.getByRole('group', { name: 'تصفية حسب الحالة' })
  await expect(chips.getByRole('button', { name: /^مكتملة/ })).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByText(/^مخفية:/)).toContainText('ملغاة')
  // ticking «ملغاة» brings it back, grey and without the overdue badge
  await chips.getByRole('button', { name: /^ملغاة/ }).click()
  const row = table.locator('tr', { hasText: 'بند ملغى للتصفية' })
  await expect(row).toBeVisible()
  await expect(row.getByText(/^متأخرة/)).toHaveCount(0)
  await expect(table.getByText('بند مكتمل للتصفية')).toHaveCount(0)
  await page.getByRole('button', { name: 'إظهارها' }).click()
  await expect(table.getByText('بند مكتمل للتصفية')).toBeVisible()
  // off the matrix: no bubble for a cancelled item
  await expect(page.locator('#matrix svg g[role="button"]', { hasText: 'بند ملغى للتصفية' })).toHaveCount(0)
  // a fresh load hides them again
  await page.reload()
  await expect(table.getByText('بند مكتمل للتصفية')).toHaveCount(0)
  await request.delete(`/api/tasks/${done.id}`)
  await request.delete(`/api/tasks/${gone.id}`)
})

test('«عرض حي» is an output to choose, shown in the table and filtered on', async ({ page, request }) => {
  await apiSignIn(request)
  const st = await (await request.get('/api/state')).json()
  // the settings were changed by an earlier test: the admin's list is kept, and can take «عرض حي»
  await request.put('/api/settings', { data: { outputs: [...st.settings.outputs, 'عرض حي'] } })
  const a = await (await request.post('/api/tasks', { data: { title: 'منصة تعرض حيًا', owner: 'ماجد', outputs: ['عرض حي'] } })).json()
  await page.goto('/')
  await page.getByLabel('تصفية حسب المخرج النهائي المطلوب').selectOption('عرض حي')
  await expect(page.locator('table tbody tr')).toHaveCount(1)
  await expect(page.locator('table tbody tr')).toContainText('المخرج: عرض حي')
  await signIn(page)
  await page.locator('table').getByRole('button', { name: 'منصة تعرض حيًا', exact: true }).click()
  await expect(page.getByRole('group', { name: 'المخرج النهائي المطلوب' }).getByRole('checkbox', { name: 'عرض حي' })).toBeChecked()
  await request.delete(`/api/tasks/${a.id}`)
})

test('output links have a type and a draft or final tag', async ({ page, request }) => {
  await apiSignIn(request)
  const a = await (await request.post('/api/tasks', { data: { title: 'بند بروابط مصنفة', owner: 'عامر' } })).json()
  const saved = await (
    await request.patch(`/api/tasks/${a.id}`, {
      data: { links: [{ name: 'فيديو الإطلاق v2', url: 'https://example.com/v2', type: 'فيديو', final: true }, { name: '', url: 'https://example.com/agenda', type: 'أجندة الزيارة' }] },
    })
  ).json()
  expect(saved.links).toEqual([
    { name: 'فيديو الإطلاق v2', url: 'https://example.com/v2', type: 'فيديو', final: true },
    { name: '', url: 'https://example.com/agenda', type: 'أجندة الزيارة', final: false },
  ])
  await page.goto('/')
  const row = page.locator('table tr', { hasText: 'بند بروابط مصنفة' })
  // a label that already says its type isn't repeated («فيديو الإطلاق v2», not «فيديو: فيديو الإطلاق v2»)
  await expect(row.getByRole('link', { name: /^فيديو الإطلاق v2/ })).toContainText('نهائي')
  await expect(row.getByRole('link', { name: /أجندة الزيارة/ })).toContainText('مسودة')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  await page.locator('table').getByRole('button', { name: 'بند بروابط مصنفة', exact: true }).click()
  await expect(page.getByLabel('نوع الرابط ٢')).toHaveValue('أجندة الزيارة')
  await page.getByLabel('حالة الرابط ٢').selectOption('final')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect.poll(async () => ((await tasksOf(request)).find((t) => t.id === a.id)!.links as { final: boolean }[])[1].final).toBe(true)
  await request.delete(`/api/tasks/${a.id}`)
})

test('ready for launch before the coordination is done saves, with a warning until it is done', async ({ page, request }) => {
  await apiSignIn(request)
  const a = await (await request.post('/api/tasks', { data: { title: 'إطلاق بلا تنسيق', owner: 'نور' } })).json()
  await request.patch(`/api/tasks/${a.id}`, { data: { stakeholders: [{ name: 'مكتب الرئيس' }, { name: 'الاتصال المؤسسي' }] } })
  await page.goto('/')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  const row = page.locator('table tr', { hasText: 'إطلاق بلا تنسيق' })
  await row.getByLabel('جاهز للإطلاق — إطلاق بلا تنسيق').check()
  // never a block: it is saved, and a message says what is missing
  await expect(page.getByRole('alert').filter({ hasText: 'تنبيه' })).toContainText('لم يتم التنسيق مع الاتصال المؤسسي')
  await expect.poll(async () => (await tasksOf(request)).find((t) => t.id === a.id)!.ready).toBe(true)
  await expect(row).toContainText('لم يتم التنسيق مع الاتصال المؤسسي')
  await expect(row).toContainText('جهات معنية لم تؤكد: ٢ من ٢')
  // the weekly review's quick filter
  await page.getByRole('button', { name: /^جاهزة مع تنبيهات/ }).click()
  await expect(page.locator('table tbody tr')).toHaveCount(1)
  // the team adds and changes the stakeholders, but confirming one is for the VP's office
  expect(
    (await page.request.patch(`/api/tasks/${a.id}`, { data: { stakeholders: [{ name: 'مكتب الرئيس', confirmed: true }, { name: 'الاتصال المؤسسي' }] } })).status(),
  ).toBe(400)
  // in the form: coordinated, and one more stakeholder that isn't on the admin's list
  await page.locator('table').getByRole('button', { name: 'إطلاق بلا تنسيق', exact: true }).click()
  await page.getByLabel('تم التنسيق مع الاتصال المؤسسي').check()
  await page.getByLabel('جهة معنية أخرى').fill('مكتب نائب الرئيس التنفيذي للعمليات')
  await page.getByRole('button', { name: 'إضافة جهة' }).click()
  await expect(page.getByLabel('أكد مكتب النائب: مكتب الرئيس')).toBeDisabled()
  await expect(page.getByRole('list', { name: 'تأكيد مكتب النائب للجهات المعنية' })).toContainText('بانتظار تنسيق مكتب النائب')
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row).not.toContainText('لم يتم التنسيق')
  await expect(row).toContainText('جهات معنية لم تؤكد: ٣ من ٣')
  // once the office (or the VP) confirms them all, the warning goes
  const now = (await tasksOf(request)).find((t) => t.id === a.id)!.stakeholders as { name: string }[]
  expect(now.map((s) => s.name)).toEqual(['مكتب الرئيس', 'الاتصال المؤسسي', 'مكتب نائب الرئيس التنفيذي للعمليات'])
  expect((await request.patch(`/api/tasks/${a.id}`, { data: { stakeholders: now.map((s) => ({ name: s.name, confirmed: true })) } })).status()).toBe(200)
  await page.getByRole('button', { name: /^جاهزة مع تنبيهات/ }).click()
  await expect(row).not.toContainText('جهات معنية لم تؤكد')
  // who ticked what, and when, is in the item's log
  const log = await (await request.get(`/api/tasks/${a.id}/history`)).json()
  expect(log.map((e: { field: string; by: string }) => `${e.field}|${e.by}`)).toEqual(expect.arrayContaining(['ccCoordinated|نور (الفريق)', 'stakeholders|نور (الفريق)']))
  await request.delete(`/api/tasks/${a.id}`)
})

test('progress stages and the approval note fill in the form', async ({ page, request }) => {
  await apiSignIn(request)
  const a = await (await request.post('/api/tasks', { data: { title: 'بند بمراحل الإنجاز', owner: 'نور' } })).json()
  await page.goto('/')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  await page.locator('table').getByRole('button', { name: 'بند بمراحل الإنجاز', exact: true }).click()
  await page.getByRole('group', { name: 'مراحل الإنجاز' }).getByRole('button', { name: /اعتماد المدير العام/ }).click()
  await expect(page.getByLabel('نسبة الإنجاز', { exact: true })).toHaveValue('80')
  // the approval note goes into the comment box, and is posted as a comment
  await page.getByRole('button', { name: 'ملاحظة اعتماد' }).click()
  await page.getByLabel('ما الذي اعتُمد').selectOption('الفيديو')
  await page.getByRole('button', { name: 'إدراج الملاحظة' }).click()
  await expect(page.locator('#t-comment')).toHaveValue(/^تم اعتماد الفيديو من النائب بتاريخ /)
  await page.getByRole('button', { name: 'إضافة تعليق' }).click()
  await page.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect
    .poll(async () => {
      const t = (await tasksOf(request)).find((x) => x.id === a.id)!
      const c = (await commentsOf(request, a.id)).at(-1)
      return `${t.progress}|${String(c?.body).startsWith('تم اعتماد الفيديو من النائب بتاريخ')}|${c?.role}`
    })
    .toBe('80|true|team')
  await request.delete(`/api/tasks/${a.id}`)
})

test('the VP’s office confirms appointments of the next three weeks, in Arabic or English, and enters leave', async ({ page, request, playwright }) => {
  await apiSignIn(request)
  expect((await request.post('/api/users', { data: { username: 'humaira', name: 'حميرة', role: 'office', password: 'humaira-pass-1' } })).status()).toBe(201)
  const soon = await (await request.post('/api/tasks', { data: { title: 'إطلاق بحضور الرئيس', owner: 'عامر', end: iso(5), kind: 'launch', attendees: ['الرئيس التنفيذي'] } })).json()
  const later = await (await request.post('/api/tasks', { data: { title: 'إطلاق بعد خمسة أسابيع', owner: 'عامر', end: iso(35) } })).json()
  // leave is for signed-in accounts only
  expect((await (await page.request.get('/api/state')).json()).availability).toEqual([])
  expect((await page.request.get('/api/availability')).status()).toBe(401)

  await page.goto('/')
  await signIn(page, { username: 'humaira', password: 'humaira-pass-1' })
  // the office works on its own page, without the board's editing
  await expect(page).toHaveURL(/\/office$/)
  await expect(page.getByRole('heading', { name: 'تأكيد المواعيد', level: 1 })).toBeVisible()
  const card = page.locator('li', { hasText: 'إطلاق بحضور الرئيس' })
  await expect(card).toBeVisible()
  await expect(page.getByText('إطلاق بعد خمسة أسابيع')).toHaveCount(0)
  // a later item with stakeholders still to align with is listed apart, for the office to confirm
  await request.patch(`/api/tasks/${later.id}`, { data: { stakeholders: [{ name: 'إدارة الأصول' }] } })
  const laterList = page.locator('section', { has: page.getByRole('heading', { name: 'جهات معنية بانتظار التنسيق في بنود لاحقة' }) })
  await expect(laterList).toContainText('إطلاق بعد خمسة أسابيع')
  await laterList.getByRole('button', { name: 'إدارة الأصول' }).click()
  await expect.poll(async () => ((await tasksOf(request)).find((t) => t.id === later.id)!.stakeholders as { confirmed: boolean }[])[0].confirmed).toBe(true)
  await expect(laterList).toHaveCount(0)
  // the office can't change the work itself, add items, or confirm without signing in
  expect((await page.request.patch(`/api/tasks/${soon.id}`, { data: { title: 'عنوان آخر' } })).status()).toBe(403)
  expect((await page.request.patch(`/api/tasks/${soon.id}`, { data: { progress: 50 } })).status()).toBe(403)
  expect((await page.request.post('/api/tasks', { data: { title: 'بند من المكتب' } })).status()).toBe(403)

  // English for Humaira
  await page.getByRole('button', { name: 'English' }).click()
  await expect(page.getByRole('heading', { name: 'Appointment confirmation', level: 1 })).toBeVisible()
  await expect(page.locator('div[dir="ltr"][lang="en"]')).toHaveCount(1)
  await expect(card).toContainText('Is this date confirmed?')
  await expect(card).toContainText('Not confirmed')
  // with the VP and with the business owner, in either order
  await card.getByRole('button', { name: 'Confirm with the business owner' }).click()
  await expect(card.getByRole('button', { name: 'Confirm with the business owner' })).toHaveAttribute('aria-pressed', 'true')
  await expect(card).toContainText('Confirmed with the business owner: حميرة')
  await card.getByRole('button', { name: 'Confirm with the VP' }).click()
  await expect(card).toContainText('Confirmed with both')
  await expect(card).toContainText('Confirmed with the VP: حميرة')
  // pressed again, that confirmation comes off; pressed once more, it is back
  await card.getByRole('button', { name: 'Confirm with the VP' }).click()
  await expect(card.getByRole('button', { name: 'Confirm with the VP' })).toHaveAttribute('aria-pressed', 'false')
  await expect(card).not.toContainText('Confirmed with both')
  await card.getByRole('button', { name: 'Confirm with the VP' }).click()
  await expect(card).toContainText('Confirmed with both')
  expect((await page.request.post(`/api/tasks/${soon.id}/confirm`, { data: { kind: 'someone' } })).status()).toBe(400)

  // a new date with a reason: the confirmations start over, and the reason is a comment
  await card.getByRole('button', { name: 'Change date' }).click()
  await card.getByLabel('New date').fill(iso(8))
  await card.getByLabel("Reason (added to the item's comments)").fill('حسب جدول الرئيس')
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(card).toContainText('Not confirmed')
  await expect(card).toContainText('حسب جدول الرئيس')
  await expect
    .poll(async () => {
      const t = (await tasksOf(request)).find((x) => x.id === soon.id)!
      const c = (await commentsOf(request, soon.id)).at(-1)
      return `${t.end}|${(t.confirmations as unknown[]).length}|${c?.by}|${c?.role}|${c?.body.endsWith(': حسب جدول الرئيس')}`
    })
    .toBe(`${iso(8)}|0|حميرة|office|true`)
  const log = (await (await request.get(`/api/tasks/${soon.id}/history`)).json()) as { field: string; by: string }[]
  expect(log.filter((e) => e.by === 'حميرة').map((e) => e.field)).toEqual(expect.arrayContaining(['confirmations', 'end']))
  // «Add comment»: on the item's comments, with the office's name
  await card.getByRole('button', { name: 'Add comment' }).click()
  await card.getByLabel("Comment (everyone sees it in the item's comments)").fill('بانتظار رد مكتب الرئيس')
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(card).toContainText('Latest comment')
  await expect(card).toContainText('بانتظار رد مكتب الرئيس')

  // leave: the President is away on the new date, which shows beside him as an attendee
  const leave = page.locator('section, div').filter({ has: page.getByRole('heading', { name: 'Leave and availability' }) }).last()
  // the people by title, never by name
  await expect(leave.getByLabel('Person').locator('option')).toHaveText(['Choose', 'The President (CEO)', 'The EVP', 'The VP'])
  await leave.getByLabel('Person').selectOption('الرئيس التنفيذي')
  await leave.getByLabel('From', { exact: true }).fill(iso(7))
  await leave.getByLabel('To', { exact: true }).fill(iso(9))
  await leave.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(leave).toContainText('The President (CEO)')
  await expect(card).toContainText('The President (CEO) (Leave)')
  expect((await (await request.get('/api/availability')).json()).length).toBe(1)

  // back in Arabic; a team account sees the page but can't confirm
  await page.getByRole('button', { name: 'العربية' }).click()
  await expect(page.getByRole('heading', { name: 'تأكيد المواعيد', level: 1 })).toBeVisible()
  const team = await playwright.request.newContext({ baseURL: 'http://localhost:3099' })
  await apiSignIn(team, { username: 'noor', password: 'noor-pass-1' })
  expect((await team.post(`/api/tasks/${soon.id}/confirm`, { data: {} })).status()).toBe(403)
  await team.dispose()
  await request.delete(`/api/tasks/${soon.id}`)
  await request.delete(`/api/tasks/${later.id}`)
})

test('comments: one thread per item, each with its writer and time; the writer or the admin deletes one', async ({ page, request, playwright }) => {
  await apiSignIn(request)
  const a = await (await request.post('/api/tasks', { data: { title: 'بند بتعليقات', owner: 'نور' } })).json()
  // the VP's directions, as the admin writes them here
  expect((await request.post(`/api/tasks/${a.id}/comments`, { data: { body: 'أريد نسخة مختصرة' } })).status()).toBe(201)
  // visitors read the comments, but can't write any
  expect((await page.request.post(`/api/tasks/${a.id}/comments`, { data: { body: 'زائر' } })).status()).toBe(401)
  expect((await request.post(`/api/tasks/${a.id}/comments`, { data: { body: '   ' } })).status()).toBe(400)

  await page.goto('/')
  await signIn(page, { username: 'noor', password: 'noor-pass-1' })
  await page.locator('table').getByRole('button', { name: 'بند بتعليقات', exact: true }).click()
  const thread = page.getByRole('list', { name: 'تعليقات البند' })
  await expect(thread).toContainText('أريد نسخة مختصرة')
  await expect(thread).toContainText('المشرف')
  // posted at once, nothing overwritten: the first comment stays
  await page.locator('#t-comment').fill('جاري العمل على النسخة المختصرة')
  await page.getByRole('button', { name: 'إضافة تعليق' }).click()
  await expect(thread.getByRole('listitem')).toHaveCount(2)
  await expect(thread.getByRole('listitem').last()).toContainText('نور (الفريق)')
  await expect(thread.getByRole('listitem').last()).toContainText('الفريق')
  // the team deletes its own comment only
  await expect(thread.getByRole('listitem').first().getByRole('button', { name: 'حذف التعليق' })).toHaveCount(0)
  const all = await commentsOf(request, a.id)
  expect((await page.request.delete(`/api/comments/${all[0].id}`)).status()).toBe(403)
  await thread.getByRole('listitem').last().getByRole('button', { name: 'حذف التعليق' }).click()
  await thread.getByRole('listitem').last().getByRole('button', { name: 'نعم' }).click()
  await expect(thread.getByRole('listitem')).toHaveCount(1)
  // the admin deletes any comment, and can bring a deleted one back from the change log
  expect((await request.delete(`/api/comments/${all[0].id}`)).status()).toBe(204)
  const audit = (await (await request.get('/api/audit?limit=20')).json()) as { id: number; entity: string; action: string; entityId: string }[]
  const gone = audit.find((e) => e.entity === 'comment' && e.action === 'delete' && e.entityId === all[0].id)!
  expect((await request.post(`/api/audit/${gone.id}/restore`)).status()).toBe(200)
  expect((await commentsOf(request, a.id)).map((c) => c.body)).toEqual(['أريد نسخة مختصرة'])
  // the spreadsheet has the comments
  const csv = await (await request.get('/api/backup/tasks.csv')).text()
  expect(csv).toContain('أريد نسخة مختصرة')
  await request.delete(`/api/tasks/${a.id}`)
})
