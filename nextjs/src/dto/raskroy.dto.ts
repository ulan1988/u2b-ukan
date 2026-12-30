import { z } from 'zod'

// Кабинет «Приёмка / Раскрой» (слово владельца 24.12.2026).
const item = z.object({
  name: z.string().min(1),                          // «Изделие», «J - профиль», «H - профиль»…
  cm: z.coerce.number().positive(),                 // ширина детали, см
  qty: z.coerce.number().int().positive(),
})
// name — комплектующее («J - профиль», «Нар. угол (пр)»; см из «Типов изделий»), пусто — изделие «Изделие {цвет} {см} см»
const row = z.object({ cm: z.coerce.number().positive(), qty: z.coerce.number().int().positive(), price: z.coerce.number().min(0).optional(), name: z.string().max(80).optional() })

// Запуск раскроя: лист списывается, заказ уходит мастеру, изделия из остатков — в запас, отложенное — в список.
export const raskroyLaunchSchema = z.object({
  color: z.string().min(1),                         // ключ листа на складе («7024», «7024 матовый», «дерево»)
  size: z.enum(['2', '2.5']),
  sheets: z.coerce.number().int().min(0),           // сколько целых листов снять
  cardId: z.string().optional(),                    // взяли в раскрой карточку ЗК мастера — новую не заводим
  contactId: z.string().uuid().optional(),          // заказчик; пусто — «Розничный покупатель»
  clientName: z.string().optional().default(''),    // имя розничного клиента (в комментарий)
  comment: z.string().optional().default(''),
  pricePerCm: z.coerce.number().min(0).default(0),
  payment: z.enum(['kaspi', 'cash', 'none']).optional().default('none'),
  rows: z.array(row).default([]),                   // что режем на заказ (см × шт)
  toStock: z.array(item).default([]),               // изделия из остатков — в запас деталей
  // «Остатки склад»: сколько штук заказа сделают из старых кусков — лист на них не идёт, себестоимость 0
  fromStock: z.array(z.object({ name: z.string().optional().default(''), cm: z.coerce.number().positive(), qty: z.coerce.number().int().positive() })).default([]),
  deferred: z.array(z.object({ cm: z.coerce.number().positive(), qty: z.coerce.number().int().positive() })).default([]),
  plan: z.record(z.string(), z.any()).optional().default({}),   // всё для чеков (раскладка, себестоимость)
  clientKey: z.string().max(80).optional(),         // ключ операции — повтор не запускает второй раз
  workerId: z.string().uuid().optional(),           // кто за раскроем — сотрудник производителя (выбрал себя на входе)
  // «В склад» (слово владельца 30.12.2026): раскрой без заказа клиента — всё нарезанное уходит производством на запас
  toWarehouse: z.boolean().optional().default(false),
})

// Из запаса: позиции карточки мастера закрываются готовым товаром со склада (on) или возвращаются в раскрой (off).
export const raskroyStockSchema = z.object({
  cardId: z.string().min(1),
  posIds: z.array(z.string().min(1)).min(1),
  on: z.boolean(),
  workerId: z.string().uuid().optional(),
})

// Обработать отложенный остаток: в запас деталей или в продажу (своя карточка мастеру).
export const raskroyDeferredSchema = z.object({
  id: z.string().uuid(),
  mode: z.enum(['stock', 'sale']),
  items: z.array(item).min(1),
  contactId: z.string().uuid().optional(),
  clientName: z.string().optional().default(''),
  comment: z.string().optional().default(''),
  pricePerCm: z.coerce.number().min(0).default(0),
  payment: z.enum(['kaspi', 'cash', 'none']).optional().default('none'),
  workerId: z.string().uuid().optional(),
})

// «Заказы» кабинета раскроя (слово владельца 29.12.2026): правка открытой карточки мастера и пересчёт раскроя.
// qty — новое количество позиции; del — убрать позицию; add — дописать изделие (см) или стандартную деталь;
// recut — отменить прежний раскрой этого цвета (листы обратно), чтобы раскроить весь заказ заново.
export const raskroyOrderSchema = z.object({
  cardId: z.string().min(1),
  op: z.enum(['qty', 'del', 'add', 'recut']),
  posId: z.string().optional(),
  qty: z.coerce.number().int().positive().optional(),
  color: z.string().optional(),                     // ключ листа на складе — для add и recut
  name: z.string().optional().default('Изделие'),   // add: «Изделие» (свой см) или стандарт («J - профиль»)
  cm: z.coerce.number().positive().optional(),
  pricePerCm: z.coerce.number().min(0).optional(), // add: если в карточке нет изделия, откуда взять цену за см
  workerId: z.string().uuid().optional(),
})
