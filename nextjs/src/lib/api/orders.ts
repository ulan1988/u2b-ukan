// Домен: заявки/карточки (админка, доска, порталы).
import { getArray, getObj, getOne, post, patch as patch2, send } from './http'

export const listOrders = (orgId: string) => getArray(`/api/orders?orgId=${orgId}`)
export const listByScreen = (orgId: string, screen: string) => getArray(`/api/orders?orgId=${orgId}&screen=${screen}`)
export const getCard = (id: string) => getOne(`/api/orders/${id}`)
export const createOrder = (body: any) => post('/api/orders', body)

export async function orderAction(id: string, action: string, payload: Record<string, any> = {}) {
  const r = await post(`/api/orders/${id}/action`, { action, payload })
  return { ok: r.ok, error: r.error as string | undefined }
}
export async function assignLogist(id: string, respUserId: string) {
  const r = await post(`/api/orders/${id}/assign`, { respUserId })
  return { ok: r.ok }
}
// Мастер → логисту: отправить целиком (posIds не задан) или частями (выбранные позиции).
export async function sendOrder(cardId: string, posIds?: string[], pickup?: boolean) {
  const r = await post(`/api/orders/${cardId}/send`, { ...(posIds && posIds.length ? { posIds } : {}), ...(pickup ? { pickup: true } : {}) })
  return { ok: r.ok, error: r.error as string | undefined, remaining: r.data?.remaining as number | undefined }
}
// Сплит карточки: выбранные позиции → новая карточка.
export async function splitCard(cardId: string, posIds: string[]) {
  const r = await post(`/api/orders/${cardId}/split`, { posIds })
  return { ok: r.ok, error: r.error as string | undefined, id: r.data?.id as string | undefined }
}
// ⏸ Отложено (доска логиста): отмеченные позиции → карточка-продолжение, остаются в колонке.
// Кусок карточки едет сам: keepIds остаются, всё остальное незакрытое уходит в карточку-продолжение.
// 📅 День проведённой карточки (доска логиста, админ): dry — только домино, без изменений.
export async function moveCardDay(cardId: string, date: string, dry = false) {
  const r = await post(`/api/orders/${encodeURIComponent(cardId)}/day`, { date, dry })
  return { ok: r.ok, error: r.error as string | undefined, lines: (r.data?.lines || []) as string[], was: (r.data?.was || []) as string[],
    moved: (r.data?.moved || []) as string[], rows: Number(r.data?.rows || 0), frozen: Number(r.data?.frozen || 0) }
}
export async function splitRest(cardId: string, keepIds: string[]) {
  const r = await post(`/api/orders/${encodeURIComponent(cardId)}/defer`, { keepIds })
  return { ok: r.ok, error: r.error as string | undefined, id: r.data?.id as string | undefined, moved: Number(r.data?.moved || 0) }
}
export async function deferPositions(cardId: string, posIds: string[]) {
  const r = await post(`/api/orders/${encodeURIComponent(cardId)}/defer`, { posIds })
  return { ok: r.ok, error: r.error as string | undefined, id: r.data?.id as string | undefined }
}
// Касса мастера: оплатить (продать) — нал/каспи/сдача, долг авто.
export async function payCard(cardId: string, body: { cash?: number; kaspi?: number; qr?: number; change?: number; changeFrom?: string; localDebt?: boolean; markOnly?: boolean; date?: string }) {
  const r = await post(`/api/orders/${cardId}/pay`, body)
  return { ok: r.ok, error: r.error as string | undefined, debt: r.data?.debt as number | undefined, number: r.data?.number as string | undefined, pending: r.data?.pending as boolean | undefined }
}
export async function unpostSale(cardId: string) {
  const r = await send(`/api/orders/${cardId}/pay`, 'DELETE')
  return { ok: r.ok, error: r.error as string | undefined }
}
// Погашение долга по чеку (касса магазина): смешанная оплата — splits [{accountId, amount}].
export async function payDebt(body: { uid?: string; cardId: string; splits: { accountId: string; amount: number }[]; date?: string }) {
  const r = await post('/api/branch/debt', body)
  return { ok: r.ok, error: r.error as string | undefined, paid: r.data?.paid as number | undefined, debtLeft: r.data?.debtLeft as number | undefined }
}
// «Изменить оплату» чека: как приняты деньги (группы «день + вид» со счетами) и смена раскладки по счетам.
export interface CheckPayGroup { key: string; date: string; kind: 'sale' | 'repay'; total: number; rows: { accountId: string; account: string; amount: number }[] }
export async function checkPayments(cardId: string, uid?: string) {
  const r = await send(`/api/branch/check-pay?cardId=${encodeURIComponent(cardId)}${uid ? `&uid=${uid}` : ''}`, 'GET')
  return {
    ok: r.ok, error: r.error as string | undefined,
    docNumber: (r.data?.docNumber || '') as string, docDate: (r.data?.docDate || '') as string,
    total: Number(r.data?.total) || 0, paid: Number(r.data?.paid) || 0,
    groups: (r.data?.groups || []) as CheckPayGroup[],
    locked: (r.data?.locked || []) as { date: string; account: string; amount: number; comment: string }[],
  }
}
export async function changeCheckPayments(body: { uid?: string; cardId: string; groups: { key: string; splits: { accountId: string; amount: number }[] }[] }) {
  const r = await post('/api/branch/check-pay', body)
  return { ok: r.ok, error: r.error as string | undefined, changed: Number(r.data?.changed) || 0, trimmed: Number(r.data?.trimmed) || 0 }
}
// Возврат по чеку (касса магазина): позиции с кол-вом (пусто → весь чек), цена возврата
// (пусто → себестоимость) + счёт возврата.
export async function returnSale(body: { uid?: string; cardId: string; items?: { posId: string; qty: number; price?: number }[]; accountId?: string; date?: string }) {
  const r = await post('/api/branch/return', body)
  return {
    ok: r.ok, error: r.error as string | undefined,
    number: r.data?.number as string | undefined,
    refund: r.data?.refund as number | undefined,
    returned: r.data?.returned as number | undefined,
  }
}
// Обмен по чеку (касса магазина): что сдают (позиции чека) и что выдаём взамен.
// Только на равную сумму — деньги не трогаются, исходный чек остаётся на своём дне.
export async function exchangeCheck(body: {
  uid?: string; cardId: string
  back: { posId: string; qty: number }[]
  out: { productId?: string; name1c: string; oral?: string; qty: number; unit?: string; price: number; widthCm?: number }[]
}) {
  const r = await post('/api/branch/exchange', body)
  return {
    ok: r.ok, error: r.error as string | undefined,
    retNumber: r.data?.retNumber as string | undefined,
    saleNumber: r.data?.saleNumber as string | undefined,
    sum: r.data?.sum as number | undefined,
  }
}
// Производство: внести изделия карточки в базу (создать товар + выпуск на склад).
export async function produceToBase(cardId: string, date?: string) {
  const r = await post(`/api/orders/${cardId}/tobase`, date ? { date } : {})
  return { ok: r.ok, error: r.error as string | undefined, number: r.data?.number as string | undefined, produced: r.data?.produced as number | undefined }
}
// date — рабочая дата логиста: доставка и накладная лягут этим днём (пусто → сегодня).
export async function setPosStatus(cardId: string, status: string, posId?: string, date?: string) {
  const r = await post(`/api/orders/${cardId}/pos`, { posId, status, ...(date ? { date } : {}) })
  return { ok: r.ok }
}
export async function postInvoice(cardId: string) {
  const r = await post(`/api/orders/${cardId}/invoice`)
  return { ok: r.ok, error: r.error as string | undefined, number: r.data?.number as string | undefined }
}

export const listHistory = (orgId: string, f: { user?: string; from?: string; to?: string } = {}) => {
  const p = new URLSearchParams({ orgId }); if (f.user) p.set('user', f.user); if (f.from) p.set('from', f.from); if (f.to) p.set('to', f.to)
  return getArray(`/api/history?${p}`)
}

// uid — чей это кабинет: админ, открывший кабинет «от имени», видит чат глазами кабинета (правило 02.12.2026).
export const listMessages = (cardId: string, uid?: string) => getArray(`/api/orders/${cardId}/messages${uid ? `?uid=${uid}` : ''}`)
export const sendMessage = (cardId: string, text: string) => post(`/api/orders/${cardId}/messages`, { text })
export const chatThreads = (orgId?: string, uid?: string) => { const q = new URLSearchParams(); if (orgId) q.set('orgId', orgId); if (uid) q.set('uid', uid); const s = q.toString(); return getArray(`/api/chat/threads${s ? `?${s}` : ''}`) }

// Позиции карточки (правка/добавление) — логист/филиал.
export async function updatePosition(cardId: string, posId: string, patch: any) {
  const r = await patch2(`/api/orders/${cardId}/position`, { posId, ...patch }); return { ok: r.ok }
}
export const addPosition = (cardId: string, body: any) => post(`/api/orders/${cardId}/position`, body)
export async function deletePosition(cardId: string, posId: string) {
  const r = await send(`/api/orders/${cardId}/position?posId=${posId}`, 'DELETE'); return { ok: r.ok }
}
export async function updateCard(cardId: string, patch: any) {
  const r = await patch2(`/api/orders/${cardId}`, patch); return { ok: r.ok }
}

// Порталы
export const logistOrders = (uid?: string) => getArray(`/api/logist/orders${uid ? `?uid=${uid}` : ''}`)
// Доска логиста (прототип, только чтение): колонки-поставщики + этапы.
export const logistBoardData = (uid?: string) => getObj<any>(`/api/logist/board${uid ? `?uid=${uid}` : ''}`, { cols: [], cards: [] })
// Доска всех логистов орг — экран админки «Доска логиста».
// 🕘 История карточек доски: uid — просмотр-как, orgId — админская доска всех логистов.
export const logistHistory = (o: { uid?: string; orgId?: string } = {}) =>
  getArray<any>(`/api/logist/history${o.orgId ? `?all=1&orgId=${o.orgId}` : o.uid ? `?uid=${o.uid}` : ''}`)
// «К учёту» на доске логиста: что проведено за день (YYYY-MM-DD). all — доска в админке (все логисты орг).
export const logistAccounting = (day: string, o: { uid?: string; all?: boolean; orgId?: string } = {}) => { const q = new URLSearchParams({ date: day }); if (o.all) { q.set('all', '1'); if (o.orgId) q.set('orgId', o.orgId) } else if (o.uid) q.set('uid', o.uid); return getObj<any>(`/api/logist/accounting?${q}`, { day, cards: [] }) }
export const logistBoardAll = (orgId?: string) => getObj<any>(`/api/logist/board?all=1${orgId ? `&orgId=${orgId}` : ''}`, { cols: [], cards: [] })
export const clientOrders = (uid?: string) => getArray(`/api/client/orders${uid ? `?uid=${uid}` : ''}`)
export const branchOrders = (uid?: string) => getArray(`/api/branch/orders${uid ? `?uid=${uid}` : ''}`)
// «Долг товаров» (касса магазина): журнал взяли/вернули + свёрнутые остатки.
export const goodsDebts = (uid?: string) => getObj<{ entries: any[]; balances: any[] }>(`/api/branch/goods-debt${uid ? `?uid=${uid}` : ''}`, { entries: [], balances: [] })
export async function addGoodsDebt(body: { uid?: string; contragentId: string; productId?: string; productName: string; unit?: string; direction: 'take' | 'return' | 'give' | 'giveback' | 'pay' | 'receive'; qty: number; note?: string; accountId?: string; amount?: number }) {
  const r = await post('/api/branch/goods-debt', body)
  return { ok: r.ok, error: r.error as string | undefined, id: r.data?.id as string | undefined }
}
// «Долг товаров» — история за день: действия (взяли / отдали / вернули / оплатили) с товарами и деньгами.
export const goodsDebtDay = (date: string, uid?: string) =>
  getObj<{ moves: any[]; moneyOut: number; moneyIn: number }>(`/api/branch/goods-debt/day?date=${date}${uid ? `&uid=${uid}` : ''}`, { moves: [], moneyOut: 0, moneyIn: 0 })
// «Долг товаров» — взяли / отдали в долг чеком: все выбранные позиции одной записью формы.
export async function addGoodsDebtBatch(body: { uid?: string; contragentId: string; direction: 'take' | 'give'; items: { productId?: string | null; productName: string; unit?: string; qty: number }[]; note?: string }) {
  const r = await post('/api/branch/goods-debt/batch', body)
  return { ok: r.ok, error: r.error as string | undefined, count: r.data?.count as number | undefined }
}
// «Долг товаров» — погашение чеком: несколько позиций соседа одним действием (товаром или деньгами).
export async function settleGoodsDebt(body: { uid?: string; contragentId: string; dir: 'return' | 'giveback'; mode: 'goods' | 'money'; items: { productId?: string | null; productName: string; unit?: string; qty: number }[]; accountId?: string; amount?: number; date?: string }) {
  const r = await post('/api/branch/goods-debt/settle', body)
  return { ok: r.ok, error: r.error as string | undefined, count: r.data?.count as number | undefined }
}
// Инкассация филиала → QR-счёт головного.
export async function encashment(body: { uid?: string; fromAccountId: string; amount: number }) {
  const r = await post('/api/branch/encashment', body)
  return { ok: r.ok, error: r.error as string | undefined, headQR: r.data?.headQR as string | undefined }
}
// Отмена продажи (касса магазина): сторно + аннулирование чека.
export async function cancelStoreSale(body: { uid?: string; cardId: string }) {
  const r = await post('/api/branch/cancel-sale', body)
  return { ok: r.ok, error: r.error as string | undefined }
}
export async function deleteGoodsDebt(id: string, uid?: string) {
  const r = await send(`/api/branch/goods-debt?id=${id}${uid ? `&uid=${uid}` : ''}`, 'DELETE')
  return { ok: r.ok, error: r.error as string | undefined }
}
// Смена мастера: сводка дня + добавление расхода (ЗП/текущий) + закрытие.
export const shiftSummary = (date: string, uid?: string) => getOne<any>(`/api/branch/shift?date=${date}${uid ? `&uid=${uid}` : ''}`)
export const addShiftExpense = (body: { kind: 'salary' | 'current'; who?: string; article?: string; accountId: string; amount: number; date: string }) => post('/api/branch/shift', body)
// 🔄 Перевод между своими счетами из кабинета (Нипа / Кристалл) и его отмена.
export const moveMoney = (body: { fromAccountId: string; toAccountId: string; amount: number; date?: string; uid?: string }) => post('/api/branch/shift', { action: 'move', ...body })
export const moveMoneyUndo = (rowId: string, date?: string, uid?: string) => post('/api/branch/shift', { action: 'moveUndo', rowId, date, uid })
// Остаток Центр-Склада на дату + ревизия логиста (склад не трогает).
export const logistStock = (date: string, uid?: string) => getObj<any>(`/api/logist/stock?date=${date}${uid ? `&uid=${uid}` : ''}`, { items: [], warehouse: null })
export const sendStockCheck = (body: { date: string; rows: Array<{ productId: string; fact: number | null }>; comment?: string; uid?: string }) => post('/api/stock/checks', body)
export const closeShiftDay = (date: string, uid?: string) => post('/api/branch/shift', { action: 'close', date, uid })
// Рентабельность по товару за период.
export const productProfit = (from: string, to: string, uid?: string) => getOne<any>(`/api/branch/profit?from=${from}&to=${to}${uid ? `&uid=${uid}` : ''}`)
export const createClientOrder = (body: any, uid?: string) => post(`/api/client/orders${uid ? `?uid=${uid}` : ''}`, body)
// Документы кабинета контрагента: { purchases, sales, returns } + приём.
export const clientDocs = (uid?: string) => getOne<{ purchases: any[]; sales: any[]; returns: any[] }>(`/api/client/docs${uid ? `?uid=${uid}` : ''}`)
export const acceptClientDoc = (id: string, uid?: string) => post(`/api/client/docs/${id}/accept${uid ? `?uid=${uid}` : ''}`)
export const track = (id: string) => getOne(`/api/track?id=${encodeURIComponent(id)}`)

// Касса продавца (филиал-магазин): пробить чек одним запросом — позиции + оплата.
export async function sellCheck(body: {
  uid?: string; contactId?: string; sellerId?: string; seller?: string; comment?: string; clientCode?: string
  clientKey?: string   // ключ чека с устройства: повторное нажатие отдаёт уже пробитый чек, второй не создаётся
  cash?: number; kaspi?: number; qr?: number; change?: number; changeFrom?: string
  discountSum?: number; discountPct?: number; date?: string   // date — рабочая дата кассы (чек задним числом)
  positions: { productId?: string; name1c: string; oral?: string; qty: number; unit?: string; price: number; widthCm?: number; bonusCost?: number; bonusAgentId?: string }[]
}) {
  const r = await post('/api/branch/sell', body)
  return {
    ok: r.ok, error: r.error as string | undefined,
    id: r.data?.id as string | undefined, number: r.data?.number as string | undefined,
    total: r.data?.total as number | undefined, debt: r.data?.debt as number | undefined,
    repeated: !!r.data?.repeated,   // этот чек уже был пробит раньше (повторное нажатие)
  }
}
// Производство на запас: выпуск товаров/изделий прямо на склад Нипы (без покупателя и оплаты).
export async function produceStock(body: { uid?: string; date?: string; items: { name?: string; color?: string; cm?: number | string; qty: number | string; productId?: string | null }[] }) {
  const r = await post('/api/branch/produce-stock', body)
  return { ok: r.ok, error: r.error as string | undefined, number: r.data?.number as string | undefined, produced: r.data?.produced as number | undefined }
}

// Касса магазина: правка пробитого чека (кол-во/цена/позиции/счета оплаты).
export async function editCheck(body: {
  uid?: string; cardId: string
  positions: { posId?: string; productId?: string; name1c: string; qty: number; unit?: string; price: number; widthCm?: number }[]
  cash?: number; kaspi?: number; qr?: number; change?: number; changeFrom?: string
  discountSum?: number; discountPct?: number; contactId?: string; date?: string
}) {
  const r = await post('/api/branch/check', body)
  return { ok: r.ok, error: r.error as string | undefined, number: r.data?.number as string | undefined, total: r.data?.total as number | undefined, debt: r.data?.debt as number | undefined }
}
// Кабинет мастера: отправить выполненный заказ сразу головному (цепочка накладных, без логиста).
// «Похожая карточка уже есть» — проверка перед созданием (только чтение). { similar } или { atMaster } (автозакуп).
export const similarCards = (body: { kind?: 'sale' | 'purchase'; positions?: { name: string; qty: number }[]; contactId?: string; orgId?: string; uid?: string; posIds?: string[] }) => post('/api/orders/similar', body)
export const sendToHq = (cardId: string, date?: string) => post(`/api/orders/${cardId}/tohq`, date ? { date } : {})

// «Прочий доход»: деньги без товара (приход по счетам). Делёж по умолчанию 60/40 с головным,
// 50/50 — только если операцию пометили (hqPct=0.5).
export async function otherIncome(body: { uid?: string; contactId?: string; cash?: number; kaspi?: number; qr?: number; comment?: string; seller?: string; date?: string; hqPct?: number }) {
  const r = await post('/api/branch/other-income', body)
  return { ok: r.ok && r.data?.ok !== false, error: (r.data?.error || r.error) as string | undefined, sum: r.data?.sum as number | undefined, hqShare: r.data?.hqShare as number | undefined, ourShare: r.data?.ourShare as number | undefined }
}

// Прочие доходы за день (деньги без товара) — для журнала чеков магазина.
export async function otherIncomeDay(date: string, uid?: string) {
  return getObj(`/api/branch/other-income?date=${date}${uid ? `&uid=${uid}` : ''}`, { rows: [], total: 0 } as any)
}

// «↩ Возврат без чека» (касса магазина): товары из каталога → возвратная накладная на склад, деньги со счетов.
export async function freeReturn(body: { uid?: string; orgId?: string; contactId?: string; items: { productId?: string | null; name: string; qty: number; unit?: string; price?: number; widthCm?: number }[]; splits?: { accountId: string; amount: number }[]; date?: string; seller?: string; comment?: string; clientKey?: string }) {
  const r = await post('/api/branch/free-return', body)
  return { ok: r.ok && r.data?.ok !== false, error: (r.data?.error || r.error) as string | undefined, number: r.data?.number as string | undefined,
    returned: Number(r.data?.returned) || 0, refund: Number(r.data?.refund) || 0, toDebt: Number(r.data?.toDebt) || 0, repeated: !!r.data?.repeated }
}
// all — вместе с возвратами ПО ЧЕКУ этого дня (журнал «Чеки» кассы); без него — только возвраты без чека.
export async function freeReturnsDay(date: string, uid?: string, orgId?: string, all?: boolean) {
  return getObj(`/api/branch/free-return?date=${date}${uid ? `&uid=${uid}` : ''}${orgId ? `&orgId=${orgId}` : ''}${all ? '&all=1' : ''}`, { rows: [], total: 0 } as any)
}
// Последняя цена продажи товара у этой орг (подсказка цены возврата): { [productId]: { price, w } }.
export async function freeReturnPrices(uid?: string, orgId?: string) {
  return getObj(`/api/branch/free-return?prices=1${uid ? `&uid=${uid}` : ''}${orgId ? `&orgId=${orgId}` : ''}`, {} as any)
}
export async function cancelFreeReturn(id: string, uid?: string, orgId?: string) {
  const r = await send(`/api/branch/free-return?id=${id}${uid ? `&uid=${uid}` : ''}${orgId ? `&orgId=${orgId}` : ''}`, 'DELETE')
  return { ok: r.ok && r.data?.ok !== false, error: (r.data?.error || r.error) as string | undefined }
}
