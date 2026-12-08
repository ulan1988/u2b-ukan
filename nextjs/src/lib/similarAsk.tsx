'use client'
// «ПОХОЖАЯ КАРТОЧКА УЖЕ ЕСТЬ — ВСЁ РАВНО СОЗДАТЬ?» (правило владельца 08.12.2026).
// Перед созданием карточки экран спрашивает сервер, нет ли уже похожей (совпадает 80% позиций и больше),
// и если есть — показывает крупное окно с вопросом. Это предупреждение, а не запрет: «Да» создаёт как обычно.
// Проверка не прошла (нет связи) — создание НЕ блокируем.
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { similarCards } from '@/lib/api/orders'
import { astanaDM_HM } from '@/lib/num'

type Item = { head: string; sub?: string; lines?: string[] }
type AskOpts = { title: string; intro?: string; items: Item[]; question: string; yes: string }

const PHASE: Record<string, string> = { accepted: 'Принял', working: 'В работе', ready: 'Готов к доставке', sent: 'Отправлено', sold: 'Продано' }

function Ask({ o, onDone }: { o: AskOpts; onDone: (v: boolean) => void }) {
  // первые полсекунды «Да» не принимается — это второй тап двойного нажатия по кнопке «Создать»
  const [ready, setReady] = useState(false)
  useEffect(() => { const t = setTimeout(() => setReady(true), 500); return () => clearTimeout(t) }, [])
  return (
    <div onClick={() => onDone(false)} style={{ position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(20,24,30,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 14 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 520, maxHeight: '90vh', overflowY: 'auto', padding: '20px 20px 16px', boxShadow: '0 18px 50px rgba(0,0,0,.35)', fontFamily: 'inherit' }}>
        <div style={{ fontSize: 21, fontWeight: 900, color: '#b45309', lineHeight: 1.25 }}>⚠ {o.title}</div>
        {o.intro && <div style={{ fontSize: 14.5, color: '#374151', marginTop: 8, lineHeight: 1.45 }}>{o.intro}</div>}
        <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
          {o.items.map((it, i) => (
            <div key={i} style={{ border: '1.5px solid #f1d9a8', background: '#fffaf0', borderRadius: 11, padding: '10px 12px' }}>
              <div style={{ fontSize: 16, fontWeight: 800, color: '#111827', overflowWrap: 'anywhere' }}>{it.head}</div>
              {it.sub && <div style={{ fontSize: 13.5, color: '#4b5563', marginTop: 3 }}>{it.sub}</div>}
              {it.lines && it.lines.length > 0 && (
                <div style={{ fontSize: 13.5, color: '#374151', marginTop: 6, lineHeight: 1.5 }}>
                  {it.lines.map((l, k) => <div key={k} style={{ overflowWrap: 'anywhere' }}>• {l}</div>)}
                </div>
              )}
            </div>
          ))}
        </div>
        <div style={{ fontSize: 17, fontWeight: 800, color: '#111827', marginTop: 14 }}>{o.question}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12 }}>
          <button onClick={() => onDone(false)} style={{ border: '1.5px solid #d1d5db', background: '#fff', color: '#111827', borderRadius: 12, padding: '14px 8px', fontSize: 16, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>✕ Нет</button>
          <button onClick={() => { if (ready) onDone(true) }} style={{ border: 'none', background: ready ? '#b45309' : '#d6b58a', color: '#fff', borderRadius: 12, padding: '14px 8px', fontSize: 16, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>✓ {o.yes}</button>
        </div>
      </div>
    </div>
  )
}

function askBig(o: AskOpts): Promise<boolean> {
  return new Promise(resolve => {
    const host = document.createElement('div'); document.body.appendChild(host)
    const root = createRoot(host)
    const done = (v: boolean) => { try { root.unmount() } catch { } host.remove(); resolve(v) }
    root.render(<Ask o={o} onDone={done} />)
  })
}

// Новая карточка (заказ / закуп): true — создавать, false — человек передумал.
export async function confirmSimilar(body: { kind: 'sale' | 'purchase'; positions: { name: string; qty: number }[]; contactId?: string; orgId?: string; uid?: string }): Promise<boolean> {
  try {
    const positions = (body.positions || []).filter(p => p.name && Number(p.qty) > 0)
    if (!positions.length) return true
    const r: any = await similarCards({ ...body, positions })
    const list: any[] = r?.data?.similar || []
    if (!list.length) return true
    return askBig({
      title: list.length > 1 ? 'Похожие карточки уже есть' : 'Похожая карточка уже есть',
      items: list.map(s => ({
        head: `${s.id}${s.who ? ' · ' + s.who : ''}`,
        sub: `создана ${astanaDM_HM(s.createdAt)} · ${PHASE[s.prodPhase] || s.status || (s.posted ? 'проведена' : 'в работе')} · совпадает ${s.same} из ${s.of} поз. (${s.pct}%)`,
      })),
      question: 'Всё равно создать ещё одну?',
      yes: 'Да, создать',
    })
  } catch { return true }
}

// Автозакуп: выбранные позиции заявок уже заказаны у мастера филиала самой заявкой.
export async function confirmProcure(posIds: string[]): Promise<boolean> {
  try {
    const ids = Array.from(new Set((posIds || []).filter(Boolean)))
    if (!ids.length) return true
    const r: any = await similarCards({ posIds: ids })
    const list: any[] = r?.data?.atMaster || []
    if (!list.length) return true
    const n = list.reduce((s, c) => s + (c.items || []).length, 0)
    return askBig({
      title: 'Эти позиции уже заказаны у мастера',
      intro: `${n} из ${ids.length} поз. уже ушли мастеру самой заявкой. Закуп на них станет вторым заказом на тот же товар.`,
      items: list.map(c => ({
        head: `${c.cardId} · ${c.supplier}`,
        sub: `этап мастера: ${PHASE[c.prodPhase] || 'ещё не принял'}`,
        lines: (c.items || []).slice(0, 8).map((x: any) => `${x.name} — ${Number(x.qty)} ${x.unit}`).concat((c.items || []).length > 8 ? [`и ещё ${(c.items || []).length - 8}`] : []),
      })),
      question: 'Всё равно создать закуп?',
      yes: 'Да, создать',
    })
  } catch { return true }
}
