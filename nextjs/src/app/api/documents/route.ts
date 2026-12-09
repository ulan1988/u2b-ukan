import { NextRequest, NextResponse } from 'next/server'
import { izdelieLinesError } from '@/services/document.service'
import { createPurchaseSchema } from '@/dto/document.dto'
import { createPurchase, listPurchases } from '@/services/document.service'
import { pushSignal } from '@/lib/pusherServer'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const orgId = new URL(req.url).searchParams.get('orgId')
  if (!orgId) return NextResponse.json({ error: 'orgId обязателен' }, { status: 400 })
  return NextResponse.json(await listPurchases(orgId))
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null)
  const parsed = createPurchaseSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Проверьте поля', issues: parsed.error.flatten() }, { status: 400 })
  }
  const izdBad = await izdelieLinesError(parsed.data.lines)   // изделие — только с цветом и см
  if (izdBad) return NextResponse.json({ error: izdBad }, { status: 400 })
  const created = await createPurchase(parsed.data)
  await pushSignal()
  return NextResponse.json(created, { status: 201 })
}
