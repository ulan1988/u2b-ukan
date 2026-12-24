// КАБИНЕТ «ПРИЁМКА / РАСКРОЙ» (слово владельца 24.12.2026: «раскрой списывает, карточка — нет»).
// Запуск: (1) со склада материала производителя снимаются целые листы цвета и размера (FIFO), (2) заказ уходит
// мастеру карточкой ЗК в книге производителя (или берётся уже принятая ЗК из кабинета клиента), в журнале карточки
// запись 'raskroy' — по ней produceToBase второй раз лист не снимает, (3) изделия из остатков листа выпускаются
// в запас без списания листа, (4) необработанный остаток встаёт в «Отложенные». Отмена отыгрывает всё это обратно.
import type { z } from 'zod'
import type { Session } from '../lib/auth'
import * as repo from '../repositories/raskroy.repo'
import * as orderRepo from '../repositories/order.repo'
import * as refsRepo from '../repositories/refs.repo'
import { today } from '../lib/num'
import { itemName } from '../lib/itemName'
import { ralOfSheetKey } from '../lib/ral'
// цвет в имени изделия — по нашей палитре («7024М»), а не служебный ключ склада («7024 матовый»)
const nameColor = (key: string) => ralOfSheetKey(key).label || key
import type { raskroyLaunchSchema, raskroyDeferredSchema } from '../dto/raskroy.dto'

type Launch = z.infer<typeof raskroyLaunchSchema>
type DeferredIn = z.infer<typeof raskroyDeferredSchema>
const PAY: Record<string, string> = { kaspi: 'Каспи', cash: 'Наличные', none: 'Не оплачено' }
const dayStart = () => new Date(`${today()}T00:00:00+05:00`)   // начало дня по Астане
const sizeLabel = (s: string) => s === '2.5' ? '1,25×2,5 м' : '1,25×2 м'

// Орг раскроя — производитель (Нипа листогиб). Кабинет головного тоже работает на неё.
export async function raskroyOrg(session: Session): Promise<string | null> {
  const own = await refsRepo.orgById(session.orgId)
  if (own?.kind === 'producer_seller') return own.id
  const all = await refsRepo.listOrganizations()
  return (all.find((o: any) => o.kind === 'producer_seller') as any)?.id || null
}

// Кто за раскроем: сотрудник производителя, выбранный на входе в кабинет (слово владельца 24.12.2026 —
// «кто зашёл по ссылке, выбирает себя из работников Нипы»). Его имя пишется в раскрой, карточку и журнал.
export async function asWorker(orgId: string, workerId: string | null | undefined, actor: Session): Promise<Session | null> {
  if (!workerId) return actor
  const { listEmployees } = await import('./employee.service')
  const e = (await listEmployees(orgId)).find((x: any) => x.id === workerId)
  return e ? { ...actor, name: e.name } : null
}

async function retailContact(orgId: string): Promise<string | null> {
  const list: any[] = await refsRepo.listContragents(orgId)
  return list.find(c => c.orgId === orgId && /розничн/i.test(c.name || ''))?.id || null
}

// Последняя отметка раскроя на карточке: 'raskroy' — лист списан раскроем, 'raskroyUndo' — раскрой отменён.
export async function cutByRaskroy(cardId: string): Promise<boolean> {
  const hist: any[] = await orderRepo.historyByCard(cardId)
  const marks = hist.filter(h => h.action === 'raskroy' || h.action === 'raskroyUndo')
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
  return marks.length > 0 && marks[marks.length - 1].action === 'raskroy'
}

// ОСТАТКИ СКЛАД (слово владельца 29.12.2026: «в себестоимость не входит»): сколько штук каждой позиции карточки
// раскрой сделал из старых кусков. Ключ — имя позиции + ширина, см. По нему выпуск не считает им себестоимость.
export const stockPartKey = (name: string, cm: number) => `${(name || '').trim().toLowerCase()}|${Math.round(cm * 10)}`
export async function stockPartsOfCard(cardId: string): Promise<Map<string, number>> {
  const m = new Map<string, number>()
  for (const r of await repo.runsOfCard(cardId) as any[]) for (const f of r.plan?.fromStock || []) {
    const k = stockPartKey(f.name, Number(f.cm)); m.set(k, (m.get(k) || 0) + (Number(f.qty) || 0))
  }
  return m
}

// ── Экран: склад листов, отложенные, заказы на раскрой, журнал дня, цены ──
export async function state(orgId: string) {
  const { sheetsForRaskroy } = await import('./material.service')
  const materialRepo = await import('../repositories/material.repo')
  const { listEmployees } = await import('./employee.service')
  const [sheets, deferred, runs, costs, prices, types, inbox, cags, staff] = await Promise.all([
    sheetsForRaskroy(orgId), repo.pendingDeferred(orgId), repo.runsSince(orgId, dayStart()),
    repo.costs(orgId), repo.izdeliePrices(orgId), materialRepo.listSpecTypes(), inboxCards(orgId), refsRepo.listContragents(orgId),
    listEmployees(orgId),
  ])
  const seen = new Set<string>()
  const standards = (types as any[]).map(t => ({ name: String(t.name || '').trim(), cm: Number(t.widthCm) || 0 }))
    .filter(t => t.name && t.cm > 0 && !seen.has(t.name.toLowerCase()) && seen.add(t.name.toLowerCase()))
    .sort((a, b) => b.cm - a.cm)
  return {
    orgId, sheets, costs, prices, inbox, standards,
    staff: (staff as any[]).map(e => ({ id: e.id, name: e.name, position: e.position || '' })),
    contragents: (cags as any[]).filter(c => !c.orgRefId).map(c => ({ id: c.id, name: c.name, priceType: c.priceType || 'retail', own: c.orgId === orgId })),
    deferred: deferred.map((d: any) => ({ id: d.id, color: d.color, size: d.size, cm: Number(d.widthCm), qty: d.qty, at: d.createdAt, runId: d.runId })),
    runs: runs.map((r: any) => ({ id: r.id, number: r.number, cardId: r.cardId, color: r.color, size: r.size, sheets: r.sheets, at: r.createdAt, undone: !!r.undoneAt, by: r.createdBy, plan: r.plan })),
  }
}

// Заказы на раскрой: карточки мастера своей книги, которые мастер ПРИНЯЛ (и ещё не выпустил), по цветам листа.
async function inboxCards(orgId: string) {
  const { sheetKeyOf, sheetsForRaskroy } = await import('./material.service')
  const { specWidths, specWidthOf, madeHere } = await import('./producer.service')
  const cards: any[] = (await orderRepo.listByOrg(orgId)).filter((o: any) => !o.isCancelled && !o.isDraft && !o.linkedDocId
    && o.kind === 'sale' && o.source !== 'cashier' && ['accepted', 'working'].includes(o.prodPhase))
  if (!cards.length) return []
  const [pos, types, ours, sheets, runs, stock, claims] = await Promise.all([
    orderRepo.positionsByCards(cards.map(c => c.id)), specWidths(), madeHere(), sheetsForRaskroy(orgId),
    repo.runsSince(orgId, new Date(Date.now() - 30 * 86400000)), repo.finishedStock(orgId), repo.stockClaims(orgId),
  ])
  const decors = Array.from(new Set(sheets.map(s => s.key).filter(k => !/\d{4}/.test(k))))
  const done = new Set(runs.filter((r: any) => !r.undoneAt && r.cardId).map((r: any) => r.cardId + '|' + r.color))
  return cards.map(c => {
    const groups = new Map<string, { color: string; rows: { posId: string; name: string; cm: number; qty: number; price: number; fromStock: number; inStock: number }[] }>()
    for (const p of pos.filter((x: any) => x.cardId === c.id)) {
      const name = (p.name1c || p.oral || '').trim()
      if (!name || !(Number(p.qty) > 0) || !ours(p.productId, name)) continue
      const cm = Number(p.widthCm) > 0 ? Number(p.widthCm) : specWidthOf(types, name)
      const color = sheetKeyOf(name, decors)
      if (!cm || !color) continue
      const g = groups.get(color) || { color, rows: [] }
      const fromStock = Number((p as any).stockQty) || 0
      g.rows.push({ posId: p.id, name, cm, qty: Number(p.qty), price: Number(p.price) || 0, fromStock, inStock: freeStock(stock, claims, name, p.id) })
      groups.set(color, g)
    }
    return { id: c.id, from: c.fromName || '', comment: c.comment || '', at: c.createdAt, phase: c.prodPhase,
      colors: Array.from(groups.values()).map(g => ({ ...g, done: done.has(c.id + '|' + g.color), allStock: g.rows.every(r => r.fromStock >= r.qty) })) }
  }).filter(c => c.colors.length)
}

// Свободный готовый товар по имени: остаток склада производителя минус то, что уже отпущено под другие позиции.
function freeStock(stock: Map<string, number>, claims: { posId: string; k: string; q: number }[], name: string, posId: string) {
  const k = name.trim().toLowerCase()
  const taken = claims.filter(c => c.k === k && c.posId !== posId).reduce((s, c) => s + c.q, 0)
  return Math.max(0, Math.floor((stock.get(k) || 0) - taken))
}

// ── ИЗ ЗАПАСА (слово владельца 24.12.2026: «отпустить заказ из готового товара из запаса»). Позиция заказа мастеру
//    закрывается готовым товаром со склада производителя: в позиции помечается, сколько взято из запаса
//    (`order_positions.stock_qty`), и производство (`produceToBase`) выпускает и режет только остаток. Сам товар уходит
//    со склада расходной, как обычно. Свободно = остаток склада − отпущенное под другие открытые карточки. ──
export async function fromStock(orgId: string, i: { cardId: string; posIds: string[]; on: boolean }, actor: Session) {
  const [card]: any[] = await orderRepo.getOrder(i.cardId)
  if (!card || card.orgId !== orgId || card.isCancelled) return { ok: false as const, error: 'Карточка не найдена' }
  if (card.linkedDocId) return { ok: false as const, error: 'По карточке уже есть накладная — товар ушёл' }
  const { alreadyProduced } = await import('./producer.service')
  if (await alreadyProduced(i.cardId)) return { ok: false as const, error: 'Мастер уже выпустил эту карточку — из запаса не отпустить' }
  const { sheetKeyOf, sheetsForRaskroy } = await import('./material.service')
  const [pos, stock, claims, runs, sheets] = await Promise.all([
    orderRepo.positionsByCard(i.cardId), repo.finishedStock(orgId), repo.stockClaims(orgId),
    repo.runsSince(orgId, new Date(Date.now() - 30 * 86400000)), sheetsForRaskroy(orgId),
  ])
  const decors = Array.from(new Set(sheets.map(s => s.key).filter(k => !/\d{4}/.test(k))))
  const cut = new Set(runs.filter((r: any) => !r.undoneAt && r.cardId === i.cardId).map((r: any) => r.color))
  const done: string[] = [], short: string[] = []
  for (const p of (pos as any[]).filter(x => i.posIds.includes(x.id))) {
    const name = (p.name1c || p.oral || '').trim(), qty = Number(p.qty) || 0
    if (cut.has(sheetKeyOf(name, decors))) return { ok: false as const, error: `«${name}»: этот цвет уже раскроен — сначала отмените раскрой` }
    if (!i.on) { if (Number(p.stockQty) > 0) { await repo.setStockQty(p.id, 0); done.push(name) } continue }
    const q = Math.min(qty, freeStock(stock, claims, name, p.id))
    if (q <= 0) { short.push(name); continue }
    await repo.setStockQty(p.id, q)
    claims.push({ cardId: i.cardId, posId: p.id, k: name.toLowerCase(), q })
    done.push(`${name} — ${q}${q < qty ? ` из ${qty}` : ''} шт`)
  }
  if (done.length) await orderRepo.insertHistory({ cardId: i.cardId, action: 'fromStock', userName: actor.name || 'Раскрой',
    detail: i.on ? `📦 Из запаса: ${done.join('; ')} — производство по ним не нужно` : `↩ Вернули в раскрой (не из запаса): ${done.join('; ')}` })
  return { ok: true as const, done, short }
}

// Позиции карточки мастера: «Изделие {цвет} {см} см», цена за см.
// price строки — цена за 1 см (вписанная руками цена штуки уже пересчитана экраном), иначе общая цена за см.
const izdPositions = (color: string, rows: { cm: number; qty: number; price?: number }[], perCm: number) =>
  rows.map(r => { const n = itemName({ name: 'Изделие', color: nameColor(color), cm: r.cm }); return { name1c: n, oral: n, qty: r.qty, unit: 'шт', price: r.price != null ? r.price : perCm, widthCm: r.cm, payment: '' } })
const itemPositions = (color: string, items: { name: string; cm: number; qty: number }[], perCm: number) =>
  items.map(it => {
    const izd = /^изделие/i.test(it.name)
    const n = izd ? itemName({ name: 'Изделие', color: nameColor(color), cm: it.cm }) : itemName({ name: it.name, color: nameColor(color) })
    // у изделия цена за см, у детали — за штуку (см × ₸/см)
    return { name1c: n, oral: n, qty: it.qty, unit: 'шт', price: izd ? perCm : Math.round(it.cm * perCm * 100) / 100, widthCm: izd ? it.cm : undefined, payment: '' }
  })

async function newMasterCard(orgId: string, i: { contactId?: string; clientName: string; comment: string; payment: string; positions: any[] }, actor: Session, why: string) {
  const { createOrder } = await import('./order.service')
  const contactId = i.contactId || await retailContact(orgId) || undefined
  const note = [i.clientName && `Клиент: ${i.clientName}`, i.comment, `Оплата: ${PAY[i.payment] || PAY.none}`, why].filter(Boolean).join(' · ')
  const res: any = await createOrder({
    orgId, kind: 'sale', prodOrder: true, source: 'raskroy', fromName: i.clientName || '', contactId,
    comment: note, positions: i.positions,
  } as any, actor)
  return res?.id as string
}

// ── ЗАПУСК ──
export async function launch(orgId: string, i: Launch, actor: Session) {
  const runs = await repo.runsSince(orgId, dayStart())
  if (i.clientKey) {
    const same: any = runs.find((r: any) => r.plan?.clientKey === i.clientKey && !r.undoneAt)
    if (same) return { ok: true as const, repeated: true, id: same.id, number: same.number, cardId: same.cardId }
  }
  if (!i.cardId && !i.rows.length && !i.toStock.length) return { ok: false as const, error: 'Нечего запускать: нет ни заказа, ни изделий из остатков' }
  if (i.cardId) {
    const [o] = await orderRepo.getOrder(i.cardId)
    if (!o || o.orgId !== orgId) return { ok: false as const, error: 'Карточка не найдена в книге производителя' }
    if (o.isCancelled || o.linkedDocId) return { ok: false as const, error: `${i.cardId}: карточка отменена или уже проведена` }
  }
  // «Остатки склад»: имя позиции — как в карточке мастера; больше, чем заказано, из остатков не сделать.
  const izdName = (cm: number) => itemName({ name: 'Изделие', color: nameColor(i.color), cm })
  const fromStock = i.fromStock.map(f => ({ name: i.cardId && f.name ? f.name : izdName(f.cm), cm: f.cm, qty: f.qty }))
  const stockQty = fromStock.reduce((a, f) => a + f.qty, 0)
  const byCm = (list: { cm: number; qty: number }[], cm: number) => list.filter(x => Math.abs(x.cm - cm) < 0.01).reduce((a, x) => a + x.qty, 0)
  const over = fromStock.find(f => byCm(fromStock, f.cm) > byCm(i.rows, f.cm))
  if (over) return { ok: false as const, error: `Из остатков склада отмечено больше, чем в заказе: ${over.cm} см` }
  const mat = await import('./material.service')
  const take = await mat.takeSheetsExact(orgId, i.color, i.size, i.sheets)
  if (!take.ok) return { ok: false as const, error: take.error }
  const back = () => mat.returnTaken(orgId, take.taken)
  const d = today()
  const number = `РС-${String((await repo.countRunsSince(orgId, dayStart())) + 1).padStart(4, '0')}-${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(2, 4)}`
  const who = actor.name || 'Раскрой'
  let cardId = i.cardId || null
  let createdCard = false
  try {
    if (!cardId && i.rows.length) {
      cardId = await newMasterCard(orgId, { ...i, positions: izdPositions(i.color, i.rows, i.pricePerCm) }, actor, `раскрой ${number}`)
      if (!cardId) throw new Error('Карточка мастеру не создалась')
      createdCard = true
    }
  } catch (e: any) { await back(); return { ok: false as const, error: e?.message || 'Карточка мастеру не создалась' } }

  let prodDocId: string | null = null, prodNumber = ''
  if (i.toStock.length) {
    const { produceToStock } = await import('./producer.service')
    const res: any = await produceToStock(orgId, i.toStock.map(t => ({ name: t.name, color: nameColor(i.color), cm: /^изделие/i.test(t.name) ? t.cm : undefined, qty: t.qty })), actor, d,
      { noCut: true, comment: `Производство на запас · из остатков раскроя ${number}` })
    if (res?.ok === false) {
      if (createdCard && cardId) { const { deleteOrder } = await import('./order.service'); await deleteOrder(cardId, actor) }
      await back()
      return { ok: false as const, error: `Изделия из остатков не выпущены: ${res.error}` }
    }
    prodDocId = res.docId || null; prodNumber = res.number || ''
  }
  const [run] = await repo.insertRun({ orgId, number, cardId, color: i.color, size: i.size, sheets: i.sheets, taken: take.taken, prodDocId,
    createdBy: who, plan: { ...i.plan, clientKey: i.clientKey || '', createdCard, prodNumber, payment: i.payment, pricePerCm: i.pricePerCm, rows: i.rows, fromStock, toStock: i.toStock, deferred: i.deferred, clientName: i.clientName, comment: i.comment } })
  await repo.insertDeferred(i.deferred.map(x => ({ orgId, runId: run.id, color: i.color, size: i.size, widthCm: String(x.cm), qty: x.qty })))
  if (cardId) await orderRepo.insertHistory({ cardId, action: 'raskroy', userName: who,
    detail: `✂ Раскрой ${number}: ${i.color}, ${sizeLabel(i.size)} — листов ${i.sheets}${stockQty ? ` · из остатков склада ${stockQty} шт` : ''}${prodNumber ? ` · из остатков в запас ${prodNumber}` : ''}${i.deferred.length ? ` · отложено ${i.deferred.reduce((a, x) => a + x.qty, 0)}` : ''} · лист списан раскроем` })
  if (i.sheets) await mat.logSheetMove(orgId, i.color, -i.sheets, `${who} · раскрой ${number}`)
  return { ok: true as const, id: run.id, number, cardId, prodNumber, sheets: i.sheets }
}

// ── ОТМЕНА РАСКРОЯ: листы обратно, карточка мастеру удаляется (если её завёл раскрой и мастер ещё не выпустил),
//    выпуск из остатков сторнируется, отложенное снимается. Не отменяем, если что-то уже ушло дальше. ──
export async function undo(orgId: string, runId: string, actor: Session) {
  const [r]: any[] = await repo.getRun(runId)
  if (!r || r.orgId !== orgId) return { ok: false as const, error: 'Раскрой не найден' }
  if (r.undoneAt) return { ok: false as const, error: `${r.number} уже отменён` }
  const defs: any[] = await repo.deferredOfRun(runId)
  if (defs.some(x => x.doneAt)) return { ok: false as const, error: 'Отложенный остаток этого раскроя уже обработан — сначала отмените ту операцию' }
  const { alreadyProduced } = await import('./producer.service')
  if (r.cardId) {
    const [o]: any[] = await orderRepo.getOrder(r.cardId)
    if (o && (o.linkedDocId || await alreadyProduced(r.cardId))) return { ok: false as const, error: `${r.cardId}: мастер уже выпустил или продал — раскрой не отменить` }
  }
  if (r.prodDocId) { const { cancelDocument } = await import('./document.service'); await cancelDocument(r.prodDocId) }
  await repo.deletePendingOfRun(runId)
  const mat = await import('./material.service')
  await mat.returnTaken(orgId, r.taken || [])
  const who = actor.name || 'Раскрой'
  if (r.cardId) {
    if (r.plan?.createdCard) { const { deleteOrder } = await import('./order.service'); await deleteOrder(r.cardId, actor) }
    else await orderRepo.insertHistory({ cardId: r.cardId, action: 'raskroyUndo', userName: who, detail: `↩ Раскрой ${r.number} отменён — листы вернулись на склад` })
  }
  if (Number(r.sheets)) await mat.logSheetMove(orgId, r.color, Number(r.sheets), `${who} · отмена ${r.number}`)
  await repo.updateRun(runId, { undoneAt: new Date() })
  return { ok: true as const, number: r.number }
}

// ── ОТЛОЖЕННЫЙ ОСТАТОК → в запас деталей или в продажу ──
export async function processDeferred(orgId: string, i: DeferredIn, actor: Session) {
  const [d]: any[] = await repo.getDeferred(i.id)
  if (!d || d.orgId !== orgId) return { ok: false as const, error: 'Остаток не найден' }
  if (d.doneAt) return { ok: false as const, error: 'Этот остаток уже обработан' }
  const width = Number(d.widthCm) * d.qty
  const used = i.items.reduce((a, x) => a + x.cm * x.qty, 0)
  if (used > width + 0.01) return { ok: false as const, error: `Деталей на ${used} см, а в остатке ${width} см` }
  const [lock] = await repo.closeDeferred(i.id, { doneHow: i.mode, doneRef: '', doneInfo: {} })
  if (!lock) return { ok: false as const, error: 'Этот остаток уже обработан' }
  try {
    if (i.mode === 'stock') {
      const { produceToStock } = await import('./producer.service')
      const res: any = await produceToStock(orgId, i.items.map(t => ({ name: t.name, color: nameColor(d.color), cm: /^изделие/i.test(t.name) ? t.cm : undefined, qty: t.qty })), actor, today(),
        { noCut: true, comment: 'Производство на запас · из отложенного остатка раскроя' })
      if (res?.ok === false) throw new Error(res.error)
      await repo.setDeferredDone(i.id, 'stock', res.number || '', { items: i.items, docId: res.docId, waste: width - used })
      return { ok: true as const, ref: res.number }
    }
    const cardId = await newMasterCard(orgId, { contactId: i.contactId, clientName: i.clientName, comment: i.comment, payment: i.payment, positions: itemPositions(d.color, i.items, i.pricePerCm) }, actor, 'из отложенного остатка раскроя')
    if (!cardId) throw new Error('Карточка мастеру не создалась')
    await orderRepo.insertHistory({ cardId, action: 'raskroy', userName: actor.name || 'Раскрой', detail: `✂ Из отложенного остатка ${d.color} ${Number(d.widthCm)} см × ${d.qty} · лист списан раскроем` })
    await repo.setDeferredDone(i.id, 'sale', cardId, { items: i.items, waste: width - used })
    return { ok: true as const, ref: cardId }
  } catch (e: any) {
    await repo.reopenDeferred(i.id)
    return { ok: false as const, error: e?.message || 'Не удалось' }
  }
}
