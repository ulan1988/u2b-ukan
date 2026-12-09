// ДЕЛЁЖ МАГАЗИНА С ГОЛОВНЫМ ПО ДНЮ (слово владельца 09.12.2026: «проценты 60/40 теперь 80/20:
// 80 — головной Адал Строй 2, 20% получает магазин… ты пока проценты поменяй на этот месяц»).
// Обычный делёж прочего дохода и наценки — 60% головному / 40% магазину. На отдельный период владелец
// называет другой — он живёт здесь, одной строкой, и действует по ДАТЕ операции (задний день считается
// по своему месяцу). Серверный расчёт (cashier.otherIncome, shift.cashReport) и подписи экранов берут
// долю только отсюда — число в тексте экрана не пишем.
const PERIODS: { from: string; to: string; hq: number }[] = [
  { from: '2026-12-01', to: '2026-12-31', hq: 0.8 },   // декабрь 2026: 80/20
]
export const SHOP_HQ_DEFAULT = 0.6

// Сегодня по Астане (UTC+5) — как lib/num.today(); экран без выбранной рабочей даты проводит сегодняшним днём.
function astanaToday(): string { return new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10) }

// Доля головного (0..1) на день YYYY-MM-DD; без дня — на сегодня.
export function shopHqShare(day?: string | null): number {
  const d = String(day || '').slice(0, 10) || astanaToday()
  const p = PERIODS.find(x => d >= x.from && d <= x.to)
  return p ? p.hq : SHOP_HQ_DEFAULT
}
// Проценты целыми: { hq: 80, shop: 20 }.
export function shopSplitPct(day?: string | null): { hq: number; shop: number } {
  const hq = Math.round(shopHqShare(day) * 100)
  return { hq, shop: 100 - hq }
}
// Подпись делёжа: «80/20».
export function shopSplitLabel(day?: string | null): string {
  const p = shopSplitPct(day)
  return p.hq + '/' + p.shop
}
