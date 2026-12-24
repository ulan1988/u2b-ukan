// src/db/schema.ts — ядро ERP (Drizzle + Neon Postgres)
// Правила: org_id на каждой бизнес-таблице; деньги/кол-во = numeric (не float);
// удаления нет (status=cancelled / archived); индексы под агрегаты.
import {
  pgTable, uuid, text, numeric, boolean, timestamp, date, integer, index, uniqueIndex, jsonb,
} from 'drizzle-orm/pg-core'

const money = (name: string) => numeric(name, { precision: 14, scale: 2 })
const qtyCol = (name: string) => numeric(name, { precision: 14, scale: 3 })
// ЦЕНА — с запасом знаков (6), а не как деньги (2). Кассир вписывает СУММУ строки, цена
// считается обратно (сумма ÷ кол-во ÷ см): 25 200 ÷ 24 ÷ 19 = 55,263158. С двумя знаками
// (55,26) сумма возвращалась как 25 198,56 — чек не сходился с тем, что продали.
const priceCol = (name: string) => numeric(name, { precision: 18, scale: 6 })

// ─── Справочники ───────────────────────────────────────────────────────────

export const organizations = pgTable('organizations', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('seller'),        // hq | producer_seller | seller
  color: text('color').notNull().default('#6b7280'),     // цвет орг/филиала — чтобы визуально не путать книги
  archived: boolean('archived').notNull().default(false),
  defaultLogistId: uuid('default_logist_id'),            // логист по умолчанию для авто-связанных продаж (без FK — избегаем цикла с users)
  defaultContragentId: uuid('default_contragent_id'),    // контрагент по умолчанию (первым в списке выбора «Кому»/поставщик)
  createdAt: timestamp('created_at').notNull().defaultNow(),
  // ДАТА НАЧАЛЬНЫХ ОСТАТКОВ: на этот день сальдо контрагентов перенесено из 1С
  // (`contragents.opening_balance`). Документы и оплаты ДО неё в долг не считаются —
  // они уже внутри остатка. Работать задним числом это не мешает: любой документ
  // ПОСЛЕ даты отсечения учитывается как обычно.
  openingAsOf: date('opening_as_of'),
})

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  phone: text('phone'),
  email: text('email'),
  password: text('password'),                             // bcrypt
  role: text('role').notNull().default('manager'),        // admin|bookkeeper|logist|branch|client|supplier_client|warehouse_manager|manager
  slug: text('slug'),                                     // адрес личного портала (/rsp/{slug} и т.п.)
  priceType: text('price_type').notNull().default('retail'), // retail | opt (тип цены клиента)
  contragentId: uuid('contragent_id'),                    // точная связка кабинета с контрагентом (без FK — избегаем цикла)
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('users_org_idx').on(t.orgId), emailUniq: uniqueIndex('users_email_uniq').on(t.email), slugUniq: uniqueIndex('users_slug_uniq').on(t.slug) }))

export const contragents = pgTable('contragents', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('client'),         // client | supplier | both
  orgRefId: uuid('org_ref_id').references(() => organizations.id), // если контрагент — наш филиал
  // КОНТРАГЕНТ = НАШ СКЛАД (техничка «Центр-Склад»): контрагент закреплён за складом, которым
  // мы владеем. Выбран получателем в приходной — значит товар остаётся у НАС: расходной на
  // сторону быть не должно, а другой склад = перемещение, не продажа (правило 18.11.2026).
  warehouseRefId: uuid('warehouse_ref_id'),
  priceType: text('price_type').notNull().default('retail'),       // retail | opt
  phone: text('phone'),
  bin: text('bin'),                                                 // БИН/ИИН — ключ сверки при импорте из 1С
  openingBalance: numeric('opening_balance', { precision: 14, scale: 2 }).notNull().default('0'), // нач. остаток из акта сверки: + нам должны, − мы должны
  comment: text('comment'),
  favorite: boolean('favorite').notNull().default(false),           // ⭐ избранный — вверху пикеров
  transit: boolean('transit').notNull().default(false),             // 🔀 постоянный СКВОЗНОЙ поставщик — при выборе позиция авто-сквозная
  archived: boolean('archived').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('contragents_org_idx').on(t.orgId) }))

export const products = pgTable('products', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  alias: text('alias').notNull().default(''),             // короткое имя-псевдоним для каталога магазина (напр. «Кронштейн короткий»)
  unit: text('unit').notNull().default('шт'),
  category: text('category').notNull().default('goods'),  // material | goods | service (тип)
  group: text('group').default(''),                       // дерево каталога: корень
  cat: text('cat').default(''),                           // дерево каталога: категория (Евро брус/Комплектующие)
  subgroup: text('subgroup').default(''),                 // дерево каталога: подгруппа (лист)
  priceIn: money('price_in').notNull().default('0'),      // приходная (закуп)
  priceRetail: money('price_retail').notNull().default('0'),
  priceOpt: money('price_opt').notNull().default('0'),
  priceSpec: money('price_spec').notNull().default('0'), // спец-цена (для изделий — за см)
  specTypeId: uuid('spec_type_id').references(() => specTypes.id),  // тип изделия (спецификация: стандартный см + материал)
  sortOrder: integer('sort_order').notNull().default(0),           // ручной порядок в номенклатуре (перетаскивание)
  // Владелец товара: NULL = общий (завёл головной — виден всем орг). Если товар завёл
  // ФИЛИАЛ, здесь его org_id — такой товар виден только этому филиалу (правило 10.11.2026).
  ownerOrgId: uuid('owner_org_id').references(() => organizations.id),
  // Собранный вариант (база + цвет/см): НЕ шаблон. Общая номенклатура = только шаблон,
  // а вариант живёт на складе той орг, куда он пришёл (правило владельца 13.11.2026).
  variant: boolean('variant').notNull().default(false),
  // Услуга/доход (например «Прочее доходы»): себестоимости нет по определению —
  // такие строки не помечаются в отчётах как «без закупочной цены».
  noCost: boolean('no_cost').notNull().default(false),
  archived: boolean('archived').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byName: index('products_name_idx').on(t.name), byOwner: index('products_owner_idx').on(t.ownerOrgId) }))

// Цены ПРОДАЖИ по организации: `products` — общий шаблон (имя/дерево/тип + закуп-себестоимость),
// а розница/опт/спец — СВОИ у каждой орг (головной ставит свои, филиал свои, не влияют друг на
// друга). Нет строки для орг → цена 0 («впишите в чеке»), цена другой орг НЕ подставляется.
export const productPrices = pgTable('product_prices', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  priceRetail: money('price_retail').notNull().default('0'),
  priceOpt: money('price_opt').notNull().default('0'),
  priceSpec: money('price_spec').notNull().default('0'),
}, t => ({ uniq: uniqueIndex('product_prices_org_product_uniq').on(t.orgId, t.productId) }))

// ЦЕНЫ ПО ПОСТАВЩИКАМ (правило владельца 30.11.2026): закуп зависит от того, КТО поставщик. products.price_in — это
// заводская цена (Металл профиль), и раньше она подставлялась в закуп у всех поставщиков. Теперь у каждого поставщика
// своя цена по товару: запоминается при проведении/правке приходной и подставляется в форму заказа и в накладную.
export const supplierPrices = pgTable('supplier_prices', {
  id: uuid('id').defaultRandom().primaryKey(),
  supplierId: uuid('supplier_id').notNull().references(() => contragents.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  price: numeric('price', { precision: 18, scale: 6 }).notNull().default('0'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, t => ({ uniq: uniqueIndex('supplier_prices_supplier_product_uniq').on(t.supplierId, t.productId) }))

// Тип изделия (спецификация): стандартная ширина (см раскроя листа) + длина + ставка работы.
// Один тип (Н-профиль=18) применяется ко всем цветным вариантам товара.
export const specTypes = pgTable('spec_types', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),                           // Н-профиль, Ж-профиль, Внутр.угол простой, Нар.угол сложный
  widthCm: qtyCol('width_cm').notNull().default('0'),     // стандартная ширина (расход по ширине листа)
  lengthCm: qtyCol('length_cm').notNull().default('200'), // стандартная длина
  workRate: money('work_rate').notNull().default('0'),    // ставка работы (пока за шт)
  archived: boolean('archived').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('spec_types_org_idx').on(t.orgId) }))

// Журнал листов (кабинет-передатчик): кто внёс / взял сколько листов какого цвета.
export const materialLog = pgTable('material_log', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  color: text('color').notNull().default(''),
  qty: integer('qty').notNull().default(0),               // взято листов (списание-индикатор)
  userName: text('user_name').notNull().default(''),      // кто внёс (вход по имени)
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('material_log_org_idx').on(t.orgId) }))

// Склад материала = физические КУСКИ (не м²). Лист режется только по ширине.
// Целый лист = 125×200 (kind sheet). Обрезь = полоса остатка (kind remnant), длина полная.
export const materialPieces = pgTable('material_pieces', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  warehouseId: uuid('warehouse_id').references(() => warehouses.id),
  productId: uuid('product_id').references(() => products.id),  // лист-материал (цвет/толщина)
  color: text('color').notNull().default(''),             // RAL — для группировки и подбора обрези
  widthCm: qtyCol('width_cm').notNull().default('0'),     // ширина куска (целый лист = 125)
  lengthCm: qtyCol('length_cm').notNull().default('200'),
  qty: integer('qty').notNull().default(0),               // кол-во таких кусков
  kind: text('kind').notNull().default('sheet'),          // sheet (целый) | remnant (обрезь)
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('material_pieces_org_idx').on(t.orgId), byColor: index('material_pieces_color_idx').on(t.color) }))

// Дерево папок номенклатуры (динамическое). Путь = grp/cat/sub; пустая папка живёт здесь,
// даже без товаров. products.group/cat/subgroup хранят текст этого же пути.
export const nomFolders = pgTable('nom_folders', {
  id: uuid('id').defaultRandom().primaryKey(),
  grp: text('grp').notNull().default(''),
  cat: text('cat').notNull().default(''),
  sub: text('sub').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  hidden: boolean('hidden').notNull().default(false),     // скрыть из каталога-модельки (в номенклатуре видна)
  // Владелец папки — как у товара: NULL = общая (головной), иначе только своя орг.
  ownerOrgId: uuid('owner_org_id').references(() => organizations.id),
})

// Справочник единиц измерения (для номенклатуры). Глобальный, как products.
export const units = pgTable('units', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  archived: boolean('archived').notNull().default(false),
})

export const warehouses = pgTable('warehouses', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  isCentral: boolean('is_central').notNull().default(false),
  archived: boolean('archived').notNull().default(false),
}, t => ({ byOrg: index('warehouses_org_idx').on(t.orgId) }))

export const cashAccounts = pgTable('cash_accounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('cash'),           // cash | bank
  currency: text('currency').notNull().default('KZT'),
  sortOrder: integer('sort_order').notNull().default(0),  // порядок колонок в листе «Финанс»
  clientPay: boolean('client_pay').notNull().default(false), // показывать клиенту как счёт для инкассации из кабинета
  cashday: boolean('cashday').notNull().default(true),        // колонка в листе «Операции» (Касса дня); «Счета»/балансы показывают все
  // НАЧАЛЬНЫЙ ОСТАТОК СЧЁТА (перенос из 1С): баланс = opening_balance + движения С ДАТЫ
  // ОТСЕЧЕНИЯ (opening_as_of). Движения ДО этой даты уже сидят внутри остатка — не складываем.
  openingBalance: money('opening_balance').notNull().default('0'),
  openingAsOf: date('opening_as_of'),
  archived: boolean('archived').notNull().default(false),
}, t => ({ byOrg: index('cash_accounts_org_idx').on(t.orgId) }))

// Справочник сотрудников филиала (для оплаты ЗП списком). Не логины — просто работники.
export const employees = pgTable('employees', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  position: text('position').notNull().default(''),          // должность
  dailyWage: money('daily_wage').notNull().default('0'),     // дневной оклад (подставляется в ЗП, редактируется)
  archived: boolean('archived').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('employees_org_idx').on(t.orgId) }))

// Табель: отметка «кто на смене» за день (НАЧИСЛЕНИЕ ЗП, деньги не списываются).
// Отмеченный сотрудник → его дневной оклад попадает в колонку ЗП отчёта. Выплата — отдельно (payShiftZp).
export const employeeShifts = pgTable('employee_shifts', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  date: date('date').notNull(),                               // локальный YMD (как у документов)
  // ЗП за ЭТОТ день, вписанная руками. Пусто → дневной оклад сотрудника (employees.daily_wage).
  amount: money('amount'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({
  uq: uniqueIndex('employee_shifts_uq').on(t.orgId, t.employeeId, t.date),
  byOrgDate: index('employee_shifts_org_date_idx').on(t.orgId, t.date),
}))

// ─── Документы (ядро) ────────────────────────────────────────────────────────

// (reviewed — проверена ли накладная оператором; авто-проведённые = false → жёлтая метка)
export const documents = pgTable('documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  type: text('type').notNull(),                           // purchase|sale|production|transfer|act|opening
  number: text('number').notNull(),                       // ЗП-0001-DDMMYY / ПР-0001-DDMMYY
  contragentId: uuid('contragent_id').references(() => contragents.id),
  // Поставщик РАСХОДНОЙ: у кого взят проданный товар. Центр-Склад бывает и поставщиком,
  // и просто складом-транзитом, поэтому поставщик хранится отдельно от склада и правится
  // в форме накладной. Пусто → выводим из связей закупа, иначе из склада отгрузки.
  supplierId: uuid('supplier_id').references(() => contragents.id),
  // Дерево накладных: у зеркальной приходной филиала здесь id НАШЕЙ расходной (мать).
  // По нему работает централизованная правка: меняем мать → применяем всем дочерним.
  parentDocId: uuid('parent_doc_id').references((): any => documents.id, { onDelete: 'set null' }),
  // Накладная-ОСНОВАНИЕ: из какой приходной родилась отгрузка получателю (приход → расход).
  // Не parentDocId: «Применить всем» по дереву зеркал её трогать не должно (там другие цены),
  // но ДОМИНО по дате идёт и по этой связи — день у всей цепочки один.
  originDocId: uuid('origin_doc_id').references((): any => documents.id, { onDelete: 'set null' }),
  warehouseId: uuid('warehouse_id').references(() => warehouses.id),
  date: date('date').notNull(),
  status: text('status').notNull().default('draft'),      // draft|posted|paid|cancelled
  total: money('total').notNull().default('0'),
  comment: text('comment'),
  projectId: uuid('project_id').references((): any => specProjects.id, { onDelete: 'set null' }),   // проект контрагента (акт сверки по проектам)
  // Приходная накладная (1С УНФ): вх. документ поставщика, тип операции, скидка, оплата.
  inNumber: text('in_number'),                            // № накладной поставщика
  inDate: date('in_date'),                                // дата накладной поставщика
  operation: text('operation').notNull().default('receipt'), // receipt | return
  sourceOrderId: text('source_order_id').references((): any => orders.id, { onDelete: 'set null' }),   // карточка-основание (ЗП-0001-060826)
  // МАТЕРИНСКИЙ НОМЕР ЦЕПОЧКИ («Документ движений»): карточка, с которой цепочка началась в
  // книге ЭТОЙ орг. Заполняется при создании документа и наследуется по цепочке
  // (карточка → приходная → расходная → зеркало). Пусто у старых документов — там номер
  // по-прежнему вычисляется по связям (правило 18.11.2026).
  rootCardId: text('root_card_id'),
  // ОБЪЕДИНЕНИЕ ПРИХОДНЫХ (21.11.2026): у накладной-ИСТОЧНИКА здесь id приёмника, в который
  // её влили (сама остаётся отменённой). По этой ссылке работает «✂ Разъединить»: что откуда
  // вернуть, подробно записано в журнале документа (document_history, action='mergeLog').
  mergedInto: uuid('merged_into').references((): any => documents.id, { onDelete: 'set null' }),
  discountPct: money('discount_pct').notNull().default('0'),  // скидка руч., %
  discountSum: money('discount_sum').notNull().default('0'),  // скидка руч., сумма
  paidSum: money('paid_sum').notNull().default('0'),      // оплачено поставщику (вкладка Оплата)
  reviewed: boolean('reviewed').notNull().default(false), // проверена оператором? авто-проведённая = false (жёлтая метка «не проверено»)
  transit: boolean('transit').notNull().default(false),   // сквозная (drop-ship) — товар мимо склада (оранжевая метка)
  contragentAccepted: boolean('contragent_accepted').notNull().default(false), // принял ли контрагент документ/возврат в своём кабинете
  createdBy: uuid('created_by').references(() => users.id),
  clientKey: text('client_key'),                          // ключ операции кассы (возврат без чека): повторное нажатие не задваивает
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, t => ({
  byOrg: index('documents_org_idx').on(t.orgId),
  byContragent: index('documents_contragent_idx').on(t.contragentId),
  byParentDoc: index('documents_parent_doc_idx').on(t.parentDocId),
  byTypeDate: index('documents_type_date_idx').on(t.type, t.date),
  bySourceOrder: index('documents_source_order_idx').on(t.sourceOrderId),
}))

export const documentLines = pgTable('document_lines', {
  id: uuid('id').defaultRandom().primaryKey(),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').notNull().references(() => products.id),
  // Атомарный ID исходной позиции карточки ({cardId}-P{n}). Тянется карточка→накладная→возврат,
  // не меняется при дроблении — по нему фильтруется вся цепочка позиции в базе.
  sourcePosId: text('source_pos_id').references((): any => orderPositions.id, { onDelete: 'set null' }),   // строка карточки, из которой выросла строка документа
  role: text('role').notNull().default('main'),           // main | input | output (производство)
  // Имя строки КАК В НАКЛАДНОЙ: собранный в каталоге товар с цветом/размером («Нар. угол (пр)
  // дерево»), тогда как сам товар — базовый безцветный. Пусто → берём имя товара.
  name: text('name'),
  qty: qtyCol('qty').notNull().default('0'),
  unit: text('unit').notNull().default('шт'),             // ед. изм. строки (снимок)
  price: priceCol('price').notNull().default('0'),
  amount: money('amount').notNull().default('0'),         // qty×price ИЛИ area×rate×qty
  // Размерное ценообразование (производитель): см · м² · сумма
  lengthCm: qtyCol('length_cm'),
  widthCm: qtyCol('width_cm'),
  areaM2: qtyCol('area_m2'),
  rate: money('rate'),                                    // ставка за м²
  comment: text('comment'),
  block: text('block').notNull().default(''),             // блок внутри накладной (= накладная поставщика), группировка/раскладка
  sortOrder: integer('sort_order').notNull().default(0),  // порядок строки (перетаскивание внутри/между блоками)
}, t => ({
  byDoc: index('document_lines_doc_idx').on(t.documentId),
  bySourcePos: index('document_lines_source_pos_idx').on(t.sourcePosId),   // возвраты/правка чека считают по позиции
  byProduct: index('document_lines_product_idx').on(t.productId),          // себестоимость, рентабельность, остатки
}))

// Журнал правок накладной: кто и что поменял («было → стало»). Нужен при централизованной
// рассылке правок филиалам — чтобы потом не спорить, кто изменил цену или количество.
export const documentHistory = pgTable('document_history', {
  id: uuid('id').defaultRandom().primaryKey(),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  action: text('action').notNull(),                       // edit | applyAll | applied
  detail: text('detail').notNull().default(''),
  userName: text('user_name').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byDoc: index('document_history_doc_idx').on(t.documentId) }))

// Цепочка приход↔расход (рентабельность / «блокчейн»)
export const docLinks = pgTable('doc_links', {
  id: uuid('id').defaultRandom().primaryKey(),
  purchaseDocId: uuid('purchase_doc_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  saleDocId: uuid('sale_doc_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').notNull().references(() => products.id),
  qty: qtyCol('qty').notNull().default('0'),
}, t => ({
  byPurchase: index('doc_links_purchase_idx').on(t.purchaseDocId),
  bySale: index('doc_links_sale_idx').on(t.saleDocId),
}))

// ─── Деньги ──────────────────────────────────────────────────────────────────

export const payments = pgTable('payments', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  contragentId: uuid('contragent_id').notNull().references(() => contragents.id),
  direction: text('direction').notNull(),                 // in (от клиента) | out (поставщику)
  amount: money('amount').notNull().default('0'),
  date: date('date').notNull(),
  cashAccountId: uuid('cash_account_id').references(() => cashAccounts.id),
  documentId: uuid('document_id').references(() => documents.id), // что гасит (или null = общий баланс)
  projectId: uuid('project_id').references((): any => specProjects.id, { onDelete: 'set null' }),   // проект контрагента (акт сверки по проектам)
  finRowId: uuid('fin_row_id').references((): any => finRows.id, { onDelete: 'set null' }),        // строка «Финанс», породившая платёж (правка/сторно)
  // Оплата из кабинета клиента ждёт подтверждения: деньги считаются сразу, но строка
  // в «Деньгах» помечена и ждёт «Принять»/«Отказать» (отказ = удаление платежа).
  accepted: boolean('accepted').notNull().default(true),
  // Номер операции, породившей платёж (сейчас — «прочий доход»: ПД-01-101126).
  // У обычных оплат пусто: там номер берётся из накладной.
  docNumber: text('doc_number'),
  comment: text('comment'),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({
  byOrg: index('payments_org_idx').on(t.orgId),
  byDoc: index('payments_doc_idx').on(t.documentId),
  byContragent: index('payments_contragent_idx').on(t.contragentId),
}))

// ─── Склад и начальные остатки ────────────────────────────────────────────────

export const stockMovements = pgTable('stock_movements', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  qty: qtyCol('qty').notNull().default('0'),              // + приход / − расход
  kind: text('kind').notNull().default('move'),           // move (влияет на остаток) | reserve (бронь под заявку)
  cardId: text('card_id'),                                // заявка-источник резерва
  documentId: uuid('document_id').references(() => documents.id),
  date: date('date').notNull(),
}, t => ({ byWhProduct: index('stock_wh_product_idx').on(t.warehouseId, t.productId), byDoc: index('stock_doc_idx').on(t.documentId) }))

// Начальные остатки (разовый импорт из 1С)
export const openingBalances = pgTable('opening_balances', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  kind: text('kind').notNull(),                           // debt | stock | cash
  contragentId: uuid('contragent_id').references(() => contragents.id),   // для debt
  warehouseId: uuid('warehouse_id').references(() => warehouses.id),      // для stock
  productId: uuid('product_id').references(() => products.id),            // для stock
  cashAccountId: uuid('cash_account_id').references(() => cashAccounts.id), // для cash
  amount: money('amount').notNull().default('0'),         // долг / кол-во / деньги
  direction: text('direction'),                           // debt: receivable (нам должны) | payable (мы должны)
  asOf: date('as_of').notNull(),
}, t => ({ byOrg: index('opening_org_idx').on(t.orgId) }))

// ═══ БЛОК «УЛКАН» (оперативка) — карточки/канбан поверх ERP-ядра ══════════════
// Справочники НЕ дублируем: FK на products/contragents/warehouses/users/documents.

// Заявка-карточка. Закуп ⇔ kind='purchase' (цель = Центр-Склад), продажа ⇔ 'sale'.
export const orders = pgTable('orders', {
  id: text('id').primaryKey(),                            // ЗП-0001-DDMMYY / ПР-0001-DDMMYY
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  kind: text('kind').notNull().default('sale'),           // sale | purchase
  screen: text('screen').notNull().default('incoming'),   // incoming|reception|outgoing|accounting|bookkeeping|archive
  block: text('block').notNull().default(''),             // '' | waiting | processing
  status: text('status').notNull().default('В ожидании'),
  source: text('source').notNull().default('cabinet'),    // cabinet|admin_manual|external|webhook|portal
  fromName: text('from_name').notNull().default(''),      // отображаемый создатель
  fromId: uuid('from_id').references(() => users.id),
  contactId: uuid('contact_id').references(() => contragents.id),   // клиент-заказчик
  toWarehouseId: uuid('to_warehouse_id').references(() => warehouses.id), // Центр-Склад для закупа
  specProjectId: uuid('spec_project_id'),                 // → spec_projects.id (проект контрагента; единая система проектов)
  transit: boolean('transit').notNull().default(false),   // сквозная продажа (drop-ship): товар мимо склада, только деньги
  transitAgent: text('transit_agent').notNull().default(''), // сквозной агент (кому реально записан долг перед поставщиком, напр. «Берик») — инфо
  comment: text('comment').notNull().default(''),
  phone: text('phone'),
  deadline: timestamp('deadline'),
  delivered: timestamp('delivered'),
  // «Долг к головному» помечен, но расходная (цепочка) ещё НЕ проведена — проведётся на доставке логистом.
  pendingDebtHead: boolean('pending_debt_head').notNull().default(false),
  isDraft: boolean('is_draft').notNull().default(false),
  isChanged: boolean('is_changed').notNull().default(false),
  changeText: text('change_text').notNull().default(''),
  changePhone: text('change_phone').notNull().default(''),
  isCancelled: boolean('is_cancelled').notNull().default(false),
  cancelReason: text('cancel_reason').notNull().default(''),
  toacc: boolean('toacc').notNull().default(false),       // готов к учёту
  postponed: boolean('postponed').notNull().default(false),
  invoice: boolean('invoice').notNull().default(false),
  fact: boolean('fact').notNull().default(false),
  posted1c: boolean('posted_1c').notNull().default(false),
  cold: boolean('cold').notNull().default(false),
  cutConfirmed: boolean('cut_confirmed').notNull().default(false), // (устар.) раскрой подтверждён мастером — раскрой убран из потока
  prodPhase: text('prod_phase').notNull().default(''),    // этап мастера: '' → accepted (Принял) → working (В работе) → ready (Готов к доставке) → sent (Отправлено)
  // Прямой заказ админа: карточка живёт закупом ЗКП (логист закупает и везёт на Центр-Склад),
  // после прихода переименовывается в продажу ПРД и едет к клиенту.
  directOrder: boolean('direct_order').notNull().default(false),
  // Дерево карточек: у продажи ПРД здесь id материнского закупа ЗКП. Мать не переименовываем —
  // у неё остаются закуп, приходная и история; дочь везёт товар клиенту со своей расходной.
  parentCardId: text('parent_card_id').references((): any => orders.id, { onDelete: 'set null' }),
  // МАТЕРИНСКИЙ НОМЕР ЦЕПОЧКИ («Документ движений»): карточка, с которой началась цепочка в
  // книге этой орг. У самостоятельной заявки — она сама, у дочерней — корень дерева, у закупа
  // автозакупа — заявка, под которую он сделан. Пусто у старых карточек (правило 18.11.2026).
  rootCardId: text('root_card_id'),
  payment: text('payment').notNull().default(''),         // способ оплаты карточки: '' | Наличка | Каспи | Долг | Смешанная | Частично (ярлык)
  paidCash: money('paid_cash').notNull().default('0'),    // касса мастера: получено наличкой (→ Основная касса)
  paidKaspi: money('paid_kaspi').notNull().default('0'),  // получено каспи (→ KASPI GOLD, личный мастера)
  paidQr: money('paid_qr').notNull().default('0'),        // получено QR/переводом (→ Банковский счёт)
  changeSum: money('change_sum').notNull().default('0'),  // выдана сдача
  changeFrom: text('change_from').notNull().default(''),  // сдача с чего: '' | cash | kaspi
  discountSum: money('discount_sum').notNull().default('0'), // скидка по чеку (₸); итог = Σпозиций − скидка
  discountPct: money('discount_pct').notNull().default('0'), // скидка по чеку (%), инфо (сумма — в discountSum)
  sellerId: uuid('seller_id'),                            // → employees.id: кто из продавцов пробил чек (касса магазина)
  seller: text('seller').notNull().default(''),           // имя продавца на момент чека (без join)
  // Ключ чека с устройства кассира (правило 25.11.2026): один на чек, живёт в черновике. Ответ сервера потерялся
  // (связь) и кассир нажал ещё раз — по ключу находим уже пробитый чек и отдаём его, второй не создаём.
  clientKey: text('client_key').notNull().default(''),
  clientCode: text('client_code').notNull().default(''),  // код чека = последние цифры телефона покупателя (поиск чека при возврате)
  trackingLink: text('tracking_link').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  leg: integer('leg').notNull().default(2),               // 1 = первое плечо (филиал-поставщик), 2 = обычная
  linkedDocId: uuid('linked_doc_id').references(() => documents.id), // ERP-документ при закрытии (авто)
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, t => ({
  byOrgScreen: index('orders_org_screen_idx').on(t.orgId, t.screen),
  byContact: index('orders_contact_idx').on(t.contactId),
  byLinkedDoc: index('orders_linked_doc_idx').on(t.linkedDocId),
  byParent: index('orders_parent_idx').on(t.parentCardId),   // дерево ЗКП → ПРД
}))

export const orderPositions = pgTable('order_positions', {
  id: text('id').primaryKey(),                            // {cardId}-P{n}
  cardId: text('card_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id),   // null у свободной позиции «со слов»
  name1c: text('name1c').notNull().default(''),           // снимок имени товара
  oral: text('oral').notNull().default(''),               // имя со слов / с RAL
  qty: qtyCol('qty').notNull().default('0'),
  unit: text('unit').notNull().default('шт'),
  price: priceCol('price').notNull().default('0'),
  costPrice: priceCol('cost_price').notNull().default('0'),   // сквозная: закупочная цена (что платим поставщику); продажная = price
  // ЦЕНА ПРОДАЖИ строки ЗАКУПА (правило владельца 18.11.2026): в закупе `price` — цена
  // ЗАКУПА (уходит в приходную), а `sale_price` — цена, по которой товар уйдёт получателю
  // (расходная). По умолчанию тянется из прайса по типу цены получателя. У продажи не
  // используется — там `price` и есть продажная.
  salePrice: priceCol('sale_price').notNull().default('0'),
  transit: boolean('transit').notNull().default(false),   // сквозная позиция (drop-ship, мимо склада) — на уровне позиции
  // БОНУСНАЯ ПРОДАЖА (группа «Долг товар»): товар взят у соседа, идёт мимо склада.
  // bonusCost — цена соседа за единицу (её вернём ему), bonusAgentId — у кого взяли.
  // Бонус = (price − bonusCost) × qty, делится 50/50 с головным; себестоимости в чеке нет.
  bonusCost: money('bonus_cost').notNull().default('0'),
  bonusAgentId: uuid('bonus_agent_id').references(() => contragents.id),
  widthCm: qtyCol('width_cm'),                             // ширина изделия в см (раскрой у мастера-производителя)
  stockQty: qtyCol('stock_qty').notNull().default('0'),    // сколько отпущено из готового запаса производителя (кабинет раскроя) — производство делает только qty − stock_qty
  respUserId: uuid('resp_user_id').references(() => users.id),   // логист-ответственный
  supplierId: uuid('supplier_id').references(() => contragents.id), // поставщик (только в закупе)
  // ПОЛУЧАТЕЛЬ СТРОКИ ЗАКУПА: один закуп — один поставщик, а получатели у строк разные
  // (правило владельца 18.11.2026). Пусто → получатель берётся как раньше: заказчик карточки,
  // заявки автозакупа, иначе склад.
  recipientId: uuid('recipient_id').references(() => contragents.id),
  status: text('status').notNull().default('В работе'),   // В работе|Готово|В пути|Доставлено
  prodStage: text('prod_stage').notNull().default(''),    // производство: '' = на распиле | cut = распилено (на листогибе) | bent = согнуто (готово)
  specItemId: uuid('spec_item_id').references(() => specProjectItems.id), // вынесена из позиции проекта (учёт остатка)
  // Исходная позиция, из которой эта «переехала» (сплит карточки, рождение продажи ПРД):
  // по цепочке видно разделение на части и обратное объединение, id не теряется.
  originPosId: text('origin_pos_id').references((): any => orderPositions.id, { onDelete: 'set null' }),
  leg: integer('leg').notNull().default(2),
  late: boolean('late').notNull().default(false),
  payment: text('payment').notNull().default(''),
  deadline: timestamp('deadline'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, t => ({
  byCard: index('order_positions_card_idx').on(t.cardId),
  byProduct: index('order_positions_product_idx').on(t.productId),        // отчёты, автозакуп, рентабельность
  byResp: index('order_positions_resp_idx').on(t.respUserId, t.status),   // кабинет логиста: свои позиции
  byOrigin: index('order_positions_origin_idx').on(t.originPosId),        // дерево переездов позиции
}))

// Аудит действий по карточке
export const orderHistory = pgTable('order_history', {
  id: uuid('id').defaultRandom().primaryKey(),
  cardId: text('card_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  detail: text('detail').notNull().default(''),
  userName: text('user_name').notNull().default('Система'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byCard: index('order_history_card_idx').on(t.cardId) }))

// Чат по карточке (FK-каскад есть — чистится с картой)
export const cardMessages = pgTable('card_messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  cardId: text('card_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id),
  userName: text('user_name').notNull().default(''),
  role: text('role').notNull().default(''),
  text: text('text').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byCard: index('card_messages_card_idx').on(t.cardId, t.createdAt) }))

// Связь закуп→продажа (цепочка для автозакупа и отчёта)
export const procurementLinks = pgTable('procurement_links', {
  id: uuid('id').defaultRandom().primaryKey(),
  purchaseCardId: text('purchase_card_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  saleCardId: text('sale_card_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id),
  product: text('product').notNull().default(''),
  qty: qtyCol('qty').notNull().default('0'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({
  byPurchase: index('procurement_links_purchase_idx').on(t.purchaseCardId),
  bySale: index('procurement_links_sale_idx').on(t.saleCardId),
}))

// Автоподстановка поставщик/логист по группе каталога (4 категории на орг)
export const categoryRules = pgTable('category_rules', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  category: text('category').notNull(),                   // vodostok|materialy|eurobrus|komplekt
  supplierId: uuid('supplier_id').references(() => contragents.id),
  supplierName: text('supplier_name').notNull().default(''),
  respUserId: uuid('resp_user_id').references(() => users.id),
  logistName: text('logist_name').notNull().default(''),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, t => ({ byOrgCat: uniqueIndex('category_rules_org_cat_uniq').on(t.orgId, t.category) }))

export const specProjects = pgTable('spec_projects', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  name: text('name').notNull(),
  clientId: uuid('client_id').references(() => contragents.id),
  description: text('description').notNull().default(''),
  status: text('status').notNull().default('active'),
  transit: boolean('transit').notNull().default(false),   // сквозной проект: вынесенные карточки — сквозные
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('spec_projects_org_idx').on(t.orgId) }))

export const specProjectItems = pgTable('spec_project_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  specProjectId: uuid('spec_project_id').notNull().references(() => specProjects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  qty: qtyCol('qty').notNull().default('0'),                // полное кол-во по проекту (мастер-список)
  unit: text('unit').notNull().default('шт'),
  productId: uuid('product_id').references(() => products.id),
  widthCm: qtyCol('width_cm'),                              // ширина изделия в см (если листогиб)
  price: money('price').notNull().default('0'),
  supplierId: uuid('supplier_id').references(() => contragents.id), // предустановленный маршрут: поставщик-филиал → листогиб
}, t => ({ bySpec: index('spec_project_items_spec_idx').on(t.specProjectId) }))

export const notifications = pgTable('notifications', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  text: text('text').notNull().default(''),
  cardId: text('card_id'),
  read: boolean('read').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byUser: index('notifications_user_idx').on(t.userId) }))

// Web Push подписки браузера/PWA пользователя (для уведомлений в шторке телефона).
export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byUser: index('push_subs_user_idx').on(t.userId) }))

// Суточный отчёт логиста (смена)
export const dailyReports = pgTable('daily_reports', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  logistId: uuid('logist_id').notNull().references(() => users.id),
  date: date('date').notNull(),
  comment: text('comment').notNull().default(''),
  status: text('status').notNull().default('processing'), // processing | done
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byLogist: index('daily_reports_logist_idx').on(t.logistId) }))

export const dailyReportRows = pgTable('daily_report_rows', {
  id: uuid('id').defaultRandom().primaryKey(),
  reportId: uuid('report_id').notNull().references(() => dailyReports.id, { onDelete: 'cascade' }),
  posId: text('pos_id'),                                  // id позиции для авто-строк (идемпотентность)
  outPosId: text('out_pos_id'),                           // позиция ПРОДАЖИ, отметившая «отдал» в строке закупа (одна строка на сделку)
  fromWho: text('from_who').notNull().default(''),
  name: text('name').notNull().default(''),
  qtyIn: qtyCol('qty_in').notNull().default('0'),
  commentIn: text('comment_in').notNull().default(''),
  toWho: text('to_who').notNull().default(''),
  qtyOut: qtyCol('qty_out').notNull().default('0'),
  commentOut: text('comment_out').notNull().default(''),
  invoiceNum: text('invoice_num').notNull().default(''),
}, t => ({ byReport: index('daily_report_rows_report_idx').on(t.reportId) }))

// ─── Финанс «Деньги»: дневной кассовый лист (универсальный, всё в БД по ID) ───

// Справочник статей затрат (бухгалтерский, 7100/7200/7400) — для расходных строк.
export const finExpenseArticles = pgTable('fin_expense_articles', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  code: text('code'),                                     // (устар.) 7100/7200/7400
  name: text('name').notNull().default(''),
  activity: text('activity').notNull().default('operating'), // operating|transfer|financial|investing (деятельность ДДС)
  direction: text('direction').notNull().default('out'),     // in (поступление) | out (платёж) | both (оба)
  parentId: uuid('parent_id'),                           // группа-папка (Платежи/Поступления) — самоссылка
  isGroup: boolean('is_group').notNull().default(false), // папка-группа vs статья
  sortOrder: integer('sort_order').notNull().default(0),
  archived: boolean('archived').notNull().default(false),
}, t => ({ byOrg: index('fin_expense_articles_org_idx').on(t.orgId) }))

// Строка операции дня. Суммы по счетам — в fin_row_amounts (динамические счета).
export const finRows = pgTable('fin_rows', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  date: date('date').notNull(),                            // день листа
  type: text('type').notNull().default('etc'),            // in|out|mv|service
  code: text('code'),                                      // код статьи ДДС (ОП-01, ПЛ-01…)
  comment: text('comment'),                                // комментарий к строке (колонка со шторкой)
  expenseArticleId: uuid('expense_article_id').references(() => finExpenseArticles.id), // статья затрат (для расходов, 7100/7200/7400)
  article: text('article').notNull().default(''),         // статья (Кристалл, Зарплата, Аренда…)
  contragentId: uuid('contragent_id').references(() => contragents.id),  // если завязано на контрагента
  docId: uuid('doc_id').references(() => documents.id),    // подобранный документ (накладная/счёт)
  basisPayId: uuid('basis_pay_id').references(() => payments.id, { onDelete: 'set null' }),  // основание-оплата (возврат покупателю по его документу оплаты)
  who: text('who').notNull().default(''),                  // свободный текст «Контрагент/документ»
  status: text('status').notNull().default('draft'),      // draft | posted
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrgDate: index('fin_rows_org_date_idx').on(t.orgId, t.date) }))

// Погашение накладных строкой-платежом: сколько строка гасит по каждой накладной.
// Пусто = предоплата (аванс). Есть строки = гашение конкретных накладных.
export const finRowAlloc = pgTable('fin_row_alloc', {
  id: uuid('id').defaultRandom().primaryKey(),
  rowId: uuid('row_id').notNull().references(() => finRows.id, { onDelete: 'cascade' }),
  docId: uuid('doc_id').notNull().references(() => documents.id),
  amount: money('amount').notNull().default('0'),
}, t => ({ byRow: index('fin_row_alloc_row_idx').on(t.rowId) }))

// Сумма строки по конкретному счёту (QR/Gold/Наличка…). Знак: расход/возврат — минус.
export const finRowAmounts = pgTable('fin_row_amounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  rowId: uuid('row_id').notNull().references(() => finRows.id, { onDelete: 'cascade' }),
  accountId: uuid('account_id').notNull().references(() => cashAccounts.id),
  amount: money('amount').notNull().default('0'),
}, t => ({ byRow: index('fin_row_amounts_row_idx').on(t.rowId) }))

// Избранные статьи — шаблон строк, появляется в каждом новом дне.
export const finFavorites = pgTable('fin_favorites', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  code: text('code'),                                     // код статьи ДДС (ОП-01…)
  label: text('label').notNull().default(''),
  type: text('type').notNull().default('etc'),           // in|out|mv|service
  activity: text('activity'),                            // operating|financial|investing|transfer|service
  contragentId: uuid('contragent_id').references(() => contragents.id),
  defaultAccountId: uuid('default_account_id').references(() => cashAccounts.id),  // счёт по умолчанию (автоподстановка)
  sortOrder: integer('sort_order').notNull().default(0),
}, t => ({ byOrg: index('fin_favorites_org_idx').on(t.orgId) }))

// Распределение аванса клиента по проектам (акт сверки по проектам, закрытие).
// Аванс = оплата клиента без проекта/документа (payments: in, project_id null, document_id null).
// Строка распределения переносит часть аванса на проект. «Оплачено по проекту» =
// прямые payments.project_id + Σ этих распределений. Свободный аванс = Σ авансов − Σ распределений.
export const projectAlloc = pgTable('project_alloc', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  clientId: uuid('client_id').notNull().references(() => contragents.id),
  projectId: uuid('project_id').notNull().references(() => specProjects.id, { onDelete: 'cascade' }),
  amount: money('amount').notNull().default('0'),
  comment: text('comment').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byClient: index('project_alloc_client_idx').on(t.orgId, t.clientId) }))

// «Долг товаров» (касса магазина) — ОТДЕЛЬНЫЙ журнал, НЕ трогает склад/бухгалтерию.
// Взяли у соседа товар в долг (direction='take') → вернули товаром (direction='return').
// Остаток долга по товару = Σ(take.qty) − Σ(return.qty), считается на количество (не деньги).
// Контрагент — только свой (орг кассы); «кроме Адал Строй 2» — головной тут не участвует.
export const goodsDebts = pgTable('goods_debts', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  contragentId: uuid('contragent_id').notNull().references(() => contragents.id),
  contragentName: text('contragent_name').notNull().default(''),   // снимок имени соседа на момент записи
  productId: uuid('product_id').references(() => products.id),      // привязка к каталогу (необязательна)
  productName: text('product_name').notNull(),                     // имя товара (снимок/свободный ввод)
  unit: text('unit').notNull().default('шт'),
  direction: text('direction').notNull(),                          // take (взяли в долг) | return (вернули товаром)
  qty: numeric('qty', { precision: 14, scale: 3 }).notNull().default('0'),
  note: text('note').notNull().default(''),
  createdBy: text('created_by').notNull().default(''),             // кто записал
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('goods_debts_org_idx').on(t.orgId, t.contragentId) }))

// Расчёт (смета по фирмам/линейкам) — локальный тренировочный лист. Данные одним JSON:
// { brands:[{id,name,color}], rows:[{id,name,qty,prices:{brandId:number}}] }.
export const calcSheets = pgTable('calc_sheets', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull(),
  name: text('name').notNull().default('Расчёт'),
  data: text('data').notNull().default('{}'),              // JSON (brands + rows)
  createdAt: timestamp('created_at').notNull().defaultNow(),   // порядок вкладок (не прыгают при правке)
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, t => ({ byOrg: index('calc_sheets_org_idx').on(t.orgId) }))

// ─── Бухгалтерия: официальные документы (счёт / накладная З-2 / акт Р-1 / КП) ───
// Перенесено из u2b-vertex-erp. Отдельно от documents (складские накладные ERP-ядра): это печатные формы.
export const accDocs = pgTable('acc_docs', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  type: text('type').notNull(),                            // invoice | nakladnaya | akt | kp
  number: integer('number').notNull(),                     // порядковый номер по типу в орг
  docNo: text('doc_no'),                                   // «Счет на оплату № 12»
  docDate: date('doc_date'),
  buyerName: text('buyer_name'),
  buyerBin: text('buyer_bin'),
  buyerAddress: text('buyer_address'),
  buyerRequisites: text('buyer_requisites'),
  bank: text('bank'),                                      // key банка из реквизитов (kaspi | bck | …)
  items: jsonb('items').$type<Array<{ name: string; sku?: string | null; qty: number; unit: string; price: number; sum: number }>>().notNull().default([]),
  total: money('total').notNull().default('0'),
  amountWords: text('amount_words'),
  withStamp: boolean('with_stamp').notNull().default(false),
  withSign: boolean('with_sign').notNull().default(false),
  comment: text('comment'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({ byOrg: index('acc_docs_org_idx').on(t.orgId, t.type) }))

// Реквизиты организации для печатных форм: название, БИН, директор, банки, логотип/печать/подпись и ГОСТ-шаблоны (base64).
export const accOrgSettings = pgTable('acc_org_settings', {
  orgId: uuid('org_id').primaryKey().references(() => organizations.id),
  companyName: text('company_name'),
  companyFull: text('company_full'),
  bin: text('bin'),
  address: text('address'),
  phone: text('phone'),
  directorName: text('director_name'),
  banks: jsonb('banks').$type<Array<{ key: string; name: string; iik: string; bik: string; kbe?: string }>>().notNull().default([]),
  logoB64: text('logo_b64'),
  stampB64: text('stamp_b64'),
  signB64: text('sign_b64'),
  invoiceTemplateB64: text('invoice_template_b64'),
  naklTemplateB64: text('nakl_template_b64'),
  aktTemplateB64: text('akt_template_b64'),
  kpTemplateB64: text('kp_template_b64'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

// Прибыль дня магазина (Кристалл): чек делится на две части ДЕНЕГ — себестоимость
// («Оплата от покупателей») и наценка («Прочие доходы»). Накладная не трогается.
// Строка = прибыль одной накладной на одном счёте оплаты; возврат пишется минусом.
// Проводится кнопкой «Провести прибыль» в «Кассе дня» (status='posted').
export const profitRows = pgTable('profit_rows', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  date: date('date').notNull(),
  docId: uuid('doc_id').references(() => documents.id, { onDelete: 'cascade' }),      // накладная (продажа или возврат)
  cardId: text('card_id'),                                                             // карточка-чек (для журнала)
  paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'set null' }),
  accountId: uuid('account_id').references(() => cashAccounts.id),                     // счёт, куда легла прибыль
  amount: money('amount').notNull().default('0'),
  noCost: boolean('no_cost').notNull().default(false),                                 // в чеке есть позиции без закупа
  status: text('status').notNull().default('posted'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({
  byDay: index('profit_rows_day_idx').on(t.orgId, t.date),
}))

// Бонусная продажа (товар соседа из папки «Долг товар»): чек проходит мимо склада,
// себестоимости у позиции нет — есть БОНУС (продажа − цена соседа), который делится
// 50/50 с головным. Строка пишется при пробитии чека, по ней видно долг соседу
// (его деньги) и долю Адал Строй 2 (закрывается инкассацией).
export const bonusRows = pgTable('bonus_rows', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  date: date('date').notNull(),
  cardId: text('card_id').references(() => orders.id, { onDelete: 'cascade' }),
  posId: text('pos_id'),
  agentId: uuid('agent_id').references(() => contragents.id),   // сосед, у которого взяли товар
  productName: text('product_name').notNull().default(''),
  qty: qtyCol('qty').notNull().default('0'),
  price: money('price').notNull().default('0'),        // по чём продали
  cost: money('cost').notNull().default('0'),          // цена соседа (вернём ему)
  bonus: money('bonus').notNull().default('0'),        // (price − cost) × qty
  hqShare: money('hq_share').notNull().default('0'),   // доля головного (50%)
  // Номер операции «прочего дохода» (ПД-01-121126) — по нему в «Кассе дня» видно
  // ДЕЙСТВИТЕЛЬНЫЙ делёж строки (обычно 60/40, 50/50 — только если отметили галочкой).
  docNumber: text('doc_number'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, t => ({
  byDay: index('bonus_rows_day_idx').on(t.orgId, t.date),
}))

// Производственные настройки организации-производителя (Нипа листогиб).
// Себестоимость считается от ОДНОГО числа — сколько стоит 1 см листа (цвет на цену
// закупа не влияет, решение владельца 09.11.2026). Лист 125 см: цена листа ÷ 125,
// либо цена за м² ÷ 50 (в листе 2,5 м²). Себестоимость изделия = ширина_см × cost_per_cm.
export const prodSettings = pgTable('prod_settings', {
  orgId: uuid('org_id').primaryKey().references(() => organizations.id),
  costPerCm: numeric('cost_per_cm', { precision: 14, scale: 4 }).notNull().default('0'),
  sheetPrice: money('sheet_price').notNull().default('0'),   // из чего посчитали — для подписи на экране
  // Лист 1,25×2,5 м — своя цена 1 см (слово владельца 24.12.2026: «2,5 метр 55 тг, с возможностью изменить»).
  costPerCm25: numeric('cost_per_cm_25', { precision: 14, scale: 4 }).notNull().default('55'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

// КАБИНЕТ «ПРИЁМКА / РАСКРОЙ» (слово владельца 24.12.2026). Запуск раскроя: лист списан раскроем,
// заказ ушёл мастеру карточкой ЗК, изделия из остатков — в запас. Запись хранит, какие куски склада
// сняты (taken), чтобы отмена вернула их ровно туда, и всё для чеков (plan).
export const raskroyRuns = pgTable('raskroy_runs', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  number: text('number').notNull().default(''),             // РС-0001-241226
  cardId: text('card_id'),                                   // карточка ЗК мастера (если заводили)
  color: text('color').notNull().default(''),
  size: text('size').notNull().default('2'),                 // '2' | '2.5' — длина листа, м
  sheets: integer('sheets').notNull().default(0),
  taken: jsonb('taken').$type<Array<{ id: string; qty: number }>>().notNull().default([]),
  plan: jsonb('plan').$type<Record<string, any>>().notNull().default({}),
  prodDocId: uuid('prod_doc_id'),                            // выпуск изделий из остатков в запас
  createdBy: text('created_by').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  undoneAt: timestamp('undone_at'),
}, t => ({ byOrg: index('raskroy_runs_org_idx').on(t.orgId, t.createdAt) }))

// ОТЛОЖЕННЫЕ ОСТАТКИ: остаток листа, который не обработали сразу. Обрабатывают в тот же день —
// в запас деталей или в продажу; что не поместилось — отход. qty — сколько одинаковых полос.
export const raskroyDeferred = pgTable('raskroy_deferred', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  runId: uuid('run_id'),
  color: text('color').notNull().default(''),
  size: text('size').notNull().default('2'),
  widthCm: numeric('width_cm', { precision: 10, scale: 1 }).notNull().default('0'),
  qty: integer('qty').notNull().default(1),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  doneAt: timestamp('done_at'),
  doneHow: text('done_how').notNull().default(''),           // stock | sale
  doneRef: text('done_ref').notNull().default(''),           // номер документа/карточки
  doneInfo: jsonb('done_info').$type<Record<string, any>>().notNull().default({}),
}, t => ({ byOrg: index('raskroy_deferred_org_idx').on(t.orgId, t.doneAt) }))

// РЕВИЗИЯ ЛОГИСТА (правило владельца 20.11.2026). Логист пересчитывает Центр-Склад за
// КОНКРЕТНЫЙ ДЕНЬ и отправляет факт админу. Склад эта ревизия НЕ трогает: ни движений,
// ни корректировок — админ сам читает расхождения («слева склад, справа ревизия, третья
// колонка — разница») и ищет, где потерялся товар. Остаток по учёту считается НА ЭТУ ДАТУ.
export const stockChecks = pgTable('stock_checks', {
  id: uuid('id').defaultRandom().primaryKey(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  warehouseId: uuid('warehouse_id').references(() => warehouses.id),
  date: date('date').notNull(),                               // день, за который считали
  authorId: uuid('author_id').references(() => users.id),
  authorName: text('author_name').notNull().default(''),
  status: text('status').notNull().default('sent'),           // sent | accepted
  comment: text('comment').notNull().default(''),
  lines: integer('lines').notNull().default(0),               // сколько позиций в ревизии
  diffs: integer('diffs').notNull().default(0),               // из них с расхождением
  createdAt: timestamp('created_at').notNull().defaultNow(),
  acceptedAt: timestamp('accepted_at'),
}, t => ({
  byOrg: index('stock_checks_org_idx').on(t.orgId, t.date),
}))

export const stockCheckLines = pgTable('stock_check_lines', {
  id: uuid('id').defaultRandom().primaryKey(),
  checkId: uuid('check_id').notNull().references(() => stockChecks.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id),
  name: text('name').notNull().default(''),
  unit: text('unit').notNull().default('шт'),
  bookQty: qtyCol('book_qty').notNull().default('0'),         // учёт на дату ревизии
  factQty: qtyCol('fact_qty'),                                // факт логиста (NULL = не считал)
}, t => ({
  byCheck: index('stock_check_lines_check_idx').on(t.checkId),
}))
