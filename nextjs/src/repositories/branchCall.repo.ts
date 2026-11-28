// Кто «снимает трубку» в кабинете производителя (Нипа листогиб): активные пользователи орг вида
// producer_seller, у которых есть кабинет (slug). Для push-звонка о новом заказе (branchCall.service).
import { db } from '../lib/db'
import { users, organizations } from '../db/schema'
import { and, eq, isNotNull } from 'drizzle-orm'

export const producerCabinetUsers = () =>
  db.select({ id: users.id, name: users.name, orgId: users.orgId, slug: users.slug, contragentId: users.contragentId })
    .from(users).innerJoin(organizations, eq(organizations.id, users.orgId))
    .where(and(eq(organizations.kind, 'producer_seller'), eq(organizations.archived, false), eq(users.active, true), isNotNull(users.slug)))
