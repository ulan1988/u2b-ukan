'use client'
// Расчёты заказчика — акт сверки из /api/finance/client (слово владельца 12.12.2026: «+ что взял − что дал = что осталось»).
// Сверху формула периода: остаток на начало + взяли − дали = остаток; ниже сам акт по строкам с остатком после каждой.
// + Инкассация из кабинета: клиент выбирает счёт и сумму → приход нам, долг уменьшается.
import { useState, useEffect, useCallback } from 'react'

interface Txn { id: string; date: string; kind: string; label: string; number?: string; amount: number; sign: '+' | '-' }
interface PayAcc { id: string; name: string }
interface ActRow { date: string; title: string; number: string; took: number; gave: number; balance: number }
interface Act { with: string; since: string | null; to: string | null; opening: number; took: number; gave: number; closing: number; rows: ActRow[] }
interface FinData { act?: Act | null; debt: number; weOwe?: number; paid: number; balance: number; accrued?: number; returns?: number; transitAgentDebt?: number; transitAgent?: string; currency: string; transactions: Txn[]; configured: boolean; payAccounts?: PayAcc[] }
const fmtMoney = (n: number, cur = '₸') => `${(n || 0).toLocaleString('ru-RU')} ${cur}`
const m0 = (n: number) => Math.round(Math.abs(Number(n) || 0)).toLocaleString('ru-RU')
const dmy = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '')
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
type Period = 'month' | 'prev' | 'all'
// границы периода по часам устройства: этот месяц (с 1-го числа), прошлый месяц целиком, всё время
const rangeOf = (p: Period) => {
  const now = new Date()
  if (p === 'month') return { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: '' }
  if (p === 'prev') return { from: ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: ymd(new Date(now.getFullYear(), now.getMonth(), 0)) }
  return { from: '', to: '' }
}
const ACT_CSS = `
.fv-eq{background:#fff;border-radius:14px;box-shadow:0 0 0 1px #e6e2dc;padding:6px 16px;margin-bottom:14px}
.fv-eq .l{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #f1efec;font-size:15px}
.fv-eq .l:last-child{border-bottom:none}
.fv-eq .l b{font-size:19px;font-variant-numeric:tabular-nums;white-space:nowrap}
.fv-eq .l.res{font-weight:800;font-size:16px}
.fv-eq .l.res b{font-size:24px}
.fv-eq .lb{display:flex;align-items:baseline;min-width:0}
.fv-eq .sg{flex:0 0 24px;font-weight:800;font-size:18px}
.fv-eq .lb small{display:block;color:#837c72;font-size:12.5px;font-weight:400}
.fv-act{background:#fff;border-radius:14px;box-shadow:0 0 0 1px #e6e2dc;overflow:hidden}
.fv-act .r{display:grid;grid-template-columns:92px 1fr 130px 130px 140px;gap:10px;align-items:baseline;padding:9px 14px;border-bottom:1px solid #f1efec;font-size:14px}
.fv-act .r:last-child{border-bottom:none}
.fv-act .r.h{background:#f7f5f2;font-size:12px;font-weight:700;color:#5f5952;position:sticky;top:0}
.fv-act .r.f{background:#f7f5f2;font-weight:800}
.fv-act .n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.fv-act .d{color:#5f5952;font-size:13px}
.fv-act .t{overflow-wrap:anywhere}
.fv-act .t small{color:#837c72;font-family:'JetBrains Mono',monospace;font-size:12px}
@media (max-width:640px){
  .fv-act .r{grid-template-columns:1fr 1fr 1fr;gap:2px 8px;padding:9px 12px}
  .fv-act .r .d{grid-column:1 / 2;grid-row:1}
  .fv-act .r .t{grid-column:2 / -1;grid-row:1;text-align:right}
  .fv-act .r.h .d,.fv-act .r.h .t{display:none}
  .fv-act .r .n{grid-row:2}
  .fv-act .r.h .n{grid-row:1}
}`

export default function FinanceView({ uid }: { uid?: string }) {
  const [data, setData] = useState<FinData | null>(null)
  const [loading, setLoading] = useState(true)
  const [payOpen, setPayOpen] = useState(false)
  const [payAcc, setPayAcc] = useState('')
  const [payAmt, setPayAmt] = useState('')
  const [sending, setSending] = useState(false)
  const [msg, setMsg] = useState('')

  const [period, setPeriod] = useState<Period>('month')
  const load = useCallback(() => {
    let alive = true
    const r = rangeOf(period)
    const qs = [uid ? `uid=${uid}` : '', r.from ? `from=${r.from}` : '', r.to ? `to=${r.to}` : ''].filter(Boolean).join('&')
    fetch(`/api/finance/client${qs ? '?' + qs : ''}`).then(r => r.ok ? r.json() : null).then(d => { if (alive) setData(d) }).catch(() => {}).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [uid, period])
  useEffect(() => load(), [load])

  const payAccounts = data?.payAccounts || []
  const openPay = () => { setPayAcc(payAccounts[0]?.id || ''); setPayAmt(''); setMsg(''); setPayOpen(true) }
  const doPay = async () => {
    const amount = Number(String(payAmt).replace(/\s/g, '').replace(',', '.'))
    if (!payAcc) { setMsg('Выберите счёт'); return }
    if (!(amount > 0)) { setMsg('Введите сумму'); return }
    setSending(true); setMsg('')
    try {
      const r = await fetch(`/api/finance/client/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uid, accountId: payAcc, amount }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setMsg(j.error || 'Ошибка'); setSending(false); return }
      setPayOpen(false); setSending(false); setLoading(true); load()
    } catch { setMsg('Ошибка сети'); setSending(false) }
  }

  const cur = data?.currency || '₸'
  const act = data?.act || null
  const closing = act?.closing || 0
  // остаток: плюс — заказчик должен, минус — должны ему
  const resLabel = closing > 0.5 ? 'вы должны' : closing < -0.5 ? 'вам должны' : 'расчёт закрыт'
  const resColor = closing > 0.5 ? '#c1121c' : '#2e8a5e'
  const bal = (n: number) => (n < -0.5 ? '−' : '') + m0(n)
  const chip = (p: Period, label: string) => (
    <button key={p} onClick={() => { if (p !== period) { setLoading(true); setPeriod(p) } }} style={{ border: 'none', borderRadius: 8, padding: '8px 12px', fontSize: 13.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: period === p ? '#26231f' : '#ece9e4', color: period === p ? '#fff' : '#5f5952' }}>{label}</button>
  )
  return (
    <div className="anim-fade">
      <style>{ACT_CSS}</style>
      <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 4 }}>💰 Расчёты{act?.with ? ` с «${act.with}»` : ''}</div>
      <div style={{ color: '#5f5952', fontSize: 14, marginBottom: 12 }}>Сколько взяли, сколько дали и сколько осталось. Данные ведёт менеджер.</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {chip('month', 'Этот месяц')}{chip('prev', 'Прошлый месяц')}{chip('all', 'Всё время')}
      </div>
      {loading ? <div style={{ textAlign: 'center', padding: 40, color: '#5f5952' }}>Загрузка...</div> : !act ? (
        <div style={{ background: '#fdf8e1', border: '1.5px solid #f0d98a', borderRadius: 12, padding: '14px 16px', fontSize: 14, color: '#8a6f00' }}>⏳ Кабинет ещё не привязан к вашей карточке у менеджера — после привязки здесь появятся акт сверки и остаток.</div>
      ) : (
        <>
          <div className="fv-eq">
            <div className="l"><span className="lb"><span className="sg" /><span>Остаток на начало{act.since ? <small>на {dmy(act.since)}</small> : null}</span></span><b>{bal(act.opening)} {cur}</b></div>
            <div className="l"><span className="lb"><span className="sg" style={{ color: '#c1121c' }}>＋</span><span>Взяли<small>товар и деньги</small></span></span><b style={{ color: '#c1121c' }}>{m0(act.took)} {cur}</b></div>
            <div className="l"><span className="lb"><span className="sg" style={{ color: '#2e8a5e' }}>−</span><span>Дали<small>оплата, возврат, товар</small></span></span><b style={{ color: '#2e8a5e' }}>{m0(act.gave)} {cur}</b></div>
            <div className="l res" style={{ color: resColor }}><span className="lb"><span className="sg">=</span><span>Остаток<small style={{ color: resColor, fontWeight: 700 }}>{resLabel}{act.to ? ` · на ${dmy(act.to)}` : ''}</small></span></span><b>{m0(closing)} {cur}</b></div>
          </div>
          {payAccounts.length > 0 && (
            <button onClick={openPay} style={{ width: '100%', background: '#1f7a4d', color: '#fff', border: 'none', borderRadius: 12, padding: '14px 16px', fontSize: 16, fontWeight: 700, marginBottom: 14, cursor: 'pointer' }}>
              🏦 Отправить оплату
            </button>
          )}
          {(data?.transitAgentDebt || 0) > 0 && <div style={{ background: '#fff4ea', border: '1.5px solid #f3c8a0', borderRadius: 12, padding: '10px 14px', marginBottom: 14, fontSize: 14, color: '#c2570f' }}>Долг {data?.transitAgent || 'сквозного агента'}: <b>{fmtMoney(data?.transitAgentDebt || 0, cur)}</b> — в акт не входит.</div>}
          <div style={{ fontSize: 13, fontWeight: 700, color: '#5f5952', letterSpacing: '.04em', marginBottom: 8 }}>АКТ СВЕРКИ · {act.rows.length} стр.</div>
          <div className="fv-act">
            <div className="r h"><span className="d">Дата</span><span className="t">Документ</span><span className="n">＋ Взяли</span><span className="n">− Дали</span><span className="n">= Остаток</span></div>
            {act.rows.length === 0 && <div style={{ padding: '18px 14px', textAlign: 'center', color: '#5f5952', fontSize: 14, borderBottom: '1px solid #f1efec' }}>За этот период движений нет</div>}
            {/* последнее — первым (слово владельца 12.12.2026): сверху свежая строка с текущим остатком, внизу остаток на начало */}
            {[...act.rows].reverse().map((r, i) => (
              <div className="r" key={i}>
                <span className="d">{dmy(r.date)}</span>
                <span className="t">{r.title}{r.number ? <small> · {r.number}</small> : null}</span>
                <span className="n" style={{ color: '#c1121c', fontWeight: 600 }}>{r.took > 0 ? '＋' + m0(r.took) : r.gave > 0 ? '' : '0'}</span>
                <span className="n" style={{ color: '#2e8a5e', fontWeight: 600 }}>{r.gave > 0 ? '−' + m0(r.gave) : ''}</span>
                <span className="n" style={{ fontWeight: 700 }}>{bal(r.balance)}</span>
              </div>
            ))}
            <div className="r"><span className="d">{dmy(act.since)}</span><span className="t">Остаток на начало</span><span className="n" /><span className="n" /><span className="n" style={{ fontWeight: 700 }}>{bal(act.opening)}</span></div>
            <div className="r f"><span className="d" /><span className="t">Итого</span><span className="n" style={{ color: '#c1121c' }}>＋{m0(act.took)}</span><span className="n" style={{ color: '#2e8a5e' }}>−{m0(act.gave)}</span><span className="n" style={{ color: resColor }}>{bal(closing)}</span></div>
          </div>
        </>
      )}

      {payOpen && (
        <div onClick={() => !sending && setPayOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 99999, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', width: '100%', maxWidth: 480, borderRadius: '18px 18px 0 0', padding: '18px 18px 24px', boxShadow: '0 -8px 30px rgba(0,0,0,.2)' }}>
            <div style={{ width: 40, height: 4, background: '#d8d3cc', borderRadius: 2, margin: '0 auto 14px' }} />
            <div style={{ fontWeight: 800, fontSize: 18, marginBottom: 4 }}>🏦 Отправить оплату</div>
            <div style={{ color: '#5f5952', fontSize: 13, marginBottom: 14 }}>Выберите счёт и введите сумму — оплата поступит нам, ваш долг уменьшится.</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#5f5952', marginBottom: 8 }}>СЧЁТ</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
              {payAccounts.map(a => (
                <button key={a.id} onClick={() => setPayAcc(a.id)} style={{ textAlign: 'left', padding: '13px 16px', borderRadius: 12, border: `2px solid ${payAcc === a.id ? '#1f7a4d' : '#e6e2dc'}`, background: payAcc === a.id ? '#f0f8f2' : '#fff', fontSize: 15, fontWeight: 600, cursor: 'pointer' }}>
                  {payAcc === a.id ? '✅ ' : ''}{a.name}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#5f5952', marginBottom: 8 }}>СУММА, {cur}</div>
            <input value={payAmt} onChange={e => setPayAmt(e.target.value)} inputMode="decimal" placeholder="0" autoFocus
              style={{ width: '100%', boxSizing: 'border-box', padding: '14px 16px', fontSize: 22, fontWeight: 800, textAlign: 'center', borderRadius: 12, border: '2px solid #e6e2dc', marginBottom: 14 }} />
            {msg && <div style={{ color: '#c1121c', fontSize: 14, textAlign: 'center', marginBottom: 12 }}>{msg}</div>}
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setPayOpen(false)} disabled={sending} style={{ flex: 1, padding: '14px', borderRadius: 12, border: '1.5px solid #d8d3cc', background: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>Отмена</button>
              <button onClick={doPay} disabled={sending} style={{ flex: 2, padding: '14px', borderRadius: 12, border: 'none', background: '#1f7a4d', color: '#fff', fontSize: 16, fontWeight: 800, cursor: 'pointer', opacity: sending ? .6 : 1 }}>{sending ? 'Отправка…' : '💸 Отправить'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
