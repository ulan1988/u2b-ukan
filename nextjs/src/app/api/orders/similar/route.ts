import { NextRequest, NextResponse } from 'next/server'
import { findSimilar, alreadyAtMaster } from '@/services/similar.service'
import { resolveTarget } from '@/services/auth.service'
import { sessionFromRequest } from '@/lib/auth'
import { similarSchema } from '@/dto/similar.dto'

export const dynamic = 'force-dynamic'

// «Похожая карточка уже есть» — проверка ПЕРЕД созданием (только чтение, ничего не меняет).
// POST { kind, contactId?, positions: [{ name, qty }], orgId?, uid? } → { similar: [...] }
// POST { posIds: [...] }  (автозакуп)                                  → { atMaster: [...] }
export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const p = similarSchema.safeParse(await req.json().catch(() => ({})))
  if (!p.success) return NextResponse.json({ similar: [], atMaster: [] })
  const b = p.data
  const staff = ['admin', 'super_admin', 'bookkeeper', 'logist'].includes(s.role)
  if (b.posIds && b.posIds.length) {
    if (!staff) return NextResponse.json({ atMaster: [] })
    return NextResponse.json({ atMaster: await alreadyAtMaster(b.posIds) })
  }
  if (!b.kind || !b.positions || !b.positions.length) return NextResponse.json({ similar: [] })
  // Кабинет (или админ «от имени» кабинета) сверяет со СВОИМИ заказами; админка — по заказчику / своей орг.
  const t = await resolveTarget(s, b.uid)
  const cabinet = !!b.uid || !staff
  const similar = await findSimilar({
    kind: b.kind, positions: b.positions, contactId: b.contactId || null,
    fromId: cabinet ? t.id : null,
    orgId: cabinet ? t.orgId : (b.orgId || s.orgId),
  })
  return NextResponse.json({ similar })
}
