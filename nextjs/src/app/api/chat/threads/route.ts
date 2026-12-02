import { NextRequest, NextResponse } from 'next/server'
import { threads, viewerOf } from '@/services/message.service'
import { sessionFromRequest } from '@/lib/auth'

export const dynamic = 'force-dynamic'

// GET /api/chat/threads — чаты по карточкам, которые этот человек вправе видеть (сводка для чат-виджета).
// ?orgId= — головному сужает список до выбранной организации; ?uid= — админ смотрит кабинет «от имени».
export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const q = new URL(req.url).searchParams
  return NextResponse.json(await threads(await viewerOf(s, q.get('uid')), q.get('orgId')))
}
