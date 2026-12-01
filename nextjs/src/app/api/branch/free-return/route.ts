// «↩ Возврат без чека» (универсальный возврат кассы магазина): товары из каталога → возвратная накладная на
// склад, деньги со счетов. GET — возвраты дня для журнала «Чеки», POST — провести, DELETE ?id= — отменить.
import { NextRequest, NextResponse } from 'next/server'
import { freeReturn, listFreeReturns, cancelFreeReturn } from '@/services/cashier.service'
import { resolveTarget } from '@/services/auth.service'
import { freeReturnSchema } from '@/dto/cashier.dto'
import { sessionFromRequest } from '@/lib/auth'
import { pushSignal } from '@/lib/pusherServer'
import { today } from '@/lib/num'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const t = await resolveTarget(s, sp.get('uid') || undefined)
  const date = sp.get('date') || today()
  return NextResponse.json(await listFreeReturns(t.orgId, date))
}

export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const parsed = freeReturnSchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) return NextResponse.json({ ok: false, error: 'Неверные данные' }, { status: 400 })
  const { uid, ...input } = parsed.data
  const t = await resolveTarget(s, uid)
  const res: any = await freeReturn(t.orgId, input as any, s)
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
  const t = await resolveTarget(s, sp.get('uid') || undefined)
  const res: any = await cancelFreeReturn(t.orgId, id)
  if (res?.ok === false) return NextResponse.json(res, { status: 400 })
  await pushSignal()
  return NextResponse.json(res)
}
