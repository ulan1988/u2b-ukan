// Кабинет «Приёмка / Раскрой»: журнал раскроев и отложенные остатки. Только Drizzle.
import { db, sqlClient } from '../lib/db'
import { raskroyRuns, raskroyDeferred, prodSettings } from '../db/schema'
import { and, eq, desc, isNull, gte, sql, inArray } from 'drizzle-orm'

export const insertRun = (v: typeof raskroyRuns.$inferInsert) => db.insert(raskroyRuns).values(v).returning()
export const getRun = (id: string) => db.select().from(raskroyRuns).where(eq(raskroyRuns.id, id)).limit(1)
export const updateRun = (id: string, patch: Partial<typeof raskroyRuns.$inferInsert>) =>
  db.update(raskroyRuns).set(patch).where(eq(raskroyRuns.id, id)).returning()
// Действующие (не отменённые) раскрои карточки мастера.
export const runsOfCard = (cardId: string) =>
  db.select().from(raskroyRuns).where(and(eq(raskroyRuns.cardId, cardId), isNull(raskroyRuns.undoneAt)))
// Действующие раскрои сразу по набору карточек (экран «Заказы»).
export const runsOfCards = (cardIds: string[]) => cardIds.length
  ? db.select().from(raskroyRuns).where(and(inArray(raskroyRuns.cardId, cardIds), isNull(raskroyRuns.undoneAt))).orderBy(raskroyRuns.createdAt)
  : Promise.resolve([] as (typeof raskroyRuns.$inferSelect)[])
// Раскрои с начала дня (журнал «Принято сегодня»); since — начало дня по Астане в UTC.
export const runsSince = (orgId: string, since: Date) =>
  db.select().from(raskroyRuns).where(and(eq(raskroyRuns.orgId, orgId), gte(raskroyRuns.createdAt, since))).orderBy(desc(raskroyRuns.createdAt))
// Номер раскроя за день: сколько уже было в этой орг с начала дня.
export async function countRunsSince(orgId: string, since: Date): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(raskroyRuns).where(and(eq(raskroyRuns.orgId, orgId), gte(raskroyRuns.createdAt, since)))
  return Number(r?.n) || 0
}

export const insertDeferred = (rows: (typeof raskroyDeferred.$inferInsert)[]) => rows.length ? db.insert(raskroyDeferred).values(rows).returning() : Promise.resolve([])
export const getDeferred = (id: string) => db.select().from(raskroyDeferred).where(eq(raskroyDeferred.id, id)).limit(1)
export const pendingDeferred = (orgId: string) =>
  db.select().from(raskroyDeferred).where(and(eq(raskroyDeferred.orgId, orgId), isNull(raskroyDeferred.doneAt))).orderBy(raskroyDeferred.createdAt)
export const deferredOfRun = (runId: string) => db.select().from(raskroyDeferred).where(eq(raskroyDeferred.runId, runId))
export const doneDeferredSince = (orgId: string, since: Date) =>
  db.select().from(raskroyDeferred).where(and(eq(raskroyDeferred.orgId, orgId), gte(raskroyDeferred.doneAt, since))).orderBy(desc(raskroyDeferred.doneAt))
// Закрыть отложенный остаток (только если он ещё не закрыт — защита от двойного нажатия).
export const closeDeferred = (id: string, patch: { doneHow: string; doneRef: string; doneInfo: Record<string, any> }) =>
  db.update(raskroyDeferred).set({ ...patch, doneAt: new Date() }).where(and(eq(raskroyDeferred.id, id), isNull(raskroyDeferred.doneAt))).returning()
export const setDeferredDone = (id: string, how: string, ref: string, info: Record<string, any>) =>
  db.update(raskroyDeferred).set({ doneHow: how, doneRef: ref, doneInfo: info }).where(eq(raskroyDeferred.id, id))
export const reopenDeferred = (id: string) =>
  db.update(raskroyDeferred).set({ doneAt: null, doneHow: '', doneRef: '', doneInfo: {} }).where(eq(raskroyDeferred.id, id)).returning()
export const deletePendingOfRun = (runId: string) =>
  db.delete(raskroyDeferred).where(and(eq(raskroyDeferred.runId, runId), isNull(raskroyDeferred.doneAt))).returning()

// Цена изделия за 1 см в прайсе орг (товар-шаблон «Изделие»): розница / опт / спец.
export async function izdeliePrices(orgId: string) {
  const { sqlClient } = await import('../lib/db')
  const rows = await sqlClient`select coalesce(pp.price_retail,0)::float r, coalesce(pp.price_opt,0)::float o, coalesce(pp.price_spec,0)::float s
    from products p left join product_prices pp on pp.product_id=p.id and pp.org_id=${orgId}
    where lower(trim(p.name))='изделие' order by p.created_at limit 1` as any[]
  const r = rows[0] || {}
  return { retail: Number(r.r) || 0, opt: Number(r.o) || 0, spec: Number(r.s) || 0 }
}

export const costs = async (orgId: string) => {
  const [r] = await db.select().from(prodSettings).where(eq(prodSettings.orgId, orgId)).limit(1)
  return { per2: Number(r?.costPerCm) || 0, per25: Number(r?.costPerCm25) || 0 }
}

// ── «Из запаса»: готовый товар производителя на его складах и то, что уже отпущено под открытые карточки ──
// Остаток готового товара по имени (нижний регистр) — сумма движений по складам орг.
export async function finishedStock(orgId: string): Promise<Map<string, number>> {
  const rows = await sqlClient`select lower(trim(p.name)) as k, sum(m.qty)::float as q
    from stock_movements m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id
    where w.org_id = ${orgId} group by lower(trim(p.name))` as any[]
  return new Map(rows.map(x => [String(x.k), Number(x.q) || 0]))
}
// Отпущено из запаса под карточки орг, по которым ещё нет накладной (товар со склада пока не ушёл).
export async function stockClaims(orgId: string): Promise<{ cardId: string; posId: string; k: string; q: number }[]> {
  const rows = await sqlClient`select op.card_id as "cardId", op.id as "posId", lower(trim(coalesce(nullif(op.name1c, ''), op.oral))) as k, op.stock_qty::float as q
    from order_positions op join orders o on o.id = op.card_id
    where o.org_id = ${orgId} and o.is_cancelled = false and o.linked_doc_id is null and op.stock_qty > 0` as any[]
  return rows.map(x => ({ cardId: x.cardId, posId: x.posId, k: String(x.k), q: Number(x.q) || 0 }))
}
// Отпустить из запаса / вернуть: stock_qty позиции.
export const setStockQty = (posId: string, q: number) => sqlClient`update order_positions set stock_qty = ${String(q)} where id = ${posId}`
