// ── ПЕРЕПРИВЯЗКА ПАРТИИ ПРИХОДНОЙ (слово владельца 15.12.2026) ─────────────────────────────────────────────────
// «Заказчик» в приходной — не поле, а расчёт: покупатель той расходной, которая списала товар этой партии
// (doc_links). «Изменить заказчика» = отдать партию ДРУГОЙ расходной того же товара; прежняя расходная взамен
// получает партии, которые были у новой (обмен равными количествами). Долги, склад и деньги не меняются:
// меняется подпись «ушло: …», колонка «Поставщик» расходных и себестоимость этих двух продаж, если цены партий разные.
import * as docRepo from '../repositories/document.repo'
import type { RelinkLotInput } from '../dto/document.dto'
import { lineAmount, priceForClient } from '../lib/lineAmount'

const r3 = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000
const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
const num = (n: number) => r3(n).toLocaleString('ru-RU', { maximumFractionDigits: 3 })
const money = (n: number) => r2(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dmy = (d: any) => { const x = String(d || '').slice(0, 10).split('-'); return x.length === 3 ? `${x[2]}.${x[1]}.${x[0]}` : '' }
const fail = (error: string) => ({ ok: false as const, error })

// Что в партии: товары приходной, кто их забрал и сколько свободно. С productId — ещё и кому можно отдать.
export async function lotInfo(docId: string, productId?: string) {
  const [d] = await docRepo.getDoc(docId)
  if (!d || d.type !== 'purchase') return fail('Это не приходная накладная')
  const [lines, sales] = await Promise.all([docRepo.lotLines(docId), docRepo.lotSales(docId)])
  const items = lines.map(l => {
    const ss = sales.filter(s => s.productId === l.productId)
    const used = r3(ss.reduce((a, s) => a + s.qty, 0))
    return { ...l, sales: ss, used, free: r3(Math.max(0, l.qty - used)) }
  })
  const candidates = productId
    ? (await docRepo.lotCandidates(d.orgId, docId, productId))
        .map(c => ({ ...c, can: r3(Math.max(0, c.sold - c.fromThis)) }))
        .filter(c => c.can > 0)
    : []
  return { ok: true as const, number: d.number, date: String(d.date || '').slice(0, 10), items, candidates }
}

// Перепривязать: dry = только посчитать и назвать домино (ничего не пишем).
export async function relinkLot(docId: string, input: RelinkLotInput, actor?: { name?: string } | null, dry = false) {
  const [p] = await docRepo.getDoc(docId)
  if (!p || p.type !== 'purchase') return fail('Это не приходная накладная')
  if (p.status !== 'posted') return fail('Приходная не проведена — партии у неё нет')
  if (!input.toSaleId) return fail('Выберите расходную')
  const [to] = await docRepo.getDoc(input.toSaleId)
  if (!to || to.type !== 'sale' || to.orgId !== p.orgId) return fail('Расходная не найдена в этой организации')
  if (to.status !== 'posted') return fail('Расходная не проведена')
  if ((to as any).transit) return fail('Сквозная расходная идёт мимо склада — партию ей не дать')
  const fromId = input.fromSaleId || null
  if (fromId === to.id) return fail('Партия уже у этой расходной')
  const [from] = fromId ? await docRepo.getDoc(fromId) : [null]
  if (fromId && (!from || from.type !== 'sale')) return fail('Прежняя расходная не найдена')

  const pid = input.productId
  const line = (await docRepo.lotLines(docId)).find(l => l.productId === pid)
  if (!line) return fail('Этого товара нет в приходной')

  const rows = await docRepo.lotLinkRows(pid, [docId, to.id, ...(fromId ? [fromId] : [])])
  const q = (r: { qty: any }) => Number(r.qty) || 0
  const sum = (a: Array<{ qty: any }>) => r3(a.reduce((s, r) => s + q(r), 0))
  const pFrom = fromId ? rows.filter(r => r.purchaseDocId === docId && r.saleDocId === fromId) : []
  const pTo = rows.filter(r => r.purchaseDocId === docId && r.saleDocId === to.id)
  const oTo = rows.filter(r => r.saleDocId === to.id && r.purchaseDocId !== docId)
  const usedAll = sum(rows.filter(r => r.purchaseDocId === docId))

  const have = fromId ? sum(pFrom) : r3(Math.max(0, line.qty - usedAll))     // сколько партии можно отдать
  const sold = await docRepo.soldQtyInDoc(to.id, pid)
  const room = r3(Math.max(0, sold - sum(pTo)))                              // сколько новая расходная может принять
  if (have <= 0) return fail(fromId ? 'Эта расходная из партии ничего не берёт' : 'Свободного остатка в партии нет')
  if (room <= 0) return fail('Выбранная расходная уже целиком идёт из этой партии')
  const max = Math.min(have, room)
  const Q = r3(Math.min(input.qty && input.qty > 0 ? input.qty : max, max))
  if (Q <= 0) return fail('Нечего перепривязывать')

  // Часть новой расходной может быть вообще без партии — её просто закрываем; остальное меняем местами.
  const uncovered = r3(Math.max(0, sold - sum(pTo) - sum(oTo)))
  const fill = r3(Math.min(Q, uncovered))
  const swap = r3(Q - fill)

  // Считаем новые количества связок в памяти, пишем одним батчем.
  const now = new Map<string, number>(rows.map(r => [r.id, q(r)]))
  const ins = new Map<string, number>()
  const take = (list: typeof rows, amount: number) => {
    const out: Array<{ purchaseDocId: string; qty: number }> = []
    let left = amount
    for (const r of list) {
      if (left <= 0) break
      const cur = now.get(r.id) || 0
      const t = r3(Math.min(cur, left))
      if (t <= 0) continue
      now.set(r.id, r3(cur - t)); left = r3(left - t)
      out.push({ purchaseDocId: r.purchaseDocId, qty: t })
    }
    return out
  }
  const give = (purchaseDocId: string, saleDocId: string, amount: number) => {
    const ex = rows.find(r => r.purchaseDocId === purchaseDocId && r.saleDocId === saleDocId)
    if (ex) now.set(ex.id, r3((now.get(ex.id) || 0) + amount))
    else { const k = purchaseDocId + '|' + saleDocId; ins.set(k, r3((ins.get(k) || 0) + amount)) }
  }
  if (fromId) take(pFrom, Q)
  const pieces = swap > 0 ? take(oTo, swap) : []           // партии, которые новая расходная отдаёт взамен
  give(docId, to.id, Q)
  if (fromId) for (const x of pieces) give(x.purchaseDocId, fromId, x.qty)

  // Имена и цены чужих партий — для домино и журнала.
  const [toBuyer] = to.contragentId ? await docRepo.contragentById(to.contragentId) : [null]
  const [fromBuyer] = from?.contragentId ? await docRepo.contragentById(from.contragentId) : [null]
  const named: Array<{ number: string; supplier: string; qty: number; price: number }> = []
  for (const x of pieces) {
    const [xd] = await docRepo.getDoc(x.purchaseDocId)
    const [xc] = xd?.contragentId ? await docRepo.contragentById(xd.contragentId) : [null]
    const xl = (await docRepo.lotLines(x.purchaseDocId)).find(l => l.productId === pid)
    named.push({ number: xd?.number || '—', supplier: xc?.name || '—', qty: x.qty, price: r2(xl?.price || 0) })
  }
  const lotPrice = r2(line.price)
  const shift = r2(named.reduce((s, x) => s + x.qty * (lotPrice - x.price), 0))   // + себестоимость новой расходной выросла
  const toName = `${to.number} (${toBuyer?.name || '—'}, ${dmy(to.date)})`
  const fromName = from ? `${from.number} (${fromBuyer?.name || '—'}, ${dmy(from.date)})` : 'свободный остаток партии'
  const piecesText = named.map(x => `${x.number} · ${x.supplier} · ${num(x.qty)} по ${money(x.price)}`).join('; ')

  const lines: string[] = [
    `«${line.name}» ${num(Q)} из партии ${p.number} (по ${money(lotPrice)}): ${fromName} → ${toName}.`,
  ]
  if (named.length) lines.push(from
    ? `Взамен ${from.number} получает партии: ${piecesText}.`
    : `У ${to.number} освобождаются партии: ${piecesText}.`)
  if (fill > 0) lines.push(from
    ? `${num(fill)} у ${to.number} были без партии — теперь ${from.number} останется без партии на ${num(fill)} (себестоимость — по последнему приходу).`
    : `${num(fill)} у ${to.number} были без партии — теперь закрыты этой.`)
  if (String(to.date) < String(p.date)) lines.push(`⚠ Расходная от ${dmy(to.date)} раньше прихода ${dmy(p.date)}.`)
  if (fill > 0) lines.push(`Себестоимость ${to.number} по этим ${num(fill)} теперь считается по цене партии — ${money(lotPrice)}.`)
  if (named.length) lines.push(shift === 0
    ? 'Цены партий одинаковые — себестоимость продаж не меняется.'
    : `Себестоимость ${to.number}: ${shift > 0 ? '+' : '−'}${money(Math.abs(shift))} ₸` + (from ? `, ${from.number}: ${shift > 0 ? '−' : '+'}${money(Math.abs(shift))} ₸.` : '.'))
  lines.push('Долги, склад и деньги не меняются.')

  const plan = { qty: Q, max, product: line.name, to: to.number, from: from?.number || null, shift, lines }
  if (dry) return { ok: true as const, dry: true, ...plan }

  const upd: Array<{ id: string; qty: number }> = [], del: string[] = []
  for (const r of rows) {
    const v = now.get(r.id) || 0
    if (v <= 0) del.push(r.id)
    else if (v !== q(r)) upd.push({ id: r.id, qty: v })
  }
  const insRows = Array.from(ins.entries()).map(([k, qty]) => { const [purchaseDocId, saleDocId] = k.split('|'); return { purchaseDocId, saleDocId, productId: pid, qty } })
  const userName = actor?.name || ''
  const detail = lines.slice(0, -1).join(' ')
  const hist = [docId, to.id, ...(fromId ? [fromId] : [])].map(documentId => ({ documentId, action: 'relink', detail, userName }))
  await docRepo.applyLotRelink(upd, del, insRows, hist)
  return { ok: true as const, dry: false, ...plan }
}

// ── «КОГО ПИШУ — ТОМУ ОТПРАВЛЯЮ» (слово владельца 15.12.2026: «мне надо: кого тут пишу, тому я отправляю») ─────
// В окне «Заказчик» выбирают КОНТРАГЕНТА, а что сделать с накладными, решает программа:
//  A. у него уже есть расходная с этим товаром → партия привязывается к ней (новой накладной нет, долги те же);
//  B. партия свободна → ему выписывается расходная днём прихода по его цене (как «получатель» в приходной);
//  C. партию забрала расходная другого покупателя → товар переадресуется: расходная целиком переписывается на него
//     (если в ней только этот товар) либо строка уходит из неё в новую расходную. Долг переходит с прежнего на нового.
// dry = только посчитать и назвать домино.
export async function sendLotTo(docId: string, input: RelinkLotInput, actor?: { name?: string } | null, dry = false) {
  const [p] = await docRepo.getDoc(docId)
  if (!p || p.type !== 'purchase') return fail('Это не приходная накладная')
  if (p.status !== 'posted') return fail('Приходная не проведена — партии у неё нет')
  if (!input.toContragentId) return fail('Выберите заказчика')
  const [c] = await docRepo.contragentById(input.toContragentId)
  if (!c) return fail('Заказчик не найден')
  if (c.id === p.contragentId) return fail('Это поставщик этой накладной')
  const pid = input.productId
  const line = (await docRepo.lotLines(docId)).find(l => l.productId === pid)
  if (!line) return fail('Этого товара нет в приходной')
  const fromId = input.fromSaleId || null
  const [from] = fromId ? await docRepo.getDoc(fromId) : [null]
  if (fromId && (!from || from.type !== 'sale' || from.orgId !== p.orgId)) return fail('Прежняя расходная не найдена')

  // «ОСТАВИТЬ НА ЦЕНТР-СКЛАДЕ» (слово владельца 18.12.2026: «я хотел, чтоб она осталась Центр-Склада, а Центр-Склад в
  // изменении заказчика не выбирается»). Заказчик — НАШ СКЛАД: товар никому не отправляем, а снимаем привязку партии
  // к расходной — партия снова свободна («никому не ушло»). Сама расходная не меняется: покупателю отгружено, долг его.
  if ((c as any).warehouseRefId) {
    if (String((c as any).warehouseRefId) !== String(p.warehouseId)) return fail(`Партия лежит на другом складе — на «${c.name}» её переносят перемещением`)
    if (!from) return fail(`Этот остаток партии и так на складе «${c.name}» — никому не ушёл`)
    const rows = await docRepo.lotLinkRows(pid, [docId, from.id])
    const mine = rows.filter(r => r.purchaseDocId === docId && r.saleDocId === from.id)
    const have = r3(mine.reduce((a, r) => a + (Number(r.qty) || 0), 0))
    if (have <= 0) return fail('Эта расходная из партии ничего не берёт')
    const Q = r3(Math.min(input.qty && input.qty > 0 ? input.qty : have, have))
    const [fb] = from.contragentId ? await docRepo.contragentById(from.contragentId) : [null]
    const fromName = `${from.number} (${fb?.name || '—'}, ${dmy(from.date)})`
    const lines = [
      `«${line.name}» ${num(Q)} из партии ${p.number}: привязка к ${fromName} снимается — эти ${num(Q)} остаются на складе «${c.name}» (никому не ушли).`,
      `Расходная ${from.number} не меняется: товар покупателю отгружен, его долг прежний. Себестоимость этих ${num(Q)} у неё будет считаться по последнему приходу, а не по этой партии (${money(r2(line.price))}).`,
      'Долги, склад и деньги не меняются.',
    ]
    const plan = { qty: Q, max: have, product: line.name, to: c.name, from: from.number, shift: 0, lines, mode: 'release' as const }
    if (dry) return { ok: true as const, dry: true, ...plan }
    const upd: Array<{ id: string; qty: number }> = [], del: string[] = []
    let left = Q
    for (const r of mine) {
      if (left <= 0) break
      const cur = Number(r.qty) || 0
      const t = r3(Math.min(cur, left)); left = r3(left - t)
      if (r3(cur - t) <= 0) del.push(r.id); else upd.push({ id: r.id, qty: r3(cur - t) })
    }
    const userName = actor?.name || ''
    const detail = lines.slice(0, -1).join(' ')
    await docRepo.applyLotRelink(upd, del, [], [docId, from.id].map(documentId => ({ documentId, action: 'relink', detail, userName })))
    return { ok: true as const, dry: false, ...plan }
  }
  if (from && from.contragentId === c.id) return fail('Партия и так у этого заказчика')

  // A. Заказчику этот товар УЖЕ ОТГРУЖЕН, а прихода под отгрузку нет (расходная без партии) — значит это и есть
  // его товар: привязываем партию к той расходной, новую не выписываем. Расходные, уже закрытые другими партиями,
  // сюда не идут: постоянный покупатель берёт один товар много раз, и «отправить ему» — это новая отгрузка.
  const open = (x: { sold: number; fromThis: number; fromOther: number }) => r3(x.sold - x.fromThis - x.fromOther)
  const own = (await docRepo.lotCandidates(p.orgId, docId, pid))
    .filter(x => x.buyerId === c.id && x.saleId !== fromId && open(x) > 0.0005)
    .sort((a, b) => open(b) - open(a) || String(b.date).localeCompare(String(a.date)))
  if (own.length) {
    const cap = open(own[0])
    const r = await relinkLot(docId, { productId: pid, fromSaleId: fromId, toSaleId: own[0].saleId, qty: Math.min(input.qty && input.qty > 0 ? input.qty : cap, cap) }, actor, dry)
    if (!r.ok) return r
    return { ...r, max: Math.min(r.max, cap), mode: 'relink' as const, lines: [`«${c.name}» этот товар уже отгружен без прихода (${own[0].number}, ${num(cap)}) — партия привязывается к той расходной, новая накладная не создаётся.`, ...r.lines] }
  }

  const rows = await docRepo.lotLinkRows(pid, [docId, ...(fromId ? [fromId] : [])])
  const q = (r: { qty: any }) => Number(r.qty) || 0
  const pFrom = fromId ? rows.filter(r => r.purchaseDocId === docId && r.saleDocId === fromId) : []
  const usedAll = r3(rows.filter(r => r.purchaseDocId === docId).reduce((a, r) => a + q(r), 0))
  const have = fromId ? r3(pFrom.reduce((a, r) => a + q(r), 0)) : r3(Math.max(0, line.qty - usedAll))
  if (have <= 0) return fail(fromId ? 'Эта расходная из партии ничего не берёт' : 'Свободного остатка в партии нет')
  const Q = r3(Math.min(input.qty && input.qty > 0 ? input.qty : have, have))

  const refsRepo = await import('../repositories/refs.repo')
  const [prod] = await refsRepo.productsWithOrgPrices(p.orgId, [pid])
  const listPrice = priceForClient(prod, (c as any).priceType || 'retail')
  const isBranch = !!(c as any).orgRefId && (c as any).orgRefId !== p.orgId
  const userName = actor?.name || ''
  const docSvc = await import('./document.service')
  const pLine = (await docRepo.linesWithProduct(docId)).find(l => l.productId === pid)
  const out: string[] = []

  // B. Партия свободна — выписываем заказчику расходную днём прихода.
  if (!from) {
    const price = listPrice > 0 ? listPrice : r2(line.price)
    const widthCm = pLine?.widthCm != null ? Number(pLine.widthCm) : undefined
    const sum = lineAmount({ name: line.name, qty: Q, price, widthCm })
    out.push(`«${line.name}» ${num(Q)} из партии ${p.number} уходит заказчику «${c.name}».`)
    out.push(`Ему выписывается расходная от ${dmy(p.date)}: ${num(Q)} по ${money(price)} = ${money(sum)} ₸${listPrice > 0 ? '' : ' (цены продажи для него в прайсе нет — взята цена прихода, поправьте в расходной)'}.`)
    out.push(`Долг «${c.name}» вырастет на ${money(sum)} ₸, со склада уйдёт ${num(Q)} днём ${dmy(p.date)}.`)
    if (isBranch) out.push(`«${c.name}» — наш филиал: у него тем же днём появится приходная на эту сумму.`)
    if (dry) return { ok: true as const, dry: true, mode: 'ship' as const, qty: Q, max: have, product: line.name, lines: out }
    const sale = await docSvc.createSale({
      orgId: p.orgId, contragentId: c.id, warehouseId: p.warehouseId as string, date: String(p.date).slice(0, 10),
      lines: [{ productId: pid, name: line.name, qty: Q, unit: pLine?.unit || 'шт', price, widthCm }],
      comment: `Отправлено заказчику из приходной ${p.number}`,
      // Ушёл весь приход — это та же «отгрузка получателю» (день и количество дальше едут за приходной).
      // Ушла часть — связи-цепочки нет: иначе правка количества приходной выставила бы его каждой такой расходной.
      ...(Q >= line.qty - 0.0005 ? { originDocId: p.id } : { lotFirst: [p.id] }),
    } as any)
    await docRepo.applyLotRelink([], [], [], [
      { documentId: docId, action: 'relink', detail: `Заказчик партии «${line.name}» ${num(Q)}: «${c.name}» — расходная ${sale.number}`, userName },
      { documentId: sale.id, action: 'relink', detail: `Создана из приходной ${p.number} — «Заказчик → изменить»`, userName },
    ])
    return { ok: true as const, dry: false, mode: 'ship' as const, qty: Q, max: have, product: line.name, lines: out, saleNumber: sale.number }
  }

  // C. Партию забрала расходная другого покупателя — переадресуем товар.
  if (from.status !== 'posted') return fail('Прежняя расходная не проведена')
  const [x] = from.contragentId ? await docRepo.contragentById(from.contragentId) : [null]
  const payRepo = await import('../repositories/payment.repo')
  const paid = Math.max(Number((from as any).paidSum) || 0, await payRepo.sumInByDocument(from.id))
  if (paid > 0) return fail(`По расходной ${from.number} есть оплата от «${x?.name || '—'}» (${money(paid)} ₸) — деньги сами не переносим. Сначала разберите оплату.`)
  if ((from as any).sourceOrderId) {
    const orderRepo = await import('../repositories/order.repo')
    const [card] = await orderRepo.getOrder((from as any).sourceOrderId)
    if ((card as any)?.source === 'cashier') return fail('Это чек кассы — его переадресовать нельзя, оформляйте возврат')
  }
  const sl = (await docRepo.linesWithProduct(from.id)).filter(l => l.role === 'main')
  const mine = sl.filter(l => l.productId === pid)
  const others = sl.filter(l => l.productId !== pid)
  if (mine.length !== 1) return fail(`В расходной ${from.number} этот товар стоит ${mine.length ? 'несколькими строками' : 'не строкой'} — поправьте её руками`)
  const ml = mine[0]
  const lq = Number(ml.qty) || 0
  const widthCm = ml.widthCm != null ? Number(ml.widthCm) : undefined
  const oldPrice = Number(ml.price) || 0
  const price = listPrice > 0 ? listPrice : oldPrice
  const oldSum = lineAmount({ name: (ml as any).name, qty: Q, price: oldPrice, widthCm })
  const newSum = lineAmount({ name: (ml as any).name, qty: Q, price, widthCm })
  const whole = !others.length && Q >= lq - 0.0005
  const xBranch = !!(x as any)?.orgRefId && (x as any).orgRefId !== p.orgId
  const priceNote = price === oldPrice ? `цена прежняя — ${money(price)}` : `цена по его прайсу: ${money(oldPrice)} → ${money(price)}`

  out.push(`«${line.name}» ${num(Q)} из партии ${p.number}: «${x?.name || '—'}» → «${c.name}».`)
  if (whole) out.push(`Расходная ${from.number} от ${dmy(from.date)} целиком переписывается на «${c.name}» (${priceNote}).`)
  else {
    out.push(Q >= lq - 0.0005
      ? `Из расходной ${from.number} («${x?.name || '—'}») строка уходит совсем, остальные ${others.length} поз. остаются.`
      : `В расходной ${from.number} («${x?.name || '—'}») количество уменьшается: ${num(lq)} → ${num(lq - Q)}.`)
    out.push(`«${c.name}» получает новую расходную от ${dmy(from.date)}: ${num(Q)} по ${money(price)} = ${money(newSum)} ₸ (${priceNote}).`)
  }
  out.push(`Долг «${x?.name || '—'}» уменьшится на ${money(oldSum)} ₸, долг «${c.name}» вырастет на ${money(newSum)} ₸.`)
  if (xBranch) out.push(`«${x?.name}» — наш филиал: его приходная ${whole ? 'сторнируется' : 'уменьшится'}, товар уйдёт с его склада.`)
  if (isBranch) out.push(`«${c.name}» — наш филиал: у него тем же днём появится приходная.`)
  if (price <= 0) out.push('⚠ Цены нет — расходная выйдет на 0 ₸, впишите цену в ней.')
  out.push('Склад головного и деньги не меняются. Карточка-заявка прежнего заказчика остаётся как была.')
  if (dry) return { ok: true as const, dry: true, mode: 'readdress' as const, qty: Q, max: have, product: line.name, lines: out }

  let saleNumber = from.number
  if (whole) {
    await docSvc.updateDocument(from.id, { contragentId: c.id, __remirror: true, ...(price !== oldPrice ? { lines: [{ id: ml.id, price }] } : {}) }, actor)
  } else {
    if (Q >= lq - 0.0005) {
      const del = await docSvc.deleteDocumentLine(from.id, ml.id, actor)
      if (!del.ok) return del
      await docRepo.dropSaleLinks(from.id, pid)
      try { const { applyToChildren } = await import('./docSync.service'); await applyToChildren(from.id, actor as any, true) } catch (e) { console.error('sendLotTo mirror', from.number, e) }
    } else {
      await docSvc.updateDocument(from.id, { lines: [{ id: ml.id, qty: r3(lq - Q) }], __noChain: true }, actor)
      // Расходная была «отгрузкой получателю» этой приходной один к одному — после дробления это уже не так.
      if ((from as any).originDocId) await docRepo.updateDoc(from.id, { originDocId: null } as any)
      // Связки: у прежней расходной из этой партии снимаем ровно переадресованное.
      const upd: Array<{ id: string; qty: number }> = [], del: string[] = []
      let left = Q
      for (const r of pFrom) { if (left <= 0) break; const t = r3(Math.min(q(r), left)); left = r3(left - t); if (q(r) - t <= 0.0005) del.push(r.id); else upd.push({ id: r.id, qty: r3(q(r) - t) }) }
      await docRepo.applyLotRelink(upd, del, [], [])
    }
    const sale = await docSvc.createSale({
      orgId: p.orgId, contragentId: c.id, warehouseId: (from.warehouseId || p.warehouseId) as string, date: String(from.date).slice(0, 10),
      lines: [{ productId: pid, name: (ml as any).name, qty: Q, unit: ml.unit || 'шт', price, widthCm }],
      comment: `Переадресовано из ${from.number} («${x?.name || '—'}») — приходная ${p.number}`, lotFirst: [p.id],
    } as any)
    saleNumber = sale.number
    await docRepo.applyLotRelink([], [], [], [{ documentId: sale.id, action: 'relink', detail: `Создана переадресацией из ${from.number} — «Заказчик → изменить» в приходной ${p.number}`, userName }])
  }
  await docRepo.applyLotRelink([], [], [], [
    { documentId: docId, action: 'relink', detail: out.slice(0, 3).join(' '), userName },
    { documentId: from.id, action: 'relink', detail: `Переадресовано заказчику «${c.name}»: «${line.name}» ${num(Q)}${whole ? '' : ' → ' + saleNumber}`, userName },
  ])
  return { ok: true as const, dry: false, mode: 'readdress' as const, qty: Q, max: have, product: line.name, lines: out, saleNumber }
}
