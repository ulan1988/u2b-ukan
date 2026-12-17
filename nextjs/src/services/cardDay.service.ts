// 📅 ДЕНЬ КАРТОЧКИ — ПЕРЕНОС С ДОСКИ ЛОГИСТА (слово владельца 17.12.2026: «хочу отсюда изменить дату карточек: какой
// день вставлю, такой день встанет в документ… они должны попасть в отчёт того дня; когда я болею, мне надо задний
// день заполнить»). Карточка уже проведена, но не своим днём — админ ставит ей день, и за ней едет вся сделка:
//   1) накладные карточки → их цепочка (зеркала филиалов, отгрузка получателю) и движения склада — обычной правкой
//      даты накладной (updateDocument), новых механизмов нет;
//   2) приходные ЕЁ ЗАКУПА (мать прямого заказа, закуп автозакупа), если они позже нового дня: приход не может
//      стоять позже расхода. Раньше нового дня — не трогаем;
//   3) день доставки карточки (orders.delivered) — по нему доска кладёт её в «Продано / Доставлено»;
//   4) строки отчёта смены логиста — в смену нового дня (черновик; сданные смены не трогаем и говорим об этом).
// Деньги (оплаты) остаются своим днём. Номера накладных не меняются. Себестоимость (FIFO) не пересчитывается.
import * as repo from '../repositories/order.repo'
import * as docRepo from '../repositories/document.repo'
import * as reportRepo from '../repositories/report.repo'
import * as refsRepo from '../repositories/refs.repo'
import { today, toYMD } from '../lib/num'
import type { Session } from '../lib/auth'

const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`
// Полдень по Астане выбранного дня: день не «уедет» ни при каких часах сервера.
const noonOf = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 7, 0, 0)) }
const KIND: Record<string, string> = { sale: 'расходная', purchase: 'приходная', return_in: 'возврат', return_out: 'возврат поставщику' }

export async function moveCardDay(cardId: string, date: string, actor?: Session | null, dry = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return { ok: false as const, error: 'Выберите день' }
  if (date > today()) return { ok: false as const, error: 'День вперёд поставить нельзя' }
  const [o]: any[] = await repo.getOrder(cardId)
  if (!o) return { ok: false as const, error: 'Карточка не найдена' }
  if (o.isCancelled) return { ok: false as const, error: 'Карточка отменена' }
  if (o.source === 'cashier') return { ok: false as const, error: 'Это чек кассы — его день меняют в кассе (правка чека)' }
  const org: any = await refsRepo.orgById(o.orgId)
  const cut = org?.openingAsOf ? String(org.openingAsOf).slice(0, 10) : ''
  if (cut && date < cut) return { ok: false as const, error: `Раньше ${dmy(cut)} нельзя — это день начальных остатков, документ выпал бы из долгов` }

  // Накладные самой карточки (у «выполнено филиалом» — расходная-основание, остальное придёт цепочкой).
  const own = await docRepo.docsOfCards([cardId])
  if (o.linkedDocId && !own.some(d => d.id === String(o.linkedDocId))) own.push(...await docRepo.docsBrief([String(o.linkedDocId)]))
  if (!own.length) return { ok: false as const, error: 'По карточке ещё нет накладных — день встаёт при проводке («Закуплено» / «Продано»)' }

  // Закупы этой продажи: мать прямого заказа и закупы автозакупа.
  const purchaseCards = o.kind === 'sale'
    ? Array.from(new Set([...(o.parentCardId ? [String(o.parentCardId)] : []), ...await repo.purchaseIdsBySale(cardId)]))
    : []
  const behind = (await docRepo.docsOfCards(purchaseCards)).filter(d => d.type === 'purchase' && d.day > date)

  const plan = [...own.filter(d => d.day !== date), ...behind]
  const was = Array.from(new Set(own.map(d => d.day))).sort()

  // Строки смены логиста: свои (по позициям карточки) и общая строка сделки «поставщик → заказчик».
  const myPos = (await repo.positionsByCard(cardId) as any[]).map(p => String(p.id))
  const buyPos = purchaseCards.length ? (await repo.positionsByCards(purchaseCards) as any[]).map(p => String(p.id)) : []
  const rows = (await reportRepo.rowsWithReportByPos([...myPos, ...buyPos]) as any[]).filter(x => {
    const mine = myPos.includes(String(x.row.posId)) || myPos.includes(String(x.row.outPosId))
    return mine && String(x.rep.date).slice(0, 10) !== date
  })
  const live = rows.filter(x => x.rep.status === 'draft'), frozen = rows.length - live.length

  if (!plan.length && !live.length) {
    if ((o.delivered ? toYMD(o.delivered) : was[was.length - 1]) === date)
      return { ok: false as const, error: `Карточка уже стоит днём ${dmy(date)}` }
  }
  const lines = [
    ...plan.map(d => `${KIND[d.type] || d.type} ${d.number}: ${dmy(d.day)} → ${dmy(date)}`),
    ...(live.length ? [`строк в отчёте смены логиста: ${live.length} — в смену ${dmy(date)}`] : []),
    ...(frozen ? [`строк в уже СДАННОЙ смене: ${frozen} — не трогаю`] : []),
  ]
  if (dry) return { ok: true as const, dry: true as const, was, date, lines, docs: plan.length, rows: live.length, frozen }

  // 1–2. Накладные: правка даты сама тянет движения склада и всю цепочку (зеркала, отгрузку получателю).
  const { updateDocument } = await import('./document.service')
  const moved: string[] = []
  for (const d of plan) {
    const [cur]: any[] = await docRepo.getDoc(d.id)
    if (!cur || cur.status === 'cancelled' || String(cur.date).slice(0, 10) === date) continue   // уже уехала по цепочке
    const r: any = await updateDocument(d.id, { date }, actor)
    if (r?.ok === false) return { ok: false as const, error: `${d.number}: ${r.error || 'дату не удалось перенести'}`, moved }
    moved.push(d.number, ...((r?.dateMoved as string[]) || []))
  }

  // 3. День доставки карточки (и закупов, чьи приходные уехали вместе с ней).
  const stamp = noonOf(date)
  const cards = Array.from(new Set([cardId, ...behind.map(d => d.card).filter(Boolean) as string[]]))
  for (const id of cards) await repo.updateOrder(id, { delivered: stamp } as any)
  if (o.source === 'branch_done' && o.parentCardId) await repo.updateOrder(String(o.parentCardId), { delivered: stamp } as any)

  // 4. Строки смены: в черновик смены нового дня того же логиста.
  const target = new Map<string, string>()
  const draftOf = async (orgId: string, logistId: string) => {
    const k = orgId + '|' + logistId
    if (!target.has(k)) {
      let [rep]: any[] = await reportRepo.draftForDay(orgId, logistId, date)
      if (!rep) [rep] = await reportRepo.createReport({ orgId, logistId, date, status: 'draft' } as any)
      target.set(k, String(rep.id))
    }
    return target.get(k)!
  }
  let rowsMoved = 0
  for (const x of live) {
    const to = await draftOf(String(x.rep.orgId), String(x.rep.logistId))
    const ownRow = myPos.includes(String(x.row.posId))
    // общая строка сделки (её завёл закуп): едет целиком, когда стоит ПОЗЖЕ нового дня; иначе закуп остаётся
    // в своём дне, а продажа получает свою строку «взял 0 · отдал N» в новом.
    if (ownRow || String(x.rep.date).slice(0, 10) > date) await reportRepo.updateRow(x.row.id, { reportId: to } as any)
    else {
      await reportRepo.addRow({ reportId: to, posId: x.row.outPosId, fromWho: x.row.fromWho, name: x.row.name, qtyIn: '0', commentIn: '',
        toWho: x.row.toWho, qtyOut: x.row.qtyOut, commentOut: x.row.commentOut, invoiceNum: x.row.invoiceNum } as any)
      await reportRepo.updateRow(x.row.id, { outPosId: null, qtyOut: '0' } as any)
    }
    rowsMoved++
  }

  const who = actor?.name || 'Система'
  const detail = `📅 День карточки: ${was.map(dmy).join(', ')} → ${dmy(date)}` + (moved.length ? ` · накладные: ${Array.from(new Set(moved)).join(', ')}` : '')
    + (rowsMoved ? ` · строк смены: ${rowsMoved}` : '') + (frozen ? ` · в сданной смене осталось: ${frozen}` : '')
  for (const id of cards) await repo.insertHistory({ cardId: id, action: 'moveDay', detail, userName: who })
  return { ok: true as const, was, date, moved: Array.from(new Set(moved)), rows: rowsMoved, frozen }
}
