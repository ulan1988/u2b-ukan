// ЦЕНЫ ПО ПОСТАВЩИКАМ — сервис. Цена запоминается, когда приходная от поставщика создана или исправлена, и подставляется
// в закуп (форма заказа, накладная). Изделия (цена за см) и услуги не запоминаем. Зеркала между нашими орг (parent_doc_id)
// не запоминаем — там цена перекладывается автоматически, а не договорная.
import * as repo from '../repositories/supplierPrice.repo'

export const pricesOfSupplier = (supplierId: string) => repo.pricesOfSupplier(supplierId)

export async function savePrices(supplierId: string, items: Array<{ productId: string; price: number }>) {
  let saved = 0
  for (const it of items) {
    const price = Math.round((Number(it.price) || 0) * 1e6) / 1e6
    if (!it.productId || !(price > 0)) continue
    await repo.upsertPrice(supplierId, it.productId, price); saved++
  }
  return { ok: true as const, saved }
}

// Запомнить цены приходной (создание / правка проведённой). Никогда не роняет основную операцию.
export async function rememberFromDocument(docId: string) {
  try {
    const { sqlClient } = await import('../lib/db')
    const [d] = await sqlClient`select type, contragent_id, parent_doc_id, status from documents where id = ${docId}` as unknown as Array<any>
    if (!d || d.type !== 'purchase' || d.status === 'cancelled' || d.parent_doc_id || !d.contragent_id) return { ok: true as const, saved: 0 }
    const ls = await sqlClient`select l.product_id::text pid, l.price::float p from document_lines l join products x on x.id = l.product_id
      where l.document_id = ${docId} and l.price > 0 and coalesce(l.width_cm, 0) = 0 and coalesce(x.no_cost, false) = false` as unknown as Array<{ pid: string; p: number }>
    return await savePrices(String(d.contragent_id), ls.map(l => ({ productId: l.pid, price: l.p })))
  } catch (e) { console.error('rememberSupplierPrices', docId, e); return { ok: true as const, saved: 0 } }
}
