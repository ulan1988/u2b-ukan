// Спецификации (типы изделий) + склад материала (листы/обрезь).
import { SHEET_WIDTH_CM, SHEET_LENGTH_CM, MIN_REMNANT_CM, optimizeCut } from '../lib/production'
import * as repo from '../repositories/material.repo'

// ── Типы изделий ──
export const listSpecTypes = (orgId: string, includeArchived = false) => repo.listSpecTypes(orgId, includeArchived)
export async function createSpecType(orgId: string, i: { name: string; widthCm: number; lengthCm?: number; workRate?: number }) {
  const [t] = await repo.insertSpecType({
    orgId, name: i.name, widthCm: String(i.widthCm || 0),
    lengthCm: String(i.lengthCm || SHEET_LENGTH_CM), workRate: String(i.workRate || 0),
  })
  return t
}
export async function editSpecType(id: string, i: { name?: string; widthCm?: number; lengthCm?: number; workRate?: number; archived?: boolean }) {
  const patch: Record<string, unknown> = {}
  if (i.name !== undefined) patch.name = i.name
  if (i.widthCm !== undefined) patch.widthCm = String(i.widthCm)
  if (i.lengthCm !== undefined) patch.lengthCm = String(i.lengthCm)
  if (i.workRate !== undefined) patch.workRate = String(i.workRate)
  if (i.archived !== undefined) patch.archived = i.archived
  const [t] = await repo.updateSpecType(id, patch)
  return t
}

// ── Склад материала ──
export const materialStock = (orgId: string) => repo.listMaterialPieces(orgId)

// Найти кусок-лист (для upsert по совпадению).
async function findSheet(orgId: string, i: { warehouseId?: string; productId?: string; color: string; widthCm: number; lengthCm: number }) {
  return (await repo.listMaterialPieces(orgId)).find((p: any) =>
    (p.productId || null) === (i.productId || null) && (p.color || '') === (i.color || '') &&
    Number(p.widthCm) === Number(i.widthCm) && Number(p.lengthCm) === Number(i.lengthCm) &&
    p.kind === 'sheet' && (p.warehouseId || null) === (i.warehouseId || null))
}

// Приход листов (целых) — из приходной накладной. Увеличивает кол-во. (Не UI-кнопка.)
export async function addSheets(orgId: string, i: { warehouseId?: string; productId?: string; color: string; widthCm?: number; lengthCm?: number; qty: number }) {
  const widthCm = i.widthCm || SHEET_WIDTH_CM, lengthCm = i.lengthCm || SHEET_LENGTH_CM
  const qty = Math.max(0, Math.round(Number(i.qty) || 0))
  if (qty <= 0) return { ok: false as const, error: 'Кол-во должно быть > 0' }
  const same = await findSheet(orgId, { ...i, widthCm, lengthCm })
  if (same) { const [u] = await repo.updateMaterialQty(same.id, Number(same.qty) + qty); return { ok: true as const, piece: u } }
  const [p] = await repo.insertMaterialPiece({ orgId, warehouseId: i.warehouseId || null, productId: i.productId || null, color: i.color || '', widthCm: String(widthCm), lengthCm: String(lengthCm), qty, kind: 'sheet' })
  return { ok: true as const, piece: p }
}

// ── Приход листов из накладной → склад материала (с нормализацией толщины) ──
// Правило владельца: 0,35 → наш единый 0,4; 0,45 — отдельный; глянец/мат — разные листы.
// Цена остаётся в документе (склад без цены). Листы считаем в ШТУКАХ.
const sheetColor = (n: string) => (n.match(/(\d{4})/) || [])[1] || (/(дуб|дерев|3d)/i.test(n) ? 'дерево' : '')
const sheetThick = (n: string) => (n.match(/(\d+[.,]\d+)/) || [])[1] || ''
const sheetIsMat = (n: string) => /(^|\s)мат(овый)?(\s|$)/i.test(n)
const isSheetProduct = (p: any) => p && p.category === 'material' && /лист/i.test(p.name)

export async function receiveSheetsFromLines(orgId: string, warehouseId: string | null | undefined, lines: { productId: string; qty: any }[]) {
  const refs = await import('../repositories/refs.repo')
  const prods: any[] = await refs.listProducts()
  const byId = new Map(prods.map(p => [p.id, p]))
  const findUnified = (color: string, thick: string, mat: boolean) =>
    prods.find(p => isSheetProduct(p) && sheetColor(p.name) === color && sheetThick(p.name) === thick && sheetIsMat(p.name) === mat)
  for (const l of lines) {
    const p = byId.get(l.productId)
    if (!isSheetProduct(p)) continue
    const color = sheetColor(p.name)
    const thick = sheetThick(p.name)
    const mat = sheetIsMat(p.name)
    const normThick = thick === '0,35' || thick === '0.35' ? '0,4' : thick   // 0,35 → наш 0,4
    // если нормализованный лист заведён — приходуем в него; иначе — в сам товар строки
    const target = (normThick !== thick ? findUnified(color, normThick, mat) : null) || p
    const qty = Math.round(Number(l.qty) || 0)
    if (qty > 0) await addSheets(orgId, { warehouseId: warehouseId || undefined, productId: target.id, color, widthCm: SHEET_WIDTH_CM, lengthCm: SHEET_LENGTH_CM, qty })
  }
}

// ── Раскрой ↔ склад (Ф2 кирпич2): списание целых листов + приход обрези ──
// Списать N целых листов цвета (только НЕ матовые), FIFO. Возвращает {taken, shortfall}.
async function deductSheets(orgId: string, color: string, count: number) {
  if (count <= 0) return { taken: 0, shortfall: 0 }
  const refs = await import('../repositories/refs.repo')
  const prods: any[] = await refs.listProducts()
  const matById = new Map(prods.map(p => [p.id, sheetIsMat(p.name)]))
  const pieces = (await repo.listMaterialPieces(orgId))
    .filter((p: any) => p.kind === 'sheet' && (p.color || '') === color && !matById.get(p.productId))
    .sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())   // FIFO
  let need = count
  for (const pc of pieces) {
    if (need <= 0) break
    const take = Math.min(need, Number(pc.qty))
    await repo.updateMaterialQty(pc.id, Number(pc.qty) - take)
    need -= take
  }
  return { taken: count - need, shortfall: need }
}

// Приходовать обрезь (полоса ширины × 200). Если такой кусок есть — +кол-во.
async function addRemnant(orgId: string, color: string, widthCm: number, qty = 1) {
  const w = Math.round(widthCm)
  const same = (await repo.listMaterialPieces(orgId)).find((p: any) =>
    p.kind === 'remnant' && (p.color || '') === color && Number(p.widthCm) === w && Number(p.lengthCm) === SHEET_LENGTH_CM)
  if (same) { await repo.updateMaterialQty(same.id, Number(same.qty) + qty); return }
  await repo.insertMaterialPiece({ orgId, color, widthCm: String(w), lengthCm: String(SHEET_LENGTH_CM), qty, kind: 'remnant' })
}

// КАКОЙ ЛИСТ НУЖЕН ПОД ТОВАР (правило владельца 22.11.2026): лист берётся из «Материалов», а какой именно и сколько см —
// говорит сам товар «Комплектующих». Ключ листа: RAL («7024»); матовый — «7024 матовый» (в имени «7024М» или «матовый»);
// декор — по названию листа на складе («темное дерево»). Декор без уточнения («дерево») ни с одним листом не совпадёт:
// лист не угадываем, в журнал карточки уйдёт «не хватило».
const normK = (x: string) => (x || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')
const ralIn = (x: string) => ((x || '').match(/(\d{4})/) || [])[1] || ''
const isMatName = (n: string) => /\d{4}\s*м(?![а-яёa-z])/i.test(n || '') || /матов/i.test(n || '') || /(^|\s)мат(\s|$)/i.test(n || '')
const pieceKey = (pc: any, prodName: string) => {
  const ral = ralIn(pc.color) || ralIn(prodName)
  return ral ? ral + (isMatName(pc.color) || isMatName(prodName) ? ' матовый' : '') : normK(pc.color)
}
export function sheetKeyOf(name: string, decors: string[]): string {
  const ral = ralIn(name)
  if (ral) return ral + (isMatName(name) ? ' матовый' : '')
  const n = normK(name)
  const hit = decors.filter(d => d && n.includes(d)).sort((a, b) => b.length - a.length)[0]
  return hit || (/(дуб|дерев|3d)/i.test(name || '') ? 'дерево' : '')
}

// Раскрой → склад материала: −целые листы нужного цвета (FIFO), +обрезь ≥4 см. Идемпотентность — у вызывающего.
// positions: { leg: 1, name1c, widthCm (см на штуку: у изделия — свои, у комплектующего — ширина типа), qty }.
// dry — только посчитать (сколько листов какого цвета уйдёт), склад не трогать.
export async function consumeForCut(orgId: string, positions: any[], dry = false) {
  const src = positions.filter(p => Number(p.leg) === 1 && Number(p.widthCm) > 0 && Number(p.qty) > 0)
  if (!src.length) return null
  const refs = await import('../repositories/refs.repo')
  const prods: any[] = await refs.listProducts()
  const nameById = new Map(prods.map(p => [p.id, p.name as string]))
  const sheets = (await repo.listMaterialPieces(orgId)).filter((p: any) => p.kind === 'sheet')
    .map((p: any) => ({ id: p.id as string, qty: Number(p.qty), at: new Date(p.createdAt).getTime(), key: pieceKey(p, nameById.get(p.productId) || '') }))
    .sort((a, b) => a.at - b.at)   // FIFO
  const decors = Array.from(new Set(sheets.map(x => x.key).filter(k => k && !ralIn(k))))
  const items = src.map(p => { const name = p.name1c || p.oral || ''; return { name, color: sheetKeyOf(name, decors), cm: Number(p.widthCm), qty: Number(p.qty) } })
  const pack = optimizeCut(items, SHEET_WIDTH_CM)
  const summary = { sheets: 0, remnants: 0, shortfall: 0, byColor: [] as any[] }
  for (const g of pack.byColor) {
    let need = g.count
    for (const pc of sheets) {
      if (need <= 0) break
      if (pc.key !== g.color || pc.qty <= 0) continue
      const take = Math.min(need, pc.qty)
      pc.qty -= take; need -= take
      if (!dry) await repo.updateMaterialQty(pc.id, pc.qty)
    }
    // Обрезь приходуем только с листов, которые реально сняты со склада (не хватило листа — нет и обрези).
    const taken = g.count - need
    let rem = 0
    for (let i = 0; i < taken && i < g.sheets.length; i++) if (g.sheets[i].waste >= MIN_REMNANT_CM) { if (!dry) await addRemnant(orgId, g.color, g.sheets[i].waste); rem++ }
    summary.sheets += g.count; summary.remnants += rem; summary.shortfall += need
    summary.byColor.push({ color: g.color, sheets: g.count, remnants: rem, shortfall: need })
  }
  return summary
}

// ── КАБИНЕТ «ПРИЁМКА / РАСКРОЙ» (24.12.2026) ──
// Лист 1,25×2 м или 1,25×2,5 м — по длине куска. Цвет — тот же ключ, что у раскроя карточки (consumeForCut):
// RAL, «… матовый» по имени листа, декор по названию. Иначе раскрой спишет один лист, а карточка — другой.
export const sizeOfLength = (lengthCm: any) => Number(lengthCm) >= 240 ? '2.5' : '2'
async function sheetPieces(orgId: string) {
  const refs = await import('../repositories/refs.repo')
  const prods: any[] = await refs.listProducts()
  const nameById = new Map(prods.map(p => [p.id, p.name as string]))
  return (await repo.listMaterialPieces(orgId)).filter((p: any) => p.kind === 'sheet')
    .map((p: any) => ({ id: p.id as string, qty: Number(p.qty), at: new Date(p.createdAt).getTime(), key: pieceKey(p, nameById.get(p.productId) || ''), size: sizeOfLength(p.lengthCm), name: nameById.get(p.productId) || '' }))
    .sort((a, b) => a.at - b.at)   // FIFO
}
export async function sheetsForRaskroy(orgId: string) {
  const map = new Map<string, { key: string; size: string; qty: number; names: string[] }>()
  for (const p of await sheetPieces(orgId)) {
    if (!p.key) continue
    const k = p.key + '|' + p.size
    const g = map.get(k) || { key: p.key, size: p.size, qty: 0, names: [] }
    g.qty += p.qty; if (p.name && !g.names.includes(p.name)) g.names.push(p.name)
    map.set(k, g)
  }
  return Array.from(map.values()).sort((a, b) => b.qty - a.qty)
}
// Снять РОВНО count целых листов цвета key и размера size (FIFO). Не хватает — ничего не снимаем.
export async function takeSheetsExact(orgId: string, key: string, size: string, count: number) {
  const pieces = (await sheetPieces(orgId)).filter(p => p.key === key && p.size === size && p.qty > 0)
  const have = pieces.reduce((a, p) => a + p.qty, 0)
  if (count <= 0) return { ok: true as const, taken: [] as { id: string; qty: number }[], have }
  if (have < count) return { ok: false as const, error: `Листов ${(await import('../lib/ral')).ralOfSheetKey(key).label || key} ${size === '2.5' ? '1,25×2,5' : '1,25×2'} м не хватает: на складе ${have}, нужно ${count}`, have }
  const taken: { id: string; qty: number }[] = []
  let need = count
  for (const p of pieces) {
    if (need <= 0) break
    const t = Math.min(need, p.qty)
    await repo.updateMaterialQty(p.id, p.qty - t)
    taken.push({ id: p.id, qty: t }); need -= t
  }
  return { ok: true as const, taken, have }
}
// Вернуть снятые куски (отмена раскроя) — ровно в те же строки склада.
export async function returnTaken(orgId: string, taken: { id: string; qty: number }[]) {
  const all = await repo.listMaterialPieces(orgId)
  for (const t of taken) {
    const p: any = all.find((x: any) => x.id === t.id)
    if (p) await repo.updateMaterialQty(p.id, Number(p.qty) + Number(t.qty))
  }
}

// Журнал листов (месячная сверка «листов взято»): раскрой пишет −N, отмена +N.
export const logSheetMove = (orgId: string, color: string, qty: number, userName: string) =>
  repo.insertMaterialLog({ orgId, color, qty, userName })

// Производство В ЗАПАС (листогиб → свой склад): списать листы раскроем + приходовать
// изделие в склад готовой продукции (по базе), пометка «собственное производство».
export async function produceToStock(orgId: string, items: { productId?: string; name: string; widthCm?: number; qty: number }[], _actor?: any) {
  const positions = items.map(i => ({ leg: 1, name1c: i.name, oral: i.name, widthCm: i.widthCm, qty: i.qty }))
  const consumed = await consumeForCut(orgId, positions)   // −листы, +обрезь (кирпич2)
  const refs = await import('../repositories/refs.repo')
  const wh = await refs.centralWarehouse(orgId)
  const outputs = items.filter(i => i.productId && Number(i.qty) > 0)
    .map(i => ({ productId: i.productId as string, qty: Number(i.qty), widthCm: i.widthCm ? Number(i.widthCm) : undefined, price: 0 }))
  let doc: any = null
  if (wh && outputs.length) {
    const docSvc = await import('./document.service')
    doc = await docSvc.createProduction({ orgId, warehouseId: wh.id, inputs: [], outputs, comment: 'Собственное производство (листогиб) — запас' } as any)
  }
  return { ok: true as const, consumed, produced: outputs.length, docId: doc?.id }
}

// Кабинет-передатчик листов: сколько целых листов по цветам (глянец/мат раздельно).
// Без orgId — агрегат по всем орг (для главного дашборда).
export async function sheetsByColor(orgId?: string) {
  const refs = await import('../repositories/refs.repo')
  const prods: any[] = await refs.listProducts()
  const matById = new Map(prods.map(p => [p.id, sheetIsMat(p.name)]))
  const all = orgId ? await repo.listMaterialPieces(orgId) : await repo.listAllMaterialPieces()
  const pieces = all.filter((p: any) => p.kind === 'sheet')
  const map: Record<string, { color: string; glyan: number; mat: number }> = {}
  for (const p of pieces) {
    const key = p.color || '—'
    if (!map[key]) map[key] = { color: key, glyan: 0, mat: 0 }
    map[key][matById.get(p.productId) ? 'mat' : 'glyan'] += Number(p.qty)
  }
  return Object.values(map)
}

// Целые листы по филиалам (для дашборда головного): сколько целых листов на складе у каждой орг.
export async function sheetsByOrg() {
  const refs = await import('../repositories/refs.repo')
  const [orgs, all, prods] = await Promise.all([refs.listOrganizations(), repo.listAllMaterialPieces(), refs.listProducts()])
  const matById = new Map((prods as any[]).map(p => [p.id, sheetIsMat(p.name)]))
  const name = new Map((orgs as any[]).map(o => [o.id, o.name]))
  const map: Record<string, { orgId: string; orgName: string; glyan: number; mat: number }> = {}
  for (const p of (all as any[]).filter(x => x.kind === 'sheet')) {
    const k = p.orgId
    if (!map[k]) map[k] = { orgId: k, orgName: name.get(k) || '—', glyan: 0, mat: 0 }
    map[k][matById.get(p.productId) ? 'mat' : 'glyan'] += Number(p.qty)
  }
  return Object.values(map).filter(o => o.glyan > 0 || o.mat > 0).sort((a, b) => (b.glyan + b.mat) - (a.glyan + a.mat))
}

// Мастер взял N листов цвета (передатчик) — списываем целые листы (глянец, FIFO).
export async function takeSheets(orgId: string, color: string, qty: number) {
  const d = await deductSheets(orgId, color, Math.round(Number(qty) || 0))
  return { ok: true as const, ...d }
}

// То же + запись в журнал (кто внёс — вход по имени в кабинете производителя).
export async function takeSheetsLogged(orgId: string, color: string, qty: number, userName: string) {
  const n = Math.round(Number(qty) || 0)
  const d = await deductSheets(orgId, color, n)
  await repo.insertMaterialLog({ orgId, color, qty: n, userName: (userName || '').trim() || 'без имени' })
  return { ok: true as const, ...d }
}

// Корректировка листов ±delta (индикатор): −взял, +добавил. Пишется в журнал (кто).
export async function adjustSheetLogged(orgId: string, color: string, delta: number, userName: string) {
  const d = Math.round(Number(delta) || 0)
  let shortfall = 0
  if (d < 0) { const r = await deductSheets(orgId, color, -d); shortfall = r.shortfall }
  else if (d > 0) {
    const same = (await repo.listMaterialPieces(orgId)).find((p: any) =>
      p.kind === 'sheet' && (p.color || '') === color && Number(p.widthCm) === SHEET_WIDTH_CM && Number(p.lengthCm) === SHEET_LENGTH_CM && !p.productId)
    if (same) await repo.updateMaterialQty(same.id, Number(same.qty) + d)
    else await repo.insertMaterialPiece({ orgId, color, widthCm: String(SHEET_WIDTH_CM), lengthCm: String(SHEET_LENGTH_CM), qty: d, kind: 'sheet' })
  }
  await repo.insertMaterialLog({ orgId, color, qty: d, userName: (userName || '').trim() || 'без имени' })
  return { ok: true as const, delta: d, shortfall }
}
export const materialLog = (orgId: string) => repo.recentMaterialLog(orgId)

// Месячная сверка: листы отработано (кабинет) × 125 см = материал; см продано + см в запас = сделано;
// разница = потери реза (обрезь+мусор), % реза.
export async function monthClose(orgId: string, from: string, to: string) {
  const d = await repo.monthCloseData(orgId, from, to)
  const takenSheets = d.taken.reduce((a: number, t: any) => a + Number(t.sheets || 0), 0)
  const materialCm = takenSheets * SHEET_WIDTH_CM
  const soldCm = Math.round(Number(d.sold?.cm || 0)), soldPcs = Math.round(Number(d.sold?.pcs || 0))
  const stockCm = Math.round(Number(d.stock?.cm || 0)), stockPcs = Math.round(Number(d.stock?.pcs || 0))
  const madeCm = soldCm + stockCm
  const lossCm = Math.max(0, materialCm - madeCm)
  const lossPct = materialCm > 0 ? Math.round(lossCm / materialCm * 1000) / 10 : 0
  return { from, to, byColor: d.taken, takenSheets, materialCm, soldCm, soldPcs, stockCm, stockPcs, madeCm, lossCm, lossPct }
}

// РЕВИЗИЯ листов — выставить ФАКТИЧЕСКОЕ кол-во (add/reduce: списание, недостачи).
export async function reviseSheet(orgId: string, i: { warehouseId?: string; productId?: string; color: string; widthCm?: number; lengthCm?: number; qty: number }) {
  const widthCm = i.widthCm || SHEET_WIDTH_CM, lengthCm = i.lengthCm || SHEET_LENGTH_CM
  const qty = Math.max(0, Math.round(Number(i.qty) || 0))   // 0 допустим (обнуление при недостаче)
  const same = await findSheet(orgId, { ...i, widthCm, lengthCm })
  if (same) { const [u] = await repo.updateMaterialQty(same.id, qty); return { ok: true as const, piece: u } }
  const [p] = await repo.insertMaterialPiece({ orgId, warehouseId: i.warehouseId || null, productId: i.productId || null, color: i.color || '', widthCm: String(widthCm), lengthCm: String(lengthCm), qty, kind: 'sheet' })
  return { ok: true as const, piece: p }
}
