// DTO проверки «похожая карточка уже есть» (только чтение).
import { z } from 'zod'

export const similarSchema = z.object({
  uid: z.string().uuid().optional(),               // кабинет, открытый админом «от имени»
  orgId: z.string().uuid().optional(),
  kind: z.enum(['sale', 'purchase']).optional(),
  contactId: z.string().uuid().optional(),
  positions: z.array(z.object({ name: z.string().trim().min(1), qty: z.coerce.number().positive() })).max(300).optional(),
  // автозакуп: позиции заявок, из которых собирается закуп
  posIds: z.array(z.string().min(1)).max(2000).optional(),
})
export type SimilarBody = z.infer<typeof similarSchema>
