import { z } from 'zod'

// Кабинет «Приёмка / Раскрой» (слово владельца 24.12.2026).
const item = z.object({
  name: z.string().min(1),                          // «Изделие», «J - профиль», «H - профиль»…
  cm: z.coerce.number().positive(),                 // ширина детали, см
  qty: z.coerce.number().int().positive(),
})
const row = z.object({ cm: z.coerce.number().positive(), qty: z.coerce.number().int().positive(), price: z.coerce.number().min(0).optional() })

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
