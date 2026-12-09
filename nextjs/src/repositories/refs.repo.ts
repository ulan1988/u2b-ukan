// Справочники для форм (только запросы Drizzle).
import { db } from '../lib/db'
import { organizations, contragents, warehouses, products, cashAccounts, specTypes, productPrices } from '../db/schema'
import { and, eq, ne, or, isNull, isNotNull, inArray, getTableColumns, asc } from 'drizzle-orm'

export const listOrganizations = () =>
  db.select().from(organizations).where(eq(organizations.archived, false))

export const listSuppliers = () =>
  db.select().from(contragents).where(and(
    eq(contragents.archived, false),
    or(eq(contragents.kind, 'supplier'), eq(contragents.kind, 'both')),
  ))

export const listClients = () =>
  db.select().from(contragents).where(and(
    eq(contragents.archived, false),
    or(eq(contragents.kind, 'client'), eq(contragents.kind, 'both')),
  ))

export const listWarehouses = () =>
  db.select().from(warehouses).where(eq(warehouses.archived, false))

// Центральный склад организации (Центр-Склад) — куда приходует закуп, откуда списывает продажа.
export const centralWarehouse = async (orgId: string) => {
  const rows = await db.select().from(warehouses).where(and(eq(warehouses.orgId, orgId), eq(warehouses.archived, false)))
  return rows.find(w => w.isCentral) || rows[0] || null
}

// Товары для форм/пикеров + стандартный см и имя типа (спецификация) через join.
// Товары для форм/пикеров. С orgId — цены ПРОДАЖИ (розница/опт/спец) берутся из product_prices
// этой орг (нет строки → 0, цена другой орг не подставляется). Закуп (priceIn) — общий шаблон.
export const listProducts = async (orgId?: string, templateOnly = false) => {
  // Владелец: общий товар (owner_org_id IS NULL — завёл головной) виден всем,
  // товар филиала — только своей орг (правило владельца 10.11.2026).
  // templateOnly: ОБЩАЯ НОМЕНКЛАТУРА = ТОЛЬКО ШАБЛОН (правило владельца 13.11.2026) —
  // собранные варианты (база + цвет/см) из неё убраны, они живут на складе своей орг.
  // В каталогах выбора товара (касса, накладная) варианты остаются — иначе их не выбрать.
  const tpl = templateOnly ? eq(products.variant, false) : undefined
  const rows = await db.select({ ...getTableColumns(products), stdWidthCm: specTypes.widthCm, typeName: specTypes.name })
    .from(products).leftJoin(specTypes, eq(products.specTypeId, specTypes.id))
    .where(and(eq(products.archived, false), orgId ? or(isNull(products.ownerOrgId), eq(products.ownerOrgId, orgId)) : undefined, tpl))
    .orderBy(asc(products.sortOrder), asc(products.name))   // ручной порядок номенклатуры → во всех каталогах
  if (!orgId) return rows
  const pp = await db.select().from(productPrices).where(eq(productPrices.orgId, orgId))
  const m = new Map(pp.map(x => [x.productId, x]))
  // orgCost — себестоимость ЭТОЙ орг (цена её последней приходной). priceIn — общий закуп шаблона, не трогаем.
  const { lastOrgCosts } = await import('./orgCost.repo'); const oc = await lastOrgCosts(orgId)
  return rows.map(r => { const o = m.get(r.id); return { ...r, priceRetail: o ? o.priceRetail : '0', priceOpt: o ? o.priceOpt : '0', priceSpec: o ? o.priceSpec : '0', orgCost: oc.get(r.id) ?? null } })
}

// Контрагенты по видящей орг. Правило зависит от ВИДА орг:
//  • producer_seller (Нипа-листогиб): контрагенты ГОЛОВНОГО (общие клиенты — их долги уходят
//    в головной с ТЕМ ЖЕ id/адресом) + СВОИ личные. Мосты головного (orgRefId) не показываем.
//  • seller (магазин Кристалл) и hq (головной): СТРОГО СВОИ (головной вниз НЕ шарится).
// Без viewerOrgId — все.
export const listContragents = async (viewerOrgId?: string | null) => {
  if (!viewerOrgId) return db.select().from(contragents).where(eq(contragents.archived, false))
  const viewer = await orgById(viewerOrgId)
  if (viewer?.kind === 'producer_seller') {
    const [hq] = await db.select().from(organizations)
      .where(and(eq(organizations.kind, 'hq'), eq(organizations.archived, false))).limit(1)
    if (hq) {
      return db.select().from(contragents).where(and(
        eq(contragents.archived, false),
        or(
          eq(contragents.orgId, viewerOrgId),                                   // свои личные
          // Клиенты головного + мосты головного на ДРУГИЕ филиалы (напр. «Магазин Кристалл»),
          // чтобы филиал мог оформить заказ на другой филиал-заказчик. Мост на себя исключён.
          and(eq(contragents.orgId, hq.id), or(isNull(contragents.orgRefId), ne(contragents.orgRefId, viewerOrgId))),
        ),
      ))
    }
  }
  return db.select().from(contragents).where(and(
    eq(contragents.archived, false),
    eq(contragents.orgId, viewerOrgId),
  ))
}

export const listCashAccounts = () =>
  db.select().from(cashAccounts).where(eq(cashAccounts.archived, false))
    .orderBy(asc(cashAccounts.sortOrder), asc(cashAccounts.name))   // порядок счетов один везде: как в «Финанс → Счета» (правило 25.11.2026)

// Организация по id — нужен её kind (hq | producer_seller | seller), от него зависит вид кабинета.
// Владелец нового товара/папки: головной заводит ОБЩЕЕ (null — видно всем),
// филиал — только своё (его org_id). Правило владельца 10.11.2026.
export const ownerOrgFor = async (orgId?: string | null): Promise<string | null> => {
  if (!orgId) return null
  const o = await orgById(orgId)
  return o?.kind === 'hq' ? null : orgId
}

export const orgById = async (id: string) => {
  const [o] = await db.select().from(organizations).where(eq(organizations.id, id)).limit(1)
  return o || null
}

// Имена контрагентов по id (списки карточек: заказчик в шапке у логиста).
export async function contragentNamesByIds(ids: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  if (!ids.length) return out
  const rows = await db.select({ id: contragents.id, name: contragents.name }).from(contragents).where(inArray(contragents.id, ids))
  for (const r of rows) out[r.id] = r.name
  return out
}

// Контрагенты по id (нужен тип цены клиента при рождении продажи из закупа).
export const contragentsByIds = (ids: string[]) =>
  ids.length ? db.select().from(contragents).where(inArray(contragents.id, ids)) : Promise.resolve([] as any[])

// Товары с ценами продажи ВЫБРАННОЙ орг (product_prices поверх шаблона products).
export async function productsWithOrgPrices(orgId: string, ids: string[]) {
  if (!ids.length) return [] as any[]
  const rows = await db.select().from(products).where(inArray(products.id, ids))
  const pp = await db.select().from(productPrices).where(inArray(productPrices.productId, ids))
  const mine = new Map(pp.filter(x => x.orgId === orgId).map(x => [x.productId, x]))
  return rows.map(r => { const o = mine.get(r.id); return { ...r, priceRetail: o?.priceRetail ?? '0', priceOpt: o?.priceOpt ?? '0', priceSpec: o?.priceSpec ?? '0' } })
}

// Алиасы товаров («наши» короткие имена из номенклатуры) — только у кого заполнены.
// Нужны тексту копирования карточки: в WhatsApp уходит алиас, а не имя 1С.
export const productAliases = () =>
  db.select({ id: products.id, name: products.name, alias: products.alias }).from(products).where(ne(products.alias, ''))
