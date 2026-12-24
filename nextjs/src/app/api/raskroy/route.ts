import { NextRequest, NextResponse } from 'next/server'
import { sessionFromRequest } from '@/lib/auth'
import { raskroyOrg, state, launch, asWorker } from '@/services/raskroy.service'
import { raskroyLaunchSchema } from '@/dto/raskroy.dto'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

// Кабинет «Приёмка / Раскрой»: GET — склад листов, отложенные, заказы на раскрой, журнал дня; POST — запуск раскроя.
export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const orgId = await raskroyOrg(s)
  if (!orgId) return NextResponse.json({ error: 'Нет организации-производителя' }, { status: 400 })
  return NextResponse.json(await state(orgId))
}

export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const orgId = await raskroyOrg(s)
  if (!orgId) return NextResponse.json({ error: 'Нет организации-производителя' }, { status: 400 })
  const p = raskroyLaunchSchema.safeParse(await req.json().catch(() => ({})))
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message || 'Проверьте поля' }, { status: 400 })
  const who = await asWorker(orgId, p.data.workerId, s)
  if (!who) return NextResponse.json({ ok: false, error: 'Работник не найден — выберите себя заново' }, { status: 400 })
  const res = await launch(orgId, p.data, who)
  if (res.ok === false) return NextResponse.json(res, { status: 400 })
  await pushSignal()
  return NextResponse.json(res)
}
