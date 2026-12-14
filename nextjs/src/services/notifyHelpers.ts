// Хелперы адресных уведомлений.
// Правило получателей (окт-2026): уведомление по событию орг получают
//  • админы ЭТОЙ орг (их касается их филиал: мастер Нипы, админ филиала),
//  • ВСЕГДА админы головного (hq = Адал Строй 2),
//  • ВСЕГДА все логисты.
// Продавцы (роль branch) — НЕ получают (они не admin). Админ и логист — в курсе всего.
import { db } from '../lib/db'
import { users, organizations } from '../db/schema'
import { and, eq, inArray, or } from 'drizzle-orm'
import { notify } from './notification.service'

const ADMIN_ROLES = ['admin', 'super_admin', 'bookkeeper']

// СВОЁ ПРОИЗВОДСТВО ЛИСТОГИБА ГОЛОВНОМУ НЕ ЗВОНИТ (слово владельца 14.12.2026: «листогиб делает своё производство — каждый
// раз приходит сообщение головному, этого нам не надо; надо получить, если он отправил к Адал Строй»). События книги
// филиала-производителя (новая заявка ЗК, правка цены/позиции, возврат, «принял накладную») получают только админы
// самого филиала — без головного и логистов. Головной узнаёт, когда филиал отправил к нему: «🆕 Заявка филиала … долг
// к головному» и «📦 … выполнил заказ» идут в книгу головного (orgId = hq) и уходят как раньше.
export async function notifyAdmins(orgId: string, text: string, cardId?: string, exceptUserId?: string, opts?: { items?: boolean }) {
  const [hq] = await db.select({ id: organizations.id }).from(organizations)
    .where(and(eq(organizations.kind, 'hq'), eq(organizations.archived, false))).limit(1)
  const [own] = await db.select({ kind: organizations.kind }).from(organizations).where(eq(organizations.id, orgId)).limit(1)
  const ownOnly = own?.kind === 'producer_seller'
  const conds: any[] = [
    and(eq(users.orgId, orgId), inArray(users.role, ADMIN_ROLES)),   // админы орг события
  ]
  if (!ownOnly) conds.push(eq(users.role, 'logist'))                 // все логисты — всегда (кроме своего производства листогиба)
  if (hq && !ownOnly) conds.push(and(eq(users.orgId, hq.id), inArray(users.role, ADMIN_ROLES)))  // головной — всегда (кроме своего производства листогиба)
  const rows = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.active, true), or(...conds)))
  let ids = Array.from(new Set(rows.map(r => r.id)))
  if (exceptUserId) ids = ids.filter(id => id !== exceptUserId)
  await notify(ids, text, cardId, opts)
}

export async function notifyUser(userId: string, text: string, cardId?: string) {
  await notify([userId], text, cardId)
}

// Деньги: уведомление ТОЛЬКО админам/бухгалтеру своей орг (логистов не трогаем —
// оплата клиента их не касается, иначе шумит у всех).
export async function notifyOrgAdmins(orgId: string, text: string) {
  const rows = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.active, true), eq(users.orgId, orgId), inArray(users.role, ADMIN_ROLES)))
  await notify(Array.from(new Set(rows.map(r => r.id))), text)
}
