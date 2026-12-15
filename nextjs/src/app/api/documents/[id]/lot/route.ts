import { NextRequest, NextResponse } from 'next/server'
import { sessionFromRequest } from '@/lib/auth'
import { lotInfo, relinkLot } from '@/services/lotRelink.service'
import { relinkLotSchema } from '@/dto/document.dto'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

const STAFF = ['admin', 'super_admin', 'bookkeeper']

// GET — партия приходной: товары, кто их забрал, сколько свободно; ?productId= — кому можно отдать.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const s = await sessionFromRequest(req)
  if (!s || !STAFF.includes(s.role)) return NextResponse.json({ error: 'Нет прав' }, { status: 403 })
  const res = await lotInfo(params.id, req.nextUrl.searchParams.get('productId') || undefined)
  return NextResponse.json(res, { status: res.ok ? 200 : 400 })
}

// POST — перепривязать партию другой расходной. ?dry=1 — только посчитать и назвать домино.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const s = await sessionFromRequest(req)
  if (!s || !STAFF.includes(s.role)) return NextResponse.json({ error: 'Нет прав' }, { status: 403 })
  const p = relinkLotSchema.safeParse(await req.json())
  if (!p.success) return NextResponse.json({ ok: false, error: p.error.issues[0]?.message || 'Неверные данные' }, { status: 400 })
  const dry = req.nextUrl.searchParams.get('dry') === '1'
  const res = await relinkLot(params.id, p.data, s as any, dry)
  if (res.ok && !dry) await pushSignal()
  return NextResponse.json(res, { status: res.ok ? 200 : 400 })
}
