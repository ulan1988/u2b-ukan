import * as repo from '../repositories/message.repo'
import type { ChatFacts, ChatParty } from '../repositories/message.repo'
import type { Session } from '../lib/auth'

// ── КТО ВИДИТ ЧАТ КАРТОЧКИ (правило владельца 02.12.2026) ───────────────────────────────────
// Чат привязан к карточке, и читает его только тот, кого карточка КАСАЕТСЯ:
//  • заказчик карточки (сам оформил, либо он контрагент карточки, либо под его заявку собран закуп);
//  • поставщик — контрагент любой позиции карточки (филиал узнаём по мосту org_ref_id или имени кабинета);
//  • своя организация карточки (филиал видит чаты карточек своей книги);
//  • тот, кто сам написал в этот чат;
//  • головной (админ, бухгалтер) и логисты — все карточки: они ведут каждую.
// Одно правило на всё: список чатов, чтение, отправка и кому уходит уведомление.
export interface Viewer { id: string; name: string; role: string; orgId: string; contragentId?: string | null; isHq: boolean }

const STAFF = ['admin', 'super_admin', 'bookkeeper']
const nrm = (x?: string | null) => (x || '').trim().toLowerCase().replace(/ё/g, 'е')

export function sees(f: ChatFacts, v: Viewer): boolean {
  if (v.isHq && STAFF.includes(v.role)) return true
  if (v.role === 'logist') return true
  if (f.authors.includes(v.id)) return true
  if (!v.isHq && f.orgId === v.orgId) return true
  if (f.fromId && f.fromId === v.id) return true
  const nm = nrm(v.name)
  const me = (c: ChatParty | null) => !!c && (
    (!!v.contragentId && c.id === v.contragentId)
    || (!v.isHq && !!c.orgRefId && c.orgRefId === v.orgId)
    || (nm.length >= 3 && nrm(c.name) === nm))
  if (me(f.contact)) return true
  if (f.suppliers.some(me)) return true
  if (f.sales.some(s => (!!s.fromId && s.fromId === v.id) || me(s.contact))) return true
  return false
}

const asViewer = (u: any, hq: string): Viewer =>
  ({ id: u.id, name: u.name, role: u.role, orgId: u.org_id, contragentId: u.contragent_id || null, isHq: u.org_id === hq })

// Кто смотрит: вошедший пользователь; админ, открывший кабинет «от имени» (uid), видит чаты ГЛАЗАМИ кабинета.
export async function viewerOf(session: Session, uid?: string | null): Promise<Viewer> {
  const hq = await repo.hqOrgId()
  if (uid && uid !== session.id && STAFF.includes(session.role)) {
    const u = (await repo.chatUsers()).find((x: any) => x.id === uid)
    if (u) return asViewer(u, hq)
  }
  return { id: session.id, name: session.name, role: session.role, orgId: session.orgId, contragentId: (session as any).contragentId || null, isHq: session.orgId === hq }
}

export async function canAccess(cardId: string, v: Viewer) {
  const f = (await repo.chatFacts([cardId])).get(cardId)
  return !!f && sees(f, v)
}

export async function listMessages(cardId: string, v: Viewer) {
  if (!(await canAccess(cardId, v))) return { ok: false as const, error: 'Чат этой карточки вам недоступен' }
  return { ok: true as const, messages: await repo.byCard(cardId) }
}

// Сводка тредов для чат-виджета: карточки с сообщениями, которые этот человек вправе видеть —
// маршрут, счётчик, последнее сообщение; свежие первыми. Головному orgId сужает список до
// выбранной в шапке организации (как было), остальным организация не важна — решает участие.
export async function threads(v: Viewer, orgId?: string | null) {
  const all = await repo.messagesAll()
  if (!all.length) return []
  const facts = await repo.chatFacts(Array.from(new Set(all.map((m: any) => m.cardId as string))))
  const staff = v.isHq && STAFF.includes(v.role)
  const rows = all.filter((m: any) => {
    if (staff && orgId && m.orgId !== orgId) return false
    const f = facts.get(m.cardId)
    return !!f && sees(f, v)
  })
  if (!rows.length) return []
  const cags = await (await import('../repositories/refs.repo')).listContragents()
  const cagName: Record<string, string> = {}
  for (const c of cags as any[]) cagName[c.id] = c.name
  // Получатель закупа — заказчик связанной заявки (Центр-Склад только посредник).
  const orderRepo = await import('../repositories/order.repo')
  const purchaseIds = Array.from(new Set(rows.filter((m: any) => m.kind === 'purchase').map((m: any) => m.cardId)))
  const recByCard: Record<string, string[]> = {}
  for (const r of await orderRepo.recipientsByPurchases(purchaseIds as string[])) {
    const nm = String((r as any).name || '').trim()
    if (!nm) continue
    const bag = (recByCard[(r as any).cardId] ||= [])
    if (!bag.includes(nm)) bag.push(nm)
  }
  const toOf = (m: any) => {
    if (m.kind !== 'purchase') return m.contactId ? (cagName[m.contactId] || '') : ''
    const rec = recByCard[m.cardId] || []
    return rec.length ? (rec.length > 1 ? `${rec[0]} +${rec.length - 1}` : rec[0]) : 'Центр-Склад'
  }
  const byCard = new Map<string, any>()
  for (const m of rows) {
    const e = byCard.get(m.cardId)
    if (e) e.count++
    else byCard.set(m.cardId, {
      cardId: m.cardId, from: m.fromName || '—',
      to: toOf(m),
      count: 1, lastText: m.text, lastAuthor: m.userName, lastRole: m.role, lastAt: m.createdAt,
    })
  }
  return Array.from(byCard.values()).sort((a, b) => new Date(b.lastAt || 0).getTime() - new Date(a.lastAt || 0).getTime())
}

export async function sendMessage(cardId: string, text: string, actor: Session) {
  const t = (text || '').trim()
  if (!t) return { ok: false as const, error: 'Пустое сообщение' }
  const hq = await repo.hqOrgId()
  const f = (await repo.chatFacts([cardId])).get(cardId)
  if (!f) return { ok: false as const, error: 'Карточка не найдена' }
  const me: Viewer = { id: actor.id, name: actor.name, role: actor.role, orgId: actor.orgId, contragentId: (actor as any).contragentId || null, isHq: actor.orgId === hq }
  if (!sees(f, me)) return { ok: false as const, error: 'Чат этой карточки вам недоступен' }
  const [m] = await repo.insert({ cardId, userId: actor.id, userName: actor.name, role: actor.role, text: t.slice(0, 2000) })
  // Уведомление — всем, кого карточка касается (то же правило, что и чтение), кроме автора.
  try {
    const ids = (await repo.chatUsers()).filter((u: any) => u.id !== actor.id && sees(f, asViewer(u, hq))).map((u: any) => u.id as string)
    const { notify } = await import('./notification.service')
    await notify(ids, `💬 ${cardId} · ${actor.name}: ${t.slice(0, 60)}`, cardId)
  } catch { /* уведомления не критичны */ }
  return { ok: true as const, message: m }
}
