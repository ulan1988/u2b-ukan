// ДЕНЬГИ ФИЛИАЛОВ НАЧИНАЮТСЯ С НУЛЯ КАЖДЫЙ МЕСЯЦ (правило владельца 01.12.2026).
// У филиалов (Магазин Кристалл, Нипа листогиб) остаток КАЖДОГО счёта считается с 1-го числа месяца:
// всё, что было раньше, сверено и инкассировано головному — даже если инкассации в программе не было.
// У головного всё по-прежнему: начальный остаток счёта + движения с даты отсечения.
// Единое место правила: любой расчёт остатка счёта берёт «с какого дня» и «начальный остаток» ОТСЮДА.
import { sqlClient } from '../lib/db'

const raw = (s: string) => (sqlClient as any).unsafe(s)
export const BRANCH_KINDS = ['seller', 'producer_seller']
export const isBranchKind = (kind?: string | null) => BRANCH_KINDS.includes(String(kind || ''))
/** 1-е число месяца дня asof (YYYY-MM-DD). */
export const monthStart = (asof: string) => String(asof).slice(0, 8) + '01'

/** SQL: день, с которого идут в остаток движения счёта `alias` (cash_accounts), если смотрим на день asof. */
export const cashCut = (alias: string, asof: string): any => sqlClient`greatest(coalesce(${raw(alias)}.opening_as_of, '0001-01-01'::date),
  case when (select ok.kind from organizations ok where ok.id = ${raw(alias)}.org_id) in ('seller', 'producer_seller')
       then date_trunc('month', ${asof}::date)::date else '0001-01-01'::date end)`

/** SQL: начальный остаток счёта `alias`, действующий на день asof (у филиала после месяца переноса — 0). */
export const cashOpen = (alias: string, asof: string): any => sqlClient`(case
  when ${raw(alias)}.opening_as_of is not null and ${raw(alias)}.opening_as_of > ${asof}::date then 0
  when (select ok.kind from organizations ok where ok.id = ${raw(alias)}.org_id) in ('seller', 'producer_seller')
       and date_trunc('month', ${asof}::date)::date > coalesce(${raw(alias)}.opening_as_of, '0001-01-01'::date) then 0
  else ${raw(alias)}.opening_balance end)`

/** То же в коде: с какого дня считать счёт (openingAsOf — его дата отсечения, kind — вид орг). */
export const cutDay = (openingAsOf: string | null | undefined, kind: string | null | undefined, asof: string) => {
  const a = openingAsOf || ''
  const m = isBranchKind(kind) ? monthStart(asof) : ''
  return a > m ? a : m
}
