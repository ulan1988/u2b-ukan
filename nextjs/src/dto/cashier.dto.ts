import { z } from 'zod'
import { izdelieRefine } from '../lib/izdelieRule'

// Касса продавца (филиал-магазин): пробить чек — позиции из каталога + оплата.
// Цена берётся розничная из каталога, но продавец может править её в чеке.
export const sellPositionSchema = z.object({
  productId: z.string().uuid().optional(),
  name1c: z.string().min(1),
  oral: z.string().optional().default(''),
  qty: z.coerce.number().positive(),
  unit: z.string().optional().default('шт'),
  price: z.coerce.number().nonnegative().default(0),
  widthCm: z.coerce.number().optional(),
  // Бонусная позиция (товар соседа из папки «Долг товар»): его цена и у кого взяли.
  bonusCost: z.coerce.number().nonnegative().optional(),
  bonusAgentId: z.string().uuid().optional(),
}).superRefine((p, ctx) => izdelieRefine(ctx, p.name1c || p.oral, p.widthCm))   // изделие — только с цветом и см

export const sellSchema = z.object({
  uid: z.string().uuid().optional(),              // просмотр-как: пишем от имени филиала (см. viewas)
  contactId: z.string().uuid().optional(),        // покупатель; пусто → «Розничный покупатель»
  sellerId: z.string().uuid().optional(),         // продавец за кассой (employees.id) — выбирается на телефоне
  seller: z.string().optional().default(''),      // его имя на момент чека
  clientCode: z.string().max(20).optional().default(''),  // код чека — последние цифры телефона покупателя
  clientKey: z.string().max(64).optional().default(''),   // ключ чека с устройства: повторное нажатие не создаёт второй чек
  comment: z.string().optional().default(''),
  cash: z.coerce.number().nonnegative().optional().default(0),
  kaspi: z.coerce.number().nonnegative().optional().default(0),
  qr: z.coerce.number().nonnegative().optional().default(0),
  change: z.coerce.number().nonnegative().optional().default(0),
  changeFrom: z.string().optional().default(''),
  discountSum: z.coerce.number().nonnegative().optional().default(0),   // скидка по чеку (₸)
  discountPct: z.coerce.number().nonnegative().optional().default(0),   // скидка по чеку (%), инфо
  // Рабочая дата кассы: чек ляжет на этот день (можно задним числом — «забыли пробить»).
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  positions: z.array(sellPositionSchema).min(1),
})

// «Долг товаров» (касса магазина): взяли у соседа товар в долг / вернули товаром. Отдельный журнал.
export const goodsDebtSchema = z.object({
  uid: z.string().uuid().optional(),
  contragentId: z.string().uuid(),                // сосед — только контрагент этого магазина
  productId: z.string().uuid().optional(),        // привязка к каталогу (необязательна)
  productName: z.string().min(1),                 // имя товара (из каталога или свободно)
  unit: z.string().optional().default('шт'),
  // мы ДОЛЖНЫ: take = взяли в долг, return = вернули товаром, pay = оплатили деньгами;
  // нам ДОЛЖНЫ: give = отдали в долг, giveback = сосед вернул товаром, receive = сосед оплатил деньгами
  direction: z.enum(['take', 'return', 'give', 'giveback', 'pay', 'receive']),
  qty: z.coerce.number().positive(),
  note: z.string().optional().default(''),
  accountId: z.string().uuid().optional(),           // для pay/receive — счёт движения денег
  amount: z.coerce.number().nonnegative().optional(),// для pay/receive — сумма оплаты
})

// «Долг товаров» — взяли / отдали в долг ЧЕКОМ: несколько позиций одной записью формы (правило 25.11.2026).
export const goodsDebtBatchSchema = z.object({
  uid: z.string().uuid().optional(),
  contragentId: z.string().uuid(),
  direction: z.enum(['take', 'give']),              // take = взяли у соседа, give = отдали соседу
  items: z.array(z.object({
    productId: z.string().uuid().nullable().optional(),
    productName: z.string().min(1),
    unit: z.string().optional().default('шт'),
    qty: z.coerce.number().positive(),
  })).min(1),
  note: z.string().optional().default(''),
})

// «Долг товаров» — погашение ЧЕКОМ (правило 25.11.2026): в одном окне весь долг соседа по позициям, отмечаем
// нужные и гасим товаром или деньгами одним действием. dir: return = МЫ гасим свой долг, giveback = сосед гасит свой.
export const goodsDebtSettleSchema = z.object({
  uid: z.string().uuid().optional(),
  contragentId: z.string().uuid(),
  dir: z.enum(['return', 'giveback']),
  mode: z.enum(['goods', 'money']),                 // товаром или деньгами
  items: z.array(z.object({
    productId: z.string().uuid().nullable().optional(),
    productName: z.string().min(1),
    unit: z.string().optional().default('шт'),
    qty: z.coerce.number().positive(),
  })).min(1),
  accountId: z.string().uuid().optional(),          // деньгами — счёт
  amount: z.coerce.number().nonnegative().optional(),// деньгами — сумма за все отмеченные позиции
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),   // рабочая дата кассы (деньги лягут на этот день)
  note: z.string().optional().default(''),
})

// Возврат по чеку: позиции с кол-вом (пусто → весь чек, остаток по каждой) + счёт возврата.
export const returnSchema = z.object({
  uid: z.string().uuid().optional(),
  cardId: z.string().min(1),
  // price — цена возврата за единицу (у изделия — за см, как везде). Пусто → СЕБЕСТОИМОСТЬ
  // позиции (правило магазина: принимаем товар обратно по себестоимости), её можно изменить.
  items: z.array(z.object({ posId: z.string(), qty: z.coerce.number().positive(), price: z.coerce.number().min(0).optional() })).optional(), // пусто → весь чек
  // Рабочая дата: возврат ляжет на этот день (деньги и склад — в тот же день).
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountId: z.string().uuid().optional(),        // счёт возврата (cash_accounts.id); пусто → «в долг» (без денег)
})

// Обмен по чеку (касса магазина): что покупатель сдаёт (позиции чека) и что выдаём взамен.
// Деньги не трогаем — обмен только на РАВНУЮ сумму (решение владельца 08.11.2026).
export const exchangeSchema = z.object({
  uid: z.string().uuid().optional(),
  cardId: z.string().min(1),
  back: z.array(z.object({ posId: z.string(), qty: z.coerce.number().positive() })).min(1),
  out: z.array(sellPositionSchema).min(1),
})

// Правка пробитого чека (касса магазина): новый состав позиций + оплата + скидка/покупатель.
// Старая накладная сторнируется, чек проводится заново (см. cashier.service.editCheck).
export const editCheckSchema = z.object({
  uid: z.string().uuid().optional(),
  cardId: z.string().min(1),
  positions: z.array(z.object({
    posId: z.string().optional(),               // есть → правим строку, нет → добавляем новую
    productId: z.string().uuid().optional(),
    name1c: z.string().min(1),
    qty: z.coerce.number().positive(),
    unit: z.string().optional(),
    price: z.coerce.number().nonnegative(),
    widthCm: z.coerce.number().optional(),
  }).superRefine((p, ctx) => izdelieRefine(ctx, p.name1c, p.widthCm))).min(1),
  cash: z.coerce.number().nonnegative().optional().default(0),
  kaspi: z.coerce.number().nonnegative().optional().default(0),
  qr: z.coerce.number().nonnegative().optional().default(0),
  change: z.coerce.number().nonnegative().optional().default(0),
  changeFrom: z.string().optional().default(''),
  discountSum: z.coerce.number().nonnegative().optional(),
  discountPct: z.coerce.number().nonnegative().optional(),
  contactId: z.string().uuid().optional(),
  // День чека: пусто → остаётся день исходной накладной (правка не уводит выручку на сегодня).
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

// Погашение долга по чеку: смешанная оплата по счетам + день проведения
// (можно задним числом — деньги попадут в кассу того дня).
export const payDebtSchema = z.object({
  uid: z.string().uuid().optional(),
  cardId: z.string().min(1),
  splits: z.array(z.object({ accountId: z.string().uuid(), amount: z.coerce.number().positive() })).min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})
export type PayDebtInput = z.infer<typeof payDebtSchema>

// «Изменить оплату» чека: по каждой группе оплат (ключ «день|вид») — новая раскладка по счетам.
// Сумма группы остаётся прежней (сервер сверяет), меняются только счета.
export const checkPaySchema = z.object({
  uid: z.string().uuid().optional(),
  cardId: z.string().min(1),
  groups: z.array(z.object({
    key: z.string().regex(/^\d{4}-\d{2}-\d{2}\|(sale|repay)$/),
    splits: z.array(z.object({ accountId: z.string().uuid(), amount: z.coerce.number().nonnegative() })).min(1),
  })).min(1),
})

// «Прочий доход» (касса/Расчёт): деньги без товара — приход по счетам + делёж с головным 60/40.
// Склад и накладные НЕ трогаются: себестоимости нет, вся сумма = бонус, 60% — доля ГО.
// hqPct задаёт другую долю (например 0.5) — только когда владелец скажет по конкретному дню.
export const otherIncomeSchema = z.object({
  uid: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),        // от кого деньги; пусто → «Розничный покупатель»
  cash: z.coerce.number().nonnegative().optional().default(0),
  kaspi: z.coerce.number().nonnegative().optional().default(0),
  qr: z.coerce.number().nonnegative().optional().default(0),
  comment: z.string().max(200).optional().default(''),
  seller: z.string().optional().default(''),
  date: z.string().optional(),
  hqPct: z.coerce.number().positive().max(1).optional(),
})

// «↩ Возврат без чека» (универсальный возврат кассы магазина): товары из каталога, счета выплаты.
// price — цена возврата за единицу (у изделия — за см); пусто → себестоимость магазина.
// splits — сколько с какого счёта вернуть; остаток без выплаты уходит в счёт долга покупателя (contactId обязателен).
export const freeReturnSchema = z.object({
  uid: z.string().uuid().optional(),
  orgId: z.string().uuid().optional(),   // «Касса дня» головного: возврат в книге выбранного филиала
  contactId: z.string().uuid().optional(),
  items: z.array(z.object({
    productId: z.string().uuid().nullish(), name: z.string().min(1).max(300), qty: z.coerce.number().positive(),
    unit: z.string().max(20).optional(), price: z.coerce.number().min(0).optional(), widthCm: z.coerce.number().positive().optional(),
  }).superRefine((p, ctx) => izdelieRefine(ctx, p.name, p.widthCm))).min(1).max(200),
  splits: z.array(z.object({ accountId: z.string().uuid(), amount: z.coerce.number().positive() })).optional().default([]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  seller: z.string().max(80).optional().default(''),
  comment: z.string().max(200).optional().default(''),
  clientKey: z.string().max(80).optional().default(''),
})
