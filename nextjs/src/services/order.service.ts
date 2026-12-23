import type { z } from 'zod'
import { izdelieError } from '../lib/izdelieRule'
import { docNumber, prodOrderNumber, today, toYMD, astanaDM_HM } from '../lib/num'
import * as repo from '../repositories/order.repo'
import * as userRepo from '../repositories/user.repo'
import * as refsRepo from '../repositories/refs.repo'
import * as reportRepo from '../repositories/report.repo'
import * as settingsRepo from '../repositories/settings.repo'
import type { createOrderSchema } from '../dto/order.dto'
import type { Session } from '../lib/auth'
import { legForSupplier, legForSuppliers } from '../lib/legDetect'

// Рабочая (задняя) дата → отметка времени: тот день, время текущее. Тот же приём, что в кассе
// (cashier.stampOf): иначе карточка/запись журнала легли бы сегодняшним днём.
function stampOf(ymd: string): Date {
  const now = new Date()
  const [y, m, d] = String(ymd).split('-').map(Number)
  if (!y || !m || !d) return now
  return new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds())
}

// Авто-строка смены логиста при доставке позиции. Шаблон строки — из ТЗ Улкана (раздел «Отчёты смен логиста»):
// от кого (поставщик) · товар · взял · кому (клиент) · отдал · № накладной.
// РАБОЧАЯ ДАТА (правило 20.11.2026): строка ложится в смену ЗА ДЕНЬ ДОСТАВКИ. Раньше всегда
// писалась в сегодняшнюю смену, и доставка задним числом попадала не в свой отчёт.
// ЦЕНТР-СКЛАД — ТОЛЬКО КОГДА ОН САМ ПОСТАВЩИК (правило владельца 01.12.2026): посредником его в строке нет.
// Сделка «закуп → продажа» (прямой заказ ЗКП → ПРД, автозакуп ЗП → ПР) — ОДНА строка «поставщик → заказчик»:
// «взял» ставит закуп, «отдал» — доставка продажи (строка закупа помечается out_pos_id позиции продажи).
// Раньше выходило две строки: «поставщик → Центр-Склад» и «заказчик → заказчик», количество считалось дважды.
const shiftKey = (s: any) => String(s || '').trim().toLowerCase()
export async function addDeliveryToShift(orgId: string, pos: any, order: any, day?: string) {
  if (!pos.respUserId) return
  const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today()
  let [draft] = await reportRepo.draftForDay(orgId, pos.respUserId, d)
  if (!draft) [draft] = await reportRepo.createReport({ orgId, logistId: pos.respUserId, date: d, status: 'draft' })
  const cags = await refsRepo.listContragents()
  const cagName: Record<string, string> = {}
  for (const c of cags as any[]) cagName[c.id] = c.name
  const name = pos.name1c || pos.oral || ''
  const supplier = pos.supplierId ? (cagName[pos.supplierId] || '') : ''
  const client = order.contactId ? (cagName[order.contactId] || '') : ''
  const rows = await reportRepo.rowsByReport(draft.id) as any[]
  const own = rows.find(r => r.posId === pos.id)

  if (order.kind === 'purchase') {
    // Кому: заказчик самой карточки (прямой заказ) → заказчики связанных заявок по этому товару →
    // склад назначения (закуп в запас: заказчика нет вовсе, товар остаётся у нас).
    // ПОЛУЧАТЕЛЬ В СТРОКЕ ЗАКУПА (17.12.2026): он и есть «кому» (раньше строка смены писала «кому: Центр-Склад»).
    // «Отдал» здесь ещё 0 — его ставит второй шаг, «Продано / Доставлено» (markShipInShift).
    const rowRcp = !client && pos.recipientId ? String(cagName[pos.recipientId] || '').trim() : ''
    const rec = client ? [client] : rowRcp ? [rowRcp] : Array.from(new Set((await repo.recipientsByPurchases([order.id]))
      .filter(r => !shiftKey((r as any).product) || shiftKey((r as any).product) === shiftKey(name))
      .map(r => String((r as any).name || '').trim()).filter(Boolean)))
    const [wh] = !rec.length && order.toWarehouseId ? await repo.warehouseNames([order.toWarehouseId]) : []
    const take = { posId: pos.id, name, fromWho: supplier || order.fromName || '', qtyIn: String(pos.qty), commentIn: '' }
    // Заказчик есть → «отдал» ещё 0: его проставит доставка продажи (или отгрузка получателю). Закуп в запас → отдал на склад сразу.
    const give = { toWho: rec.join(', ') || (wh as any)?.name || 'Центр-Склад', qtyOut: rec.length ? '0' : String(pos.qty) }
    if (!own) await reportRepo.addRow({ ...take, ...give, commentOut: '', invoiceNum: '', reportId: draft.id })
    // продажа уже отметила «отдал» в этой строке — её «кому» и количество не затираем
    else await reportRepo.updateRow(own.id, own.outPosId ? take : { ...take, ...give })
    return
  }

  // ПРОДАЖА. Её закуп — мать прямого заказа (ЗКП) или закупы автозакупа; берём их позиции того же товара.
  const motherIds = new Set<string>(await repo.purchaseIdsBySale(order.id))
  if (order.parentCardId) motherIds.add(String(order.parentCardId))
  const mPos: any[] = []
  for (const id of Array.from(motherIds)) {
    const [m] = await repo.getOrder(id)
    if (!m || m.kind !== 'purchase') continue
    mPos.push(...(await repo.positionsByCard(id)).filter(p => shiftKey(p.name1c || p.oral) === shiftKey(name)))
  }
  const mIds = mPos.map(p => String(p.id))
  const give = { toWho: client, qtyOut: String(pos.qty), commentOut: '' }
  // 1) «отдал» уже стоит в строке закупа (повторная отметка) — обновляем её же
  const claimed = rows.find(r => r.outPosId === pos.id && r.posId !== pos.id)
  if (claimed) { await reportRepo.updateRow(claimed.id, give); return }
  // 2) в этой смене есть строка закупа этого товара — дописываем «кому / отдал» в неё
  const mother = own ? null : rows.find(r => mIds.includes(String(r.posId)) && !r.outPosId)
  if (mother) { await reportRepo.updateRow(mother.id, { ...give, outPosId: pos.id }); return }
  // 3) своя строка: товар со склада (тогда поставщик — сам склад) либо закуп взят в другой день (тогда «взял» = 0)
  let fromWho = supplier || mPos.map(p => (p.supplierId ? cagName[p.supplierId] || '' : '')).find(Boolean) || ''
  if (!fromWho) { const org = await refsRepo.orgById(order.orgId); fromWho = org && (org as any).kind !== 'hq' ? String((org as any).name || '') : 'Центр-Склад' }
  const take = { posId: pos.id, name, fromWho, qtyIn: mIds.length ? '0' : String(pos.qty), commentIn: '' }
  if (own) await reportRepo.updateRow(own.id, { ...take, ...give })
  else await reportRepo.addRow({ ...take, ...give, invoiceNum: '', reportId: draft.id })
}

// Оповещение об изменении карточки (как postCardChange в Улкане): системная запись
// в чат карточки (видно в главном чате) + сигнал ответственным логистам (вкладка
// «⚡ Изменения») и админам + realtime-пуш. Себе не шлём.
async function notifyCardChange(cardId: string, text: string, actor?: Session | null) {
  try {
    const msgRepo = await import('../repositories/message.repo')
    await msgRepo.insert({ cardId, userId: actor?.id || null, userName: actor?.name || 'Система', role: actor?.role || 'system', text })
  } catch { /* чат не критичен */ }
  try {
    const positions = await repo.positionsByCard(cardId)
    const [o] = await repo.getOrder(cardId)
    const logistIds = Array.from(new Set(positions.map(p => p.respUserId).filter(Boolean))) as string[]
    const targets = logistIds.filter(id => id !== actor?.id)
    if (targets.length) { const { notify } = await import('./notification.service'); await notify(targets, text, cardId) }
    if (o) { const { notifyAdmins } = await import('./notifyHelpers'); await notifyAdmins(o.orgId, text, cardId, actor?.id) }
    const { pushSignal } = await import('../lib/pusherServer'); await pushSignal()
  } catch { /* уведомления не критичны */ }
}

// Запрет правок доставленной/проведённой карточки. Админ/супер-админ — в обход
// (может исправить). Остальным (логист/филиал/клиент/приёмка) — нельзя менять
// доставленное. Чтобы отредактировать — сначала откатить доставку (В работе).
async function editBlocked(cardId: string, actor?: Session | null): Promise<string | null> {
  if (actor && ['admin', 'super_admin'].includes(actor.role)) return null
  const [o] = await repo.getOrder(cardId)
  if (!o) return null
  const positions = await repo.positionsByCard(cardId)
  const allDelivered = positions.length > 0 && positions.every(p => p.status === 'Доставлено')
  if (allDelivered || o.toacc || o.posted1c || ['bookkeeping', 'archive'].includes(o.screen))
    return 'Карточка доставлена — изменения запрещены (откатите доставку, чтобы править)'
  return null
}

export async function createOrder(i: z.infer<typeof createOrderSchema>, actor?: Session | null) {
  // ── ГЛАВНОЕ ПРАВИЛО: заявка «от имени заказчика» (продажа на контрагента ГОЛОВНОГО) всегда
  // живёт в книге головного → автозакуп подхватывает её автоматически. Создать может и головной
  // (Адал Строй 2), и филиал (Нипа листогиб). Оформляется как заявка самого заказчика
  // (fromName = имя контрагента), даже если у заказчика НЕТ кабинета.
  let orgId = i.orgId
  let fromName = i.fromName
  // Только «Новая заявка от имени заказчика»: продажа, не производство, есть контрагент,
  // НЕ касса магазина (прямая продажа остаётся в филиале) и НЕ карв спецпроекта.
  if (i.kind === 'sale' && !i.prodOrder && i.contactId && i.source !== 'cashier' && !i.specProjectId) {
    const owner = await repo.contragentOwner(i.contactId)
    if (owner?.ownerKind === 'hq' && owner.orgId) { orgId = owner.orgId; if (owner.name) fromName = owner.name }
  }

  // Заказ мастера производства → продолжающийся код ЗК-NN-DDMMYY; иначе ЗП-/ПР-0001-DDMMYY.
  // Прямой заказ админа → ЗКП-0001-DDMMYY (закуп к логисту), заказ мастера → ЗК-NN,
  // остальное — ЗП-/ПР-0001-DDMMYY. Все id глобально уникальны (меж орг не коллизят).
  // РАБОЧАЯ ДАТА КАБИНЕТА (задним числом): карточка оформляется выбранным днём — им же
  // выписывается номер и им же она ложится в списки/журнал. Вперёд нельзя.
  const wd = i.date && i.date <= today() ? i.date : undefined
  // ЗАКАЗ АДМИНА С ПОСТАВЩИКОМ РОЖДАЕТСЯ ЗАКУПОМ (правило владельца 20.11.2026).
  // Пока товар не куплен — продавать нечего: карточка живёт ЗАКУПОМ ЗКП (на неё ляжет
  // приходная), а продажа ПРД рождается сама, когда приход проведён (directOrder.service
  // .createSaleFromPurchase) — и уходит логисту уже на отгрузку. Так на каждом этапе видна
  // ОДНА карточка, а в «Документе движений» цепочка идёт одной веткой (parentCardId).
  // Не трогаем: заявки кабинетов и филиалов (запрос клиента живёт до покупки), кассу,
  // заказ мастера, сквозные (товар мимо склада), черновики и задний день — там своя пара
  // приход+расход одной кнопкой (правило 19.11.2026).
  const adminMade = !i.source || i.source === 'admin_manual' || i.source === 'admin'
  const asDirect = !!i.directOrder || !!(i.kind === 'sale' && !i.prodOrder && adminMade && !i.isDraft && !wd
    && !(i as any).transit && i.contactId && i.positions.some(p => p.supplierId))
  const id = asDirect ? await repo.nextFreeByKind('direct', wd)
    : i.prodOrder ? prodOrderNumber(await repo.nextProdSeq(), wd)
    : await repo.nextFreeOrderId(orgId, i.kind, wd)

  // «От имени заказчика»: продажа на контрагента, у которого есть кабинет → привязываем fromId
  // к его кабинет-юзеру, чтобы карточка появилась в его «Кабинете заказчика» как будто он сам создал.
  let fromId = i.fromId ?? null
  if (!fromId && i.kind === 'sale' && i.contactId) {
    const cu = await repo.cabinetUserForContragent(i.contactId)
    if (cu) fromId = cu.id
  }
  const screen = i.screen || 'incoming'
  // Заявки кабинета/филиала падают во «Входящие» (Новые) головного — голова видит их сразу.
  const order = {
    id, orgId, kind: asDirect ? 'purchase' : i.kind, directOrder: asDirect,
    screen: asDirect ? 'outgoing' : screen, block: asDirect ? '' : (i.block || ''), toacc: false,
    status: i.isDraft ? 'Черновик' : (screen === 'reception' ? 'В обработке' : 'В ожидании'),
    source: i.source, isDraft: i.isDraft ?? false,
    fromName, fromId, contactId: i.contactId ?? null,
    specProjectId: i.specProjectId ?? null, transit: (i as any).transit ?? false, transitAgent: (i as any).transitAgent ?? '',
    toWarehouseId: i.toWarehouseId ?? null, comment: i.comment, phone: i.phone ?? null,
    deadline: i.deadline ? new Date(i.deadline) : null,
    trackingLink: encodeURIComponent(id),
    // ДОЛГ К ГОЛОВНОМУ ставим ПРИ СОЗДАНИИ, до любой проводки: карточка заднего дня проводится
    // тут же (ниже), и если флаг приходит отдельным updateCard после создания, расходная уже
    // выписана прямо на заказчика — цепочка (зеркало ГО → продажа ГО заказчику) не поднимается.
    ...(i.debtHead ? { pendingDebtHead: true, payment: 'Долг' } : {}),
    // МАТЕРИНСКИЙ НОМЕР: самостоятельная заявка — корень сама себе. Дочерние карточки
    // (ЗКП → ПРД, закуп автозакупа) корень получают там, где их создают.
    rootCardId: id,
    // Задний день: время текущее, дата — рабочая (как stampOf в кассе), иначе карточка
    // легла бы сегодняшним числом и во вкладке своего дня её не видно.
    ...(wd ? { createdAt: stampOf(wd), updatedAt: stampOf(wd) } : {}),
  }
  // Плечо позиции по поставщику: поставщик-филиал → leg 1 (через филиал), иначе → 2.
  // Прямой заказ мастера (prodOrder) поставщика не имеет — филиал сам изготовитель, поэтому
  // его позиции по умолчанию производственные (leg 1). Иначе карточка не попадает на стол
  // мастера (isProd) и «Отправить логисту» (sendPositions ищет именно leg=1) не работает.
  const legMap = await legForSuppliers(i.positions.map(p => p.supplierId))
  const defaultLeg = i.prodOrder ? 1 : 2
  // Сквозные поставщики (Базар Нипа): позиции с таким поставщиком авто-становятся сквозными.
  const transitSupIds = new Set<string>()
  for (const sid of Array.from(new Set(i.positions.map(p => p.supplierId).filter(Boolean)))) { if (await repo.supplierIsTransit(sid as string)) transitSupIds.add(sid as string) }
  // Логист по умолчанию орг (напр. Бауыржан) — автоматически ответственный по всем позициям,
  // если явно не задан. Так любой заказ сразу попадает в кабинет этого логиста.
  // Касса (прямая продажа) логиста не касается — дефолт-логиста не назначаем.
  const defLogist = i.source === 'cashier' ? null : await settingsRepo.orgDefaultLogist(orgId)
  // ЦЕНА ЗАКАЗА ДОЕЗЖАЕТ ДО ОБЕИХ НАКЛАДНЫХ (правило владельца 25.11.2026). Прямой заказ собирают в форме
  // ПРОДАЖИ: в строке price — цена ПРОДАЖИ заказчику, costPrice — закуп у поставщика. Карточка живёт
  // закупом, поэтому в ней price = ЗАКУП (уйдёт в приходную), а цена продажи едет в salePrice (её возьмёт
  // ПРД → расходная). Кнопка «📦 Сделать закуп → логисту» шлёт kind='purchase' — раньше из-за этого цена
  // продажи ложилась в закуп, а продажа терялась (расходные ПРД выходили на 0 ₸). Признак формы продажи —
  // в строках нет salePrice (его шлёт только форма закупа).
  const conv = asDirect && (i.kind === 'sale' || i.positions.every(p => (p as any).salePrice === undefined))
  // Закуп не вписан — берём закуп из номенклатуры (price_in), чтобы приходная не вышла на 0 ₸.
  const buyIn: Record<string, number> = {}
  if (conv) {
    const ids = Array.from(new Set(i.positions.map(p => p.productId).filter(Boolean))) as string[]
    for (const pr of await refsRepo.productsWithOrgPrices(orgId, ids)) buyIn[(pr as any).id] = Number((pr as any).priceIn) || 0
  }
  const buyOf = (p: any) => Number(p.costPrice) > 0 ? Number(p.costPrice) : (p.productId ? buyIn[p.productId] || 0 : 0)
  const positions = i.positions.map((p, idx) => ({
    id: `${id}-P${idx + 1}`, cardId: id, productId: p.productId ?? null,
    name1c: p.name1c, oral: p.oral, qty: String(p.qty), unit: p.unit,
    // Переехавшая в закуп карточка: в строке цена ЗАКУПА, а вписанная цена продажи едет
    // в salePrice — её подхватит ПРД, когда родится после прихода.
    price: String(conv ? buyOf(p) : p.price),
    salePrice: String(conv ? p.price : ((p as any).salePrice ?? 0)),
    costPrice: String((p as any).costPrice ?? 0),
    transit: !!(p as any).transit || (p.supplierId ? transitSupIds.has(p.supplierId) : false),   // сквозная строка (или сквозной поставщик)
    // Бонусная продажа: цена соседа и сам сосед живут на строке чека.
    bonusCost: String((p as any).bonusCost ?? 0),
    bonusAgentId: (p as any).bonusAgentId ?? null,
    widthCm: p.widthCm != null ? String(p.widthCm) : null,
    respUserId: p.respUserId ?? defLogist ?? null, supplierId: p.supplierId ?? null, payment: p.payment || '',
    // Получатель строки закупа: один поставщик на закуп, а кому какая позиция — своё у строки.
    recipientId: (p as any).recipientId ?? null,
    specItemId: (p as any).specItemId ?? null,             // вынесена из позиции проекта (учёт остатка)
    leg: p.supplierId ? (legMap[p.supplierId] ?? 2) : defaultLeg,
    deadline: p.deadline ? new Date(p.deadline) : null,
  }))
  const history = {
    cardId: id, action: 'create',
    detail: `${asDirect ? 'Закуп' : 'Продажа'} создан (${positions.length} поз.)`
      + (conv ? ' · заказ админа с поставщиком → закуп, продажа родится после прихода' : ''),
    userName: actor?.name || 'Система',
    ...(wd ? { createdAt: stampOf(wd) } : {}),
  }
  await repo.insertOrderPosting(order, positions, history)
  // «Долг к головному» помечен при создании → заявка сразу встаёт у ГО («Документ движений»,
  // 1-я полоса, «В ожидании»). Делаем ДО авто-проводки заднего дня: проводка её же доведёт
  // до «Выполнено», а если цепочка сорвётся — заявка останется без накладных и обрыв виден.
  if (i.debtHead) {
    try { const { ensurePendingHqOrder } = await import('./handover.service'); await ensurePendingHqOrder(id, actor, wd) }
    catch (e) { console.error('pendingHqOrder', id, e) }
  }
  // ЗАДНИМ ЧИСЛОМ — ПРОВОДИМ СРАЗУ (правило владельца 18.11.2026). Прошедший день вводят,
  // когда всё уже случилось: товар привезли, отдали. Карточке незачем ждать логиста и висеть
  // на столе приёмки — сразу делаем документы ТЕМ ЖЕ ДНЁМ: закуп → приходная (и расходная
  // получателю, если он указан в строке), продажа → расходная. Черновик не трогаем.
  // Сегодняшние карточки идут прежним маршрутом (приёмка → логист → доставка).
  if (wd && !order.isDraft) {
    try {
      // СНАЧАЛА ПРИХОД ОТ ПОСТАВЩИКА: в прошлом дне товар уже взят у поставщика и отдан
      // заказчику, поэтому продажа с поставщиком в строке даёт ОБЕ накладные сразу —
      // приходную (склад +, долг поставщику) и следом расходную (склад −, долг заказчика);
      // себестоимость FIFO цепляется за этот же приход. Сквозные строки пропускаются:
      // по ним обе накладные БЕЗ склада делает сама проводка (только деньги и долги).
      if (i.kind === 'sale') {
        try { const { postSupplyForCard } = await import('./invoice.service'); await postSupplyForCard(id, wd, actor) }
        catch (e) { console.error('backdated supply', id, e) }
      }
      // Отгрузку получателям делает сама проводка (invoice.service), повторять не надо.
      await setPositions(id, undefined, 'Доставлено', actor, wd, { shipNow: true })
    } catch (e) { console.error('backdated autopost', id, e) }
  }
  // Новая заявка из кабинета/сайта → уведомить админов.
  if (i.source === 'cabinet' || i.source === 'external') {
    try { const { notifyAdmins } = await import('./notifyHelpers'); await notifyAdmins(orgId, `🆕 Новая заявка ${id} от ${fromName || 'клиента'}`, id, actor?.id, { items: true }) } catch {}
  }
  // 📞 Новый заказ касается кабинета производителя (Нипа) — «звонок» в его кабинет (branchCall.service).
  try { const { ringBranchForCard } = await import('./branchCall.service'); await ringBranchForCard(id) } catch (e) { console.error('ring', id, e) }
  return { id }
}

// ЗАКУП С ПОЛУЧАТЕЛЯМИ В СТРОКАХ: расходная каждому получателю. Цена — та, что вписана в строке («Продажа ₸»),
// иначе прайс своей орг по типу цены получателя, иначе цена закупа (чтобы не отгрузить за 0).
// mode: 'transfers' — только перемещения на другой наш склад (шаг «Закуплено»); 'sales' — только расходные
// получателям (шаг «Продано / Доставлено»); 'all' — всё сразу (карточка задним числом). Возвращает номера расходных.
export async function shipPurchaseRecipients(cardId: string, date: string, actor?: Session | null, mode: 'all' | 'transfers' | 'sales' = 'all'): Promise<string[]> {
  const made: string[] = []
  const positions = await repo.positionsByCard(cardId)
  const rows = positions.filter((p: any) => p.recipientId && p.productId)
  if (!rows.length) return made
  const [o] = await repo.getOrder(cardId)
  if (!o || o.kind !== 'purchase') return made
  const wh = o.toWarehouseId ? { id: o.toWarehouseId } : await refsRepo.centralWarehouse(o.orgId)
  if (!wh) return made
  const docSvc = await import('./document.service')
  const docRepo = await import('../repositories/document.repo')
  const { priceForClient } = await import('../lib/lineAmount')
  // Уже отгруженные получатели (повторная проводка карточки не должна отгружать дважды).
  const already = new Set(
    (await docRepo.postedBySourceOrder(cardId))
      .filter((d: any) => d.type === 'sale')
      .map((d: any) => String(d.contragentId)),
  )
  const byRecipient = new Map<string, any[]>()
  for (const p of rows) { const k = String(p.recipientId); const a = byRecipient.get(k) || []; a.push(p); byRecipient.set(k, a) }
  for (const [cid, ps] of Array.from(byRecipient.entries())) {
    if (already.has(cid)) continue
    const [cag] = await refsRepo.contragentsByIds([cid])
    // ПОЛУЧАТЕЛЬ — НАШ СКЛАД (контрагент закреплён за складом): продавать себе нечего.
    // Тот же склад — товар уже лежит; другой наш склад — перемещение, не расходная.
    const ownWh = (cag as any)?.warehouseRefId as string | null | undefined
    if (ownWh) {
      if (mode !== 'sales' && String(ownWh) !== String(wh.id)) {
        await docSvc.createTransfer({
          fromWarehouseId: wh.id, toWarehouseId: String(ownWh), date,
          lines: ps.map((p: any) => ({ productId: String(p.productId), qty: Number(p.qty), unit: p.unit || 'шт', price: Number(p.price) || 0 })),
          comment: `Перемещение по закупу ${cardId} на «${(cag as any)?.name || ''}»`,
        } as any)
        await repo.insertHistory({ cardId, action: 'shipRecipient', detail: `Перемещено на склад «${(cag as any)?.name || ''}»`, userName: actor?.name || 'Система' })
      }
      continue
    }
    if (mode === 'transfers') continue   // расходную получателю выписывает второй шаг — «Продано / Доставлено»
    const pt = (cag as any)?.priceType || 'retail'
    const prods = await refsRepo.productsWithOrgPrices(o.orgId, Array.from(new Set(ps.map((p: any) => String(p.productId)))))
    const byId: Record<string, any> = {}; for (const pr of prods) byId[(pr as any).id] = pr
    const lines = ps.map((p: any) => {
      const listPrice = byId[String(p.productId)] ? priceForClient(byId[String(p.productId)], pt) : 0
      const price = Number(p.salePrice) > 0 ? Number(p.salePrice) : (listPrice > 0 ? listPrice : Number(p.price) || 0)
      return { productId: String(p.productId), qty: Number(p.qty), price, unit: p.unit || 'шт', sourcePosId: p.id, name: p.name1c || p.oral, widthCm: p.widthCm }
    })
    const d: any = await docSvc.createSale({
      orgId: o.orgId, contragentId: cid, warehouseId: wh.id, lines, date,
      sourceOrderId: cardId, projectId: (o as any).specProjectId || null,
      // Получатель — наш филиал (мост): у него эта отгрузка обязана стать приходной тем же
      // днём. Зеркало по sourceOrderId обычно пропускается — просим его явно.
      forceMirror: true,
      comment: `Отгрузка получателю по закупу ${cardId}`,
    } as any)
    await repo.insertHistory({ cardId, action: 'shipRecipient', detail: `Отгружено получателю «${(cag as any)?.name || ''}»: ${d?.number || ''}`, userName: actor?.name || 'Система' })
    if (d?.number) made.push(String(d.number))
    try { await markShipInShift(o, ps, String((cag as any)?.name || ''), date, String(d?.number || '')) } catch (e) { console.error('shipShift', cardId, e) }
  }
  return made
}

// «ОТДАЛ» В СМЕНЕ ЛОГИСТА ПО ОТГРУЗКЕ ПОЛУЧАТЕЛЮ. Одна строка на сделку: закуп поставил «от кого / взял / кому»,
// отгрузка дописывает «отдал» в ту же строку. Закуп взят в другой день (или его смена уже сдана) — в смене дня
// отгрузки своя строка «поставщик → получатель», «взял» = 0 (как у продажи под закуп другого дня).
async function markShipInShift(o: any, ps: any[], toWho: string, day: string, invoiceNum: string) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? day : today()
  const sup = await refsRepo.contragentNamesByIds(Array.from(new Set(ps.map((p: any) => p.supplierId).filter(Boolean))) as string[])
  for (const p of ps) {
    if (!p.respUserId) continue
    const found = await reportRepo.rowsWithReportByPos([String(p.id)]) as any[]
    const same = found.find(x => x.row.posId === p.id && x.rep.status === 'draft' && String(x.rep.date).slice(0, 10) === d)
    if (same) { await reportRepo.updateRow(same.row.id, { toWho, qtyOut: String(p.qty), outPosId: p.id, invoiceNum } as any); continue }
    let [draft] = await reportRepo.draftForDay(o.orgId, p.respUserId, d)
    if (!draft) [draft] = await reportRepo.createReport({ orgId: o.orgId, logistId: p.respUserId, date: d, status: 'draft' })
    const data = { fromWho: p.supplierId ? String((sup as any)[p.supplierId] || '') : '', name: p.name1c || p.oral || '', qtyIn: '0', commentIn: '',
      toWho, qtyOut: String(p.qty), commentOut: '', invoiceNum, outPosId: p.id }
    const ex = (await reportRepo.rowsByReport(draft.id) as any[]).find(r => r.outPosId === p.id && !r.posId)
    if (ex) await reportRepo.updateRow(ex.id, data as any)
    else await reportRepo.addRow({ ...data, reportId: draft.id } as any)
  }
}

// ВТОРОЙ ШАГ ЗАКУПА С ПОЛУЧАТЕЛЕМ В СТРОКЕ — «✓ Продано / Доставлено» (железное правило владельца 17.12.2026).
// Закуп уже проведён («Закуплено» выписало приходную) и стоит в «Готов к отправке». Здесь выписываются расходные
// получателям (у получателя-филиала — его приходная тем же днём), карточка уходит в «Продано / Доставлено».
export async function shipToRecipients(cardId: string, actor?: Session | null, date?: string): Promise<{ ok: true; numbers: string[] } | { ok: false; error: string }> {
  const [o] = await repo.getOrder(cardId)
  if (!o) return { ok: false as const, error: 'Заявка не найдена' }
  if (o.kind !== 'purchase') return { ok: false as const, error: 'Это не закуп' }
  if (o.isCancelled || o.status === 'Отменён') return { ok: false as const, error: 'Карточка отменена' }
  if (!o.linkedDocId && !((o as any).posted1c && o.status === 'Проведён')) return { ok: false as const, error: 'Закуп ещё не проведён — сначала «Закуплено»' }
  const pend = (await repo.recipientShipState([cardId])).filter(x => !x.shipped)
  if (!pend.length) return { ok: false as const, error: 'Отгружать нечего: получателям по этому закупу уже всё отгружено' }
  const wd = date && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today() ? date : today()
  let numbers: string[] = []
  try { numbers = await shipPurchaseRecipients(cardId, wd, actor, 'sales') }
  catch (e: any) { console.error('shipToRecipients', cardId, e); return { ok: false as const, error: 'Расходная получателю не выписана: ' + (e?.message || 'ошибка проводки') } }
  if (!numbers.length) return { ok: false as const, error: 'Расходная получателю не выписана' }
  // день доставки карточки = день отгрузки; позиции «трогаем», чтобы карточка встала в «Продано / Доставлено» этого дня
  await repo.updateOrder(cardId, { delivered: wd === today() ? new Date() : stampOf(wd) } as any)
  for (const x of pend) { try { await repo.updatePosition(x.posId, {}) } catch { /* отметка времени не критична */ } }
  return { ok: true as const, numbers }
}

export const listByScreen = (orgId: string, screen: string) => repo.listByScreen(orgId, screen)

export const listHistory = (orgId: string, f: { user?: string; from?: string; to?: string } = {}) => repo.historyByOrg(orgId, f)

// Портал логиста: его карточки, в каждой — только его позиции.
export async function listForLogist(orgId: string, userId: string) {
  // Центральный логист (орг hq) обслуживает все книги — видит outgoing головного И филиалов.
  // Логист филиала (если появится) — только свою орг.
  const org = await refsRepo.orgById(orgId)
  const orgIds = org?.kind === 'hq'
    ? (await refsRepo.listOrganizations()).map((o: any) => o.id)
    : [orgId]
  const rows = await repo.positionsForLogist(orgIds, userId)
  const byCard = new Map<string, any>()
  for (const r of rows) {
    if (!byCard.has(r.o.id)) byCard.set(r.o.id, { ...r.o, positions: [] })
    byCard.get(r.o.id).positions.push(r.p)
  }
  const cards = Array.from(byCard.values())
// Строка не видна логисту, пока её закуп не проведён (товар не пришёл). Ждёт ПОЗИЦИЯ,
  // а не карточка: в одной заявке изделие филиала может быть готово, а покупной товар —
  // ещё в пути. Карточка считается ждущей, только если ждут ВСЕ её строки.
  // Имя ЗАКАЗЧИКА (контрагент карточки): логист группирует список по нему. Заявку часто
  // заводит мастер филиала, и в шапке «ЗАКАЗЧИК» стоял он (fromName), а не покупатель.
  const cIds = Array.from(new Set(cards.map((c: any) => c.contactId).filter(Boolean))) as string[]
  if (cIds.length) {
    const byId = await refsRepo.contragentNamesByIds(cIds)
    for (const c of cards) c.clientName = byId[c.contactId as string] || ''
  }
  const procRepo = await import('../repositories/procurement.repo')
  // Закуп: своего заказчика у карточки нет — берём заказчиков заявок, под которые он оформлен
  // (иначе в шапке стояло имя админа, оформившего закуп). Без связей закуп идёт на склад.
  const purchaseIds = cards.filter(c => c.kind === 'purchase').map(c => c.id)
  if (purchaseIds.length) {
    const byPurchase = await procRepo.clientsByPurchase(purchaseIds)
    for (const c of cards) {
      if (c.kind !== 'purchase') continue
      if (c.clientName) continue                 // заказчик указан прямо в карточке — он и есть адресат
      const names = byPurchase.get(c.id) || []
      c.clientName = names.length ? `${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ''}` : 'Центр-Склад'
    }
  }
  // Кто завёл карточку: берём из журнала (первая запись create). fromName — это ЗАКАЗЧИК
  // (заявка «от имени заказчика»), поэтому создателя показываем отдельной подписью.
  const creators = await repo.cardCreators(cards.map((c: any) => c.id))
  for (const c of cards) c.createdBy = creators[c.id] || ''
  const saleIds = cards.filter(c => c.kind === 'sale').map(c => c.id)
  const waitPos = await procRepo.positionsWaitingProcure(saleIds)
  const key = (cardId: string, p: any) => `${cardId}::${(p.name1c || p.oral || '').trim().toLowerCase()}`
  // Серая (информационная) строка у логиста: видеть можно, работать — ещё нет.
  // Причины, в порядке важности:
  //   'admin'    — карточка ещё у админа (заявка во Входящих / закуп-черновик на Приёмке);
  //   'supplier' — позиция закупа без поставщика (админ не определил, у кого брать);
  //   'procure'  — закуп оформлен, приход не проведён (товар в пути).
  // Серая заявка лежит во вкладке «Закуп» (решение владельца): логист заранее видит,
  // что предстоит закупить. Админ утвердил и дал поставщиков → строка оживает;
  // приход проведён → карточка уходит во вкладку «Продажа».
  for (const c of cards) {
    const atAdmin = c.screen === 'incoming' || (c.kind === 'purchase' && c.screen === 'reception')
    for (const p of c.positions) {
      const waitBuy = c.kind === 'sale' && waitPos.has(key(c.id, p))
      const noSupplier = c.kind === 'purchase' && !p.supplierId
      p.waitReason = p.status === 'Доставлено' ? '' : atAdmin ? 'admin' : noSupplier ? 'supplier' : waitBuy ? 'procure' : ''
      p.waitingProcure = !!p.waitReason
    }
    c.waitingProcure = c.positions.length > 0 && c.positions.every((p: any) => p.waitingProcure)
  }
  return cards
}

// Прикрепить позиции к списку карточек + резолв имён (логист/поставщик/получатель),
// чтобы карточки Улкана рисовались 1:1 (маршрут from→to, «resp · supplier» в позиции).
// АЛИАС В КОПИРОВАНИИ КАРТОЧКИ (слово владельца 09.12.2026: «чтобы копирование ушло с алиасами, а не с 1С названиями»).
// Алиас — «наше» имя товара из номенклатуры (products.alias). Ищем по ИМЕНИ позиции: собранный товар («J - профиль 7024»,
// «Изделие 7024 19 см») ссылается на базовый, и алиас базы потерял бы цвет и размер. Алиаса нет — уходит имя как есть.
async function aliasFinder() {
  const rows = await refsRepo.productAliases()
  const nm = (s: any) => String(s || '').trim().toLowerCase()
  const byId = new Map<string, string>(), byName = new Map<string, string>()
  // Алиас всегда с цветом товара: в названии цвет есть, а в алиасе нет — дописываем («Хомут» → «Хомут 9003»).
  const { aliasWithColor } = await import('../lib/oneColor')
  for (const r of rows as any[]) { const a = aliasWithColor(r.name, r.alias); if (!a) continue; byId.set(String(r.id), a); byName.set(nm(r.name), a) }
  return (productId: any, name: any): string | undefined =>
    byName.get(nm(name)) || (!nm(name) && productId ? byId.get(String(productId)) : undefined) || undefined
}

// СОСТАВ КАРТОЧКИ ПРЯМО В УВЕДОМЛЕНИИ НА ТЕЛЕФОН (слово владельца 13.12.2026: «чтобы мог сразу оттуда увидеть состав,
// не открывая приложение»). Строка на позицию: наше имя (алиас с цветом, как в копии карточки) — кол-во ед., в порядке набора.
// `only` — показать только эти позиции (звонок кабинету: только его товар).
export async function cardPushItems(cardId: string, only?: Array<{ id: string }>, max = 10) {
  const [all, ali] = await Promise.all([only ? Promise.resolve(only as any[]) : repo.positionsByCard(cardId), aliasFinder()])
  const q = (n: any) => { const v = Number(n) || 0; return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000).replace('.', ',') }
  const lines = (all as any[]).map(p => {
    const name = String(p.name1c || p.oral || '').trim()
    const w = p.widthCm != null && Number(p.widthCm) > 0 && !/\d\s*см\s*$/i.test(name) ? ` ${q(p.widthCm)} см` : ''
    // у изделия ед. «см» — это ширина, а количество в штуках
    const u = /^изделие/i.test(name) && /^см$/i.test(String(p.unit || '')) ? 'шт' : (p.unit || 'шт')
    return `• ${ali(p.productId, name) || name}${w} — ${q(p.qty)} ${u}`
  })
  return { count: lines.length, text: lines.slice(0, max).join('\n') + (lines.length > max ? `\n…и ещё ${lines.length - max} поз.` : '') }
}

async function withPositions(rows: any[]) {
  if (!rows.length) return []
  const [pos, ali] = await Promise.all([repo.positionsByCards(rows.map(r => r.id)), aliasFinder()])
  // Имена только тех, кто реально встречается в позициях (раньше грузили ВСЕХ пользователей и контрагентов на каждый список)
  const uIds = Array.from(new Set(pos.map((p: any) => p.respUserId).filter(Boolean))) as string[]
  // + получатели карточек (contactId): без них «→ кому» пусто у карточек, где поставщик в позициях
  // не проставлен (например «Выполнено филиалом» — там виден только филиал-отправитель).
  const cIds = Array.from(new Set([
    ...pos.map((p: any) => p.supplierId),
    ...rows.map((r: any) => r.contactId),
  ].filter(Boolean))) as string[]
  const { sqlClient: sqlNames } = await import('../lib/db')
  const [users, cags] = await Promise.all([
    uIds.length ? sqlNames`select id, name from users where id = any(${uIds})` as unknown as Promise<Array<any>> : Promise.resolve([] as any[]),
    cIds.length ? sqlNames`select id, name from contragents where id = any(${cIds})` as unknown as Promise<Array<any>> : Promise.resolve([] as any[]),
  ])
  const userName: Record<string, string> = {}
  for (const u of users as any[]) userName[u.id] = u.name
  const cagName: Record<string, string> = {}
  for (const c of cags as any[]) cagName[c.id] = c.name
  // Себестоимость ЕДИНИЦЫ позиции: цена строки (cost_price — доля листа у изделия), иначе
  // закуп товара (price_in). Нужна кассе магазина: возврат принимаем по себестоимости.
  const prodIds = Array.from(new Set(pos.map((p: any) => p.productId).filter(Boolean))) as string[]
  // Себестоимость — СВОЯ у орг (цена её приходной), см. orgCost.repo. Позиции разных орг считаем по их орг.
  const priceIn: Record<string, number> = {}
  if (prodIds.length) {
    const { orgCostMap } = await import('../repositories/orgCost.repo')
    const cardOrg: Record<string, string> = {}; for (const o of rows as any[]) cardOrg[o.id] = o.orgId
    const orgsHere = Array.from(new Set(pos.map((p: any) => cardOrg[p.cardId]).filter(Boolean))) as string[]
    const byOrg: Record<string, Record<string, number>> = {}
    for (const og of orgsHere) byOrg[og] = await orgCostMap(og, pos.filter((p: any) => cardOrg[p.cardId] === og).map((p: any) => p.productId))
    for (const p of pos as any[]) if (p.productId) priceIn[p.cardId + ':' + p.productId] = byOrg[cardOrg[p.cardId]]?.[p.productId] || 0
  }
  const byCard: Record<string, any[]> = {}
  for (const p of pos) {
    (byCard[p.cardId] ||= []).push({
      ...p,
      resp: p.respUserId ? (userName[p.respUserId] || '') : '',
      supplier: p.supplierId ? (cagName[p.supplierId] || '') : '',
      unitCost: Number(p.costPrice) || (p.productId ? priceIn[p.cardId + ':' + p.productId] || 0 : 0),
      alias: ali(p.productId, p.name1c || p.oral) || '',   // для текста копирования карточки
    })
  }
  // Номер проведённой накладной (№ чека) + возвраты по карточке — для журнала чеков кассы магазина.
  const { sqlClient } = await import('../lib/db')
  const docIds = rows.map(r => r.linkedDocId).filter(Boolean) as string[]
  const docNum: Record<string, string> = {}
  const docDay: Record<string, string> = {}   // день накладной карточки — день её ВЫПОЛНЕНИЯ (кабинет мастера: «Отправлено», «Касса»)
  const paidByDoc: Record<string, number> = {}   // всего оплачено по чеку (продажа + погашения долга)
  const paidAccs: Record<string, { account: string; amount: number }[]> = {}   // те же деньги по счетам
  if (docIds.length) {
    const dn = await sqlClient`select id, number, to_char(date, 'YYYY-MM-DD') as ymd from documents where id = any(${docIds})` as unknown as Array<any>
    for (const d of dn) { docNum[d.id] = d.number; docDay[d.id] = d.ymd || '' }
    // По счетам: журнал чеков показывает, КУДА легли деньги (слово владельца 05.12.2026), сумма — для остатка долга.
    const pp = await sqlClient`select p.document_id did, coalesce(a.name, 'без счёта') account, coalesce(sum(p.amount),0)::float s
      from payments p left join cash_accounts a on a.id = p.cash_account_id
      where p.direction='in' and p.document_id = any(${docIds})
      group by p.document_id, a.name, a.sort_order order by a.sort_order nulls last, a.name` as unknown as Array<any>
    for (const r of pp) {
      paidByDoc[r.did] = Math.round(((paidByDoc[r.did] || 0) + (Number(r.s) || 0)) * 100) / 100
      if (Number(r.s) > 0) (paidAccs[r.did] = paidAccs[r.did] || []).push({ account: r.account, amount: Number(r.s) })
    }
  }
  const cardIds = rows.map(r => r.id)
  const retSum: Record<string, number> = {}
  const retByPos: Record<string, Record<string, number>> = {}   // card → posId → возвращённое кол-во
  if (cardIds.length) {
    const rs = await sqlClient`
      select source_order_id cid, coalesce(sum(total),0)::float s from documents
      where type='return_in' and status<>'cancelled' and source_order_id = any(${cardIds})
      group by source_order_id` as unknown as Array<any>
    for (const r of rs) retSum[r.cid] = Number(r.s) || 0
    const rp = await sqlClient`
      select d.source_order_id cid, dl.source_pos_id pid, coalesce(sum(dl.qty),0)::float q from document_lines dl
      join documents d on d.id = dl.document_id
      where d.type='return_in' and d.status<>'cancelled' and d.source_order_id = any(${cardIds}) and dl.source_pos_id is not null
      group by d.source_order_id, dl.source_pos_id
    ` as unknown as Array<any>
    for (const r of rp) (retByPos[r.cid] ||= {})[r.pid] = Number(r.q) || 0
  }
  // Обмен по чеку (касса магазина) — те же return_in, но с пометкой «Обмен по чеку».
  // Считаем отдельно, чтобы в журнале он не выглядел возвратом: сдано (exch) и выдано (exchOut).
  const exchSum: Record<string, number> = {}
  const exchDate: Record<string, string> = {}
  const exchIn: Record<string, Array<{ name: string; qty: number }>> = {}
  const exchOut: Record<string, Array<{ name: string; qty: number }>> = {}
  if (cardIds.length) {
    const exDocs = await sqlClient`
      select source_order_id cid, type, date, coalesce(total,0)::float total from documents
      where status<>'cancelled' and comment like 'Обмен по чеку%' and source_order_id = any(${cardIds})
    ` as unknown as Array<any>
    for (const d of exDocs) {
      if (d.type !== 'return_in') continue
      exchSum[d.cid] = (exchSum[d.cid] || 0) + (Number(d.total) || 0)
      exchDate[d.cid] = String(d.date)
    }
    const exLines = await sqlClient`
      select d.source_order_id cid, d.type, p.name, dl.qty::float qty
      from documents d
      join document_lines dl on dl.document_id = d.id
      join products p on p.id = dl.product_id
      where d.status<>'cancelled' and d.comment like 'Обмен по чеку%' and d.source_order_id = any(${cardIds})
      order by d.date, d.number
    ` as unknown as Array<any>
    for (const r of exLines) {
      const bag = r.type === 'return_in' ? exchIn : exchOut
      ;(bag[r.cid] ||= []).push({ name: r.name, qty: Number(r.qty) || 0 })
    }
  }
  // ПОЛУЧАТЕЛЬ ЗАКУПА. Закуп собирается из заявок клиентов — настоящий получатель это
  // заказчик, а Центр-Склад только посредник. Берём заказчиков связанных продаж
  // (procurement_links); если их нет — закуп «на склад», пишем сам склад.
  const purchaseIds = rows.filter(r => r.kind === 'purchase').map(r => r.id)
  const recByCard: Record<string, string[]> = {}
  const recByPos: Record<string, string[]> = {}   // {cardId}::{товар} → заказчики этой строки
  if (purchaseIds.length) {
    for (const r of await repo.recipientsByPurchases(purchaseIds)) {
      const nm = String((r as any).name || '').trim()
      if (!nm) continue
      const bag = (recByCard[(r as any).cardId] ||= [])
      if (!bag.includes(nm)) bag.push(nm)
      const k = `${(r as any).cardId}::${String((r as any).product || '').trim().toLowerCase()}`
      const pb = (recByPos[k] ||= [])
      if (!pb.includes(nm)) pb.push(nm)
    }
  }
  const shortRec = (list: string[]) => (list.length > 1 ? `${list[0]} +${list.length - 1}` : (list[0] || ''))
  const whIds = Array.from(new Set(rows.map((r: any) => r.toWarehouseId).filter(Boolean))) as string[]
  const whName: Record<string, string> = {}
  for (const w of await repo.warehouseNames(whIds)) whName[(w as any).id] = (w as any).name
  // Получателей несколько (закуп на нескольких клиентов) → «Первый +N».
  // Получатели, проставленные в строках закупа, — в шапку карточки (их может быть несколько).
  for (const o of rows) {
    if (o.kind !== 'purchase') continue
    for (const p of (byCard[o.id] || [])) {
      const nm = (p as any).recipientId ? cagName[(p as any).recipientId] : ''
      if (!nm) continue
      const bag = (recByCard[o.id] ||= [])
      if (!bag.includes(nm)) bag.push(nm)
    }
  }
  const purchaseTo = (o: any) => {
    // Заказчик, указанный в самой карточке (админ выбрал «для кого»), — главнее всего.
    if (o.contactId && cagName[o.contactId]) return cagName[o.contactId]
    const rec = recByCard[o.id] || []
    if (rec.length) return shortRec(rec)
    return (o.toWarehouseId && whName[o.toWarehouseId]) || 'Центр-Склад'
  }
  // Заказчик строки закупа (строка собрана из заявок клиентов по имени товара).
  const posRecipient = (o: any, p: any) => {
    if (o.kind !== 'purchase') return ''
    // Получатель, выбранный в самой строке (колонка «Получатель» в закупе), главнее всего:
    // один закуп — один поставщик, а кому какая позиция, решает строка.
    if (p.recipientId && cagName[p.recipientId]) return cagName[p.recipientId]
    const list = recByPos[`${o.id}::${String(p.name1c || p.oral || '').trim().toLowerCase()}`] || []
    return shortRec(list)
  }
  // Кто завёл карточку (журнал create) — показываем подписью: fromName это ЗАКАЗЧИК.
  const creators = await repo.cardCreators(rows.map((r: any) => r.id))
  return rows.map(o => ({
    ...o,
    createdBy: creators[o.id] || '',
    positions: (byCard[o.id] || []).map(p => ({ ...p, recipient: posRecipient(o, p) })),
    // Все получатели закупа (для подсказки/шторки) — в шапке показываем свёрнуто.
    recipients: o.kind === 'purchase' ? (recByCard[o.id] || []) : [],
    docNumber: o.linkedDocId ? (docNum[o.linkedDocId] || '') : '',
    docDate: o.linkedDocId ? (docDay[o.linkedDocId] || '') : '',
    paidTotal: o.linkedDocId ? (paidByDoc[o.linkedDocId] || 0) : 0,   // всего оплачено (для остатка долга)
    paidBy: o.linkedDocId ? (paidAccs[o.linkedDocId] || []) : [],     // на какие счета легли деньги чека
    returnedSum: retSum[o.id] || 0,
    returnedByPos: retByPos[o.id] || {},
    // Обмен: сумма ушедшего обменом (входит в returnedSum — вычитаем, чтобы не считать возвратом)
    exchangeSum: exchSum[o.id] || 0,
    exchangeDate: exchDate[o.id] || '',
    exchangeIn: exchIn[o.id] || [],
    exchangeOut: exchOut[o.id] || [],
    // Пункт назначения: продажа → клиент-получатель; закуп → заказчик связанной продажи,
    // а если закуп «в запас» — склад назначения.
    toName: o.kind === 'purchase' ? purchaseTo(o) : (o.contactId ? (cagName[o.contactId] || '') : ''),
  }))
}

// Заявки (все экраны или один) с позициями — для доски/админки.
export async function listOrders(orgId: string, screen?: string) {
  return withPositions(screen ? await repo.listByScreen(orgId, screen) : await repo.listByOrg(orgId))
}

// Карточки для кабинета филиала (правило двух плеч): те, где филиал — поставщик
// (leg=1, «проходят через него»). Филиал в своей отдельной орг видит ещё и карточки
// своей организации. Так поставщик-филиал получает карточку к себе.
// target — филиал «от имени» (resolveTarget): {name, orgId}. Так админ видит кабинет филиала
// именно как этот филиал (его орг + его карточки), а не под своей HQ-сессией.
export async function listForBranch(target: { id?: string; name: string; orgId: string; contragentId?: string | null }) {
  const ids = new Set<string>(await repo.orderIdsBySupplierName(target.name))
  // Карточки, где поставщик = контрагент-владелец кабинета (надёжнее имени).
  if (target.contragentId) for (const id of await repo.orderIdsBySupplierId(target.contragentId)) ids.add(id)
  const { db } = await import('../lib/db')
  const { organizations } = await import('../db/schema')
  const { eq } = await import('drizzle-orm')
  const [org] = await db.select({ kind: organizations.kind }).from(organizations).where(eq(organizations.id, target.orgId)).limit(1)
  // Карточки СВОЕЙ орг (прямые заказы мастера, продажи магазина) — видны целиком.
  const own = new Set<string>()
  if (org && org.kind !== 'hq') for (const o of await repo.listByOrg(target.orgId)) { own.add(o.id); ids.add(o.id) }
  // ЗАКАЗЫ, КОТОРЫЕ КАБИНЕТ ОФОРМИЛ САМ («＋ Новый» → в книгу головного) — для вкладки «Исходящие» (правило владельца
  // 01.12.2026). Видны целиком: это его собственный заказ.
  if (target.id && org && org.kind !== 'hq') for (const o of await repo.listByFromIdOutsideOrg(target.id, target.orgId)) { own.add(o.id); ids.add(o.id) }
  const rows = await withPositions(await repo.ordersByIds(Array.from(ids)))

  // В ЧУЖОЙ карточке (книга головного) филиал видит ТОЛЬКО СВОИ позиции — те, где он поставщик.
  // Позиции с другим поставщиком везёт логист; на стол мастера они попадать не должны, иначе
  // карточка «от стола заказа» целиком уезжает в кабинет филиала.
  const nrm = (x?: string | null) => (x || '').trim().toLowerCase().replace(/ё/g, 'е')
  const mine = new Set<string>(target.contragentId ? [target.contragentId] : [])
  for (const c of (await refsRepo.listContragents()) as any[]) if (nrm(c.name) === nrm(target.name)) mine.add(c.id)
  const isMine = (p: any) => (p.supplierId ? mine.has(p.supplierId) : Number(p.leg) === 1)
  return rows.map((o: any) => own.has(o.id) ? o : { ...o, positions: (o.positions || []).filter(isMine) })
}

// Заявки клиента (кабинет): созданные им (fromId).
export async function listForClient(orgId: string, userId: string, contragentId?: string | null, viewerName?: string) {
  const rows: any[] = await repo.ordersForClient(orgId, userId, contragentId)
  // ОДИН ЗАКАЗ — ОДНА КАРТОЧКА (слово владельца 17.12.2026: «2 карточки-близнецы, как появилось — не знаю»). Мастер филиала
  // оформил заказ «в долг к головному» — у головного сразу встаёт заявка-основание (source='branch_done', мать —
  // карточка мастера) на того же заказчика. Заказчик видел обе: ЗК-287 и ПР-0709 на один и тот же товар. Основание
  // ему не показываем, пока в списке есть сама карточка мастера.
  const have = new Set(rows.map(r => String(r.id)))
  const list = rows.filter(r => !(r.source === 'branch_done' && r.parentCardId && have.has(String(r.parentCardId))))
  // Что заказчик убрал САМ (правка своей карточки), «минусом» не считаем: у кабинета филиала свои — все пользователи
  // его орг, у клиента головного — только он сам.
  const self = new Set<string>(viewerName ? [viewerName] : [])
  const org: any = await refsRepo.orgById(orgId)
  if (org && org.kind !== 'hq') {
    const { listUsers } = await import('../repositories/user.repo')
    for (const u of await listUsers() as any[]) if (String(u.orgId) === String(orgId)) self.add(String(u.name))
  }
  return attachGone(await withPositions(list), self)
}

// «МИНУС ПОЗИЦИЯ» (слово владельца 17.12.2026: «заказчик отправляет 14 позиций и получает 13 — должна быть надпись
// „1 позиция минус“ и её статус: в закупе, в рассмотрении или удалён»). К карточке заказчика дописываем, чего в ней
// уже нет против заказанного: позиции, уехавшие в карточку-продолжение «…-2» (закуп пришёл не весь, логист отложил,
// кусок провели отдельно), и удалённые (журнал). Только чтение.
export async function attachGone(cards: any[], self: Set<string> = new Set()) {
  if (!cards.length) return cards
  const { parseGone } = await import('../lib/posGone')
  const ids = cards.map(c => String(c.id))
  const [conts, hist] = await Promise.all([repo.continuationsOf(ids), repo.goneHistory(ids)])
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const contOf = new Map<string, any[]>()
  for (const id of ids) {
    const re = new RegExp('^' + esc(id) + '-\\d+$')
    const mine = (conts as any[]).filter(c => re.test(String(c.id)) && c.kind !== 'purchase')
    if (mine.length) contOf.set(id, mine)
  }
  const contIds = Array.from(new Set(Array.from(contOf.values()).flat().map(c => String(c.id))))
  const procRepo = await import('../repositories/procurement.repo')
  const [cPos, waiting] = await Promise.all([
    repo.positionsByCards(contIds),
    contIds.length ? procRepo.positionsWaitingProcure(contIds) : Promise.resolve(new Set<string>()),
  ])
  const nm = (p: any) => String(p.name1c || p.oral || '').trim()
  return cards.map(c => {
    const gone: any[] = []
    const ownIds = new Set((c.positions || []).map((p: any) => String(p.id)))
    const have = new Set((c.positions || []).map((p: any) => nm(p).toLowerCase()))
    for (const k of contOf.get(String(c.id)) || []) {
      for (const p of (cPos as any[]).filter(x => String(x.cardId) === String(k.id))) {
        const state = k.isCancelled ? 'deleted'
          : p.status === 'Доставлено' || k.linkedDocId ? 'done'
          : k.status === 'Ждёт закупа' || (waiting as Set<string>).has(`${k.id}::${nm(p).toLowerCase()}`) ? 'buy'
          : k.screen === 'outgoing' ? 'road'
          : ['incoming', 'reception'].includes(k.screen) ? 'review' : 'done'
        gone.push({ name: nm(p), qty: Number(p.qty), unit: p.unit || 'шт', state, card: String(k.id),
          part: !!(p.originPosId && ownIds.has(String(p.originPosId))) || undefined })
      }
    }
    for (const h of (hist as any[]).filter(x => String(x.cardId) === String(c.id))) {
      if (self.has(String(h.userName || ''))) continue
      const g = parseGone(h.detail)
      // Старые записи журнала без имени («Позиция удалена») не показываем — нечего назвать. Позицию, которую убрали
      // и тут же завели заново (правка), минусом не считаем: товар с тем же именем в карточке есть.
      if (!g || have.has(g.name.trim().toLowerCase())) continue
      gone.push({ name: g.name, qty: g.qty, unit: g.unit, state: 'deleted', by: h.userName || undefined })
    }
    if (!gone.length) return c
    const minus = gone.filter(g => !g.part).length
    return { ...c, gone, goneCount: minus, orderedCount: (c.positions || []).length + minus }
  })
}

// «Провести все»: карточки К учёту (кроме отложенных) → в бухгалтерию.
export async function postAllToBook(orgId: string) {
  const r = await repo.postAllAccounting(orgId)
  return { ok: true, count: r.length }
}

// Назначить логиста (resp) всем позициям карточки — Стол приёмки.
export async function assignLogist(cardId: string, respUserId: string, actor?: Session | null) {
  await repo.updatePositionsByCard(cardId, { respUserId })
  await repo.insertHistory({ cardId, action: 'assignLogist', detail: 'Логист назначен всем позициям', userName: actor?.name || 'Система' })
  return { ok: true }
}

// Обновить статус позиции (или всех). Логист возит: В работе→В пути→Доставлено.
// Когда все позиции доставлены — карточка готова к учёту (toacc), иначе — «В работе».
export async function setPositions(cardId: string, posId: string | undefined, status: string, actor?: Session | null, date?: string, opts?: { shipNow?: boolean }) {
  // РАБОЧАЯ ДАТА: логист отмечает доставку прошедшим днём — этим же днём ложится отметка
  // «доставлено» и проводится накладная/цепочка (правило владельца 18.11.2026).
  const wd = date && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today() ? date : undefined
  const deliveredAt = wd ? stampOf(wd) : new Date()
  if (posId) await repo.updatePosition(posId, { status })
  else await repo.updatePositionsByCard(cardId, { status })

  const positions = await repo.positionsByCard(cardId)
  // «Всё доставлено» считаем по позициям, которые ВОЗИТ ЛОГИСТ (leg=2). Позиции leg=1
  // (производство филиала) логист не доставляет — они идут своим циклом (кабинет мастера),
  // и не должны навсегда блокировать проводку приходной/расходной.
  const deliverable = positions.filter(p => Number(p.leg) !== 1)
  const base = deliverable.length ? deliverable : positions
  const allDelivered = base.length > 0 && base.every(p => p.status === 'Доставлено')
  const [order] = await repo.getOrder(cardId)
  // При доставке — авто-строка в смену логиста (собирается «Доставлено» → отчёт).
  if (status === 'Доставлено' && order) {
    const delivered = posId ? positions.filter(p => p.id === posId) : positions
    for (const p of delivered) { try { await addDeliveryToShift(order.orgId, p, order, date) } catch {} }
  }
  if (allDelivered) {
    // Как в 1С: на полной доставке сразу проводим документ (приходная/расходная).
    // Успех → postOrderInvoice сам ставит screen='bookkeeping' (карточка проведена, в Бухгалтерии).
    // Стадии «К учёту» в нормальном потоке нет.
    let posted = !!(order && order.linkedDocId)
    if (order && !order.linkedDocId) {
      if ((order as any).pendingDebtHead && order.kind !== 'purchase') {
        // «Долг к головному» был только помечен — теперь, на доставке, проводим ЦЕПОЧКУ
        // (расходная производителя → зеркало головного → продажа головного клиенту + долг)
        // с ФИНАЛЬНЫМИ кол-вами (правки логиста уже в позициях).
        try {
          await repo.updateOrder(cardId, { delivered: deliveredAt, pendingDebtHead: false } as any)
          const { payCard } = await import('./cashier.service')
          const r: any = await payCard(cardId, { cash: 0, kaspi: 0, qr: 0, change: 0, changeFrom: '', finalize: true, date: wd, chainRequired: true } as any, actor)
          posted = !!(r && r.ok)
          // Цепочка не прошла (нет цен и т.п.) — пометку возвращаем: иначе «Провести» из «К учёту» выписал бы
          // обычную расходную прямо на заказчика, минуя головного.
          if (!posted) {
            await repo.updateOrder(cardId, { pendingDebtHead: true } as any)
            await repo.insertHistory({ cardId, action: 'chainFail', detail: `⚠ Цепочка «долг к головному» не проведена: ${r?.error || 'ошибка проводки'}`, userName: actor?.name || 'Система' })
          }
        } catch (e) { console.error('deliver chain', cardId, e) }
      } else {
        try { const { postOrderInvoice } = await import('./invoice.service'); const r = await postOrderInvoice(cardId, actor, wd, opts); posted = !!(r && r.ok) } catch (e) { console.error('deliver post', cardId, e) }
      }
    }
    // Провести не удалось (нет 1С-товара/поставщика) → карточка видна в «К учёту» как мост-просмотр.
    if (!posted) await repo.updateOrder(cardId, { screen: 'accounting', status: 'К учёту', toacc: true, delivered: deliveredAt })
    // Задним числом: отметка о доставке ставится тем же днём (иначе карточка проведена, а дня
    // доставки у неё нет — отчёты и фильтры по дню её не видят).
    else if (wd) await repo.updateOrder(cardId, { delivered: deliveredAt } as any)
  } else {
    // Откат авто-доставленной карточки — обратно в Исходящие.
    await repo.updateOrder(cardId, { delivered: null, toacc: false, status: 'В работе',
      ...(order && order.screen === 'incoming' && order.toacc ? { screen: 'outgoing' } : {}) })
  }
  await repo.insertHistory({
    cardId, action: 'updatePos',
    detail: posId ? `Позиция → ${status}` : `Все позиции → ${status}`,
    userName: actor?.name || 'Система',
  })
  return { ok: true, allDelivered }
}

// Открыть доставленную карточку для правки (логист нашёл ошибку в кол-ве/товаре ПОСЛЕ доставки):
// сторнируем всю цепочку (расходная + зеркало головного + продажа заказчику), возвращаем карточку
// к логисту в редактируемое состояние и помечаем «есть изменение» (жёлтая, видна логисту и админу).
export async function reopenForEdit(cardId: string, actor?: Session | null) {
  const [order] = await repo.getOrder(cardId)
  if (!order) return { ok: false as const, error: 'Заявка не найдена' }
  if (!order.linkedDocId) return { ok: false as const, error: 'Карточка не проведена — правьте обычным способом' }
  const kind = ((await sqlClientOrgKind(order.orgId)) || '')
  const wasChain = kind === 'producer_seller' && (order.payment === 'Долг' || order.payment === 'Частично')
  const { unpostSale } = await import('./cashier.service')
  const r = await unpostSale(cardId, actor)
  // нормализуем к литеральному {ok:false, error} — иначе чужой тип ломает сужение union у dispatchAction
  if (!r.ok) return { ok: false as const, error: (r as any).error || 'Не удалось сторнировать' }
  await repo.updatePositionsByCard(cardId, { status: 'В работе' })
  await repo.updateOrder(cardId, { screen: 'outgoing', status: 'В работе', isChanged: true, changeText: 'Правка после доставки — подтвердите', delivered: null, ...(wasChain ? { pendingDebtHead: true } : {}) } as any)
  await repo.insertHistory({ cardId, action: 'reopenEdit', detail: 'Открыто для правки после доставки — цепочка сторнирована', userName: actor?.name || 'Система' })
  return { ok: true as const }
}

// Подтвердить правку: пометить всё доставленным → цепочка переподнимается с новыми значениями,
// жёлтая метка «есть изменение» снимается.
export async function confirmChange(cardId: string, actor?: Session | null) {
  const [order] = await repo.getOrder(cardId)
  if (!order) return { ok: false as const, error: 'Заявка не найдена' }
  await setPositions(cardId, undefined, 'Доставлено', actor)
  await repo.updateOrder(cardId, { isChanged: false, changeText: '' } as any)
  await repo.insertHistory({ cardId, action: 'confirmChange', detail: 'Изменение подтверждено — цепочка переподнята', userName: actor?.name || 'Система' })
  return { ok: true as const }
}

async function sqlClientOrgKind(orgId: string): Promise<string> {
  const o = await refsRepo.orgById(orgId)
  return (o as any)?.kind || ''
}

// Публичный трекинг: статус заявки по номеру (этап, позиции, детали, история).
const STAGE_BY_SCREEN: Record<string, number> = { incoming: 1, reception: 2, outgoing: 3, accounting: 4, bookkeeping: 5, archive: 5 }
export async function track(id: string) {
  const card = await getCard(id)
  if (!card) return null
  const o = card.order
  const positions = card.positions.map((p: any) => ({ id: p.id, name: p.name1c || p.oral || '—', qty: Number(p.qty), unit: p.unit, status: p.status }))
  const done = positions.filter((p: any) => p.status === 'Доставлено').length
  const progress = positions.length ? Math.round((done / positions.length) * 100) : (o.screen === 'archive' || o.screen === 'bookkeeping' ? 100 : 0)
  const stage = o.toacc && o.screen === 'incoming' ? 4 : (STAGE_BY_SCREEN[o.screen] || 1)
  const details = [
    { k: 'Заказчик', v: o.fromName || '—' },
    { k: 'Тип', v: o.kind === 'purchase' ? 'Закуп' : 'Продажа' },
    { k: 'Создан', v: o.createdAt ? new Date(o.createdAt).toLocaleDateString('ru-RU') : '—' },
    ...(o.deadline ? [{ k: 'Срок', v: new Date(o.deadline).toLocaleDateString('ru-RU') }] : []),
  ]
  const history = card.history.map((h: any) => ({ action: h.detail || h.action, time: h.createdAt }))
  return {
    id: o.id, status: o.status, stage, progress,
    cancelled: o.isCancelled, cancelReason: o.cancelReason, legStage: null,
    positions, details, history,
  }
}

// Публичный запрос изменения по заявке (лид/клиент с трекинга).
export async function requestChange(cardId: string, text: string, phone?: string) {
  const [o] = await repo.getOrder(cardId)
  if (!o) return { ok: false as const, error: 'Заявка не найдена' }
  await repo.updateOrder(cardId, { isChanged: true, changeText: text || '', changePhone: phone || '' })
  await repo.insertHistory({ cardId, action: 'changeRequest', detail: `Запрос изменения: ${text}`, userName: 'Клиент (трекинг)' })
  try { const { notifyAdmins } = await import('./notifyHelpers'); await notifyAdmins(o.orgId, `⚡ Запрос изменения по ${cardId}: ${text.slice(0, 60)}`, cardId) } catch {}
  return { ok: true as const }
}

// Частичное обновление позиции (логист меняет поставщика/кол-во/имя). Непереданное не трогаем.
export async function updatePositionDetail(cardId: string, posId: string, patch: any, actor?: Session | null) {
  const blk = await editBlocked(cardId, actor); if (blk) return { ok: false as const, error: blk }
  const old = (await repo.positionsByCard(cardId)).find((p: any) => p.id === posId)
  // ИЗДЕЛИЕ — ТОЛЬКО С ЦВЕТОМ И СМ (правило 09.12.2026): проверяем, когда правят имя или ширину;
  // правка количества, цены, поставщика старую строку не трогает.
  if (patch.name1c !== undefined || patch.widthCm !== undefined) {
    const nm = patch.name1c !== undefined ? patch.name1c : ((old as any)?.name1c || (old as any)?.oral || '')
    const w = patch.widthCm !== undefined ? patch.widthCm : (old as any)?.widthCm
    const izdBad = izdelieError(nm, w); if (izdBad) return { ok: false as const, error: izdBad }
  }
  const set: Record<string, any> = {}
  if (patch.productId !== undefined) set.productId = patch.productId || null
  if (patch.name1c !== undefined) set.name1c = patch.name1c
  if (patch.oral !== undefined) set.oral = patch.oral
  if (patch.qty !== undefined) set.qty = String(patch.qty)
  if (patch.unit !== undefined) set.unit = patch.unit
  if (patch.price !== undefined) set.price = String(patch.price)
  if (patch.costPrice !== undefined) set.costPrice = String(Number(patch.costPrice) || 0)
  if (patch.transit !== undefined) set.transit = !!patch.transit
  if (patch.widthCm !== undefined) set.widthCm = patch.widthCm != null && patch.widthCm !== '' ? String(patch.widthCm) : null
  const ringAfter = !!patch.supplierId   // поставщиком строки поставили кого-то — если это кабинет производителя, позвоним
  if (patch.supplierId !== undefined) { set.supplierId = patch.supplierId || null; set.leg = await legForSupplier(patch.supplierId || null); if (patch.supplierId && await repo.supplierIsTransit(patch.supplierId)) set.transit = true }   // сквозной поставщик (Базар Нипа) → авто-сквозная
  if (patch.respUserId !== undefined) set.respUserId = patch.respUserId || null
  if (patch.status !== undefined) set.status = patch.status
  if (patch.payment !== undefined) set.payment = patch.payment
  if (patch.deadline !== undefined) set.deadline = patch.deadline ? new Date(patch.deadline) : null
  if (Object.keys(set).length) await repo.updatePosition(posId, set)

  // ── СМЕНА ТОВАРА В ПОЗИЦИИ ────────────────────────────────────────────────────
  // Позиция — якорь (на её id висят строки накладных и возвраты), товар — атрибут сверху.
  // Но связь автозакупа (procurement_links) держится на ИМЕНИ товара: после подмены старая
  // запись зависает и продажа считается закупленной по прежнему товару. Снимаем её —
  // потребность пересчитается на новый товар. Проведённый документ НЕ трогаем: в нём
  // остаётся то, что реально отгрузили (и возврат берёт состав именно оттуда).
  const nrmNm = (x?: string | null) => (x || '').trim().toLowerCase().replace(/ё/g, 'е')
  const oldName = (old as any)?.name1c || ''
  const newName = set.name1c !== undefined ? set.name1c : oldName
  const swapped = !!old && (nrmNm(newName) !== nrmNm(oldName) || (set.productId !== undefined && (set.productId || null) !== ((old as any).productId || null)))
  let detail = 'Позиция изменена'
  if (swapped) {
    try { const procRepo = await import('../repositories/procurement.repo'); await procRepo.deleteLinksBySaleProduct(cardId, oldName) } catch { /* связи могло не быть */ }
    const [card] = await repo.getOrder(cardId)
    const posted = !!card?.linkedDocId
    detail = `Товар: «${oldName}» → «${newName}»${posted ? ' · ⚠ накладная уже проведена — в ней остался прежний товар' : ''}`
  }
  await repo.insertHistory({ cardId, action: 'updatePosDetail', detail, userName: actor?.name || 'Система' })
  if (ringAfter && patch.supplierId !== old?.supplierId) { try { const { ringBranchForCard } = await import('./branchCall.service'); await ringBranchForCard(cardId) } catch (e) { console.error('ring', cardId, e) } }
  // Оповещение об изменении: кол-во / цена / наименование (в чат + логисту).
  const nm = old?.name1c || old?.oral || 'позиция'
  const ch: string[] = []
  if (patch.qty !== undefined && Number(patch.qty) !== Number(old?.qty || 0)) ch.push(`кол-во ${Number(old?.qty) || 0}→${Number(patch.qty) || 0} ${old?.unit || 'шт'}`)
  if (patch.price !== undefined && Number(patch.price) !== Number(old?.price || 0)) ch.push(`цена ${Number(old?.price) || 0}→${Number(patch.price) || 0}`)
  if (patch.name1c !== undefined && patch.name1c && patch.name1c !== old?.name1c) ch.push(`наим. → ${patch.name1c}`)
  if (patch.payment !== undefined && patch.payment !== old?.payment) ch.push(`оплата → ${patch.payment || '—'}`)
  if (ch.length) await notifyCardChange(cardId, `✏️ ${nm}: ${ch.join(', ')}`, actor)
  return { ok: true }
}

// ── Производство: этапы мастера живут в prod_phase ───────────────────────────
// Старый поток раскроя (setProdStage: '' → cut → bent, статусы «Распил»/«Листогиб»)
// удалён — он писал статус мимо prod_phase, из-за чего карточки застревали вне стола
// мастера. Актуальная цепочка: produceAccept → produceStart → produceReady → send.

// Отправка логисту (кабинет мастера): целиком или частями. Выбранные производственные
// позиции (leg=1) → leg=2 (их видит логист), карточка → экран «Исходящие». Когда leg=1
// позиций не осталось — карточка «Отправлено» (prodPhase=sent) уходит из стола мастера.
// posIds пуст/не задан → отправить все производственные позиции (целиком).
export const PICKUP_STATUS = 'Забрано (Самовывоз)'
// Отправка логисту (или самовывоз). pickup=true → покупатель забрал сам: позиции всё равно
// уходят в Исходящие (к логисту в отчёт), но со статусом «Забрано (Самовывоз)» — доставки нет.
export async function sendPositions(cardId: string, posIds: string[] | undefined, actor?: Session | null, opts?: { pickup?: boolean }) {
  const pickup = !!opts?.pickup
  const [order] = await repo.getOrder(cardId)
  if (!order) return { ok: false as const, error: 'Заявка не найдена' }
  const positions = await repo.positionsByCard(cardId)
  const leg1 = positions.filter((p: any) => Number(p.leg) === 1)
  if (!leg1.length) return { ok: false as const, error: 'Нечего отправлять' }
  const wantAll = !posIds || !posIds.length
  const targets = wantAll ? leg1 : leg1.filter((p: any) => posIds!.includes(p.id))
  if (!targets.length) return { ok: false as const, error: 'Не выбраны позиции' }
  for (const p of targets) await repo.updatePosition(p.id, pickup ? { leg: 2, status: PICKUP_STATUS } : { leg: 2 })
  const remaining = leg1.length - targets.length
  const patch: Record<string, any> = { screen: 'outgoing', block: '' }
  if (remaining <= 0) { patch.status = pickup ? PICKUP_STATUS : 'Отправлено'; patch.prodPhase = 'sent' }
  await repo.updateOrder(cardId, patch)
  // Самовывоз — авто-строка в отчёт логиста (как доставка, но помечена самовывозом статусом).
  if (pickup) { for (const p of targets) { try { await addDeliveryToShift(order.orgId, { ...p, status: PICKUP_STATUS }, order) } catch {} } }
  await repo.insertHistory({
    cardId, action: pickup ? 'producePickup' : 'produceSend',
    detail: pickup
      ? `Забрано (самовывоз)${targets.length && !wantAll ? `: ${targets.length} поз.` : ''}`
      : remaining <= 0
        ? `Отправлено логисту${targets.length && !wantAll ? `: ${targets.length} поз.` : ''}`
        : `Отправлено логисту частично: ${targets.length} поз. (осталось ${remaining})`,
    userName: actor?.name || 'Система',
  })
  return { ok: true as const, sent: targets.length, remaining }
}

// Сплит большой карточки: выбранные позиции → НОВАЯ карточка (тот же заказчик), из исходной
// удаляются. Новая карточка = заказ мастера (ЗК-код), сразу на столе (prodPhase=accepted).
// Нужно оставить хотя бы одну позицию в исходной (иначе это не сплит, а переименование).
export async function splitCard(cardId: string, posIds: string[], actor?: Session | null) {
  const [order] = await repo.getOrder(cardId)
  if (!order) return { ok: false as const, error: 'Заявка не найдена' }
  const positions = await repo.positionsByCard(cardId)
  const move = positions.filter((p: any) => posIds?.includes(p.id))
  if (!move.length) return { ok: false as const, error: 'Не выбраны позиции' }
  if (move.length >= positions.length) return { ok: false as const, error: 'Оставьте хотя бы одну позицию в исходной карточке' }

  const newId = prodOrderNumber(await repo.nextProdSeq())
  const newOrder: any = {
    id: newId, orgId: order.orgId, kind: order.kind, screen: 'reception', block: '',
    status: 'Принял', prodPhase: 'accepted', source: order.source || 'admin_manual',
    fromName: order.fromName || '', fromId: order.fromId ?? null, contactId: order.contactId ?? null,
    specProjectId: order.specProjectId ?? null,
    comment: order.comment || '', payment: order.payment || '', leg: order.leg ?? 2,
    trackingLink: encodeURIComponent(newId),
  }
  const newPositions = move.map((p: any, idx: number) => ({
    id: `${newId}-P${idx + 1}`, cardId: newId, originPosId: p.id, productId: p.productId ?? null,
    name1c: p.name1c, oral: p.oral, qty: String(p.qty), unit: p.unit, price: String(p.price),
    costPrice: String((p as any).costPrice ?? 0),
    transit: !!(p as any).transit,
    widthCm: p.widthCm != null ? String(p.widthCm) : null,
    respUserId: p.respUserId ?? null, supplierId: p.supplierId ?? null, payment: p.payment || '',
    recipientId: (p as any).recipientId ?? null,           // получатель строки едет вместе с ней
    salePrice: String((p as any).salePrice ?? 0),
    specItemId: p.specItemId ?? null, leg: p.leg ?? 1, status: p.status || 'В работе',
  }))
  const history = { cardId: newId, action: 'split', detail: `Создана из ${cardId} (${move.length} поз.)`, userName: actor?.name || 'Система' }
  await repo.insertOrderPosting(newOrder, newPositions, history)
  for (const p of move) await repo.deletePosition(p.id)
  await repo.insertHistory({ cardId, action: 'split', detail: `Вынесено в ${newId}: ${move.length} поз.`, userName: actor?.name || 'Система' })
  return { ok: true as const, id: newId, moved: move.length }
}

// ⏸ ОТЛОЖЕНО (правило владельца 26.11.2026). На доске логиста позицию можно отметить «отложено»:
// при «Закуплено» / «Продано / Доставлено» она не едет дальше, а остаётся в своей колонке. Накладная
// выписывается только когда доставлена ВСЯ карточка, поэтому отложенное выносим в КАРТОЧКУ-ПРОДОЛЖЕНИЕ
// («{номер}-2»): та же орг, вид, экран, заказчик, поставщики, корень цепочки, мать (ПРД → ЗКП), «долг к
// головному» — всё как у исходной, только без накладной, оплат и скидки. Исходная карточка с доставленным
// проводится сразу (своя накладная), продолжение — своей накладной, когда довезут. Уже проведённую
// карточку не трогаем. Связи автозакупа (procurement_links) остаются у исходной.
export async function deferPositions(cardId: string, posIds: string[], actor?: Session | null, why?: string) {
  const [order]: any[] = await repo.getOrder(cardId)
  if (!order) return { ok: false as const, error: 'Карточка не найдена' }
  if (order.isCancelled) return { ok: false as const, error: 'Карточка отменена' }
  if (order.linkedDocId) return { ok: false as const, error: 'Карточка уже проведена — сначала верните её назад' }
  const positions: any[] = await repo.positionsByCard(cardId)
  const open = positions.filter(p => p.status !== 'Доставлено')
  const move = open.filter(p => (posIds || []).includes(p.id))
  if (!move.length) return { ok: false as const, error: 'Не отмечено, что отложить' }
  if (move.length >= positions.length) return { ok: false as const, error: 'Отложены все позиции — проводить нечего' }
  // Номер продолжения считаем от КОРНЯ: дробится уже продолжение (ЗП-0075-301126-2) — следующее будет …-3, а не …-2-2.
  const root = String(order.rootCardId || '')
  const base = root && cardId.startsWith(root + '-') && /^\d+$/.test(cardId.slice(root.length + 1)) ? root : cardId
  let newId = base + '-2'
  for (let n = 3; n < 100; n++) { const [ex] = await repo.getOrder(newId); if (!ex) break; newId = base + '-' + n }
  const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = order
  const newOrder: any = {
    ...rest, id: newId, linkedDocId: null, delivered: null, posted1c: false, invoice: false, fact: false, toacc: false,
    isChanged: false, changeText: '', changePhone: '', clientKey: '', trackingLink: encodeURIComponent(newId),
    paidCash: '0', paidKaspi: '0', paidQr: '0', changeSum: '0', discountSum: '0', discountPct: '0',
    rootCardId: order.rootCardId || order.id,
  }
  const names = move.map(p => p.name1c).join(', ')
  const who = actor?.name || 'Система'
  // Связи автозакупа (заявки заказчиков под этот закуп) переезжают вместе с товаром — кроме товара,
  // который остался и в исходной карточке (тогда заявка по-прежнему за ней).
  const nm = (p: any) => String(p.name1c || p.oral || '').trim().toLowerCase()
  const moveIds = new Set(move.map(p => p.id))
  const stay = new Set(positions.filter(p => !moveIds.has(p.id)).map(nm))
  const linkNames = Array.from(new Set(move.map(nm).filter(n => n && !stay.has(n))))
  await repo.insertDeferCard(newOrder, cardId, move.map(p => p.id),
    { cardId: newId, action: 'defer', detail: (why || '⏸ Отложено') + ' из ' + cardId + ': ' + names, userName: who },
    { cardId, action: 'defer', detail: (why || '⏸ Отложено') + ' в ' + newId + ' (' + move.length + ' поз.): ' + names, userName: who },
    linkNames)
  return { ok: true as const, id: newId, moved: move.length }
}

// Удалить позицию карточки (стол приёмки).
export async function deletePosition(cardId: string, posId: string, actor?: Session | null) {
  const blk = await editBlocked(cardId, actor); if (blk) return { ok: false as const, error: blk }
  // Правило: в карточке всегда ≥1 позиция. Последнюю удалять нельзя (пустая карточка = баг).
  const n = await repo.countPositions(cardId)
  if (n <= 1) return { ok: false as const, error: 'Нельзя удалить последнюю позицию — в карточке должна остаться хотя бы одна (отмените всю карточку)' }
  const gonePos: any = (await repo.positionsByCard(cardId) as any[]).find(p => String(p.id) === String(posId))
  await repo.deletePosition(posId)
  const { goneDetail } = await import('../lib/posGone')
  await repo.insertHistory({ cardId, action: 'deletePos', detail: gonePos ? goneDetail(gonePos.name1c || gonePos.oral, gonePos.qty, gonePos.unit) : 'Позиция удалена', userName: actor?.name || 'Система' })
  return { ok: true }
}

// Обновить карточку (получатель/срок/коммент/проект) — стол приёмки.
export async function updateCard(cardId: string, patch: any, actor?: Session | null) {
  const blk = await editBlocked(cardId, actor); if (blk) return { ok: false as const, error: blk }
  const [old] = await repo.getOrder(cardId)
  const set: Record<string, any> = {}
  if (patch.contactId !== undefined) set.contactId = patch.contactId || null
  if (patch.deadline !== undefined) set.deadline = patch.deadline ? new Date(patch.deadline) : null
  if (patch.comment !== undefined) set.comment = patch.comment
  if (patch.phone !== undefined) set.phone = patch.phone
  if (patch.specProjectId !== undefined) set.specProjectId = patch.specProjectId || null
  if (patch.transit !== undefined) set.transit = !!patch.transit
  if (patch.transitAgent !== undefined) set.transitAgent = String(patch.transitAgent || '')
  if (patch.payment !== undefined) set.payment = patch.payment || ''
  // Долг к головному: карточка помечается, расходная-цепочка проведётся на доставке логистом
  // (см. [[debt-to-head-on-delivery]]). Цены в такой карточке — по прайсу головного.
  if (patch.debtHead !== undefined) {
    // На УЖЕ ПРОВЕДЁННОЙ карточке включать флаг бессмысленно: расходная выписана прямо на
    // заказчика, и сам флаг ничего не переносит — цепочка не поднимется (так и терялись
    // карточки Нипы). Сначала «Отменить продажу», потом долг к головному.
    if (patch.debtHead && !(old as any)?.pendingDebtHead && old?.linkedDocId)
      return { ok: false as const, error: 'Карточка уже проведена — сначала «Отменить продажу», затем ставьте «Долг к головному»' }
    // На карточке ГОЛОВНОГО (его закуп у филиала) пометка лишняя: головной там и так покупатель (04.12.2026).
    if (patch.debtHead && old && (old.kind === 'purchase' || (await refsRepo.orgById(old.orgId) as any)?.kind === 'hq'))
      return { ok: false as const, error: 'Это заказ головного — он и так идёт через «Адал Строй 2». Нажмите «К Адал Строй 2» или «Логисту»' }
    set.pendingDebtHead = !!patch.debtHead; if (patch.debtHead) set.payment = 'Долг'
    if (patch.debtHead) {
      try { const { ensurePendingHqOrder } = await import('./handover.service'); await ensurePendingHqOrder(cardId, actor) }
      catch (e) { console.error('pendingHqOrder', cardId, e) }
    } else {
      // пометку сняли — заявка «В ожидании» у головного больше не нужна (пока под ней нет накладной)
      try { const { dropPendingHqOrder } = await import('./handover.service'); await dropPendingHqOrder(cardId, actor, 'филиал снял «долг к головному»') }
      catch (e) { console.error('dropPendingHq', cardId, e) }
    }
  }
  if (Object.keys(set).length) await repo.updateOrder(cardId, set)
  await repo.insertHistory({ cardId, action: 'updateCard', detail: 'Карточка обновлена', userName: actor?.name || 'Система' })
  // Оповещение об изменении карточки: комментарий / срок (в чат + логисту).
  if (patch.comment !== undefined && (patch.comment || '') !== (old?.comment || '')) await notifyCardChange(cardId, `💬 Комментарий: ${String(patch.comment || '').slice(0, 100) || '—'}`, actor)
  else if (patch.deadline !== undefined) await notifyCardChange(cardId, `📅 Срок изменён`, actor)
  return { ok: true }
}

// Добавить позицию к карточке (логист/филиал).
export async function addPosition(cardId: string, i: any, actor?: Session | null) {
  const blk = await editBlocked(cardId, actor); if (blk) return { ok: false as const, error: blk }
  // ИЗДЕЛИЕ — ТОЛЬКО С ЦВЕТОМ И СМ (правило владельца 09.12.2026)
  const izdBad = izdelieError(i?.name1c || i?.oral, i?.widthCm); if (izdBad) return { ok: false as const, error: izdBad }
  const n = await repo.nextPosSeq(cardId) - 1   // максимум занятых номеров, не количество: после удаления строки count даёт дубль PK
  // Плечо новой позиции: по поставщику. Без поставщика — как у соседей по карточке: в заказе
  // мастера они производственные (leg=1), и новая позиция должна уехать логисту вместе с ними.
  // ПОЗИЦИЮ ДОБАВИЛ КАБИНЕТ ПРОИЗВОДИТЕЛЯ В ЧУЖУЮ КАРТОЧКУ (слово владельца 23.12.2026: «почему даже чека нету у
  // листагиба»). Мастер Нипы дописал в закуп головного ЗКП-0045-231226 «J - профиль 7024» и «Нар. угол (пр) 7024» —
  // строки встали БЕЗ поставщика: на доске логиста они ушли в «ждёт поставщика», а «Закуплено» по куску Нипы их не
  // брало. Кто дописал из кабинета производителя — тот и поставщик: мост на его орг в книге карточки.
  if (!i.supplierId && actor?.orgId) {
    const [ord]: any[] = await repo.getOrder(cardId)
    if (ord && String(ord.orgId) !== String(actor.orgId)) {
      const org: any = await refsRepo.orgById(actor.orgId)
      if (org?.kind === 'producer_seller') {
        const { contragentByOrgRef } = await import('../repositories/document.repo')
        const [bridge]: any[] = await contragentByOrgRef(String(ord.orgId), String(actor.orgId))
        if (bridge?.id) i = { ...i, supplierId: bridge.id }
      }
    }
  }
  let leg = await legForSupplier(i.supplierId ?? null)
  if (!i.supplierId) {
    const siblings = await repo.positionsByCard(cardId)
    if (siblings.some((p: any) => Number(p.leg) === 1)) leg = 1
  }
  // Ответственный логист: явный → у соседей → логист по умолчанию орг карточки.
  let resp = i.respUserId ?? null
  if (!resp) {
    const sib = await repo.positionsByCard(cardId)
    resp = (sib.find((p: any) => p.respUserId)?.respUserId) ?? null
    if (!resp) { const [ord] = await repo.getOrder(cardId); if (ord) resp = await settingsRepo.orgDefaultLogist(ord.orgId) }
  }
  const [p] = await repo.insertPosition({
    id: `${cardId}-P${n + 1}`, cardId, productId: i.productId ?? null,
    name1c: i.name1c || '', oral: i.oral || i.name1c || '', qty: String(i.qty || 0), unit: i.unit || 'шт',
    price: String(i.price || 0), widthCm: i.widthCm != null ? String(i.widthCm) : null,
    supplierId: i.supplierId ?? null, respUserId: resp,
    leg, status: 'В работе',
  })
  await repo.insertHistory({ cardId, action: 'addPos', detail: `Добавлена позиция: ${i.name1c || ''}`, userName: actor?.name || 'Система' })
  // Оповещение об изменении состава: в чат карточки + сигнал логистам/админам.
  await notifyCardChange(cardId, `➕ Добавлена позиция: ${i.name1c || i.oral || 'позиция'} — ${Number(i.qty) || 0} ${i.unit || 'шт'}`, actor)
  return { ok: true, position: p }
}

// Маршрут карточки для модалки «Связки» (граф-дерево пути). Строится из стадий (screen)
// + журнала (orderHistory) + связей закуп↔продажа. Узлы: done/current/pending/returned.
// Финансы — узел «Оплата» (pending), расширяемо когда появятся оплаты.
export async function cardRoute(cardId: string) {
  const [o] = await repo.getOrder(cardId)
  if (!o) return null
  const positions = await repo.positionsByCard(cardId)
  const hist = (await repo.historyByCard(cardId)).slice().reverse() // asc по времени
  const findH = (...acts: string[]) => hist.find((h: any) => acts.includes(h.action))
  const lastH = (pred: (h: any) => boolean) => [...hist].reverse().find(pred)
  const purchase = o.kind === 'purchase'

  // Текущая стадия (уровень) по screen/флагам.
  const cur = o.screen === 'archive' ? 5
    : o.screen === 'bookkeeping' ? 5
    : o.linkedDocId ? 4
    : (o.screen === 'incoming' && o.toacc) ? 3
    : o.screen === 'outgoing' ? 2
    : o.screen === 'reception' ? 1 : 0

  const STAGES = [
    { key: 'created', label: 'Создана', h: findH('create') },
    { key: 'reception', label: 'Приёмка', h: findH('accept') },
    { key: 'outgoing', label: purchase ? 'Закуп в работе' : 'Исходящие', h: findH('process', 'logistAccept', 'branchForward', 'finalizePurchase') },
    { key: 'delivered', label: purchase ? 'Приход на склад' : 'Доставлено', h: lastH((h: any) => h.action === 'updatePos' && /Доставлено/i.test(h.detail || '')) || findH('markAll') },
    { key: 'invoice', label: purchase ? 'Приходная накладная' : 'Расходная накладная', h: findH('invoice') },
    { key: 'book', label: 'Бухгалтерия', h: findH('sendAcc', 'post1c') },
  ]

  const nodes: any[] = STAGES.map((s, i) => ({
    id: i, level: i, lane: 0, label: s.label, key: s.key,
    state: i < cur ? 'done' : i === cur ? 'current' : 'pending',
    at: s.h?.createdAt || null, user: s.h?.userName || null, detail: s.h?.detail || null,
  }))
  // Узел финансов — на будущее (pending).
  nodes.push({ id: 6, level: 6, lane: 0, label: 'Оплата', key: 'payment', state: 'pending', at: null, user: null, detail: 'Финансовый модуль — позже' })
  const edges: any[] = []
  for (let i = 0; i < 6; i++) edges.push({ from: i, to: i + 1, kind: 'normal' })

  let nid = 100
  // Плечо филиала (два плеча): если карточка проходила через филиал.
  const branchH = findH('branchAccept')
  if (branchH) {
    nodes.push({ id: nid, level: 1, lane: -1, label: 'Филиал (плечо 1)', key: 'branch', state: 'done', at: branchH.createdAt, user: branchH.userName, detail: branchH.detail })
    edges.push({ from: 1, to: nid, kind: 'normal' }); edges.push({ from: nid, to: 2, kind: 'normal' }); nid++
  }
  // Возвраты — отдельные узлы со стрелкой назад.
  hist.filter((h: any) => ['returnOut', 'returnToReception', 'branchRecall'].includes(h.action)).forEach((h: any, k: number) => {
    nodes.push({ id: nid, level: 2, lane: 1 + k, label: 'Возврат', key: 'returned', state: 'returned', at: h.createdAt, user: h.userName, detail: h.detail })
    edges.push({ from: nid, to: 0, kind: 'return' }); nid++
  })
  // Отмена.
  const cancelH = findH('cancel')
  if (cancelH) { nodes.push({ id: nid, level: cur, lane: -1, label: 'Отменён', key: 'returned', state: 'returned', at: cancelH.createdAt, user: cancelH.userName, detail: cancelH.detail }); edges.push({ from: 0, to: nid, kind: 'return' }); nid++ }

  // Связка закуп↔продажа (procurementLinks) — ветки «откуда/куда товар».
  try {
    const { db } = await import('../lib/db')
    const { procurementLinks } = await import('../db/schema')
    const { eq } = await import('drizzle-orm')
    const rows = purchase
      ? await db.select().from(procurementLinks).where(eq(procurementLinks.purchaseCardId, cardId))
      : await db.select().from(procurementLinks).where(eq(procurementLinks.saleCardId, cardId))
    const linkedIds = Array.from(new Set(rows.map((r: any) => purchase ? r.saleCardId : r.purchaseCardId)))
    linkedIds.forEach((lid, k) => {
      nodes.push({ id: nid, level: 0, lane: -1 - k, label: (purchase ? '📄 Продажа ' : '🛒 Закуп ') + lid, key: 'link', state: 'done', at: null, user: null, detail: 'Связанная карточка', linkCardId: lid })
      edges.push({ from: nid, to: 0, kind: 'link' }); nid++
    })
  } catch { /* связи не критичны */ }

  const { lineAmount } = await import('../lib/lineAmount')
  const sum = positions.reduce((s: number, p: any) => s + lineAmount({ name: p.name1c || p.oral, qty: p.qty, price: p.price, widthCm: p.widthCm }), 0)
  // Суть: ОТ КОГО (поставщик) → КОМУ (покупатель).
  const cags = await refsRepo.listContragents()
  const cagName: Record<string, string> = {}; for (const c of cags as any[]) cagName[c.id] = c.name
  const supId = positions.find((p: any) => p.supplierId)?.supplierId
  const supplier = supId ? (cagName[supId] || '—') : (purchase ? '—' : 'Центр-Склад')
  const buyer = purchase ? 'Центр-Склад' : (o.contactId ? (cagName[o.contactId] || o.fromName || '—') : (o.fromName || '—'))

  // ── Цепочка (как листы закуп-отчёта): Поставщик → Товар (через Центр-Склад) → Заказчик ──
  // Много поставщиков/товаров/покупателей: клик по узлу «разлетает» его цепочку.
  const chNodes: any[] = [], chEdges: any[] = []
  const supNode: Record<string, string> = {}, prodTid: Record<string, string> = {}
  // Склад (Центр-Склад) — только ПЕРЕДАЁТ товар. Начинающий поставщик = тот, от кого товар пришёл на склад:
  // по связкам закуп↔продажа (точно), иначе по последним приходным накладным этого товара (пока не покроют кол-во).
  const isTransit = (n: string) => /склад/i.test(n || '')
  const origins = async (p: any): Promise<string[]> => {
    const prodName = (p.name1c || p.oral || '').trim().toLowerCase()
    try {
      const { db, sqlClient } = await import('../lib/db')
      const { procurementLinks } = await import('../db/schema')
      const { eq } = await import('drizzle-orm')
      const names: string[] = []
      const links: any[] = await db.select().from(procurementLinks).where(eq(procurementLinks.saleCardId, cardId))
      for (const l of links.filter(x => (x.product || '').trim().toLowerCase() === prodName)) {
        for (const pp of await repo.positionsByCard(l.purchaseCardId)) {
          if ((pp.name1c || pp.oral || '').trim().toLowerCase() === prodName && pp.supplierId) { const nm = cagName[pp.supplierId]; if (nm && !isTransit(nm) && !names.includes(nm)) names.push(nm) }
        }
      }
      if (names.length) return names
      const need = Number(p.qty) || 0
      const rows = await sqlClient`
        select c.name supplier, dl.qty::float qty from document_lines dl
        join documents d on d.id = dl.document_id join products pr on pr.id = dl.product_id
        join contragents c on c.id = d.contragent_id
        where d.type = 'purchase' and d.status <> 'cancelled' and lower(trim(pr.name)) = ${prodName}
          and d.org_id = (select id from organizations where kind = 'hq' and archived = false limit 1)   -- закупы головного: там внешние поставщики
        order by d.date desc, d.number desc limit 12` as unknown as Array<{ supplier: string; qty: number }>
      let got = 0
      for (const r of rows) { if (!isTransit(r.supplier) && !names.includes(r.supplier)) names.push(r.supplier); got += Number(r.qty) || 0; if (got >= need || names.length >= 3) break }
      return names
    } catch { return [] }
  }
  for (let i = 0; i < positions.length; i++) {
    const p: any = positions[i]
    const own = p.supplierId ? (cagName[p.supplierId] || '—') : (purchase ? '—' : 'Центр-Склад')
    let sNames: string[] = [own]
    let transit = false
    if (!purchase && isTransit(own)) { const o2 = await origins(p); transit = true; sNames = o2.length ? o2 : [own + ' (поставщик не определён)'] }
    const tid = 'T' + i
    chNodes.push({ id: tid, col: 1, kind: 'product', label: p.name1c || p.oral || '—', sub: `${Number(p.qty)} ${p.unit || 'шт'}` })
    for (const sName of sNames) {
      const sk = 'sup:' + sName.toLowerCase()
      if (!supNode[sk]) { supNode[sk] = 'S' + i + '_' + Object.keys(supNode).length; chNodes.push({ id: supNode[sk], col: 0, kind: 'supplier', label: sName }) }
      chEdges.push({ from: supNode[sk], to: tid })
    }
    prodTid[(p.name1c || p.oral || '').trim().toLowerCase()] = tid
  }
  try {
    const { db } = await import('../lib/db')
    const { procurementLinks } = await import('../db/schema')
    const { eq } = await import('drizzle-orm')
    const buyerNode: Record<string, string> = {}; let bi = 0
    if (purchase) {
      const rows: any[] = await db.select().from(procurementLinks).where(eq(procurementLinks.purchaseCardId, cardId))
      const saleIds = Array.from(new Set(rows.map(r => r.saleCardId)))
      const sales = await repo.ordersByIds(saleIds)
      const sName: Record<string, string> = {}; for (const s of sales as any[]) sName[s.id] = s.fromName || s.id
      for (const l of rows) {
        const bn = sName[l.saleCardId] || l.saleCardId
        const bk = 'buy:' + bn.toLowerCase()
        if (!buyerNode[bk]) { buyerNode[bk] = 'B' + (bi++); chNodes.push({ id: buyerNode[bk], col: 2, kind: 'buyer', label: bn }) }
        const tid = prodTid[(l.product || '').trim().toLowerCase()]
        if (tid) chEdges.push({ from: tid, to: buyerNode[bk], qty: Number(l.qty) })
      }
    } else {
      // продажа: покупатель — клиент карточки; все товары идут ему.
      chNodes.push({ id: 'B0', col: 2, kind: 'buyer', label: buyer })
      positions.forEach((p: any, i: number) => chEdges.push({ from: 'T' + i, to: 'B0', qty: Number(p.qty) }))
    }
  } catch { /* цепочка не критична */ }

  // НАКЛАДНЫЕ УЗЛА: из «Связок» нужно попадать в сам документ (двойной клик по узлу).
  // Товар → документы, где эта позиция стала строкой; поставщик/заказчик → документы
  // их товаров (свои, по контрагенту, идут первыми).
  try {
    const { sqlClient } = await import('../lib/db')
    const posIds = positions.map((p: any) => p.id)
    const docRows: any[] = posIds.length ? await sqlClient`
      select dl.source_pos_id pid, d.id::text id, d.number, d.date::text date, d.type, coalesce(c.name,'') contragent
      from document_lines dl join documents d on d.id = dl.document_id
      left join contragents c on c.id = d.contragent_id
      where dl.source_pos_id = any(${posIds}) and d.status <> 'cancelled'
      order by d.date, d.created_at` as unknown as any[] : []
    const byPos: Record<string, any[]> = {}
    for (const r of docRows) (byPos[r.pid] ||= []).push({ id: r.id, number: r.number, date: r.date, type: r.type, contragent: r.contragent })
    positions.forEach((p: any, i: number) => { const n = chNodes.find((x: any) => x.id === 'T' + i); if (n) (n as any).docs = byPos[p.id] || [] })
    for (const n of chNodes.filter((x: any) => x.kind !== 'product')) {
      const tids = chEdges.filter((e: any) => e.from === n.id || e.to === n.id).map((e: any) => (e.from === n.id ? e.to : e.from))
      const seen = new Set<string>(); const list: any[] = []
      for (const t of tids) for (const d of (((chNodes.find((x: any) => x.id === t) as any)?.docs) || [])) if (!seen.has(d.id)) { seen.add(d.id); list.push(d) }
      const mine = list.filter(d => (d.contragent || '').trim().toLowerCase() === String(n.label || '').trim().toLowerCase())
      ;(n as any).docs = [...mine, ...list.filter(d => !mine.includes(d))]
    }
  } catch { /* документы узлов не критичны */ }

  return {
    document: { no: o.id, kind: purchase ? 'Закуп' : 'Продажа', title: (positions[0]?.name1c || positions[0]?.oral || '') + (positions.length > 1 ? ` +${positions.length - 1}` : ''), sum, contragent: o.fromName || '—', supplier: (!purchase && isTransit(supplier)) ? (chNodes.filter(n => n.kind === 'supplier').map(n => n.label).join(', ') || supplier) : supplier, buyer, status: o.status },
    nodes, edges,
    chain: { nodes: chNodes, edges: chEdges, warehouse: (purchase || positions.some((p: any) => !p.supplierId || isTransit(cagName[p.supplierId] || ''))) ? 'Центр-Склад' : '' },
  }
}

export async function getCard(id: string) {
  const [order] = await repo.getOrder(id)
  if (!order) return null
  const [positions, history] = await Promise.all([repo.positionsByCard(id), repo.historyByCard(id)])
  return { order, positions, history }
}

// Удалить карточку целиком (ошибочно заведённая). Позиции, история, сообщения и связи
// автозакупа уходят каскадом по FK. Защита: карточку с ПРОВЕДЁННЫМИ накладными не удаляем —
// иначе документы осиротеют; сначала сторно, потом удаление.
export async function deleteOrder(cardId: string, actor?: Session | null) {
  const [o] = await repo.getOrder(cardId)
  if (!o) return { ok: false as const, error: 'Заявка не найдена' }
  const docRepo = await import('../repositories/document.repo')
  const docs = await docRepo.postedBySourceOrder(cardId)
  if (o.linkedDocId || docs.length) return { ok: false as const, error: 'По карточке есть проведённые накладные — сначала сторнируйте их' }
  // заявка «В ожидании» у головного (долг к головному) уходит вместе с карточкой филиала
  try { const { dropPendingHqOrder } = await import('./handover.service'); await dropPendingHqOrder(cardId, actor, 'карточка филиала удалена') } catch (e) { console.error('dropPendingHq', cardId, e) }
  await repo.deleteOrder(cardId)
  return { ok: true as const, id: cardId, by: actor?.name || 'Система' }
}

// ↩ ВЕРНУТЬ НАЗАД НА ДОСКЕ ЛОГИСТА (правило владельца 23.11.2026: «была ошибочно нажата кнопка, надо вернуть
// назад, и так до начала»). Шаг назад ОТЫГРЫВАЕТ шаг вперёд — тем же, что этот шаг создал:
//  • «Продано / Доставлено» → «Готов к отправке»: расходная (и её зеркало у филиала) сторнируется, товар
//    возвращается на склад, долг заказчика снимается, позиции снова «В работе», карточка — в Исходящих;
//  • «Готов к отправке» → к поставщику (только прямой заказ: ПРД — дочь ЗКП): сторнируется приходная матери
//    (и зеркальная расходная у филиала-поставщика), дочь-продажа удаляется (её родил приход), закуп снова
//    стоит в колонке поставщика с кнопкой «Закуплено»;
//  • закуп, по которому нажали «Закуплено» по ошибке, возвращается так же — но сначала надо вернуть его продажу.
// Отказываем, если по накладной уже есть оплата (деньги молча не трогаем) или продажа выросла из общего
// закупа админа (автозакуп на несколько заявок — его возвращает админ). Строки дневного отчёта логиста,
// которые встали сами на «Доставлено», убираем, пока смена не сдана.
// КУСОК КАРТОЧКИ ЕДЕТ И ПРОВОДИТСЯ САМ (правило владельца 02.12.2026: «карточка должна дробиться, двигаться и продаваться —
// если будем ждать, конвейер сорвётся»). Накладная выписывается, когда доставлена ВСЯ карточка, поэтому перед проводкой
// куска всё остальное незакрытое в ней уезжает в карточку-продолжение тем же атомарным механизмом, что и «⏸ отложено»
// (deferPositions): остаток живёт дальше под номером …-2, а кусок сразу получает свою накладную. keepIds — позиции куска.
// Позиции производства филиала (leg=1) не трогаем: их логист не возит, проводке они и раньше не мешали.
export async function splitRest(cardId: string, keepIds: string[], actor?: Session | null) {
  const [order]: any[] = await repo.getOrder(cardId)
  if (!order) return { ok: false as const, error: 'Карточка не найдена' }
  if (order.isCancelled) return { ok: false as const, error: 'Карточка отменена' }
  const keep = new Set((keepIds || []).map(String))
  const positions: any[] = await repo.positionsByCard(cardId)
  if (!positions.some(p => keep.has(String(p.id)))) return { ok: false as const, error: 'Позиции не из этой карточки' }
  const rest = positions.filter(p => p.status !== 'Доставлено' && !keep.has(String(p.id)) && Number(p.leg) !== 1)
  if (!rest.length) return { ok: true as const, id: '', moved: 0 }
  return deferPositions(cardId, rest.map(p => String(p.id)), actor, '➗ Остальное идёт своим ходом:')
}

// ↩ НАЗАД ДЛЯ КУПЛЕННОГО КУСКА ЗАКУПА (правило владельца 02.12.2026). Закуп режется на куски по поставщикам; «Закуплено»
// нажали на одном куске по ошибке — возвращаем К ПОСТАВЩИКУ только его позиции, остальные куски не трогаем. Работает,
// пока закуп не проведён: накладных по нему ещё нет, сторнировать нечего — позиции просто снова «не куплено».
export async function unbuyPositions(cardId: string, posIds: string[], actor?: Session | null): Promise<{ ok: true; step: string; numbers: string[] } | { ok: false; error: string }> {
  const [o] = await repo.getOrder(cardId)
  if (!o) return { ok: false as const, error: 'Заявка не найдена' }
  if (o.status === 'Отменён') return { ok: false as const, error: 'Карточка отменена' }
  if (o.kind !== 'purchase') return { ok: false as const, error: 'Назад по частям возвращается только закуп' }
  const docRepo = await import('../repositories/document.repo')
  const own = await docRepo.postedBySourceOrder(cardId)
  if (o.linkedDocId || own.length || (o as any).posted1c) return { ok: false as const, error: 'Закуп уже проведён — возвращайте его целиком кнопкой «вернуть назад»' }
  const want = new Set((posIds || []).map(String))
  const back = ((await repo.positionsByCard(cardId)) as any[]).filter(p => want.has(String(p.id)) && p.status === 'Доставлено')
  if (!back.length) return { ok: false as const, error: 'Возвращать нечего: эти позиции не отмечены купленными' }
  for (const p of back) await repo.updatePosition(String(p.id), { status: 'В работе' } as any)
  try { await reportRepo.deleteDraftRowsByPos(back.map(p => String(p.id))) } catch { /* отчёта могло не быть */ }
  const names = back.map(p => p.name1c || p.oral || '—')
  await repo.insertHistory({ cardId, action: 'stepBack', detail: `↩ Назад к поставщику: ${back.length} поз. снова «не куплено» (${names.slice(0, 4).join('; ')}${names.length > 4 ? ` … +${names.length - 4}` : ''})`, userName: actor?.name || 'Система' })
  return { ok: true as const, step: 'toSupplier', numbers: [] }
}

export async function stepBack(cardId: string, actor?: Session | null): Promise<{ ok: true; step: string; numbers: string[] } | { ok: false; error: string }> {
  const [o] = await repo.getOrder(cardId)
  if (!o) return { ok: false as const, error: 'Заявка не найдена' }
  if (o.status === 'Отменён') return { ok: false as const, error: 'Карточка отменена' }
  if (o.source === 'cashier') return { ok: false as const, error: 'Это чек кассы — его отменяют возвратом в кассе' }
  const positions = await repo.positionsByCard(cardId)
  const docRepo = await import('../repositories/document.repo')
  const own = await docRepo.postedBySourceOrder(cardId)
  // Накладная карточки объединена с другой (17.12.2026): в ней товар нескольких карточек — шаг назад сторнировал бы чужое.
  const tied = await docRepo.mergeTiesOfCard(cardId)
  if (tied.length) return { ok: false as const, error: `Накладная этой карточки объединена: ${tied.join(', ')}. Сначала разъедините её (открыть накладную → «🔗 Объединить» → «✂ Разъединить»), потом возвращайте карточку` }
  const posted = !!o.linkedDocId || own.length > 0 || (!!(o as any).posted1c && o.status === 'Проведён')
  const delivered = positions.some((p: any) => p.status === 'Доставлено')
  // Дочь прямого заказа (ПРД) — её рождает приход матери.
  const kids = ((await repo.childrenOf(cardId)) as any[]).filter(c => c.source === 'direct_sale' && c.status !== 'Отменён')

  if (posted || delivered) {
    // ЗАКУП С ПОЛУЧАТЕЛЕМ В СТРОКЕ — ДВА ШАГА, И НАЗАД ТОЖЕ ДВА (17.12.2026). Получателю уже отгружено → первый «назад»
    // снимает только отгрузку (расходная получателю и приходная филиала-получателя), закуп остаётся проведённым и
    // снова стоит в «Готов к отправке». Второй «назад» возвращает уже сам закуп к поставщику (ниже, как раньше).
    if (o.kind === 'purchase' && (await repo.recipientShipState([cardId])).some(x => x.shipped)) {
      const { sqlClient } = await import('../lib/db')
      const tree = await sqlClient`
        with recursive t as (
          select d.id, d.number from documents d where d.source_order_id = ${cardId} and d.status <> 'cancelled' and d.type = 'sale'
            and d.org_id = ${o.orgId} and d.parent_doc_id is null
            and d.contragent_id in (select recipient_id from order_positions where card_id = ${cardId} and recipient_id is not null)
          union
          select d.id, d.number from documents d join t on d.parent_doc_id = t.id or d.origin_doc_id = t.id where d.status <> 'cancelled'
        ) select id::text id, number from t` as unknown as Array<{ id: string; number: string }>
      const ids = tree.map(d => d.id)
      if (ids.length) {
        const pay = await sqlClient`select count(*)::int n from payments where document_id = any(${ids})` as unknown as Array<{ n: number }>
        if (pay[0]?.n) return { ok: false as const, error: 'По расходной получателю уже есть оплата — сначала отмените оплату, потом возвращайте карточку' }
      }
      const docSvc = await import('./document.service')
      const numbers: string[] = []
      for (const d of tree) { await docSvc.cancelDocument(d.id); if (d.number) numbers.push(String(d.number)) }
      await repo.updateOrder(cardId, { delivered: null } as any)
      const pids = positions.map((p: any) => String(p.id))
      try { await reportRepo.deleteDraftOutOnlyByPos(pids) } catch { /* отчёта могло не быть */ }
      try {
        // номер сторнированной расходной из строки смены убираем (несданные смены)
        for (const x of await reportRepo.rowsWithReportByPos(pids) as any[]) if (x.rep.status === 'draft' && x.row.invoiceNum) await reportRepo.updateRow(x.row.id, { invoiceNum: '' } as any)
        await reportRepo.releaseDraftOutByPos(pids)
      } catch { /* отчёта могло не быть */ }
      await repo.insertHistory({ cardId, action: 'stepBack', detail: `↩ Возврат назад: отгрузка получателю сторнирована${numbers.length ? ' (' + numbers.join(', ') + ')' : ''} — закуп снова в «Готов к отправке», приходная остаётся`, userName: actor?.name || 'Система' })
      return { ok: true as const, step: 'toReady', numbers }
    }
    // У закупа сначала возвращают его продажу: проведённую дочь не трогаем.
    if (o.kind === 'purchase') {
      for (const ch of kids) {
        const chDocs = await docRepo.postedBySourceOrder(ch.id)
        if (ch.linkedDocId || chDocs.length) return { ok: false as const, error: `Сначала верните назад продажу ${ch.id} — она уже проведена` }
      }
      // То же для заявок автозакупа под этим закупом: проданное сначала возвращают (иначе приход уйдёт из-под продажи).
      const procRepo = await import('../repositories/procurement.repo')
      const saleIds = Array.from(new Set(((await procRepo.linksByPurchases([cardId])) as any[]).map(l => String(l.saleCardId))))
      for (const sid of saleIds) {
        const [s]: any[] = await repo.getOrder(sid)
        if (!s || s.isCancelled) continue
        const sDocs = await docRepo.postedBySourceOrder(sid)
        if (s.linkedDocId || sDocs.length) return { ok: false as const, error: `Сначала верните назад продажу ${sid} — она уже проведена` }
      }
    }
    // Все накладные шага: свои (по карточке) и рождённые из них (зеркала филиалов, отгрузка получателю).
    const { sqlClient } = await import('../lib/db')
    const tree = await sqlClient`
      with recursive t as (
        select id, number from documents where source_order_id = ${cardId} and status <> 'cancelled'
        union
        select d.id, d.number from documents d join t on d.parent_doc_id = t.id or d.origin_doc_id = t.id where d.status <> 'cancelled'
      ) select id::text id, number from t` as unknown as Array<{ id: string; number: string }>
    const ids = tree.map(d => d.id)
    // Деньги по накладным молча не трогаем.
    if (ids.length) {
      const pay = await sqlClient`select count(*)::int n from payments where document_id = any(${ids})` as unknown as Array<{ n: number }>
      if (pay[0]?.n) return { ok: false as const, error: 'По накладной уже есть оплата — сначала отмените оплату, потом возвращайте карточку' }
    }
    const docSvc = await import('./document.service')
    const numbers: string[] = []
    for (const d of tree) { await docSvc.cancelDocument(d.id); if (d.number) numbers.push(String(d.number)) }
    // Дочь-продажа без накладных исчезает вместе с приходом, который её родил.
    if (o.kind === 'purchase') for (const ch of kids) { await repo.deleteOrder(ch.id); numbers.push('карточка ' + ch.id) }
    // Цепочка «долг к головному» (карточка филиала): карточка-основание у ГО возвращается в «В ожидании», а филиалу
    // ВОЗВРАЩАЕМ ФЛАГ — иначе следующая доставка выписала бы обычную расходную прямо на заказчика (правило 19.11.2026).
    let chain = 0
    try { const { revertHqBranchOrder } = await import('./handover.service'); chain = await revertHqBranchOrder(cardId, actor) } catch { /* цепочки могло не быть */ }
    await repo.updatePositionsByCard(cardId, { status: 'В работе' })
    await repo.updateOrder(cardId, { linkedDocId: null, posted1c: false, screen: 'outgoing', status: 'В работе', toacc: false, delivered: null,
      ...(chain > 0 ? { pendingDebtHead: true, payment: 'Долг' } : {}),
      // у мастера проведённая на доставке карточка стояла «Продано» — возвращаем её в «Отправлено» (она снова у логиста)
      ...((o as any).prodPhase === 'sold' ? { prodPhase: 'sent' } : {}) } as any)
    try { await reportRepo.deleteDraftRowsByPos(positions.map((p: any) => String(p.id))) } catch { /* отчёта могло не быть */ }
    // общая строка сделки «поставщик → заказчик» остаётся за закупом, но «отдал» по этой продаже снимаем
    try { await reportRepo.releaseDraftOutByPos(positions.map((p: any) => String(p.id))) } catch { /* отчёта могло не быть */ }
    await repo.insertHistory({ cardId, action: 'stepBack', detail: `↩ Возврат назад: ${o.kind === 'purchase' ? 'приход' : 'продажа'} сторнирован${numbers.length ? ' (' + numbers.join(', ') + ')' : ''} — карточка снова у логиста`, userName: actor?.name || 'Система' })
    // Закуп вернули — его заявки снова ждут прихода в Приёмке (товара на складе опять нет).
    if (o.kind === 'purchase') { try { const { holdSalesOfUnpostedPurchase } = await import('./procurement.service'); await holdSalesOfUnpostedPurchase(cardId, actor) } catch (e) { console.error('holdSales', cardId, e) } }
    return { ok: true as const, step: o.kind === 'purchase' ? 'toSupplier' : 'toReady', numbers }
  }

  // Не проведена и не доставлена: продажа прямого заказа возвращается шагом своего закупа.
  if (o.kind === 'sale' && o.parentCardId) return stepBack(String(o.parentCardId), actor)
  // ЗАЯВКА ПОД ЗАКУПОМ АВТОЗАКУПА (слово владельца 16.12.2026: «назад не хочет вернуться»). Она стоит в «Готов к отправке»,
  // потому что пришёл её закуп, — значит шаг назад возвращает ЗАКУП: его приход сторнируется, закуп снова в колонке
  // поставщика, а заявка (и другие непроданные заявки этого закупа) снова ждёт прихода. Раньше здесь был отказ
  // «её закуп оформлял админ», и кнопка просто не работала. Сначала проверяем все закупы, потом возвращаем — не наполовину.
  if (o.kind === 'sale') {
    const procRepo = await import('../repositories/procurement.repo')
    const purIds = Array.from(new Set(((await procRepo.activeLinksOfSale(cardId)) as any[]).map(l => String(l.purchaseCardId))))
    const come: string[] = []
    for (const pid of purIds) {
      const [p]: any[] = await repo.getOrder(pid)
      if (p && !p.isCancelled && (p.linkedDocId || p.posted1c)) come.push(pid)
    }
    if (come.length) {
      const numbers: string[] = []
      for (const pid of come) {
        const r = await stepBack(pid, actor)
        if (!r.ok) return { ok: false as const, error: `Закуп ${pid}: ${(r as any).error}` }
        numbers.push('закуп ' + pid, ...((r as any).numbers || []))
      }
      await repo.insertHistory({ cardId, action: 'stepBack', detail: `↩ Возврат назад: закуп ${come.join(', ')} возвращён к поставщику — заявка снова ждёт прихода`, userName: actor?.name || 'Система' })
      return { ok: true as const, step: 'toSupplier', numbers }
    }
  }
  return { ok: false as const, error: o.kind === 'sale'
    ? 'Возвращать нечего: продажа ещё не проведена, и закупа под неё нет'
    : 'Возвращать нечего: закуп ещё не проведён' }
}

// ── ДОСКА ЛОГИСТА (прототип, только чтение) ───────────────────────────────────────────────
// Второй вид того же кабинета: Trello-доска вместо списка. Колонка = ПОСТАВЩИК позиции
// («заказ поставщику»), карточка = заявка одного заказчика у этого поставщика; дальше по
// этапам: Закуплено → Готов к отправке → Продано/Доставлено. Заказы филиалу (Нипа листогиб)
// и «выполнено филиалом» собраны в одну колонку — она у логиста свёрнута, это справка.
// Данные берём из того же listForLogist (роли/фильтры не меняем), НИЧЕГО не пишем: экран
// read-only, правки живут только в браузере, пока смотрим прототип. Цен в ответе нет —
// у логиста их не бывает (правило владельца 19.11.2026).
// 🕘 ИСТОРИЯ НА ДОСКЕ ЛОГИСТА (просьба владельца 28.11.2026): только по карточкам, которые сейчас стоят на доске, —
// когда и кем создана, все перемещения (оформлен закуп, пришёл, доставлено, назад, отложено, проводки накладных),
// чтобы логист и админ могли прочесть путь карточки. Источник — журнал order_history, ничего не пишем.
const HIST_LABEL: Record<string, string> = {
  create: 'Создана', updatePos: 'Позиция изменена', updatePosDetail: 'Позиция изменена', deletePos: 'Позиция удалена',
  invoice: 'Накладная проведена', invoiceCancel: 'Накладная сторнирована', stepBack: 'Возвращена на шаг назад',
  defer: 'Отложено', split: 'Разделена', returnOut: 'Возвращена из исходящих', finalizePurchase: 'Закуп оформлен',
}
export async function logistHistory(orgId: string, userId: string, all = false) {
  const b: any = await logistBoard(orgId, userId, all)
  const colName: Record<string, string> = {}; for (const c of b.cols || []) colName[c.id] = c.name
  const byCode: Record<string, any> = {}
  for (const c of b.cards || []) {
    const x = byCode[c.code] ||= { code: c.code, client: c.client, cols: [] as string[], kind: c.k }
    const nm = colName[c.col] || c.col; if (!x.cols.includes(nm)) x.cols.push(nm)
  }
  const ids = Object.keys(byCode)
  const [hist, meta] = await Promise.all([repo.historyByCards(ids), repo.cardsMeta(ids)])
  const metaById: Record<string, any> = {}; for (const m of meta as any[]) metaById[m.id] = m
  for (const id of ids) {
    const m = metaById[id]
    const ev = (hist as any[]).filter(h => h.cardId === id).map(h => ({ at: h.createdAt, text: h.detail || HIST_LABEL[h.action] || h.action, who: h.userName || '' }))
    // Запись «создана» есть не у всех старых карточек — добавляем её из самой карточки.
    if (m && !(hist as any[]).some(h => h.cardId === id && h.action === 'create')) ev.unshift({ at: m.createdAt, text: 'Создана', who: m.fromName || '' })
    byCode[id].events = ev
    byCode[id].last = ev.length ? ev[ev.length - 1].at : m?.createdAt
  }
  return Object.values(byCode).sort((a: any, z: any) => new Date(z.last).getTime() - new Date(a.last).getTime())
}

export async function logistBoard(orgId: string, userId: string, all = false) {
  // СКОРОСТЬ: Neon отвечает ~0,3 с на запрос, поэтому все обращения идут ПАРАЛЛЕЛЬНО и только
  // по своей орг. Раньше доска звала listForLogist (он тянет ВСЕ орг и делает ~7 запросов
  // подряд) — экран собирался 4–6 секунд и «тормозил» на живом обновлении.
  const [rows, bdRows, branchWork, ali] = await Promise.all([
    repo.positionsForLogist([orgId], userId, all),
    repo.branchDoneForBoard(orgId),
    repo.branchWorkForBoard(orgId),
    aliasFinder(),
  ])
  const byCard = new Map<string, any>()
  // Одна позиция — одна строка. Запросы пересекаются: карточка филиала (source='branch_done')
  // на экране incoming/outgoing/reception попадает И в positionsForLogist, И в branchDoneForBoard,
  // и её позиции приезжали дважды — на доске выходил дубль (ПР-0505: одна позиция, две строки,
  // «Позиций 2», прогресс 2/2). Вторую копию той же позиции отбрасываем.
  const seen = new Set<string>()
  const push = (o: any, p: any) => {
    if (p?.id) { if (seen.has(p.id)) return; seen.add(p.id) }
    if (!byCard.has(o.id)) byCard.set(o.id, { ...o, positions: [] })
    byCard.get(o.id).positions.push(p)
  }
  for (const r of rows as any[]) push(r.o, r.p)
  for (const r of bdRows as any[]) push(r.o, r.p)
  const cards = Array.from(byCard.values()).filter((c: any) => c.status !== 'Отменён')
  if (!cards.length) return { cols: [{ id: 'ask', name: 'На выяснение · без поставщика' }], cards: [] }

  const supIds = Array.from(new Set(cards.flatMap((c: any) => c.positions.map((p: any) => p.supplierId)).filter(Boolean))) as string[]
  const cIds = Array.from(new Set(cards.map((c: any) => c.contactId).filter(Boolean))) as string[]
  // Получатели, вписанные в СТРОКАХ закупа (колонка «Получатель» формы закупа) — их имена тоже нужны доске.
  const rIds = Array.from(new Set(cards.flatMap((c: any) => c.positions.map((p: any) => p.recipientId)).filter(Boolean))) as string[]
  const saleIds = cards.filter((c: any) => c.kind === 'sale').map((c: any) => c.id)
  const purchaseIds = cards.filter((c: any) => c.kind === 'purchase').map((c: any) => c.id)
  const procRepo = await import('../repositories/procurement.repo')
  const [names, creators, waitPos, byPurchase, rcpRows] = await Promise.all([
    refsRepo.contragentNamesByIds(Array.from(new Set([...supIds, ...cIds, ...rIds]))),
    repo.cardCreators(cards.map((c: any) => c.id)),
    saleIds.length ? procRepo.positionsWaitingProcure(saleIds) : Promise.resolve(new Set<string>()),
    purchaseIds.length ? procRepo.clientsByPurchase(purchaseIds) : Promise.resolve(new Map<string, string[]>()),
    repo.recipientsByPurchases(purchaseIds),
  ])
  // ЗАКАЗЧИК ЗАКУПА — ПО ПОЗИЦИЯМ (правка 01.12.2026). Автозакуп собирает ОДИН закуп из заявок разных заказчиков
  // (ЗП-0082: Кристалл + Нипа), а доска режет его на куски по поставщикам. Подпись «от» бралась одна на всю карточку
  // («Магазин Кристалл +1») — и на куске с листом, который заказала Нипа, стоял Кристалл. Теперь у каждого куска —
  // заказчики ИМЕННО его позиций (связь закуп → заявка по товару), а в строке — чей это товар.
  // Закуп с получателем в строке: какие его позиции ещё ждут «Продано / Доставлено», какие уже отгружены.
  const shipSt = new Map<string, boolean>()
  for (const x of await repo.recipientShipState(purchaseIds)) shipSt.set(String(x.posId), !!x.shipped)
  const rcpByPos = new Map<string, string[]>()
  for (const r of rcpRows as any[]) { if (!r.name) continue; const k = `${r.cardId}::${String(r.product || '').trim().toLowerCase()}`; const a = rcpByPos.get(k) || []; if (!a.includes(r.name)) a.push(r.name); rcpByPos.set(k, a) }
  // ПОЛУЧАТЕЛЬ ИЗ СТРОКИ ЗАКУПА — ГЛАВНЕЕ (слово владельца 17.12.2026: «там должно быть „от Базар Нипа“, он заказчик,
  // а не Центр-Склад»). Закуп из формы «Создать закуп» несёт в шапке «Центр-Склад», а кому товар — стоит в строке
  // (order_positions.recipient_id). Доска строку не читала и писала «от Центр-Склад» (ЗП-0126-171226), хотя в карточках
  // админки тот же закуп подписан получателем (withPositions.posRecipient). Порядок один: строка → заявки → шапка.
  const rcpOf = (o: any, p: any): string[] => {
    if (o.kind !== 'purchase' || o.contactId) return []
    const own = p.recipientId ? String((names as any)[p.recipientId as string] || '').trim() : ''
    return own ? [own] : rcpByPos.get(`${o.id}::${(p.name1c || p.oral || '').trim().toLowerCase()}`) || []
  }
  const supName = (id: any) => (id ? names[id as string] || '' : '')
  const key = (cardId: string, p: any) => `${cardId}::${(p.name1c || p.oral || '').trim().toLowerCase()}`

  // Подпись-заглушка мастера («Прямой заказ на производство») — это не комментарий:
  // её ставит сама форма, когда мастер ничего не написал. Кабинет мастера её тоже прячет.
  const AUTO_NOTE = 'Прямой заказ на производство'
  const noteOf = (o: any) => { const c = String(o.comment || '').trim(); return c && c !== AUTO_NOTE ? c : undefined }

  const slug = (t: string) => { let h = 7; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return 'c' + Math.abs(h).toString(36) }
  // Время карточки — по Астане, а не по часам сервера (lib/num.astanaDM_HM).
  const hhmm = (d: any) => astanaDM_HM(d)
  const item = (p: any) => ({ p: p.id, n: p.name1c || p.oral || '—', a: ali(p.productId, p.name1c || p.oral), q: Number(p.qty),
    u: (p.unit && p.unit !== 'шт') ? p.unit : undefined, done: p.status === 'Доставлено' || undefined,
    wait: p.waitReason || undefined })

  // Локальный день (не UTC-срез) — им отбираем «доставлено сегодня» в последнюю колонку.
  const nowDay = today()
  const dayOf = (d: any) => (d ? toYMD(d) : '')   // день по Астане

  // ПРЯМОЙ ЗАКАЗ = ДВЕ КАРТОЧКИ, НА ДОСКЕ ПОКАЗЫВАЕМ ПОСЛЕДНЮЮ (правило 21.11.2026).
  // ЗКП (мать, закуп у поставщика) после прихода рождает ПРД (продажа клиенту) с теми же
  // позициями. Обе закрываются в один день, и в «Продано / Доставлено» выходил дубль:
  // один ЗКП и один ПРД на тот же товар. Мать со сложившейся дочерью в эту колонку не берём.
  const hasChild = new Set(cards.map((c: any) => c.parentCardId).filter(Boolean) as string[])
  const cols = new Map<string, any>()
  const out: any[] = []
  const put = (col: string, o: any, poss: any[], extra: any = {}) => {
    const mine = Array.from(new Set(poss.flatMap(p => rcpOf(o, p))))   // заказчики позиций этого куска
    const client = mine.length ? `${mine[0]}${mine.length > 1 ? ` +${mine.length - 1}` : ''}` : String(o.clientName || o.fromName || 'Центр-Склад').trim()
    const all = Array.from(new Set((o.positions || []).flatMap((p: any) => rcpOf(o, p))))
    out.push({
    id: slug(o.id + col), col, code: o.id, k: o.kind === 'purchase' ? 'buy' : 'sell',
    client, who: o.createdBy || '',
    // Комментарий заявки (его пишут в Приёмке) логист раньше не видел совсем —
    // а там «позвонить перед выездом», «забрать у ворот» и прочее по делу.
    time: hhmm(o.createdAt), pay: o.payment || '', note: noteOf(o),
    // r — чей товар в строке: показываем, когда у закупа больше одного заказчика
    // у закупа, ждущего отгрузки получателю, позиции куплены, но ещё не отданы — «проведено» им не ставим
    items: poss.map(p => ({ ...item(p), ...(extra.ship ? { done: undefined } : {}), r: all.length > 1 ? rcpOf(o, p).join(', ') || undefined : undefined })), ...extra })
  }

  for (const o of cards as any[]) {
    // Заказчик: контрагент карточки, у закупа — заказчики связанных заявок.
    o.clientName = o.contactId ? names[o.contactId] || '' : ''
    if (!o.clientName && o.kind === 'purchase') {
      const list = (byPurchase as Map<string, string[]>).get(o.id) || []
      o.clientName = list.length ? `${list[0]}${list.length > 1 ? ` +${list.length - 1}` : ''}` : ''
    }
    if (o.source === 'branch_done' && !o.clientName) o.clientName = o.fromName
    o.createdBy = (creators as any)[o.id] || (o.source === 'branch_done' ? o.fromName : '')
    // Почему строка ещё «серая»: карточка у админа · у закупа нет поставщика · ждём приход закупа.
    const atAdmin = o.screen === 'incoming' || (o.kind === 'purchase' && o.screen === 'reception')
    for (const p of o.positions) {
      p.waitReason = p.status === 'Доставлено' ? ''
        : atAdmin ? 'admin'
        : (o.kind === 'purchase' && !p.supplierId) ? 'supplier'
        : (o.kind === 'sale' && (waitPos as Set<string>).has(key(o.id, p))) ? 'procure' : ''
    }

    // ЗАЯВКА ПРЯЧЕТСЯ, ПОКА ЖДЁТ ЗАКУПА (правило владельца 20.11.2026). Пока приход по закупу
    // не проведён, работает карточка ЗАКУПА — по ней и жмут «Закуплено». Заявка-продажа в это
    // время показывалась рядом и ничего не умела (её строка 'procure'), только путала.
    // Пришёл товар — waitReason исчезает, и заявка сама всплывает в «Готов к отправке (закуп)».
    // Заодно не показываем строки с нулевым количеством — работать с ними нечего.
    const open = o.positions.filter((p: any) => p.status !== 'Доставлено'
      && p.waitReason !== 'procure' && Number(p.qty) > 0)
    const nipa = o.source === 'branch_done' || (open.length > 0 && open.every((p: any) => supName(p.supplierId) === 'Нипа листогиб'))
    if (nipa) {
      // ВЫПОЛНЕННОЕ ЛИСТОГИБОМ — ТОЛЬКО ЗА СЕГОДНЯ (слово владельца 03.12.2026). Раньше в колонке копились карточки
      // «Выполнено» за три недели (30 штук), и сегодняшние терялись. Прошлые дни смотрят в «К учёту» по дате.
      // Невыполненное (ждёт, в работе) показываем всегда — незавершённую работу датой не прячем.
      if (o.source === 'branch_done' && o.status === 'Выполнено' && (dayOf(o.delivered) || dayOf(o.createdAt)) !== nowDay) continue
      cols.set('nipa', { id: 'nipa', name: 'Заказ Нипа листогибу', fold: true })
      // ЗАКУП ГОЛОВНОГО У ЛИСТОГИБА, КОТОРЫЙ МАСТЕР ОТДАЛ ЛОГИСТУ, — РАБОЧАЯ КАРТОЧКА (04.12.2026). Раньше вся колонка была
      // «только для чтения», и прямой заказ ЗКП с поставщиком «Нипа листогиб» после кнопки мастера «Логисту» вставал
      // без «✓ Закуплено» — провести его было нечем (ЗКП-0042-041226). Пока товар у мастера (leg=1) — по-прежнему справка.
      const atLogist = o.source !== 'branch_done' && o.kind === 'purchase' && o.screen === 'outgoing' && !o.linkedDocId
        && open.length > 0 && open.every((p: any) => Number(p.leg) !== 1)
      if (atLogist) put('nipa', o, open, { badge: 'у логиста' })
      else put('nipa', o, o.positions, { badge: o.status, info: true })
      continue
    }
    // КОЛОНКА «Продано / Доставлено» ЖИВАЯ, ЗА СЕГОДНЯ (правило владельца 21.11.2026).
    // Раньше доставленные позиции из доски выпадали совсем (их режет `open`), и колонка
    // всегда стояла пустой — логист не видел, что уже закрыл за день. Берём позиции,
    // отмеченные «Доставлено» сегодня (по времени отметки или по дню доставки карточки).
    // ДЕНЬ ДОСТАВКИ РЕШАЕТ: у карточки проставлена дата доставки — смотрим ТОЛЬКО её,
    // иначе любая сегодняшняя правка старой карточки поднимала её обратно в колонку.
    // Даты нет (прямой заказ, прямая продажа) — берём день отметки позиции.
    const dlvDay = dayOf(o.delivered)
    // ЗАКУП С ПОЛУЧАТЕЛЕМ В СТРОКЕ — В ДВА ШАГА (железное правило владельца 17.12.2026). «Закуплено» выписало приходную,
    // а получателю ещё не отгружено → карточка стоит в «Готов к отправке (закуп)» с кнопкой «✓ Продано / Доставлено»
    // и в «Продано / Доставлено» не идёт, пока её не нажали.
    const toShip = o.kind === 'purchase' ? o.positions.filter((p: any) => shipSt.get(String(p.id)) === false) : []
    if (toShip.length) put('ready', o, toShip, { id: slug(o.id + 'ship'), badge: 'закуплено', ship: true })
    const shipIds = new Set(toShip.map((p: any) => p.id))
    const doneToday = o.positions.filter((p: any) => p.status === 'Доставлено' && !shipIds.has(p.id)
      && (dlvDay ? dlvDay === nowDay : dayOf(p.updatedAt) === nowDay))
    // ЗАКУП ПОД ЗАЯВКУ — НЕ «ПРОДАНО» (правило владельца 26.11.2026). Закуп, за которым стоит заявка
    // (procurement_links), сам ничего не продаёт: продажа — это заявка, она и встанет в колонку после доставки.
    // Раньше закуп со склада «Центр-Склад» (проводится сразу, без приходной) стоял тут «доставлено» с именем
    // заказчика, хотя продажа ещё не выписана (ЗП-0062-261126 → Магазин Кристалл).
    const underSale = o.kind === 'purchase' && ((byPurchase as Map<string, string[]>).get(o.id) || []).length > 0
    const inDeliv = doneToday.length > 0 && !(o.kind === 'purchase' && hasChild.has(o.id)) && !underSale
    if (inDeliv) put('deliv', o, doneToday, { badge: 'доставлено', ...(o.kind === 'purchase' && doneToday.some((p: any) => shipSt.get(String(p.id)) === true) ? { shipped: true } : {}) })
    // КУПЛЕННОЕ С ДОСКИ НЕ ПРОПАДАЕТ (правило владельца 02.12.2026: «карточка, если не перетащил, не должна уходить»).
    // Закуп режется на куски по поставщикам, приходная выписывается, только когда куплен ВЕСЬ закуп. Кусок, по которому
    // нажали «Закуплено», раньше исчезал совсем: из колонки поставщика он ушёл, а в «Продано / Доставлено» закуп под
    // заявку не показывается (ЗП-0075-301126: 25 позиций из 31 куплены — и на доске их нет нигде). Теперь, пока закуп
    // не проведён, купленные позиции стоят в «Готов к отправке (закуп)» плашкой «закуплено» — только для чтения.
    if (o.kind === 'purchase' && !o.linkedDocId && !o.posted1c && !hasChild.has(o.id)) {
      const shown = new Set(inDeliv ? doneToday.map((p: any) => p.id) : [])
      const bought = o.positions.filter((p: any) => p.status === 'Доставлено' && Number(p.qty) > 0 && !shown.has(p.id))
      // каждый кусок едет сам — по карточке на поставщика, как он и стоял в своей колонке
      const bySup = new Map<string, any[]>()
      for (const p of bought) { const k = supName(p.supplierId); if (!bySup.has(k)) bySup.set(k, []); bySup.get(k)!.push(p) }
      for (const [sup, poss] of Array.from(bySup.entries())) put('ready', o, poss, { id: slug(o.id + 'bought' + sup), badge: 'закуплено' + (sup ? ' · ' + sup : ''), info: true, bought: true })
    }
    if (!open.length) continue
    // ПОСТАВЩИК ГЛАВНЕЕ ЭКРАНА: пока не куплено — стоит у поставщика; куплено — «Готов к отправке».
    const by = new Map<string, any[]>()
    for (const p of open) { const k = supName(p.supplierId); if (!by.has(k)) by.set(k, []); by.get(k)!.push(p) }
    // Заявка в «Готов к отправке» — ОДНОЙ карточкой (правило 02.12.2026): её товар бывает от разных поставщиков, и раньше
    // каждая группа вставала своей карточкой с одним и тем же ключом — они открывались и проводились вместе.
    const readySale: any[] = []
    for (const [sup, poss] of Array.from(by.entries())) {
      if (sup) {
        const waiting = poss.filter((p: any) => p.waitReason), bought = poss.filter((p: any) => !p.waitReason)
        if (waiting.length || o.kind === 'purchase') {
          const id = slug(sup); cols.set(id, { id, name: 'Заказ ' + sup })
          put(id, o, o.kind === 'purchase' ? poss : waiting)
        }
        if (bought.length && o.kind !== 'purchase') readySale.push(...bought)
        continue
      }
      if (o.kind !== 'purchase' && o.screen === 'outgoing') { readySale.push(...poss); continue }
      put(o.screen === 'outgoing' ? 'ready' : 'ask', o, poss, { wait: o.screen === 'outgoing' ? undefined : true })
    }
    if (readySale.length) put('ready', o, readySale)
  }
  // «ЗАКАЗЫ НА ЛИСТОГИБ · В РАБОТЕ» (слово владельца 03.12.2026): заявки из кабинета Нипы, которые ещё в работе у мастера.
  // Раньше логист видел листогиб, только когда тот уже выполнил заказ («Заказ Нипа листогибу» — одни «Выполнено»).
  // Только для чтения; этап мастера — в плашке.
  const PHASE: Record<string, string> = { accepted: 'Принял', working: 'В работе', ready: 'Готов к доставке', sent: 'Отправлено' }
  for (const o of branchWork as any[]) {
    const items = (Array.isArray(o.items) ? o.items : []).filter((i: any) => Number(i.q) > 0)
    if (!items.length) continue
    cols.set('nipawork', { id: 'nipawork', name: 'Заказы на Листогиб · В работе' })
    out.push({ id: slug(o.id + 'nipawork'), col: 'nipawork', code: o.id, k: 'sell', client: String(o.cag || o.from_name || '').trim(), who: o.org || '',
      time: hhmm(o.cr), pay: '', note: noteOf(o), badge: PHASE[o.ph] || o.status, info: true, from: true,
      items: items.map((i: any) => ({ p: i.p, n: i.n, a: ali(null, i.n), q: Number(i.q), u: i.u && i.u !== 'шт' ? i.u : undefined })) })
  }
  const LANE = ['nipa', 'nipawork']
  const order = [
    { id: 'ask', name: 'На выяснение · без поставщика' },
    ...Array.from(cols.values()).filter(c => !LANE.includes(c.id))
      .sort((a, b) => out.filter(x => x.col === b.id).length - out.filter(x => x.col === a.id).length),
    ...LANE.filter(id => cols.has(id)).map(id => cols.get(id)),
    { id: 'ready', name: 'Готов к отправке (закуп)', stage: true },
    { id: 'deliv', name: 'Продано / Доставлено', stage: true },
  ]
  // Админская доска в «Режиме логиста» работает ОТ ИМЕНИ логиста (смена, остаток, правки): отдаём, у кого сколько позиций
  // на доске, — первым встаёт тот, кто реально возит.
  const byLogist: Record<string, number> = {}
  if (all) for (const r of rows as any[]) if (r.p?.respUserId) byLogist[r.p.respUserId] = (byLogist[r.p.respUserId] || 0) + 1
  return { cols: order, cards: out, ...(all ? { byLogist } : {}) }
}

// КОЛОНКА «К УЧЁТУ» НА ДОСКЕ ЛОГИСТА (правило владельца 02.12.2026). Последняя колонка, после «Продано / Доставлено»:
// ТОЛЬКО ДОСТАВЛЕННОЕ за выбранный день — расходные заказчикам. «Продано / Доставлено» — рабочая, за сегодня;
// «К учёту» зависит от даты — сменили день, и видно, что было доставлено тогда. Входит и то, что Нипа листогиб
// отправил заказчику через Адал Строй («выполнено филиалом»); свои продажи филиала и ПРИХОДЫ ПО ЗАКУПУ ПОД ЗАЯВКУ не
// показываем (приход + расход одной сделки давали две карточки на один товар). ЗАКУП В ЗАПАС (заказчика нет, продажи
// по нему не будет) показываем своим днём — слово владельца 11.12.2026. Только чтение, в плашке — накладная.
export async function logistAccounting(orgId: string, userId: string, day: string, all = false) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? day : today()
  const { own, nipa, stock } = await repo.accountingCardsOfDay(orgId, d, userId, all)
  const rows = [...own.map((r: any) => ({ ...r, nipa: false })), ...stock.map((r: any) => ({ ...r, nipa: false, stock: true })),
    ...nipa.map((r: any) => ({ ...r, nipa: true }))]
  if (!rows.length) return { day: d, cards: [] as any[] }
  const byCard = new Map<string, any>()
  for (const r of rows) {
    const c = byCard.get(r.id) || { id: String(r.id), kind: r.kind, contactId: r.contact_id, fromName: r.from_name, nipa: r.nipa, stock: !!r.stock, docs: [] as any[], at: r.dcr }
    c.docs.push({ number: String(r.number || ''), type: r.type, cag: String(r.doc_cag || '') })
    byCard.set(r.id, c)
  }
  const cards = Array.from(byCard.values())
  const ids = cards.map(c => c.id)
  const procRepo = await import('../repositories/procurement.repo')
  const [poss, creators, byPurchase, ali] = await Promise.all([
    repo.positionsByCards(ids), repo.cardCreators(ids),
    procRepo.clientsByPurchase(cards.filter(c => c.kind === 'purchase').map(c => c.id)),
    aliasFinder(),
  ])
  const posOf = new Map<string, any[]>()
  for (const p of poss as any[]) { if (!posOf.has(p.cardId)) posOf.set(p.cardId, []); posOf.get(p.cardId)!.push(p) }
  const names = await refsRepo.contragentNamesByIds(Array.from(new Set([
    ...cards.map(c => c.contactId), ...(poss as any[]).map(p => p.supplierId)].filter(Boolean))) as string[])
  const slug = (t: string) => { let h = 7; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return 'a' + Math.abs(h).toString(36) }
  const rank = (c: any) => (c.nipa ? 1 : 0)   // сначала доставил логист, потом отправил филиал
  cards.sort((a, b) => rank(a) - rank(b) || new Date(a.at).getTime() - new Date(b.at).getTime())
  return { day: d, cards: cards.map(c => {
    const ps = (posOf.get(c.id) || []).filter((p: any) => Number(p.qty) > 0)
    const customer = c.contactId ? names[c.contactId] || '' : ''
    const rcp = (byPurchase as Map<string, string[]>).get(c.id) || []
    const to = customer || (rcp.length ? rcp[0] + (rcp.length > 1 ? ' +' + (rcp.length - 1) : '') : 'Центр-Склад')
    // закуп в запас: накладная — приходная, «от кого» — поставщик, «кому» — склад
    const badge = (c.nipa ? 'Нипа · ' : c.stock ? 'приход ' : 'расход ') + c.docs.map((x: any) => x.number).join(', ')
    const supplier = Array.from(new Set(c.docs.map((x: any) => x.cag).filter(Boolean))).join(', ')
    // карточка-закуп с расходной = отгрузка получателю прямо из закупа: заказчик — покупатель этой расходной
    const shipTo = Array.from(new Set(c.docs.map((x: any) => x.cag).filter(Boolean))).join(', ')
    return {
      id: slug(c.id + 'acc'), col: 'acc', code: c.id, k: c.kind === 'purchase' ? 'buy' : 'sell',
      client: c.nipa ? 'Нипа листогиб → ' + (customer || c.fromName || '') : c.stock ? (supplier ? supplier + ' → ' : '') + to : c.kind === 'purchase' ? shipTo || to : customer || String(c.fromName || '').trim(),
      who: c.nipa ? 'Нипа листогиб' : (creators as any)[c.id] || '', time: astanaDM_HM(c.at), badge, info: true, from: !c.nipa,
      items: ps.map((p: any) => ({ p: p.id, n: p.name1c || p.oral || '—', a: ali(p.productId, p.name1c || p.oral), q: Number(p.qty), u: (p.unit && p.unit !== 'шт') ? p.unit : undefined, done: true })),
    }
  }) }
}
