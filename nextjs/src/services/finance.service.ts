import * as finRepo from '../repositories/finance.repo'

// Финансовая сводка: дебиторка/кредиторка, касса, стоимость склада + по контрагентам.
export async function summary(orgId: string) {
  const [t, rows] = await Promise.all([finRepo.totals(orgId), finRepo.contragentBalances(orgId)])
  // СВОЙ склад, заведённый контрагентом (напр. «Центр-Склад» = сама Адал Строй 2), нужен только
  // чтобы провести движение — сам себе должен он быть не может. Из долгов такие исключаем
  // (и из итогов, иначе список и сумма разойдутся). Определяем по совпадению имени со СВОИМ складом.
  const { sqlClient } = await import('../lib/db')
  const whs = await sqlClient`select name from warehouses where org_id = ${orgId}` as unknown as Array<{ name: string }>
  const nrm = (x?: string | null) => (x || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/[s-]+/g, ' ')
  const ownNames = new Set(whs.map(w => nrm(w.name)))
  const isOwn = (c: any) => ownNames.has(nrm(c.name))

  // Нач. остатки из актов сверки (импорт из 1С): + нам должны, − мы должны.
  const openIn = rows.reduce((s, c) => s + Math.max(0, c.opening || 0), 0)
  const openOut = rows.reduce((s, c) => s + Math.max(0, -(c.opening || 0)), 0)
  // Свои «склады-контрагенты» вычитаем из итогов — их строки в списке не показываем.
  const ownTheyOwe = rows.filter(isOwn).reduce((s2, c) => s2 + ((c.opening || 0) > 0 ? (c.opening || 0) : 0) + c.sales - c.ret_in - c.pay_in, 0)
  const ownWeOwe = rows.filter(isOwn).reduce((s2, c) => s2 + ((c.opening || 0) < 0 ? -(c.opening || 0) : 0) + c.purchases - c.ret_out - c.pay_out, 0)
  const receivable = openIn + t.sales - t.ret_in - t.pay_in - ownTheyOwe       // дебиторка: нач.остаток + продажи − возвраты покупателя − оплаты от них
  const payable = openOut + t.purchases - t.ret_out - t.pay_out - ownWeOwe     // кредиторка: нач.остаток + закупы − возвраты поставщику − оплаты им
  const cash = t.pay_in - t.pay_out                       // движение денег через кассу/банк

  const contragents = rows.map(c => {
    const op = c.opening || 0
    return {
      id: c.id, name: c.name, kind: c.kind,
      theyOwe: (op > 0 ? op : 0) + c.sales - c.ret_in - c.pay_in,     // нам должны (+ нач.остаток)
      weOwe: (op < 0 ? -op : 0) + c.purchases - c.ret_out - c.pay_out, // мы должны (+ нач.остаток)
    }
  }).filter(c => !isOwn(c) && (Math.abs(c.theyOwe) > 0.001 || Math.abs(c.weOwe) > 0.001))

  return { receivable, payable, cash, stockValue: t.stock_value, contragents }
}

// Выписка по одному контрагенту для его кабинета: долг + операции (продажи,
// ВОЗВРАТЫ отдельной строкой со знаком «−», оплаты). Чтобы контрагент видел,
// что возврат уменьшил его долг.
export async function contragentLedger(orgId: string, contragentId: string, opening = 0) {
  const [docs, pays] = await Promise.all([
    finRepo.contragentDocs(orgId, contragentId),
    finRepo.contragentPayments(orgId, contragentId),
  ])
  // СКВОЗНАЯ ПРИХОДНАЯ = ВЗАИМОРАСЧЁТ (слово владельца 13.12.2026: «если Базар Нипа поставщик — будет как взаиморасчёт»):
  // склад она не трогает, но долг перед поставщиком наш и входит в выписку. Отдельно («сквозной агент») — только когда
  // в карточке указан агент (transit_agent): тогда долг перед поставщиком его, не наш.
  const agentDoc = (d: any) => d.transit && d.type === 'purchase' && !!d.transitAgent
  const realDocs = docs.filter(d => !agentDoc(d))
  const sum = (t: string) => realDocs.filter(d => d.type === t).reduce((s, d) => s + d.total, 0)
  const payIn = pays.filter(p => p.direction === 'in').reduce((s, p) => s + p.amount, 0)
  const payOut = pays.filter(p => p.direction === 'out').reduce((s, p) => s + p.amount, 0)
  const sales = sum('sale'), purchases = sum('purchase'), retIn = sum('return_in'), retOut = sum('return_out')
  const theyOwe = (opening > 0 ? opening : 0) + sales - retIn - payIn      // их долг нам
  const weOwe = (opening < 0 ? -opening : 0) + purchases - retOut - payOut // мы им должны
  // Инфо-блок «Сквозной агент»: транзитный долг перед этим поставщиком (не в финансе).
  const transitDocs = docs.filter(d => agentDoc(d))
  const transitDebt = transitDocs.reduce((s, d) => s + d.total, 0)
  const transitAgent = Array.from(new Set(transitDocs.map(d => d.transitAgent).filter(Boolean))).join(', ')

  // Операции для выписки. sign: '+' увеличивает их долг нам, '−' уменьшает.
  const meta: Record<string, { label: string; sign: '+' | '-' }> = {
    sale: { label: 'Продажа вам', sign: '+' },
    return_in: { label: '↩ Возврат от вас', sign: '-' },
    purchase: { label: 'Ваша поставка нам', sign: '-' },
    return_out: { label: '↩ Возврат вам', sign: '+' },
  }
  // Выписка — без транзитных документов (они не в финансе, показываются отдельным блоком).
  const txns = [
    ...realDocs.map(d => ({ id: d.id, date: d.date, kind: d.type, label: meta[d.type]?.label || d.type, number: d.number, amount: d.total, sign: meta[d.type]?.sign || '+' })),
    ...pays.map(p => ({ id: p.id, date: p.date, kind: 'payment', label: p.direction === 'in' ? 'Оплата от вас' : 'Оплата вам', number: '', amount: p.amount, sign: p.direction === 'in' ? '-' : '+' as '+' | '-' })),
  ].sort((a, b) => (a.date < b.date ? 1 : -1))

  return {
    configured: true, currency: '₸',
    debt: theyOwe, weOwe, paid: payIn, balance: theyOwe,
    accrued: (opening > 0 ? opening : 0) + sales, returns: retIn,
    transitAgentDebt: transitDebt, transitAgent,   // инфо: сквозной агент (не в финансе)
    transactions: txns,
  }
}

// Акт сверки (ведомость взаиморасчётов) по контрагенту, как в 1С:
// Документ движения | Начальный остаток | Увеличение долга | Уменьшение долга | Конечный остаток.
// «+» (увеличение долга контрагента нам): продажа, возврат поставщику, оплата поставщику.
// «−» (уменьшение): приход от него, возврат от клиента, оплата от клиента.
// Начальный остаток на дату `from` = нач.остаток справочника + сумма движений ДО from.
export async function contragentReconciliation(orgId: string, contragentId: string, from?: string, to?: string) {
  // ДАТА ОТСЕЧЕНИЯ орг: всё, что датировано раньше, уже сидит в начальном остатке
  // контрагента (перенос из 1С) — второй раз в акт сверки не берём, иначе долг задваивается.
  const { sqlClient } = await import('../lib/db')
  const cutRows = await sqlClient`select opening_as_of::text d, kind from organizations where id=${orgId}` as unknown as Array<{ d: string | null; kind: string }>
  const cutoff = cutRows[0]?.d || null
  // ОДНА СТРОКА НА ДЕНЬ ПО ФИЛИАЛУ (правило владельца 14.11.2026): головной сдаёт филиал
  // одной инкассацией — десятки мелких платежей филиала в его акте не нужны. Детализация
  // остаётся в книге самого филиала (там он их и видит по одному).
  const bridgeRows = await sqlClient`select org_ref_id::text ref, name from contragents where id=${contragentId}` as unknown as Array<{ ref: string | null; name: string }>
  const foldPays = cutRows[0]?.kind === 'hq' && !!bridgeRows[0]?.ref
  const [docs, pays, opening0, projTurn, projPaid] = await Promise.all([
    finRepo.contragentDocs(orgId, contragentId),
    finRepo.contragentPayments(orgId, contragentId),
    finRepo.contragentOpening(orgId, contragentId),
    finRepo.contragentProjectTotals(orgId, contragentId),
    finRepo.contragentProjectPayments(orgId, contragentId),
  ])
  // Свести оборот и оплаты по проектам: balance = оборот − оплачено.
  const projMap = new Map<string, { projectId: string; name: string; total: number; paid: number; cnt: number }>()
  for (const t of projTurn) projMap.set(t.projectId, { projectId: t.projectId, name: t.name, total: Number(t.total) || 0, paid: 0, cnt: Number(t.cnt) || 0 })
  for (const p of projPaid) { const e = projMap.get(p.projectId) || { projectId: p.projectId, name: p.name, total: 0, paid: 0, cnt: 0 }; e.paid = Number(p.paid) || 0; projMap.set(p.projectId, e) }
  const byProject = Array.from(projMap.values()).map(e => ({ ...e, balance: e.total - e.paid })).sort((a, b) => b.total - a.total)
  const docTitle: Record<string, string> = { sale: 'Расходная накладная', purchase: 'Приходная накладная', return_in: 'Возврат от клиента', return_out: 'Возврат поставщику' }
  // Платежи строками; по филиалу — свёрнуты в одну строку на день и направление.
  const payTitle = (p: any) => (p.comment || '').replace('Импорт из 1С · ', '') || (p.direction === 'in' ? 'Оплата от клиента' : 'Оплата поставщику')
  const payRows = pays.map((p: any) => ({ date: p.date, title: payTitle(p), inc: p.direction === 'out' ? p.amount : 0, dec: p.direction === 'in' ? p.amount : 0, n: 1 }))
  const foldedPays = !foldPays ? payRows : Array.from(payRows.reduce((m, r) => {
    const k = r.date + '|' + (r.inc > 0 ? 'out' : 'in')
    const e = m.get(k); if (e) { e.inc += r.inc; e.dec += r.dec; e.n++ } else m.set(k, { ...r })
    return m
  }, new Map<string, any>()).values()).map(r => ({
    ...r,
    // Свёрнутая строка — это сдача денег филиалом за день, а не конкретный платёж.
    title: r.n > 1
      ? `${r.inc > 0 ? 'Выдано филиалу' : 'Инкассация от «' + (bridgeRows[0]?.name || 'филиал') + '»'} за день · ${r.n} платежей`
      : r.title,
  }))
  const inc = (t: string) => t === 'sale' || t === 'return_out'
  // Сквозная приходная — взаиморасчёт, входит в акт (слово владельца 13.12.2026). Вне акта — только долг сквозного
  // АГЕНТА (в карточке указан transit_agent): это его долг перед поставщиком, не наш. Так акт совпадает со списком долгов.
  const agentDoc = (d: any) => d.transit && d.type === 'purchase' && !!d.transitAgent
  const realDocs = (docs as any[]).filter(d => !agentDoc(d))
  const transitDocs = (docs as any[]).filter(d => agentDoc(d))
  const transitAgentDebt = transitDocs.reduce((s, d) => s + Number(d.total || 0), 0)
  const transitAgent = Array.from(new Set(transitDocs.map(d => d.transitAgent).filter(Boolean))).join(', ')
  const mv = [
    ...realDocs.map((d: any) => ({ date: d.date, title: `${docTitle[d.type] || d.type} ${d.number}`, inc: inc(d.type) ? d.total : 0, dec: inc(d.type) ? 0 : d.total, docId: d.id as string | null, type: d.type, number: String(d.number || ''), n: 1 })),
    ...foldedPays.map(p => ({ date: p.date, title: p.title, inc: p.inc, dec: p.dec, docId: null as string | null, type: 'pay', number: '', n: Number(p.n) || 1 })),
  ].filter(m => !cutoff || String(m.date) >= cutoff)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

  let running = opening0
  for (const m of mv) { if (from && m.date < from) running += m.inc - m.dec }
  const opening = running
  const rows: any[] = []
  let sumInc = 0, sumDec = 0
  for (const m of mv) {
    if (from && m.date < from) continue
    if (to && m.date > to) continue
    const start = running
    running += m.inc - m.dec
    sumInc += m.inc; sumDec += m.dec
    rows.push({ date: m.date, title: m.title, opening: start, inc: m.inc, dec: m.dec, balance: running, docId: m.docId, type: m.type, number: m.number, n: m.n })
  }
  return { opening, rows, totals: { opening, inc: sumInc, dec: sumDec, closing: running }, byProject, transitAgentDebt, transitAgent, currency: '₸' }
}

// АКТ СВЕРКИ В КАБИНЕТЕ ЗАКАЗЧИКА (слово владельца 12.12.2026: «не понятно, сколько взял, сколько дал и сколько остаток…
// + что взял − что дал = что осталось»). Тот же акт, что видит головной (contragentReconciliation: начальный остаток,
// дата отсечения, одна строка инкассации на день у филиала), только словами заказчика: «взяли» — всё, что увеличивает
// его долг, «дали» — всё, что уменьшает. Считается в КНИГЕ КОНТРАГЕНТА (у филиала это книга головного — там его мост).
// Комментарии платежей в кабинет не отдаём — они служебные.
export async function clientAct(contragentId: string, from?: string, to?: string) {
  const book = await finRepo.contragentBook(contragentId)
  if (!book) return null
  const r = await contragentReconciliation(book.orgId, contragentId, from, to)
  // «N платежей» по-русски: 1 платёж, 2–4 платежа, 5+ платежей
  const pays = (n: number) => n > 1 ? ` · ${n} ${n % 10 === 1 && n % 100 !== 11 ? 'платёж' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'платежа' : 'платежей'}` : ''
  const title = (x: any) => x.type === 'sale' ? 'Взяли товар'
    : x.type === 'return_in' ? 'Вернули товар'
    : x.type === 'purchase' ? 'Дали товар'
    : x.type === 'return_out' ? 'Вам вернули товар'
    : x.dec > 0 ? 'Дали деньги' + pays(x.n) : 'Взяли деньги' + pays(x.n)
  return {
    with: book.orgName,
    // с какого дня считается: начало периода, иначе день переноса остатков из 1С
    since: from && (!book.cutoff || from > book.cutoff) ? from : book.cutoff,
    to: to || null,
    opening: r.totals.opening, took: r.totals.inc, gave: r.totals.dec, closing: r.totals.closing,
    rows: r.rows.map((x: any) => ({ date: String(x.date).slice(0, 10), title: title(x), number: x.number || '', took: x.inc, gave: x.dec, balance: x.balance })),
  }
}

// Рентабельность: по каждой продаже выручка − себестоимость = прибыль, маржа %.
// Рентабельность ПО ТОВАРУ за период: qty, выручка, себестоимость, прибыль, маржа %.
export async function profitByProduct(orgId: string, from?: string, to?: string) {
  const rows = await finRepo.profitByProduct(orgId, from, to)
  const items = rows.map(r => {
    const profit = r.revenue - r.cost
    return { id: r.id, name: r.name, qty: r.qty, revenue: r.revenue, cost: r.cost, profit, margin: r.revenue > 0 ? (profit / r.revenue) * 100 : 0 }
  })
  const revenue = items.reduce((s, x) => s + x.revenue, 0)
  const cost = items.reduce((s, x) => s + x.cost, 0)
  const profit = revenue - cost
  return { items, totals: { revenue, cost, profit, margin: revenue > 0 ? (profit / revenue) * 100 : 0 } }
}

export async function profit(orgId: string) {
  const rows = await finRepo.profitReport(orgId)
  const sales = rows.map(r => {
    const profit = r.revenue - r.cost
    return {
      id: r.id, number: r.number, date: r.date, client: r.client || '—',
      revenue: r.revenue, cost: r.cost, profit,
      margin: r.revenue > 0 ? (profit / r.revenue) * 100 : 0,
    }
  })
  const revenue = sales.reduce((s, x) => s + x.revenue, 0)
  const cost = sales.reduce((s, x) => s + x.cost, 0)
  const totalProfit = revenue - cost
  return {
    sales,
    totals: { revenue, cost, profit: totalProfit, margin: revenue > 0 ? (totalProfit / revenue) * 100 : 0 },
  }
}
