// Похожие карточки (правило владельца 08.12.2026: «если 80% одинаковые карточки — сразу сверять и предупреждать»).
// Только чтение. Имя позиции сравниваем в нижнем регистре, без лишних пробелов, ё = е.
import { sqlClient } from '../lib/db'

// Строки карточек-кандидатов: тот же вид, не отменена, не черновик, не чек кассы и не карточка-основание.
// Берём НЕЗАКРЫТЫЕ (без накладной) любого возраста и любые за последние 2 суток (повторное оформление).
export async function candidateLines(f: { orgId?: string | null; kind?: string | null; contactId?: string | null; fromId?: string | null; names: string[] }) {
  if (!f.names.length) return []
  const org = f.orgId || null, contact = f.contactId || null, from = f.fromId || null, kind = f.kind || null
  return await sqlClient`
    select o.id, o.kind, o.parent_card_id as "parentId", o.status, o.prod_phase as "prodPhase", o.from_name as "fromName", c.name as contact,
           to_char(o.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "createdAt", (o.linked_doc_id is not null) as posted,
           replace(regexp_replace(lower(trim(coalesce(nullif(p.name1c, ''), p.oral, ''))), '[[:space:]]+', ' ', 'g'), 'ё', 'е') as name,
           p.qty::float as qty,
           (select count(*)::int from order_positions x where x.card_id = o.id) as size
    from orders o
    join order_positions p on p.card_id = o.id
    left join contragents c on c.id = o.contact_id
    where (${kind}::text is null or o.kind = ${kind}::text)
      and coalesce(o.is_cancelled, false) = false and coalesce(o.is_draft, false) = false
      and coalesce(o.source, '') not in ('cashier', 'branch_done')
      and ((o.linked_doc_id is null and coalesce(o.posted_1c, false) = false and coalesce(o.screen, '') not in ('bookkeeping', 'archive'))
           or o.created_at > (now() at time zone 'UTC') - interval '2 days')
      and (${org}::uuid is null or o.org_id = ${org}::uuid)
      and (${contact}::uuid is null or o.contact_id = ${contact}::uuid)
      and (${from}::uuid is null or o.from_id = ${from}::uuid)
      and replace(regexp_replace(lower(trim(coalesce(nullif(p.name1c, ''), p.oral, ''))), '[[:space:]]+', ' ', 'g'), 'ё', 'е') = any(${f.names})
  ` as unknown as Array<{ id: string; kind: string; parentId: string | null; status: string; prodPhase: string; fromName: string; contact: string | null; createdAt: any; posted: boolean; name: string; qty: number; size: number }>
}

// Автозакуп: какие из выбранных позиций заявок УЖЕ заказаны у филиала-производителя самой заявкой
// (поставщик строки — мост на орг-производителя, позиция не доставлена, карточка не отменена).
export async function positionsAtMaster(posIds: string[]) {
  if (!posIds.length) return []
  return await sqlClient`
    select p.id, p.card_id as "cardId", coalesce(nullif(p.name1c, ''), p.oral, '') as name, p.qty::float as qty, p.unit,
           s.name as supplier, o.prod_phase as "prodPhase", o.status
    from order_positions p
    join orders o on o.id = p.card_id
    join contragents s on s.id = p.supplier_id
    join organizations g on g.id = s.org_ref_id
    where p.id = any(${posIds}) and g.kind = 'producer_seller'
      and coalesce(p.status, '') <> 'Доставлено' and coalesce(o.is_cancelled, false) = false and o.linked_doc_id is null
    order by p.card_id, p.id
  ` as unknown as Array<{ id: string; cardId: string; name: string; qty: number; unit: string; supplier: string; prodPhase: string; status: string }>
}
