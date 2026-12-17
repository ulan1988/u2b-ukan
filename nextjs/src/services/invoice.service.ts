// Мост «заявка → накладная»: карточка с экрана «К учёту» превращается в ERP-документ.
// Закуп (kind purchase) → приходная накладная (createPurchase); продажа → расходная (createSale).
// После проводки карточка уходит в Бухгалтерию (posted), linkedDocId = документ.
import * as docSvc from './document.service'
import * as docRepo from '../repositories/document.repo'
import * as orderRepo from '../repositories/order.repo'
import * as refsRepo from '../repositories/refs.repo'
import { toYMD, today } from '../lib/num'
import type { Session } from '../lib/auth'

// ПОСТАВЩИК — НАШ СКЛАД (правило владельца 23.11.2026). Контрагент «Центр-Склад» закреплён за нашим складом
// (contragents.warehouse_ref_id). Когда он стоит ПОСТАВЩИКОМ, товар уже наш и уже лежит на складе — приходная
// накладная не нужна: она давала второй приход того же товара (склад +, потом расходная −, итог 0 — проданное
// со склада не уходило) и копила несуществующий долг перед «Центр-Складом». Тот же склад — не делаем ничего,
// другой наш склад — перемещение. Дальше карточка идёт как обычно: прямой заказ рождает ПРД, расходная
// списывает товар со склада.
async function ownWarehouseOf(contragentId: string): Promise<{ whId: string; name: string } | null> {
  const [c] = await docRepo.contragentById(contragentId)
  const wid = (c as any)?.warehouseRefId
  return wid ? { whId: String(wid), name: String((c as any).name || 'наш склад') } : null
}

export async function postOrderInvoice(cardId: string, actor?: Session | null, dateOverride?: string, opts?: { shipNow?: boolean }) {
  const [o] = await orderRepo.getOrder(cardId)
  if (!o) return { ok: false as const, error: 'Заявка не найдена' }
  if (o.linkedDocId) return { ok: false as const, error: 'Накладная уже проведена' }
  // Закуп со своего склада проводится БЕЗ накладной — второй раз не проводим.
  if (o.kind === 'purchase' && (o as any).posted1c && o.status === 'Проведён') return { ok: false as const, error: 'Заявка уже проведена (поставщик — наш склад, приходная не нужна)' }

  const positions = await orderRepo.positionsByCard(cardId)
  await ensureProductIdsByName(positions, o.orgId)   // позиции без productId: подхватываем по имени, а собранный в каталоге вариант заводим карточкой (иначе строка выпадала из накладной и склад не двигался)
  const withProd = positions.filter(p => p.productId)
  if (!withProd.length) return { ok: false as const, error: 'Нет позиций с товаром из справочника' }
  // Строка без товара в накладную не идёт — раньше это было молча. Пишем в журнал карточки, какие именно
  // (чек кассы не трогаем: там строка «товар соседа» идёт мимо склада намеренно).
  const dropped = positions.filter(p => !p.productId && Number(p.qty) > 0)
  if (dropped.length && (o as any).source !== 'cashier') {
    await orderRepo.insertHistory({ cardId, action: 'chainFail', userName: actor?.name || 'Система',
      detail: `⚠ В накладную НЕ попали (нет в номенклатуре): ${dropped.map(p => `«${p.name1c || p.oral}» ${Number(p.qty)} ${p.unit || 'шт'}`).join(', ')}` })
  }

  const isPurchase = o.kind === 'purchase'
  // Дата документа = рабочая дата (проведение задним числом, если передана), иначе день
  // доставки (delivered), иначе сегодня. dateOverride разрешает ЛЮБУЮ дату (касса мастера).
  const acceptDate = dateOverride || (o.delivered ? toYMD(o.delivered as any) : today())
  const projectId = (o as any).specProjectId || null
  const transitAgent = (o as any).transitAgent || ''

  // ЗАЯВКА ГОЛОВНОГО, КОТОРУЮ ВЫПОЛНИЛ ФИЛИАЛ-ПРОИЗВОДИТЕЛЬ: сначала приход от него (см. postSupplyForCard, branchOnly).
  if (!isPurchase) {
    try { await postSupplyForCard(cardId, acceptDate, actor, { branchOnly: true }) }
    catch (e: any) {
      console.error('branch supply', cardId, e)
      await orderRepo.insertHistory({ cardId, action: 'chainFail', detail: `⚠ Приход от филиала не проведён: ${e?.message || 'ошибка'}`, userName: actor?.name || 'Система' })
    }
  }

  // ── ПОПОЗИЦИОННЫЙ ТРАНЗИТ (сквозная строка) ──────────────────────────────────────
  // Флаг на позиции `transit` (или на всей карточке `o.transit` = «все строки сквозные»).
  // Сквозные строки идут МИМО склада: у продажи — заказчику расходная (реальный долг, склад
  // не трогается по строке) + поставщику приходная (долг сквозного агента, не наш финанс);
  // у закупа — отдельная приходная без склада. Обычные строки — как всегда, со складом.
  const cardTransit = !!(o as any).transit
  // Строка продажи, под которую товар куплен СКВОЗНЫМ закупом (Базар Нипа и т.п.), тоже сквозная: товар едет от
  // поставщика прямо заказчику, Центр-Склад не трогаем (иначе выходил минус, ПР-0191-131226). Вторую приходную
  // поставщику по ней НЕ выписываем — её уже выписал сам закуп.
  const viaBuy = new Set<string>()
  if (o.kind === 'sale') {
    const tb = await orderRepo.transitBuyKeys(o.id, (o as any).parentCardId || null).catch(() => ({ ids: new Set<string>(), names: new Set<string>() }))
    let marked = 0
    for (const p of withProd) {
      const nm = String(p.name1c || p.oral || '').trim().toLowerCase()
      if (!((p.productId && tb.ids.has(String(p.productId))) || (nm && tb.names.has(nm)))) continue
      viaBuy.add(p.id)   // и при повторной проводке (после шага назад) — иначе выписалась бы вторая приходная поставщику
      if (!(p as any).transit) { (p as any).transit = true; marked++; await orderRepo.updatePosition(p.id, { transit: true } as any) }
    }
    if (marked) await orderRepo.insertHistory({ cardId, action: 'invoice', detail: `Сквозной закуп: ${marked} поз. мимо склада (Центр-Склад не тронут)`, userName: actor?.name || 'Система' })
  }
  const isTransit = (p: any) => cardTransit || !!(p as any).transit
  const mkLine = (p: any, price: number, transit: boolean) => ({ productId: p.productId as string, qty: Number(p.qty), price, unit: p.unit || 'шт', sourcePosId: p.id, name: p.name1c || p.oral, widthCm: p.widthCm, transit })

  const wh = isPurchase && o.toWarehouseId ? { id: o.toWarehouseId } : await refsRepo.centralWarehouse(o.orgId)
  if (!wh) return { ok: false as const, error: 'Не найден склад (создайте центральный склад)' }

  // ПОСТАВЩИК ЗАКУПА — ТОЛЬКО ИЗ СТРОКИ (баг 29.11.2026, ЗКП-0015-231126). Контрагент карточки-закупа — это ПОЛУЧАТЕЛЬ
  // (для кого закуп, правило 12.11.2026), а не поставщик. Раньше при пустом поставщике в строке сюда подставлялся он:
  // приходная выходила «от Нипы» при заказчике «Нипа», у Нипы рождалась ложная зеркальная расходная на 600 000 ₸.
  if (isPurchase) {
    const noSup = withProd.filter(p => !p.supplierId)
    if (noSup.length) return { ok: false as const, error: `В закупе не указан поставщик: ${noSup.map(p => p.name1c || p.oral).slice(0, 3).join(', ')}${noSup.length > 3 ? ' и ещё ' + (noSup.length - 3) : ''}. Выберите поставщика в строке — получатель карточки поставщиком не подставляется` }
  }
  const contragentId = isPurchase ? (positions.find(p => p.supplierId)?.supplierId as string) : o.contactId
  if (!contragentId) return { ok: false as const, error: isPurchase ? 'В заявке не указан поставщик' : 'В заявке не указан клиент' }

  const normalPos = withProd.filter(p => !isTransit(p))
  const transitPos = withProd.filter(p => isTransit(p))
  const numbers: string[] = []
  let mainDoc: any = null   // документ-основание карточки (linkedDocId)
  // Группы «контрагент → его строки»: по ним же потом строится зеркальная накладная.
  const docGroups: Array<{ cid: string; pos: any[] }> = []
  const ownNotes: string[] = []   // группы, где поставщик — наш склад (приходная не выписана)

  if (isPurchase) {
    // ЗАКУП: строки АТОМАРНЫ — закуп бывает смешанный (разные поставщики в одной карточке),
    // поэтому приходная выписывается на КАЖДОГО поставщика отдельно. Раньше весь закуп уходил
    // на контрагента первой строки — товар Меллиуса попадал в накладную Нипы.
    const groupBy = (ps: any[]) => {
      const m = new Map<string, any[]>()
      for (const p of ps) { const sid = (p.supplierId as string) || contragentId; const a = m.get(sid) || []; a.push(p); m.set(sid, a) }
      return Array.from(m.entries())
    }
    for (const [sid, ps] of groupBy(normalPos)) {
      // ПОСТАВЩИК — НАШ СКЛАД: приходная не нужна (см. ownWarehouseOf).
      const own = await ownWarehouseOf(sid)
      if (own) {
        if (own.whId !== String(wh.id)) {
          await docSvc.createTransfer({
            fromWarehouseId: own.whId, toWarehouseId: String(wh.id), date: acceptDate,
            lines: ps.map((p: any) => ({ productId: String(p.productId), qty: Number(p.qty), unit: p.unit || 'шт', price: Number(p.price) || 0 })),
            comment: `Перемещение по заявке ${o.id} со склада «${own.name}»`,
          } as any)
          ownNotes.push(`перемещено со склада «${own.name}»`)
        } else ownNotes.push(`поставщик — наш склад «${own.name}», товар уже на складе`)
        continue
      }
      const input: any = { orgId: o.orgId, contragentId: sid, warehouseId: wh.id, lines: ps.map(p => mkLine(p, Number(p.price) || 0, false)), date: acceptDate, sourceOrderId: o.id, projectId, comment: `Из заявки ${o.id}`, noStock: false }
      const d = await docSvc.createPurchase(input); numbers.push(d.number); mainDoc = mainDoc || d
      docGroups.push({ cid: sid, pos: ps })
    }
    for (const [sid, ps] of groupBy(transitPos)) {
      // ПОСТАВЩИК — НАШ СКЛАД: приходная не нужна (см. ownWarehouseOf).
      const own = await ownWarehouseOf(sid)
      if (own) {
        if (false) {
          await docSvc.createTransfer({
            fromWarehouseId: own.whId, toWarehouseId: String(wh.id), date: acceptDate,
            lines: ps.map((p: any) => ({ productId: String(p.productId), qty: Number(p.qty), unit: p.unit || 'шт', price: Number(p.price) || 0 })),
            comment: `Перемещение по заявке ${o.id} со склада «${own.name}»`,
          } as any)
          ownNotes.push(`перемещено со склада «${own.name}»`)
        } else ownNotes.push(`поставщик — наш склад «${own.name}», товар уже на складе`)
        continue
      }
      const input: any = { orgId: o.orgId, contragentId: sid, warehouseId: wh.id, lines: ps.map(p => mkLine(p, Number(p.price) || 0, true)), date: acceptDate, sourceOrderId: o.id, projectId, comment: `Сквозная · закуп мимо склада · ${o.id}`, noStock: true, transit: true, transitAgent }
      const d = await docSvc.createPurchase(input); numbers.push(d.number); mainDoc = mainDoc || d
      // Сквозная У ФИЛИАЛА: мимо НАШЕГО склада, но у него товар реально уходит — зеркало нужно.
      docGroups.push({ cid: sid, pos: ps })
    }
  } else {
    // ПРОДАЖА: заказчику ОДНА расходная на все строки (реальный долг). По сквозным строкам
    // склад не трогается (флаг transit у строки), по обычным — списывается.
    const clientLines = withProd.map(p => mkLine(p, Number(p.price) || 0, isTransit(p)))
    // ПРОДАЖА ПОД ЗАКУП БЕРЁТ ПАРТИЮ СВОЕГО ЗАКУПА (правило владельца 01.12.2026): иначе по общей очереди она
    // списывала самую старую партию, а партию своего закупа потом «забирали» чужие продажи — и под строкой
    // приходной стоял не тот заказчик.
    const lotFirst = await docRepo.purchaseDocsOfSaleCard(o.id).catch(() => [] as string[])
    const input: any = { orgId: o.orgId, contragentId, warehouseId: wh.id, lines: clientLines, date: acceptDate, sourceOrderId: o.id, projectId, lotFirst, comment: `Из заявки ${o.id}`, noStock: false, discountSum: Number((o as any).discountSum) || 0, transit: clientLines.length > 0 && clientLines.every(l => l.transit), transitAgent }
    mainDoc = await docSvc.createSale(input); numbers.push(mainDoc.number)
    // СКВОЗНАЯ ПРОДАЖА ФИЛИАЛУ ТОЖЕ ЗЕРКАЛИТСЯ (правило владельца 20.11.2026). «Мимо склада» —
    // это про НАШ склад: товар едет от поставщика прямо покупателю. Если покупатель — наш
    // филиал (мост orgRefId), у него товар физически появляется, значит приходная ему нужна,
    // иначе лист «не доехал» (так потерялась 02-ПР-0053-101126: у Нипы прихода не было).
    // Для обычного клиента ничего не меняется — цикл ниже уходит только по мостам.
    if (withProd.length) docGroups.push({ cid: contragentId, pos: withProd })

    // Сквозные строки → приходная(ые) поставщику по costPrice (долг сквозного агента, не наш финанс).
    const bySupplier = new Map<string, any[]>()
    for (const p of transitPos) { if (viaBuy.has(p.id)) continue; const sid = p.supplierId as string | null; if (!sid) continue; const a = bySupplier.get(sid) || []; a.push(p); bySupplier.set(sid, a) }
    for (const [sid, ps] of Array.from(bySupplier.entries())) {
      if (await ownWarehouseOf(sid)) continue   // поставщик — наш склад: приходной нет
      const input2: any = { orgId: o.orgId, contragentId: sid, warehouseId: wh.id, lines: ps.map(p => mkLine(p, Number(p.costPrice) || 0, true)), date: acceptDate, sourceOrderId: o.id, projectId, comment: `Сквозная · закуп у поставщика (транзит к заказчику) · ${o.id}`, noStock: true, transit: true, transitAgent }
      const d = await docSvc.createPurchase(input2); numbers.push(d.number)
    }
    if (transitPos.length) {
      const margin = transitPos.reduce((s: number, p: any) => s + Number(p.qty) * (Number(p.price) - Number(p.costPrice)), 0)
      await orderRepo.insertHistory({ cardId, action: 'invoice', detail: `Сквозные строки: ${transitPos.length} шт, маржа ${Math.round(margin)} ₸ (склад не тронут)`, userName: actor?.name || 'Система' })
    }
  }

  // Весь закуп со своего склада: накладной нет, но карточка проводится (дальше — продажа со склада).
  if (!mainDoc && !(isPurchase && ownNotes.length)) return { ok: false as const, error: 'Нет позиций для проведения' }

  // ── Зеркальная накладная в книге связанной орг (филиал-производитель) ──────────
  // Контрагент карточки привязан к другой орг (contragents.orgRefId) → создаём у него
  // ПРОТИВОПОЛОЖНУЮ накладную. Сквозные строки тоже: «мимо склада» — это про НАШ склад, у
  // филиала товар реально появляется. Логист довёз материал К производителю (продажа
  // HQ) → у него ПРИХОД; забрал изделие ОТ производителя (закуп HQ) → у него РАСХОД.
  // Зеркалим ПО ГРУППАМ (у каждого поставщика своя накладная — значит и своё зеркало).
  // ЧЕК КАССЫ МАГАЗИНА НЕ ЗЕРКАЛИТСЯ В ГОЛОВНОЙ (правило владельца). Магазин-продавец торгует
  // СВОИМ товаром со своего склада: даже если кассир ошибочно выбрал покупателем мост «Адал Строй 2»,
  // приходная у головного рождаться не должна — долг остаётся дебиторкой филиала (см. chain в payCard).
  const sellerCheck = o.source === 'cashier' && (await refsRepo.orgById(o.orgId))?.kind === 'seller'
  if (sellerCheck && docGroups.some(g => g.pos.length)) {
    try { await orderRepo.insertHistory({ cardId, action: 'invoiceMirror', detail: 'Зеркало в головной не создано: чек кассы магазина', userName: actor?.name || 'Система' }) } catch { /* журнал не критичен */ }
  }
  try {
    for (const g of docGroups) {
      if (sellerCheck) continue
      if (!g.pos.length) continue
      const [cp] = await docRepo.contragentById(g.cid)
      const refOrg = (cp as any)?.orgRefId as string | undefined
      if (!refOrg || refOrg === o.orgId) continue
      const mwh = await refsRepo.centralWarehouse(refOrg)
      const [back] = await docRepo.contragentByOrgRef(refOrg, o.orgId)   // в книге refOrg — контрагент «наша орг»
      if (!mwh || !back) continue
      // Услуги и «прочий доход» между орг не передаём — только товар (см. onlyGoodsLines).
      const mlines = await docSvc.onlyGoodsLines(g.pos.map(p => mkLine(p, Number(p.price) || 0, false)))
      if (!mlines.length) continue
      const minput: any = { orgId: refOrg, contragentId: back.id, warehouseId: mwh.id, lines: mlines, date: acceptDate, sourceOrderId: o.id, projectId, parentDocId: mainDoc.id, comment: `${isPurchase ? 'Продажа головному' : 'Приход материала'} · заявка ${o.id}` }
      const mdoc = isPurchase ? await docSvc.createSale(minput) : await docSvc.createPurchase(minput)   // HQ закуп→у него расход; HQ продажа→у него приход
      await orderRepo.insertHistory({ cardId, action: 'invoiceMirror', detail: `Зеркальная ${isPurchase ? 'расходная' : 'приходная'} у «${cp.name}»: ${mdoc.number}`, userName: actor?.name || 'Система' })
    }
  } catch { /* зеркало не должно ронять основную накладную */ }

  await orderRepo.updateOrder(cardId, { linkedDocId: mainDoc ? mainDoc.id : null, posted1c: true, screen: 'bookkeeping', status: 'Проведён' })
  // Прямой заказ: приходная проведена — товар на Центр-Складе, значит рождается ДОЧЕРНЯЯ
  // карточка-продажа ПРД (мать ЗКП остаётся с закупом и приходной, связь — parentCardId).
  // Приход пришёл: заявки, под которые собирался этот закуп, уходят логисту.
  if (isPurchase) {
    try { const { releaseSalesOfPostedPurchase } = await import('./procurement.service'); await releaseSalesOfPostedPurchase(cardId, actor) }
    catch (e) { console.error('releaseSales', cardId, e) }
  }
  if (isPurchase && (o as any).directOrder) {
    try { const { createSaleFromPurchase } = await import('./directOrder.service'); await createSaleFromPurchase(cardId, actor) }
    catch (e) { console.error('directSale', cardId, e) }
  }
  // Реальное движение проведено — снимаем резерв карточки (иначе товар остаётся «в резерве»
  // навсегда поверх фактического расхода, и «доступно» уходит в минус).
  try { const { deleteReservesByCard } = await import('../repositories/reserve.repo'); await deleteReservesByCard(cardId) } catch { /* резерв мог не создаваться */ }
  await orderRepo.insertHistory({
    cardId, action: 'invoice',
    detail: numbers.length
      ? `${isPurchase ? 'Приходная' : 'Расходная'} накладная ${numbers.join(' + ')}` + (ownNotes.length ? ` · без приходной: ${Array.from(new Set(ownNotes)).join('; ')}` : '')
      : `Проведено без приходной: ${Array.from(new Set(ownNotes)).join('; ')}`,
    userName: actor?.name || 'Система',
  })
  // ЗАКУП С ПОЛУЧАТЕЛЯМИ В СТРОКАХ — В ДВА ШАГА (железное правило владельца 17.12.2026: «с кнопкой Закуплено он
  // попадает в Готов к отправке, потом с кнопкой Продано — в Продано»). Проводка закупа выписывает ТОЛЬКО приходную;
  // расходную получателю выписывает второй шаг — «✓ Продано / Доставлено» (order.service.shipToRecipients). Здесь
  // сразу делаем лишь перемещение на другой наш склад (это не продажа). Исключение — карточка ЗАДНИМ ЧИСЛОМ
  // (opts.shipNow): всё уже случилось, приход и расход встают одной кнопкой (правило 18.11.2026).
  if (isPurchase) {
    try { const { shipPurchaseRecipients } = await import('./order.service'); await shipPurchaseRecipients(cardId, acceptDate, actor, opts?.shipNow ? 'all' : 'transfers') }
    catch (e) { console.error('shipPurchaseRecipients', cardId, e) }
  }
  return { ok: true as const, number: numbers[0] }
}

// Подхватить productId по имени для позиций, где он пуст (иначе позиция выпадает из накладной).
// 1) точное имя товара из каталога;
// 2) СОБРАННЫЙ В КАТАЛОГЕ ВАРИАНТ (база + цвет/см: «Изделие 7024 19 см», «Изделия №19 белый
//    0.4мм 9003») — заводим карточку от базового товара. Правило владельца: собранный по цвету
//    товар — НОВЫЙ товар, он обязан попасть на склад, чтобы его можно было двигать и продавать.
//    Без этого строка выпадала из накладной: деньги в кассу шли, а остаток не менялся.
async function ensureProductIdsByName(positions: any[], orgId?: string) {
  const need = positions.filter(p => !p.productId && (p.name1c || p.oral))
  if (!need.length) return
  const { db } = await import('../lib/db')
  const { products } = await import('../db/schema')
  const { sql, inArray } = await import('drizzle-orm')
  const names = Array.from(new Set(need.map(p => String(p.name1c || p.oral).trim().toLowerCase())))
  const prods = await db.select({ id: products.id, name: products.name }).from(products).where(inArray(sql`lower(trim(${products.name}))`, names))
  const byName = new Map(prods.map(p => [String(p.name).trim().toLowerCase(), p.id]))
  for (const p of need) {
    const pid = byName.get(String(p.name1c || p.oral).trim().toLowerCase())
    if (pid) { p.productId = pid; try { await orderRepo.updatePosition(p.id, { productId: pid }) } catch {} }
  }
  // ТЕ ЖЕ СЛОВА В ДРУГОМ ПОРЯДКЕ — ТОТ ЖЕ ТОВАР (17.12.2026, ЗК-260-121226): мастер сменил в карточке цвет, и имя
  // собралось «Держатель желоба 120х86х295 (3мм) 7024» вместо «Держатель желоба 7024 120х86х295 (3мм)». Точного
  // совпадения нет, базы-начала нет — строка молча выпала из всех трёх накладных цепочки (заказано 14, ушло 13).
  const left = need.filter(x => !x.productId)
  if (left.length) {
    const byWords = await productsByWords()
    for (const p of left) {
      const pid = byWords.get(wordsKey(String(p.name1c || p.oral)))
      if (pid) { p.productId = pid; try { await orderRepo.updatePosition(p.id, { productId: pid }) } catch {} }
    }
  }
  // Остались без товара → вариант, собранный в каталоге. Заводим карточку от базового товара.
  for (const p of need.filter(x => !x.productId)) {
    const id = await ensureVariantProduct(String(p.name1c || p.oral).trim(), orgId, Number(p.costPrice) || 0)
    if (id) { p.productId = id; try { await orderRepo.updatePosition(p.id, { productId: id }) } catch {} }
  }
}

// Имя как набор слов: регистр и порядок не важны. Товар берём, только если такой набор слов в номенклатуре ОДИН.
const wordsKey = (s: string) => s.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean).sort().join(' ')
async function productsByWords() {
  const { db } = await import('../lib/db')
  const { products } = await import('../db/schema')
  const all = await db.select({ id: products.id, name: products.name }).from(products)
  const m = new Map<string, string>(); const dup = new Set<string>()
  for (const r of all) { const k = wordsKey(String(r.name || '')); if (!k) continue; if (m.has(k)) dup.add(k); else m.set(k, String(r.id)) }
  dup.forEach(k => m.delete(k))
  return m
}

// ПОЗИЦИИ, КОТОРЫЕ ВЫПАДУТ ИЗ НАКЛАДНОЙ: товара нет в номенклатуре — ни по имени, ни по словам, ни базы-начала
// (от которой заводится вариант). Только чтение: ничего не заводит и позиции не трогает. Зовёт цепочка «долг к
// головному» ДО проводки, чтобы отказать с именем позиции, а не провести накладную без неё.
export async function lostPositions(positions: any[]): Promise<string[]> {
  const need = positions.filter(p => !p.productId && (p.name1c || p.oral) && Number(p.qty) > 0)
  if (!need.length) return []
  const { sqlClient } = await import('../lib/db')
  const byWords = await productsByWords()
  const lost: string[] = []
  for (const p of need) {
    const nm = String(p.name1c || p.oral).trim()
    if (byWords.has(wordsKey(nm))) continue
    const rows = await sqlClient`select 1 from products where length(trim(name)) >= 4 and position(lower(trim(name)) in ${nm.toLowerCase()}) = 1 limit 1` as unknown as any[]
    if (!rows.length) lost.push(nm)
  }
  return lost
}

// Карточка варианта: имя позиции начинается с имени базового товара («Изделие» → «Изделие 7024
// 19 см»). Берём самую длинную подходящую базу и копируем её дерево/ед./тип — новый товар ложится
// в ту же папку номенклатуры и сразу двигается по складу. Базы нет → ничего не выдумываем.
async function ensureVariantProduct(name: string, orgId?: string, cost = 0): Promise<string | null> {
  const nm = name.trim()
  if (nm.length < 4) return null
  const { db, sqlClient } = await import('../lib/db')
  const { products } = await import('../db/schema')
  const rows = await sqlClient`
    select id, unit, category, "group", cat, subgroup, spec_type_id, price_in
    from products
    where length(trim(name)) >= 4
      and position(lower(trim(name)) in ${nm.toLowerCase()}) = 1
      and lower(trim(name)) <> ${nm.toLowerCase()}
    order by length(trim(name)) desc limit 1` as unknown as any[]
  const base = rows[0]
  if (!base) return null
  const { randomUUID } = await import('crypto')
  const { ownerOrgFor } = await import('../repositories/refs.repo')
  const id = randomUUID()
  await db.insert(products).values({
    id, name: nm, unit: base.unit || 'шт', category: base.category || 'goods',
    group: base.group || '', cat: base.cat || '', subgroup: base.subgroup || '',
    specTypeId: base.spec_type_id || null,
    variant: true,   // собранный вариант: в общей номенклатуре-шаблоне не показывается
    // Себестоимость: доля листа из строки, иначе закуп базового товара (нужна для возврата по себестоимости).
    priceIn: String(cost > 0 ? cost : Number(base.price_in) || 0),
    ownerOrgId: await ownerOrgFor(orgId),
  } as any)
  return id
}

// ── ЗАДНИМ ЧИСЛОМ: ПРИХОД + РАСХОД ОДНОЙ КНОПКОЙ (правило владельца 19.11.2026) ──────────
// Заказ прошедшего дня вводят, когда всё уже случилось: товар у поставщика взяли и заказчику
// отдали. Поэтому у карточки с ПОСТАВЩИКОМ в строке сначала рождается ПРИХОДНАЯ от поставщика
// (склад +, долг поставщику), а следом обычная расходная заказчику (склад −, долг заказчика);
// себестоимость (FIFO) цепляется за эту же приходную, потому что она проведена раньше.
// Сегодняшние карточки сюда не заходят — у них прежний маршрут: автозакуп → логист → доставка.
// СКВОЗНЫЕ строки пропускаем: у них обе накладные делает postOrderInvoice БЕЗ склада —
// только деньги и долги (drop-ship), и второй приход был бы дублем.
// ФИЛИАЛ ВЫПОЛНИЛ ЗАЯВКУ ГОЛОВНОГО — ОН ТОЖЕ ПРОДАЛ ГОЛОВНОМУ (слово владельца 08.12.2026: «Нипа тоже продаёт
// головному — это постепенный расчёт: он нам отправляет материал, а мы постепенно оплачиваем, выполняя заказы.
// Тоже расход от себя у Нипы, приход головного от Нипы, и уменьшается его долг перед головным»).
// Заявка кабинета головному (Кристалл заказал «Комплектующие») по правилу категории получает поставщиком
// филиал-производителя и уходит мастеру. Раньше при её доставке выписывался ТОЛЬКО расход заказчику: у головного
// товар уходил в минус, у Нипы оставался на складе, её долг не уменьшался (ПР-0136-281126 и ПР-0180-071226 —
// приход проведён руками). Теперь домино одно: проводка заявки сама выписывает приход головного от филиала
// (и зеркальную расходную у филиала), следом — расход заказчику.
// Берём только строки, где поставщик — мост на орг-производителя, и только те, под которые НЕТ живого закупа
// автозакупа (там приход даёт сам закуп ЗП). Цена — прайс ФИЛИАЛА по типу цены его моста на головного
// (у Нипы «спец»: J 400, H 900, углы 550; цвет ищется по базовому товару), нет цены — закуп из карточки товара.
export async function branchSupplyRows(o: any, rows: any[]): Promise<{ rows: any[]; price: Map<string, number> }> {
  const none = { rows: [] as any[], price: new Map<string, number>() }
  const { sqlClient } = await import('../lib/db')
  const [own] = await sqlClient`select kind from organizations where id = ${o.orgId}` as unknown as Array<{ kind: string }>
  if (own?.kind !== 'hq') return none
  const sids = Array.from(new Set(rows.map((p: any) => String(p.supplierId))))
  if (!sids.length) return none
  const prod = await sqlClient`select c.id::text id, g.id::text org from contragents c join organizations g on g.id = c.org_ref_id
    where c.id = any(${sids}) and g.kind = 'producer_seller' and g.id <> ${o.orgId}` as unknown as Array<{ id: string; org: string }>
  if (!prod.length) return none
  const orgOf = new Map(prod.map(x => [x.id, x.org]))
  // товары, под которые оформлен живой закуп — их приход придёт закупом
  const nrm = (s: any) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ё/g, 'е')
  const covered = new Set((await sqlClient`select pl.product from procurement_links pl join orders po on po.id = pl.purchase_card_id
    where pl.sale_card_id = ${o.id} and coalesce(po.is_cancelled, false) = false` as unknown as Array<{ product: string }>).map(x => nrm(x.product)))
  const mine = rows.filter((p: any) => orgOf.has(String(p.supplierId)) && !covered.has(nrm(p.name1c || p.oral)))
  if (!mine.length) return none
  const { priceForClient } = await import('../lib/lineAmount')
  const price = new Map<string, number>()
  for (const org of Array.from(new Set(mine.map((p: any) => orgOf.get(String(p.supplierId)) as string)))) {
    const [bridge] = await sqlClient`select coalesce(price_type, 'retail') pt from contragents where org_id = ${org} and org_ref_id = ${o.orgId} and coalesce(archived, false) = false limit 1` as unknown as Array<{ pt: string }>
    const list = (await sqlClient`select p.name, x.price_retail::float "priceRetail", x.price_opt::float "priceOpt", x.price_spec::float "priceSpec"
      from product_prices x join products p on p.id = x.product_id where x.org_id = ${org}` as unknown as any[])
      .map(x => ({ ...x, key: nrm(x.name), val: priceForClient(x, bridge?.pt || 'retail') })).filter(x => x.val > 0)
      .sort((a, b) => b.key.length - a.key.length)   // самый длинный базовый товар — первым
    for (const p of mine.filter((x: any) => orgOf.get(String(x.supplierId)) === org)) {
      const n = nrm(p.name1c || p.oral)
      const hit = list.find(x => x.key === n) || list.find(x => n.startsWith(x.key + ' '))
      if (hit) price.set(String(p.id), hit.val)
    }
  }
  return { rows: mine, price }
}

export async function postSupplyForCard(cardId: string, date: string, actor?: Session | null, opts?: { branchOnly?: boolean }) {
  const branchOnly = !!opts?.branchOnly
  const [o] = await orderRepo.getOrder(cardId)
  if (!o || o.kind !== 'sale' || o.linkedDocId) return { ok: false as const, skipped: true }
  // Дочь прямого заказа (ПРД): её товар пришёл приходной матери-закупа.
  // Карточка-основание «выполнено филиалом» (branch_done): её приход уже дала цепочка «долг к головному».
  if (branchOnly && ((o as any).parentCardId || (o as any).source === 'branch_done')) return { ok: true as const, numbers: [] as string[] }
  const positions = await orderRepo.positionsByCard(cardId)
  await ensureProductIdsByName(positions, o.orgId)
  const cardTransit = !!(o as any).transit
  let rows = positions.filter((p: any) => p.productId && p.supplierId && !(cardTransit || p.transit))
  // Только строки, где поставщик — наш филиал-производитель, и только без своего закупа (ЗП автозакупа даёт приход сам).
  let branchPrice: Map<string, number> | null = null
  if (branchOnly) {
    const b = await branchSupplyRows(o, rows)
    rows = b.rows; branchPrice = b.price
  }
  if (!rows.length) return { ok: true as const, numbers: [] as string[] }
  const wh = await refsRepo.centralWarehouse(o.orgId)
  if (!wh) return { ok: false as const, error: 'Не найден склад' }
  const { sqlClient } = await import('../lib/db')
  const ids = Array.from(new Set(rows.map((p: any) => String(p.productId))))
  const pin = new Map<string, number>()
  for (const r of (await sqlClient`select id::text id, coalesce(price_in,0)::float p from products where id = any(${ids})` as unknown as Array<any>)) pin.set(r.id, Number(r.p) || 0)
  // Цена прихода: «закуп» строки → закуп из карточки товара → цена продажи (чтобы не принять за 0).
  // У филиала — ЕГО цена головному (прайс филиала по типу цены моста), иначе закуп из карточки товара.
  const costOf = (p: any) => branchPrice
    ? (branchPrice.get(String(p.id)) || pin.get(String(p.productId)) || Number(p.costPrice) || Number(p.price) || 0)
    : (Number(p.costPrice) || pin.get(String(p.productId)) || Number(p.price) || 0)
  const projectId = (o as any).specProjectId || null
  const bySup = new Map<string, any[]>()
  for (const p of rows) { const sid = String(p.supplierId); const a = bySup.get(sid) || []; a.push(p); bySup.set(sid, a) }
  const numbers: string[] = []
  for (const [sid, ps] of Array.from(bySup.entries())) {
    // Поставщик — наш склад: товар уже лежит у нас, приход не нужен (расходная спишет его со склада).
    { const own = await ownWarehouseOf(sid); if (own && own.whId === String(wh.id)) continue }
    // приход от этого поставщика по карточке уже есть (задний день, повторная отметка) — второй не выписываем
    if (branchOnly && (await sqlClient`select 1 from documents where source_order_id = ${o.id} and org_id = ${o.orgId} and type = 'purchase' and status <> 'cancelled' and contragent_id = ${sid} limit 1` as unknown as any[]).length) continue
    const lines = ps.map((p: any) => ({ productId: p.productId as string, qty: Number(p.qty), price: costOf(p), unit: p.unit || 'шт', sourcePosId: p.id, name: p.name1c || p.oral, widthCm: p.widthCm }))
    const d: any = await docSvc.createPurchase({ orgId: o.orgId, contragentId: sid, warehouseId: wh.id, lines, date, sourceOrderId: o.id, projectId, comment: branchOnly ? `Приход от филиала · заявка ${o.id}` : `Приход от поставщика (задним числом) · ${o.id}` } as any)
    numbers.push(d.number)
    // Поставщик — другая наша орг (мост): у неё этим же днём расходная нам.
    try {
      const [cp] = await docRepo.contragentById(sid)
      const refOrg = (cp as any)?.orgRefId as string | undefined
      if (refOrg && refOrg !== o.orgId) {
        const mwh = await refsRepo.centralWarehouse(refOrg)
        const [back] = await docRepo.contragentByOrgRef(refOrg, o.orgId)
        const mlines = await docSvc.onlyGoodsLines(lines)
        if (mwh && back && mlines.length) {
          const md: any = await docSvc.createSale({ orgId: refOrg, contragentId: back.id, warehouseId: mwh.id, lines: mlines, date, sourceOrderId: o.id, projectId, parentDocId: d.id, comment: `Отгрузка нам · заявка ${o.id}` } as any)
          await orderRepo.insertHistory({ cardId, action: 'invoiceMirror', detail: `Зеркальная расходная у «${(cp as any).name}»: ${md.number}`, userName: actor?.name || 'Система' })
        }
      }
    } catch (e) { console.error('supply mirror', cardId, e) }
  }
  if (branchOnly && !numbers.length) return { ok: true as const, numbers }
  await orderRepo.insertHistory({ cardId, action: 'invoice', detail: `${branchOnly ? 'Приход от филиала (он продал головному)' : 'Приход от поставщика (задним числом)'}: ${numbers.join(', ')}`, userName: actor?.name || 'Система' })
  return { ok: true as const, numbers }
}
