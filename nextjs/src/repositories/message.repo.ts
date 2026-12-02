// Чат по карточке (только запросы Drizzle).
import { db, sqlClient } from '../lib/db'
import { cardMessages, orders } from '../db/schema'
import { eq, asc, desc } from 'drizzle-orm'

export const byCard = (cardId: string) =>
  db.select().from(cardMessages).where(eq(cardMessages.cardId, cardId)).orderBy(asc(cardMessages.createdAt))

export const insert = (v: typeof cardMessages.$inferInsert) =>
  db.insert(cardMessages).values(v).returning()

// Сообщения всех карточек организации (для сводки тредов глобального чата),
// свежие первыми; с полями заказа для маршрута from→to.
export const messagesForOrg = (orgId: string) =>
  db.select({
    cardId: cardMessages.cardId, userName: cardMessages.userName, role: cardMessages.role,
    text: cardMessages.text, createdAt: cardMessages.createdAt,
    fromName: orders.fromName, kind: orders.kind, contactId: orders.contactId,
  }).from(cardMessages).innerJoin(orders, eq(cardMessages.cardId, orders.id))
    .where(eq(orders.orgId, orgId)).orderBy(desc(cardMessages.createdAt))

// ── КТО ВИДИТ ЧАТ КАРТОЧКИ (правило 02.12.2026) ─────────────────────────────────────────────
// Сырьё для правила: по каждой карточке — её орг, создатель, заказчик, поставщики позиций,
// заказчики заявок, под которые собран закуп, и авторы сообщений. Само правило — в сервисе.

export interface ChatParty { id: string | null; orgRefId: string | null; name: string }
export interface ChatFacts {
  cardId: string; orgId: string; fromId: string | null
  contact: ChatParty | null
  suppliers: ChatParty[]
  sales: Array<{ fromId: string | null; contact: ChatParty | null }>
  authors: string[]
}

// Сообщения ВСЕХ карточек (свежие первыми) с полями заказа — отбор по правилу делает сервис.
export const messagesAll = () =>
  db.select({
    cardId: cardMessages.cardId, userName: cardMessages.userName, role: cardMessages.role,
    text: cardMessages.text, createdAt: cardMessages.createdAt,
    fromName: orders.fromName, kind: orders.kind, contactId: orders.contactId, orgId: orders.orgId,
  }).from(cardMessages).innerJoin(orders, eq(cardMessages.cardId, orders.id)).orderBy(desc(cardMessages.createdAt))

export const cardIdsWithMessages = async () =>
  ((await sqlClient`select distinct card_id from card_messages`) as unknown as Array<any>).map(r => String(r.card_id))

export async function chatFacts(cardIds: string[]): Promise<Map<string, ChatFacts>> {
  const out = new Map<string, ChatFacts>()
  if (!cardIds.length) return out
  const [cards, sups, sales, authors] = await Promise.all([
    sqlClient`select o.id, o.org_id::text org_id, o.from_id::text from_id, o.contact_id::text contact_id,
        c.org_ref_id::text contact_org, c.name contact_name
      from orders o left join contragents c on c.id = o.contact_id where o.id = any(${cardIds})` as unknown as Promise<Array<any>>,
    sqlClient`select distinct p.card_id, c.id::text id, c.org_ref_id::text org_ref, c.name
      from order_positions p join contragents c on c.id = p.supplier_id where p.card_id = any(${cardIds})` as unknown as Promise<Array<any>>,
    sqlClient`select l.purchase_card_id card_id, s.from_id::text from_id, s.contact_id::text contact_id,
        c.org_ref_id::text contact_org, c.name contact_name
      from procurement_links l join orders s on s.id = l.sale_card_id left join contragents c on c.id = s.contact_id
      where l.purchase_card_id = any(${cardIds})` as unknown as Promise<Array<any>>,
    sqlClient`select distinct card_id, user_id::text user_id from card_messages
      where card_id = any(${cardIds}) and user_id is not null` as unknown as Promise<Array<any>>,
  ])
  const party = (id: any, org: any, name: any): ChatParty | null => id ? { id: String(id), orgRefId: org ? String(org) : null, name: String(name || '') } : null
  for (const c of cards) out.set(String(c.id), {
    cardId: String(c.id), orgId: String(c.org_id), fromId: c.from_id ? String(c.from_id) : null,
    contact: party(c.contact_id, c.contact_org, c.contact_name), suppliers: [], sales: [], authors: [],
  })
  for (const s of sups) { const p = party(s.id, s.org_ref, s.name); if (p) out.get(String(s.card_id))?.suppliers.push(p) }
  for (const s of sales) out.get(String(s.card_id))?.sales.push({ fromId: s.from_id ? String(s.from_id) : null, contact: party(s.contact_id, s.contact_org, s.contact_name) })
  for (const a of authors) out.get(String(a.card_id))?.authors.push(String(a.user_id))
  return out
}

// Действующие пользователи и головная орг — чтобы решить, кому слать уведомление о сообщении.
export const chatUsers = () =>
  sqlClient`select id::text id, name, role, org_id::text org_id, contragent_id::text contragent_id from users where active = true` as unknown as Promise<Array<any>>
export const hqOrgId = async () =>
  String(((await sqlClient`select id::text id from organizations where kind = 'hq' and archived = false limit 1`) as unknown as Array<any>)[0]?.id || '')
