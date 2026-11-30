import { NextRequest, NextResponse } from 'next/server'
import { sessionFromRequest } from '@/lib/auth'
import { pricesOfSupplier, savePrices } from '@/services/supplierPrice.service'

export const dynamic = 'force-dynamic'

// GET ?supplierId= → { productId: цена } — закуп этого поставщика по его товарам.
export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s || !['admin', 'super_admin', 'bookkeeper', 'logist', 'staff'].includes(s.role)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 })
  const supplierId = req.nextUrl.searchParams.get('supplierId')
  if (!supplierId) return NextResponse.json({})
  return NextResponse.json(await pricesOfSupplier(supplierId))
}

// POST { supplierId, items: [{ productId, price }] } — записать цены поставщика (кнопка «Обновить цены поставщика»).
export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s || !['admin', 'super_admin', 'bookkeeper'].includes(s.role)) return NextResponse.json({ error: 'Нет доступа' }, { status: 403 })
  const b = await req.json().catch(() => null)
  if (!b?.supplierId || !Array.isArray(b.items)) return NextResponse.json({ error: 'Нет поставщика или цен' }, { status: 400 })
  return NextResponse.json(await savePrices(String(b.supplierId), b.items))
}
