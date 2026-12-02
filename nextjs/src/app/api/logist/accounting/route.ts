import { NextRequest, NextResponse } from 'next/server'
import { logistAccounting } from '@/services/order.service'
import { resolveTarget } from '@/services/auth.service'
import { sessionFromRequest } from '@/lib/auth'

export const dynamic = 'force-dynamic'

// «К учёту» на доске логиста (только чтение): что проведено за день ?date=YYYY-MM-DD.
export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const day = sp.get('date') || ''
  // all=1 — доска ВСЕХ логистов своей орг для админки («Доска логиста»), только админу.
  if (sp.get('all') === '1') {
    if (!['admin', 'super_admin'].includes(s.role)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 })
    return NextResponse.json(await logistAccounting(sp.get('orgId') || s.orgId, s.id, day, true))
  }
  const t = await resolveTarget(s, sp.get('uid'))
  return NextResponse.json(await logistAccounting(t.orgId, t.id, day))
}
