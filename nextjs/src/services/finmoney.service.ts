// Логика листа «Деньги». Всё по ID; проведение создаёт payments (бьёт в акт сверки).
import * as fin from '../repositories/fin.repo'
import { cutDay } from '../repositories/cashCut'

const num = (n: any) => Number(n) || 0
const sumAmounts = (amts: any[]) => (amts || []).reduce((s, a) => s + num(a.amount), 0)

// Полный день: счета, начальный/конечный остаток по счетам, строки, список дней, избранные.
export async function financeDay(orgId: string, date: string) {
  const [accts, opening, rows, dates, favs, expArticles, autoPays, okind] = await Promise.all([
    fin.cashdayAccounts(orgId), fin.openingByAccount(orgId, date), fin.rowsForDay(orgId, date), fin.datesForOrg(orgId), fin.favorites(orgId), fin.expenseArticles(orgId), fin.autoFinPayments(orgId), fin.orgKind(orgId),
  ])
  const isHq = (okind?.[0]?.kind || '') === 'hq'
  const open: Record<string, number> = {}
  for (const a of accts) open[a.id] = 0
  for (const o of opening) open[o.id] = o.amt

  // ── АВТО-строки: платежи орг без fin_row_id (инкассации филиалов, оплаты клиентов из кабинета,
  // ручные, погашения, поставщики). В БД листа НЕ пишем. ОДНА строка на контрагента: суммы
  // раскидываются по колонкам-счетам (Еркебулан = Каспи 200к + Наличные 50к в одной строке).
  // Колонка = РЕАЛЬНЫЙ счёт платежа (как в базе, без принуждения). 7 ФИКС-строк всегда видны
  // (даже пустые) — держат структуру листа; прочие контрагенты — ниже; ручные строки — в конце.
  const cashdayIds = new Set(accts.map(a => a.id))
  const low = (s: any) => String(s || '').toLowerCase()
  const bankId = accts.find(a => low(a.name).includes('банков'))?.id || accts.find(a => a.kind === 'bank')?.id || null
  const opFav = favs.find((f: any) => low(f.label).includes('оплата от покупател'))
  const spFav = favs.find((f: any) => low(f.label).includes('поставщ'))
  const opArt = { code: opFav?.code || null, article: opFav?.label || 'Оплата от покупателей' }   // приход
  const spArt = { code: spFav?.code || null, article: spFav?.label || 'Оплата поставщику' }        // расход
  const colOf = (p: any) => (p.cashAccountId && cashdayIds.has(p.cashAccountId)) ? p.cashAccountId : bankId
  const artOf = (p: any) => p.direction === 'in' ? opArt : spArt

  // Прошлые дни → в остаток на начало; платежи дня → todayPays.
  // НАЧАЛЬНЫЙ ОСТАТОК счёта уже в open (openingByAccount): платежи ДО даты отсечения
  // второй раз не прибавляем — они внутри перенесённого из 1С остатка.
  const asOf: Record<string, string> = {}
  // У ФИЛИАЛА счёт считается с 1-го числа месяца (правило 01.12.2026) — cutDay знает правило.
  for (const a of accts as any[]) { const c = cutDay(a.openingAsOf, okind?.[0]?.kind, date); if (c) asOf[a.id] = c }
  const todayPays: any[] = []
  for (const p of autoPays) {
    const col = colOf(p); if (!col) continue
    const signed = (p.direction === 'in' ? 1 : -1) * num(p.amount)
    if (p.date < date) { if (!asOf[col] || p.date >= asOf[col]) open[col] = (open[col] || 0) + signed; continue }
    if (p.date === date) todayPays.push({ ...p, col, signed })
  }

  let autoRows: any[]
  if (isHq) {
    // ГОЛОВНОЙ: 7 фикс-слотов (всегда видны, в этом порядке) + прочие контрагенты ниже.
    // slotOf: клиентов (имена) проверяем ДО «базар/жанар», иначе «Еркебулан Жанар базар» уедет к Базару.
    const SLOTS = ['Магазин Кристалл', 'Нипа листогиб', 'Базар Нипа', 'Базар Нипа (Жанар Базар)', 'Еркебулан Жанар базар', 'Жаркын Туркестан', 'Абай Нурмаханов']
    const slotOf = (name: string) => { const n = low(name)
      if (n.includes('кристалл')) return 0
      if (n.includes('листогиб')) return 1
      if (n.includes('еркебулан')) return 4
      if (n.includes('жаркын') || n.includes('туркист') || n.includes('туркест')) return 5
      if (n.includes('абай') || n.includes('нурмахан')) return 6
      // ЖАНАР БАЗАР — ВТОРАЯ ТОЧКА, СВОЯ СТРОКА. Проверяем «жанар» ДО общего «базар»:
      // иначе «Базар Жанар» (и клиенты «… Жанар базар») падали в строку «Базар Нипа»,
      // две точки складывались в одну сумму и сверить их было нельзя.
      if (n.includes('жанар') && n.includes('базар')) return 3
      if (n.includes('базар')) return 2
      return -1 }
    const slotAmt: Array<Record<string, number>> = SLOTS.map(() => ({}))
    const slotCag: Array<{ id: string | null; doc: string | null }> = SLOTS.map(() => ({ id: null, doc: null }))
    const slotPayIds: string[][] = SLOTS.map(() => [])   // платежи слота — чтобы «↩ отмена» их сторнировала
    // Контрагент слота известен ДО платежей (по имени) — иначе в пустую строку нельзя внести
    // сумму вручную: не к кому её отнести.
    // Имя слота не всегда совпадает с именем контрагента в базе: «Базар Нипа (Жанар Базар)»
    // — это контрагент «Базар Жанар». Ищем и по запасным именам, иначе в пустую строку
    // нельзя внести сумму руками (а менеджер мог не отправить деньги из кабинета).
    const ALIAS: Record<number, string[]> = { 3: ['Базар Жанар'] }
    const lookup = [...SLOTS, ...Object.values(ALIAS).flat()]
    for (const c of await fin.contragentsByNames(orgId, lookup)) {
      const i = SLOTS.indexOf(c.name)
      if (i >= 0) { slotCag[i].id = slotCag[i].id || c.id; continue }
      for (const [k, names] of Object.entries(ALIAS)) {
        if (names.includes(c.name)) { const j = Number(k); slotCag[j].id = slotCag[j].id || c.id }
      }
    }
    const others = new Map<string, any>()
    for (const p of todayPays) {
      if (p.accepted === false) continue          // ждёт подтверждения — своей строкой ниже
      const s = slotOf(p.contragent)
      if (s >= 0) {
        slotAmt[s][p.col] = (slotAmt[s][p.col] || 0) + p.signed
        slotPayIds[s].push(p.id)
        if (!slotCag[s].id && p.contragentId) slotCag[s].id = p.contragentId
        if (!slotCag[s].doc && p.docNumber) slotCag[s].doc = p.docNumber
      } else {
        const key = (p.contragentId || 'x') + '|' + p.direction
        let g = others.get(key)
        if (!g) { g = { contragentId: p.contragentId, contragent: p.contragent, direction: p.direction, amt: {} as Record<string, number>, doc: null as string | null, payIds: [] as string[] }; others.set(key, g) }
        g.amt[p.col] = (g.amt[p.col] || 0) + p.signed
        g.payIds.push(p.id)
        if (p.docNumber && !g.doc) g.doc = p.docNumber
      }
    }
    // Оплаты клиентов, ждущие подтверждения, показываем ОТДЕЛЬНЫМИ строками с кнопками —
    // иначе они растворятся в фикс-слоте и принять/отказать будет нечего.
    const pendingRows = todayPays.filter(p => p.accepted === false).map(p => ({
      id: `pend-${p.id}`, auto: true, payId: p.id, accepted: false, status: 'posted',
      type: p.direction === 'in' ? 'in' : 'out', code: opArt.code, article: opArt.article, who: '',
      contragent: p.contragent || '', contragentId: p.contragentId, docId: p.docId || null, docNumber: p.docNumber || null,
      comment: p.comment || '', alloc: [], amounts: [{ accountId: p.col, amount: p.signed }],
    }))
    const fixedRows = SLOTS.map((label, i) => ({ id: `auto-slot-${i}`, auto: true, payIds: slotPayIds[i], status: 'posted', type: 'in', code: opArt.code, article: opArt.article, who: '', contragent: label, contragentId: slotCag[i].id, docId: null, docNumber: slotCag[i].doc, comment: '', alloc: [], amounts: Object.entries(slotAmt[i]).map(([accountId, amount]) => ({ accountId, amount })) }))
    const otherRows = Array.from(others.values()).sort((a, b) => low(a.contragent).localeCompare(low(b.contragent)))
      .map(g => { const a = g.direction === 'in' ? opArt : spArt
        return { id: `auto-${g.contragentId || 'x'}-${g.direction}`, auto: true, payIds: g.payIds, status: 'posted', type: g.direction === 'in' ? 'in' : 'out', code: a.code, article: a.article, who: '', contragent: g.contragent || '', contragentId: g.contragentId, docId: null, docNumber: g.doc, comment: '', alloc: [], amounts: Object.entries(g.amt).map(([accountId, amount]) => ({ accountId, amount })) } })
    autoRows = [...pendingRows, ...fixedRows, ...otherRows]
  } else {
    // ФИЛИАЛ/МАГАЗИН: строка на КАЖДЫЙ платёж (кассовый ордер) с привязкой к накладной (docNumber).
    // Если по дню ПРОВЕДЕНА прибыль, деньги чека делятся: в строке платежа остаётся
    // себестоимость («Оплата от покупателей»), а наценка собирается ОДНОЙ строкой
    // «Прочие доходы» (как в 1С). Сумма денег не меняется — это только разнесение по статьям.
    const profitRepo = await import('../repositories/profit.repo')
    const profitRows = await profitRepo.postedByPayment(orgId, date)
    const profitByPay: Record<string, number> = {}
    for (const r of profitRows) profitByPay[r.paymentId] = num(r.amount)
    const profitByCol: Record<string, number> = {}
    autoRows = todayPays.map(p => { const a = artOf(p)
      const pr = num(profitByPay[p.id])
      if (pr) profitByCol[p.col] = (profitByCol[p.col] || 0) + pr
      return { id: `auto-${p.id}`, auto: true, payId: p.id, accepted: p.accepted !== false, status: 'posted', type: p.direction === 'in' ? 'in' : 'out', code: a.code, article: a.article, who: '', contragent: p.contragent || '', contragentId: p.contragentId, docId: p.docId || null, docNumber: p.docNumber || null, comment: p.comment || '', alloc: [], amounts: [{ accountId: p.col, amount: p.signed - pr }] } })
    const profitAmounts = Object.entries(profitByCol).filter(([, v]) => Math.abs(v) >= 0.01).map(([accountId, amount]) => ({ accountId, amount }))
    if (profitAmounts.length) autoRows.push({
      id: 'auto-profit', auto: true, status: 'posted', type: 'in', code: null, article: 'Прочие доходы',
      who: '', contragent: 'Наценка по чекам дня', contragentId: null, docId: null, docNumber: null,
      comment: 'прибыль дня (деление чеков)', alloc: [], amounts: profitAmounts,
    } as any)
  }
  const allRows = [...autoRows, ...rows]   // авто-строки сверху, ручные — в конце

  const closing: Record<string, number> = { ...open }
  for (const r of allRows) for (const am of (r.amounts || [])) closing[am.accountId] = (closing[am.accountId] || 0) + num(am.amount)
  // Дни = дни листа + дни авто-платежей (чтобы день инкассации был в выборе) + текущий.
  const dl = Array.from(new Set([date, ...dates.map(d => d.date), ...autoPays.map(p => p.date)])).sort((a, b) => a < b ? 1 : -1)
  // СТАТЬИ ДЛЯ ВЫБОРА В СТРОКЕ = избранное + всё, чем орг уже пользовалась (правило 22.11.2026). Избранное — это ещё
  // и шаблон дня: «★ В избранное» перезаписывает его строками одного дня, и раньше вместе с шаблоном из выпадашки
  // пропадали статьи («Прочие поступления», «Возврат покупателю»…). Теперь статья, которая хоть раз была в листе,
  // в выборе остаётся. Одна статья — одна строка выбора (ключ: код, иначе название), тип — самый частый.
  const actOf = (code: string | null) => { const p = String(code || '').slice(0, 2).toUpperCase(); return p === 'ФП' || p === 'ФВ' ? 'financial' : p === 'ИП' || p === 'ИВ' ? 'investing' : p === 'ПМ' ? 'transfer' : p === 'СЛ' ? 'service' : 'operating' }
  const artKey = (code: any, label: any) => String(code || '').trim().toUpperCase() || ('~' + low(label))
  const articles: any[] = []
  const seenArt = new Set<string>()
  for (const f of favs) { const k = artKey(f.code, f.label); if (seenArt.has(k)) continue; seenArt.add(k); articles.push(f) }
  const codedLabels = new Set([...favs.filter((f: any) => f.code).map((f: any) => low(f.label))])
  const used = (await fin.usedArticles(orgId)).slice().sort((a, b) => b.n - a.n)
  for (const u of used) if (u.code) codedLabels.add(low(u.label))
  for (const u of used) {
    if (!u.code && codedLabels.has(low(u.label))) continue   // та же статья уже есть с кодом
    const k = artKey(u.code, u.label)
    if (seenArt.has(k)) continue
    seenArt.add(k)
    articles.push({ id: 'used-' + k, code: u.code || null, label: u.label, type: u.type, activity: actOf(u.code), contragentId: null, defaultAccountId: null })
  }
  articles.sort((a, b) => String(a.code || 'яя').localeCompare(String(b.code || 'яя'), 'ru') || low(a.label).localeCompare(low(b.label), 'ru'))
  return { accounts: accts, opening: open, closing, rows: allRows, dates: dl, favorites: favs, articles, expenseArticles: expArticles }
}

// Создать/обновить строку + её суммы по счетам. Правка только черновика.
export async function saveFinRow(orgId: string, input: any) {
  let id: string = input.id
  const fields = { type: input.type || 'etc', code: input.code || null, article: input.article || '', who: input.who || '', comment: input.comment ?? null, contragentId: input.contragentId || null, docId: input.docId || null, basisPayId: input.basisPayId || null, expenseArticleId: input.expenseArticleId || null }
  if (id) {
    await fin.updateRowFields(id, input.date ? { ...fields, date: input.date } : fields)
  } else {
    const sort = (await fin.maxSort(orgId, input.date)) + 1
    const [r] = await fin.insertRow({ orgId, date: input.date, sortOrder: input.sortOrder ?? sort, status: 'draft', ...fields } as any)
    id = r.id
  }
  await fin.deleteAmounts(id)
  // ЗНАК ЗАДАЁТ ТИП СТРОКИ: «Поступление» всегда +, «Платёж» всегда −. Иначе расход,
  // введённый обычным числом, ПРИБАВЛЯЛСЯ к остатку счёта (конец дня завышался).
  // «Перемещение» (mv) и служебные строки знак не трогают — там плюс и минус в одной строке.
  const sign = (v: number) => fields.type === 'out' ? -Math.abs(v) : fields.type === 'in' ? Math.abs(v) : v
  const vals = (input.amounts || []).filter((a: any) => num(a.amount)).map((a: any) => ({ rowId: id, accountId: a.accountId, amount: String(sign(num(a.amount))) }))
  await fin.insertAmounts(vals as any)
  // Погашение накладных (пусто = предоплата/аванс).
  if (Array.isArray(input.alloc)) {
    await fin.deleteAlloc(id)
    const av = input.alloc.filter((a: any) => a.docId && num(a.amount)).map((a: any) => ({ rowId: id, docId: a.docId, amount: String(num(a.amount)) }))
    await fin.insertAlloc(av as any)
  }
  return { ok: true, id }
}

export async function deleteFinRow(id: string) { await fin.deleteRow(id); return { ok: true } }

// Порядок строк дня: sort_order = индекс.
export async function reorderDay(orderedIds: string[]) {
  await Promise.all(orderedIds.map((id, i) => fin.setSort(id, i + 1)))
  return { ok: true }
}

// Провести платежи: черновые строки с суммами → posted; для строк с контрагентом
// (кроме перемещения) создаётся оплата (payment) → отражается в акте сверки.
export async function postFinDay(orgId: string, date: string, actorId?: string) {
  const rows = await fin.rowsForDay(orgId, date)
  // Проводим КАЖДУЮ заполненную черновую строку. Раньше фильтр отсекал строки с нулевой
  // СУММОЙ — и вместе с пустыми выкидывал ПЕРЕМЕЩЕНИЕ между своими счетами (+900 000 / −900 000
  // даёт ровно 0), поэтому такая строка навсегда оставалась черновиком и не переходила на
  // следующий день. Пустой считаем строку, где все суммы нулевые.
  const filled = (r: any) => (r.amounts || []).some((x: any) => Math.abs(num(x.amount)) > 0.004)
  const drafts = rows.filter(r => r.status !== 'posted' && filled(r))

  // МИНУС ПО СЧЁТУ НЕ ЗАПРЕЩАЕМ (решение владельца: «пусть минус, выровняю постепенно»):
  // расход проводится всегда, а про нехватку на счёте просто ПРЕДУПРЕЖДАЕМ в ответе (warn).
  // Раньше это была блокировка, и день с пустым счётом нельзя было закрыть.
  const [accts, bal] = await Promise.all([fin.accounts(orgId), fin.balanceByAccount(orgId, date)])
  const left: Record<string, number> = {}
  for (const b of bal) left[b.id] = b.amt
  const spend: Record<string, number> = {}
  for (const r of drafts) for (const a of (r.amounts || [])) {
    if (!a.accountId) continue
    spend[a.accountId] = (spend[a.accountId] || 0) + num(a.amount)
  }
  const short = Object.keys(spend)
    .map(id => ({ id, after: (left[id] || 0) + spend[id] }))
    .filter(x => x.after < -0.005)
  let warn: string | undefined
  if (short.length) {
    const name = (id: string) => accts.find(a => a.id === id)?.name || 'счёт'
    warn = 'Счёт уходит в минус: ' + short.map(x => `${name(x.id)} → ${Math.round(x.after).toLocaleString('ru-RU')} ₸`).join('; ')
  }

  let paid = 0
  for (const r of drafts) paid += await applyRowPayments(orgId, r, date, actorId)
  await fin.setPosted(drafts.map(r => r.id))
  return { ok: true, posted: drafts.length, payments: paid, warn }
}

// ── Отмена проведения строки листа (сторно) ──────────────────────────────────
// Ручная строка: удаляем созданные ею платежи, откатываем оплату по накладной,
// строка возвращается в черновик (суммы остаются — можно поправить и провести заново).
export async function unpostFinRow(orgId: string, rowId: string) {
  const [row] = await fin.rowById(rowId)
  if (!row) return { ok: false as const, error: 'Строка не найдена' }
  const pays = await fin.paymentsOfFinRow(rowId)
  for (const p of pays) if (p.docId) await fin.bumpPaidSum(p.docId, -Math.abs(num(p.amount)))
  await fin.deletePaymentsOfFinRow(rowId)
  await fin.setDraft([rowId])
  return { ok: true as const, removed: pays.length }
}

// Авто-строка (платёж кассы/инкассация): отменяем сам платёж. Инкассация головному —
// вместе с парным приходом у головного, иначе деньги зависнут у ГО. Чек продажи так не
// отменяем: там возврат в кассе, иначе деньги уйдут, а товар останется проданным.
export async function cancelAutoPayment(orgId: string, paymentId: string) {
  const [pay] = await fin.paymentById(orgId, paymentId)
  if (!pay) return { ok: false as const, error: 'Платёж не найден' }
  const cm = String(pay.comment || '')
  if (/^Касса /i.test(cm)) return { ok: false as const, error: 'Это оплата по чеку — отменяйте возвратом в кассе' }
  let pair = 0
  if (/^Инкассация головному/i.test(cm)) {
    const [hqPay] = await fin.remitPairAtHq(orgId, pay.date, Math.abs(num(pay.amount)))
    if (hqPay) { await fin.deletePaymentById(hqPay.id); pair = 1 }
  }
  if (pay.docId) await fin.bumpPaidSum(pay.docId, -Math.abs(num(pay.amount)))
  await fin.deletePaymentById(pay.id)
  return { ok: true as const, amount: Math.abs(num(pay.amount)), pair }
}

// Отмена агрегированной строки головного (слот/контрагент): у неё нет одного payId —
// сторнируем ВСЕ её платежи. Оплаты по чеку пропускаем (их отменяют возвратом в кассе).
export async function cancelAutoPayments(orgId: string, payIds: string[]) {
  const ids = Array.from(new Set((payIds || []).filter(Boolean)))
  if (!ids.length) return { ok: false as const, error: 'Нет платежей для отмены' }
  let cancelled = 0, pair = 0, skipped = 0
  for (const id of ids) {
    const r = await cancelAutoPayment(orgId, id)
    if (r.ok) { cancelled++; pair += (r as any).pair || 0 } else skipped++
  }
  if (!cancelled) return { ok: false as const, error: 'Это оплаты по чеку — отменяйте возвратом в кассе' }
  return { ok: true as const, cancelled, pair, skipped }
}

export const searchDocs = (orgId: string, q: string) => fin.docSearch(orgId, q || '')
// Открытые накладные контрагента для погашения: kind out→ поставщику (приходные), in→ от клиента (расходные).
export const openInvoices = (orgId: string, contragentId: string, dir: string) =>
  fin.contragentOpenInvoices(orgId, contragentId, dir === 'in' ? 'sale' : 'purchase')
// ОСНОВАНИЕ ПЛАТЕЖА / ВОЗВРАТА (правило владельца 22.11.2026). В окне строки листа «Деньги» видно ДВИЖЕНИЕ
// контрагента — накладные и документы оплат (как акт сверки) — и из него выбирается основание:
//  • «Платёж» (возврат покупателю): его оплаты нам (документ оплаты) и возвратные накладные от него;
//  • «Поступление» (возврат от поставщика): наши оплаты ему и возвратные накладные ему.
// Возвратная накладная гасится как обычная (fin_row_alloc → paid_sum), документ оплаты пишется в
// fin_rows.basis_pay_id: по нему видно, сколько с этой оплаты уже вернули. Сальдо: + нам должны, − мы должны.
export async function contragentBasis(orgId: string, contragentId: string, dir: string, rowId?: string | null) {
  const { contragentOpening } = await import('../repositories/finance.repo')
  const [docs, pays, opening, draftRows] = await Promise.all([
    fin.movementDocs(orgId, contragentId), fin.movementPays(orgId, contragentId, rowId || null), contragentOpening(orgId, contragentId),
    fin.movementDrafts(orgId, contragentId, rowId || null),
  ])
  const title: Record<string, string> = { sale: 'Расходная накладная', purchase: 'Приходная накладная', return_in: 'Возврат от клиента', return_out: 'Возврат поставщику' }
  const out = dir !== 'in'
  const money = (v: number) => Math.round(v).toLocaleString('ru-RU')
  const rows = [
    ...docs.map(d => {
      const inc = d.type === 'sale' || d.type === 'return_out'
      const rest = Math.max(0, num(d.total) - num(d.paid))
      const pick = (out ? d.type === 'return_in' : d.type === 'return_out') && rest > 0.004
      return { kind: 'doc' as const, id: d.id, date: d.date, title: `${title[d.type] || d.type} ${d.number}`, number: d.number, note: num(d.paid) > 0.004 ? `оплачено ${money(num(d.paid))}` : '', inc: inc ? num(d.total) : 0, dec: inc ? 0 : num(d.total), free: pick ? rest : 0, pick }
    }),
    ...pays.map(p => {
      const isIn = p.direction === 'in'
      const free = Math.max(0, num(p.amount) - num(p.used))
      const pick = (out ? isIn : !isIn) && free > 0.004
      return { kind: 'pay' as const, id: p.id, date: p.date, title: (isIn ? 'Оплата от контрагента' : 'Оплата контрагенту') + (p.account ? ' · ' + p.account : '') + (p.docNumber ? ' · по ' + p.docNumber : ''), number: '', note: num(p.used) > 0.004 ? `возвращено ${money(num(p.used))}` : '', inc: isIn ? 0 : num(p.amount), dec: isIn ? num(p.amount) : 0, free: pick ? free : 0, pick }
    }),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const balance = rows.reduce((s, r) => s + r.inc - r.dec, num(opening))
  // Непроведённые строки листа с суммой: платежа по ним ещё нет — в движении их не видно, основанием не выбрать.
  const drafts = draftRows.filter(d => num(d.amount) > 0.004).map(d => ({ date: d.date, article: d.article, type: d.type, amount: num(d.amount) }))
  return { opening: num(opening), balance, rows, drafts }
}
export const listFinFavorites = (orgId: string) => fin.favorites(orgId)
export const listExpenseArticles = (orgId: string) => fin.expenseArticles(orgId)
export async function saveExpenseArticles(orgId: string, items: any[]) {
  await fin.archiveExpenseArticles(orgId)   // мягко: старые id остаются валидны для прошлых строк
  const vals = (items || []).map((x: any, i: number) => ({ orgId, code: x.code || null, name: x.name || '', sortOrder: i, archived: false }))
  await fin.insertExpenseArticles(vals as any)
  return { ok: true }
}

// Отчёт ДДС за период: деятельности → Поступления/Платежи по статьям + остатки по счетам.
const ACT_TITLES: Record<string, string> = { operating: 'Операционная деятельность', financial: 'Финансовая деятельность', investing: 'Инвестиционная деятельность' }
export async function ddsReport(orgId: string, from: string, to: string) {
  const [rows, accts, opening, net] = await Promise.all([
    fin.ddsRows(orgId, from, to), fin.accounts(orgId), fin.openingByAccount(orgId, from), fin.periodNetByAccount(orgId, from, to),
  ])
  const activities = Object.keys(ACT_TITLES).map(key => {
    const items = rows.filter(r => r.activity === key)
    const inflows = items.filter(r => r.inflow > 0).map(r => ({ code: r.code, label: r.article, sum: r.inflow }))
    const outflows = items.filter(r => r.outflow > 0).map(r => ({ code: r.code, label: r.article, sum: r.outflow }))
    return { key, title: ACT_TITLES[key], inflows, outflows, inTotal: inflows.reduce((s, x) => s + x.sum, 0), outTotal: outflows.reduce((s, x) => s + x.sum, 0) }
  }).filter(a => a.inflows.length || a.outflows.length)

  const totalIn = activities.reduce((s, a) => s + a.inTotal, 0)
  const totalOut = activities.reduce((s, a) => s + a.outTotal, 0)
  const openMap: Record<string, number> = {}; accts.forEach(a => openMap[a.id] = 0); opening.forEach(o => openMap[o.id] = o.amt)
  const netMap: Record<string, number> = {}; net.forEach(o => netMap[o.id] = o.amt)
  const closeMap: Record<string, number> = {}; accts.forEach(a => closeMap[a.id] = (openMap[a.id] || 0) + (netMap[a.id] || 0))
  return { activities, totalIn, totalOut, netFlow: totalIn - totalOut, accounts: accts, opening: openMap, closing: closeMap }
}

// Создать платежи по строке (провести): mv/service/без контрагента — не платят.
async function applyRowPayments(orgId: string, r: any, date: string, actorId?: string) {
  const total = sumAmounts(r.amounts)
  if (r.type === 'mv' || r.type === 'service' || !r.contragentId || total === 0) return 0
  const dir = total >= 0 ? 'in' : 'out'
  const acc = (r.amounts || []).slice().sort((a: any, b: any) => Math.abs(num(b.amount)) - Math.abs(num(a.amount)))[0]
  const allocs = (r.alloc || []).filter((a: any) => num(a.amount))
  if (allocs.length) {
    for (const a of allocs) {
      await fin.insertPayment({ orgId, contragentId: r.contragentId, direction: dir, amount: String(Math.abs(num(a.amount))), date, cashAccountId: acc?.accountId || null, documentId: a.docId, finRowId: r.id, comment: `Деньги · погашение ${a.number || ''}`.trim(), createdBy: actorId || null } as any)
      await fin.bumpPaidSum(a.docId, Math.abs(num(a.amount)))
    }
    return allocs.length
  }
  // Основание-оплата (возврат по документу оплаты) — пишем в комментарий платежа: видно в акте сверки.
  let basis = ''
  if (r.basisPayId) { const [bp] = await fin.paymentBrief(r.basisPayId); if (bp) basis = ` · основание: оплата от ${String(bp.date).split('-').reverse().join('.')} на ${Math.round(num(bp.amount)).toLocaleString('ru-RU')} ₸` }
  await fin.insertPayment({ orgId, contragentId: r.contragentId, direction: dir, amount: String(Math.abs(total)), date, cashAccountId: acc?.accountId || null, finRowId: r.id, comment: `Деньги · ${r.article}${r.who ? ' · ' + r.who : ''}${basis}`, createdBy: actorId || null } as any)
  return 1
}

// Сторно эффектов проведённой строки: откат paid_sum по погашениям + удаление её платежей.
async function revertRowEffects(rowId: string) {
  const allocs = await fin.allocForRow(rowId)
  for (const a of allocs) await fin.bumpPaidSum(a.docId, -num(a.amount))
  await fin.deletePaymentsForRow(rowId)
}

// Режим «Финанс» Уканбана: счета орг + движения за период + остатки (начало/конец).
export async function financeLedger(orgId: string, from: string, to: string) {
  const f = from || '2000-01-01', t = to || '2100-01-01'
  const [accts, moves, opening] = await Promise.all([
    fin.accounts(orgId), fin.ledgerMovements(orgId, f, t), fin.ledgerOpening(orgId, f),
  ])
  const open: Record<string, number> = {}; for (const a of accts) open[a.id] = 0
  for (const o of opening) open[o.acc] = o.amt
  const close: Record<string, number> = { ...open }
  for (const m of moves) close[m.acc] = (close[m.acc] || 0) + num(m.amount)
  return { accounts: accts, movements: moves, opening: open, closing: close }
}

// Журнал документов (проведённые операции за период) + счета для колонок.
// Включает и ручные строки (fin_rows), и АВТО-операции (платежи без fin_row_id:
// инкассации, оплаты из кабинета, ручные платежи, погашения, поставщики) — как в 1С.
export async function financeJournal(orgId: string, from: string, to: string) {
  const [rows, accts, autoPays, favs] = await Promise.all([
    fin.journalRows(orgId, from, to), fin.accounts(orgId), fin.autoFinPayments(orgId), fin.favorites(orgId),
  ])
  const low = (s: any) => String(s || '').toLowerCase()
  const opFav = favs.find((f: any) => low(f.label).includes('оплата от покупател'))
  const spFav = favs.find((f: any) => low(f.label).includes('поставщ'))
  const opArt = { code: opFav?.code || null, article: opFav?.label || 'Оплата от покупателей' }
  const spArt = { code: spFav?.code || null, article: spFav?.label || 'Оплата поставщику' }
  const autoRows = autoPays
    .filter((p: any) => p.date >= from && p.date <= to)
    .map((p: any) => { const a = p.direction === 'in' ? opArt : spArt; const signed = (p.direction === 'in' ? 1 : -1) * num(p.amount)
      return { id: `auto-${p.id}`, auto: true, date: p.date, type: p.direction === 'in' ? 'in' : 'out', code: a.code, article: a.article, who: '', contragent: p.contragent || '', contragentId: p.contragentId, comment: p.comment || '', docId: p.docId || null, docNumber: p.docNumber || null, amounts: p.cashAccountId ? [{ accountId: p.cashAccountId, amount: signed }] : [] } })
  const all = [...rows.map((r: any) => ({ ...r, auto: false })), ...autoRows].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
  return { rows: all, accounts: accts }
}

// Правка документа: если был проведён — сторнируем эффекты, применяем правки, проводим заново.
export async function editDoc(orgId: string, id: string, input: any, actorId?: string) {
  const [old] = await fin.rowById(id)
  if (!old) return { ok: false, error: 'Строка не найдена' }
  const wasPosted = old.status === 'posted'
  if (wasPosted) await revertRowEffects(id)
  await saveFinRow(orgId, { ...input, id })
  if (wasPosted) {
    const [nr] = await fin.rowById(id)
    const alloc = await fin.allocForRow(id)
    await applyRowPayments(orgId, { ...nr, id, alloc }, input.date || old.date, actorId)
  }
  return { ok: true }
}

// Удаление документа: сторно эффектов + удаление строки (каскадом суммы/погашения).
export async function deleteDocFull(id: string) {
  await revertRowEffects(id)
  await fin.deleteRow(id)
  return { ok: true }
}

export async function saveFinFavorites(orgId: string, favs: any[]) {
  await fin.clearFavorites(orgId)
  const vals = (favs || []).map((f: any, i: number) => ({ orgId, code: f.code || null, label: f.label || '', type: f.type || 'etc', activity: f.activity || null, contragentId: f.contragentId || null, defaultAccountId: f.defaultAccountId || null, sortOrder: i }))
  await fin.insertFavorites(vals as any)
  return { ok: true }
}

// Добавить в день недостающие строки из избранного.
// КЛЮЧ — СТАТЬЯ + КОНТРАГЕНТ (правило владельца 18.11.2026): «Оплата поставщикам» у Завода,
// Меллиуса, Частного поставщика и Берика — это ЧЕТЫРЕ разные строки. Раньше сверялись только
// по статье, и все поставщики сливались в одну — проверить их было нельзя.
export async function applyFavorites(orgId: string, date: string) {
  const [favs, rows] = await Promise.all([fin.favorites(orgId), fin.rowsForDay(orgId, date)])
  const key = (article: string, cid: any) => `${String(article || '').trim().toLowerCase()}::${cid || ''}`
  const have = new Set(rows.map(r => key(r.article, (r as any).contragentId)))
  let base = await fin.maxSort(orgId, date)
  let added = 0
  for (const f of favs) {
    if (have.has(key(f.label as string, (f as any).contragentId))) continue
    base++
    await fin.insertRow({ orgId, date, sortOrder: base, status: 'draft', type: f.type || 'etc', code: f.code || null, article: f.label || '', who: '', contragentId: f.contragentId || null } as any)
    added++
  }
  return { ok: true, added }
}

// Оплата из кабинета клиента: «Принять» — снимаем метку ожидания; «Отказать» — платежа
// не было, удаляем его (деньги уходят со счёта, долг клиента возвращается). Удаляем только
// неподтверждённый платёж без строки «Денег» — обычные платежи этим путём не трогаем.
export async function reviewClientPayment(orgId: string, paymentId: string, accept: boolean) {
  const p = await fin.pendingPayment(orgId, paymentId)
  if (!p) return { ok: false as const, error: 'Платёж не найден' }
  if (p.accepted) return { ok: false as const, error: 'Платёж уже принят' }
  if (accept) await fin.acceptPayment(paymentId)
  else await fin.deletePendingPayment(paymentId)
  return { ok: true as const, amount: p.amount, accepted: accept }
}

// ── Правка суммы авто-строки («Операции») ────────────────────────────────────
// Правило владельца 13.11.2026: суммы авто-строк можно поправить руками, и правка должна
// дойти до второй стороны. Меняем САМ ПЛАТЁЖ: деньги на счёте, долг контрагента, оплата по
// накладной и зеркальная проводка второй орг (инкассация/возврат) двигаются вместе.
export async function cellPayments(orgId: string, date: string, accountId: string, contragentId?: string | null) {
  return fin.cellPayments(orgId, date, accountId, contragentId || null)
}

export async function editAutoPayment(orgId: string, paymentId: string, amount: number) {
  const [p] = await fin.paymentAny(paymentId)
  if (!p) return { ok: false as const, error: 'Платёж не найден' }
  if (p.orgId !== orgId) return { ok: false as const, error: 'Платёж другой организации' }
  const next = Math.round(Math.max(0, num(amount)) * 100) / 100
  const prev = num(p.amount)
  if (next === prev) return { ok: true as const, changed: false }
  // Зеркало ищем ДО правки — пара находится по дате и сумме.
  const [mirror] = await fin.mirrorPayment(p)
  await fin.setPaymentAmount(paymentId, next)
  // Оплата по накладной: двигаем «оплачено» документа на дельту (иначе долг разъедется).
  if (p.docId) await fin.bumpPaidSum(p.docId, next - prev)
  if (mirror) await fin.setPaymentAmount(mirror.id, next)
  return { ok: true as const, changed: true, prev, next, mirror: mirror ? mirror.orgId : null }
}

// Внести платёж ВРУЧНУЮ в строку листа (правило владельца 13.11.2026): если контрагент/филиал
// сам денег не отправил, головной вписывает сумму сам. Создаётся обычный платёж — он гасит долг
// контрагента и ложится на счёт. Контрагент-МОСТ (филиал) получает зеркальную проводку, чтобы
// деньги у него списались (как при инкассации).
export async function addCellPayment(orgId: string, i: { date: string; accountId: string; contragentId: string; amount: number; direction?: string; comment?: string }, actor?: { name?: string } | null) {
  const amount = Math.round(Math.max(0, num(i.amount)) * 100) / 100
  if (!amount) return { ok: false as const, error: 'Укажите сумму' }
  if (!i.contragentId) return { ok: false as const, error: 'Не указан контрагент строки' }
  const dir = i.direction === 'out' ? 'out' : 'in'
  const { randomUUID } = await import('crypto')
  const payRepo = await import('../repositories/payment.repo')
  const who = actor?.name ? ' · ' + actor.name : ''
  const [cg] = await fin.contragentBridge(i.contragentId)
  await payRepo.insertPayment({
    id: randomUUID(), orgId, contragentId: i.contragentId, direction: dir, amount: String(amount),
    date: i.date, cashAccountId: i.accountId, comment: (i.comment || 'Внесено вручную') + who,
  } as any)
  // Филиал (мост) — зеркальная проводка у него: деньги ушли с его счёта того же вида.
  let mirror: string | null = null
  if (cg?.orgRefId) {
    const [back] = await fin.bridgeBack(orgId, cg.orgRefId)
    const [acc] = await fin.accountKind(i.accountId)
    const [branchAcc] = await fin.accountLike(cg.orgRefId, acc?.kind || 'cash')
    if (back && branchAcc) {
      await payRepo.insertPayment({
        id: randomUUID(), orgId: cg.orgRefId, contragentId: back.id, direction: dir === 'in' ? 'out' : 'in',
        amount: String(amount), date: i.date, cashAccountId: branchAcc.id,
        comment: `Инкассация → головной (внесено вручную)${who}`,
      } as any)
      mirror = cg.orgRefId
    }
  }
  return { ok: true as const, amount, mirror }
}
