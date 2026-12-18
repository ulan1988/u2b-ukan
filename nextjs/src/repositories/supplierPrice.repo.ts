// Цены по поставщикам: «этот поставщик продаёт этот товар по такой цене» (правило владельца 30.11.2026).
import { sqlClient } from '../lib/db'

export async function pricesOfSupplier(supplierId: string): Promise<Record<string, number>> {
  const rows = await sqlClient`select product_id::text pid, price::float p from supplier_prices where supplier_id = ${supplierId}` as unknown as Array<{ pid: string; p: number }>
  return Object.fromEntries(rows.map(r => [r.pid, Number(r.p) || 0]))
}

// ПОСТАВЩИК — НАША ОРГАНИЗАЦИЯ (мост org_ref_id): её прайс и тип цены, по которому она продаёт покупателю-орг.
// Только производитель и головной: у них прайс для своих — договорная цена (Нипа «спец», Адал Строй «опт»).
export async function ownOrgPriceList(supplierId: string): Promise<{ priceType: string; list: Array<{ name: string; priceRetail: number; priceOpt: number; priceSpec: number }>; products: Array<{ id: string; name: string }> } | null> {
  const [c] = await sqlClient`select c.org_id::text buyer, g.id::text org from contragents c join organizations g on g.id = c.org_ref_id
    where c.id = ${supplierId} and g.kind in ('producer_seller', 'hq') and g.id <> c.org_id` as unknown as Array<{ buyer: string; org: string }>
  if (!c) return null
  const [bridge, list, products] = await sqlClient.transaction([
    sqlClient`select coalesce(price_type, 'retail') pt from contragents where org_id = ${c.org} and org_ref_id = ${c.buyer} and coalesce(archived, false) = false limit 1`,
    sqlClient`select p.name, x.price_retail::float "priceRetail", x.price_opt::float "priceOpt", x.price_spec::float "priceSpec"
      from product_prices x join products p on p.id = x.product_id where x.org_id = ${c.org}`,
    sqlClient`select id::text id, name from products where coalesce(archived, false) = false and coalesce(no_cost, false) = false`,
  ]) as unknown as [Array<{ pt: string }>, any[], Array<{ id: string; name: string }>]
  return { priceType: bridge[0]?.pt || 'retail', list, products }
}

export async function upsertPrice(supplierId: string, productId: string, price: number) {
  await sqlClient`insert into supplier_prices (supplier_id, product_id, price, updated_at) values (${supplierId}, ${productId}, ${String(price)}, now())
    on conflict (supplier_id, product_id) do update set price = excluded.price, updated_at = now()`
}
