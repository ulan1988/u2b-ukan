import { NextRequest, NextResponse } from 'next/server'
import { logistHistory } from '@/services/order.service'
import { resolveTarget } from '@/services/auth.service'
import { sessionFromRequest } from '@/lib/auth'

export const dynamic = 'force-dynamic'

// 🕘 История карточек, которые сейчас на доске логиста (только чтение). Доступ — как у самой доски.
export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  if (sp.get('all') === '1') {
    if (!['admin', 'super_admin'].includes(s.role)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 })
    return NextResponse.json(await logistHistory(sp.get('orgId') || s.orgId, s.id, true))
  }
  const t = await resolveTarget(s, sp.get('uid'))
  return NextResponse.json(await logistHistory(t.orgId, t.id))
}
