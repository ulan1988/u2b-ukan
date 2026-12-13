import * as repo from '../repositories/notification.repo'

export const listForUser = (userId: string) => repo.byUser(userId)
export const markRead = (id: string, userId: string) => repo.markRead(id, userId)

// Создать уведомление одному/нескольким пользователям (+ Web Push в шторку со звуком).
// opts.items — в пуш кладётся СОСТАВ карточки: заголовок = текст события, тело = позиции строками
// (слово владельца 13.12.2026: «увидеть состав прямо в уведомлении, не открывая приложение»). В список уведомлений
// приложения пишется только текст события, как раньше.
export async function notify(userIds: string[], text: string, cardId?: string, opts?: { items?: boolean }) {
  if (!userIds.length) return
  await repo.insertMany(userIds.map(userId => ({ userId, text, cardId: cardId ?? null })))
  // Пуш в шторку телефона — фоном, не блокируем и не роняем основную операцию.
  try {
    const { sendPushToUsers } = await import('../lib/webPush')
    let title = 'U2B ERP', body = text
    if (opts?.items && cardId) {
      try {
        const { cardPushItems } = await import('./order.service')
        const it = await cardPushItems(cardId)
        if (it.count) { title = text; body = `${it.count} поз.:\n${it.text}` }
      } catch { /* без состава — обычный текст */ }
    }
    await Promise.all(userIds.map(async userId => {
      const count = await repo.unreadCount(userId)
      await sendPushToUsers([userId], { title, body, cardId, count })
    }))
  } catch { /* пуш не критичен */ }
}
