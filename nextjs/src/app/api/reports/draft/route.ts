import { NextRequest, NextResponse } from 'next/server'
import { getDraft, addRow, deleteRow, updateRow, pastDrafts } from '@/services/report.service'
import { sessionFromRequest } from '@/lib/auth'
import { resolveTarget } from '@/services/auth.service'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const p = new URL(req.url).searchParams
  // Админ, открывший кабинет логиста «от имени» (uid), видит смены ЛОГИСТА, а не свои.
  const t = await resolveTarget(s, p.get('uid'))
  if (p.get('scope') === 'past') return NextResponse.json(await pastDrafts(t))
  return NextResponse.json(await getDraft(t, p.get('date') || undefined))
}

export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const b = await req.json().catch(() => ({}))
  if (b?.op === 'delete' && b.id) { await deleteRow(b.id); await pushSignal(); return NextResponse.json({ ok: true }) }
  if (b?.op === 'update' && b.id) { const r = await updateRow(b.id, b.row || {}); await pushSignal(); return NextResponse.json(r) }
  const row = await addRow(await resolveTarget(s, b?.uid), b?.row || {}, b?.date)
  await pushSignal()
  return NextResponse.json(row, { status: 201 })
}
