// «↩ Возврат без чека» (универсальный возврат кассы магазина): товары из каталога → возвратная накладная на
// склад, деньги со счетов. GET — возвраты дня для журнала «Чеки», POST — провести, DELETE ?id= — отменить.
import { NextRequest, NextResponse } from 'next/server'
import { freeReturn, listFreeReturns, cancelFreeReturn, lastSalePrices } from '@/services/cashier.service'
import { resolveTarget } from '@/services/auth.service'
import { freeReturnSchema } from '@/dto/cashier.dto'
import { ruleError } from '@/lib/izdelieRule'
import { sessionFromRequest } from '@/lib/auth'
import { pushSignal } from '@/lib/pusherServer'
import { today } from '@/lib/num'

export const dynamic = 'force-dynamic'

// Чья книга. Кабинет — своя орг (uid — когда админ открыл кабинет «от имени»). «Касса дня» головного шлёт orgId
// выбранного филиала: чужую орг принимаем только от сотрудника ГОЛОВНОГО (кабинеты филиалов тоже role='admin').
const STAFF = ['admin', 'super_admin', 'bookkeeper']
async function orgOf(s: any, uid?: string | null, orgId?: string | null) {
  if (orgId && orgId !== s.orgId && STAFF.includes(s.role)) {
    const { orgById } = await import('@/repositories/refs.repo')
    const mine = await orgById(s.orgId)
    if (mine?.kind === 'hq') return orgId
  }
  return (await resolveTarget(s, uid || undefined)).orgId
}

export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const org = await orgOf(s, sp.get('uid'), sp.get('orgId'))
  if (sp.get('prices') === '1') return NextResponse.json(await lastSalePrices(org))   // подсказка цены возврата
  const date = sp.get('date') || today()
  return NextResponse.json(await listFreeReturns(org, date, sp.get('all') === '1'))   // all=1 — вместе с возвратами по чеку
}

export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const parsed = freeReturnSchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) return NextResponse.json({ ok: false, error: ruleError(parsed.error) || 'Неверные данные' }, { status: 400 })
  const { uid, orgId, ...input } = parsed.data
  const res: any = await freeReturn(await orgOf(s, uid, orgId), input as any, s)
  if (res?.ok === false) return NextResponse.json(res, { status: 400 })
  await pushSignal()
  return NextResponse.json(res)
}

export async function DELETE(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const id = sp.get('id') || ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ ok: false, error: 'Не указан возврат' }, { status: 400 })
  const res: any = await cancelFreeReturn(await orgOf(s, sp.get('uid'), sp.get('orgId')), id)
  if (res?.ok === false) return NextResponse.json(res, { status: 400 })
  await pushSignal()
  return NextResponse.json(res)
}
