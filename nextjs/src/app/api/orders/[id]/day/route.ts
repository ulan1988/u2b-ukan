import { NextRequest, NextResponse } from 'next/server'
import { moveCardDay } from '@/services/cardDay.service'
import { moveDaySchema } from '@/dto/order.dto'
import { sessionFromRequest } from '@/lib/auth'
import { orgById } from '@/repositories/refs.repo'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

// 📅 День проведённой карточки (доска логиста в админке): { date, dry? }. Переносит накладные карточки с их цепочкой,
// приходные её закупа и строки смены логиста в выбранный день. Только сотрудник головного (кабинеты филиалов тоже admin).
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  if (!['admin', 'super_admin'].includes(s.role)) return NextResponse.json({ error: 'Нет прав' }, { status: 403 })
  const mine: any = s.orgId ? await orgById(s.orgId) : null
  if (s.role !== 'super_admin' && mine?.kind !== 'hq') return NextResponse.json({ error: 'День карточки меняет головной' }, { status: 403 })
  const p = moveDaySchema.safeParse(await req.json().catch(() => null))
  if (!p.success) return NextResponse.json({ error: p.error.issues[0]?.message || 'Выберите день' }, { status: 400 })
  const res: any = await moveCardDay(decodeURIComponent(params.id), p.data.date, s, !!p.data.dry)
  if (res?.ok === false) return NextResponse.json(res, { status: 400 })
  if (!p.data.dry) await pushSignal()
  return NextResponse.json(res)
}
