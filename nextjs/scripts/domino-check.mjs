// ДОМИНО-КОНТРОЛЬ: проверка инвариантов из docs/DOMINO-MODEL.md по живой базе. ТОЛЬКО ЧТЕНИЕ.
// Запуск (из папки nextjs):  node scripts/domino-check.mjs            — сводка + первые находки
//                            node scripts/domino-check.mjs --all      — все находки
//                            node scripts/domino-check.mjs --json f   — полный отчёт в файл
//                            node scripts/domino-check.mjs D02 D03    — только названные правила
// Номера правил (D01…) совпадают с каталогом в docs/DOMINO-MODEL.md, раздел 3.
import fs from 'fs'
import { neon } from '@neondatabase/serverless'

const env = fs.readFileSync('.env.local', 'utf8')
const url = env.split(/\r?\n/).find(l => l.startsWith('DATABASE_URL=')).slice(13).replace(/^['"]|['"]$/g, '').trim()
const sql = neon(url)
const SINCE = '2026-11-01'   // дата отсечения: всё, что раньше, сидит в начальных остатках

const args = process.argv.slice(2)
const ALL = args.includes('--all')
const jsonAt = args.indexOf('--json')
const jsonFile = jsonAt >= 0 ? args[jsonAt + 1] : null
const only = args.filter(a => /^D\d+$/.test(a))

const checks = [
  { id: 'D01', sev: '🔴', title: 'Количество по товару не совпадает у зеркальной пары накладных (разные орг)',
    run: () => sql`
      with pair as (
        select c.id child, p.id parent, c.number cn, p.number pn, co.name corg, po.name porg, p.date::text dt
        from documents c join documents p on p.id = c.parent_doc_id
        join organizations co on co.id = c.org_id join organizations po on po.id = p.org_id
        where c.org_id <> p.org_id and c.status = 'posted' and p.status = 'posted' and p.date >= ${SINCE}),
      cq as (select pr.child, pr.parent, l.product_id pid, sum(l.qty) q from pair pr join document_lines l on l.document_id = pr.child group by 1, 2, 3),
      pq as (select pr.child, pr.parent, l.product_id pid, sum(l.qty) q from pair pr join document_lines l on l.document_id = pr.parent
             join products x on x.id = l.product_id where coalesce(x.no_cost, false) = false group by 1, 2, 3),
      u as (select child, parent, pid from cq union select child, parent, pid from pq)
      select pr.dt, pr.pn || ' (' || pr.porg || ')' мать, pr.cn || ' (' || pr.corg || ')' зеркало,
             (select name from products where id = u.pid) товар, coalesce(pq.q, 0)::float у_матери, coalesce(cq.q, 0)::float у_зеркала
      from u join pair pr on pr.child = u.child and pr.parent = u.parent
      left join cq on cq.child = u.child and cq.pid = u.pid left join pq on pq.child = u.child and pq.pid = u.pid
      where u.pid is not null and coalesce(pq.q, 0) <> coalesce(cq.q, 0) order by pr.dt` },

  { id: 'D02', sev: '🔴', title: 'Цепочка «через филиал»: расходная ГО заказчику ≠ приходной ГО от филиала по количеству',
    run: () => sql`
      with pair as (
        select s.id sale, p.id pur, s.number sn, p.number pn, s.date::text dt
        from documents s join documents p on p.id = s.parent_doc_id
        where s.org_id = p.org_id and s.type = 'sale' and p.type = 'purchase' and s.status = 'posted' and p.status = 'posted' and s.date >= ${SINCE})
      select pr.dt, pr.pn приходная, pr.sn расходная, (select name from products where id = x.pid) товар, x.pq::float пришло, x.sq::float ушло
      from pair pr join lateral (
        select coalesce(a.product_id, b.product_id) pid, coalesce(a.q, 0) pq, coalesce(b.q, 0) sq
        from (select product_id, sum(qty) q from document_lines where document_id = pr.pur group by 1) a
        full join (select product_id, sum(qty) q from document_lines where document_id = pr.sale group by 1) b on b.product_id = a.product_id) x on true
      where x.pq <> x.sq order by pr.dt` },

  { id: 'D03', sev: '🟠', title: 'Накладная на мост (другая наша орг) без зеркала у этой орг',
    run: () => sql`
      select d.date::text dt, o.name орг, d.type тип, d.number номер, c.name контрагент, d.total::float сумма
      from documents d join contragents c on c.id = d.contragent_id join organizations o on o.id = d.org_id
      left join orders card on card.id = d.source_order_id
      where d.status = 'posted' and d.date >= ${SINCE} and d.type in ('sale', 'purchase')
        and c.org_ref_id is not null and c.org_ref_id <> d.org_id
        -- у неё нет дочернего зеркала в орг моста…
        and not exists (select 1 from documents m where m.org_id = c.org_ref_id and m.status <> 'cancelled' and (m.parent_doc_id = d.id or m.origin_doc_id = d.id))
        -- …и она сама не зеркало документа той орг
        and not exists (select 1 from documents p where p.id = d.parent_doc_id and p.org_id = c.org_ref_id)
        and not exists (select 1 from documents m where m.org_id = c.org_ref_id and m.status = 'posted' and m.type <> d.type
                        and d.source_order_id is not null and (m.source_order_id = d.source_order_id
                          or m.source_order_id in (select id from orders where parent_card_id = d.source_order_id)
                          or m.source_order_id = (select parent_card_id from orders where id = d.source_order_id)))
        -- исключения: чек кассы магазина (не зеркалится), только услуги/прочий доход
        and not (coalesce(card.source, '') = 'cashier' and o.kind = 'seller')
        and exists (select 1 from document_lines l join products p on p.id = l.product_id where l.document_id = d.id and coalesce(p.no_cost, false) = false)
      order by d.date` },

  { id: 'D04', sev: '🔴', title: 'Контрагент документа из книги ЧУЖОЙ организации (не шаренный головным)',
    run: () => sql`
      select d.date::text dt, o.name орг, d.type тип, d.number номер, c.name контрагент, co.name чья_книга
      from documents d join contragents c on c.id = d.contragent_id join organizations o on o.id = d.org_id
      join organizations co on co.id = c.org_id
      where d.status = 'posted' and d.date >= ${SINCE} and c.org_id <> d.org_id
        and not (co.kind = 'hq' and c.org_ref_id is null)   -- контрагенты головного шарятся филиалам (правило 20.11)
      order by d.date` },

  { id: 'D05', sev: '🟠', title: 'Карточка-основание ГО (branch_done): позиции ≠ строкам её расходной',
    run: () => sql`
      select o.id карточка, o.status статус, d.number расходная,
        (select count(*)::int from order_positions p where p.card_id = o.id) позиций,
        (select count(*)::int from document_lines l where l.document_id = d.id) строк,
        (select coalesce(sum(qty), 0)::float from order_positions p where p.card_id = o.id) кол_карточки,
        (select coalesce(sum(qty), 0)::float from document_lines l where l.document_id = d.id) кол_накладной
      from orders o join documents d on d.id = o.linked_doc_id
      where o.source = 'branch_done' and o.is_cancelled = false and o.created_at >= ${SINCE}
        and ((select coalesce(sum(qty), 0) from order_positions p where p.card_id = o.id) <> (select coalesce(sum(qty), 0) from document_lines l where l.document_id = d.id)
          or d.status = 'cancelled')` },

  { id: 'D06', sev: '🔴', title: 'Карточка ссылается на отменённую/несуществующую накладную',
    run: () => sql`
      select o.id карточка, org.name орг, o.screen экран, o.status статус, coalesce(d.number, '— нет документа —') накладная, d.status статус_накл
      from orders o join organizations org on org.id = o.org_id left join documents d on d.id = o.linked_doc_id
      where o.linked_doc_id is not null and o.is_cancelled = false and o.created_at >= ${SINCE}
        and (d.id is null or d.status = 'cancelled')` },

  { id: 'D07', sev: '🟠', title: 'Проведённая накладная ссылается на карточку, которой нет',
    run: () => sql`
      select d.date::text dt, org.name орг, d.type тип, d.number номер, d.source_order_id карточка
      from documents d join organizations org on org.id = d.org_id
      where d.status = 'posted' and d.date >= ${SINCE} and d.source_order_id is not null
        and not exists (select 1 from orders o where o.id = d.source_order_id)` },

  { id: 'D08', sev: '🔴', title: 'Движения склада не равны строкам проведённой накладной (или есть у отменённой)',
    run: () => sql`
      select d.date::text dt, org.name орг, d.type тип, d.number номер, d.status статус,
        x.lq::float строки, x.mq::float движения
      from documents d join organizations org on org.id = d.org_id
      join lateral (select
        (select coalesce(sum(l.qty), 0) from document_lines l join products p on p.id = l.product_id
          where l.document_id = d.id) lq,
        (select coalesce(sum(abs(m.qty)), 0) from stock_movements m where m.document_id = d.id and m.kind = 'move') mq) x on true
      where d.date >= ${SINCE} and d.type in ('sale', 'purchase', 'return_in')
        and ((d.status = 'cancelled' and x.mq > 0)
          or (d.status = 'posted' and x.mq > 0 and x.mq <> x.lq))
      order by d.date` },

  { id: 'D09', sev: '🟠', title: 'Дата движения склада ≠ дате накладной',
    run: () => sql`
      select d.date::text дата_накл, m.date::text дата_движения, org.name орг, d.number номер, count(*)::int движений
      from stock_movements m join documents d on d.id = m.document_id join organizations org on org.id = d.org_id
      where d.status = 'posted' and d.date >= ${SINCE} and m.date <> d.date and d.merged_into is null
        and not exists (select 1 from documents s where s.merged_into = d.id)
      group by 1, 2, 3, 4 order by 1` },

  { id: 'D10', sev: '🟠', title: 'Даты цепочки разъехались (зеркало / отгрузка получателю на другой день, чем мать)',
    run: () => sql`
      select p.date::text мать_дата, c.date::text дочь_дата, po.name || ' ' || p.number мать, co.name || ' ' || c.number дочь
      from documents c join documents p on p.id = coalesce(c.parent_doc_id, c.origin_doc_id)
      join organizations po on po.id = p.org_id join organizations co on co.id = c.org_id
      where c.status = 'posted' and p.status = 'posted' and c.date <> p.date and p.date >= ${SINCE} order by 1` },

  { id: 'D11', sev: '🟠', title: 'Закуп «в воздухе»: в Исходящих, позиции на плече филиала (leg=1), накладной нет больше суток',
    run: () => sql`
      select o.id карточка, o.status статус, o.created_at::date создан,
        (select string_agg(distinct c.name, ', ') from order_positions p join contragents c on c.id = p.supplier_id where p.card_id = o.id) поставщик,
        (select string_agg(distinct u.name, ', ') from order_positions p join users u on u.id = p.resp_user_id where p.card_id = o.id) закреплён
      from orders o
      where o.kind = 'purchase' and o.screen = 'outgoing' and o.is_cancelled = false and o.linked_doc_id is null
        and coalesce(o.posted_1c, false) = false and o.created_at < now() - interval '1 day'
        and not exists (select 1 from order_positions p where p.card_id = o.id and p.leg <> 1)
        and exists (select 1 from order_positions p where p.card_id = o.id)` },

  { id: 'D12', sev: '🟠', title: 'Связь автозакупа ведёт на карточку, которой нет или она отменена',
    run: () => sql`
      select l.purchase_card_id закуп, l.sale_card_id продажа, l.product товар, l.qty::float кол
      from procurement_links l
      left join orders a on a.id = l.purchase_card_id left join orders b on b.id = l.sale_card_id
      where a.id is null or b.id is null or a.is_cancelled or b.is_cancelled` },

  { id: 'D13', sev: '🟠', title: 'Заявка ждёт закупа, хотя закуп уже проведён (в Приёмке/Входящих)',
    run: () => sql`
      select distinct s.id продажа, s.screen экран, s.status статус, p.id закуп, p.status статус_закупа
      from procurement_links l join orders s on s.id = l.sale_card_id join orders p on p.id = l.purchase_card_id
      where s.is_cancelled = false and s.screen in ('incoming', 'reception') and s.source <> 'branch_done'
        and s.status not in ('Доставлено', 'Выполнено', 'Проведён') and s.created_at >= ${SINCE}
        and (p.linked_doc_id is not null or coalesce(p.posted_1c, false))
        and not exists (select 1 from procurement_links l2 join orders p2 on p2.id = l2.purchase_card_id
                        where l2.sale_card_id = s.id and p2.linked_doc_id is null and coalesce(p2.posted_1c, false) = false and p2.is_cancelled = false)` },

  { id: 'D14', sev: '🔴', title: 'Проведённая расходная на 0 ₸ (цена продажи потерялась по дороге)',
    run: () => sql`
      select d.date::text dt, org.name орг, d.number номер, c.name покупатель,
        (select count(*)::int from document_lines l where l.document_id = d.id) строк
      from documents d join organizations org on org.id = d.org_id left join contragents c on c.id = d.contragent_id
      where d.status = 'posted' and d.type = 'sale' and d.date >= ${SINCE} and d.total = 0
        and exists (select 1 from document_lines l where l.document_id = d.id and l.qty > 0) order by d.date` },

  { id: 'D15', sev: '🔴', title: 'Изделие: цена «за см» больше 200 ₸ (вписана цена штуки → сумма завышена в N раз)',
    run: () => sql`
      select d.date::text dt, org.name орг, d.type тип, d.number номер, l.name товар, l.qty::float кол, l.width_cm::float см, l.price::float цена_за_см, l.amount::float сумма
      from document_lines l join documents d on d.id = l.document_id join organizations org on org.id = d.org_id
      where d.status = 'posted' and d.date >= ${SINCE} and d.type in ('sale', 'purchase')
        and coalesce(l.width_cm, 0) > 0 and l.name ilike 'Изделие%' and l.price > 200 order by d.date` },

  { id: 'D16', sev: '🔴', title: 'Платёж привязан к отменённой накладной (висящие деньги)',
    run: () => sql`
      select p.date::text dt, org.name орг, p.direction напр, p.amount::float сумма, a.name счёт, d.type тип, d.number накладная
      from payments p join documents d on d.id = p.document_id join organizations org on org.id = p.org_id
      left join cash_accounts a on a.id = p.cash_account_id
      where d.status = 'cancelled' and p.date >= ${SINCE} order by p.date` },

  { id: 'D17', sev: '🔴', title: 'Платёж проведён по счёту другой организации',
    run: () => sql`
      select p.date::text dt, org.name орг_платежа, ao.name орг_счёта, a.name счёт, p.direction напр, p.amount::float сумма
      from payments p join cash_accounts a on a.id = p.cash_account_id
      join organizations org on org.id = p.org_id join organizations ao on ao.id = a.org_id
      where a.org_id <> p.org_id and p.date >= ${SINCE} order by p.date` },

  { id: 'D18', sev: '🟠', title: 'QR магазина: приход на банковский счёт за день ≠ инкассации головному',
    run: () => sql`
      select p.date::text dt, org.name магазин,
        sum(case when p.direction = 'in' then p.amount else 0 end)::float приход,
        sum(case when p.direction = 'out' then p.amount else 0 end)::float ушло
      from payments p join cash_accounts a on a.id = p.cash_account_id join organizations org on org.id = p.org_id
      where org.kind = 'seller' and a.name = 'Банковский счет' and p.date >= ${SINCE}
      group by 1, 2 having sum(case when p.direction = 'in' then p.amount else -p.amount end) <> 0 order by 1` },

  { id: 'D19', sev: '🟠', title: 'Прочий доход: доля головного не 60% и не 50% (делёж записан неверно)',
    run: () => sql`
      select b.date::text dt, org.name орг, b.product_name что, b.doc_number док, b.bonus::float сумма, b.hq_share::float доля_го
      from bonus_rows b join organizations org on org.id = b.org_id
      where b.date >= ${SINCE} and b.agent_id is null and b.bonus > 0
        and round(b.hq_share / b.bonus, 2) not in (0.60, 0.50) order by 1` },

  { id: 'D20', sev: '🟡', title: 'Остаток склада в минусе (сейчас) — не запрещено, но надо видеть',
    run: () => sql`
      select org.name орг, w.name склад, p.name товар, sum(m.qty)::float остаток
      from stock_movements m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id
      join organizations org on org.id = m.org_id
      where m.kind = 'move' group by 1, 2, 3 having sum(m.qty) < -0.001 order by 1, 4` },

  { id: 'D21', sev: '🟠', title: 'Доставленная карточка без накладной (проводка не дошла)',
    run: () => sql`
      select o.id карточка, org.name орг, o.kind вид, o.screen экран, o.status статус, o.delivered::date доставлено
      from orders o join organizations org on org.id = o.org_id
      where o.is_cancelled = false and o.linked_doc_id is null and coalesce(o.posted_1c, false) = false
        and o.source not in ('branch_done') and o.created_at >= ${SINCE}
        and exists (select 1 from order_positions p where p.card_id = o.id)
        and not exists (select 1 from order_positions p where p.card_id = o.id and p.status <> 'Доставлено')
        and not exists (select 1 from documents d where d.source_order_id = o.id and d.status = 'posted')
      order by o.created_at` },

  { id: 'D22', sev: '🟡', title: 'Возможный дубль номенклатуры: комплектующее и «Изделие» одного цвета и той же ширины типа',
    run: () => sql`
      select a.name комплектующее, b.name изделие, t.width_cm::float см
      from spec_types t join products a on a.name ilike t.name || ' %' and coalesce(a.archived, false) = false
      join products b on coalesce(b.archived, false) = false
        and b.name = 'Изделие ' || substring(a.name from length(t.name) + 2) || ' ' || trim(to_char(t.width_cm, 'FM999990.###'), '.') || ' см'
        where exists (select 1 from stock_movements m1 join stock_movements m2 on m2.org_id = m1.org_id where m1.product_id = a.id and m2.product_id = b.id)
      order by 1` },
]

const run = only.length ? checks.filter(c => only.includes(c.id)) : checks
const report = []
let red = 0, orange = 0, yellow = 0
for (const c of run) {
  let rows, err = null
  try { rows = await c.run() } catch (e) { err = e.message; rows = [] }
  report.push({ id: c.id, sev: c.sev, title: c.title, count: rows.length, error: err, rows })
  if (rows.length) { if (c.sev === '🔴') red += rows.length; else if (c.sev === '🟠') orange += rows.length; else yellow += rows.length }
  console.log(`${err ? '⚠ ' : rows.length ? c.sev + ' ' : '✅ '}${c.id} ${c.title}: ${err ? 'ОШИБКА ЗАПРОСА — ' + err : rows.length}`)
  for (const r of (ALL ? rows : rows.slice(0, 5))) console.log('     ' + Object.entries(r).map(([k, v]) => `${k}=${v}`).join(' · '))
  if (!ALL && rows.length > 5) console.log(`     … ещё ${rows.length - 5} (--all покажет все)`)
}
console.log(`\nИТОГ: 🔴 ${red} · 🟠 ${orange} · 🟡 ${yellow}`)
if (jsonFile) { fs.writeFileSync(jsonFile, JSON.stringify(report, null, 1)); console.log('отчёт →', jsonFile) }
