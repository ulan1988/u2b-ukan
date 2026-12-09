// ОДИН ТОВАР — ОДИН ЦВЕТ (правило владельца 09.12.2026: «хомут 8017 9003 не может быть, 1 товар 2 цвета не может быть»).
// Цвет товара — 4-значный код RAL в названии или алиасе. Размеры кодом не считаем: «120х86х3000», «0,24х6м».
import { RAL_COLORS } from './ral'

const PALETTE = new Set(RAL_COLORS.map(c => c.code.replace(/[^0-9]/g, '')).filter(c => c.length === 4))

/** Коды цветов в тексте: «RAL5021» — всегда, голый «7024» — если он из палитры и не часть размера. */
export function colorCodes(text?: string | null): string[] {
  const s = String(text || '')
  const out: string[] = []
  const re = /(RAL\s?)?(?<![0-9])([0-9]{4})(?![0-9])/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const before = s.slice(Math.max(0, m.index - 1), m.index)
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 1)
    if (!m[1] && (/[хx×*,.]/i.test(before) || /[хx×*]/i.test(after))) continue   // размер, а не цвет
    if ((m[1] || PALETTE.has(m[2])) && !out.includes(m[2])) out.push(m[2])
  }
  return out
}

/** Причина отказа, если в названии и алиасе вместе больше одного цвета; иначе пустая строка. */
export function twoColorsError(name?: string | null, alias?: string | null): string {
  const n = colorCodes(name), a = colorCodes(alias)
  if (n.length > 1) return `В названии два цвета: ${n.join(' и ')}. Один товар — один цвет: заведите отдельный товар на каждый цвет`
  if (a.length > 1) return `В алиасе два цвета: ${a.join(' и ')}. Один товар — один цвет`
  if (n.length === 1 && a.length === 1 && n[0] !== a[0]) return `В названии цвет ${n[0]}, а в алиасе ${a[0]}. У одного товара один цвет — исправьте алиас`
  return ''
}

/** Алиас с цветом товара: в названии цвет есть, а в алиасе его нет — дописываем («Хомут» → «Хомут 9003»). */
export function aliasWithColor(name?: string | null, alias?: string | null): string {
  const a = String(alias || '').trim()
  if (!a) return ''
  const n = colorCodes(name)
  return n.length === 1 && !colorCodes(a).length ? `${a} ${n[0]}` : a
}
