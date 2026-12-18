// ЦЕНЫ ПО ПОСТАВЩИКАМ — сервис. Цена запоминается, когда приходная от поставщика создана или исправлена, и подставляется
// в закуп (форма заказа, накладная). Изделия (цена за см) и услуги не запоминаем. Зеркала между нашими орг (parent_doc_id)
// не запоминаем — там цена перекладывается автоматически, а не договорная.
import * as repo from '../repositories/supplierPrice.repo'

// ЦЕНЫ СВОЕГО ПОСТАВЩИКА, А НЕ ЗАВОДА (слово владельца 18.12.2026: «поставщик листогиб, а предлагает цены Завод Металл
// профиль — он должен сохранить цены по группировкам поставщиков»). Сначала — то, что запомнено за поставщиком из его
// приходных. Поставщик — наша организация (Нипа листогиб, Адал Строй 2): чего в запомненном нет, берётся из ЕЁ прайса
// по типу цены, по которому она нам продаёт (у Нипы для головного «спец»: J 400, H 900, углы 550). Цвет ищется по
// базовому товару — самое длинное имя-начало («J - профиль 7004» → «J - профиль»). Изделия (цена за см) не берём.
export async function pricesOfSupplier(supplierId: string): Promise<Record<string, number>> {
  const own = await repo.pricesOfSupplier(supplierId)
  try {
    const src = await repo.ownOrgPriceList(supplierId)
    if (!src) return own
    const { priceForClient, isIzdelie } = await import('../lib/lineAmount')
    const nrm = (s: any) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ё/g, 'е')
    const list = src.list.filter(x => !isIzdelie(x.name)).map(x => ({ key: nrm(x.name), val: priceForClient(x, src.priceType) }))
      .filter(x => x.val > 0 && x.key).sort((a, b) => b.key.length - a.key.length)
    const out: Record<string, number> = {}
    for (const p of src.products) {
      if (isIzdelie(p.name)) continue
      const n = nrm(p.name)
      const hit = list.find(x => x.key === n) || list.find(x => n.startsWith(x.key + ' '))
      if (hit) out[p.id] = hit.val
    }
    return { ...out, ...own }
  } catch (e) { console.error('pricesOfSupplier list', supplierId, e); return own }
}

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
