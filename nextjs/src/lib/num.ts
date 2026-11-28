// Номер документа: раздельные счётчики по типу + дата. ЗП-0001-DDMMYY (закуп),
// ПР-0001-DDMMYY (продажа) и т.д. count передаётся снаружи (по своему типу).
// РАБОЧАЯ (ЗАДНЯЯ) ДАТА: кабинет может оформлять вчерашним днём — тогда и НОМЕР выписывается
// тем днём, иначе карточка с датой 16.11 носила бы номер …171126 и путала журнал.
// ВРЕМЯ — АСТАНА (UTC+5), А НЕ ЧАСЫ СЕРВЕРА (правило 28.11.2026). Сервер может жить в UTC: тогда с 00:00 до 05:00
// по Астане «сегодня» выходило вчерашним днём (номер, дата документа, рабочая дата). Казахстан — единый UTC+5 с 2024 г.,
// считаем сдвигом, а не базой часовых поясов (старая база на сервере даёт для Алматы +6).
export const ASTANA_OFFSET_MS = 5 * 3600 * 1000
const astana = (t: number | Date | string = Date.now()) => new Date(new Date(t as any).getTime() + ASTANA_OFFSET_MS)
const dayOf = (ymd?: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '') || /^(\d{4})-(\d{2})-(\d{2})$/.exec(today()); return new Date(Number(m![1]), Number(m![2]) - 1, Number(m![3])) }

const PREFIX: Record<string, string> = {
  purchase: 'ЗП', sale: 'ПР', production: 'ПРЗ', transfer: 'ПМ', act: 'АКТ', opening: 'НО',
  return_in: 'ВП', return_out: 'ВС',   // возврат от покупателя / поставщику
  // Прямой заказ (админ собрал заявку сразу логисту): живёт закупом ЗКП, пока товар не
  // пришёл на Центр-Склад, после прихода карточка переименовывается в продажу ПРД.
  direct: 'ЗКП', direct_sale: 'ПРД',
}

// Код заказа мастера производства: ЗК-NN-DDMMYY. seq — продолжающийся номер (01, 02…),
// дата — сегодняшняя. Показываем как «ЗК 01 140826».
export function prodOrderNumber(seq: number, ymd?: string): string {
  const d = dayOf(ymd)
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const yy = String(d.getFullYear()).slice(-2)
  return `ЗК-${String(seq).padStart(2, '0')}-${dd}${mm}${yy}`
}

export function docNumber(type: string, count: number, ymd?: string): string {
  const p = PREFIX[type] || 'ДК'
  const d = dayOf(ymd)
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const yy = String(d.getFullYear()).slice(-2)
  // Оригинальная система Улкана: 4-значный номер + дата. До 9999, дальше круг
  // с меткой [1], [2]… — «под-id» карточки: ЗП-0001-290726 [1]. Старые C-… не трогаем.
  const cycle = Math.floor(count / 9999)
  const pos = (count % 9999) + 1
  const seq = String(pos).padStart(4, '0')
  return `${p}-${seq}-${dd}${mm}${yy}${cycle > 0 ? ` [${cycle}]` : ''}`
}

// Транслит кириллицы → адрес личного портала (/rsp/{slug} и т.п.).
const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}
export function slugify(name: string, salt: string): string {
  const base = (name || 'user').toLowerCase().split('').map(c => TRANSLIT[c] ?? c).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'user'
  return `${base}-${salt.slice(0, 4)}`
}

export function today(): string {
  const d = astana()
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

// Метка времени (из БД — UTC) → «ДД.ММ ЧЧ:ММ» по Астане.
export function astanaDM_HM(t: any): string {
  const x = astana(t), p = (v: number) => String(v).padStart(2, '0')
  return p(x.getUTCDate()) + '.' + p(x.getUTCMonth() + 1) + ' ' + p(x.getUTCHours()) + ':' + p(x.getUTCMinutes())
}

// Дата → YYYY-MM-DD (для поля date; из timestamp приёмки логистом).
export function toYMD(d: Date | string): string {
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10)
  const dt = astana(d)   // метка времени из БД — UTC; день берём по Астане
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

// YYYY-MM-DD → ДДММГГ (для номера накладной 01-060826).
export function ddmmyy(ymd: string): string {
  const [y, m, d] = toYMD(ymd).split('-')
  return `${d}${m}${y.slice(-2)}`
}

// Номер приходной: порядковый за день + дата. seq — счётчик за этот день (1,2,…).
export function invoiceNumber(seq: number, ymd: string): string {
  return `${String(seq).padStart(2, '0')}-${ddmmyy(ymd)}`
}
