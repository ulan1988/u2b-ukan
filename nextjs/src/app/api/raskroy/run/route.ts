import { NextRequest, NextResponse } from 'next/server'
import { sessionFromRequest } from '@/lib/auth'
import { raskroyOrg, undo, asWorker } from '@/services/raskroy.service'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

// Отмена раскроя: DELETE ?id= — листы обратно, карточка мастеру и выпуск из остатков снимаются.
export async function DELETE(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const orgId = await raskroyOrg(s)
  const id = req.nextUrl.searchParams.get('id') || ''
  if (!orgId || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Раскрой не найден' }, { status: 400 })
  const wid = req.nextUrl.searchParams.get('worker') || ''
  const who = await asWorker(orgId, /^[0-9a-f-]{36}$/i.test(wid) ? wid : null, s)
  if (!who) return NextResponse.json({ ok: false, error: 'Работник не найден — выберите себя заново' }, { status: 400 })
  const res = await undo(orgId, id, who)
  if (res.ok === false) return NextResponse.json(res, { status: 400 })
  await pushSignal()
  return NextResponse.json(res)
}
