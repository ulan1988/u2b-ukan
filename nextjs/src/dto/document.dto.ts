import { z } from 'zod'

// Вход для создания приходной накладной (закуп): поставщик + склад + строки.
export const purchaseLineSchema = z.object({
  productId: z.string().uuid(),
  qty: z.coerce.number().positive(),
  price: z.coerce.number().min(0),
  unit: z.string().optional(),
  sourcePosId: z.string().optional(),   // атомарный ID позиции карточки ({cardId}-P{n}) — тянем сквозь цепочку
  // СУММА строки, вписанная руками: накладная завода даётся суммой, и итог должен сойтись
  // до копейки. Если передана — берём её как есть, а не кол-во×цену (там копейки теряются).
  amount: z.coerce.number().min(0).optional(),
  name: z.string().optional(),            // имя товара (для изделий: цена за см)
  widthCm: z.coerce.number().optional(),  // см изделия
  comment: z.string().optional(),         // коммент строки (как в форме накладной)
  block: z.string().optional(),           // блок = накладная поставщика внутри документа
})

export const createPurchaseSchema = z.object({
  orgId: z.string().uuid(),
  contragentId: z.string().uuid(),      // поставщик
  warehouseId: z.string().uuid(),
  date: z.string().optional(),          // YYYY-MM-DD, по умолчанию сегодня
  comment: z.string().optional().default(''),
  lines: z.array(purchaseLineSchema).min(1),
  sourceOrderId: z.string().optional(), // номер карточки-основания (ЗП-…/ПР-…), чтобы связь не терялась
  sourceDocId: z.string().uuid().optional(), // id исходной накладной (для возврата — узнать откуда)
  // ПОЛУЧАТЕЛЬ прихода: товар не остаётся на складе — сразу уходит ему расходной той же
  // датой по ЕГО цене (спец/опт/розница). Филиалу его приходная родится зеркалом.
  recipientId: z.string().uuid().optional(),
  // Шапка «как в форме»: вх. документ поставщика, операция, скидка и оплата.
  inNumber: z.string().optional(),
  inDate: z.string().optional(),
  operation: z.string().optional(),
  number: z.string().optional(),
  discountPct: z.coerce.number().min(0).optional(),
  discountSum: z.coerce.number().min(0).optional(),
  paidSum: z.coerce.number().min(0).optional(),
})

export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>

// Вход для расходной накладной (продажа): заказчик + склад + строки.
// Форма та же, что у прихода (contragentId = заказчик, цена = продажная).
export const createSaleSchema = createPurchaseSchema
export type CreateSaleInput = z.infer<typeof createSaleSchema>

// Объединение приходных: в какую сливаем — в адресе роута, что сливаем — здесь.
export const mergeDocsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1, 'Выберите накладные'),
})
export type MergeDocsInput = z.infer<typeof mergeDocsSchema>

// Перепривязка партии приходной: какой товар, у какой расходной забрать (пусто — свободный остаток партии),
// какой расходной отдать и сколько (пусто — сколько получится).
export const relinkLotSchema = z.object({
  productId: z.string().uuid('Не указан товар'),
  fromSaleId: z.string().uuid().nullable().optional(),
  toSaleId: z.string().uuid().optional(),
  // «Кого пишу — тому отправляю»: заказчик, которому уходит товар партии (расходную программа находит или создаёт сама).
  toContragentId: z.string().uuid().optional(),
  qty: z.number().positive().optional(),
}).refine(v => !!v.toSaleId || !!v.toContragentId, { message: 'Выберите заказчика' })
export type RelinkLotInput = z.infer<typeof relinkLotSchema>
