// ── ПЕРЕПРИВЯЗКА ПАРТИИ ПРИХОДНОЙ (слово владельца 15.12.2026) ─────────────────────────────────────────────────
// «Заказчик» в приходной — не поле, а расчёт: покупатель той расходной, которая списала товар этой партии
// (doc_links). «Изменить заказчика» = отдать партию ДРУГОЙ расходной того же товара; прежняя расходная взамен
// получает партии, которые были у новой (обмен равными количествами). Долги, склад и деньги не меняются:
// меняется подпись «ушло: …», колонка «Поставщик» расходных и себестоимость этих двух продаж, если цены партий разные.
import * as docRepo from '../repositories/document.repo'
import type { RelinkLotInput } from '../dto/document.dto'

const r3 = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000
const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
const num = (n: number) => r3(n).toLocaleString('ru-RU', { maximumFractionDigits: 3 })
const money = (n: number) => r2(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dmy = (d: any) => { const x = String(d || '').slice(0, 10).split('-'); return x.length === 3 ? `${x[2]}.${x[1]}.${x[0]}` : '' }
const fail = (error: string) => ({ ok: false as const, error })

// Что в партии: товары приходной, кто их забрал и сколько свободно. С productId — ещё и кому можно отдать.
export async function lotInfo(docId: string, productId?: string) {
  const [d] = await docRepo.getDoc(docId)
  if (!d || d.type !== 'purchase') return fail('Это не приходная накладная')
  const [lines, sales] = await Promise.all([docRepo.lotLines(docId), docRepo.lotSales(docId)])
  const items = lines.map(l => {
    const ss = sales.filter(s => s.productId === l.productId)
    const used = r3(ss.reduce((a, s) => a + s.qty, 0))
    return { ...l, sales: ss, used, free: r3(Math.max(0, l.qty - used)) }
  })
  const candidates = productId
    ? (await docRepo.lotCandidates(d.orgId, docId, productId))
        .map(c => ({ ...c, can: r3(Math.max(0, c.sold - c.fromThis)) }))
        .filter(c => c.can > 0)
    : []
  return { ok: true as const, number: d.number, date: String(d.date || '').slice(0, 10), items, candidates }
}

// Перепривязать: dry = только посчитать и назвать домино (ничего не пишем).
export async function relinkLot(docId: string, input: RelinkLotInput, actor?: { name?: string } | null, dry = false) {
  const [p] = await docRepo.getDoc(docId)
  if (!p || p.type !== 'purchase') return fail('Это не приходная накладная')
  if (p.status !== 'posted') return fail('Приходная не проведена — партии у неё нет')
  const [to] = await docRepo.getDoc(input.toSaleId)
  if (!to || to.type !== 'sale' || to.orgId !== p.orgId) return fail('Расходная не найдена в этой организации')
  if (to.status !== 'posted') return fail('Расходная не проведена')
  if ((to as any).transit) return fail('Сквозная расходная идёт мимо склада — партию ей не дать')
  const fromId = input.fromSaleId || null
  if (fromId === to.id) return fail('Партия уже у этой расходной')
  const [from] = fromId ? await docRepo.getDoc(fromId) : [null]
  if (fromId && (!from || from.type !== 'sale')) return fail('Прежняя расходная не найдена')

  const pid = input.productId
  const line = (await docRepo.lotLines(docId)).find(l => l.productId === pid)
  if (!line) return fail('Этого товара нет в приходной')

  const rows = await docRepo.lotLinkRows(pid, [docId, to.id, ...(fromId ? [fromId] : [])])
  const q = (r: { qty: any }) => Number(r.qty) || 0
  const sum = (a: Array<{ qty: any }>) => r3(a.reduce((s, r) => s + q(r), 0))
  const pFrom = fromId ? rows.filter(r => r.purchaseDocId === docId && r.saleDocId === fromId) : []
  const pTo = rows.filter(r => r.purchaseDocId === docId && r.saleDocId === to.id)
  const oTo = rows.filter(r => r.saleDocId === to.id && r.purchaseDocId !== docId)
  const usedAll = sum(rows.filter(r => r.purchaseDocId === docId))

  const have = fromId ? sum(pFrom) : r3(Math.max(0, line.qty - usedAll))     // сколько партии можно отдать
  const sold = await docRepo.soldQtyInDoc(to.id, pid)
  const room = r3(Math.max(0, sold - sum(pTo)))                              // сколько новая расходная может принять
  if (have <= 0) return fail(fromId ? 'Эта расходная из партии ничего не берёт' : 'Свободного остатка в партии нет')
  if (room <= 0) return fail('Выбранная расходная уже целиком идёт из этой партии')
  const max = Math.min(have, room)
  const Q = r3(Math.min(input.qty && input.qty > 0 ? input.qty : max, max))
  if (Q <= 0) return fail('Нечего перепривязывать')

  // Часть новой расходной может быть вообще без партии — её просто закрываем; остальное меняем местами.
  const uncovered = r3(Math.max(0, sold - sum(pTo) - sum(oTo)))
  const fill = r3(Math.min(Q, uncovered))
  const swap = r3(Q - fill)

  // Считаем новые количества связок в памяти, пишем одним батчем.
  const now = new Map<string, number>(rows.map(r => [r.id, q(r)]))
  const ins = new Map<string, number>()
  const take = (list: typeof rows, amount: number) => {
    const out: Array<{ purchaseDocId: string; qty: number }> = []
    let left = amount
    for (const r of list) {
      if (left <= 0) break
      const cur = now.get(r.id) || 0
      const t = r3(Math.min(cur, left))
      if (t <= 0) continue
      now.set(r.id, r3(cur - t)); left = r3(left - t)
      out.push({ purchaseDocId: r.purchaseDocId, qty: t })
    }
    return out
  }
  const give = (purchaseDocId: string, saleDocId: string, amount: number) => {
    const ex = rows.find(r => r.purchaseDocId === purchaseDocId && r.saleDocId === saleDocId)
    if (ex) now.set(ex.id, r3((now.get(ex.id) || 0) + amount))
    else { const k = purchaseDocId + '|' + saleDocId; ins.set(k, r3((ins.get(k) || 0) + amount)) }
  }
  if (fromId) take(pFrom, Q)
  const pieces = swap > 0 ? take(oTo, swap) : []           // партии, которые новая расходная отдаёт взамен
  give(docId, to.id, Q)
  if (fromId) for (const x of pieces) give(x.purchaseDocId, fromId, x.qty)

  // Имена и цены чужих партий — для домино и журнала.
  const [toBuyer] = to.contragentId ? await docRepo.contragentById(to.contragentId) : [null]
  const [fromBuyer] = from?.contragentId ? await docRepo.contragentById(from.contragentId) : [null]
  const named: Array<{ number: string; supplier: string; qty: number; price: number }> = []
  for (const x of pieces) {
    const [xd] = await docRepo.getDoc(x.purchaseDocId)
    const [xc] = xd?.contragentId ? await docRepo.contragentById(xd.contragentId) : [null]
    const xl = (await docRepo.lotLines(x.purchaseDocId)).find(l => l.productId === pid)
    named.push({ number: xd?.number || '—', supplier: xc?.name || '—', qty: x.qty, price: r2(xl?.price || 0) })
  }
  const lotPrice = r2(line.price)
  const shift = r2(named.reduce((s, x) => s + x.qty * (lotPrice - x.price), 0))   // + себестоимость новой расходной выросла
  const toName = `${to.number} (${toBuyer?.name || '—'}, ${dmy(to.date)})`
  const fromName = from ? `${from.number} (${fromBuyer?.name || '—'}, ${dmy(from.date)})` : 'свободный остаток партии'
  const piecesText = named.map(x => `${x.number} · ${x.supplier} · ${num(x.qty)} по ${money(x.price)}`).join('; ')

  const lines: string[] = [
    `«${line.name}» ${num(Q)} из партии ${p.number} (по ${money(lotPrice)}): ${fromName} → ${toName}.`,
  ]
  if (named.length) lines.push(from
    ? `Взамен ${from.number} получает партии: ${piecesText}.`
    : `У ${to.number} освобождаются партии: ${piecesText}.`)
  if (fill > 0) lines.push(from
    ? `${num(fill)} у ${to.number} были без партии — теперь ${from.number} останется без партии на ${num(fill)} (себестоимость — по последнему приходу).`
    : `${num(fill)} у ${to.number} были без партии — теперь закрыты этой.`)
  if (String(to.date) < String(p.date)) lines.push(`⚠ Расходная от ${dmy(to.date)} раньше прихода ${dmy(p.date)}.`)
  if (fill > 0) lines.push(`Себестоимость ${to.number} по этим ${num(fill)} теперь считается по цене партии — ${money(lotPrice)}.`)
  if (named.length) lines.push(shift === 0
    ? 'Цены партий одинаковые — себестоимость продаж не меняется.'
    : `Себестоимость ${to.number}: ${shift > 0 ? '+' : '−'}${money(Math.abs(shift))} ₸` + (from ? `, ${from.number}: ${shift > 0 ? '−' : '+'}${money(Math.abs(shift))} ₸.` : '.'))
  lines.push('Долги, склад и деньги не меняются.')

  const plan = { qty: Q, max, product: line.name, to: to.number, from: from?.number || null, shift, lines }
  if (dry) return { ok: true as const, dry: true, ...plan }

  const upd: Array<{ id: string; qty: number }> = [], del: string[] = []
  for (const r of rows) {
    const v = now.get(r.id) || 0
    if (v <= 0) del.push(r.id)
    else if (v !== q(r)) upd.push({ id: r.id, qty: v })
  }
  const insRows = Array.from(ins.entries()).map(([k, qty]) => { const [purchaseDocId, saleDocId] = k.split('|'); return { purchaseDocId, saleDocId, productId: pid, qty } })
  const userName = actor?.name || ''
  const detail = lines.slice(0, -1).join(' ')
  const hist = [docId, to.id, ...(fromId ? [fromId] : [])].map(documentId => ({ documentId, action: 'relink', detail, userName }))
  await docRepo.applyLotRelink(upd, del, insRows, hist)
  return { ok: true as const, dry: false, ...plan }
}
