// RAL-система цветов (из Улкана 1:1). Палитра владельца + RalDot + extractRal.
export interface RalColor { code: string; name: string; hex?: string; bg?: string; query?: string }

export const RAL_COLORS: RalColor[] = [
  { code: '1015', name: 'Бежевый', hex: '#E6D690', query: 'бежев' },
  { code: '1018', name: 'Жёлтый', hex: '#F8D338', query: 'желт' },
  { code: '9003', name: 'Белый', hex: '#F4F8F4', query: 'белый' },
  { code: '7004', name: 'Светло-серый', hex: '#9EA0A1', query: 'серый' },
  { code: '7024', name: 'Серый графит', hex: '#45494E', query: 'серый' },
  { code: '7024М', name: 'Графит матовый', hex: '#3b3f44', query: 'серый мат' },
  { code: '8017', name: 'Шоколадный', hex: '#442F29', query: 'шоколад' },
  { code: '8017М', name: 'Шоколад матовый', hex: '#3a2823', query: 'шоколад мат' },
  { code: '8019', name: 'Серо-коричневый', hex: '#3D3635', query: 'коричнев' },
  { code: '2004', name: 'Оранжевый', hex: '#E75B12', query: 'оранж' },
  { code: '6005', name: 'Зелёный', hex: '#0F4336', query: 'зелен' },
  { code: '6007', name: 'Тёмно-зелёный', hex: '#26392F', query: 'зелен' },
  { code: '3005', name: 'Красное вино', hex: '#5E2028', query: 'вино' },
  { code: '3020', name: 'Красный', hex: '#C1121C', query: 'красн' },
  { code: '5005', name: 'Сигнально-синий', hex: '#154889', query: 'син' },
  { code: 'decor', name: 'Дерево', bg: 'repeating-linear-gradient(45deg,#5C4033 0 4px,#7a5a44 4px 7px)', query: 'дерев' },
]

export const RAL_BY_CODE: Record<string, RalColor> = Object.fromEntries(RAL_COLORS.map(c => [c.code, c]))

// Избранные (ходовые) цвета — показываем всегда сверху; остальные прячем под «глазок».
export const FAVORITE_RAL = ['9003', '7024', '7024М', '7004', '8017', '8017М', '1015', '2004']
// Порядок цветов для модельки: сначала избранные, при showAll — дальше остальные.
export function ralOrdered(showAll: boolean): RalColor[] {
  const favs = FAVORITE_RAL.map(code => RAL_BY_CODE[code]).filter(Boolean)
  if (!showAll) return favs
  return [...favs, ...RAL_COLORS.filter(c => !FAVORITE_RAL.includes(c.code))]
}

// Извлечь RAL-код из имени: RAL 1234 или голый 4-значный код из палитры.
export function extractRal(name: string): string {
  const s = name || ''
  // «RAL7024М», «RAL7024МАТ» — МАТОВЫЙ цвет: буква М приклеена к номеру сразу (без пробела,
  // чтобы «RAL7024 МП» — марка, а не мат). Без этой проверки матовые товары с префиксом RAL
  // считались глянцевыми (7024) и под чипом 7024М не находились вообще.
  const m = s.match(/RAL\s?(\d{4})([МM])?/i)
  if (m) return m[2] && RAL_BY_CODE[m[1] + 'М'] ? m[1] + 'М' : m[1]
  // матовый код (напр. 8017М) — проверяем раньше глянцевого
  const mm = s.match(/(\d{4})\s?[МM](?![0-9])/)
  if (mm && RAL_BY_CODE[mm[1] + 'М']) return mm[1] + 'М'
  const bare = s.match(/(\d{4})/)
  if (bare && RAL_BY_CODE[bare[1]]) return bare[1]
  // «дерево» / «дуб» / «3D» — декоративный цвет (деревянный свотч), без RAL-кода.
  // ВАЖНО: `\b` в JS считает словом только латиницу/цифры, перед кириллицей границы нет —
  // с `\b(дерев…)` «Темное дерево» и «мореный дуб» НЕ находились и считались товаром
  // без цвета, то есть лезли под каждый цветной чип. Границу пишем руками.
  if (/(^|[^a-zа-яё0-9])(дерев|дуб|3d)/i.test(s)) return 'decor'
  return ''
}

// RalDot — чип цвета. Прямоугольный свотч (шире круга, заметнее) с чёткой рамкой.
export function RalDot({ code, size = 16, title }: { code?: string; size?: number; title?: string }) {
  const c = code ? RAL_BY_CODE[code] : null
  if (!c) return null
  const w = Math.round(size * 1.7)
  return <span title={title || c.name} style={{ width: w, height: size, borderRadius: Math.max(3, Math.round(size * 0.28)), display: 'inline-block', flexShrink: 0, background: c.bg || c.hex, boxShadow: 'inset 0 0 0 1.5px rgba(0,0,0,.28)' }} />
}

// Ключ листа со склада материала («7024 матовый», «9003», «3d дуб») → цвет нашей палитры: код («7024М»),
// подпись для экрана и для имени изделия («Изделие 7024М 26 см» — как в каталоге). Декор без RAL — 'decor',
// подпись — название декора со склада.
export function ralOfSheetKey(key: string): { code: string; label: string; name: string } {
  const k = (key || '').trim()
  const m = k.match(/^(\d{4})(\s*(матовый|мат|м))?$/i)
  if (m) {
    const code = m[2] ? m[1] + 'М' : m[1]
    const c = RAL_BY_CODE[code] || RAL_BY_CODE[m[1]]
    return { code: c ? c.code : '', label: code, name: c?.name || '' }
  }
  const decor = /(дуб|дерев|3d)/i.test(k)
  const label = k ? k.charAt(0).toUpperCase() + k.slice(1) : ''
  return { code: decor ? 'decor' : '', label, name: decor ? 'Дерево' : '' }
}
