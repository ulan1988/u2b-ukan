'use client'
// «МИНУС ПОЗИЦИЯ» в карточке заказчика (слово владельца 17.12.2026): заказал 14, в карточке 13 — видно, какой позиции
// нет и что с ней: в закупе · в рассмотрении · у логиста · доставлена отдельно · удалена. Данные считает сервер
// (order.service.attachGone), подписи — lib/posGone.
import { GONE_LABEL, type GoneItem, type GoneState } from '@/lib/posGone'

const TONE: Record<GoneState, { bg: string; fg: string }> = {
  buy: { bg: '#fff3d6', fg: '#8a5a00' }, review: { bg: '#efedea', fg: '#4a4640' }, road: { bg: '#e3f0fa', fg: '#1d5f8f' },
  done: { bg: '#e8f5ee', fg: '#1f7a4d' }, deleted: { bg: '#fde8e6', fg: '#b3261e' },
}

// Короткая метка в свёрнутой карточке.
export function GoneChip({ o }: { o: any }) {
  const gone: GoneItem[] = o?.gone || []
  if (!gone.length) return null
  const n = Number(o.goneCount) || 0
  return (
    <span title="Чего нет в карточке против заказанного — откройте карточку"
      style={{ fontSize: 12, fontWeight: 800, background: '#fde8e6', color: '#b3261e', padding: '2px 9px', borderRadius: 20, whiteSpace: 'nowrap' }}>
      {n > 0 ? `−${n} поз.` : 'часть отдельно'}
    </span>
  )
}

export default function GoneNote({ o }: { o: any }) {
  const gone: GoneItem[] = o?.gone || []
  if (!gone.length) return null
  const n = Number(o.goneCount) || 0, here = (o.positions || []).length
  return (
    <div style={{ border: '1.5px solid #f3c9c4', background: '#fffaf9', borderRadius: 10, padding: '10px 12px', marginBottom: 12 }}>
      <div style={{ fontSize: 13.5, fontWeight: 800, color: '#b3261e', marginBottom: 6 }}>
        {n > 0 ? `Заказано ${o.orderedCount} поз. · в этой карточке ${here} · нет ${n}` : 'Часть количества идёт отдельной карточкой'}
      </div>
      {gone.map((g, i) => (
        <div key={i} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: i ? '1px solid #f6e3e0' : 'none' }}>
          <span style={{ flex: '1 1 170px', minWidth: 0, fontSize: 14, fontWeight: 600, color: '#26231f', overflowWrap: 'anywhere' }}>
            {g.name || 'позиция'}{g.qty > 0 && <b style={{ fontWeight: 800 }}> — {g.qty} {g.unit}</b>}{g.part && <span style={{ color: '#7a7368', fontWeight: 600 }}> (часть количества)</span>}
          </span>
          <span style={{ fontSize: 12, fontWeight: 800, background: TONE[g.state].bg, color: TONE[g.state].fg, padding: '2px 9px', borderRadius: 20, whiteSpace: 'nowrap' }}>{GONE_LABEL[g.state]}</span>
          {(g.card || g.by) && <span style={{ fontSize: 12, color: '#7a7368', whiteSpace: 'nowrap' }}>{g.card ? 'карточка ' + g.card : 'убрал: ' + g.by}</span>}
        </div>
      ))}
    </div>
  )
}
