// 📞 ЗВОНОК О НОВОМ ЗАКАЗЕ В КАБИНЕТ ПРОИЗВОДИТЕЛЯ (правило владельца 28.11.2026).
// Любой новый заказ, который приходит Нипе (своя карточка или позиция, где Нипа — поставщик), — push-«звонок»
// пользователям её кабинета: висит до нажатия, длинная вибрация, кнопки «Принять / Открыть» — обе открывают кабинет
// прямо на этой карточке (?call=id), а «✓ Принял» мастер жмёт сам. В открытом кабинете тот же звонок — экран
// поверх кабинета (BranchPortal → CallScreen), пока все новые карточки не приняты.
// Кому: та же логика, что у кабинета (order.service.listForBranch) — своя орг ИЛИ поставщик строки = сам кабинет.
import * as repo from '../repositories/order.repo'
import * as callRepo from '../repositories/branchCall.repo'
import * as refsRepo from '../repositories/refs.repo'

const nrm = (x?: string | null) => (x || '').trim().toLowerCase().replace(/ё/g, 'е')

export async function ringBranchForCard(cardId: string) {
  const [o]: any[] = await repo.getOrder(cardId)
  if (!o || o.isCancelled || o.isDraft || (o.prodPhase || '') !== '') return { rang: 0 }
  if (['bookkeeping', 'archive'].includes(o.screen)) return { rang: 0 }
  const positions: any[] = await repo.positionsByCard(cardId)
  const cabinets = await callRepo.producerCabinetUsers()
  if (!cabinets.length) return { rang: 0 }
  const cags = (await refsRepo.listContragents()) as any[]
  const { sendPushToUsers } = await import('../lib/webPush')
  let rang = 0
  for (const u of cabinets) {
    // Карточку создал сам кабинет (прямой заказ мастера ЗК, «＋ Новый» головному) — это не входящий заказ, не звоним.
    if (o.fromId && o.fromId === u.id) continue
    const mine = new Set<string>(u.contragentId ? [u.contragentId] : [])
    for (const c of cags) if (nrm(c.name) === nrm(u.name)) mine.add(c.id)
    const myPos = o.orgId === u.orgId ? positions
      : positions.filter(p => (p.supplierId ? mine.has(p.supplierId) : Number(p.leg) === 1))
    if (!myPos.length) continue
    const client = (o.contactId && cags.find(c => c.id === o.contactId)?.name) || o.fromName || 'заказчика'
    // Состав целиком, строкой на позицию (слово владельца 13.12.2026: видно в уведомлении, не открывая приложение).
    const { cardPushItems } = await import('./order.service')
    const items = await cardPushItems(cardId, myPos)
    await sendPushToUsers([u.id], {
      title: `📞 Заказ от ${client}`,
      body: `${items.count} поз.:\n${items.text}`,
      url: `/branch/${u.slug}?call=${encodeURIComponent(cardId)}`, cardId, call: true,
    })
    rang++
  }
  return { rang }
}
