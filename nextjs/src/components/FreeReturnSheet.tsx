'use client'
// «↩ ВОЗВРАТ БЕЗ ЧЕКА» ДЛЯ НИПЫ ЛИСТОГИБ (слово владельца 03.12.2026: «как в магазине Кристалл — сюда, в Кассу дня
// и в кабинет мастера; начинает писать в поиске — выходит товар — делает возврат»). Одно окно на оба места.
// Товар ищется по словам, встаёт строкой (кол-во · цена · сумма), выбираются счета выплаты → «Сделать возврат»:
// возвратная накладная (товар + на склад) и расходы со счетов. Сервер тот же, что у кассы магазина (freeReturn).
// Отличие от магазина: там возврат по СЕБЕСТОИМОСТИ, здесь цена возврата — цена ПРОДАЖИ (последняя цена, по
// которой этот товар продавали, иначе прайс по типу цены покупателя); правится в строке.
import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchRefs } from '@/lib/api/refs'
import { freeReturn, freeReturnsDay, cancelFreeReturn, freeReturnPrices } from '@/lib/api/orders'
import { matchWords } from '@/lib/search'
import { lineAmount, isIzdelie, priceForClient } from '@/lib/lineAmount'
import { cursorHere, cursorSoon, cursorTo } from '@/lib/smartCursor'
import ContragentPicker from '@/components/ContragentPicker'

interface Row { key: string; productId: string; name: string; unit: string; qty: string; widthCm?: number; price: string; auto: boolean }
const num = (v: any) => { const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : 0 }
const r2 = (n: number) => Math.round(n * 100) / 100
const money = (n: any) => Math.round(Number(n) || 0).toLocaleString('ru-RU')
const trim = (n: number) => String(Math.round(n * 1e6) / 1e6)
const ddmm = (d: string) => (d || '').split('-').reverse().join('.')
const cmOf = (name: string) => { const m = /(\d+(?:[.,]\d+)?)\s*см/i.exec(name || ''); return m ? num(m[1]) : 0 }
const newKey = () => { try { return crypto.randomUUID() } catch { return 'fr-' + Date.now() + '-' + Math.random().toString(36).slice(2) } }

export default function FreeReturnSheet({ orgId, uid, adminOrg, date, who, onClose, onDone }: {
  orgId: string
  uid?: string          // кабинет: чей это кабинет (нужно и когда админ открыл его «от имени»)
  adminOrg?: boolean    // «Касса дня» головного: орг передаётся явно
  date: string          // рабочий день — возврат проводится им
  who?: string          // кто оформляет — в комментарий накладной
  onClose: () => void
  onDone?: () => void
}) {
  const api = adminOrg ? { uid: undefined as string | undefined, org: orgId } : { uid, org: undefined as string | undefined }
  const [products, setProducts] = useState<any[]>([])
  const [cags, setCags] = useState<any[]>([])
  const [accounts, setAccounts] = useState<any[]>([])
  const [last, setLast] = useState<Record<string, { price: number; w: number | null }>>({})
  const [ready, setReady] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const [rows, setRows] = useState<Row[]>([])
  const [contactId, setContactId] = useState('')
  const [pay, setPay] = useState<Record<string, string>>({})
  const [payTouched, setPayTouched] = useState(false)
  const [note, setNote] = useState('')
  const [askAt, setAskAt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [day, setDay] = useState<any>({ rows: [], total: 0 })
  const [delAsk, setDelAsk] = useState('')
  const lock = useRef(false)
  const keyRef = useRef(newKey())
  const box = useRef<HTMLDivElement>(null)
  const msgT = useRef<any>(null)
  const say = (t: string) => { setMsg(t); clearTimeout(msgT.current); msgT.current = setTimeout(() => setMsg(''), 4500) }

  const loadDay = () => freeReturnsDay(date, api.uid, api.org).then((d: any) => setDay(d && Array.isArray(d.rows) ? d : { rows: [], total: 0 }))
  useEffect(() => {
    let off = false
    Promise.all([fetchRefs(orgId), freeReturnPrices(api.uid, api.org)]).then(([r, lp]: any[]) => {
      if (off) return
      setProducts((r?.products || []).filter((p: any) => !p.archived))
      setCags((r?.contragents || []).filter((c: any) => !c.archived))
      setAccounts((r?.cashAccounts || []).filter((a: any) => a.orgId === orgId && !a.archived))
      setLast(lp && typeof lp === 'object' && !lp.error ? lp : {})
      setReady(true)
    })
    loadDay()
    return () => { off = true }
  }, [orgId, date]) // eslint-disable-line react-hooks/exhaustive-deps

  const buyer = cags.find(c => c.id === contactId)
  // Цена возврата по умолчанию: последняя цена продажи этого товара, иначе прайс по типу цены покупателя.
  const defOf = (p: any, cag?: any): { price: number; widthCm?: number } => {
    const l = last[p.id]
    if (l && l.price > 0) return { price: l.price, widthCm: l.w && l.w > 0 ? l.w : undefined }
    const w = isIzdelie(p.name) ? cmOf(p.name) : 0
    return { price: priceForClient(p, cag?.priceType), widthCm: w > 0 ? w : undefined }
  }

  const found = useMemo(() => (q.trim() ? products.filter(p => matchWords(q, p.name, p.alias)).slice(0, 10) : []), [q, products])
  useEffect(() => { setHi(0) }, [q])

  function add(p: any) {
    const ex = rows.find(r => r.productId === p.id)
    if (ex) { setQ(''); cursorSoon(`[data-fr="q-${ex.key}"]`, box.current); return }
    const d = defOf(p, buyer)
    const row: Row = { key: newKey(), productId: p.id, name: p.name, unit: p.unit || 'шт', qty: '1', widthCm: d.widthCm, price: d.price > 0 ? trim(d.price) : '', auto: true }
    setRows(rs => [...rs, row]); setQ(''); setAskAt(0)
    cursorSoon(`[data-fr="q-${row.key}"]`, box.current)
  }
  const patch = (key: string, p: Partial<Row>) => { setRows(rs => rs.map(r => (r.key === key ? { ...r, ...p } : r))); setAskAt(0) }
  // сменили покупателя — цены, которые подставила программа, пересчитываются по его типу; вписанные руками не трогаем
  function pickBuyer(c: any) {
    setContactId(c?.id || ''); setAskAt(0)
    setRows(rs => rs.map(r => { if (!r.auto) return r; const p = products.find(x => x.id === r.productId); if (!p) return r; const d = defOf(p, c); return { ...r, price: d.price > 0 ? trim(d.price) : '', widthCm: d.widthCm } }))
  }

  const amt = (r: Row) => lineAmount({ name: r.name, qty: num(r.qty), price: num(r.price), widthCm: r.widthCm })
  const total = r2(rows.reduce((s, r) => s + amt(r), 0))
  // По умолчанию вся сумма — с «Основной кассы» (иначе с первого счёта); тронули суммы — считаем как вписано.
  const defAcc = (accounts.find(a => a.name === 'Основная касса') || accounts[0] || {}).id || ''
  const payOf = (id: string) => (payTouched ? r2(num(pay[id])) : id === defAcc ? total : 0)
  const paid = r2(accounts.reduce((s, a) => s + payOf(a.id), 0))
  const rest = r2(total - paid)
  const setPayOf = (id: string, v: string) => { setPay(p => (payTouched ? { ...p, [id]: v } : { [id]: v })); setPayTouched(true); setAskAt(0) }
  const payAll = (id: string) => { setPay({ [id]: String(total) }); setPayTouched(true); setAskAt(0) }

  function ask() {
    if (!rows.length) { say('⚠ Найдите товар в поиске и добавьте его'); return }
    const noQty = rows.find(r => !(num(r.qty) > 0)); if (noQty) { say(`⚠ ${noQty.name}: впишите количество`); cursorTo(box.current?.querySelector(`[data-fr="q-${noQty.key}"]`)); return }
    const noPrice = rows.find(r => !(num(r.price) > 0)); if (noPrice) { say(`⚠ ${noPrice.name}: впишите цену возврата`); cursorTo(box.current?.querySelector(`[data-fr="p-${noPrice.key}"]`)); return }
    if (rest < -0.5) { say(`⚠ К выплате ${money(paid)} ₸ — больше суммы возврата ${money(total)} ₸`); return }
    if (rest > 0.5 && !contactId) { say(`⚠ ${money(rest)} ₸ без выплаты уйдёт в счёт долга — выберите покупателя`); return }
    setAskAt(Date.now())
  }
  async function confirmIt() {
    if (lock.current || !askAt || Date.now() - askAt < 500) return   // первые полсекунды — второй тап двойного нажатия
    const items = rows.map(r => ({ productId: r.productId, name: r.name, qty: num(r.qty), unit: r.unit || 'шт', price: num(r.price), widthCm: r.widthCm }))
    const splits = accounts.map(a => ({ accountId: a.id as string, amount: payOf(a.id) })).filter(s => s.amount > 0)
    lock.current = true; setBusy(true)
    const r = await freeReturn({ uid: api.uid, orgId: api.org, contactId: contactId || undefined, items, splits, date, seller: who || '', comment: note, clientKey: keyRef.current })
    lock.current = false; setBusy(false)
    if (!r.ok) { say('⚠ ' + (r.error || 'Не удалось провести возврат')); setAskAt(0); return }
    say(r.repeated ? `Этот возврат уже был проведён · ${r.number}` : `✓ Возврат ${r.number}: на склад ${items.length} поз. · ${money(r.returned)} ₸${r.refund ? ` · выдано ${money(r.refund)} ₸` : ''}${r.toDebt > 0.5 ? ` · в счёт долга ${money(r.toDebt)} ₸` : ''}`)
    setRows([]); setPay({}); setPayTouched(false); setNote(''); setContactId(''); setAskAt(0); keyRef.current = newKey()
    loadDay(); onDone?.()
    cursorSoon('[data-fr="search"]', box.current)
  }
  async function cancelIt(d: any) {
    if (lock.current) return
    lock.current = true; setBusy(true)
    const r = await cancelFreeReturn(d.id, api.uid, api.org)
    lock.current = false; setBusy(false); setDelAsk('')
    if (!r.ok) { say('⚠ ' + (r.error || 'Не удалось отменить')); return }
    say(`✓ Возврат ${d.number} отменён — товар снят со склада, деньги вернулись на счёт`); loadDay(); onDone?.()
  }

  const inp: React.CSSProperties = { border: '1.5px solid #cfc9bf', borderRadius: 7, padding: '8px 9px', fontSize: 15, fontFamily: 'inherit', boxSizing: 'border-box', textAlign: 'right', fontWeight: 700, background: '#fff' }
  const lbl: React.CSSProperties = { fontSize: 11, color: '#8a8377', fontWeight: 700, letterSpacing: '.03em' }
  const accNames = accounts.filter(a => payOf(a.id) > 0).map(a => `${a.name} ${money(payOf(a.id))} ₸`).join(' · ')

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(20,18,15,.55)', zIndex: 4000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '12px 10px', overflowY: 'auto' }}>
      <div ref={box} onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, width: '100%', maxWidth: 760, padding: 16, boxShadow: '0 12px 40px rgba(0,0,0,.3)', fontFamily: 'inherit', color: '#211f1c' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 17, fontWeight: 800 }}>↩ Возврат без чека</div>
            <div style={{ fontSize: 12.5, color: '#8a8377' }}>товар встанет на склад, деньги уйдут со счёта · день {ddmm(date)}</div>
          </div>
          <button onClick={onClose} style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 8, padding: '7px 13px', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', color: '#5f5952' }}>✕ Закрыть</button>
        </div>

        {/* поиск товара: начал писать — вышел товар */}
        <input data-fr="search" ref={cursorHere} value={q} onChange={e => setQ(e.target.value)} placeholder={ready ? '🔎 Начните писать название товара…' : 'Загружаю товары…'}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, found.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)) }
            else if (e.key === 'Enter') { e.preventDefault(); if (found[hi]) add(found[hi]) }
            else if (e.key === 'Escape') setQ('')
          }}
          style={{ width: '100%', border: '2px solid #c0532a', borderRadius: 9, padding: '11px 12px', fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box', outline: 'none' }} />
        {q.trim() !== '' && (
          <div style={{ border: '1px solid #e6e2dc', borderRadius: 9, marginTop: 4, overflow: 'hidden' }}>
            {found.length === 0
              ? <div style={{ padding: '10px 12px', fontSize: 13.5, color: '#8a8377' }}>{ready ? 'Такого товара нет в номенклатуре' : 'Загружаю…'}</div>
              : found.map((p, i) => { const d = defOf(p, buyer); return (
                <div key={p.id} onClick={() => add(p)} onMouseEnter={() => setHi(i)} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '9px 12px', cursor: 'pointer', background: i === hi ? '#fdf1ea' : '#fff', borderTop: i ? '1px solid #f0ece6' : 'none' }}>
                  <span style={{ flex: 1, fontSize: 14.5, fontWeight: 600, overflowWrap: 'anywhere' }}>{p.name}</span>
                  <span style={{ fontSize: 12.5, color: '#8a8377', whiteSpace: 'nowrap' }}>{d.price > 0 ? `${money(d.price)} ₸${d.widthCm ? '/см' : ''}` : 'цены нет'}</span>
                </div>
              ) })}
          </div>
        )}

        {/* строки возврата */}
        {rows.length > 0 && (
          <div style={{ marginTop: 12, border: '1px solid #e6e2dc', borderRadius: 10 }}>
            {rows.map((r, i) => (
              <div key={r.key} style={{ padding: '9px 10px', borderTop: i ? '1px solid #f0ece6' : 'none' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <div style={{ flex: 1, fontSize: 14.5, fontWeight: 700, overflowWrap: 'anywhere' }}>{r.name}</div>
                  <button onClick={() => { setRows(rs => rs.filter(x => x.key !== r.key)); setAskAt(0) }} title="Убрать строку" style={{ border: 'none', background: 'transparent', color: '#b03020', cursor: 'pointer', fontSize: 17, padding: '0 4px', fontFamily: 'inherit' }}>✕</button>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginTop: 6, flexWrap: 'wrap' }}>
                  <label style={{ display: 'block' }}><div style={lbl}>КОЛ-ВО, {r.unit}</div>
                    <input data-fr={`q-${r.key}`} value={r.qty} inputMode="decimal" onFocus={e => e.target.select()} onChange={e => patch(r.key, { qty: e.target.value })}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); cursorTo(box.current?.querySelector(`[data-fr="p-${r.key}"]`)) } }} style={{ ...inp, width: 92 }} /></label>
                  {r.widthCm ? <div style={{ fontSize: 13, color: '#5f5952', paddingBottom: 9 }}>× {trim(r.widthCm)} см</div> : null}
                  <label style={{ display: 'block' }}><div style={lbl}>ЦЕНА ВОЗВРАТА{r.widthCm ? ', ЗА СМ' : ''}</div>
                    <input data-fr={`p-${r.key}`} value={r.price} inputMode="decimal" placeholder="впишите" onFocus={e => e.target.select()} onChange={e => patch(r.key, { price: e.target.value, auto: false })}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); cursorTo(box.current?.querySelector('[data-fr="search"]')) } }} style={{ ...inp, width: 112, borderColor: num(r.price) > 0 ? '#cfc9bf' : '#d4613a' }} /></label>
                  <div style={{ marginLeft: 'auto', textAlign: 'right', paddingBottom: 6 }}><div style={lbl}>СУММА</div><div style={{ fontSize: 16, fontWeight: 800 }}>{money(amt(r))} ₸</div></div>
                </div>
              </div>
            ))}
          </div>
        )}

        {rows.length > 0 && <>
          <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ ...lbl, width: 88 }}>ПОКУПАТЕЛЬ</span>
            <div style={{ flex: 1, minWidth: 200, maxWidth: 360 }}><ContragentPicker contragents={cags} value={contactId} onPick={pickBuyer} placeholder="— розничный покупатель —" /></div>
            {contactId && <button onClick={() => pickBuyer(null)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 7, padding: '6px 10px', cursor: 'pointer', fontSize: 12.5, fontFamily: 'inherit', color: '#5f5952' }}>убрать</button>}
          </div>

          <div style={{ marginTop: 12, ...lbl }}>С КАКОГО СЧЁТА ВЫДАТЬ ДЕНЬГИ</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8, marginTop: 5 }}>
            {accounts.map(a => (
              <div key={a.id} style={{ border: `1.5px solid ${payOf(a.id) > 0 ? '#c0532a' : '#e6e2dc'}`, borderRadius: 9, padding: '7px 9px', background: payOf(a.id) > 0 ? '#fdf6f2' : '#fff' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ flex: 1, fontSize: 13, fontWeight: 700 }}>{a.name}</span>
                  <button onClick={() => payAll(a.id)} style={{ border: '1px solid #cfc9bf', background: '#fff', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit', color: '#5f5952' }}>всё</button>
                </div>
                <input value={payTouched ? (pay[a.id] || '') : (payOf(a.id) > 0 ? String(payOf(a.id)) : '')} inputMode="decimal" placeholder="0" onFocus={e => e.target.select()} onChange={e => setPayOf(a.id, e.target.value)} style={{ ...inp, width: '100%', marginTop: 5 }} />
              </div>
            ))}
          </div>

          <input value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="Комментарий (почему вернули) — необязательно" style={{ width: '100%', marginTop: 10, border: '1.5px solid #e6e2dc', borderRadius: 8, padding: '8px 10px', fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box' }} />

          <div style={{ marginTop: 12, background: '#f7f4ef', borderRadius: 10, padding: '10px 12px', fontSize: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Сумма возврата · {rows.length} поз.</span><b style={{ fontSize: 17 }}>{money(total)} ₸</b></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#c0532a' }}><span>Выдать со счетов</span><b>−{money(paid)} ₸</b></div>
            {rest > 0.5 && <div style={{ display: 'flex', justifyContent: 'space-between', color: '#8a6d00' }}><span>Без выплаты — в счёт долга {buyer ? buyer.name : '(выберите покупателя)'}</span><b>{money(rest)} ₸</b></div>}
            {rest < -0.5 && <div style={{ color: '#b03020', fontWeight: 700 }}>К выплате больше суммы возврата на {money(-rest)} ₸</div>}
          </div>

          {!askAt
            ? <button onClick={ask} disabled={busy} style={{ width: '100%', marginTop: 10, padding: 13, borderRadius: 10, border: 'none', background: '#c0532a', color: '#fff', cursor: 'pointer', fontSize: 16, fontWeight: 800, fontFamily: 'inherit' }}>↩ Сделать возврат · {money(total)} ₸</button>
            : <div style={{ marginTop: 10, border: '2px solid #c0532a', borderRadius: 12, padding: 12, background: '#fff8f4' }}>
                <div style={{ fontSize: 16, fontWeight: 800 }}>Сделать возврат?</div>
                <div style={{ fontSize: 14, marginTop: 4, lineHeight: 1.45 }}>
                  На склад вернётся {rows.length} поз. на <b>{money(total)} ₸</b>{buyer ? <> от <b>{buyer.name}</b></> : null}.<br />
                  {paid > 0 ? <>Со счёта уйдёт: <b>{accNames}</b>.</> : <>Деньги не выдаются.</>}
                  {rest > 0.5 ? <><br />{money(rest)} ₸ пойдёт в счёт долга покупателя.</> : null}
                  <br />День проводки: <b>{ddmm(date)}</b>.
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button onClick={() => setAskAt(0)} disabled={busy} style={{ flex: 1, padding: 12, borderRadius: 9, border: '1.5px solid #cfc9bf', background: '#fff', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit', color: '#5f5952' }}>✕ Нет</button>
                  <button onClick={confirmIt} disabled={busy} style={{ flex: 2, padding: 12, borderRadius: 9, border: 'none', background: busy ? '#cfc9bf' : '#2e8a5e', color: '#fff', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? 'Провожу…' : '✓ Да, вернуть'}</button>
                </div>
              </div>}
        </>}

        {msg && <div style={{ marginTop: 10, padding: '9px 12px', borderRadius: 9, background: msg.startsWith('⚠') ? '#fdecea' : '#e8f5ee', color: msg.startsWith('⚠') ? '#b03020' : '#1f6b45', fontSize: 14, fontWeight: 700 }}>{msg}</div>}

        {/* возвраты этого дня — с отменой */}
        {(day.rows || []).length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}><span style={lbl}>ВОЗВРАТЫ ЗА {ddmm(date)}</span><b style={{ marginLeft: 'auto', color: '#c0532a' }}>−{money(day.total)} ₸</b></div>
            {(day.rows as any[]).map(d => (
              <div key={d.id} style={{ marginTop: 6, border: '1px solid #e6e2dc', borderRadius: 9, padding: '8px 10px', fontSize: 13.5 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                  <b style={{ fontFamily: 'Consolas, monospace', fontSize: 12.5 }}>{d.number}</b>
                  <span style={{ color: '#5f5952' }}>{d.buyer || '—'}</span>
                  <b style={{ marginLeft: 'auto' }}>−{money(d.total)} ₸</b>
                  {delAsk === d.id
                    ? <><button onClick={() => cancelIt(d)} disabled={busy} style={{ border: 'none', background: '#b03020', color: '#fff', borderRadius: 6, padding: '3px 9px', cursor: 'pointer', fontSize: 12.5, fontWeight: 800, fontFamily: 'inherit' }}>Да, отменить</button><button onClick={() => setDelAsk('')} style={{ border: '1px solid #cfc9bf', background: '#fff', borderRadius: 6, padding: '3px 9px', cursor: 'pointer', fontSize: 12.5, fontFamily: 'inherit' }}>Нет</button></>
                    : <button onClick={() => setDelAsk(d.id)} title="Отменить возврат: товар уйдёт со склада обратно, выплата вернётся на счёт" style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 15, color: '#8a8377', fontFamily: 'inherit' }}>🗑</button>}
                </div>
                <div style={{ color: '#5f5952', marginTop: 3, overflowWrap: 'anywhere' }}>{(d.lines || []).map((l: any) => `${l.name} — ${trim(Number(l.qty) || 0)} ${l.unit || 'шт'}`).join(' · ')}</div>
                <div style={{ color: '#8a8377', marginTop: 2, fontSize: 12.5 }}>{Number(d.refund) > 0 ? `выдано ${money(d.refund)} ₸ · ${d.accounts || 'счёт'}` : 'без выплаты'}{Number(d.total) - Number(d.refund) > 0.5 ? ` · в счёт долга ${money(Number(d.total) - Number(d.refund))} ₸` : ''}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
