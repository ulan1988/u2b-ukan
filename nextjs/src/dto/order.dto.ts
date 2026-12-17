import { z } from 'zod'

// 📅 Перенос дня проведённой карточки с доски логиста: { date: 'ГГГГ-ММ-ДД', dry? — только показать домино }.
export const moveDaySchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Выберите день'), dry: z.boolean().optional() })
import { izdelieRefine } from '../lib/izdelieRule'

export const orderPositionInput = z.object({
  productId: z.string().uuid().optional(),
  name1c: z.string().optional().default(''),
  oral: z.string().optional().default(''),
  qty: z.coerce.number().min(0).default(0),
  unit: z.string().optional().default('шт'),
  price: z.coerce.number().min(0).default(0),
  costPrice: z.coerce.number().min(0).optional(),   // сквозная: закупочная цена (что платим поставщику)
  salePrice: z.coerce.number().min(0).optional(),  // закуп: цена ПРОДАЖИ строки (уйдёт в расходную получателю)
  transit: z.boolean().optional(),                         // сквозная СТРОКА (drop-ship, мимо склада)
  widthCm: z.coerce.number().optional(),                   // ширина изделия в см (раскрой)
  respUserId: z.string().uuid().optional(),
  supplierId: z.string().uuid().optional(),
  recipientId: z.string().uuid().optional(),               // получатель строки закупа (кому эта позиция)
  specItemId: z.string().uuid().optional(),                // вынесена из позиции проекта
  deadline: z.string().optional(),
  payment: z.string().optional().default(''),
}).superRefine((p, ctx) => izdelieRefine(ctx, p.name1c || p.oral, p.widthCm))   // изделие — только с цветом и см

export const createOrderSchema = z.object({
  orgId: z.string().uuid(),
  kind: z.enum(['sale', 'purchase']).default('sale'),
  fromId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  toWarehouseId: z.string().uuid().optional(),
  fromName: z.string().optional().default(''),
  source: z.string().optional().default('admin_manual'),
  screen: z.string().optional(),
  block: z.string().optional(),
  isDraft: z.boolean().optional(),
  specProjectId: z.string().uuid().optional(),
  transit: z.boolean().optional(),                        // сквозная продажа (drop-ship)
  transitAgent: z.string().optional(),                     // имя сквозного агента (Берик) — инфо
  comment: z.string().optional().default(''),
  phone: z.string().optional(),
  deadline: z.string().optional(),
  prodOrder: z.boolean().optional(),                       // заказ мастера производства → код ЗК-NN-DDMMYY
  directOrder: z.boolean().optional(),                     // прямой заказ админа → код ЗКП-0001-DDMMYY, сразу логисту
  // ДОЛГ К ГОЛОВНОМУ — ФЛАГ ПРИХОДИТ ВМЕСТЕ С КАРТОЧКОЙ (правило 19.11.2026). Ставить его
  // пометкой ПОСЛЕ создания нельзя: карточка заднего дня проводится сразу внутри createOrder,
  // и расходная успевала уйти прямо на заказчика — цепочка (зеркало ГО → продажа ГО) не вставала.
  debtHead: z.boolean().optional(),
  // РАБОЧАЯ ДАТА КАБИНЕТА: карточка оформляется этим днём (задним числом) — им же она
  // попадает в списки и журнал. Пусто → сегодня. Вперёд нельзя (проверка в createOrder).
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  positions: z.array(orderPositionInput).default([]),
})

export const assignSchema = z.object({
  respUserId: z.string().uuid(),
})

export const posStatusSchema = z.object({
  posId: z.string().optional(),                          // нет posId → применить ко всем позициям
  status: z.enum(['В работе', 'В пути', 'Доставлено']),
  // РАБОЧАЯ ДАТА ЛОГИСТА: доставка оформляется прошедшим днём — этим же днём проводится
  // накладная (и цепочка долга к головному). Пусто → сегодня.
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

export const actionSchema = z.object({
  action: z.string().min(1),
  payload: z.record(z.string(), z.any()).optional().default({}),
})

// Рабочая дата (проведение задним числом) — любой календарный день (в т.ч. будущий).
const ymdOptional = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате YYYY-MM-DD').optional()

// Касса мастера: оплата/продажа. Все поля опциональны (пустое тело = просто провести).
export const paySchema = z.object({
  cash: z.coerce.number().optional(),
  kaspi: z.coerce.number().optional(),
  qr: z.coerce.number().optional(),
  change: z.coerce.number().optional(),
  changeFrom: z.string().optional().default(''),
  localDebt: z.boolean().optional(),
  markOnly: z.boolean().optional(),
  finalize: z.boolean().optional(),
  date: ymdOptional,
})

// «Внести в базу» (производство): только рабочая дата документа производства.
export const tobaseSchema = z.object({ date: ymdOptional })
