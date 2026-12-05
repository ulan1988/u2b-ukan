import { NextRequest, NextResponse } from 'next/server'
import { checkPayments, changeCheckPayments } from '@/services/cashier.service'
import { resolveTarget } from '@/services/auth.service'
import { sessionFromRequest } from '@/lib/auth'
import { checkPaySchema } from '@/dto/cashier.dto'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

// «Изменить оплату» чека (касса магазина).
// GET  ?cardId=&uid= — как приняты деньги по чеку: группы «день + вид» со счетами.
// POST { cardId, groups: [{ key, splits: [{ accountId, amount }] }], uid } — сумма группы прежняя,
//      меняется раскладка по счетам: старые оплаты отменяются, изменённые встают.
export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const cardId = req.nextUrl.searchParams.get('cardId') || ''
  if (!cardId) return NextResponse.json({ error: 'Нужен чек' }, { status: 400 })
  const t = await resolveTarget(s, req.nextUrl.searchParams.get('uid'))
  const res: any = await checkPayments(cardId, t.orgId)
  if (res?.ok === false) return NextResponse.json(res, { status: 400 })
  const { _ids, _first, ...view } = res
  return NextResponse.json(view)
}

export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const p = checkPaySchema.safeParse(await req.json().catch(() => ({})))
  if (!p.success) return NextResponse.json({ error: 'Нужны чек и суммы по счетам' }, { status: 400 })
  const t = await resolveTarget(s, p.data.uid)
  const res: any = await changeCheckPayments(p.data.cardId, p.data.groups, s, t.orgId)
  if (res?.ok === false) return NextResponse.json(res, { status: 400 })
  await pushSignal()
  return NextResponse.json(res)
}
