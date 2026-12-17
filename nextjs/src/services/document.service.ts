// Бизнес-логика документов. Про HTTP не знает.
import { randomUUID } from 'crypto'
import { izdelieError, izdelieErrorIn } from '../lib/izdelieRule'
import type { CreatePurchaseInput, CreateSaleInput } from '../dto/document.dto'
import type { CreateProductionInput } from '../dto/production.dto'
import * as docRepo from '../repositories/document.repo'
import { docNumber, today, invoiceNumber, toYMD } from '../lib/num'
import { lineAmount } from '../lib/lineAmount'

// ИЗДЕЛИЕ — ТОЛЬКО С ЦВЕТОМ И СМ (правило владельца 09.12.2026). Проверка ручной накладной
// (приход / расход из формы): имя строки, а если его нет — имя товара. Зовут роуты создания;
// зеркала и проводки из карточек сюда не заходят — они копируют уже принятые строки.
export async function izdelieLinesError(lines: { productId?: string; name?: string; widthCm?: number | string | null }[]): Promise<string> {
  const need = Array.from(new Set((lines || []).filter(l => !(l.name || '').trim() && l.productId).map(l => l.productId as string)))
  const { productsByIds } = await import('../repositories/procurement.repo')
  const rows: any[] = need.length ? await productsByIds(need) : []
  const nameById = new Map(rows.map(p => [p.id, p.name]))
  return izdelieErrorIn((lines || []).map(l => ({ name: (l.name || '').trim() || nameById.get(l.productId as string) || '', widthCm: l.widthCm })))
}

// Создать приходную накладную (закуп): проводка = документ + строки + приход склада.
// Долг перед поставщиком не храним — он считается из документов и оплат.
export async function createPurchase(input: CreatePurchaseInput & { number?: string }) {
  const docId = randomUUID()
  const date = input.date || today()
  // Номер приходной: порядковый за день + дата (01-060826). Дата = день приёмки логистом.
  const seq = (await docRepo.countByTypeAndDate(input.orgId, 'purchase', date)) + 1
  // Номер накладной = порядковый + номер карточки-основания (чтобы не терять связь с карточкой).
  const srcCard = (input as any).sourceOrderId
  const autoNumber = srcCard ? `${String(seq).padStart(2, '0')}-${srcCard}` : invoiceNumber(seq, date)

  let total = 0
  const lines = input.lines.map((l: any) => {
    // Сумма строки: вписанная руками (накладная поставщика «в суммах») или кол-во×цена.
    const amount = l.amount != null && Number(l.amount) >= 0 ? Math.round(Number(l.amount) * 100) / 100
      : lineAmount({ name: l.name, qty: l.qty, price: l.price, widthCm: l.widthCm })  // изделие: кол-во×см×цена
    total += amount
    return {
      id: randomUUID(), documentId: docId, productId: l.productId, role: 'main',
      sourcePosId: l.sourcePosId || null,
      qty: String(l.qty), unit: l.unit || 'шт', price: String(l.price), amount: String(amount),
      widthCm: l.widthCm != null ? String(l.widthCm) : null,
      // Имя как в накладной: собранный по цвету/размеру товар («Нар. угол (пр) дерево»),
      // тогда как карточка товара — базовая безцветная. Пусто → покажем имя товара.
      name: l.name || null,
      comment: l.comment || '', block: l.block || '',   // коммент строки и блок (накладная поставщика)
    }
  })

  // Приход на склад: +qty по каждой строке. Сквозная (noStock) — склад НЕ трогаем.
  const moves = input.lines.filter((l: any) => !((input as any).noStock || l.transit)).map((l: any) => ({
    id: randomUUID(), orgId: input.orgId, warehouseId: input.warehouseId,
    productId: l.productId, qty: String(l.qty), documentId: docId, date,
  }))

  // Скидка накладной (как в форме): % → сумма, итог = Σ строк − скидка.
  const discPct = Number((input as any).discountPct) || 0
  const discIn = Math.max(0, Math.min(discPct > 0 ? Math.round(total * discPct) / 100 : (Number((input as any).discountSum) || 0), total))
  total = Math.round((total - discIn) * 100) / 100
  const doc = {
    id: docId, orgId: input.orgId, type: 'purchase', operation: 'receipt',
    number: input.number || autoNumber,                     // авто: 01-060826 (порядковый-дата), редактируется в форме
    sourceOrderId: (input as any).sourceOrderId || null,    // id карточки-основания (ЗП-…), чтобы связь не терялась
    rootCardId: await rootCardFor(input),                   // материнский номер цепочки (справочно)
    parentDocId: (input as any).parentDocId || null,
    originDocId: (input as any).originDocId || null,   // накладная-основание (приход → отгрузка получателю)        // мать-накладная (зеркало филиала ← наша расходная)
    contragentId: input.contragentId, warehouseId: input.warehouseId,
    date, status: 'posted', total: String(total), comment: input.comment || '', projectId: (input as any).projectId || null, transit: (input as any).noStock || (input as any).transit || false,
    // Бумажные поля из формы накладной: № и дата документа поставщика, операция, скидка, оплата.
    ...((input as any).inNumber ? { inNumber: (input as any).inNumber } : {}),
    ...((input as any).inDate ? { inDate: (input as any).inDate } : {}),
    ...((input as any).operation ? { operation: (input as any).operation } : {}),
    ...((input as any).paidSum != null ? { paidSum: String(Number((input as any).paidSum) || 0) } : {}),
    discountPct: String(discPct), discountSum: String(discIn),
    ...((input as any).createdAt ? { createdAt: (input as any).createdAt } : {}),
  }

  await docRepo.insertDocumentPosting(doc, lines, moves)
  // Ф2: приход листов → склад материала (единый лист, 0,35→0,4). Цена остаётся в документе.
  try { const { receiveSheetsFromLines } = await import('./material.service'); await receiveSheetsFromLines(input.orgId, input.warehouseId, lines.map(l => ({ productId: l.productId, qty: l.qty }))) } catch {}
  await mirrorBetweenOrgs(input, { id: docId, number: doc.number }, 'purchase')
  // ДОМИНО ПРИХОДА: в приходной указан ПОЛУЧАТЕЛЬ — товар на складе не задерживается,
  // сразу уходит ему расходной ТОЙ ЖЕ ДАТОЙ. Получатель-филиал увидит свою приходную
  // зеркалом (тем же днём, с ценой).
  if ((input as any).recipientId) await shipToRecipient(input, { id: docId, number: doc.number })
  // Запомнить цены этого поставщика (подставятся в закуп в следующий раз).
  try { const { rememberFromDocument } = await import('./supplierPrice.service'); await rememberFromDocument(docId) } catch { /* не критично */ }
  return { id: docId, number: doc.number, total }
}

// МАТЕРИНСКИЙ НОМЕР ЦЕПОЧКИ («Документ движений»): с какой карточки началась цепочка в книге
// ЭТОЙ орг. Берём, в порядке: явно переданный корень → карточка-основание (её корень, иначе
// она сама) → накладная-мать/основание, но ТОЛЬКО своей орг (у зеркала филиала своя книга и
// своего заказа может не быть — там корень пустой). Поле справочное: ни склад, ни деньги,
// ни долги от него не зависят (правило 18.11.2026).
async function rootCardFor(input: any): Promise<string | null> {
  if ((input as any).rootCardId) return String((input as any).rootCardId)
  const card = (input as any).sourceOrderId
  if (card) {
    const orderRepo = await import('../repositories/order.repo')
    const [o] = await orderRepo.getOrder(String(card))
    return ((o as any)?.rootCardId as string) || String(card)
  }
  for (const k of ['parentDocId', 'originDocId']) {
    const id = (input as any)[k]
    if (!id) continue
    const [d] = await docRepo.getDoc(String(id))
    if (d && String((d as any).orgId) === String(input.orgId)) return ((d as any).rootCardId as string) || null
  }
  return null
}

// Отгрузка получателю прямо из приходной (приход → расход одним действием).
// Цена — ТА ЖЕ, что при обычной продаже: тип цены контрагента (спец/опт/розница) поверх
// прайса своей орг (`product_prices`). Цены продажи у орг нет (0) — берём цену прихода,
// иначе отгрузили бы за 0.
async function shipToRecipient(input: any, doc: { id: string; number: string }) {
  try {
    const recipientId = String(input.recipientId)
    if (!recipientId || recipientId === input.contragentId) return
    const [rc] = await docRepo.contragentById(recipientId)
    if (!rc) return
    // ПОЛУЧАТЕЛЬ — НАШ СКЛАД (контрагент закреплён за складом, `warehouse_ref_id`): товар
    // никуда не продаётся. Тот же склад — он уже оприходован, делать нечего; другой наш
    // склад — это ПЕРЕМЕЩЕНИЕ, а не расходная (иначе склад уходит в минус, а на техничке
    // «Центр-Склад» копится несуществующий долг).
    const ownWh = (rc as any).warehouseRefId as string | null | undefined
    if (ownWh) {
      if (String(ownWh) === String(input.warehouseId)) return
      const moveLines = await onlyGoodsLines((input.lines || []).map((l: any) => ({ ...l, sourcePosId: null })))
      if (!moveLines.length) return
      await createTransfer({
        fromWarehouseId: input.warehouseId, toWarehouseId: String(ownWh), date: input.date,
        lines: moveLines.map((l: any) => ({ productId: l.productId, qty: Number(l.qty) || 0, unit: l.unit || 'шт', price: Number(l.price) || 0 })),
        comment: `Перемещение по приходной ${doc.number} на «${(rc as any).name}»`,
      } as any)
      return
    }
    const priceType = (rc as any).priceType || 'retail'
    const refsRepo = await import('../repositories/refs.repo')
    const ids = Array.from(new Set((input.lines || []).map((l: any) => l.productId).filter(Boolean))) as string[]
    const prods = await refsRepo.productsWithOrgPrices(input.orgId, ids)
    const byId = new Map(prods.map((p: any) => [p.id, p]))
    const { priceForClient } = await import('../lib/lineAmount')
    // Услуги и «прочий доход» получателю не отгружаем — это не товар (см. onlyGoodsLines).
    const lines = await onlyGoodsLines((input.lines || []).map((l: any) => {
      const p = l.productId ? byId.get(l.productId) : null
      const sale = p ? priceForClient(p, priceType) : 0
      return { ...l, sourcePosId: null, price: sale > 0 ? sale : Number(l.price) || 0 }
    }))
    if (!lines.length) return
    await createSale({
      orgId: input.orgId, contragentId: recipientId, warehouseId: input.warehouseId,
      lines, date: input.date, comment: `Отгрузка получателю по приходной ${doc.number}`,
      originDocId: doc.id,   // связь приход → отгрузка: по ней домино переносит дату всей цепочке
    } as any)
  } catch (e) { console.error('shipToRecipient', doc.number, e) }
}

// ── ЗЕРКАЛО МЕЖ ОРГ (накладная, заведённая руками) ──────────────────────────────
// Поставщик/покупатель документа — мост на другую орг (contragents.org_ref_id)?
// Значит это движение МЕЖДУ нашими орг: у второй стороны заводим противоположную
// накладную ТОЙ ЖЕ ДАТОЙ (приход у филиала ⇄ расход у головного), чтобы задним числом
// сошлись обе книги и отчёты. Зеркало не зеркалит само себя (noMirror).
// МЕЖДУ ОРГ ХОДИТ ТОЛЬКО ТОВАР. Услуги и «прочий доход» (products.no_cost) — это деньги
// своей орг, а не поставка: в зеркальную накладную и в отгрузку получателю они не идут.
// Иначе чек магазина «Прочее доходы», пробитый на мост, рождал у головного приход материала.
export async function onlyGoodsLines(lines: any[]): Promise<any[]> {
  const ids = Array.from(new Set((lines || []).map((l: any) => l.productId).filter(Boolean)))
  if (!ids.length) return lines || []
  const { sqlClient } = await import('../lib/db')
  const rows = await sqlClient`select id::text id from products where id = any(${ids}::uuid[]) and no_cost = true` as unknown as Array<any>
  if (!rows.length) return lines
  const skip = new Set(rows.map((r: any) => String(r.id)))
  return (lines || []).filter((l: any) => !skip.has(String(l.productId)))
}

async function mirrorBetweenOrgs(input: any, doc: { id: string; number: string }, kind: 'purchase' | 'sale') {
  // Накладная из КАРТОЧКИ (sourceOrderId) зеркалится своим механизмом в invoice.service —
  // второй раз здесь нельзя, иначе у второй орг будет две накладные.
  // ИСКЛЮЧЕНИЕ (правило 21.11.2026): отгрузка получателю по закупу тоже идёт с sourceOrderId,
  // но своего зеркала у неё НЕТ — у филиала-получателя приходная не появлялась совсем.
  // Такие накладные помечают forceMirror и зеркалятся здесь.
  // ЦЕПОЧКА «ДОЛГ К ГОЛОВНОМУ» (баг 29.11.2026): расходная ГО на заказчика-филиал (Кристалл) несёт и
  // parentDocId (мать — приходная ГО), и sourceOrderId, поэтому зеркало у заказчика не рождалось ни разу
  // (0 из 7 цепочек): товар не приходил на склад Кристалла, долг перед ГО у него не вёлся. Такие накладные
  // помечают forceMirror. От зеркала зеркала защищает noMirror, который ставится на само зеркало.
  if ((input as any).noMirror || ((input as any).parentDocId && !(input as any).forceMirror)) return
  if ((input as any).sourceOrderId && !(input as any).forceMirror) return
  try {
    const [cp] = await docRepo.contragentById(input.contragentId)
    const refOrg = (cp as any)?.orgRefId as string | undefined
    if (!refOrg || refOrg === input.orgId) return
    const refsRepo = await import('../repositories/refs.repo')
    const mwh = await refsRepo.centralWarehouse(refOrg)
    const [back] = await docRepo.contragentByOrgRef(refOrg, input.orgId)   // в книге второй орг — контрагент «наша орг»
    if (!mwh || !back) return
    const mlines = await onlyGoodsLines((input.lines || []).map((l: any) => ({ ...l, sourcePosId: null })))
    if (!mlines.length) return   // в накладной только услуги/прочий доход — зеркалить нечего
    const minput: any = {
      orgId: refOrg, contragentId: back.id, warehouseId: mwh.id, lines: mlines,
      date: input.date, parentDocId: doc.id, noMirror: true,
      // Порядок по времени: сначала отгрузил ЦЕНТРАЛЬНЫЙ склад, потом принял филиал.
      // Время берём от САМОГО документа (не от часов приложения — они могут расходиться
      // с базой) и отнимаем 2 секунды, чтобы отгрузка всегда шла первой.
      comment: `Зеркало ${kind === 'purchase' ? 'прихода' : 'расхода'} ${doc.number}`,
    }
    // ДОЛГ К ГОЛОВНОМУ одной накладной: филиал отгрузил на мост ГО и указал ЗАКАЗЧИКА —
    // у головного приходная-зеркало сразу уходит этому заказчику расходной той же датой
    // (его цены), и долг ложится на него, а не на филиал. Домино идёт дальше само.
    if (kind === 'sale' && (input as any).recipientId) minput.recipientId = (input as any).recipientId
    // Приход у нас → расход у них, и наоборот.
    const mdoc = kind === 'purchase' ? await createSale(minput) : await createPurchase(minput)
    // Порядок по времени: сначала отгрузил ЦЕНТРАЛЬНЫЙ склад, потом принял филиал.
    // Сдвигаем время зеркала прямо в SQL (JS-дата ломала бы часовой пояс).
    if (kind === 'purchase') {
      const { sqlClient } = await import('../lib/db')
      await sqlClient`update documents set created_at = (select created_at from documents where id=${doc.id}) - interval '2 seconds' where id=${mdoc.id}`
    }
  } catch (e) { console.error('mirrorBetweenOrgs', doc.number, e) }
}

// ЦЕПОЧКА НАКЛАДНОЙ (домино): всё, что связано с документом — мать-зеркало и накладная-
// основание (вверх), зеркала филиалов и отгрузка получателю (вниз). Начинаем с любого
// звена: поднимаемся к корню, потом собираем всё дерево. Себя в список не включаем.
async function chainDocs(docId: string) {
  let rootId = docId
  for (let i = 0; i < 10; i++) {                      // защита от кольца
    const [d] = await docRepo.getDoc(rootId); if (!d) break
    const up = (d as any).parentDocId || (d as any).originDocId
    if (!up || up === rootId) break
    rootId = up
  }
  const seen = new Set<string>([rootId])
  const out: Array<{ id: string; number: string }> = []
  if (rootId !== docId) { const [r] = await docRepo.getDoc(rootId); if (r) out.push({ id: r.id, number: r.number }) }
  const walk = async (pid: string) => {
    for (const c of await docRepo.docsBornFrom(pid)) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      if (c.id !== docId) out.push({ id: c.id, number: c.number })
      await walk(c.id)
    }
  }
  await walk(rootId)
  return out
}

// Отменить всю ветку зеркал под накладной: зеркальная приходная другой орг и всё,
// что из неё родилось (её расходная на конечного клиента). Используется при смене
// покупателя: товар к головному не ушёл — цепочка у него должна сторнироваться.
async function cancelMirrorBranch(docId: string, out: string[] = []): Promise<string[]> {
  for (const c of await docRepo.childDocs(docId)) {
    await cancelMirrorBranch(c.id, out)
    if (c.status !== 'cancelled') { try { await cancelDocument(c.id); out.push(c.number) } catch (e) { console.error('cancel branch', c.id, e) } }
  }
  return out
}

// Накладные + ДЕРЕВО карточек: к каждой строке добавляем корень дерева (мать ЗКП) и все id
// ветки. Благодаря этому фильтры и поиск канбана «в курсе» связи: ищешь по ЗКП — находятся
// и приходная закупа, и расходная дочерней продажи ПРД, и наоборот.
async function withCardTree(rows: any[]) {
  const ids = Array.from(new Set(rows.map(r => r.sourceOrderId).filter(Boolean))) as string[]
  if (!ids.length) return rows
  const orderRepo = await import('../repositories/order.repo')
  const trees = await orderRepo.cardTrees(ids)
  return rows.map(r => {
    const t = r.sourceOrderId ? trees[r.sourceOrderId] : null
    if (!t) return r
    // treeRoot показываем, только когда ветка реально из нескольких карточек (ЗКП + ПРД).
    return { ...r, cardTree: t.ids.join(' '), treeRoot: t.ids.length > 1 ? t.root : null }
  })
}

export const listPurchases = async (orgId: string) => withCardTree(await docRepo.listInvoices(orgId, 'purchase'))

// Полный документ для формы накладной: шапка + строки (с именем товара) + контрагент/склад.
export async function getDocument(id: string) {
  const [doc] = await docRepo.getDoc(id)
  if (!doc) return null
  const lines = await docRepo.linesWithProduct(id)
  const [contragent] = doc.contragentId ? await docRepo.contragentById(doc.contragentId) : [null]
  const [warehouse] = doc.warehouseId ? await docRepo.warehouseById(doc.warehouseId) : [null]
  // Заказчик (конечный клиент): из карточки-основания (sourceOrderId → order.contactId).
  // Нужен на приходной-зеркале головного (Нипа-поставщик → для какого заказчика, на кого долг).
  let customer: string | null = null
  if (doc.type === 'sale' && doc.sourceOrderId) {
    const orderRepo = await import('../repositories/order.repo')
    const [ord] = await orderRepo.getOrder(doc.sourceOrderId)
    if (ord?.contactId) { const [c] = await docRepo.contragentById(ord.contactId); customer = c?.name || null }
    // Ручная расходная «в долг головному»: заказчика берём из цепочки у ГО.
    if (!customer) customer = (await docRepo.chainRecipient(id)) || null
  } else if (doc.type === 'purchase') {
    // Приходная: заказчик(и) = клиенты продаж, под которые закуплено (doc_links).
    customer = (await docRepo.linkedSaleCustomers(id)) || null
  }
  // Себестоимость продажи (связанные приходные + непокрытое×price_in) — верная, как в рентабельности.
  const cost = doc.type === 'sale' ? await docRepo.docCost(id) : 0
  // Поставщик расходной: явный (документ) → иначе тот же вывод, что в списке накладных.
  let supplier: string | null = null
  if (doc.type === 'sale') {
    if ((doc as any).supplierId) { const [sp] = await docRepo.contragentById((doc as any).supplierId); supplier = sp?.name || null }
    else supplier = (await docRepo.saleSupplierFallback(id)) || null
  }
  // Дочерние накладные филиалов (дерево parent_doc_id) — для кнопки «Применить всем».
  const children = await docRepo.childDocsWithOrg(id)
  const history = await docRepo.listDocHistory(id)
  const lineCustomers = doc.type === 'purchase' ? await docRepo.lineCustomers(id) : {}
  return { doc, lines, contragent: contragent || null, warehouse: warehouse || null, customer, supplier, cost, children, history, lineCustomers }
}

// Правка накладной: «бумажные» поля шапки + цена/ед./коммент строк (кол-во/склад — отдельно).
// Пересчитывает суммы строк, подытог, скидку (по % или сумме) и итог.
// Пересчитать движения склада документа ПО ЕГО СТРОКАМ: кол-во строки изменилось —
// остаток обязан поехать следом (приход +Σ, расход −Σ по каждому товару). Движений нет
// (сквозная накладная) — update просто не находит строк, ничего не создаём.
async function syncMovements(docId: string) {
  const { sqlClient } = await import('../lib/db')
  const [d] = await sqlClient`select type, org_id, warehouse_id, date::text as date from documents where id=${docId}` as unknown as Array<any>
  if (!d || !d.warehouse_id) return
  // Движений нет — накладная сквозная (товар мимо склада): ничего не создаём.
  const [has] = await sqlClient`select count(*)::int n from stock_movements where document_id=${docId} and kind='move'` as unknown as Array<any>
  if (!has || !has.n) return
  const sign = (d.type === 'sale' || d.type === 'return_out') ? -1 : 1
  const rows = await sqlClient`select product_id, sum(qty)::float q from document_lines where document_id=${docId} and role='main' group by product_id` as unknown as Array<any>
  await sqlClient`delete from stock_movements where document_id=${docId} and kind='move'`
  for (const r of rows) {
    await sqlClient`insert into stock_movements (id, org_id, warehouse_id, product_id, qty, kind, document_id, date)
      values (gen_random_uuid(), ${d.org_id}, ${d.warehouse_id}, ${r.product_id}, ${String(sign * r.q)}, 'move', ${docId}, ${d.date})`
  }
}

// Смена товара в строке рвёт связки себестоимости (FIFO) по старому и новому товару —
// иначе продажа осталась бы «покрыта» партией другого товара. Чистим, непокрытое уйдёт
// в отчётах на закуп товара (price_in).
async function dropStaleLinks(docId: string, productIds: string[]) {
  if (!productIds.length) return
  const { sqlClient } = await import('../lib/db')
  for (const pid of productIds) {
    await sqlClient`delete from doc_links where product_id=${pid} and (sale_doc_id=${docId} or purchase_doc_id=${docId})`
  }
}

// Кол-во строки документа → кол-во позиции карточки-основания (отчёты по order_positions).
async function syncCardPositions(docId: string) {
  const { sqlClient } = await import('../lib/db')
  await sqlClient`update order_positions op set qty = dl.qty, product_id = dl.product_id, price = dl.price,
       name1c = coalesce(dl.name, pr.name), oral = coalesce(dl.name, pr.name), updated_at = now()
     from document_lines dl join products pr on pr.id = dl.product_id
     where dl.source_pos_id = op.id and dl.document_id = ${docId}
       and (op.qty <> dl.qty or op.price <> dl.price or op.product_id is distinct from dl.product_id)`
}

// 🁢 ДОМИНО КОЛИЧЕСТВА. Кол-во — это движение склада, поэтому новое кол-во идёт по ВСЕЙ
// связанной цепочке: зеркальная накладная филиала (parent_doc_id) и отгрузка получателю
// из приходной (origin_doc_id). У каждого звена СВОЯ цена — сумму пересчитываем по ней.
// Если в звене несколько строк одного товара — не угадываем, пропускаем и пишем в ответ.
async function applyQtyToChain(docId: string, qtyByProduct: Map<string, number>, swaps: Array<{ from: string; to: string }>, actor?: { name?: string } | null) {
  const { sqlClient } = await import('../lib/db')
  const moved: string[] = []; const skipped: string[] = []
  for (const ch of await chainDocs(docId)) {
    const [cd] = await sqlClient`select status from documents where id=${ch.id}` as unknown as Array<any>
    if (!cd || cd.status === 'cancelled') continue
    let lines = await sqlClient`select id, product_id, qty::float q, price::float p, name, width_cm::float cm from document_lines where document_id=${ch.id}` as unknown as Array<any>
    let changed = false
    // Сначала замена товара (ошиблись номенклатурой) — потом кол-во уже по новому товару.
    for (const sw of swaps) {
      const same = lines.filter((l: any) => String(l.product_id) === String(sw.from))
      if (same.length !== 1) { if (same.length) skipped.push(ch.number); continue }
      await sqlClient`update document_lines set product_id=${sw.to}, name=null where id=${same[0].id}`
      await dropStaleLinks(ch.id, [sw.from, sw.to])
      changed = true
    }
    if (changed) lines = await sqlClient`select id, product_id, qty::float q, price::float p, name, width_cm::float cm from document_lines where document_id=${ch.id}` as unknown as Array<any>
    for (const [pid, qty] of Array.from(qtyByProduct.entries())) {
      const same = lines.filter((l: any) => String(l.product_id) === String(pid))
      if (!same.length) continue
      if (same.length > 1) { skipped.push(ch.number); continue }
      const l = same[0]
      if (Math.abs(Number(l.q) - qty) < 0.0001) continue
      const amount = lineAmount({ name: l.name, qty, price: Number(l.p), widthCm: l.cm })
      await sqlClient`update document_lines set qty=${String(qty)}, amount=${String(amount)} where id=${l.id}`
      changed = true
    }
    if (!changed) continue
    await syncMovements(ch.id)
    await syncCardPositions(ch.id)
    const [s] = await sqlClient`select coalesce(sum(amount),0)::float s from document_lines where document_id=${ch.id}` as unknown as Array<any>
    const [h] = await sqlClient`select coalesce(discount_sum,0)::float ds from documents where id=${ch.id}` as unknown as Array<any>
    await sqlClient`update documents set total=${String(Math.max(0, Number(s.s) - Number(h?.ds || 0)))}, reviewed=false, updated_at=now() where id=${ch.id}`
    await docRepo.insertDocHistory({ documentId: ch.id, action: 'edit', detail: 'кол-во по цепочке (правка связанной накладной)', userName: actor?.name || 'Система' } as any)
    moved.push(ch.number)
  }
  return { moved, skipped: Array.from(new Set(skipped)) }
}

export async function updateDocument(id: string, patch: any, actor?: { name?: string } | null) {
  // ЗЕРКАЛО ДЕРЖИТСЯ С ОБЕИХ СТОРОН (правило владельца 30.11.2026: «невозможно, чтобы расходная у нас такая, а у
  // заказчика другой приход»). Правка ЗЕРКАЛЬНОЙ приходной (у Кристалла, у головного от Нипы) раньше оставалась только
  // у неё — 13 из 82 пар разошлись. Теперь состав/кол-во/цены/скидка/дата такой приходной уходят в МАТЬ-расходную
  // (там вся домино-логика: склад, FIFO, карточка), а мать сама присылает их обратно в зеркало. Свои поля бумаги
  // зеркала (вх. номер/дата, комментарий, «проверено») остаются на нём.
  if (!patch.__fromMirror) {
    const up = await editViaMother(id, patch, actor)
    if (up) return up
  }
  delete patch.__fromMirror
  // «Было» для журнала правок — снимаем ДО изменений (строки и шапка).
  const before = await docRepo.linesWithProduct(id)
  const [headBefore] = await docRepo.getDoc(id)
  if (Array.isArray(patch.lines)) {
    for (const l of patch.lines) {
      if (!l.id) continue
      const set: any = {}
      // КОЛ-ВО проведённой накладной: разрешено (ошиблись при приёмке). Склад, итог,
      // позиция карточки и вся цепочка пересчитываются ниже — см. applyQtyToChain.
      // ТОВАР строки: ошиблись номенклатурой при приёмке. Склад, связки себестоимости,
      // позиция карточки и цепочка переставляются ниже.
      if (l.productId !== undefined && String(l.productId || '')) set.productId = String(l.productId)
      if (l.name !== undefined) set.name = l.name ? String(l.name) : null
      if (l.qty !== undefined && Number(l.qty) > 0) set.qty = String(Number(l.qty))
      if (l.price !== undefined) set.price = String(Number(l.price) || 0)
      if (l.unit !== undefined) set.unit = l.unit
      if (l.comment !== undefined) set.comment = l.comment
      if (l.block !== undefined) set.block = String(l.block || '')                 // блок (накладная поставщика)
      if (l.sortOrder !== undefined) set.sortOrder = Number(l.sortOrder) || 0       // порядок (перетаскивание)
      if (l.amount !== undefined) set.amount = String(Math.round((Number(l.amount) || 0) * 100) / 100)   // сумма «как в накладной завода»
      if (Object.keys(set).length) await docRepo.updateLine(l.id, set)
    }
  }
  // Пересчёт сумм строк и подытога.
  const lines = await docRepo.linesWithProduct(id)
  let subtotal = 0
  // Сумму НЕ пересчитываем, если её прислали руками (накладная поставщика «в суммах») —
  // иначе итог разъедется с бумагой на копейки.
  const manual = new Map<string, number>((Array.isArray(patch.lines) ? patch.lines : []).filter((l: any) => l.id && l.amount !== undefined).map((l: any) => [String(l.id), Math.round((Number(l.amount) || 0) * 100) / 100]))
  for (const ln of lines) {
    const amount = manual.has(ln.id) ? (manual.get(ln.id) as number)
      : lineAmount({ name: (ln as any).name, qty: ln.qty, price: ln.price, widthCm: (ln as any).widthCm })
    if (String(amount) !== String(ln.amount)) await docRepo.updateLine(ln.id, { amount: String(amount) })
    subtotal += amount
  }
  // Кол-во изменилось → движения склада, позиции карточки и ЦЕПОЧКА (зеркало филиала,
  // отгрузка получателю) едут следом. Правило домино: одно кол-во валит все костяшки.
  const qtyChanged = new Map<string, number>()
  const swaps: Array<{ from: string; to: string }> = []
  // Цена строки изменилась — карточку-основание тоже нужно обновить (чек показывал старую).
  const priceChanged = (() => {
    const wasP = new Map(before.map(l => [l.id, Number(l.price)]))
    return lines.some(l => Math.abs(Number(l.price) - Number(wasP.get(l.id) ?? l.price)) > 0.0000005)
  })()
  {
    // Смена товара в строке: собираем пары «было → стало» (для склада, связок и цепочки).
    const wasP = new Map(before.map(l => [l.id, String((l as any).productId || '')]))
    for (const ln of lines) {
      const from = wasP.get(ln.id) || ''; const to = String((ln as any).productId || '')
      if (from && to && from !== to) swaps.push({ from, to })
    }
  }
  {
    const wasQ = new Map(before.map(l => [l.id, Number(l.qty)]))
    const prodChanged = new Set<string>()
    for (const ln of lines) if (Math.abs(Number(ln.qty) - Number(wasQ.get(ln.id) ?? ln.qty)) > 0.0001) prodChanged.add(String((ln as any).productId))
    for (const p of Array.from(prodChanged)) {
      const sum = lines.filter(l => String((l as any).productId) === p).reduce((s, l) => s + Number(l.qty), 0)
      qtyChanged.set(p, sum)
    }
    if (swaps.length) {
      await dropStaleLinks(id, Array.from(new Set(swaps.flatMap(s => [s.from, s.to]))))
      for (const sw of swaps) { const sum = lines.filter(l => String((l as any).productId) === sw.to).reduce((s, l) => s + Number(l.qty), 0); qtyChanged.set(sw.to, sum) }
    }
    if (prodChanged.size || swaps.length) {
      await syncMovements(id)
      await syncCardPositions(id)
    } else if (priceChanged) await syncCardPositions(id)   // только цена — склад не трогаем
  }

  // Шапка.
  const head: any = {}
  if (patch.number !== undefined && String(patch.number).trim()) head.number = String(patch.number).trim()
  if (patch.date !== undefined && patch.date) head.date = patch.date
  if (patch.inNumber !== undefined) head.inNumber = patch.inNumber || null
  if (patch.inDate !== undefined) head.inDate = patch.inDate || null
  if (patch.operation !== undefined) head.operation = patch.operation
  // Контрагент накладной (покупатель у расходной, поставщик у приходной) — правка ошибки
  // выбора. Долг идёт за контрагентом документа, поэтому смена переносит и долг.
  // Смена покупателя расходной: если раньше стоял МОСТ на нашу другую орг (продавали
  // головному), а теперь обычный клиент — значит товар к головному не поехал. Его цепочку
  // (зеркальная приходная + её расходная клиенту) сторнируем, иначе у него висит чужой долг.
  let rolledBack: string[] = []
  let mirrorTo: string | null = null
  if (patch.contragentId && headBefore?.type === 'sale' && String(patch.contragentId) !== String(headBefore.contragentId || '')) {
    const [wasCg] = await docRepo.contragentById(headBefore.contragentId as string)
    const [nowCg] = await docRepo.contragentById(String(patch.contragentId))
    const wasOrg = ((wasCg as any)?.orgRefId as string | null) || null
    const nowOrg = ((nowCg as any)?.orgRefId as string | null) || null
    if (wasOrg && !nowOrg) rolledBack = await cancelMirrorBranch(id)
    // ПЕРЕАДРЕСАЦИЯ ИЗ ПРИХОДНОЙ («Заказчик → изменить», 15.12.2026): зеркала ведём в обе стороны — был один филиал,
    // стал другой → приходная прежнего сторнируется; новый покупатель — наш филиал → у него появляется приходная.
    if (patch.__remirror) {
      if (wasOrg && nowOrg && wasOrg !== nowOrg) rolledBack = await cancelMirrorBranch(id)
      if (nowOrg && nowOrg !== wasOrg && nowOrg !== String(headBefore.orgId)) mirrorTo = nowOrg
    }
  }
  // ТО ЖЕ В ДРУГУЮ СТОРОНУ — смена ПОСТАВЩИКА приходной (правило 29.11.2026): стоял мост на нашу орг (будто купили
  // у филиала), а на деле поставщик внешний — значит филиал нам ничего не отгружал. Его зеркальную расходную сторнируем
  // (только зеркало в ЕГО книге; продажу получателю из этой же приходной не трогаем — товар ему действительно ушёл).
  if (patch.contragentId && headBefore?.type === 'purchase' && String(patch.contragentId) !== String(headBefore.contragentId || '')) {
    const [wasCg] = await docRepo.contragentById(headBefore.contragentId as string)
    const [nowCg] = await docRepo.contragentById(String(patch.contragentId))
    const wasOrg = (wasCg as any)?.orgRefId as string | undefined
    if (wasOrg && wasOrg !== (nowCg as any)?.orgRefId) {
      for (const c of await docRepo.childDocs(id)) {
        if (String(c.orgId) !== String(wasOrg) || c.type !== 'sale') continue
        await docRepo.cancelDocument(c.id); rolledBack.push(c.number)
      }
    }
  }
  if (patch.contragentId) head.contragentId = String(patch.contragentId)
  // Поставщик расходной (у кого взят товар). Пусто → очищаем, снова выводится из связей.
  if (patch.supplierId !== undefined) head.supplierId = patch.supplierId ? String(patch.supplierId) : null
  if (patch.reviewed !== undefined) head.reviewed = !!patch.reviewed
  else if (qtyChanged.size || swaps.length) head.reviewed = false   // кол-во/товар поехали — накладную надо перепроверить
  if (patch.comment !== undefined) head.comment = patch.comment
  if (patch.paidSum !== undefined) head.paidSum = String(Number(patch.paidSum) || 0)
  // Скидка: приоритет у процента (считаем сумму), иначе берём сумму (считаем процент).
  let discountSum = Number((await docRepo.getDoc(id))[0]?.discountSum || 0)
  if (patch.discountPct !== undefined) {
    const pct = Number(patch.discountPct) || 0
    discountSum = Math.round(subtotal * pct) / 100
    head.discountPct = String(pct); head.discountSum = String(discountSum)
  } else if (patch.discountSum !== undefined) {
    discountSum = Number(patch.discountSum) || 0
    head.discountSum = String(discountSum)
    head.discountPct = subtotal > 0 ? String(Math.round(discountSum / subtotal * 10000) / 100) : '0'
  }
  head.total = String(Math.max(0, subtotal - discountSum))
  await docRepo.updateDoc(id, head)
  if (mirrorTo && headBefore) {
    const ml = (await docRepo.linesWithProduct(id)).filter(l => l.role === 'main')
    await mirrorBetweenOrgs({
      orgId: headBefore.orgId, contragentId: String(patch.contragentId), warehouseId: headBefore.warehouseId,
      date: head.date || String(headBefore.date).slice(0, 10), forceMirror: true,
      lines: ml.map(l => ({ productId: l.productId, name: (l as any).name, qty: Number(l.qty), unit: l.unit || 'шт', price: Number(l.price) || 0, amount: Number(l.amount) || 0, widthCm: l.widthCm != null ? Number(l.widthCm) : undefined })),
    }, { id, number: head.number || headBefore.number }, 'sale')
  }
  // ДОМИНО ДАТЫ: день накладной тянет за собой её движения склада И зеркальные накладные
  // филиалов. Головной перенёс документ задним числом — филиал должен приходовать тем же
  // днём, иначе остатки и отчёты двух орг разъедутся по дням.
  // __noChain: часть строки увели другому заказчику («Заказчик → изменить» в приходной) — количество меняется только
  // в ЭТОЙ расходной (и её зеркале у филиала, оно едет ниже), а приходная-основание остаётся как была.
  const qtyMoved = ((qtyChanged.size || swaps.length) && !patch.__noChain) ? await applyQtyToChain(id, qtyChanged, swaps, actor) : { moved: [] as string[], skipped: [] as string[] }
  const dateMoved: string[] = []
  if (head.date && headBefore && String(head.date) !== String(headBefore.date).slice(0, 10)) {
    await docRepo.setMovementsDate(id, head.date)
    const was = String(headBefore.date).slice(0, 10)
    for (const ch of await chainDocs(id)) {
      await docRepo.updateDoc(ch.id, { date: head.date } as any)
      await docRepo.setMovementsDate(ch.id, head.date)
      await docRepo.insertDocHistory({ documentId: ch.id, action: 'edit', detail: `дата по цепочке: ${was} → ${head.date}`, userName: actor?.name || 'Система' } as any)
      dateMoved.push(ch.number)
    }
  }
  // Журнал: что реально изменилось (кол-во/цена строк и ключевые поля шапки).
  const after = await docRepo.linesWithProduct(id)
  const changes: string[] = []
  const was = new Map(before.map(l => [l.id, l]))
  for (const l of after) {
    const b = was.get(l.id); if (!b) { changes.push(`+ ${(l as any).name}`); continue }
    if (String((b as any).productId || '') !== String((l as any).productId || '')) changes.push(`товар: ${(b as any).name} → ${(l as any).name}`)
    if (String(b.qty) !== String(l.qty)) changes.push(`${(l as any).name}: кол-во ${Number(b.qty)} → ${Number(l.qty)}`)
    if (String(b.price) !== String(l.price)) changes.push(`${(l as any).name}: цена ${Number(b.price)} → ${Number(l.price)}`)
  }
  for (const b of before) if (!after.some(l => l.id === b.id)) changes.push(`− ${(b as any).name}`)
  if (headBefore) {
    if (patch.contragentId && patch.contragentId !== headBefore.contragentId) changes.push('сменён контрагент')
    if (patch.supplierId !== undefined && (patch.supplierId || null) !== ((headBefore as any).supplierId || null)) changes.push('сменён поставщик')
    if (head.number && head.number !== headBefore.number) changes.push(`номер ${headBefore.number} → ${head.number}`)
    if (String(headBefore.total) !== head.total) changes.push(`итог ${Number(headBefore.total)} → ${Number(head.total)}`)
    if (head.date && String(head.date) !== String(headBefore.date).slice(0, 10)) changes.push(`дата ${String(headBefore.date).slice(0, 10)} → ${head.date}`)
  }
  if (dateMoved.length) changes.push(`дата перенесена и у филиалов: ${dateMoved.join(', ')}`)
  if (qtyMoved.moved.length) changes.push(`кол-во по цепочке: ${qtyMoved.moved.join(', ')}`)
  if (qtyMoved.skipped.length) changes.push(`кол-во НЕ применено (несколько строк одного товара): ${qtyMoved.skipped.join(', ')}`)
  if (rolledBack.length) changes.push(`откат цепочки головного: ${rolledBack.join(', ')}`)
  if (changes.length) await docRepo.insertDocHistory({ documentId: id, action: 'edit', detail: changes.join(' · '), userName: actor?.name || 'Система' } as any)
  // ЖЁСТКОЕ ПРАВИЛО: расходная = приходная получателя (состав, кол-во, цены, суммы, скидка, день). Любая правка
  // расходной сама доезжает до зеркальной приходной — без кнопки «Применить всем».
  let mirrorSynced = 0; let mirrorWarnings: any[] = []
  if (changes.length || head.date) {
    try { const { applyToChildren } = await import('./docSync.service'); const r: any = await applyToChildren(id, actor as any, true); mirrorSynced = r.synced || 0; mirrorWarnings = r.warnings || [] } catch (e) { console.error('applyToChildren auto', id, e) }
  }
  // Цены приходной исправили — запоминаем их за поставщиком (кроме зеркал между нашими орг).
  if (Array.isArray(patch.lines) && patch.lines.some((l: any) => l.price !== undefined || l.amount !== undefined)) { try { const { rememberFromDocument } = await import('./supplierPrice.service'); await rememberFromDocument(id) } catch { /* не критично */ } }
  return { ok: true, mirrorSynced, mirrorWarnings, subtotal, discountSum, total: subtotal - discountSum, rolledBack, dateMoved, qtyMoved: qtyMoved.moved, qtySkipped: qtyMoved.skipped }
}

// Правка зеркальной приходной → правка её матери-расходной (в другой орг). Строки сопоставляются по товару;
// если товар в матери встречается не один раз или отсутствует — не угадываем, правим как раньше (только зеркало)
// и возвращаем null. Возвращает ответ правки матери (+ пометку), когда всё ушло через неё.
async function editViaMother(id: string, patch: any, actor?: { name?: string } | null) {
  const [child] = await docRepo.getDoc(id)
  if (!child || child.type !== 'purchase' || !child.parentDocId || child.status === 'cancelled') return null
  const [mother] = await docRepo.getDoc(child.parentDocId)
  if (!mother || mother.type !== 'sale' || mother.status === 'cancelled' || String(mother.orgId) === String(child.orgId)) return null
  const touchesBody = Array.isArray(patch.lines) || patch.date !== undefined || patch.discountSum !== undefined || patch.discountPct !== undefined
  if (!touchesBody) return null
  const own: any = {}   // поля бумаги самого зеркала
  for (const k of ['number', 'inNumber', 'inDate', 'comment', 'operation', 'reviewed', 'paidSum']) if (patch[k] !== undefined) own[k] = patch[k]
  const mPatch: any = {}
  if (patch.date !== undefined) mPatch.date = patch.date
  if (patch.discountSum !== undefined) mPatch.discountSum = patch.discountSum
  if (patch.discountPct !== undefined) mPatch.discountPct = patch.discountPct
  if (Array.isArray(patch.lines)) {
    const cl = await docRepo.linesWithProduct(id), ml = await docRepo.linesWithProduct(mother.id)
    const byId = new Map(cl.map((l: any) => [String(l.id), l]))
    const mByProd = new Map<string, any[]>()
    for (const l of ml as any[]) { const k = String(l.productId || ''); mByProd.set(k, [...(mByProd.get(k) || []), l]) }
    const lines: any[] = []
    for (const pl of patch.lines) {
      const c: any = byId.get(String(pl.id)); if (!c) continue
      if (pl.productId && String(pl.productId) !== String(c.productId)) return null          // смена товара в зеркале — не угадываем
      const m = mByProd.get(String(c.productId || '')) || []
      if (m.length !== 1) return null
      const same = Number(pl.qty ?? c.qty) === Number(c.qty) && Number(pl.price ?? c.price) === Number(c.price) && (pl.amount === undefined || Math.abs(Number(pl.amount) - Number(c.amount)) < 0.005)
      if (same) continue
      lines.push({ id: m[0].id, qty: pl.qty ?? c.qty, price: pl.price ?? c.price, ...(pl.amount !== undefined ? { amount: pl.amount } : {}) })
    }
    if (lines.length) mPatch.lines = lines
  }
  if (!Object.keys(mPatch).length) return null
  const r: any = await updateDocument(mother.id, mPatch, actor)
  if (Object.keys(own).length) await updateDocument(id, { ...own, __fromMirror: true }, actor)
  await docRepo.insertDocHistory({ documentId: id, action: 'edit', detail: `Правка ушла в расходную ${mother.number} (зеркало держится с обеих сторон)`, userName: actor?.name || 'Система' } as any)
  return { ...r, viaMother: mother.number }
}

// Создать расходную накладную (продажа): проводка = документ + строки +
// РАСХОД склада (stock_movement −). Долг заказчика считается из документов и оплат.
export async function createSale(input: CreateSaleInput & { number?: string }) {
  const docId = randomUUID()
  const date = input.date || today()
  // Номер расходной: порядковый за день + дата (01-080826), как у приходной.
  // Отдельный счётчик от приходных. Дата = день отгрузки/доставки. Карточка (ПР-…) — основание.
  const seq = (await docRepo.countByTypeAndDate(input.orgId, 'sale', date)) + 1
  // Номер накладной = порядковый + номер карточки-основания (чтобы не терять связь с карточкой).
  const srcCard = (input as any).sourceOrderId
  const autoNumber = srcCard ? `${String(seq).padStart(2, '0')}-${srcCard}` : invoiceNumber(seq, date)

  let total = 0
  const lines = input.lines.map((l: any) => {
    // Сумма строки: вписанная руками (накладная поставщика «в суммах») или кол-во×цена.
    const amount = l.amount != null && Number(l.amount) >= 0 ? Math.round(Number(l.amount) * 100) / 100
      : lineAmount({ name: l.name, qty: l.qty, price: l.price, widthCm: l.widthCm })  // изделие: кол-во×см×цена
    total += amount
    return {
      id: randomUUID(), documentId: docId, productId: l.productId, role: 'main',
      sourcePosId: l.sourcePosId || null,
      qty: String(l.qty), unit: l.unit || 'шт', price: String(l.price), amount: String(amount),
      widthCm: l.widthCm != null ? String(l.widthCm) : null,
      // Имя как в накладной: собранный по цвету/размеру товар («Нар. угол (пр) дерево»),
      // тогда как карточка товара — базовая безцветная. Пусто → покажем имя товара.
      name: l.name || null,
      comment: l.comment || '', block: l.block || '',   // коммент строки и блок (накладная поставщика)
    }
  })

  // Списание со склада: −qty по каждой строке. Сквозная (noStock) — склад НЕ трогаем.
  const moves = input.lines.filter((l: any) => !((input as any).noStock || l.transit)).map((l: any) => ({
    id: randomUUID(), orgId: input.orgId, warehouseId: input.warehouseId,
    productId: l.productId, qty: String(-l.qty), documentId: docId, date,
  }))

  // FIFO: связываем продажу с партиями закупа (для себестоимости/маржи и цепочки).
  const links: { id: string; purchaseDocId: string; saleDocId: string; productId: string; qty: string }[] = []
  // lotFirst — приходные СВОЕГО закупа (прямой заказ ЗКП → ПРД, автозакуп ЗП → ПР): продажа под закуп берёт
  // именно его партию (правило владельца 01.12.2026), в документ это поле не пишется.
  const chainIds = [(input as any).parentDocId, (input as any).originDocId, ...(((input as any).lotFirst as string[]) || [])].filter(Boolean).map(String)
  for (const l of input.lines) {
    // Сквозная строка (drop-ship) к складу не относится: товар шёл мимо нас, себестоимость —
    // это закуп у поставщика в самой строке, а не партия нашего прихода. Иначе такая продажа
    // «съедала» чужую партию закупа и портила привязку себестоимости по складу.
    if ((input as any).noStock || (l as any).transit) continue
    let need = l.qty
    // ЦЕПОЧКА БЕРЁТ ТОВАР ИЗ СВОЕЙ ПРИХОДНОЙ (правило владельца 23.11.2026). Расходная, рождённая из приходной
    // (parentDocId — цепочка «филиал → головной → покупатель», originDocId — отгрузка получателю), продаёт именно
    // ТОТ товар, поэтому сначала списываем её партию, и только остаток — по общему FIFO. Раньше брали самую
    // старую партию склада, и в поставщиках расходной всплывал чужой (завод вместо филиала), а себестоимость
    // считалась по чужой цене.
    const lots0 = await docRepo.purchaseLots(input.orgId, l.productId)   // старые первыми
    const lots = chainIds.length ? [...lots0.filter(x => chainIds.includes(String(x.purchase_doc_id))), ...lots0.filter(x => !chainIds.includes(String(x.purchase_doc_id)))] : lots0
    for (const lot of lots) {
      if (need <= 0.0001) break
      const remaining = lot.line_qty - lot.linked_qty
      if (remaining <= 0.0001) continue
      const take = Math.min(remaining, need)
      links.push({ id: randomUUID(), purchaseDocId: lot.purchase_doc_id, saleDocId: docId, productId: l.productId, qty: String(take) })
      need -= take
    }
    // если need>0 — продали больше, чем закуплено; остаток без связи (в отчёте — по priceIn).
  }

  // Скидка по чеку (касса): итог = Σпозиций − скидка. % — инфо, сумма (discountSum) — источник истины.
  const discPctS = Number((input as any).discountPct) || 0
  const disc = Math.max(0, Math.min(discPctS > 0 ? Math.round(total * discPctS) / 100 : (Number((input as any).discountSum) || 0), total))
  const netTotal = total - disc
  const doc = {
    id: docId, orgId: input.orgId, type: 'sale', operation: 'shipment',
    number: input.number || autoNumber,                    // авто: 01-080826 (порядковый-дата), редактируется в форме
    sourceOrderId: (input as any).sourceOrderId || null,   // id карточки-основания (ПР-…), чтобы связь не терялась
    rootCardId: await rootCardFor(input),                  // материнский номер цепочки (справочно)
    parentDocId: (input as any).parentDocId || null,
    originDocId: (input as any).originDocId || null,   // накладная-основание (приход → отгрузка получателю)       // мать-накладная (зеркало филиала ← наша расходная)
    contragentId: input.contragentId, warehouseId: input.warehouseId,
    date, status: 'posted', total: String(netTotal),
    discountSum: String(disc), discountPct: String(disc > 0 && total > 0 ? Math.round(disc / total * 10000) / 100 : 0),
    comment: input.comment || '', projectId: (input as any).projectId || null, transit: (input as any).noStock || (input as any).transit || false,
    ...((input as any).operation ? { operation: (input as any).operation } : {}),
    ...((input as any).paidSum != null ? { paidSum: String(Number((input as any).paidSum) || 0) } : {}),
    ...((input as any).createdAt ? { createdAt: (input as any).createdAt } : {}),
  }

  await docRepo.insertDocumentPosting(doc, lines, moves, links)
  await mirrorBetweenOrgs(input, { id: docId, number: doc.number }, 'sale')
  return { id: docId, number: doc.number, total: netTotal }
}

export const listSales = async (orgId: string) => withCardTree(await docRepo.listInvoices(orgId, 'sale'))

// Удалить ОШИБОЧНУЮ позицию из проведённой накладной: убрать строку + вернуть движение склада
// (пересчитать остаток по товару) + удалить позицию карточки (для сверки отчётов) + пересчитать итог.
export async function deleteDocumentLine(docId: string, lineId: string, _actor?: any) {
  const { sqlClient } = await import('../lib/db')
  const [doc] = await sqlClient`select id, type, status, coalesce(discount_sum,0)::float ds from documents where id=${docId}` as unknown as Array<any>
  if (!doc) return { ok: false as const, error: 'Документ не найден' }
  if (doc.status === 'cancelled') return { ok: false as const, error: 'Документ отменён' }
  const lines = await sqlClient`select id, product_id, qty::float, amount::float, source_pos_id from document_lines where document_id=${docId}` as unknown as Array<any>
  if (lines.length <= 1) return { ok: false as const, error: 'Нельзя удалить последнюю позицию — отмените накладную («Вернуть»)' }
  const line = lines.find((l: any) => l.id === lineId)
  if (!line) return { ok: false as const, error: 'Позиция не найдена' }
  await sqlClient`delete from document_lines where id=${lineId}`
  // Движение склада по этому товару: пересчитать на остаток (если товар ещё в других строках) или удалить.
  const sign = (doc.type === 'sale' || doc.type === 'return_out') ? -1 : 1
  const remainQty = lines.filter((l: any) => l.id !== lineId && l.product_id === line.product_id).reduce((s: number, l: any) => s + Number(l.qty), 0)
  if (remainQty > 0) await sqlClient`update stock_movements set qty=${String(sign * remainQty)} where document_id=${docId} and product_id=${line.product_id}`
  else await sqlClient`delete from stock_movements where document_id=${docId} and product_id=${line.product_id}`
  // Позиция карточки-основания (чтобы отчёты по order_positions не задваивали удалённое).
  if (line.source_pos_id) await sqlClient`delete from order_positions where id=${line.source_pos_id}`
  // Пересчитать итог документа (− скидка).
  const newSubtotal = lines.filter((l: any) => l.id !== lineId).reduce((s: number, l: any) => s + Number(l.amount), 0)
  const newTotal = Math.max(0, newSubtotal - (Number(doc.ds) || 0))
  await sqlClient`update documents set total=${String(newTotal)}, reviewed=false, updated_at=now() where id=${docId}`
  return { ok: true as const, total: newTotal }
}

// Возврат: return_in = от покупателя (+склад, −долг заказчика);
// return_out = поставщику (−склад, −наш долг). Проводка = документ + строки + движение.
export async function createReturn(input: CreateSaleInput & { sourceOrderId?: string; sourceDocId?: string }, kind: 'return_in' | 'return_out') {
  const count = await docRepo.countByType(input.orgId, kind)
  const docId = randomUUID()
  const date = input.date || today()
  const sign = kind === 'return_in' ? 1 : -1   // товар возвращается на склад (+) или уходит (−)

  // Откуда возврат: если пришёл id исходной накладной — берём её карточку-основание
  // (или её номер), чтобы номер возврата ССЫЛАЛСЯ на источник и путь не терялся.
  let srcCard = input.sourceOrderId || ''
  if (!srcCard && input.sourceDocId) {
    const [src] = await docRepo.getDoc(input.sourceDocId)
    if (src) srcCard = src.sourceOrderId || src.number
  }
  // Номер возврата = <ВП|ВС>-<порядковый>-<номер карточки/накладной-источника>.
  const prefix = kind === 'return_in' ? 'ВП' : 'ВС'
  const { sqlClient: sqlNum } = await import('../lib/db')
  let number = docNumber(kind, count, date)   // номер — днём документа (возврат задним числом носит свой день)
  if (srcCard) {
    // порядковый возврат ПО ЭТОЙ карточке; при совпадении номера (параллельные возвраты) берём следующий
    const cnt = Number((await sqlNum`select count(*)::int c from documents where org_id=${input.orgId} and type=${kind} and source_order_id=${srcCard}` as unknown as Array<any>)[0]?.c) || 0
    for (let i = cnt + 1; i < cnt + 50; i++) {
      number = `${prefix}-${String(i).padStart(2, '0')}-${srcCard}`
      const ex = await sqlNum`select 1 from documents where org_id=${input.orgId} and number=${number} limit 1` as unknown as Array<any>
      if (!ex.length) break
    }
  }

  let total = 0
  const lines = input.lines.map((l: any) => {
    const amount = lineAmount({ name: l.name, qty: l.qty, price: l.price, widthCm: l.widthCm })
    total += amount
    return { id: randomUUID(), documentId: docId, productId: l.productId, role: 'main', sourcePosId: l.sourcePosId || null, qty: String(l.qty), unit: l.unit || 'шт', price: String(l.price), amount: String(amount), widthCm: l.widthCm != null ? String(l.widthCm) : null }
  })
  const moves = input.lines.map(l => ({
    id: randomUUID(), orgId: input.orgId, warehouseId: input.warehouseId,
    productId: l.productId, qty: String(sign * l.qty), documentId: docId, date,
  }))
  const doc = {
    id: docId, orgId: input.orgId, type: kind, number,
    sourceOrderId: srcCard || null,   // связь возврата с исходной карточкой/накладной (для «Связок»)
    rootCardId: await rootCardFor({ ...input, sourceOrderId: srcCard }),   // материнский номер цепочки
    contragentId: input.contragentId, warehouseId: input.warehouseId,
    date, status: 'posted', total: String(total), comment: input.comment || '', projectId: (input as any).projectId || null,
  }
  await docRepo.insertDocumentPosting(doc, lines, moves)
  // Уведомить кабинет контрагента (поставщик/клиент), если он есть, + админов.
  try {
    const dir = kind === 'return_out' ? 'поставщику' : 'от клиента'
    const text = `↩ Возврат ${doc.number} (${dir}) на ${fmtSum(total)} ₸`
    const { db } = await import('../lib/db')
    const { users } = await import('../db/schema')
    const { eq } = await import('drizzle-orm')
    const cab = input.contragentId ? await db.select({ id: users.id }).from(users).where(eq(users.contragentId, input.contragentId)) : []
    const { notify } = await import('./notification.service')
    if (cab.length) await notify(cab.map((u: any) => u.id), text)
    const { notifyAdmins } = await import('./notifyHelpers')
    await notifyAdmins(input.orgId, text)
  } catch { /* уведомления не критичны */ }
  return { id: docId, number: doc.number, total }
}
const fmtSum = (n: number) => new Intl.NumberFormat('ru-RU').format(Math.round(n))

export const listReturns = async (orgId: string) => withCardTree(await docRepo.listInvoices(orgId, ['return_in', 'return_out']))

// Кабинет контрагента: его накладные, разбитые по разделам Покупки / Продажа / Возврат.
// Покупки  = он купил у нас (расходные, type=sale).
// Продажа  = он поставил нам (приходные, type=purchase).
// Возврат  = возвраты с ним (return_in — от него нам / return_out — мы ему).
export async function listDocsForContragent(orgId: string, contragentId: string) {
  const all = await docRepo.listInvoicesForContragent(orgId, contragentId, ['sale', 'purchase', 'return_in', 'return_out'])
  return {
    purchases: all.filter(d => d.type === 'sale'),            // его покупки у нас
    sales: all.filter(d => d.type === 'purchase'),            // его продажи нам
    returns: all.filter(d => d.type === 'return_in' || d.type === 'return_out'),
  }
}

// Контрагент принимает документ/возврат в своём кабинете. Проверяем принадлежность.
export async function acceptDocByContragent(docId: string, contragentId: string, actorName: string) {
  const [doc] = await docRepo.getDoc(docId)
  if (!doc) return { ok: false, error: 'Документ не найден' }
  if (doc.contragentId !== contragentId) return { ok: false, error: 'Это не ваш документ' }
  if (doc.contragentAccepted) return { ok: true, already: true }
  await docRepo.updateDoc(docId, { contragentAccepted: true } as any)
  try {
    const kindLabel = doc.type === 'return_in' || doc.type === 'return_out' ? 'возврат' : 'накладную'
    const { notifyAdmins } = await import('./notifyHelpers')
    await notifyAdmins(doc.orgId, `✓ ${actorName} принял ${kindLabel} ${doc.number}`)
  } catch { /* уведомление не критично */ }
  return { ok: true, number: doc.number }
}

// Производство: сырьё (input) списывается со склада, готовый товар (output)
// приходуется. Готовый товар — размерное ценообразование: (см×см)/10000=м² × ставка × кол-во.
// ЖЁСТКИЙ ЗАПРЕТ: изделие без цвета на склад не выпускается. Голое «Изделие» — это схема
// (umbrella), а не складская единица. Строку с umbrella переводим на товар
// «Изделие {РАЛ} {см} см» (lib/itemName); нет цвета или см — отказ с понятным текстом.
async function resolveIzdelieOutputs(outputs: CreateProductionInput['outputs']) {
  const { isIzdelie } = await import('../lib/lineAmount')
  const { itemName } = await import('../lib/itemName')
  const { extractRal } = await import('../lib/ral')
  const { ensureProduct } = await import('./producer.service')
  const { db } = await import('../lib/db')
  const { products } = await import('../db/schema')
  const { inArray } = await import('drizzle-orm')

  const ids = Array.from(new Set(outputs.map(o => o.productId)))
  const rows = ids.length ? await db.select().from(products).where(inArray(products.id, ids)) : []
  const nameById = new Map(rows.map(p => [p.id, p.name]))

  const out = []
  for (const o of outputs) {
    const base = nameById.get(o.productId) || ''
    // товар уже конкретный (цвет в имени) или это не изделие — ничего не меняем
    if (isIzdelie(base) && extractRal(base)) {
      // цвет в имени товара есть — см обязаны быть в имени («… 19 см») либо в строке
      const bad = izdelieError(base, o.widthCm); if (bad) throw new Error(bad)
    }
    if (!isIzdelie(base) || extractRal(base)) { out.push(o); continue }
    const ral = (o as any).ral || extractRal((o as any).comment || '')
    const cm = Number(o.widthCm) || 0
    if (!ral || !(cm > 0)) throw new Error('Изделие без цвета нельзя выпустить на склад: укажите цвет (РАЛ) и размер в см')
    const name = itemName({ name: 'Изделие', color: ral, cm })
    out.push({ ...o, productId: await ensureProduct(name), comment: name })
  }
  return out
}

export async function createProduction(input: CreateProductionInput) {
  input = { ...input, outputs: await resolveIzdelieOutputs(input.outputs) }
  const count = await docRepo.countByType(input.orgId, 'production')
  const docId = randomUUID()
  const date = input.date || today()
  const lines: any[] = []
  const moves: any[] = []

  // Сырьё → role input, списание склада (−)
  for (const l of input.inputs) {
    lines.push({ id: randomUUID(), documentId: docId, productId: l.productId, role: 'input', qty: String(l.qty), price: String(l.price), amount: String(l.qty * l.price) })
    moves.push({ id: randomUUID(), orgId: input.orgId, warehouseId: input.warehouseId, productId: l.productId, qty: String(-l.qty), documentId: docId, date })
  }
  // Готовый товар → role output, приход склада (+), размерное ценообразование
  let total = 0
  for (const l of input.outputs) {
    const area = (l.lengthCm && l.widthCm) ? (l.lengthCm * l.widthCm) / 10000 : null
    const amount = (area != null && l.rate) ? area * l.rate * l.qty : l.qty * (l.price || 0)
    total += amount
    lines.push({
      id: randomUUID(), documentId: docId, productId: l.productId, role: 'output',
      qty: String(l.qty), price: String(l.qty > 0 ? amount / l.qty : 0), amount: String(amount),
      lengthCm: l.lengthCm != null ? String(l.lengthCm) : null,
      widthCm: l.widthCm != null ? String(l.widthCm) : null,
      areaM2: area != null ? String(area) : null,
      rate: l.rate != null ? String(l.rate) : null,
      comment: l.comment != null ? String(l.comment) : null,   // полное имя изделия (с цветом) для списков
    })
    moves.push({ id: randomUUID(), orgId: input.orgId, warehouseId: input.warehouseId, productId: l.productId, qty: String(l.qty), documentId: docId, date })
  }

  const doc = {
    id: docId, orgId: input.orgId, type: 'production', number: docNumber('production', count),
    warehouseId: input.warehouseId, date, status: 'posted', total: String(total), comment: input.comment || '',
  }
  await docRepo.insertDocumentPosting(doc, lines, moves)
  return { id: docId, number: doc.number, total }
}

export async function listProduction(orgId: string) {
  const docs = await docRepo.listByType(orgId, 'production')
  const names = await docRepo.outputNames(docs.map(d => d.id))
  return docs.map(d => ({ ...d, items: names[d.id] || '' }))
}

// Перемещение товара между складами (головной → филиал-производитель и т.п.).
// Один документ-перемещение (в книге склада-источника) + движения: −со склада-источника,
// +на склад-получатель. Склады могут быть в разных орг (меж-орг перенос листов).
export async function createTransfer(input: import('../dto/transfer.dto').CreateTransferInput) {
  const [fromWh] = await docRepo.warehouseById(input.fromWarehouseId)
  const [toWh] = await docRepo.warehouseById(input.toWarehouseId)
  if (!fromWh || !toWh) return { ok: false as const, error: 'Склад не найден' }
  if (fromWh.id === toWh.id) return { ok: false as const, error: 'Склад-источник и получатель совпадают' }
  const fromOrg = (fromWh as any).orgId, toOrg = (toWh as any).orgId
  const docId = randomUUID()
  const date = input.date || today()
  const count = await docRepo.countByType(fromOrg, 'transfer')
  let total = 0
  const lines: any[] = [], moves: any[] = []
  for (const l of input.lines) {
    const amount = l.qty * (l.price || 0); total += amount
    lines.push({ id: randomUUID(), documentId: docId, productId: l.productId, role: 'main', qty: String(l.qty), unit: l.unit || 'шт', price: String(l.price || 0), amount: String(amount) })
    moves.push({ id: randomUUID(), orgId: fromOrg, warehouseId: input.fromWarehouseId, productId: l.productId, qty: String(-l.qty), documentId: docId, date })   // − источник
    moves.push({ id: randomUUID(), orgId: toOrg, warehouseId: input.toWarehouseId, productId: l.productId, qty: String(l.qty), documentId: docId, date })          // + получатель
  }
  const doc = {
    id: docId, orgId: fromOrg, type: 'transfer', number: docNumber('transfer', count),
    warehouseId: input.fromWarehouseId, date, status: 'posted', total: String(total),
    comment: input.comment || `Перемещение на «${(toWh as any).name}»`,
  }
  await docRepo.insertDocumentPosting(doc, lines, moves)
  return { ok: true as const, id: docId, number: doc.number, total }
}
export const listTransfers = (orgId: string) => docRepo.listByType(orgId, 'transfer')

// Сторно (отмена/удаление) документа — откатывает склад и связи, статус cancelled.
export async function cancelDocument(docId: string) {
  await docRepo.cancelDocument(docId)
  return { ok: true }
}

// Удалить ошибочный документ НАСОВСЕМ (правило владельца 13.11.2026): склад, FIFO-связи,
// оплаты по документу и зеркала филиалов уходят вместе с ним, карточка-заявка отвязывается
// и снова ждёт проведения. В отличие от сторно, в списке не остаётся «отменён».
export async function purgeDocument(docId: string, actor?: any) {
  const [d] = await docRepo.getDoc(docId)
  if (!d) return { ok: false as const, error: 'Документ не найден' }
  const numbers = await docRepo.purgeDocument(docId)
  return { ok: true as const, numbers, count: numbers.length }
}

// ── ОБЪЕДИНИТЬ ПРИХОДНЫЕ (правило 21.11.2026) ─────────────────────────────────
// Поставщик отгрузил всё одной накладной, а у нас приходы заведены по разным карточкам.
// Сливаем их в одну: строки, движения склада, FIFO-связки, оплаты и дети переезжают в
// накладную-приёмник, её номер показывает оба («04-ПР-0084-111126 + 03-ПР-0083-111126»),
// сумма складывается. РАСХОДНЫЕ НЕ ТРОГАЕМ — долг заказчиков и их накладные как были.
// ⚠ По [[Правилу Домино]]: если дни разные, движения источника встают ДНЁМ ПРИЁМНИКА
// (решение владельца 21.11.2026) — остаток на дату между этими днями изменится.
// ОБЪЕДИНЯЮТСЯ И РАСХОДНЫЕ (слово владельца 17.12.2026: «хочу отсюда прямо объединить накладные — держать и кидать на
// накладную… „вы хотите объединить?" — да — и всё объединились»). Правило то же, что у приходных: одна орг, один вид,
// один контрагент (у приходной — поставщик, у расходной — покупатель). ДОМИНО: у накладных на филиал есть зеркала в его
// книге (parent_doc_id) — они объединяются тоже, иначе у филиала под одной нашей накладной остались бы две. Чек кассы
// так не объединяется (у него свои оплаты, возвраты и правка), сквозная со складской — тоже.
const MERGE_TYPES = ['purchase', 'sale']
const mergeWord = (type: string) => type === 'sale' ? { doc: 'расходная', who: 'покупатель' } : { doc: 'приходная', who: 'поставщик' }

// Почему ЭТИ две накладные нельзя объединить (null — можно).
async function mergeRefusal(t: any, s: any): Promise<string | null> {
  if (!s) return 'Накладная-источник не найдена'
  if (String(s.id) === String(t.id)) return 'Это одна и та же накладная'
  const w = mergeWord(t.type)
  if (s.orgId !== t.orgId) return `${s.number}: другая организация`
  if (s.type !== t.type) return `${s.number}: это не ${w.doc}`
  if (s.contragentId !== t.contragentId) return `${s.number}: другой ${w.who}`
  if (s.status === 'cancelled') return `${s.number}: отменена`
  if (!!(s as any).transit !== !!(t as any).transit) return `${s.number}: одна накладная сквозная (мимо склада), другая со склада — так не объединяем`
  if (t.type === 'sale' && await docRepo.isCashierDoc(s.id)) return `${s.number}: это чек кассы — чеки не объединяются`
  return null
}
async function mergeTargetRefusal(t: any): Promise<string | null> {
  if (!t) return 'Накладная не найдена'
  if (!MERGE_TYPES.includes(t.type)) return 'Объединять можно приходные и расходные'
  if (t.status === 'cancelled') return 'Накладная отменена'
  if (!t.contragentId) return `У накладной не указан ${mergeWord(t.type).who}`
  if (t.type === 'sale' && await docRepo.isCashierDoc(t.id)) return `${t.number}: это чек кассы — чеки не объединяются`
  return null
}

export async function mergeInvoices(targetId: string, srcIds: string[], actor?: { name?: string } | null, depth = 0): Promise<any> {
  const [t] = await docRepo.getDoc(targetId)
  const bad = await mergeTargetRefusal(t)
  if (bad) return { ok: false as const, error: bad }
  // Сначала проверяем ВСЕ источники — чтобы не объединить половину и не остановиться на отказе.
  const srcs: any[] = []
  for (const sid of srcIds) {
    if (sid === targetId) continue
    const [s] = await docRepo.getDoc(sid)
    const why = await mergeRefusal(t, s)
    if (why) return { ok: false as const, error: why }
    srcs.push(s)
  }
  if (!srcs.length) return { ok: false as const, error: 'Нечего объединять' }

  const numbers: string[] = []
  const mirrors: string[] = []
  const ins: string[] = [t.inNumber || ''].filter(Boolean)
  let total = Number(t.total || 0)
  const kidsT = await docRepo.mirrorKids(targetId)

  for (let i = 0; i < srcs.length; i++) {
    const s = srcs[i]
    const kidsS = await docRepo.mirrorKids(s.id)
    await docRepo.mergeDocInto(targetId, s.id, t.number, t.date, s.number, 1000 * (i + 1))
    total += Number(s.total || 0)
    numbers.push(s.number)
    if (s.inNumber) ins.push(s.inNumber)
    await docRepo.insertDocHistory({ documentId: s.id, action: 'merge', detail: `Объединена в ${t.number}`, userName: actor?.name || 'Система' } as any)
    // Домино: зеркало источника вливается в зеркало приёмника (та же орг, тот же вид и контрагент).
    for (const ks of kidsS) {
      const kt = kidsT.find(k => k.orgId === ks.orgId && k.type === ks.type && k.contragentId === ks.contragentId)
      if (!kt || depth >= 3) { kidsT.push(ks); continue }
      const r = await mergeInvoices(kt.id, [ks.id], actor, depth + 1)
      if (r?.ok) mirrors.push(`${ks.orgName}: ${ks.number} → ${kt.number}`)
      else await docRepo.insertDocHistory({ documentId: targetId, action: 'merge', detail: `⚠ Зеркало ${ks.number} не объединено: ${r?.error || 'ошибка'}`, userName: actor?.name || 'Система' } as any)
    }
  }

  const number = [t.number, ...numbers].join(' + ')
  const comment = [t.comment || '', `объединено: ${numbers.join(', ')}`].filter(Boolean).join(' · ')
  await docRepo.applyMergeHead(targetId, number, Math.round(total * 100) / 100, ins.length ? ins.join(', ') : null, comment)
  await docRepo.insertDocHistory({ documentId: targetId, action: 'merge', detail: `Объединены накладные: ${numbers.join(', ')} · сумма ${Math.round(total)} ₸${mirrors.length ? ' · зеркала: ' + mirrors.join('; ') : ''}`, userName: actor?.name || 'Система' } as any)
  return { ok: true as const, number, numbers, total: Math.round(total * 100) / 100, count: srcs.length, mirrors }
}

// ЧТО ПРОИЗОЙДЁТ при объединении — для контрольного вопроса. Ничего не меняет.
export async function mergePlan(targetId: string, srcIds: string[]) {
  const [t] = await docRepo.getDoc(targetId)
  const bad = await mergeTargetRefusal(t)
  if (bad) return { ok: false as const, error: bad }
  const w = mergeWord(t.type)
  const money = (n: number) => (Math.round(n * 100) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const dmy = (v: any) => { const k = toYMD(v); return k ? `${k.slice(8, 10)}.${k.slice(5, 7)}.${k.slice(0, 4)}` : '' }
  const [cag] = await docRepo.contragentById(String(t.contragentId))
  const kidsT = await docRepo.mirrorKids(targetId)
  const lines: string[] = []
  const numbers: string[] = []
  let total = Number(t.total || 0)
  for (const sid of srcIds) {
    if (sid === targetId) continue
    const [s] = await docRepo.getDoc(sid)
    const why = await mergeRefusal(t, s)
    if (why) return { ok: false as const, error: why }
    numbers.push(s.number)
    total += Number(s.total || 0)
    lines.push(`${s.number} (${money(Number(s.total || 0))} ₸, ${dmy(s.date)}) вольётся в ${t.number} (${money(Number(t.total || 0))} ₸, ${dmy(t.date)}).`)
    if (toYMD(s.date) !== toYMD(t.date)) lines.push(`⚠ Разные дни: товар и долг по ${s.number} встанут днём ${dmy(t.date)} — остаток склада и долг на даты между ними изменятся.`)
    for (const ks of await docRepo.mirrorKids(s.id)) {
      const kt = kidsT.find(k => k.orgId === ks.orgId && k.type === ks.type && k.contragentId === ks.contragentId)
      if (kt) lines.push(`У «${ks.orgName}» тоже объединятся: ${ks.number} → ${kt.number}.`)
      else { lines.push(`У «${ks.orgName}» накладная ${ks.number} останется отдельной, но будет привязана к объединённой.`); kidsT.push(ks) }
    }
  }
  if (!numbers.length) return { ok: false as const, error: 'Нечего объединять' }
  lines.push(`Строки, движения склада, себестоимость и оплаты переедут; сумма станет ${money(total)} ₸, номер — «${[t.number, ...numbers].join(' + ')}».`)
  lines.push(t.type === 'sale' ? `Долг покупателя «${(cag as any)?.name || ''}» в сумме не меняется.` : `Долг поставщику «${(cag as any)?.name || ''}» в сумме не меняется; расходные не трогаем.`)
  lines.push('Вернуть можно: открыть накладную → «🔗 Объединить» → «✂ Разъединить».')
  return { ok: true as const, dry: true, target: t.number, numbers, total: Math.round(total * 100) / 100, who: w.who, contragent: (cag as any)?.name || '', lines }
}

// Кандидаты на объединение: накладные того же вида и контрагента в этой орг (кроме самой).
export async function mergeCandidates(docId: string) {
  const [d] = await docRepo.getDoc(docId)
  if (!d || !MERGE_TYPES.includes(d.type) || !d.contragentId) return []
  return docRepo.mergeCandidates(d.orgId, docId, d.contragentId, d.type)
}

// Накладные, влитые в эту (для кнопки «✂ Разъединить»).
export const mergedList = (docId: string) => docRepo.mergedSources(docId)

// ── РАЗЪЕДИНИТЬ (отыграть объединение) ────────────────────────────────────────
// Ошиблись накладной — возвращаем всё на место по записи журнала ('mergeLog'):
// строки в свой блок и порядок, движения склада СВОИМ днём, FIFO-связки, оплаты,
// дети и карточка. Приёмнику снимаем номер-хвост, сумму и упоминание в комментарии.
export async function unmergeInvoice(targetId: string, srcId: string, actor?: { name?: string } | null) {
  const [t] = await docRepo.getDoc(targetId)
  const [s] = await docRepo.getDoc(srcId)
  if (!t || !s) return { ok: false as const, error: 'Накладная не найдена' }
  if (String((s as any).mergedInto || '') !== String(targetId)) return { ok: false as const, error: `${s.number} не объединена с этой накладной` }
  const log = await docRepo.mergeLogOf(srcId)
  if (!log) return { ok: false as const, error: 'Нет записи объединения — разъединить нечем' }

  // Домино назад: зеркало источника было влито в зеркало приёмника — сначала возвращаем его.
  for (const kid of (log.kidsP || []) as string[]) {
    const [k] = await docRepo.getDoc(kid)
    const into = String((k as any)?.mergedInto || '')
    if (into) await unmergeInvoice(into, kid, actor)
  }
  await docRepo.unmergeDocFromLog(targetId, srcId, log)

  const srcNum = log.number || s.number
  const number = String(t.number || '').split(' + ').filter(x => x.trim() && x.trim() !== srcNum).join(' + ') || srcNum
  const total = Math.round((Number(t.total || 0) - Number(log.total || 0)) * 100) / 100
  const ins = String((t as any).inNumber || '').split(', ').map(x => x.trim()).filter(x => x && x !== (log.inNumber || '\u0000'))
  // Комментарий приёмника: из пометки «объединено: A, B» убираем только эту накладную.
  const parts = String(t.comment || '').split(' · ').map(x => x.trim()).filter(Boolean)
  const kept = parts.map(x => {
    if (!x.startsWith('объединено:')) return x
    const list = x.slice('объединено:'.length).split(',').map(y => y.trim()).filter(y => y && y !== srcNum)
    return list.length ? 'объединено: ' + list.join(', ') : ''
  }).filter(Boolean)
  const comment = kept.join(' · ') || null
  await docRepo.applyMergeHead(targetId, number, total, ins.length ? ins.join(', ') : null, comment)

  await docRepo.insertDocHistory({ documentId: targetId, action: 'unmerge', detail: `Разъединено: ${srcNum} вернулась отдельной накладной`, userName: actor?.name || 'Система' } as any)
  await docRepo.insertDocHistory({ documentId: srcId, action: 'unmerge', detail: `Возвращена из ${t.number}`, userName: actor?.name || 'Система' } as any)
  return { ok: true as const, number: srcNum, total: Number(log.total || 0) }
}
