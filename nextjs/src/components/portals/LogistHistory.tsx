'use client'
// 🕘 ИСТОРИЯ — вкладка кабинета логиста (просьба владельца 28.11.2026): путь каждой карточки, которая СЕЙЧАС
// стоит на доске, — когда и кем создана, оформлен закуп, пришёл, доставлено, назад, отложено, проводки накладных.
// Только чтение: данные — журнал карточек (order_history) через GET /api/logist/history. Свежая активность сверху,
// внутри карточки события по порядку (как читать: сверху вниз). Поиск — по словам (lib/search).
import { useMemo, useState } from 'react'
import { logistHistory } from '@/lib/api/orders'
import { matchWords } from '@/lib/search'
import { astanaDM_HM } from '@/lib/num'
import { useLiveData } from '@/lib/live'

type Ev = { at: string; text: string; who: string }
type Card = { code: string; client: string; cols: string[]; kind?: string; events: Ev[]; last: string }

const SHOW = 4   // в свёрнутой карточке — последние N событий

export default function LogistHistory({ uid, adminOrgId }: { uid?: string; adminOrgId?: string }) {
  const [cards, setCards] = useState<Card[]>([])
  const [loading, setLoading] = useState(true)
  const [find, setFind] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>({})

  useLiveData(() => {
    ;(async () => {
      const r = await logistHistory(adminOrgId ? { orgId: adminOrgId } : { uid })
      setCards(r as Card[]); setLoading(false)
    })()
  }, [uid, adminOrgId])

  const shown = useMemo(() => cards.filter(c => !find.trim() ||
    matchWords(find, c.code, c.client, ...c.cols, ...c.events.map(e => e.text + ' ' + e.who))), [cards, find])

  return (
    <div style={{ padding: '12px 12px 40px', maxWidth: 900, margin: '0 auto' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <div style={{ fontWeight: 800, fontSize: 16 }}>🕘 История карточек на доске</div>
        <span style={{ fontSize: 12.5, opacity: .85 }}>{loading ? 'загрузка…' : `${shown.length} карточ.`}</span>
        <input value={find} onChange={e => setFind(e.target.value)} placeholder="поиск: №, заказчик, товар, кто"
          style={{ marginLeft: 'auto', minWidth: 220, flex: '0 1 320px', border: 'none', borderRadius: 8, padding: '8px 11px', fontSize: 14, fontFamily: 'inherit' }} />
      </div>
      {!loading && shown.length === 0 && (
        <div style={{ background: 'var(--surface)', color: 'var(--muted)', borderRadius: 12, padding: 22, textAlign: 'center' }}>
          {cards.length ? 'Ничего не найдено' : 'На доске сейчас нет карточек'}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {shown.map(c => {
          const isOpen = !!open[c.code] || !!find.trim()
          const ev = isOpen ? c.events : c.events.slice(-SHOW)
          const hidden = c.events.length - ev.length
          return (
            <div key={c.code} data-hist-card={c.code} style={{ background: 'var(--surface)', color: 'var(--text)', borderRadius: 12, padding: '10px 12px', boxShadow: '0 1px 0 rgba(9,30,66,.25)' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <span style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--accent)' }}>{c.code}</span>
                <b style={{ fontSize: 14 }}>{c.client}</b>
                {c.cols.map(n => <span key={n} style={{ fontSize: 11.5, background: 'var(--surface2)', color: 'var(--muted)', borderRadius: 6, padding: '2px 7px' }}>{n}</span>)}
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--faint)' }}>{c.last ? astanaDM_HM(c.last) : ''}</span>
              </div>
              {hidden > 0 && (
                <button onClick={() => setOpen(o => ({ ...o, [c.code]: true }))}
                  style={{ border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 12.5, padding: '2px 0 4px', fontFamily: 'inherit' }}>
                  ▴ ещё {hidden} событ. раньше
                </button>
              )}
              <div style={{ borderLeft: '2px solid var(--line)', marginLeft: 4, paddingLeft: 10 }}>
                {ev.map((e, i) => (
                  <div key={i} style={{ display: 'flex', gap: 8, fontSize: 13, padding: '3px 0', alignItems: 'baseline' }}>
                    <span style={{ width: 80, flexShrink: 0, color: 'var(--faint)', fontSize: 12 }}>{astanaDM_HM(e.at)}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>{e.text}</span>
                    {e.who && <span style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}>{e.who}</span>}
                  </div>
                ))}
              </div>
              {isOpen && !find.trim() && c.events.length > SHOW && (
                <button onClick={() => setOpen(o => ({ ...o, [c.code]: false }))}
                  style={{ border: 'none', background: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 12, padding: '4px 0 0', fontFamily: 'inherit' }}>
                  свернуть
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
