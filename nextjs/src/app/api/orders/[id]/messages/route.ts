import { NextRequest, NextResponse } from 'next/server'
import { listMessages, sendMessage, viewerOf } from '@/services/message.service'
import { sessionFromRequest } from '@/lib/auth'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

// GET — лента чата карточки. Читает только тот, кого карточка касается (message.service.sees).
// ?uid= — админ смотрит кабинет «от имени»: лента отдаётся глазами этого кабинета.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const r = await listMessages(params.id, await viewerOf(s, new URL(req.url).searchParams.get('uid')))
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 403 })
  return NextResponse.json(r.messages)
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const b = await req.json().catch(() => null)
  const r = await sendMessage(params.id, b?.text || '', s)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
  await pushSignal()
  return NextResponse.json(r.message, { status: 201 })
}
