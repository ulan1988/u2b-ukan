// Передача готового заказа филиала-производителя (Нипа листогиб) СРАЗУ головному,
// минуя логиста. Правило владельца (06.11.2026): логист в большинстве случаев в процессе
// не участвует и только тормозит — мастер жмёт «Отправить к Адал Строй 2» и цепочка
// проводится немедленно.
//
// Цепочка документов (три звена, как при «Долге к головному», но без доставки логистом):
//   1. расходная Нипы на мост-контрагент головного  — склад Нипы минус, долг ГО растёт;
//   2. зеркальная приходная головного               — Центр-Склад плюс;
//   3. расходная головного на конечного заказчика   — долг заказчика у головного.
// Всё это уже умеет cashier.payCard(finalize) — здесь мы её и вызываем, а сверху
// создаём у головного КАРТОЧКУ-ОЗНАКОМЛЕНИЕ: экран «Входящие», статус «Выполнено»,
// source='branch_done' (кнопок нет, в автозакуп не идёт, логисту не видна).
import * as repo from '../repositories/order.repo'
import * as refsRepo from '../repositories/refs.repo'
import { randomUUID } from 'crypto'
import { today } from '../lib/num'
import type { Session } from '../lib/auth'

const num = (n: any) => Number(n) || 0

// КАРТОЧКА-ОСНОВАНИЕ У ГОЛОВНОГО (правило владельца 18.11.2026: «у цепочки должно быть
// начало, даже когда её начинает листогиб»). Филиал продал в долг головному — у ГО рождаются
// две накладные (приходная от филиала + расходная конечному заказчику), а карточки в его книге
// не было, поэтому основание в накладной выглядело пустым. Заводим ОДНУ карточку (ту же, что
// делала «Отправить к Адал Строй 2»: source='branch_done', экран «Входящие», статус
// «Выполнено», кнопок нет, в автозакуп не идёт) и записываем её материнским номером обеих
// накладных. Новых типов документов не вводим — иначе карточка полезла бы в приёмку и закуп.
// Вызывается из двух путей: кнопка филиала (sendToHq) и доставка логистом (cashier.payCard).
export async function ensureHqBranchOrder(
  cardId: string, hqId: string, actor?: Session | null, date?: string,
): Promise<string | null> {
  const [order] = await repo.getOrder(cardId)
  if (!order || !order.contactId) return null
  const existing = (await repo.childrenOf(cardId)).find((c: any) => String(c.orgId) === String(hqId) && c.source === 'branch_done')
  const docRepo = await import('../repositories/document.repo')
  const hqIn = await docRepo.docBySourceOrg(cardId, hqId, 'purchase')     // приходная ГО (зеркало)
  const hqOut = await docRepo.docBySourceOrg(cardId, hqId, 'sale')        // расходная ГО клиенту
  const stampRoot = async (rootId: string) => {
    for (const d of [hqIn, hqOut]) if (d && !(d as any).rootCardId) await docRepo.updateDoc((d as any).id, { rootCardId: rootId } as any)
  }
  // ЗАЯВКА ВИДНА У ГО С САМОГО НАЧАЛА (правило 19.11.2026): карточка-основание заводится уже
  // в момент пометки «Долг к головному» — со статусом «В ожидании» и без накладных. Когда
  // цепочка проводится, та же карточка ДОВОДИТСЯ до «Выполнено» (накладные, дата, цены ГО).
  // Пока под ней в «Документе движений» нет приходной и расходной — домино не упало, видно глазом.
  const pending = !hqIn && !hqOut
  if (existing) {
    // заявку убирали (филиал отменял карточку или снимал пометку) — пометку вернули, возвращаем и её
    if ((existing as any).isCancelled) await repo.updateOrder(String(existing.id), { isCancelled: false, status: 'В ожидании', cancelReason: '' } as any)
    await stampRoot(String(existing.id))
    const needFinalize = !(existing as any).linkedDocId && !!hqOut
    if (needFinalize) {
      // (08.12.2026: в шаблоне даты были потеряны обратные слэши — заявка, доведённая задним числом, получала сегодняшний день)
      const tsF = date && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? (() => { const n = new Date(); const [y, m, dd] = date.split("-").map(Number); return new Date(y, m - 1, dd, n.getHours(), n.getMinutes(), n.getSeconds()) })()
        : new Date()
      // Цены/кол-во у ГО свои (прайс головного) — переписываем позиции карточки по расходной ГО.
      const fLines = await docRepo.linesWithProduct((hqOut as any).id)
      if (fLines.length) {
        for (const op of await repo.positionsByCard(String(existing.id))) await repo.deletePosition(String(op.id))
        let k = 0
        for (const l of fLines as any[]) {
          k++
          await repo.insertPosition({
            id: `${existing.id}-P${k}`, cardId: String(existing.id), productId: l.productId ?? null,
            originPosId: l.sourcePosId ?? null, name1c: l.name || "", oral: l.name || "",
            qty: String(num(l.qty)), unit: l.unit || "шт", price: String(num(l.price)),
            widthCm: l.widthCm != null ? String(num(l.widthCm)) : null,
            leg: 2, status: "Доставлено", respUserId: null, supplierId: null,
          } as any)
        }
      }
      await repo.updateOrder(String(existing.id), { status: "Выполнено", linkedDocId: (hqOut as any).id, delivered: tsF } as any)
      await repo.insertHistory({
        cardId: String(existing.id), action: "branchDone",
        detail: `Цепочка проведена · ${cardId}${hqIn ? ` · приходная ${(hqIn as any).number}` : ""} · расходная ${(hqOut as any).number}`,
        userName: actor?.name || "Система",
      })
    }
    return String(existing.id)
  }

  const org = await refsRepo.orgById(order.orgId)
  const positions = await repo.positionsByCard(cardId)
  const lines = hqOut ? await docRepo.linesWithProduct((hqOut as any).id) : []
  const mirrorId = await repo.nextFreeByKind('sale', date)
  const byPos = new Map(positions.map((p: any) => [String(p.id), p]))
  const srcLines = lines.length ? lines : positions.map((p: any) => ({ productId: p.productId, name: p.name1c || p.oral, qty: p.qty, unit: p.unit, price: p.price, widthCm: p.widthCm, sourcePosId: p.id }))
  const mirrorPositions = srcLines.map((l: any, i: number) => {
    const src: any = l.sourcePosId ? byPos.get(String(l.sourcePosId)) : null
    return {
      id: `${mirrorId}-P${i + 1}`, cardId: mirrorId, productId: l.productId ?? null,
      originPosId: l.sourcePosId ?? null,
      name1c: l.name || src?.name1c || '', oral: l.name || src?.oral || '',
      qty: String(num(l.qty)), unit: l.unit || 'шт', price: String(num(l.price)),
      widthCm: l.widthCm != null ? String(num(l.widthCm)) : (src?.widthCm ?? null),
      leg: 2, status: 'Доставлено', respUserId: null, supplierId: null,
    }
  })
  const ts = date && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? (() => { const n = new Date(); const [y, m, dd] = date.split('-').map(Number); return new Date(y, m - 1, dd, n.getHours(), n.getMinutes(), n.getSeconds()) })()
    : new Date()
  await repo.insertOrderPosting(
    {
      id: mirrorId, orgId: hqId, kind: 'sale', screen: 'incoming', block: '', status: pending ? 'В ожидании' : 'Выполнено',
      source: 'branch_done', isDraft: false, parentCardId: cardId, rootCardId: mirrorId,
      contactId: order.contactId, fromName: (org as any)?.name || 'Филиал',
      comment: order.comment || '', phone: order.phone || '',
      linkedDocId: (hqOut as any)?.id ?? null, delivered: pending ? null : ts, createdAt: ts, updatedAt: ts,
      specProjectId: (order as any).specProjectId ?? null,
    } as any,
    mirrorPositions as any,
    {
      id: randomUUID(), cardId: mirrorId, action: 'branchDone', createdAt: ts,
      detail: `${pending ? 'Заявка филиала (долг к головному)' : 'Выполнено'} филиалом «${(org as any)?.name || ''}» · ${cardId}${hqIn ? ` · приходная ${(hqIn as any).number}` : ''}${hqOut ? ` · расходная ${(hqOut as any).number}` : ''}`,
      userName: actor?.name || 'Система',
    } as any,
  )
  await stampRoot(mirrorId)
  return mirrorId
}

export async function sendToHq(cardId: string, actor?: Session | null, date?: string) {
  const [order] = await repo.getOrder(cardId)
  if (!order) return { ok: false as const, error: 'Карточка не найдена' }
  if (order.isCancelled) return { ok: false as const, error: 'Карточка отменена' }
  if (order.linkedDocId) return { ok: false as const, error: 'По карточке уже проведена накладная' }
  if (!order.contactId) return { ok: false as const, error: 'В карточке нет заказчика' }

  const org = await refsRepo.orgById(order.orgId)
  // Карточка из книги ГОЛОВНОГО (прямой заказ ЗКП, закуп ЗП), где филиал — поставщик: своя ветка ниже.
  if ((org as any)?.kind === 'hq') return handOverHqPurchase(order, actor, date)
  if ((org as any)?.kind !== 'producer_seller') return { ok: false as const, error: 'Только филиал-производитель' }
  const orgs = await refsRepo.listOrganizations()
  const hq = (orgs as any[]).find(o => o.kind === 'hq')
  if (!hq) return { ok: false as const, error: 'Головная организация не найдена' }

  const positions = await repo.positionsByCard(cardId)
  if (!positions.length) return { ok: false as const, error: 'В карточке нет позиций' }

  // 1–3. Провести цепочку (без оплаты: весь итог — долг заказчика головному).
  const { payCard } = await import('./cashier.service')
  const paid = await payCard(cardId, { cash: 0, kaspi: 0, qr: 0, change: 0, changeFrom: '', finalize: true, date, chainRequired: true } as any, actor)
  if (!paid || (paid as any).ok === false) return { ok: false as const, error: (paid as any)?.error || 'Не удалось провести цепочку' }

  // Карточка мастера закрыта: товар ушёл головному, у мастера он больше не числится.
  await repo.updateOrder(cardId, { prodPhase: 'sent', status: 'Отправлено', pendingDebtHead: false } as any)

  // 4. Карточка-основание у головного (та же, что раньше звалась ознакомлением):
  // общая функция — её же зовёт путь логиста, поэтому карточка не задваивается.
  const docRepo = await import('../repositories/document.repo')
  const hqIn = await docRepo.docBySourceOrg(cardId, hq.id, 'purchase')
  const hqOut = await docRepo.docBySourceOrg(cardId, hq.id, 'sale')
  const mirrorId = (await ensureHqBranchOrder(cardId, hq.id, actor, date)) || ''
  const mirrorPositions = mirrorId ? await repo.positionsByCard(mirrorId) : []

  await repo.insertHistory({
    cardId, action: 'sendHq',
    detail: `Отправлено в «${hq.name}» без логиста · карточка ${mirrorId}${hqOut ? ` · расходная ${hqOut.number}` : ''}`,
    userName: actor?.name || 'Система',
  })

  // 5. Отчёт логиста головного: заказ закрыт без него, но в суточной схеме отчёта это
  // должно быть видно — откуда, кому, чем оформлено и кто выполнил.
  try { await writeHandoverToLogistReport(hq.id, order, mirrorPositions, (org as any)?.name || 'Филиал', hqOut?.number || '', actor, date) }
  catch (e) { console.error('handover report', cardId, e) }

  try {
    const { notifyOrgAdmins } = await import('./notifyHelpers')
    await notifyOrgAdmins(hq.id, `📦 ${(org as any)?.name || 'Филиал'} выполнил заказ ${cardId} — карточка ${mirrorId} во Входящих (${mirrorPositions.length} поз.)`)
  } catch { /* уведомление не должно ронять передачу */ }

  return { ok: true as const, mirrorId, docIn: hqIn?.number || null, docOut: hqOut?.number || null, date: date || today() }
}

// ЗАКАЗ ГОЛОВНОГО У ФИЛИАЛА: «К АДАЛ СТРОЙ 2» ПРОВОДИТ ЕГО ПРИХОД (правило владельца 04.12.2026: «оно должно уйти
// к головному напрямую и потом к логисту»). Админ завёл прямой заказ с поставщиком «Нипа листогиб» — это карточка-ЗАКУП
// в книге ГОЛОВНОГО (ЗКП-…), а не карточка филиала. Кнопка мастера отвечала «Только филиал-производитель», пометка «долг
// к головному» вставала на чужую карточку, а на доске логиста карточка стояла только для чтения — заказ терялся
// (ЗКП-0042-041226). Цепочка тут другая, чем у своей карточки филиала: головной и так покупатель, поэтому мастер
// подтверждает, что отдал товар, — и это тот же шаг, что «✓ Закуплено» логиста: приходная головного от филиала
// (у филиала зеркальная расходная, его долг перед ГО уменьшается), у прямого заказа рождается продажа ПРД, и уже её
// везёт логист заказчику. Только когда ВСЕ позиции карточки — от одного филиала-производителя.
async function handOverHqPurchase(order: any, actor?: Session | null, date?: string) {
  const cardId = String(order.id)
  if (order.kind !== 'purchase') return { ok: false as const, error: 'Это заявка головного — она и так идёт через «Адал Строй 2». Нажмите «Логисту»' }
  const positions = (await repo.positionsByCard(cardId)) as any[]
  if (!positions.length) return { ok: false as const, error: 'В карточке нет позиций' }
  const supIds = Array.from(new Set(positions.map(p => String(p.supplierId || ''))))
  if (supIds.length !== 1 || !supIds[0]) return { ok: false as const, error: 'В карточке товар разных поставщиков — отправьте её логисту' }
  const [sup]: any[] = await refsRepo.contragentsByIds([supIds[0]])
  const branch = sup?.orgRefId ? await refsRepo.orgById(String(sup.orgRefId)) : null
  if ((branch as any)?.kind !== 'producer_seller') return { ok: false as const, error: 'Поставщик карточки — не филиал-производитель' }

  // Пометка «долг к головному» на карточке самого головного лишняя (и на доставке увела бы проводку не туда).
  await repo.updateOrder(cardId, { pendingDebtHead: false, ...(order.payment === 'Долг' ? { payment: '' } : {}), screen: 'outgoing', prodPhase: 'sent', block: '' } as any)
  for (const p of positions) if (Number(p.leg) === 1) await repo.updatePosition(String(p.id), { leg: 2 } as any)
  const { setPositions } = await import('./order.service')
  await setPositions(cardId, undefined, 'Доставлено', actor, date)

  const [after]: any[] = await repo.getOrder(cardId)
  if (!after?.linkedDocId && !after?.posted1c)
    return { ok: false as const, error: 'Приходную головного провести не удалось — карточка ушла логисту, проведёт он («Закуплено»)' }
  const docRepo = await import('../repositories/document.repo')
  const hqIn = await docRepo.docBySourceOrg(cardId, String(order.orgId), 'purchase')
  const child = ((await repo.childrenOf(cardId)) as any[]).find(c => c.kind === 'sale')
  await repo.insertHistory({
    cardId, action: 'sendHq',
    detail: `Передано в «${(await refsRepo.orgById(order.orgId) as any)?.name || 'головной'}» без логиста${hqIn ? ` · приходная ${(hqIn as any).number}` : ''}${child ? ` · заказчику везёт логист: ${child.id}` : ''}`,
    userName: actor?.name || 'Система',
  })
  return { ok: true as const, mirrorId: child ? String(child.id) : '', docIn: (hqIn as any)?.number || null, docOut: null, date: date || today(), hqCard: true }
}

// ЗАЯВКА-ОСНОВАНИЕ У ГОЛОВНОГО НЕ ДОЛЖНА ПЕРЕЖИТЬ СВОЮ КАРТОЧКУ (правило 04.12.2026). Филиал пометил «долг к головному» —
// у ГО встала заявка «В ожидании»; потом филиал карточку отменил или снял пометку, а заявка оставалась висеть у головного
// и на доске логиста (ПР-0609-041226 от отменённой ЗК-238-041226). Убираем её, пока под ней нет накладной.
export async function dropPendingHqOrder(cardId: string, actor?: Session | null, why = 'карточка филиала отменена'): Promise<number> {
  let n = 0
  for (const c of (await repo.childrenOf(cardId)) as any[]) {
    if (c.source !== 'branch_done' || c.linkedDocId || c.isCancelled) continue
    await repo.updateOrder(String(c.id), { isCancelled: true, status: 'Отменён', cancelReason: why } as any)
    await repo.insertHistory({ cardId: String(c.id), action: 'cancel', detail: `Отменён: ${why} · ${cardId}`, userName: actor?.name || 'Система' })
    n++
  }
  return n
}

// Строки в суточный отчёт логиста головного: «откуда (филиал) → кому (заказчик)»,
// количество, номер расходной и пометка, что выполнил филиал сам, без доставки.
// Пишем в черновик дня логиста по умолчанию орг (к кому обычно падают доставки).
async function writeHandoverToLogistReport(
  hqId: string, order: any, positions: any[], branchName: string, invoiceNum: string,
  actor?: Session | null, date?: string,
) {
  const settingsRepo = await import('../repositories/settings.repo')
  const logistId = await settingsRepo.orgDefaultLogist(hqId)
  if (!logistId) return
  const reportRepo = await import('../repositories/report.repo')
  const day = date || today()
  let [draft] = await reportRepo.draftForDay(hqId, logistId, day)
  if (!draft) [draft] = await reportRepo.createReport({ orgId: hqId, logistId, date: day, status: 'draft' } as any)
  const client = order.contactId ? (await refsRepo.contragentNamesByIds([order.contactId]))[order.contactId] || '' : ''
  const rows = await reportRepo.rowsByReport(draft.id)
  for (const p of positions) {
    const data = {
      posId: p.id, name: p.name1c || p.oral || '',
      fromWho: branchName, qtyIn: String(num(p.qty)), commentIn: 'выполнил филиал, без логиста',
      toWho: client, qtyOut: String(num(p.qty)), commentOut: actor?.name ? `мастер: ${actor.name}` : '',
      invoiceNum: invoiceNum || '',
    }
    const ex = rows.find((r: any) => r.posId === p.id)
    if (ex) await reportRepo.updateRow(ex.id, data as any)
    else await reportRepo.addRow({ ...data, reportId: draft.id } as any)
  }
}

// ПОМЕТИЛИ «ДОЛГ К ГОЛОВНОМУ» → ЗАЯВКА СРАЗУ У ГО (правило владельца 19.11.2026).
// Раньше карточка-основание рождалась только в момент проводки цепочки, поэтому сорванная
// цепочка выглядела у головного как «ничего и не заказывали» — в «Документе движений» её не
// было вовсе. Теперь заявка встаёт в 1-й полосе («В ожидании»), и если под ней не появились
// приходная и расходная — домино не упало, это видно без разбора журналов.
// Дубля нет: ensureHqBranchOrder ищет уже созданную по parent_card_id.
export async function ensurePendingHqOrder(cardId: string, actor?: Session | null, date?: string) {
  const [order] = await repo.getOrder(cardId)
  if (!order || !order.contactId) return null
  const orgs = (await refsRepo.listOrganizations()) as any[]
  const hq = orgs.find(o => o.kind === 'hq' && !o.archived)
  if (!hq || String(hq.id) === String(order.orgId)) return null
  // Накладная на сам мост «Адал Строй 2» при том же заказчике — филиал гасит свой долг,
  // конечного заказчика нет, основания у ГО тоже нет (цепочка не строится).
  const docRepo = await import('../repositories/document.repo')
  const [bridge] = await docRepo.contragentByOrgRef(order.orgId, hq.id)
  if (bridge && String(bridge.id) === String(order.contactId)) return null
  const had = (await repo.childrenOf(cardId)).some((c: any) => String(c.orgId) === String(hq.id) && c.source === 'branch_done')
  const mirrorId = await ensureHqBranchOrder(cardId, hq.id, actor, date)
  // Новая заявка филиала → админам головного (как любая новая заявка кабинета).
  if (mirrorId && !had) {
    const org = await refsRepo.orgById(order.orgId)
    try { const { notifyAdmins } = await import('./notifyHelpers'); await notifyAdmins(hq.id, `🆕 Заявка филиала «${(org as any)?.name || ''}» ${cardId} — долг к головному`, mirrorId, undefined, { items: true }) } catch { }
  }
  return mirrorId
}

// Сторно цепочки (отмена продажи / правка после доставки): карточка-основание у ГО
// возвращается в «В ожидании» — иначе она осталась бы «Выполнено» со ссылкой на
// сторнированную накладную, и обрыв снова стал бы невидимым.
// Возвращает, сколько карточек-оснований откатили: >0 значит сторнированная продажа БЫЛА
// цепочкой «долг к головному» — филиалу надо вернуть флаг, иначе следующая доставка снова
// выпишет обычную расходную прямо на заказчика (та самая ошибка).
export async function revertHqBranchOrder(cardId: string, actor?: Session | null): Promise<number> {
  let n = 0
  for (const c of (await repo.childrenOf(cardId)) as any[]) {
    if (c.source !== 'branch_done' || !c.linkedDocId) continue
    await repo.updateOrder(String(c.id), { status: 'В ожидании', linkedDocId: null, delivered: null } as any)
    await repo.insertHistory({ cardId: String(c.id), action: 'branchUndone', detail: `Цепочка филиала сторнирована · ${cardId}`, userName: actor?.name || 'Система' })
    n++
  }
  return n
}
