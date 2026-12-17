// Заявки-карточки Улкана (только запросы Drizzle).
import { db, sqlClient } from '../lib/db'
import { orders, orderPositions, orderHistory, products, contragents, users, organizations, procurementLinks, warehouses } from '../db/schema'
import { and, or, eq, ne, isNull, desc, inArray, like, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

// Кабинет-юзер заказчика по его контрагенту (чтобы заказ «от имени» появился в его кабинете).
// Сквозной поставщик? (contragents.transit) — при выборе поставщиком позиция авто-сквозная.
export const supplierIsTransit = async (id?: string | null) => {
  if (!id) return false
  const [r] = await db.select({ t: contragents.transit }).from(contragents).where(eq(contragents.id, id)).limit(1)
  return !!(r as any)?.t
}

// Контрагент + его орг-владелец (name, orgId, вид орг) — для правила «заявка от имени заказчика».
export const contragentOwner = async (contragentId: string) => {
  const [r] = await db.select({ name: contragents.name, orgId: contragents.orgId, ownerKind: organizations.kind })
    .from(contragents).leftJoin(organizations, eq(contragents.orgId, organizations.id))
    .where(eq(contragents.id, contragentId)).limit(1)
  return r || null
}

export const cabinetUserForContragent = async (contragentId: string) => {
  const [u] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.contragentId, contragentId), inArray(users.role, ['client', 'supplier_client', 'branch'])))
    .limit(1)
  return u || null
}

// id карточек-ПРОДАЖ, где есть позиция с поставщиком-филиалом (совпадение имени контрагента).
// Тянем в кабинет филиала-поставщика: ПРОДАЖИ (заказы клиентов, где он поставщик) +
// САМОСТОЯТЕЛЬНЫЕ закупы головного прямо на него (head заказал у Нипы для себя). Авто-закуп-
// ЗЕРКАЛО продажи (есть procurement_links) НЕ тянем — иначе мастер видел два заказа, один
// без заказчика (дубль продажи). `not exists(procurement_links)` = закуп не привязан к продаже.
const supplierKindFilter = sql`(${orders.kind} = 'sale' or (${orders.kind} = 'purchase' and not exists (select 1 from procurement_links pl where pl.purchase_card_id = ${orders.id})))`
export const orderIdsBySupplierName = async (name: string) => {
  const nm = (name || '').trim().toLowerCase()
  if (!nm) return [] as string[]
  const rows = await db.select({ id: orders.id }).from(orders)
    .innerJoin(orderPositions, eq(orderPositions.cardId, orders.id))
    .innerJoin(contragents, eq(orderPositions.supplierId, contragents.id))
    .where(and(eq(orders.isCancelled, false), supplierKindFilter, sql`lower(trim(${contragents.name})) = ${nm}`))
  return Array.from(new Set(rows.map(r => r.id)))
}
// id карточек, где есть позиция с поставщиком = данный контрагент (владелец кабинета).
export const orderIdsBySupplierId = async (contragentId: string) => {
  if (!contragentId) return [] as string[]
  const rows = await db.select({ id: orderPositions.cardId }).from(orderPositions)
    .innerJoin(orders, eq(orders.id, orderPositions.cardId))
    .where(and(eq(orders.isCancelled, false), supplierKindFilter, eq(orderPositions.supplierId, contragentId)))
  return Array.from(new Set(rows.map(r => r.id)))
}
export const ordersByIds = (ids: string[]) =>
  ids.length ? db.select().from(orders).where(inArray(orders.id, ids)).orderBy(desc(orders.createdAt)) : Promise.resolve([] as any[])

// Смена плеча позиций карточки (branchForward: 1→2 — теперь видит логист; recall: 2→1).
export const setLegForCard = (cardId: string, fromLeg: number, toLeg: number) =>
  db.update(orderPositions).set({ leg: toLeg, updatedAt: sql`now()` })
    .where(and(eq(orderPositions.cardId, cardId), eq(orderPositions.leg, fromLeg)))

// Метаданные товаров (группа/подгруппа) для автоподстановки по группе.
export const productMeta = (ids: string[]) =>
  ids.length ? db.select({ id: products.id, group: products.group, cat: products.category }).from(products).where(inArray(products.id, ids)) : Promise.resolve([] as any[])

export async function countByKind(orgId: string, kind: string) {
  const r = await db.select({ c: sql<number>`count(*)::int` }).from(orders)
    .where(and(eq(orders.orgId, orgId), eq(orders.kind, kind)))
  return r[0]?.c ?? 0
}

// Свободный id документа (ЗП/ПР): нумерация по орг, НО id — глобальный PK, поэтому проверяем
// занятость и бампим при коллизии (две орг в один день давали одинаковый номер → duplicate key).
export async function nextFreeOrderId(orgId: string, kind: string, ymd?: string): Promise<string> {
  const { docNumber } = await import('../lib/num')
  let count = await countByKind(orgId, kind)
  for (let i = 0; i < 20000; i++) {
    const id = docNumber(kind, count, ymd)
    const [ex] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, id)).limit(1)
    if (!ex) return id
    count++
  }
  throw new Error('Не удалось сгенерировать номер документа')
}

// Свободный номер по виду документа из lib/num (ЗКП — прямой заказ, ПРД — он же после
// прихода на склад). Счётчик — по уже выданным номерам этого префикса, id проверяем на занятость.
export async function nextFreeByKind(kind: string, ymd?: string): Promise<string> {
  const { docNumber } = await import('../lib/num')
  const prefix = docNumber(kind, 0).split('-')[0]
  const rows = await db.select({ id: orders.id }).from(orders).where(sql`${orders.id} LIKE ${prefix + '-%'}`)
  let count = rows.length
  for (let i = 0; i < 20000; i++) {
    const id = docNumber(kind, count, ymd)
    const [ex] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, id)).limit(1)
    if (!ex) return id
    count++
  }
  throw new Error('Не удалось сгенерировать номер документа')
}

// Продолжающийся номер заказа мастера: max NN из ВСЕХ ЗК-NN-… + 1. Глобально (не по орг):
// id заказа — глобальный первичный ключ, поэтому номер должен быть уникален меж орг.
export async function nextProdSeq() {
  const rows = await db.select({ id: orders.id }).from(orders).where(sql`${orders.id} LIKE 'ЗК-%'`)
  let max = 0
  for (const r of rows as { id: string }[]) { const m = r.id.match(/^ЗК-(\d+)-/); if (m) max = Math.max(max, Number(m[1])) }
  return max + 1
}

// Атомарно: карточка + позиции + запись истории.
export function insertOrderPosting(
  order: typeof orders.$inferInsert,
  positions: (typeof orderPositions.$inferInsert)[],
  history: typeof orderHistory.$inferInsert,
) {
  const stmts: any[] = [db.insert(orders).values(order)]
  if (positions.length) stmts.push(db.insert(orderPositions).values(positions))
  stmts.push(db.insert(orderHistory).values(history))
  return db.batch(stmts as [any, ...any[]])
}

// ОТЛОЖЕНО У ЛОГИСТА: карточка-продолжение + перенос выбранных позиций в неё одним пакетом.
// Позиции ПЕРЕЕЗЖАЮТ (меняется card_id), их id не меняются — связи по позиции (отчёт смены,
// FIFO, спецификация) остаются целыми.
export function insertDeferCard(
  order: typeof orders.$inferInsert, fromCardId: string, posIds: string[],
  histNew: typeof orderHistory.$inferInsert, histOld: typeof orderHistory.$inferInsert,
  linkNames: string[] = [],
) {
  return db.batch([
    db.insert(orders).values(order),
    db.update(orderPositions).set({ cardId: order.id as string, updatedAt: new Date() })
      .where(and(eq(orderPositions.cardId, fromCardId), inArray(orderPositions.id, posIds))),
    db.insert(orderHistory).values(histNew),
    db.insert(orderHistory).values(histOld),
    // Заявки автозакупа едут ВМЕСТЕ с позицией (правило 01.12.2026): иначе продолжение теряло заказчика
    // («от Улан» вместо «Магазин Кристалл») и приход по нему не отпускал заявку логисту.
    ...(linkNames.length ? [db.update(procurementLinks).set({ purchaseCardId: order.id as string })
      .where(and(eq(procurementLinks.purchaseCardId, fromCardId), inArray(sql`lower(trim(${procurementLinks.product}))`, linkNames))),
      // то же со стороны ЗАЯВКИ (правило 02.12.2026): позиция заявки, которая ещё ждёт закупа, уезжает в продолжение —
      // её связь с закупом едет с ней, иначе продолжение считалось бы «уже купленным» и встало логисту раньше товара.
      db.update(procurementLinks).set({ saleCardId: order.id as string })
        .where(and(eq(procurementLinks.saleCardId, fromCardId), inArray(sql`lower(trim(${procurementLinks.product}))`, linkNames)))] : []),
  ] as any)
}

// ЗАКУП ПРИШЁЛ НЕ ВЕСЬ (правило 16.12.2026): заявка дробится одним пакетом. В исходной остаётся пришедшее количество
// (cuts), непришедшее уезжает в карточку-продолжение: целые позиции переездом (moveIds), часть позиции — новой строкой
// (adds). Связи автозакупа: у частично покрытой — количество = пришедшее (linkUpd), у непокрытой — снимаются (linkDel),
// чтобы остаток снова встал в потребность автозакупа.
export function insertShortCard(
  order: typeof orders.$inferInsert, fromCardId: string, moveIds: string[],
  cuts: { id: string; qty: string }[], adds: (typeof orderPositions.$inferInsert)[],
  linkUpd: { id: string; qty: string }[], linkDel: string[],
  histNew: typeof orderHistory.$inferInsert, histOld: typeof orderHistory.$inferInsert,
) {
  return db.batch([
    db.insert(orders).values(order),
    // Остаток ждёт НОВОГО закупа: поставщик и логист прежнего закупа с него снимаются — иначе доска логиста ставит
    // его в «Готов к отправке» как купленный (двойник ПР-0201-151226-2, 16.12.2026). Новый закуп проставит их заново.
    ...(moveIds.length ? [db.update(orderPositions).set({ cardId: order.id as string, status: 'В работе', supplierId: null, respUserId: null, leg: 2, updatedAt: new Date() })
      .where(and(eq(orderPositions.cardId, fromCardId), inArray(orderPositions.id, moveIds)))] : []),
    ...cuts.map(c => db.update(orderPositions).set({ qty: c.qty, updatedAt: new Date() }).where(eq(orderPositions.id, c.id))),
    ...(adds.length ? [db.insert(orderPositions).values(adds)] : []),
    ...linkUpd.map(l => db.update(procurementLinks).set({ qty: l.qty }).where(eq(procurementLinks.id, l.id))),
    ...(linkDel.length ? [db.delete(procurementLinks).where(inArray(procurementLinks.id, linkDel))] : []),
    db.insert(orderHistory).values(histNew),
    db.insert(orderHistory).values(histOld),
  ] as any)
}
export const updateLinkQty = (id: string, qty: string) => db.update(procurementLinks).set({ qty }).where(eq(procurementLinks.id, id))
export const deleteLinksByIds = (ids: string[]) =>
  ids.length ? db.delete(procurementLinks).where(inArray(procurementLinks.id, ids)) : Promise.resolve()

// Карточки-продолжения («…-2», «…-3») этих карточек — для пометки «минус позиция» в кабинете заказчика.
export async function continuationsOf(cardIds: string[]) {
  if (!cardIds.length) return [] as any[]
  const pats = cardIds.map(id => id.replace(/[\\%_]/g, m => '\\' + m) + '-%')
  return await db.select().from(orders).where(or(...pats.map(p => like(orders.id, p))))
}
// Записи журнала об удалённых позициях этих карточек.
export const goneHistory = (cardIds: string[]) => cardIds.length
  ? db.select({ cardId: orderHistory.cardId, detail: orderHistory.detail, userName: orderHistory.userName }).from(orderHistory)
      .where(and(inArray(orderHistory.cardId, cardIds), eq(orderHistory.action, 'deletePos'))).orderBy(orderHistory.createdAt)
  : Promise.resolve([] as Array<{ cardId: string; detail: string; userName: string }>)

export const listByScreen = (orgId: string, screen: string) =>
  db.select().from(orders).where(and(eq(orders.orgId, orgId), eq(orders.screen, screen)))
    .orderBy(desc(orders.createdAt))

// Заказы, которые кабинет оформил САМ в чужую книгу (кабинет филиала «＋ Новый» → головному): для его «Исходящих».
export const listByFromIdOutsideOrg = (userId: string, orgId: string) =>
  db.select().from(orders).where(and(eq(orders.fromId, userId), ne(orders.orgId, orgId))).orderBy(desc(orders.createdAt))

export const listByOrg = (orgId: string) =>
  db.select().from(orders).where(eq(orders.orgId, orgId)).orderBy(desc(orders.createdAt))

// Заявки кабинета клиента: и те, что он подал сам (fromId), и те, где он ЗАКАЗЧИК (contactId) —
// напр. продажа/сквозная, оформленная админом на этого контрагента. Иначе кабинет пустой,
// хотя по клиенту сегодня были операции.
// «Мои заявки» кабинета: заказы, где ТЫ создатель (fromId) ИЛИ ты заказчик (contactId) —
// БЕЗ привязки к орг-книге: заявка филиала уходит в книгу головного, а кабинет филиала всё
// равно должен её видеть (матч по fromId/contactId точечный, касса-чеки с fromId=null не всплывут).
export const ordersForClient = (_orgId: string, userId: string, contragentId?: string | null) =>
  db.select().from(orders).where(
    contragentId
      ? or(eq(orders.fromId, userId), eq(orders.contactId, contragentId))
      : eq(orders.fromId, userId),
  ).orderBy(desc(orders.createdAt))

// ПОРЯДОК ПОЗИЦИЙ = ПОРЯДОК, В КОТОРОМ ИХ НАБРАЛИ (слово владельца 12.12.2026: «его список в перемешку становится… он же
// выбирает по порядку»). Номер позиции живёт в хвосте id («…-P12»), а id — текст: сортировка по тексту ставила P10…P14
// раньше P2, и заявка из 10+ позиций читалась вперемешку — в карточке, на доске логиста и в накладной (её строки идут
// в порядке позиций). Сортируем по ЧИСЛУ после «-P»; id без такого хвоста — в конец.
export const posNum = sql`coalesce(nullif(substring(${orderPositions.id} from '-P([0-9]+)$'), '')::int, 1000000)`

export const positionsByCards = (cardIds: string[]) =>
  cardIds.length
    ? db.select().from(orderPositions).where(inArray(orderPositions.cardId, cardIds)).orderBy(orderPositions.cardId, posNum, orderPositions.id)
    : Promise.resolve([] as any[])

// ПОЛУЧАТЕЛИ ЗАКУПА: закуп собирается из заявок клиентов (procurement_links →
// карточка-продажа). Настоящий получатель — заказчик этой продажи, Центр-Склад лишь
// посредник. Отдаём имена по каждому закупу (контрагент продажи, иначе её создатель).
export const recipientsByPurchases = (cardIds: string[]) => {
  if (!cardIds.length) return Promise.resolve([] as Array<{ cardId: string; product: string; name: string }>)
  const saleOrders = alias(orders, 'sale_orders')
  return db.selectDistinct({
    cardId: procurementLinks.purchaseCardId,
    product: procurementLinks.product,
    name: sql<string>`coalesce(nullif(${contragents.name}, ''), nullif(${saleOrders.fromName}, ''), '')`,
  }).from(procurementLinks)
    .leftJoin(saleOrders, eq(saleOrders.id, procurementLinks.saleCardId))
    .leftJoin(contragents, eq(contragents.id, saleOrders.contactId))
    .where(inArray(procurementLinks.purchaseCardId, cardIds))
}

// Закупы, оформленные автозакупом под эту заявку-продажу (для отчёта логиста: одна строка на сделку).
export const purchaseIdsBySale = async (saleCardId: string) =>
  (await db.selectDistinct({ id: procurementLinks.purchaseCardId }).from(procurementLinks)
    .where(eq(procurementLinks.saleCardId, saleCardId))).map(r => String(r.id))

// Имена складов (куда идёт закуп, если заявок клиентов за ним нет).
export const warehouseNames = (ids: string[]) =>
  ids.length
    ? db.select({ id: warehouses.id, name: warehouses.name }).from(warehouses).where(inArray(warehouses.id, ids))
    : Promise.resolve([] as Array<{ id: string; name: string }>)

// КТО ЗАВЁЛ карточку: первая запись журнала (action='create'). `from_name` — это заказчик
// (правило «заявка от имени заказчика»), поэтому создателя берём отдельно, из истории.
export async function cardCreators(cardIds: string[]) {
  const out: Record<string, string> = {}
  if (!cardIds.length) return out
  const rows = await sqlClient`
    select distinct on (card_id) card_id, user_name from order_history
    where card_id = any(${cardIds}) and action = 'create'
    order by card_id, created_at` as unknown as Array<{ card_id: string; user_name: string }>
  for (const r of rows) out[r.card_id] = r.user_name || ''
  return out
}
export const getOrder = (id: string) =>
  db.select().from(orders).where(eq(orders.id, id)).limit(1)

export const positionsByCard = (cardId: string) =>
  db.select().from(orderPositions).where(eq(orderPositions.cardId, cardId)).orderBy(posNum, orderPositions.id)

// История для вкладки «🕘 История» доски логиста: журнал сразу по набору карточек + когда и кем созданы.
export const historyByCards = (ids: string[]) => ids.length
  ? db.select({ cardId: orderHistory.cardId, action: orderHistory.action, detail: orderHistory.detail, userName: orderHistory.userName, createdAt: orderHistory.createdAt })
      .from(orderHistory).where(inArray(orderHistory.cardId, ids)).orderBy(orderHistory.createdAt)
  : Promise.resolve([] as any[])
export const cardsMeta = (ids: string[]) => ids.length
  ? db.select({ id: orders.id, createdAt: orders.createdAt, fromName: orders.fromName, kind: orders.kind }).from(orders).where(inArray(orders.id, ids))
  : Promise.resolve([] as any[])

export const historyByCard = (cardId: string) =>
  db.select().from(orderHistory).where(eq(orderHistory.cardId, cardId)).orderBy(desc(orderHistory.createdAt))

// Журнал действий по организации с фильтрами (пользователь, даты).
export const historyByOrg = (orgId: string, f: { user?: string; from?: string; to?: string } = {}, limit = 300) => {
  const conds: any[] = [eq(orders.orgId, orgId)]
  if (f.user) conds.push(eq(orderHistory.userName, f.user))
  if (f.from) conds.push(sql`${orderHistory.createdAt} >= ${f.from}`)
  if (f.to) conds.push(sql`${orderHistory.createdAt} < ${f.to} :: date + interval '1 day'`)
  return db.select({
    id: orderHistory.id, cardId: orderHistory.cardId, action: orderHistory.action,
    detail: orderHistory.detail, userName: orderHistory.userName, createdAt: orderHistory.createdAt,
  }).from(orderHistory).innerJoin(orders, eq(orderHistory.cardId, orders.id))
    .where(and(...conds)).orderBy(desc(orderHistory.createdAt)).limit(limit)
}

// Позиции для портала логиста: назначенные ему на outgoing/reception/incoming
// (incoming — доставленные карточки уходят туда с toacc, но должны оставаться в
// его вкладке «Доставлено», как в Улкане) + неназначенные в Исходящих (пул «на
// разбор» — пересланные филиалом без логиста).
// orgIds — какие книги видит логист: свою орг, а центральный (hq) логист — все орг
// (одна логистика обслуживает головной + филиалы; иначе outgoing филиала не виден).
// all — ДОСКА ЛОГИСТА В АДМИНКЕ (правило владельца 26.11.2026): позиции ВСЕХ логистов орг. Проведённые/архив
// берём только свежие (3 дня) — доске из них нужна лишь колонка «Продано / Доставлено» за сегодня.
// ЗАКУП С ПОЛУЧАТЕЛЕМ В СТРОКЕ — В ДВА ШАГА (железное правило владельца 17.12.2026): «Закуплено» выписывает только
// приходную, расходная получателю — по «Продано / Доставлено». Между шагами закуп «ждёт отгрузки»: он проведён,
// у строки есть получатель (не наш склад), а расходной этому получателю по карточке ещё нет. Действует для карточек,
// заведённых с SHIP_SINCE: более ранние отгружались сразу, их руками правленные случаи не поднимаем.
export const SHIP_SINCE = '2026-12-17'
export async function recipientShipState(cardIds: string[]) {
  if (!cardIds.length) return [] as Array<{ cardId: string; posId: string; shipped: boolean }>
  return await sqlClient`
    select p.card_id "cardId", p.id "posId",
      exists (select 1 from documents d where d.source_order_id = o.id and d.type = 'sale' and d.status <> 'cancelled'
        and d.org_id = o.org_id and d.contragent_id = p.recipient_id) shipped
    from order_positions p join orders o on o.id = p.card_id join contragents c on c.id = p.recipient_id
    where p.card_id = any(${cardIds}) and o.kind = 'purchase' and (o.linked_doc_id is not null or o.posted_1c)
      and o.created_at >= ${SHIP_SINCE}::date and c.warehouse_ref_id is null and p.product_id is not null` as unknown as Array<{ cardId: string; posId: string; shipped: boolean }>
}

export const positionsForLogist = (orgIds: string[], userId: string, all = false) =>
  db.select({ o: orders, p: orderPositions })
    .from(orderPositions).innerJoin(orders, eq(orderPositions.cardId, orders.id))
    .where(and(
      inArray(orders.orgId, orgIds), eq(orders.isCancelled, false),
      ne(orders.source, 'cashier'),   // прямые продажи кассы (магазин/мастер) логиста не касаются
      all ? or(
        inArray(orders.screen, ['outgoing', 'reception', 'incoming']),
        and(inArray(orders.screen, ['bookkeeping', 'archive']), sql`${orderPositions.updatedAt} > now() - interval '3 days'`),
        // закуп проведён, а получателю из строки ещё не отгружено — стоит в «Готов к отправке», сколько бы ни ждал
        and(eq(orders.kind, 'purchase'), eq(orders.screen, 'bookkeeping'), sql`${orders.createdAt} >= ${SHIP_SINCE}::date`, sql`exists (
          select 1 from order_positions rp join contragents rc on rc.id = rp.recipient_id
          where rp.card_id = ${orders.id} and rc.warehouse_ref_id is null and rp.product_id is not null
            and not exists (select 1 from documents sd where sd.source_order_id = ${orders.id} and sd.type = 'sale' and sd.status <> 'cancelled'
              and sd.org_id = ${orders.orgId} and sd.contragent_id = rp.recipient_id))`),
      ) : or(
        // Свои позиции: активные экраны + проведённые/архив — чтобы «Выполнено · доставлено мной»
        // показывало доставленное и после проводки накладной (иначе история пропадала).
        and(eq(orderPositions.respUserId, userId), inArray(orders.screen, ['outgoing', 'reception', 'incoming', 'bookkeeping', 'archive'])),
        and(isNull(orderPositions.respUserId), eq(orders.screen, 'outgoing')),
      ),
    )).orderBy(desc(orders.createdAt), orders.id, posNum, orderPositions.id)

// Заказы филиала, выполненные для головного («Выполнено филиалом»): логисту они нужны
// как справка — в доске это отдельная свёрнутая колонка. К позициям логиста не привязаны,
// поэтому берём их отдельным запросом за последние 3 недели.
export const branchDoneForBoard = (orgId: string) =>
  db.select({ o: orders, p: orderPositions })
    .from(orderPositions).innerJoin(orders, eq(orderPositions.cardId, orders.id))
    .where(and(eq(orders.orgId, orgId), eq(orders.source, 'branch_done'), eq(orders.isCancelled, false),
      sql`${orders.createdAt} > now() - interval '21 days'`))
    .orderBy(desc(orders.createdAt), orders.id, posNum, orderPositions.id)

// Чек кассы по ключу устройства (не отменённый) — защита от повторного пробития одного и того же чека.
export const findByClientKey = (orgId: string, key: string) =>
  db.select({ id: orders.id, linkedDocId: orders.linkedDocId, seller: orders.seller,
    fresh: sql<boolean>`${orders.createdAt} > now() - interval '2 minutes'` })   // заведена только что — возможно, ещё пробивается
    .from(orders)
    .where(and(eq(orders.orgId, orgId), eq(orders.clientKey, key), eq(orders.isCancelled, false)))
    .limit(1)

export const updateOrder = (id: string, patch: Partial<typeof orders.$inferInsert>) =>
  db.update(orders).set({ ...patch, updatedAt: sql`now()` }).where(eq(orders.id, id)).returning()

// СКВОЗНОЙ ЗАКУП ПОД ЗАЯВКОЙ (слово владельца 13.12.2026: «получить от него товар мы не будем… прямой будет доставлять
// кому надо без внесения товара в склад»). Товары, которые для этой продажи куплены СКВОЗНОЙ строкой: закуп автозакупа
// под заявку (procurement_links) или мать прямого заказа (ЗКП → ПРД, parent_card_id). Продажа таких строк идёт мимо склада.
export async function transitBuyKeys(saleCardId: string, parentCardId: string | null) {
  const rows = await sqlClient`
    select distinct pp.product_id::text pid, lower(trim(coalesce(nullif(pp.name1c, ''), pp.oral, ''))) nm
    from order_positions pp join orders pc on pc.id = pp.card_id
    where pc.kind = 'purchase' and pc.is_cancelled = false and (pp.transit or pc.transit)
      and (pc.id in (select purchase_card_id from procurement_links where sale_card_id = ${saleCardId}) or pc.id = ${parentCardId || ''})` as unknown as Array<{ pid: string | null; nm: string }>
  return { ids: new Set(rows.map(r => r.pid).filter(Boolean) as string[]), names: new Set(rows.map(r => r.nm).filter(Boolean)) }
}

export const updatePosition = (id: string, patch: Partial<typeof orderPositions.$inferInsert>) =>
  db.update(orderPositions).set({ ...patch, updatedAt: sql`now()` }).where(eq(orderPositions.id, id)).returning()

export const updatePositionsByCard = (cardId: string, patch: Partial<typeof orderPositions.$inferInsert>) =>
  db.update(orderPositions).set({ ...patch, updatedAt: sql`now()` }).where(eq(orderPositions.cardId, cardId)).returning()

// Возврат карточки: сбросить статус всех позиций в «В работе», кроме плеча филиала (leg=1).
export const resetPositionsForReturn = (cardId: string) =>
  db.update(orderPositions).set({ status: 'В работе', updatedAt: sql`now()` })
    .where(and(eq(orderPositions.cardId, cardId), ne(orderPositions.leg, 1))).returning()

export const insertHistory = (row: typeof orderHistory.$inferInsert) =>
  db.insert(orderHistory).values(row)

// «Провести все»: все карточки К учёту (кроме отложенных) → в бухгалтерию.
export const postAllAccounting = (orgId: string) =>
  db.update(orders).set({ screen: 'bookkeeping', status: 'В бухгалтерии', toacc: false, updatedAt: sql`now()` })
    .where(and(eq(orders.orgId, orgId), eq(orders.screen, 'accounting'), eq(orders.postponed, false))).returning({ id: orders.id })

export const insertPosition = (v: typeof orderPositions.$inferInsert) =>
  db.insert(orderPositions).values(v).returning()

export const deletePosition = (posId: string) =>
  db.delete(orderPositions).where(eq(orderPositions.id, posId))

export const countPositions = async (cardId: string) => {
  const r = await db.select({ id: orderPositions.id }).from(orderPositions).where(eq(orderPositions.cardId, cardId))
  return r.length
}

// Удалить карточку (позиции/история/сообщения/связи — каскадом по FK).
export const deleteOrder = (id: string) => db.delete(orders).where(eq(orders.id, id))

// Дочерние карточки (дерево прямого заказа: ЗКП → ПРД).
export const childrenOf = (cardId: string) =>
  db.select().from(orders).where(eq(orders.parentCardId, cardId)).orderBy(orders.createdAt)

// Дерево карточек целиком (мать + все потомки) от любого узла — для канбана и фильтров.
// Рекурсия идёт вверх до корня, затем вниз по parent_card_id.
export async function cardTrees(ids: string[]): Promise<Record<string, { root: string; ids: string[] }>> {
  const out: Record<string, { root: string; ids: string[] }> = {}
  if (!ids.length) return out
  const rows = await sqlClient`
    with recursive up as (
      select o.id, o.parent_card_id from orders o where o.id = any(${ids as any})
      union
      select p.id, p.parent_card_id from orders p join up on up.parent_card_id = p.id
    ), roots as (select id from up where parent_card_id is null)
    , down as (
      select r.id as root, r.id from roots r
      union
      select d.root, c.id from orders c join down d on c.parent_card_id = d.id
    )
    select root, id from down` as unknown as Array<{ root: string; id: string }>
  const byRoot: Record<string, string[]> = {}
  for (const r of rows) (byRoot[r.root] ||= []).push(r.id)
  // Каждому узлу — корень его дерева и все id ветки (мать + потомки).
  for (const [root, members] of Object.entries(byRoot)) for (const m of members) out[m] = { root, ids: members }
  for (const id of ids) if (!out[id]) out[id] = { root: id, ids: [id] }
  return out
}

// Следующий свободный номер позиции в карточке. Берём МАКСИМУМ из существующих, а не
// количество: после удаления позиции count даёт занятый номер → PK-коллизия при добавлении.
export async function nextPosSeq(cardId: string) {
  const rows = await db.select({ id: orderPositions.id }).from(orderPositions).where(eq(orderPositions.cardId, cardId))
  let max = 0
  for (const r of rows) { const m = String(r.id).match(/-P(\d+)$/); if (m) max = Math.max(max, Number(m[1])) }
  return max + 1
}

// «К УЧЁТУ» на доске логиста (правило владельца 02.12.2026): ТОЛЬКО ДОСТАВЛЕННОЕ — карточки, по которым В ЭТОТ ДЕНЬ
// проведена РАСХОДНАЯ головного заказчику, и отдельно — то, что филиал отправил заказчику ЧЕРЕЗ головного (карточки
// «выполнено филиалом», день — по их расходной). Приходы по закупу сюда НЕ идут: сделка «закуп → продажа» стояла
// в колонке дважды (приход и расход на один и тот же товар) — владелец: «бардак получился». Свои продажи филиала тоже нет.
export async function accountingCardsOfDay(orgId: string, day: string, userId: string, all: boolean) {
  const own = await sqlClient`
    select o.id, o.kind, o.contact_id::text contact_id, o.from_name, d.number, d.type, (d.created_at at time zone 'UTC') dcr, dc.name doc_cag
    from documents d join orders o on o.id = d.source_order_id left join contragents dc on dc.id = d.contragent_id
    where d.org_id = ${orgId} and d.status = 'posted' and d.date = ${day}::date and d.type = 'sale'
      and o.org_id = ${orgId} and o.is_cancelled = false and coalesce(o.source, '') not in ('cashier', 'branch_done')
      and (${all}::boolean or exists (select 1 from order_positions p where p.card_id = o.id and (p.resp_user_id = ${userId} or p.resp_user_id is null)))
    order by d.created_at` as unknown as Array<any>
  const nipa = await sqlClient`
    select o.id, o.kind, o.contact_id::text contact_id, o.from_name, d.number, d.type, (d.created_at at time zone 'UTC') dcr
    from orders o join documents d on d.id = o.linked_doc_id
    where o.org_id = ${orgId} and o.source = 'branch_done' and o.is_cancelled = false and d.status = 'posted' and d.date = ${day}::date
    order by d.created_at` as unknown as Array<any>
  // ЗАКУП В ЗАПАС (слово владельца 11.12.2026: «со вчерашним днём она должна была быть доставлено»): закуп, за которым
  // нет заказчика — ни заявки автозакупа, ни дочери прямого заказа, ни отгрузки получателю. Продажи по нему не будет,
  // поэтому без этой строки он пропадал с доски на следующий день. Закуп ПОД заявку по-прежнему не показываем.
  const stock = await sqlClient`
    select o.id, o.kind, o.contact_id::text contact_id, o.from_name, d.number, d.type, (d.created_at at time zone 'UTC') dcr, dc.name doc_cag
    from documents d join orders o on o.id = d.source_order_id left join contragents dc on dc.id = d.contragent_id
    where d.org_id = ${orgId} and d.status = 'posted' and d.date = ${day}::date and d.type = 'purchase'
      and o.org_id = ${orgId} and o.kind = 'purchase' and o.is_cancelled = false and coalesce(o.source, '') not in ('cashier', 'branch_done')
      and not exists (select 1 from procurement_links l where l.purchase_card_id = o.id)
      and not exists (select 1 from orders ch where ch.parent_card_id = o.id)
      and not exists (select 1 from documents s where s.source_order_id = o.id and s.type = 'sale' and s.status = 'posted')
      and not (o.created_at >= ${SHIP_SINCE}::date and exists (select 1 from order_positions rp join contragents rc on rc.id = rp.recipient_id
        where rp.card_id = o.id and rc.warehouse_ref_id is null and rp.product_id is not null))
      and (${all}::boolean or exists (select 1 from order_positions p where p.card_id = o.id and (p.resp_user_id = ${userId} or p.resp_user_id is null)))
    order by d.created_at` as unknown as Array<any>
  return { own, nipa, stock }
}

// «ЗАКАЗЫ НА ЛИСТОГИБ · В РАБОТЕ» на доске логиста головного (слово владельца 03.12.2026): заявки из кабинета
// филиала-производителя, которые ещё в работе у мастера — не проданы и не отправлены накладной. Только головному.
export async function branchWorkForBoard(orgId: string) {
  return await sqlClient`
    select o.id, o.prod_phase ph, o.status, o.from_name, o.comment, (o.created_at at time zone 'UTC') cr, c.name cag, og.name org,
      coalesce((select json_agg(json_build_object('p', p.id, 'n', coalesce(p.name1c, p.oral, '—'), 'q', p.qty, 'u', p.unit) order by coalesce(nullif(substring(p.id from '-P([0-9]+)$'), '')::int, 1000000), p.id)
        from order_positions p where p.card_id = o.id), '[]'::json) items
    from orders o join organizations og on og.id = o.org_id and og.kind = 'producer_seller'
    left join contragents c on c.id = o.contact_id
    where (select kind from organizations where id = ${orgId}) = 'hq'
      and o.is_cancelled = false and o.linked_doc_id is null and coalesce(o.source, '') <> 'cashier'
      and o.status not in ('Отменён', 'Архив') and o.screen <> 'archive'
    order by o.created_at desc limit 200` as unknown as Array<any>
}
