// ПРАВИЛО ВЛАДЕЛЬЦА 09.12.2026: изделие нельзя создать без цвета и без см.
// «Изделие» без цвета и ширины — это схема из номенклатуры, а не товар: по нему не выбрать лист,
// не посчитать цену (она за см) и себестоимость. Проверка стоит на входе: заказ, позиция карточки,
// чек, накладная, проект. Внутренние цепочки (зеркала, проводки) её не проходят — они копируют
// уже принятые строки.
import { isIzdelie } from './lineAmount'
import { extractRal } from './ral'

// «… 19 см» в конце имени → 19
const cmInName = (n: string) => { const m = /(\d+(?:[.,]\d+)?)\s*см\s*$/i.exec(n.trim()); return m ? Number(m[1].replace(',', '.')) : 0 }

// Пусто — всё в порядке; иначе текст отказа для человека.
export function izdelieError(name?: string | null, widthCm?: number | string | null): string {
  const n = (name || '').trim()
  if (!isIzdelie(n)) return ''
  const noColor = !extractRal(n)
  const noCm = !(Number(widthCm) > 0) && !(cmInName(n) > 0)
  if (!noColor && !noCm) return ''
  const what = noColor && noCm ? 'цвета и без см' : noColor ? 'цвета' : 'см'
  const todo = noColor && noCm ? 'Выберите цвет и впишите ширину в см.' : noColor ? 'Выберите цвет.' : 'Впишите ширину в см.'
  return `«${n}»: изделие нельзя оформить без ${what}. ${todo}`
}

// Первая нарушившая строка списка (или пусто).
export function izdelieErrorIn(rows: { name?: string | null; widthCm?: number | string | null }[] | null | undefined): string {
  for (const r of rows || []) { const e = izdelieError(r?.name, r?.widthCm); if (e) return e }
  return ''
}

// ── для схем ввода (zod) ──
export const IZD_RULE = 'izdelie'
// внутри superRefine: добавить отказ к строке
export function izdelieRefine(ctx: { addIssue: (i: any) => void }, name?: string | null, widthCm?: number | string | null) {
  const e = izdelieError(name, widthCm)
  if (e) ctx.addIssue({ code: 'custom', message: e, params: { rule: IZD_RULE } })
}
// из ошибки разбора достать текст правила (роут показывает его вместо общего «Проверьте поля»)
export function ruleError(err: { issues?: any[] } | null | undefined): string {
  const i = (err?.issues || []).find(x => x?.code === 'custom' && x?.params?.rule === IZD_RULE)
  return i ? String(i.message) : ''
}
