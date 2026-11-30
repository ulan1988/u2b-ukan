// Цены по поставщикам: «этот поставщик продаёт этот товар по такой цене» (правило владельца 30.11.2026).
import { sqlClient } from '../lib/db'

export async function pricesOfSupplier(supplierId: string): Promise<Record<string, number>> {
  const rows = await sqlClient`select product_id::text pid, price::float p from supplier_prices where supplier_id = ${supplierId}` as unknown as Array<{ pid: string; p: number }>
  return Object.fromEntries(rows.map(r => [r.pid, Number(r.p) || 0]))
}

export async function upsertPrice(supplierId: string, productId: string, price: number) {
  await sqlClient`insert into supplier_prices (supplier_id, product_id, price, updated_at) values (${supplierId}, ${productId}, ${String(price)}, now())
    on conflict (supplier_id, product_id) do update set price = excluded.price, updated_at = now()`
}
