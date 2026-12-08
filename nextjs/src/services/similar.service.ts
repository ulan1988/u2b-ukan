// ПОХОЖАЯ КАРТОЧКА УЖЕ ЕСТЬ (правило владельца 08.12.2026: «если 80% одинаковые карточки — надо сразу сверять и
// предупреждать, что такая карточка похожая у вас есть. Всё равно хотите ещё создать?»).
// Сервис только отвечает, ЧТО похоже; создавать или нет — решает человек на экране (предупреждение, не запрет).
import * as repo from '../repositories/similar.repo'

export const SIMILAR_SHARE = 0.8   // доля совпавших позиций, с которой карточка считается похожей

const norm = (s: any) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ё/g, 'е')
const qkey = (n: any) => String(Math.round((Number(n) || 0) * 1000) / 1000)

export interface SimilarInput { orgId?: string | null; kind: 'sale' | 'purchase'; contactId?: string | null; fromId?: string | null; positions: { name: string; qty: number }[] }

// Позиция совпала = то же имя и то же количество. Доля = совпало ÷ большее из двух чисел позиций
// (карточка из 5 строк и новая из 5, где совпали 4, = 80%).
export async function findSimilar(i: SimilarInput) {
  const mine = (i.positions || []).map(p => ({ name: norm(p.name), qty: qkey(p.qty) })).filter(p => p.name && Number(p.qty) > 0)
  if (!mine.length) return []
  const rows = await repo.candidateLines({
    // у заказчика сверяем ОБА вида: его заказ живёт и заявкой-продажей (ПР), и прямым заказом-закупом (ЗКП)
    kind: i.contactId ? null : i.kind, names: Array.from(new Set(mine.map(p => p.name))),
    // продажа ищется по заказчику (в какой бы книге ни лежала карточка), закуп — в книге своей организации
    orgId: i.contactId || i.fromId ? null : (i.orgId || null),
    contactId: i.contactId || null, fromId: i.contactId ? null : (i.fromId || null),
  })
  const byCard = new Map<string, typeof rows>()
  for (const r of rows) { const a = byCard.get(r.id) || []; a.push(r); byCard.set(r.id, a) }
  const out: any[] = []
  for (const [id, lines] of Array.from(byCard.entries())) {
    const pool = new Map<string, number>()
    for (const l of lines) { const k = l.name + '|' + qkey(l.qty); pool.set(k, (pool.get(k) || 0) + 1) }
    let same = 0
    for (const p of mine) { const k = p.name + '|' + p.qty; const n = pool.get(k) || 0; if (n > 0) { same++; pool.set(k, n - 1) } }
    const of = Math.max(mine.length, Number(lines[0].size) || lines.length)
    if (!same || same / of < SIMILAR_SHARE) continue
    const h = lines[0]
    out.push({ id, parentId: h.parentId || null, who: h.contact || h.fromName || '', status: h.status || '', prodPhase: h.prodPhase || '', posted: !!h.posted, createdAt: h.createdAt, same, of, pct: Math.round((same / of) * 100) })
  }
  // прямой заказ — две карточки одной сделки (ЗКП и её дочь ПРД): показываем одну, мать
  const ids = new Set(out.map(x => x.id))
  for (let k = out.length - 1; k >= 0; k--) if (out[k].parentId && ids.has(out[k].parentId)) out.splice(k, 1)
  out.sort((a, b) => (b.pct - a.pct) || (new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()))
  return out.slice(0, 3)
}

// АВТОЗАКУП: позиции заявки, которые уже ушли мастеру филиала-производителя самой заявкой (поставщик в строке
// по правилу категории). Закуп на них — второй заказ на тот же товар тому же мастеру (07.12.2026: заявка
// ПР-0180-071226 и закуп ЗП-0104-071226 — обе карточки на столе у Нипы).
export async function alreadyAtMaster(posIds: string[]) {
  const rows = await repo.positionsAtMaster(Array.from(new Set((posIds || []).filter(Boolean))))
  const byCard = new Map<string, any>()
  for (const r of rows) {
    const g = byCard.get(r.cardId) || { cardId: r.cardId, supplier: r.supplier, prodPhase: r.prodPhase || '', status: r.status || '', items: [] as any[] }
    g.items.push({ name: r.name, qty: r.qty, unit: r.unit || 'шт' }); byCard.set(r.cardId, g)
  }
  return Array.from(byCard.values())
}
