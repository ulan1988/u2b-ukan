import { NextRequest, NextResponse } from 'next/server'
import { ruleError } from '@/lib/izdelieRule'
import { createOrderSchema } from '@/dto/order.dto'
import { createOrder, listForClient } from '@/services/order.service'
import { resolveTarget } from '@/services/auth.service'
import { sessionFromRequest } from '@/lib/auth'
import { pushSignal } from '@/lib/pusherServer'
import * as refsRepo from '@/repositories/refs.repo'
import { contragentByOrgRef } from '@/repositories/document.repo'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const t = await resolveTarget(s, new URL(req.url).searchParams.get('uid'))
  return NextResponse.json(await listForClient(t.orgId, t.id, t.contragentId, t.name))
}

export async function POST(req: NextRequest) {
  const s = await sessionFromRequest(req)
  if (!s) return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  // Кабинет: заявка всегда от имени клиента, продажа, во Входящие.
  // uid — админ создаёт «от имени» кабинета (resolveTarget), иначе сам пользователь.
  // Точная связка: если кабинет привязан к контрагенту — заявка идёт на него (contactId).
  // Заказ мастера производства обязан иметь заказчика (запрет карточки без имени заказчика).
  if (body?.prodOrder && !body?.contactId) return NextResponse.json({ error: 'Выберите заказчика' }, { status: 400 })
  const t = await resolveTarget(s, new URL(req.url).searchParams.get('uid'))
  // Форма заказа кабинета: выбор КУДА заказ (снимает нагрузку с головного/Берика):
  //  • target='head' (Берик, по умолчанию) — заявка ГОЛОВНОМУ (он собирает автозакуп, как было);
  //  • target='producer' (Листогиб) — ПРЯМО к Нипе как заказ на производство (минуя головного),
  //    попадает на стол мастера листогиба. Заказ мастера (prodOrder) остаётся у филиала (свой цикл).
  let targetOrg = t.orgId
  let contactId = body.contactId || t.contragentId || undefined
  let prodOrder = !!body?.prodOrder
  if (!body?.prodOrder) {
    const orgs = await refsRepo.listOrganizations() as any[]
    if (body?.target === 'producer') {
      const nipa = orgs.find(o => o.kind === 'producer_seller' && !o.archived)
      if (nipa) {
        targetOrg = nipa.id; prodOrder = true
        // ЗАКАЗЧИК НЕ ВЫБРАН — ЗАКАЗЧИК САМ КАБИНЕТ (слово владельца 09.12.2026: «это же кабинет магазина Кристалл, он же тут заказчик»).
        // У кабинета без своего контрагента (касса магазина) берём мост головного на его орг — тот же, что у кнопки «Берику».
        // Раньше «Листогибу» из кассы магазина отвечало «Выберите заказчика», хотя поле подписано «необязательно».
        let own: string | undefined = t.contragentId || undefined
        if (!body.contactId && !own) {
          const hq = orgs.find(o => o.kind === 'hq')
          if (hq && hq.id !== t.orgId) { const [bridge] = await contragentByOrgRef(hq.id, t.orgId); own = bridge?.id || undefined }
        }
        contactId = body.contactId || own || undefined
      }
    } else {
      const hq = orgs.find(o => o.kind === 'hq')
      if (hq && hq.id !== t.orgId) {
        targetOrg = hq.id
        // Заказчик в книге головного = мост-контрагент на орг кабинета (ГО знает, кто заказал).
        const [bridge] = await contragentByOrgRef(hq.id, t.orgId)
        contactId = body.contactId || bridge?.id || undefined
      }
    }
  }
  if (prodOrder && !contactId) return NextResponse.json({ error: 'Выберите заказчика' }, { status: 400 })
  const parsed = createOrderSchema.safeParse({ ...body, orgId: targetOrg, kind: 'sale', source: 'cabinet', fromId: t.id, fromName: t.name, contactId, prodOrder })
  if (!parsed.success) return NextResponse.json({ error: ruleError(parsed.error) || 'Проверьте позиции' }, { status: 400 })
  const res = await createOrder(parsed.data, s)
  await pushSignal()
  return NextResponse.json(res, { status: 201 })
}
