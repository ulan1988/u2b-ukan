// Раскрой листа — перенос калькулятора владельца (github: Ulan136/List, «Калькулятор: цена + раскрой»)
// ОДИН В ОДИН: 1. раскладка · 2. работа по остаткам · 2.3 с перестановкой. Чистые функции, без базы.
// Длины деталей и листа — в см, правки остатков (допуск/расширение/полезный остаток) — в мм, как в оригинале.

export type CutItem = { w: number; q: number; color?: string }
export type CutPattern = { counts: number[]; waste: number }
export type CutSettings = { SL: number; GAP: number; tol: number; grow: number; useful: number[] }   // мм
export type RemPlan = { rem: number; D: number; good: number; scrap: number; kind: 'zero' | 'useful' | 'part' | 'dirty' | 'plain'; pieces: number[] }

export const SEG_COLORS = ['#38bdf8', '#fb923c', '#4ade80', '#facc15', '#f472b6', '#a78bfa', '#f87171', '#2dd4bf']
export const r2 = (n: number) => Math.round(n * 100) / 100
export const fmt = (n: number) => Math.round(n).toLocaleString('ru-RU').replace(/\u00a0/g, ' ')
export const plural = (n: number, a: string, b: string, c: string) => { const m = n % 100, k = n % 10; return (m >= 11 && m <= 14) ? c : (k === 1 ? a : (k >= 2 && k <= 4 ? b : c)) }
/** мм → «12,5» (см) */
export const cmOf = (mm: number) => (Math.round(mm) / 10).toString().replace('.', ',')

/** Настройки из полей ввода (см/мм/список) → мм, как S() в калькуляторе. */
export function settingsOf(v: { sheetLen: string; gap: string; tol: string; grow: string; useful: string }): CutSettings {
  return {
    SL: Math.round((parseFloat(v.sheetLen) || 125) * 10),
    GAP: Math.round((parseFloat(v.gap) || 0) * 10),
    tol: Math.max(0, parseInt(v.tol) || 0),
    grow: Math.max(0, parseInt(v.grow) || 0),
    // запятая — разделитель списка («8,9,11» это три размера), дробь пишем через точку
    useful: Array.from(new Set(v.useful.split(/[^\d.]+/).map(s => Math.round(parseFloat(s) * 10)).filter(x => x > 0))).sort((a, b) => a - b),
  }
}

const PATTERN_LIMIT = 60000

export function genPatterns(items: CutItem[], SL: number, GAP: number): CutPattern[] {
  const n = items.length, valid: CutPattern[] = [], seen = new Set<string>()
  let overflow = false
  const gen = (i: number, rem: number, cur: number[]) => {
    if (overflow) return
    const key = cur.join(',')
    if (!seen.has(key) && cur.some(c => c > 0)) {
      seen.add(key); valid.push({ counts: [...cur], waste: r2(rem) })
      if (valid.length > PATTERN_LIMIT) { overflow = true; return }
    }
    for (let j = i; j < n; j++) {
      const cut = items[j].w + (cur.reduce((s, c) => s + c, 0) > 0 ? GAP : 0)
      if (rem + 1e-9 >= cut) { cur[j]++; gen(j, rem - cut, cur); cur[j]-- }
    }
  }
  gen(0, SL, new Array(n).fill(0))
  return valid
}

/* 2. РАБОТА ПО ОСТАТКАМ (всё в миллиметрах)
   2.1 остаток меньше «расширять до» → растягиваем детали, лист в ноль
   2.2 остаток больше → заужаем детали и попадаем точно в полезный размер,
       а если не дотянуться — вырезаем полезные куски из самого остатка.
   Лист, который уже в ноль, не трогаем никогда. */
export function remnantPlan(r: number, cap: number, s: CutSettings): RemPlan {
  if (r <= 0) return { rem: 0, D: 0, good: 0, scrap: 0, kind: 'zero', pieces: [] }
  if (r <= s.grow && r <= cap) return { rem: 0, D: -r, good: 0, scrap: 0, kind: 'zero', pieces: [] }   // 2.1
  const U = s.useful.find(u => u >= r && u - r <= cap)                                                  // 2.2 заузить
  if (U) return { rem: U, D: U - r, good: U, scrap: 0, kind: 'useful', pieces: [U] }
  const desc = [...s.useful].sort((a, b) => b - a)                                                       // 2.2 вырезать из остатка
  let cur = r, good = 0; const pieces: number[] = []
  for (let g = 0; g < 50; g++) { const u = desc.find(x => x <= cur); if (!u) break; pieces.push(u); good += u; cur -= u }
  if (good > 0) return { rem: r, D: 0, good, scrap: cur, kind: cur ? 'part' : 'useful', pieces }
  return { rem: r, D: 0, good: 0, scrap: r, kind: 'dirty', pieces: [] }
}

/** Раскидываем правку на минимальное число деталей: каждая берёт полный допуск. */
export function cutsOf(counts: number[], items: CutItem[], D: number, tol: number): number[][] {
  const cuts = counts.map((c, i) => new Array(c).fill(Math.round(items[i].w * 10)))
  let left = Math.abs(D || 0)
  if (!left || !tol) return cuts
  const sign = D < 0 ? -1 : 1, order: [number, number][] = []
  counts.forEach((c, i) => { for (let k = 0; k < c; k++) order.push([i, k]) })
  order.sort((a, b) => items[b[0]].w - items[a[0]].w)
  for (const [i, k] of order) {
    if (left <= 0) break
    const d = Math.min(tol, left)
    cuts[i][k] -= sign * d; left -= d
  }
  return cuts
}

/** Сколько материала с листа уйдёт в дело, если разложить его так. */
function sheetValue(counts: number[], usedMM: number, s: CutSettings) {
  const pcs = counts.reduce((a, b) => a + b, 0)
  const p = remnantPlan(s.SL - usedMM, pcs * s.tol, s)
  return usedMM + p.good
}

export function solveGroup(items: CutItem[], SL: number, GAP: number, s: CutSettings | null): CutPattern[] {
  const patterns = genPatterns(items, SL, GAP)
  const n = items.length
  const remaining = items.map(it => it.q)
  const used: CutPattern[] = []
  const sorted = [...patterns].sort((a, b) => a.waste - b.waste)
  let guard = 0
  while (remaining.some(r => r > 0) && guard++ < 5000) {
    const cand: { counts: number[]; usedLen: number }[] = []
    for (const p of sorted) {
      // Раскладка ПО ФАКТУ: обрезаем её тем, что реально осталось нарезать.
      let pcs = 0, usedLen = 0, useful = false
      const counts = new Array(n)
      for (let i = 0; i < n; i++) {
        const c = Math.min(p.counts[i], remaining[i])
        counts[i] = c; pcs += c; usedLen += c * items[i].w
        if (c > 0) useful = true
      }
      if (!useful) continue
      usedLen = r2(usedLen + GAP * Math.max(0, pcs - 1))
      if (usedLen > SL + 1e-9) continue
      cand.push({ counts, usedLen })
    }
    if (!cand.length) break
    const maxFill = Math.max(...cand.map(c => c.usedLen))
    let best: CutPattern | null = null, bestVal = -1
    for (const c of cand) {
      // 2.3 «с перестановкой»: сравниваем листы по тому, сколько материала уйдёт в дело —
      // деталями плюс полезным остатком; недогружать лист — не больше одного полезного куска.
      let val = c.usedLen
      if (s) {
        const maxU = s.useful.length ? Math.max(...s.useful) / 10 : 0
        if (c.usedLen < maxFill - maxU - 1e-9) continue
        val = sheetValue(c.counts, Math.round(c.usedLen * 10), s) / 10
      }
      if (val > bestVal) { bestVal = val; best = { counts: c.counts, waste: r2(SL - c.usedLen) } }
    }
    if (!best) break
    used.push(best)                                      // кладём раскладку на ОДИН лист и подбираем заново
    for (let i = 0; i < n; i++) remaining[i] = Math.max(0, remaining[i] - best.counts[i])
  }
  return used
}

/** 2.3 ПЕРЕСТАНОВКА: листы в ноль не трогаем, перемешиваем только остальное.
 *  Если перестановка требует лишний лист — оставляем прежнюю раскладку (warn). */
export function mixSheets(items: CutItem[], sheets: CutPattern[], s: CutSettings): { sheets: CutPattern[]; warn: string } {
  const zero = sheets.filter(sh => Math.round(sh.waste * 10) === 0)
  const rest = sheets.filter(sh => Math.round(sh.waste * 10) !== 0)
  if (!rest.length) return { sheets, warn: '' }
  const need = items.map(() => 0)
  rest.forEach(sh => sh.counts.forEach((c, i) => need[i] += c))
  const idx: number[] = [], sub: CutItem[] = []
  need.forEach((q, i) => { if (q > 0) { idx.push(i); sub.push({ w: items[i].w, q }) } })
  const after = solveGroup(sub, s.SL / 10, s.GAP / 10, s)
  if (after.length > rest.length) return { sheets, warn: 'Перестановка потребовала бы лишний лист — оставил прежнюю раскладку.' }
  const back = after.map(sh => {
    const counts = items.map(() => 0)
    sh.counts.forEach((c, k) => counts[idx[k]] = c)
    return { counts, waste: sh.waste }
  })
  return { sheets: [...zero, ...back], warn: '' }
}

/** ОСТАТКИ СКЛАД: детали, которые сделают из старых кусков, убираем из раскладки (off[лист][размер] — сколько штук).
 *  Остальное раскладываем заново; если новая раскладка просит больше листов — оставляем прежнюю без этих деталей. */
export function withoutPieces(items: CutItem[], sheets: CutPattern[], off: number[][], s: CutSettings): { items: CutItem[]; sheets: CutPattern[] } {
  const left = items.map((it, i) => ({ ...it, q: Math.max(0, it.q - off.reduce((a, o) => a + (o?.[i] || 0), 0)) }))
  const same: CutPattern[] = []
  sheets.forEach((sh, k) => {
    const counts = sh.counts.map((c, i) => Math.max(0, c - (off[k]?.[i] || 0)))
    const pcs = counts.reduce((a, b) => a + b, 0)
    if (!pcs) return
    const used = counts.reduce((a, c, i) => a + c * items[i].w, 0) + s.GAP / 10 * (pcs - 1)
    same.push({ counts, waste: r2(s.SL / 10 - used) })
  })
  const idx: number[] = [], sub: CutItem[] = []
  left.forEach((it, i) => { if (it.q > 0) { idx.push(i); sub.push(it) } })
  const fresh = solveGroup(sub, s.SL / 10, s.GAP / 10, null).map(sh => {
    const counts = items.map(() => 0); sh.counts.forEach((c, k) => counts[idx[k]] = c)
    return { counts, waste: sh.waste }
  })
  return { items: left, sheets: fresh.length <= same.length ? fresh : same }
}

export type SheetView = RemPlan & { counts: number[]; pcs: number; cuts: number[][] }

/** Листы для показа: для режима 2/2.3 (adjust) — с планом остатка и правкой деталей. */
export function sheetViews(items: CutItem[], sheets: CutPattern[], s: CutSettings, adjust: boolean): SheetView[] {
  return sheets.map(sh => {
    const pcs = sh.counts.reduce((a, b) => a + b, 0)
    const r = Math.round(sh.waste * 10)
    const p: RemPlan = adjust ? remnantPlan(r, pcs * s.tol, s) : { rem: r, D: 0, good: 0, scrap: r, kind: r ? 'plain' : 'zero', pieces: [] }
    return { counts: sh.counts, pcs, cuts: cutsOf(sh.counts, items, p.D, s.tol), ...p }
  })
}
