// «МИНУС ПОЗИЦИЯ» В КАБИНЕТЕ ЗАКАЗЧИКА (слово владельца 17.12.2026: «заказчик отправляет 14 позиций и получает 13 —
// там должна быть надпись: 1 позиция минус, и её статус: в закупе, в рассмотрении или удалён»).
// Удалённая позиция живёт только в журнале карточки, поэтому запись об удалении пишется ОДНИМ форматом (goneDetail)
// и читается ОДНИМ разбором (parseGone) — оба здесь. Старые записи «Позиция удалена» без имени тоже считаются.
export const GONE_ACTION = 'deletePos'

export const goneDetail = (name: string, qty: any, unit?: string | null, tail = '') =>
  `🗑 Позиция удалена: «${String(name || '').trim() || 'без названия'}» — ${Number(qty) || 0} ${unit || 'шт'}${tail ? ' · ' + tail : ''}`

export function parseGone(detail: string): { name: string; qty: number; unit: string } | null {
  const m = /Позиция удалена: «(.+?)» — ([\d.,]+)\s*([^·]*)/.exec(String(detail || ''))
  if (!m) return null
  return { name: m[1], qty: Number(m[2].replace(',', '.')) || 0, unit: m[3].trim() || 'шт' }
}

// Что стало с позицией, которой нет в карточке. Подписи — в одном месте, экраны берут отсюда.
export type GoneState = 'buy' | 'review' | 'road' | 'done' | 'deleted'
export const GONE_LABEL: Record<GoneState, string> = {
  buy: 'в закупе', review: 'в рассмотрении', road: 'у логиста — везут', done: 'доставлена отдельно', deleted: 'удалена',
}
export type GoneItem = { name: string; qty: number; unit: string; state: GoneState; card?: string; part?: boolean; by?: string }
