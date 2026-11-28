'use client'
// 📞 ВХОДЯЩИЙ ЗАКАЗ — экран-«звонок» поверх кабинета производителя (правило владельца 28.11.2026).
// Пока в кабинете есть новые (не принятые) карточки, кабинет закрыт этим экраном: звучит мелодия звонка,
// телефон вибрирует. «Принять» открывает карточку, а «✓ Принял» мастер нажимает сам; не принял и закрыл —
// звонок возвращается. Несколько заказов идут по очереди «1 из N». Мелодия — синтез WebAudio (без файла);
// браузер разрешает звук только после касания экрана, поэтому до первого касания стоит подсказка.
import { useEffect, useRef, useState } from 'react'

type Pos = { name1c?: string; oral?: string; qty?: any; unit?: string }

export default function IncomingCall({ order, index, total, client, time, onAccept }: {
  order: { id: string; positions?: Pos[] }; index: number; total: number; client: string; time: string; onAccept: () => void
}) {
  const [muted, setMuted] = useState(true)   // звук ещё не разрешён браузером (нужно касание)
  const ctxRef = useRef<AudioContext | null>(null)

  useEffect(() => {
    let stop = false
    const AC: any = (window as any).AudioContext || (window as any).webkitAudioContext
    const ctx: AudioContext | null = AC ? new AC() : null
    ctxRef.current = ctx
    // Одна «трель» звонка: две ноты 440+480 Гц, 2 раза по 0,4 с.
    const trill = () => {
      if (!ctx || ctx.state !== 'running') return
      const t0 = ctx.currentTime
      for (const [s, e] of [[0, 0.4], [0.6, 1.0]]) {
        const g = ctx.createGain(); g.connect(ctx.destination)
        g.gain.setValueAtTime(0, t0 + s); g.gain.linearRampToValueAtTime(0.18, t0 + s + 0.03)
        g.gain.setValueAtTime(0.18, t0 + e - 0.05); g.gain.linearRampToValueAtTime(0, t0 + e)
        for (const f of [440, 480]) { const o = ctx.createOscillator(); o.frequency.value = f; o.connect(g); o.start(t0 + s); o.stop(t0 + e) }
      }
    }
    const tick = () => {
      if (stop) return
      setMuted(!ctx || ctx.state !== 'running')
      trill()
      try { navigator.vibrate?.([600, 250, 600]) } catch {}
    }
    tick()
    const iv = setInterval(tick, 3000)
    // Разрешить звук по первому касанию где угодно.
    const unlock = () => { ctx?.resume().then(() => { setMuted(false); trill() }).catch(() => {}) }
    window.addEventListener('pointerdown', unlock)
    return () => {
      stop = true; clearInterval(iv); window.removeEventListener('pointerdown', unlock)
      try { navigator.vibrate?.(0) } catch {}
      try { ctx?.close() } catch {}
    }
  }, [])

  const pos = order.positions || []
  return (
    <div data-incoming-call={order.id} style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(20,18,16,.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <style>{`@keyframes callPulse{0%{box-shadow:0 0 0 0 rgba(46,138,94,.55)}70%{box-shadow:0 0 0 22px rgba(46,138,94,0)}100%{box-shadow:0 0 0 0 rgba(46,138,94,0)}}`}</style>
      <div style={{ background: '#fff', borderRadius: 20, width: '100%', maxWidth: 380, padding: '22px 20px 18px', textAlign: 'center', fontFamily: "'Golos Text', system-ui, sans-serif" }}>
        <div style={{ fontSize: 13, color: '#5f5952', fontWeight: 600 }}>Входящий заказ{total > 1 ? ` · ${index} из ${total}` : ''}</div>
        <div style={{ width: 72, height: 72, borderRadius: '50%', background: '#e8f5ee', color: '#2e8a5e', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '14px auto', fontSize: 34, animation: 'callPulse 1.5s infinite' }}>📞</div>
        <div style={{ fontWeight: 800, fontSize: 20, color: '#211f1c' }}>{client}</div>
        <div style={{ fontSize: 13, color: '#837c72', margin: '3px 0 12px' }}><span style={{ fontFamily: 'monospace' }}>{order.id}</span>{time ? ` · ${time}` : ''}</div>
        <div style={{ textAlign: 'left', borderTop: '1px solid #f1efec', paddingTop: 10, fontSize: 14, lineHeight: 1.7, color: '#211f1c', maxHeight: 190, overflowY: 'auto' }}>
          {pos.slice(0, 6).map((p, i) => (
            <div key={i} style={{ display: 'flex', gap: 8 }}>
              <span style={{ flex: 1, minWidth: 0 }}>{p.name1c || p.oral}</span>
              <b style={{ whiteSpace: 'nowrap' }}>{Number(p.qty)} {p.unit || 'шт'}</b>
            </div>
          ))}
          {pos.length > 6 && <div style={{ color: '#837c72' }}>и ещё {pos.length - 6} поз.</div>}
          {pos.length === 0 && <div style={{ color: '#837c72' }}>позиции в карточке</div>}
        </div>
        <button data-call-accept onClick={() => { ctxRef.current?.resume().catch(() => {}); onAccept() }}
          style={{ width: '100%', marginTop: 16, padding: '15px', border: 'none', borderRadius: 14, background: '#2e8a5e', color: '#fff', fontSize: 18, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>
          ✓ Принять
        </button>
        {muted && <div style={{ fontSize: 12, color: '#837c72', marginTop: 10 }}>🔇 коснитесь экрана, чтобы включить звонок</div>}
      </div>
    </div>
  )
}
