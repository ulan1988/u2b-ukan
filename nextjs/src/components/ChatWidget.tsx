'use client'
import { useState, useCallback, useEffect, memo } from 'react'
import { useLiveData } from '@/lib/live'
import { chatThreads } from '@/lib/api/orders'
import CardChat from './CardChat'

const PRIMARY = '#d4613a'
const DARK = '#211f1c'

interface Thread { cardId: string; from: string; to: string; count: number; lastText: string; lastAuthor: string; lastRole: string; lastAt: string | null }

function fmtWhen(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso), now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0')
  if (sameDay) return `${hh}:${mm}`
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${hh}:${mm}`
}
const seenKey = (cardId: string) => `chat-seen-${cardId}`
// «Новое» = последнее сообщение позже, чем этот чат открывали на этом устройстве. Чат, который здесь ещё
// ни разу не открывали, считается новым только пока он свежий (2 суток) — иначе на новом телефоне
// счётчик показывал бы всю старую переписку разом.
const FRESH_MS = 2 * 24 * 3600 * 1000
function threadIsNew(t: { cardId: string; lastAt: string | null }): boolean {
  if (!t.lastAt) return false
  const at = new Date(t.lastAt).getTime()
  let seen: string | null = null
  try { seen = localStorage.getItem(seenKey(t.cardId)) } catch {}
  return seen ? at > new Date(seen).getTime() : Date.now() - at < FRESH_MS
}

// В списке — только чаты карточек, которые касаются этого человека: он заказчик, поставщик, сам писал,
// либо это головной/логист (правило 02.12.2026, решает сервер — message.service.sees).
// Плавающий чат-виджет: пузырь в правом нижнем углу + список чатов по заказам,
// «новые» = позже моего lastSeen (localStorage). orgId — скоуп по организации/филиалу.
// placement: 'bottom' — плавающая кнопка снизу (по умолчанию); 'top' — плавающая сверху справа (не закрывает контент);
// 'inline' — обычная маленькая кнопка внутри шапки страницы (рядом с другими кнопками).
// size / quiet — для тесных шапок (доска логиста, вкладка «Заказ» кассы): маленькая неяркая кнопка, чтобы не мешала;
// красный счётчик новых сообщений на ней остаётся.
function ChatWidget({ myId, orgId, bottomOffset = 24, placement = 'bottom', topOffset = 10, size = 40, quiet = false }: { myId: string; orgId?: string; bottomOffset?: number; placement?: 'bottom' | 'top' | 'inline'; topOffset?: number; size?: number; quiet?: boolean }) {
  const [threads, setThreads] = useState<Thread[]>([])
  const [open, setOpen] = useState(false)
  const [activeCard, setActiveCard] = useState<string | null>(null)
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const load = useCallback(async () => {
    try { const d = await chatThreads(orgId, myId) as Thread[]; setThreads(Array.isArray(d) ? d : []) } catch {}
  }, [orgId, myId])
  useLiveData(load, [orgId, myId])

  function isNew(t: Thread): boolean {
    return mounted && threadIsNew(t)
  }
  const newCount = threads.filter(isNew).length
  function openThread(cardId: string) { try { localStorage.setItem(seenKey(cardId), new Date().toISOString()) } catch {} setActiveCard(cardId) }
  const active = threads.find(t => t.cardId === activeCard)

  return (
    <>
      {!open && (
        <button onClick={() => { setOpen(true); load() }} aria-label="Чаты"
          style={placement === 'inline'
            ? { position: 'relative', flexShrink: 0, width: size, height: size, borderRadius: '50%', border: quiet ? '1.5px solid rgba(128,128,128,.35)' : 'none', background: quiet ? 'rgba(255,255,255,.16)' : PRIMARY, color: '#fff', fontSize: Math.round(size * 0.47), cursor: 'pointer', boxShadow: quiet ? 'none' : '0 2px 8px rgba(0,0,0,.22)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }
            : placement === 'top'
              ? { position: 'fixed', right: 12, top: topOffset, zIndex: 8000, width: 42, height: 42, borderRadius: '50%', border: 'none', background: PRIMARY, color: '#fff', fontSize: 20, cursor: 'pointer', boxShadow: '0 4px 14px rgba(0,0,0,.28)', display: 'flex', alignItems: 'center', justifyContent: 'center' }
              : { position: 'fixed', right: 18, bottom: bottomOffset, zIndex: 8000, width: 56, height: 56, borderRadius: '50%', border: 'none', background: PRIMARY, color: '#fff', fontSize: 24, cursor: 'pointer', boxShadow: '0 6px 20px rgba(0,0,0,.28)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          💬
          {mounted && newCount > 0 && (
            <span style={placement === 'inline' && size < 38
              ? { position: 'absolute', top: -6, right: -9, minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8, background: '#b03020', color: '#fff', fontSize: 10.5, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 0 1.5px #fff' }
              : { position: 'absolute', top: -2, right: -2, minWidth: 20, height: 20, padding: '0 5px', borderRadius: 10, background: '#b03020', color: '#fff', fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 0 2px #fff' }}>{newCount}</span>
          )}
        </button>
      )}

      {open && (
        <div style={{ position: 'fixed', right: placement === 'bottom' ? 16 : 12, ...(placement === 'bottom' ? { bottom: bottomOffset } : { top: placement === 'top' ? topOffset + 50 : 64 }), zIndex: 8000, width: 'min(360px, calc(100vw - 24px))', height: placement === 'bottom' ? 'min(72vh, 560px)' : 'min(78vh, 560px)', background: '#fff', borderRadius: 16, boxShadow: '0 12px 40px rgba(0,0,0,.3)', display: 'flex', flexDirection: 'column', overflow: 'hidden', fontFamily: 'inherit' }}>
          <div style={{ background: DARK, color: '#fff', padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
            {active ? <button onClick={() => setActiveCard(null)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: 18, cursor: 'pointer', padding: 0 }}>←</button> : <span style={{ fontSize: 18 }}>💬</span>}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{active ? active.cardId : 'Чаты по заказам'}</div>
              {active && <div style={{ fontSize: 12, color: '#8c857a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{active.from} → {active.to || '—'}</div>}
            </div>
            <button onClick={() => { setOpen(false); setActiveCard(null) }} style={{ background: 'none', border: 'none', color: '#8c857a', fontSize: 20, cursor: 'pointer', padding: 0 }}>✕</button>
          </div>

          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            {active ? (
              <div style={{ flex: 1, padding: '10px 12px', overflow: 'hidden' }}><CardChat cardId={active.cardId} myId={myId} height="100%" /></div>
            ) : (
              <div style={{ flex: 1, overflowY: 'auto' }}>
                {threads.length === 0
                  ? <div style={{ color: '#5f5952', fontSize: 14, textAlign: 'center', padding: 30 }}>Пока нет чатов по заказам</div>
                  : threads.map(t => (
                    <button key={t.cardId} onClick={() => openThread(t.cardId)}
                      style={{ width: '100%', textAlign: 'left', border: 'none', borderBottom: '1px solid #f1efec', background: '#fff', padding: '11px 14px', cursor: 'pointer', display: 'flex', gap: 10, alignItems: 'flex-start', fontFamily: 'inherit' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 2 }}>
                          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 700, fontSize: 13, color: PRIMARY }}>{t.cardId}</span>
                          <span style={{ fontSize: 12, color: '#6b645b' }}>{fmtWhen(t.lastAt)}</span>
                          {isNew(t) && <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#b03020', flexShrink: 0 }} />}
                        </div>
                        <div style={{ fontSize: 13, color: '#26231f', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <span style={{ color: '#5f5952' }}>{t.lastAuthor}:</span> {t.lastText}
                        </div>
                      </div>
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#5f5952', background: '#f1efec', borderRadius: 10, padding: '1px 7px', flexShrink: 0 }}>{t.count}</span>
                    </button>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}

export default memo(ChatWidget)

// Сколько чатов с новыми сообщениями — для метки на вкладке другого экрана (касса магазина: вкладка «Заказ»).
// «Новое» считается так же, как в самой кнопке: последнее сообщение позже, чем чат открывали на этом устройстве.
export function useChatNew(myId: string, orgId?: string) {
  const [n, setN] = useState(0)
  const load = useCallback(async () => {
    try {
      const d = await chatThreads(orgId, myId) as Thread[]
      setN((Array.isArray(d) ? d : []).filter(threadIsNew).length)
    } catch {}
  }, [orgId, myId])
  useLiveData(load, [orgId, myId])
  return n
}
