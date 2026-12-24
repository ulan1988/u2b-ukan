'use client'
// Кабинет «Приёмка / Раскрой» — калькулятор владельца (github: Ulan136/List) один в один:
// строки см · шт · ₸/шт (цена от «цены за см», вписанная руками не перетирается), умный переход
// Enter/пробел/* (см → шт → см следующей строки), раскрой листа (1 · 2 · 2.3), товарный чек с печатью.
// Пока САМ ПО СЕБЕ: ни карточек, ни склада, ни накладных не трогает (связь с заявками — по слову владельца).
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  SEG_COLORS, fmt, plural, cmOf, settingsOf, solveGroup, mixSheets, sheetViews,
  type CutItem, type CutPattern, type CutSettings,
} from '@/lib/cutCalc'

type Row = { id: number; cm: string; qty: string; price: string; manual: boolean }
type Plan = { items: CutItem[]; sheets: CutPattern[]; title: string; adjust: boolean; s: CutSettings }
type Check = { time: string; lines: { n: number; cm: string; qty: string; price: number; sum: number }[]; grand: number; note: string }

const blank = (id: number): Row => ({ id, cm: '', qty: '', price: '', manual: false })

export default function RaskroyCabinet({ userName }: { userName: string }) {
  // номера строк — свой счётчик (первые 4 строки одинаковы на сервере и в браузере)
  const seqRef = useRef(4)
  const newRow = (): Row => blank(++seqRef.current)
  const initRows = () => [1, 2, 3, 4].map(blank)
  const [perCm, setPerCm] = useState('70')
  const [sheetLen, setSheetLen] = useState('125')
  const [gap, setGap] = useState('0')
  const [tol, setTol] = useState('2')
  const [grow, setGrow] = useState('3')
  const [useful, setUseful] = useState('8')
  const [rows, setRows] = useState<Row[]>(initRows)
  const [warnMsg, setWarnMsg] = useState('')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [lastCut, setLastCut] = useState<{ n: number; SL: number; good: number; scrap: number; zero: number } | null>(null)
  const [check, setCheck] = useState<Check | null>(null)
  const focusAfter = useRef<string | null>(null)
  const warnRef = useRef<HTMLDivElement>(null)
  const cutRef = useRef<HTMLDivElement>(null)
  const checkRef = useRef<HTMLDivElement>(null)

  const perCmN = Number(perCm) || 0
  const priceOf = (r: Row) => r.manual ? Math.max(0, Number(r.price) || 0) : (Number(r.cm) > 0 ? Math.round(Math.max(0, Number(r.cm)) * perCmN) : 0)
  const sumOf = (r: Row) => priceOf(r) * Math.max(0, Number(r.qty) || 0)
  const grand = rows.reduce((s, r) => s + sumOf(r), 0)

  function warn(msg: string) {
    setWarnMsg(msg)
    if (msg) setTimeout(() => warnRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 30)
  }

  // курсор в поле, которое появится после перерисовки (новая строка в конце таблицы)
  useEffect(() => {
    const sel = focusAfter.current
    if (!sel) return
    focusAfter.current = null
    const el = document.querySelector<HTMLInputElement>(sel)
    if (el) { el.focus(); el.select(); el.closest('.rsk-row')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
  }, [rows])

  const setRow = (id: number, patch: Partial<Row>) => setRows(rs => rs.map(r => r.id === id ? { ...r, ...patch } : r))
  const addRow = () => setRows(rs => [...rs, newRow()])
  const delRow = (id: number) => setRows(rs => rs.filter(r => r.id !== id))

  /* ---- умный переход: см → шт → см следующей строки ---- */
  function focusNext(id: number, field: 'cm' | 'qty') {
    const i = rows.findIndex(r => r.id === id)
    if (i < 0) return
    let sel: string
    if (field === 'cm') sel = `[data-rsk="qty-${id}"]`
    else if (rows[i + 1]) sel = `[data-rsk="cm-${rows[i + 1].id}"]`
    else {                                                      // конец таблицы — добавляем строку и идём в неё
      const nr = newRow()
      focusAfter.current = `[data-rsk="cm-${nr.id}"]`
      setRows(rs => [...rs, nr])
      return
    }
    const el = document.querySelector<HTMLInputElement>(sel)
    if (el) { el.focus(); el.select(); el.closest('.rsk-row')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
  }
  function navKey(e: React.KeyboardEvent, id: number, field: 'cm' | 'qty' | 'price') {
    // Enter / «Далее» на клавиатуре, а также пробел и × — переход к следующему полю
    if (e.key === 'Enter' || e.key === ' ' || e.key === '*') {
      e.preventDefault()
      focusNext(id, field === 'price' ? 'qty' : field)
    }
  }

  function clearAll() {
    setRows([newRow(), newRow(), newRow(), newRow()]);setCheck(null); setPlan(null); setLastCut(null); warn('')
  }

  const settings = () => settingsOf({ sheetLen, gap, tol, grow, useful })
  const getRows = (): CutItem[] => rows.map(r => ({ w: Number(r.cm) || 0, q: Math.max(0, parseInt(r.qty) || 0) })).filter(r => r.w > 0 && r.q > 0)

  /* ---- 1. РАСКЛАДКА ---- */
  function startCalc() {
    warn('')
    const s = settings()
    const items = getRows()
    if (!items.length) { warn('Заполните хотя бы одну строку: длина (см) и количество (шт).'); return }
    const tooLong = items.filter(r => Math.round(r.w * 10) > s.SL)
    if (tooLong.length) { warn(`Не помещается на лист ${cmOf(s.SL)} см: ` + Array.from(new Set(tooLong.map(r => r.w + ' см'))).join(', ')); return }
    items.forEach((it, i) => it.color = SEG_COLORS[i % SEG_COLORS.length])
    setPlan({ items, sheets: solveGroup(items, s.SL / 10, s.GAP / 10, null), title: '1. РАСКЛАДКА', adjust: false, s })
    setTimeout(() => cutRef.current?.scrollIntoView({ behavior: 'smooth' }), 30)
  }
  /* ---- 2. РАБОТА ПО ОСТАТКАМ / 2.3 С ПЕРЕСТАНОВКОЙ ---- */
  function workRemnants(mix: boolean) {
    if (!plan) { warn('Сначала нажмите «Рассчитать раскрой».'); return }
    const s = settings()
    let sheets = plan.sheets
    if (mix) { const m = mixSheets(plan.items, plan.sheets, s); sheets = m.sheets; warn(m.warn) }
    setPlan({ ...plan, sheets, title: mix ? '2.3 С ПЕРЕСТАНОВКОЙ' : '2. РАБОТА ПО ОСТАТКАМ', adjust: true, s })
    setTimeout(() => cutRef.current?.scrollIntoView({ behavior: 'smooth' }), 30)
  }

  const view = useMemo(() => plan ? sheetViews(plan.items, plan.sheets, plan.s, plan.adjust) : null, [plan])
  const totals = useMemo(() => {
    if (!view || !plan) return null
    return {
      n: view.length, SL: plan.s.SL,
      zero: view.filter(x => x.rem === 0).length,
      good: view.reduce((a, x) => a + x.good, 0),
      scrap: view.reduce((a, x) => a + x.scrap, 0),
      dirty: view.filter(x => x.scrap > 0).length,
    }
  }, [view, plan])
  useEffect(() => { if (totals) setLastCut({ n: totals.n, SL: totals.SL, good: totals.good, scrap: totals.scrap, zero: totals.zero }) }, [totals])

  /* ---- ЧЕК ---- */
  function makeCheck() {
    warn('')
    const now = new Date()
    const lines: Check['lines'] = []
    let n = 0, g = 0
    rows.forEach(r => {
      const sum = sumOf(r)
      if (sum <= 0) return
      n++; g += sum
      lines.push({ n, cm: r.cm, qty: r.qty || '0', price: priceOf(r), sum })
    })
    if (!n) { warn('Заполните хотя бы одну строку — чек пока пустой.'); return }
    const note = lastCut
      ? `Материал: ${lastCut.n} ${plural(lastCut.n, 'лист', 'листа', 'листов')} по ${cmOf(lastCut.SL)} см`
        + (lastCut.zero ? ` · ${lastCut.zero} в ноль` : '')
        + (lastCut.good ? ` · в дело ${cmOf(lastCut.good)} см` : '')
        + (lastCut.scrap ? ` · мусор ${cmOf(lastCut.scrap)} см` : ' · без мусора')
      : ''
    setCheck({ time: `${now.toLocaleDateString('ru-RU')} в ${now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`, lines, grand: g, note })
    setTimeout(() => checkRef.current?.scrollIntoView({ behavior: 'smooth' }), 30)
  }

  const remBox = useMemo(() => {
    if (!view) return null
    const good: Record<number, number> = {}, scrap: Record<number, number> = {}
    view.forEach(sh => sh.pieces.forEach(u => good[u] = (good[u] || 0) + 1))
    view.forEach(sh => { if (sh.scrap > 0) scrap[sh.scrap] = (scrap[sh.scrap] || 0) + 1 })
    const list = (o: Record<number, number>) => Object.entries(o).sort((a, b) => +b[0] - +a[0]).map(([k, v]) => <span key={k} className="rsk-tag">{cmOf(+k)} см × {v}</span>)
    return { good: list(good), scrap: list(scrap), hasGood: Object.keys(good).length > 0, hasScrap: Object.keys(scrap).length > 0 }
  }, [view])

  return (
    <div className="rsk-body">
      {/* стили как есть, без экранирования кавычек (иначе сервер и браузер расходятся) */}
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="rsk-app">
        <div className="rsk-title">ПРИЁМКА · РАСКРОЙ</div>
        <div className="rsk-subtitle">цена + оптимальный раскрой листа · {userName}<br /><span style={{ fontSize: 11, color: '#475569' }}>Enter или пробел — переход к следующему полю</span></div>

        <div className="rsk-card">
          <div className="rsk-stitle">Настройки</div>
          <div className="rsk-settings">
            <div className="rsk-field"><label>Цена за см</label><input type="number" value={perCm} min={0} onChange={e => setPerCm(e.target.value)} inputMode="numeric" /></div>
            <div className="rsk-field"><label>Лист, см</label><input type="number" value={sheetLen} min={1} onChange={e => setSheetLen(e.target.value)} inputMode="decimal" /></div>
            <div className="rsk-field"><label>Зазор, см</label><input type="number" value={gap} min={0} step={0.1} onChange={e => setGap(e.target.value)} inputMode="decimal" /></div>
          </div>
          <div className="rsk-settings" style={{ marginTop: 10 }}>
            <div className="rsk-field"><label>Допуск, мм</label><input type="number" value={tol} min={0} max={20} step={1} onChange={e => setTol(e.target.value)} inputMode="numeric" title="на столько можно изменить размер детали. Больше калькулятор не режет" /></div>
            <div className="rsk-field"><label>Расширять до, мм</label><input type="number" value={grow} min={0} max={50} step={1} onChange={e => setGrow(e.target.value)} inputMode="numeric" title="остаток меньше этого не режем, а раскидываем по деталям — лист уходит в ноль" /></div>
            <div className="rsk-field"><label>Полезный остаток, см</label><input type="text" value={useful} onChange={e => setUseful(e.target.value)} title="какие остатки нужны в дело. Несколько — через запятую: 8, 9, 11. Дробные — через точку: 8.5" /></div>
          </div>
        </div>

        {warnMsg && <div ref={warnRef} className="rsk-warn">{warnMsg}</div>}

        <div className="rsk-grid-head"><div>№</div><div>см</div><div>шт</div><div>₸/шт</div><div>Сумма</div><div></div></div>
        <div className="rsk-row-list">
          {rows.map((r, i) => (
            <div key={r.id} className="rsk-row">
              <div className="rsk-row-no">{i + 1}</div>
              <input data-rsk={`cm-${r.id}`} type="number" min={0} step={0.1} value={r.cm} placeholder="0" inputMode="decimal" enterKeyHint="next"
                onChange={e => setRow(r.id, { cm: e.target.value, manual: false })} onKeyDown={e => navKey(e, r.id, 'cm')} />
              <input data-rsk={`qty-${r.id}`} type="number" min={0} step={1} value={r.qty} placeholder="0" inputMode="numeric" enterKeyHint="next"
                onChange={e => setRow(r.id, { qty: e.target.value })} onKeyDown={e => navKey(e, r.id, 'qty')} />
              <input type="number" min={0} className={r.manual ? 'manual' : ''} value={r.manual ? r.price : (Number(r.cm) > 0 ? String(priceOf(r)) : '')} placeholder="0" inputMode="decimal" enterKeyHint="next"
                onChange={e => setRow(r.id, { price: e.target.value, manual: e.target.value.trim() !== '' })} onKeyDown={e => navKey(e, r.id, 'price')} />
              <div className="rsk-sum">{fmt(sumOf(r))}</div>
              <button className="rsk-del" onClick={() => delRow(r.id)} aria-label="Удалить строку">×</button>
            </div>
          ))}
        </div>

        <div className="rsk-half">
          <button className="rsk-btn rsk-add" onClick={addRow}>+ СТРОКА</button>
          <button className="rsk-btn rsk-clear" onClick={clearAll}>🗑️ ОЧИСТИТЬ</button>
        </div>

        <div className="rsk-total"><div className="rsk-total-label">ИТОГО:</div><div className="rsk-total-sum">{fmt(grand)} ₸</div></div>

        <button className="rsk-btn rsk-cut" onClick={startCalc} style={{ marginTop: 12 }}>📐 РАССЧИТАТЬ РАСКРОЙ</button>
        <button className="rsk-btn rsk-order" onClick={makeCheck}>🧾 СОЗДАТЬ ЧЕК</button>

        {plan && view && totals && (
          <div ref={cutRef}>
            <div className="rsk-tcard">
              <div className="hd">{plan.title}</div>
              <div className="rsk-tgrid" style={{ gridTemplateColumns: `repeat(${plan.adjust ? 4 : 3},1fr)` }}>
                <div><div className="lbl">Листов ({cmOf(totals.SL)} см)</div><div className="val">{totals.n}</div></div>
                <div><div className="lbl">В ноль</div><div className="val">{totals.zero}</div></div>
                {plan.adjust
                  ? <>
                      <div><div className="lbl">В дело</div><div className="val">{cmOf(totals.good)} см</div></div>
                      <div><div className="lbl">Мусор</div><div className="val" style={{ color: totals.scrap ? '#fecaca' : '#bbf7d0' }}>{cmOf(totals.scrap)} см</div></div>
                    </>
                  : <div><div className="lbl">Остаток</div><div className="val">{cmOf(totals.scrap)} см</div></div>}
              </div>
            </div>
            <div className="rsk-half">
              <button className="rsk-btn" onClick={() => workRemnants(false)} style={{ background: '#059669', color: '#fff', fontSize: 14 }}>♻️ 2. ПО ОСТАТКАМ</button>
              <button className="rsk-btn" onClick={() => workRemnants(true)} style={{ background: '#0284c7', color: '#fff', fontSize: 14 }}>🔀 2.3 С ПЕРЕСТАНОВКОЙ</button>
            </div>
            <div className="rsk-cutbody">
              <div className="rsk-legend">
                {plan.items.map((it, i) => <span key={i} className="rsk-leg"><span className="dot" style={{ background: it.color }} />{it.w} см × {it.q} шт</span>)}
              </div>
              <div className="rsk-sheets">
                {view.map((sh, i) => {
                  const SL = plan.s.SL, s = plan.s
                  let si = 0
                  const changed: Record<string, number> = {}; let same = 0
                  if (sh.D) sh.cuts.forEach((arr, ii) => arr.forEach(len => {
                    const w0 = Math.round(plan.items[ii].w * 10)
                    if (len === w0) { same++; return }
                    const k = w0 + '|' + len; changed[k] = (changed[k] || 0) + 1
                  }))
                  const U = sh.kind === 'dirty' ? s.useful.find(u => u >= sh.rem) : undefined
                  return (
                    <div key={i} className="rsk-sheet">
                      <div className="rsk-shlbl">
                        <span>Лист {i + 1}</span>
                        {sh.rem === 0 ? <span className="ob zero">в ноль</span>
                          : sh.kind === 'useful' ? <span className="ob zero">{cmOf(sh.good)} см → в дело</span>
                          : sh.kind === 'part' ? <span className="ob zero">{sh.pieces.map(cmOf).join(' + ')} в дело<span style={{ color: '#f87171' }}> · мусор {cmOf(sh.scrap)}</span></span>
                          : <span className="ob">остаток {cmOf(sh.rem)} см</span>}
                      </div>
                      <div className="rsk-bar">
                        {sh.cuts.map((arr, ii) => arr.map((len, k) => {
                          const first = si++ === 0
                          return <div key={`${ii}-${k}`} className="rsk-seg" title={`режем ${cmOf(len)} см` + (len !== Math.round(plan.items[ii].w * 10) ? ` (из ${plan.items[ii].w})` : '')}
                            style={{ width: `${len / SL * 100}%`, background: plan.items[ii].color, borderLeft: first ? undefined : '1px solid rgba(15,23,42,.35)' }}>{len / SL > 0.06 ? cmOf(len) : ''}</div>
                        }))}
                        {sh.pieces.map((u, k) => <div key={'u' + k} className="rsk-seg" title={'полезный остаток ' + cmOf(u) + ' см'}
                          style={{ width: `${u / SL * 100}%`, background: '#166534', color: '#bbf7d0', borderLeft: '1px solid #0f172a' }}>{u / SL > 0.05 ? cmOf(u) : ''}</div>)}
                        {sh.scrap > 0 && <div className="rsk-waste" style={{ width: `${sh.scrap / SL * 100}%` }}>{sh.scrap / SL > 0.05 ? cmOf(sh.scrap) : ''}</div>}
                      </div>
                      {plan.adjust && sh.kind === 'dirty' && s.useful.length > 0 && sh.pcs > 0 && (
                        <div style={{ fontSize: 11, color: '#fca5a5', marginTop: 2 }}>
                          {U ? <>чтобы остаток стал <b>{cmOf(U)} см</b> — снять <b>{Math.ceil((U - sh.rem) / sh.pcs)} мм</b> с каждой из {sh.pcs} дет., а допуск {s.tol} мм</>
                             : <>остаток меньше самого мелкого полезного размера ({cmOf(s.useful[0])} см) — в дело не идёт</>}
                        </div>
                      )}
                      {sh.D !== 0 && (
                        <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                          {sh.D < 0 ? 'расширить ' : 'заузить '}
                          {Object.entries(changed).map(([k, v], j) => {
                            const [w0, len] = k.split('|').map(Number)
                            return <span key={k}>{j ? ' · ' : ''}<b style={{ color: sh.D < 0 ? '#5eead4' : '#fcd34d' }}>{v} шт</b>: {cmOf(w0)} → <b>{cmOf(len)}</b></span>
                          })}
                          {same ? ` · остальные ${same} шт по размеру` : ''}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              <div style={{ marginTop: 10 }}>
                {remBox?.hasGood && <><div style={{ fontSize: 11, color: '#4ade80', marginBottom: 2 }}>♻️ Полезные остатки</div>{remBox.good}</>}
                {remBox?.hasScrap && <><div style={{ fontSize: 11, color: '#f87171', margin: '8px 0 2px' }}>🗑️ {plan.adjust ? 'Мусор' : 'Остатки'} — {totals.dirty} {plural(totals.dirty, 'лист', 'листа', 'листов')}</div>{remBox.scrap}</>}
                {!remBox?.hasGood && !remBox?.hasScrap && <span style={{ fontSize: 11, color: '#4ade80' }}>Чисто: все листы в ноль или в дело!</span>}
              </div>
            </div>
          </div>
        )}

        {check && (
          <div ref={checkRef} className="rsk-check">
            <div className="rsk-check-header">Товарный чек</div>
            <div className="rsk-check-time">{check.time}</div>
            <div className="rsk-check-div" />
            {check.lines.map(l => (
              <div key={l.n} className="rsk-check-item">
                <div className="nm"><b>{l.n}.</b> {l.cm ? l.cm + ' см · ' : ''}{l.qty} шт × {fmt(l.price)} ₸</div>
                <div className="sm">{fmt(l.sum)} ₸</div>
              </div>
            ))}
            {check.note && <div className="rsk-check-note">{check.note}</div>}
            <div className="rsk-check-div" />
            <div className="rsk-check-total"><div className="lb">ИТОГО К ОПЛАТЕ:</div><div className="sm">{fmt(check.grand)} ₸</div></div>
            <button className="rsk-btn rsk-print" onClick={() => window.print()}>🖨️ РАСПЕЧАТАТЬ</button>
          </div>
        )}
      </div>
    </div>
  )
}

// Стили — из калькулятора, с приставкой rsk-, чтобы не задеть остальные экраны.
const CSS = `
.rsk-body *{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
.rsk-body{background:#0f172a;color:#f8fafc;padding:12px 8px 40px;display:flex;justify-content:center;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.rsk-app{width:100%;max-width:520px;min-width:320px;display:flex;flex-direction:column}
.rsk-title{text-align:center;font-size:22px;font-weight:800;letter-spacing:1px;margin:10px 0 4px;color:#38bdf8}
.rsk-subtitle{text-align:center;font-size:12px;color:#64748b;margin-bottom:14px}
.rsk-card{background:#1e293b;padding:14px;border-radius:14px;box-shadow:0 4px 6px -1px rgba(0,0,0,.3);margin-bottom:12px}
.rsk-stitle{font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px}
.rsk-settings{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
.rsk-field{display:flex;flex-direction:column;gap:5px}
.rsk-field label{font-size:11px;color:#94a3b8;font-weight:600;text-align:center}
.rsk-body input[type=number]{-moz-appearance:textfield}
.rsk-body input[type=number]::-webkit-outer-spin-button,.rsk-body input[type=number]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.rsk-body input{width:100%;height:46px;border:2px solid #334155;border-radius:10px;background:#0f172a;color:#fff;text-align:center;font-size:17px;font-weight:600;outline:none;font-family:inherit}
.rsk-body input:focus{border-color:#38bdf8}
.rsk-body input::placeholder{color:#475569;font-weight:400}
.rsk-grid-head{display:grid;grid-template-columns:26px 1fr 1fr 1.15fr 1.2fr 40px;gap:5px;padding:0 6px 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;text-align:center}
.rsk-row-list{display:flex;flex-direction:column;gap:8px;margin-bottom:12px}
.rsk-row{display:grid;grid-template-columns:26px 1fr 1fr 1.15fr 1.2fr 40px;gap:5px;align-items:center;background:#1e293b;padding:6px;border-radius:10px}
.rsk-row-no{text-align:center;font-size:13px;color:#64748b;font-weight:bold}
.rsk-row input{height:46px;font-size:16px}
.rsk-row input.manual{border-color:#f59e0b}
.rsk-sum{height:46px;display:flex;align-items:center;justify-content:center;font-weight:700;color:#4ade80;font-size:15px;overflow:hidden;white-space:nowrap}
.rsk-del{height:46px;border:none;background:#ef4444;color:#fff;border-radius:10px;font-size:20px;font-weight:bold;cursor:pointer}
.rsk-btn{width:100%;height:50px;border:none;border-radius:12px;font-size:15px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;margin-bottom:10px;font-family:inherit}
.rsk-btn:active{opacity:.8}
.rsk-add{background:#0284c7;color:#fff}
.rsk-clear{background:#475569;color:#f1f5f9}
.rsk-cut{background:#6366f1;color:#fff;font-size:16px}
.rsk-order{background:#10b981;color:#fff;font-size:16px}
.rsk-print{background:#334155;color:#e2e8f0;height:44px;font-size:14px;margin:14px 0 0}
.rsk-half{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.rsk-total{display:flex;justify-content:space-between;align-items:center;padding:14px 4px 12px;border-top:2px dashed #334155;margin-top:6px}
.rsk-total-label{font-size:18px;font-weight:700;color:#94a3b8}
.rsk-total-sum{font-size:26px;font-weight:800;color:#4ade80}
.rsk-warn{background:#7f1d1d;border:1px solid #ef4444;color:#fecaca;padding:10px 12px;border-radius:10px;font-size:13px;margin-bottom:10px;line-height:1.4}
.rsk-tcard{background:linear-gradient(135deg,#4f46e5,#6366f1);border-radius:14px;padding:14px;color:#fff;margin-bottom:12px}
.rsk-tcard .hd{font-size:11px;font-weight:700;opacity:.8;letter-spacing:.06em;margin-bottom:10px}
.rsk-tgrid{display:grid;gap:10px}
.rsk-tgrid .lbl{font-size:11px;opacity:.75;margin-bottom:2px}
.rsk-tgrid .val{font-size:21px;font-weight:700}
.rsk-cutbody{background:#1e293b;border-radius:12px;padding:12px}
.rsk-legend{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
.rsk-leg{display:flex;align-items:center;gap:5px;font-size:12px;color:#94a3b8}
.rsk-leg .dot{width:11px;height:11px;border-radius:2px;flex-shrink:0}
.rsk-sheets{display:grid;gap:9px}
.rsk-sheet{display:flex;flex-direction:column;gap:4px}
.rsk-shlbl{display:flex;justify-content:space-between}
.rsk-shlbl span{font-size:11px;color:#64748b}
.rsk-shlbl .ob{font-size:11px;font-weight:600;color:#f87171}
.rsk-shlbl .ob.zero{color:#4ade80}
.rsk-bar{height:30px;border-radius:6px;background:#0f172a;border:1px solid #334155;overflow:hidden;display:flex}
.rsk-seg{height:100%;display:flex;align-items:center;justify-content:center;font-size:10px;overflow:hidden;white-space:nowrap;min-width:0;font-weight:700;color:#0f172a}
.rsk-waste{height:100%;border-left:1px solid #7f1d1d;background:repeating-linear-gradient(45deg,#1f2937,#1f2937 4px,#111827 4px,#111827 8px);display:flex;align-items:center;justify-content:center;font-size:10px;color:#f87171}
.rsk-tag{display:inline-block;background:#0f172a;border:1px solid #334155;border-radius:6px;padding:2px 8px;font-size:11px;margin:2px;color:#cbd5e1}
.rsk-check{background:#fff;color:#1e293b;padding:20px;border-radius:16px;margin-top:16px;box-shadow:0 10px 15px -3px rgba(0,0,0,.5);position:relative}
.rsk-check::after{content:"";position:absolute;bottom:-8px;left:0;right:0;height:8px;background:linear-gradient(-45deg,transparent 4px,#fff 0),linear-gradient(45deg,transparent 4px,#fff 0);background-position:left bottom;background-size:8px 8px;background-repeat:repeat-x}
.rsk-check-header{text-align:center;font-weight:800;font-size:16px;text-transform:uppercase;letter-spacing:.5px;margin-bottom:4px;color:#0f172a}
.rsk-check-time{text-align:center;font-size:12px;color:#64748b;margin-bottom:14px}
.rsk-check-div{border-top:1px dashed #cbd5e1;margin:10px 0}
.rsk-check-item{display:flex;justify-content:space-between;gap:10px;margin-bottom:7px;font-size:14px}
.rsk-check-item .nm{color:#334155;font-weight:500}
.rsk-check-item .nm b{color:#0f172a}
.rsk-check-item .sm{font-weight:700;color:#0f172a;white-space:nowrap}
.rsk-check-note{font-size:12px;color:#64748b;background:#f1f5f9;border-radius:8px;padding:8px 10px;margin-top:8px;line-height:1.4}
.rsk-check-total{display:flex;justify-content:space-between;align-items:center;margin-top:12px}
.rsk-check-total .lb{font-size:15px;font-weight:800;color:#0f172a}
.rsk-check-total .sm{font-size:22px;font-weight:900;color:#16a34a}
@media print{
  body *{visibility:hidden}
  .rsk-check,.rsk-check *{visibility:visible}
  .rsk-body{background:#fff;padding:0}
  .rsk-check{position:absolute;left:0;top:0;width:100%;margin:0;box-shadow:none;border-radius:0;padding:0}
  .rsk-check::after,.rsk-print{display:none!important}
}
`
