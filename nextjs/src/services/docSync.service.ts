// Центральное управление накладными: наша РАСХОДНАЯ — мать, зеркальные ПРИХОДНЫЕ филиалов —
// дочери (documents.parent_doc_id). Правим мать один раз и жмём «Применить всем» — состав,
// количество и цены разъезжаются по всем дочерним, а филиалы получают уведомление и флаг
// «не проверено». Так не нужно дозваниваться каждому.
//
// Правило склада (решение владельца): применяем ВСЕГДА, но если у филиала остаток уходит
// в минус (товар уже перепродан) — возвращаем предупреждение и помечаем документ.
import * as docRepo from '../repositories/document.repo'
import { randomUUID } from 'crypto'
import { lineAmount } from '../lib/lineAmount'
import type { Session } from '../lib/auth'

const num = (n: any) => Number(n) || 0

export type SyncWarning = { doc: string; product: string; left: number }

// auto=true — жёсткое правило «расход = приход получателя»: вызывается САМО после любой правки расходной.
// Тогда обновляем только зеркальные ПРИХОДНЫЕ (отгрузку получателю — расходную со своими ценами — не трогаем).
export async function applyToChildren(docId: string, actor?: Session | null, auto = false) {
  const [mother] = await docRepo.getDoc(docId)
  if (!mother) return { ok: false as const, error: 'Накладная не найдена' }
  if (mother.status === 'cancelled') return { ok: false as const, error: 'Накладная отменена' }
  let children = await docRepo.childDocs(docId)
  if (auto) children = mother.type === 'sale' ? children.filter(c => c.type === 'purchase') : []
  if (auto && !children.length) return { ok: true as const, synced: 0, warnings: [] as SyncWarning[] }
  if (!children.length) return { ok: false as const, error: 'У этой накладной нет дочерних (филиальных) накладных' }

  let src = await docRepo.linesWithProduct(docId)
  if (auto) { const { onlyGoodsLines } = await import('./document.service'); src = await onlyGoodsLines(src as any[]) as typeof src }   // услуги между орг не ходят
  const warnings: SyncWarning[] = []
  let synced = 0

  for (const child of children) {
    const cur = await docRepo.linesWithProduct(child.id)
    const byProduct = new Map<string, any>()
    for (const l of cur) if (l.productId) byProduct.set(l.productId, l)

    // ЦЕНЫ — ПО ПРАВИЛУ «ЗАКУП → ПРИХОДНАЯ, ПРОДАЖА → РАСХОДНАЯ» (правило владельца 29.11.2026).
    //  • Дочь в ДРУГОЙ орг — зеркало той же сделки (наша расходная = его приходная): состав, кол-во и ЦЕНЫ как у матери.
    //  • Дочь в ТОЙ ЖЕ орг и другого типа — следующее звено цепочки (приходная ГО от филиала → расходная ГО покупателю):
    //    у неё СВОИ цены продажи. Шлём только состав и количество; цену существующей строки не трогаем, новой строке
    //    ставим цену из прайса своей орг по типу цены покупателя, нет её — цену матери (чтобы не отгрузить за 0).
    //    Раньше сюда уезжали цены закупа: расходная покупателю теряла наценку головного (ЗК-156: 2 625 → 2 600).
    const ownPrices = !auto && String(child.orgId) === String(mother.orgId) && child.type !== mother.type
    const salePrice = new Map<string, number>()
    if (ownPrices && child.type === 'sale' && child.contragentId) {
      const { sqlClient } = await import('../lib/db')
      const ids = src.map(l => l.productId).filter(Boolean) as string[]
      const [cl] = await sqlClient`select coalesce(price_type, 'retail') pt from contragents where id = ${child.contragentId} limit 1` as unknown as Array<any>
      const pt = (cl?.pt as string) || 'retail'
      const pp = ids.length ? await sqlClient`select product_id::text pid, price_retail::float r, price_opt::float o, price_spec::float s from product_prices where org_id = ${child.orgId} and product_id = any(${ids})` as unknown as Array<any> : []
      for (const x of pp) salePrice.set(x.pid, Number(pt === 'opt' ? x.o : pt === 'spec' ? x.s : x.r) || 0)
    }

    // 1. Приводим состав дочерней к матери: правим общие строки, добавляем новые.
    const keep = new Set<string>()
    const newLines: any[] = []
    for (const l of src) {
      if (!l.productId) continue
      const ex = byProduct.get(l.productId)
      const price = !ownPrices ? num(l.price) : ex ? num(ex.price) : (salePrice.get(String(l.productId)) || num(l.price))
      const amount = auto ? num(l.amount) : lineAmount({ name: (l as any).name, qty: l.qty, price, widthCm: (l as any).widthCm })   // авто: сумма строки ровно как у расходной
      if (ex) {
        keep.add(ex.id)
        await docRepo.updateLine(ex.id, { qty: String(l.qty), price: String(price), amount: String(amount), unit: l.unit || 'шт', widthCm: (l as any).widthCm != null ? String((l as any).widthCm) : null } as any)
      } else {
        newLines.push({ id: randomUUID(), documentId: child.id, productId: l.productId, role: 'main', qty: String(l.qty), unit: l.unit || 'шт', price: String(price), amount: String(amount), widthCm: (l as any).widthCm != null ? String((l as any).widthCm) : null })
      }
    }
    if (newLines.length) await docRepo.insertLines(newLines as any)
    // 2. Строки, которых в матери больше нет, — убираем.
    for (const l of cur) if (!keep.has(l.id) && !newLines.some(n => n.id === l.id)) await docRepo.deleteLine(l.id)

    // 3. Движения склада переписываем по новому составу (дочерняя — приход филиала).
    const after = await docRepo.linesWithProduct(child.id)
    const sign = child.type === 'purchase' ? 1 : -1
    if (!child.transit && child.warehouseId) {
      await docRepo.replaceMovements(child.id, after.filter(l => l.productId).map(l => ({
        id: randomUUID(), orgId: child.orgId, warehouseId: child.warehouseId as string,
        productId: l.productId as string, qty: String(sign * num(l.qty)), documentId: child.id, date: mother.date,
      })) as any)
      // 4. Предупреждение: остаток филиала ушёл в минус (товар уже перепродан).
      const ids = after.map(l => l.productId).filter(Boolean) as string[]
      const left = await docRepo.stockByProducts(child.orgId, child.warehouseId as string, ids)
      for (const l of after) {
        const q = l.productId ? left[l.productId] : 0
        if (l.productId && q < 0) warnings.push({ doc: child.number, product: (l as any).name || '', left: q })
      }
    }

    // 5. Итог + сброс «проверено»: филиал должен заново подтвердить изменённый документ.
    const subtotal = after.reduce((s, l) => s + num(l.amount), 0)
    const total = auto ? num(mother.total) : subtotal
    // День дочерней = день матери: головной провёл задним числом — филиал приходует тем же
    // днём (иначе остатки и отчёты двух орг разъедутся по дням).
    await docRepo.updateDoc(child.id, { total: String(total), ...(auto ? { discountSum: (mother as any).discountSum, discountPct: (mother as any).discountPct } : {}), date: mother.date, reviewed: false, contragentAccepted: false } as any)
    synced++

    await docRepo.insertDocHistory({ documentId: child.id, action: 'applied', detail: `Состав и цены получены от ${mother.number} · итог ${Math.round(total)} ₸`, userName: actor?.name || 'Система' } as any)
    try {
      const { notifyOrgAdmins } = await import('./notifyHelpers')
      await notifyOrgAdmins(child.orgId, `✏️ Накладная ${child.number} изменена головным (${Math.round(total).toLocaleString('ru-RU')} ₸) — проверьте состав и цены.`)
    } catch { /* уведомление не должно ронять синхронизацию */ }
  }

  await docRepo.insertDocHistory({ documentId: docId, action: 'applyAll', detail: `Разослано дочерним: ${children.map(c => c.number).join(', ')}${warnings.length ? ` · предупреждений: ${warnings.length}` : ''}`, userName: actor?.name || 'Система' } as any)
  return { ok: true as const, synced, warnings }
}
