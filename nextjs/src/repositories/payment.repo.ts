import { db } from '../lib/db'
import { payments } from '../db/schema'
import { and, desc, eq, sql } from 'drizzle-orm'

export async function insertPayment(p: typeof payments.$inferInsert) {
  await db.insert(payments).values(p)
}

export function listByOrg(orgId: string) {
  return db.select().from(payments).where(eq(payments.orgId, orgId)).orderBy(desc(payments.createdAt)).limit(100)
}

// Сколько пришло денег по документу (приходы) — остаток долга чека = сумма накладной − это.
export async function sumInByDocument(documentId: string) {
  const [r] = await db.select({ s: sql<string>`coalesce(sum(${payments.amount}), 0)` }).from(payments)
    .where(and(eq(payments.documentId, documentId), eq(payments.direction, 'in')))
  return Number(r?.s) || 0
}

// Приходы по накладной чека — со счётом и днём: «как были приняты деньги» (окно «Изменить оплату»).
export async function inByDocument(documentId: string) {
  const { sqlClient } = await import('../lib/db')
  return await sqlClient`
    select p.id::text id, p.amount::float amount, p.date::text date, p.cash_account_id::text "accountId",
      coalesce(a.name, '') account, coalesce(p.comment, '') comment, p.fin_row_id::text "finRowId",
      p.contragent_id::text "contragentId", p.project_id::text "projectId"
    from payments p left join cash_accounts a on a.id = p.cash_account_id
    where p.document_id = ${documentId} and p.direction = 'in'
    order by p.date, p.created_at
  ` as unknown as Array<{ id: string; amount: number; date: string; accountId: string | null; account: string; comment: string; finRowId: string | null; contragentId: string; projectId: string | null }>
}

// ЗАМЕНА ОПЛАТ ОДНИМ ЗАПРОСОМ: старые приходы удаляются, новые встают — либо всё, либо ничего.
// Замок от двойного нажатия: если хоть одного старого платежа уже нет (его заменил параллельный
// запрос), не удаляется и не вставляется ничего — возвращаем deleted = 0.
export async function replaceIn(delIds: string[], rows: Array<{ id: string; orgId: string; contragentId: string; amount: number; date: string; cashAccountId: string; documentId: string; projectId: string | null; comment: string }>) {
  const { sqlClient } = await import('../lib/db')
  const n = delIds.length
  const [r] = await sqlClient`
    with del as (
      delete from payments p where p.id = any(${delIds}::uuid[]) and p.direction = 'in'
        and (select count(*) from payments where id = any(${delIds}::uuid[])) = ${n}
      returning p.id
    ), ins as (
      insert into payments (id, org_id, contragent_id, direction, amount, date, cash_account_id, document_id, project_id, comment)
      select x.id, x."orgId", x."contragentId", 'in', x.amount, x.date, x."cashAccountId", x."documentId", x."projectId", x.comment
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, "orgId" uuid, "contragentId" uuid, amount numeric, date date,
        "cashAccountId" uuid, "documentId" uuid, "projectId" uuid, comment text)
      where (select count(*) from del) = ${n}
      returning id
    )
    select (select count(*) from del)::int deleted, (select count(*) from ins)::int inserted
  ` as unknown as Array<{ deleted: number; inserted: number }>
  return { deleted: Number(r?.deleted) || 0, inserted: Number(r?.inserted) || 0 }
}
