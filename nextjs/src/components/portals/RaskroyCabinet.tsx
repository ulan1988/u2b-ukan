'use client'
// Кабинет «Приёмка / Раскрой» (слово владельца 24.12.2026). Калькулятор владельца (github: Ulan136/List) один в один —
// строки см · шт · ₸/шт, раскрой 1 · 2 · 2.3 — и вокруг него рабочий порядок раскройщика:
// 1 клиент (+ цена за см по типу цены) → 2 цвет листа → 3 размер листа → 4 раскрой → 5 остатки (изделие или отложить) → «Запустить».
// «Запустить» ПИШЕТ: листы снимаются со склада материала Нипы, заказ уходит мастеру карточкой ЗК (лист второй раз не
// спишется), изделия из остатков — в запас, отложенное — в «Отложенные остатки». Отмена в журнале дня отыгрывает всё.
import { useEffect, useMemo, useRef, useState } from 'react'
import ContragentPicker from '@/components/ContragentPicker'
import { RalDot, ralOfSheetKey } from '@/lib/ral'
import { raskroyState, raskroyLaunch, raskroyUndo, raskroyDeferred, raskroyStock, raskroyOrder } from '@/lib/api/raskroy'
import {
  SEG_COLORS, fmt, cmOf, settingsOf, solveGroup, mixSheets, sheetViews, withoutPieces,
  type CutItem, type CutPattern, type CutSettings,
} from '@/lib/cutCalc'

type Row = { id: number; cm: string; qty: string; price: string; manual: boolean; name?: string; kind?: string }   // kind — комплектующее («J - профиль»), см берётся из «Типов изделий»
type Plan = { items: CutItem[]; sheets: CutPattern[]; title: string; adjust: boolean; mix?: boolean; s: CutSettings; stock: number[] }   // stock — штук из остатков склада по каждому размеру
type Alloc = { name: string; w: number; n: number; custom?: boolean }          // w — мм
type Rem = { ks: number[]; w: number; cnt: number; alloc: Alloc[]; keep: boolean; keepRest: boolean }
type Std = { name: string; w: number }                                          // w — мм

const MIN_KEEP = 40                     // мм: остаток от 4 см — в дело, меньше — мусор
// Ходовые цвета (слово владельца 29.12.2026) — видны всегда, остальные под кнопкой. Ключи — как на складе листов.
const MAIN_COLORS = ['7024', '7024 матовый', '9003', '8017', '8017 матовый', '1015']
// Комплектующие в раскрое (слово владельца 30.12.2026: «сначала Жи пр, Н пр, Нар угл пр, сл и т.д.») — порядок списка.
const KOMPL_ORDER = ['J - профиль', 'H - профиль', 'Нар. угол (пр)', 'Нар. угол (сл)', 'Внут. угол (пр)', 'Внут. угол (сл)', 'J фазка']
const komplRank = (n: string) => { const i = KOMPL_ORDER.findIndex(k => k.toLowerCase() === n.toLowerCase()); return i < 0 ? 99 : i }
const PAY: Record<string, string> = { none: 'Не оплачено', kaspi: 'Каспи', cash: 'Наличные' }
const SZ: Record<string, string> = { '2': '1,25×2 м', '2.5': '1,25×2,5 м' }
const PT_LABEL: Record<string, string> = { retail: 'Розница', opt: 'Опт', spec: 'Спец' }
const blank = (id: number): Row => ({ id, cm: '', qty: '', price: '', manual: false })
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
const rFree = (r: { w: number; alloc: Alloc[] }) => r.w - sum(r.alloc.map(a => a.w * a.n))
const rDone = (r: Rem) => r.keep || r.alloc.length > 0
const rng = (ks: number[]) => { const o: string[] = []; let a = ks[0], b = ks[0]; for (let i = 1; i <= ks.length; i++) { if (ks[i] === b + 1) { b = ks[i]; continue } o.push(a === b ? String(a + 1) : `${a + 1}–${b + 1}`); a = b = ks[i] } return o.join(', ') }
const grp = (ws: number[]) => { const m: Record<number, number> = {}; ws.forEach(w => m[w] = (m[w] || 0) + 1); return Object.entries(m).sort((a, b) => +b[0] - +a[0]).map(([w, n]) => cmOf(+w) + (n > 1 ? ' ×' + n : '')).join(', ') }
// Цвет листа по нашей палитре RAL: образец + код («7024М»), для декора — его название.
const ralLabel = (key: string) => ralOfSheetKey(key).label || key
function RalTag({ k, name }: { k: string; name?: boolean }) { const r = ralOfSheetKey(k); return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><RalDot code={r.code} size={14} /><b>{r.label || k}</b>{name && r.name && r.code !== 'decor' ? <small>{r.name}</small> : null}</span> }
const nowTxt = () => { const d = new Date(); return { date: d.toLocaleDateString('ru-RU'), time: d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) } }

// Сочетания разных деталей с меньшим остатком (слово владельца: «перемешка»), до 3 вариантов.
function combos(free: number, std: Std[]) {
  const T = std.filter(t => t.w <= free).slice(0, 6), out: { parts: (Std & { n: number })[]; left: number }[] = []
  const cur: (Std & { n: number })[] = []
  const go = (k: number, left: number) => {
    if (k === T.length) { const n = cur.filter(c => c.n > 0); if (n.length >= 2) out.push({ parts: n.map(c => ({ ...c })), left }); return }
    const t = T[k]; for (let c = Math.floor(left / t.w); c >= 0; c--) { cur.push({ ...t, n: c }); go(k + 1, left - c * t.w); cur.pop() }
  }
  go(0, free)
  out.sort((a, b) => a.left - b.left || a.parts.length - b.parts.length)
  const best1 = Math.min(free, ...std.filter(t => t.w <= free).map(t => free % t.w))
  const seen = new Set<string>(), res: typeof out = []
  for (const c of out) { if (c.parts.length > 3 || c.left >= best1) continue; const key = c.parts.map(p => p.name).join('+'); if (seen.has(key)) continue; seen.add(key); res.push(c); if (res.length >= 3) break }
  return res
}

// Один остаток (или группа одинаковых): выбрать изделия — стандарт, сочетание или свой размер.
function RemEditor({ r, std, onChange, onWarn }: { r: { w: number; cnt: number; alloc: Alloc[] }; std: Std[]; onChange: (alloc: Alloc[]) => void; onWarn: (m: string) => void }) {
  const [cw, setCw] = useState(''); const [cn, setCn] = useState('')
  const free = rFree(r), cnt = r.cnt || 1
  const add = (name: string, w: number, n: number, custom?: boolean) => {
    const a = r.alloc.map(x => ({ ...x })); const ex = a.find(x => x.name === name && x.w === w)
    if (ex) ex.n += n; else a.push({ name, w, n, custom }); onChange(a)
  }
  const one = std.filter(t => t.w <= free)
  const cb = one.length ? combos(free, std) : []
  return (
    <div>
      {r.alloc.map((a, j) => (
        <div key={j} className="rsk-al">
          <span>{a.name} {cmOf(a.w)} см</span>
          <button type="button" className="rsk-step" onClick={() => { const x = r.alloc.map(y => ({ ...y })); x[j].n--; onChange(x.filter(y => y.n > 0)) }} aria-label="Меньше">−</button>
          <b>{a.n}</b>
          <button type="button" className="rsk-step" onClick={() => { if (free < a.w) return; const x = r.alloc.map(y => ({ ...y })); x[j].n++; onChange(x) }} aria-label="Больше">+</button>
          <span className="rsk-note" style={{ margin: 0, minWidth: 52 }}>= {cmOf(a.w * a.n)} см{cnt > 1 ? <><br />всего {a.n * cnt} шт</> : null}</span>
          <button type="button" className="rsk-x" onClick={() => onChange(r.alloc.filter((_, k) => k !== j))} aria-label="Убрать">✕</button>
        </div>
      ))}
      <div className="rsk-chips">
        {one.length ? one.map(t => { const n = Math.floor(free / t.w), l = free - n * t.w
          return <button key={t.name} type="button" className="rsk-chip" onClick={() => add(t.name, t.w, n)}>{t.name} <small>{cmOf(t.w)} ×{n}</small><span className={'lf' + (l ? '' : ' z')}>{l ? 'ост ' + cmOf(l) : 'в ноль'}</span></button> })
          : <span className="rsk-note">стандарт не помещается</span>}
      </div>
      {cb.length > 0 && <div className="rsk-cmb"><div className="rsk-note">Сочетания — остаток меньше:</div>
        {cb.map((c, i) => <button key={i} type="button" className="rsk-combo" onClick={() => { const a = r.alloc.map(x => ({ ...x })); c.parts.forEach(p => { const ex = a.find(x => x.name === p.name && x.w === p.w); if (ex) ex.n += p.n; else a.push({ name: p.name, w: p.w, n: p.n }) }); onChange(a) }}>
          <span>{c.parts.map(p => p.name + ' ×' + p.n).join(' + ')}</span><b className={c.left ? '' : 'z'}>{c.left ? 'ост ' + cmOf(c.left) : 'в ноль'}</b></button>)}
      </div>}
      <div className="rsk-cust">
        <input type="number" step={0.1} inputMode="decimal" placeholder="свой, см" value={cw} onChange={e => setCw(e.target.value)} aria-label="Свой размер, см" />
        <input type="number" inputMode="numeric" placeholder="шт" value={cn} onChange={e => setCn(e.target.value)} aria-label="Штук" />
        <button type="button" className="rsk-chip" onClick={() => {
          const w = Math.round((parseFloat(cw) || 0) * 10)
          if (w <= 0 || w > free) { onWarn(w > free ? `Свой размер больше остатка ${cmOf(free)} см.` : 'Впишите свой размер в см.'); return }
          onWarn(''); const n = Math.min(parseInt(cn) || Math.floor(free / w), Math.floor(free / w)); add('Изделие', w, n, true); setCw(''); setCn('')
        }}>+ добавить</button>
      </div>
    </div>
  )
}

export default function RaskroyCabinet({ userName }: { userName: string }) {
  const [S, setS] = useState<any>(null)
  const [loadErr, setLoadErr] = useState('')
  async function load() { const d = await raskroyState(); if (d && !d.error) { setS(d); setLoadErr('') } else setLoadErr(d?.error || 'Не удалось загрузить склад листов') }
  useEffect(() => { load() }, [])

  // ── кто за раскроем: зашёл по ссылке — выбирает себя из работников Нипы, выбор помнится на устройстве ──
  const [worker, setWorker] = useState<{ id: string; name: string } | null>(null)
  const [pickWorker, setPickWorker] = useState(false)
  const workerKey = S?.orgId ? `u2b_rsk_worker_${S.orgId}` : ''
  useEffect(() => {
    if (!workerKey || !S) return
    let saved: any = null
    try { saved = JSON.parse(localStorage.getItem(workerKey) || 'null') } catch {}
    const ok = saved && (S.staff || []).find((e: any) => e.id === saved.id)
    if (ok) setWorker({ id: ok.id, name: ok.name }); else { setWorker(null); setPickWorker(true) }
  }, [workerKey, S])
  function chooseWorker(e: { id: string; name: string }) {
    setWorker(e); setPickWorker(false)
    try { localStorage.setItem(workerKey, JSON.stringify(e)) } catch {}
  }

  // ── 1. клиент ──
  const [retail, setRetail] = useState(true)
  // «В склад» (слово владельца 30.12.2026): раскрой без клиента — нарезанное уходит производством на запас Нипы.
  const [whSel, setWh] = useState(false)
  const [contactId, setContactId] = useState('')
  const [comment, setComment] = useState('')
  const [perCm, setPerCm] = useState('70')
  // ── 2–3. лист ──
  const [color, setColor] = useState('')
  const [size, setSize] = useState('2')
  // ── настройки калькулятора ──
  const [sheetLen, setSheetLen] = useState('125')
  const [gap, setGap] = useState('0')
  const [tol, setTol] = useState('2')
  const [grow, setGrow] = useState('3')
  const [useful, setUseful] = useState('8')
  const seqRef = useRef(4)
  const newRow = (): Row => blank(++seqRef.current)
  const [rows, setRows] = useState<Row[]>(() => [1, 2, 3, 4].map(blank))
  const [warnMsg, setWarnMsg] = useState('')
  const [toast, setToast] = useState('')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [allColors, setAllColors] = useState(false)
  const [setOpen, setSetOpen] = useState(false)
  // «🧩 Комплектующие» — раскрывающийся список, выбор помнится на устройстве
  const [komplOpen, setKomplOpen] = useState(true)
  useEffect(() => { try { if (localStorage.getItem('u2b_rsk_kompl') === '0') setKomplOpen(false) } catch {} }, [])
  function toggleKompl() { setKomplOpen(v => { try { localStorage.setItem('u2b_rsk_kompl', v ? '0' : '1') } catch {}; return !v }) }
  // Тема (слово владельца 29.12.2026: «тёмный стиль есть — светлый тоже сделай»), выбор помнится на устройстве.
  const [light, setLight] = useState(false)
  useEffect(() => { try { setLight(localStorage.getItem('u2b_rsk_theme') === 'light') } catch {} }, [])
  function toggleTheme() { setLight(v => { try { localStorage.setItem('u2b_rsk_theme', v ? 'dark' : 'light') } catch {}; return !v }) }                                // ⚙ настройки калькулятора — по кнопке в углу
  const [picking, setPicking] = useState(false)                                  // «Остатки склад»: отмечаем детали
  const [marks, setMarks] = useState<Record<string, boolean>>({})                // лист-размер-штука
  const [stage, setStage] = useState<'cut' | 'rem'>('cut')
  const [rl, setRl] = useState<Rem[]>([])
  const [active, setActive] = useState<{ cardId: string; color: string; from: string } | null>(null)
  const [pay, setPay] = useState('none')
  const [ask, setAsk] = useState(false)
  const armAt = useRef(0)
  const busy = useRef(false)
  const [sending, setSending] = useState(false)
  const keyRef = useRef('')
  const [defOpen, setDefOpen] = useState<string | null>(null)
  // «Заказы на раскрой» сворачиваются кнопкой, выбор помнится на устройстве; карточки внутри — тоже по нажатию.
  const [inboxOpen, setInboxOpen] = useState(true)
  const [cardOpen, setCardOpen] = useState<Record<string, boolean>>({})
  useEffect(() => { try { if (localStorage.getItem('u2b_rsk_inbox') === '0') setInboxOpen(false) } catch {} }, [])
  function toggleInbox() { setInboxOpen(v => { try { localStorage.setItem('u2b_rsk_inbox', v ? '0' : '1') } catch {}; return !v }) }
  const [defAlloc, setDefAlloc] = useState<Record<string, Alloc[]>>({})
  const [defName, setDefName] = useState<Record<string, string>>({})
  const [tktOpen, setTktOpen] = useState<string | null>(null)
  // «Заказы» (слово владельца 29.12.2026): открытые карточки мастера — правка и пересчёт раскроя.
  const [ordOpen, setOrdOpen] = useState(false)
  const [ordCard, setOrdCard] = useState<string | null>(null)
  const [qDraft, setQDraft] = useState<Record<string, string>>({})
  const [addF, setAddF] = useState<{ cardId: string; color: string; name: string; cm: string; qty: string } | null>(null)
  const [recutAsk, setRecutAsk] = useState<string | null>(null)
  const [undoAsk, setUndoAsk] = useState<string | null>(null)
  const focusAfter = useRef<string | null>(null)
  const warnRef = useRef<HTMLDivElement>(null)
  const cutRef = useRef<HTMLDivElement>(null)
  const remRef = useRef<HTMLDivElement>(null)

  const sheets: { key: string; size: string; qty: number }[] = S?.sheets || []
  const colors = useMemo(() => { const m = new Map<string, number>(); sheets.forEach(s => m.set(s.key, (m.get(s.key) || 0) + s.qty)); return Array.from(m.entries()).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]) }, [sheets])
  const stockOf = (c: string, z: string) => sheets.find(s => s.key === c && s.size === z)?.qty || 0
  const qtyOf = (k: string) => colors.find(c => c[0] === k)?.[1] || 0
  const otherColors = colors.filter(([k]) => !MAIN_COLORS.includes(k))
  const shownColors: [string, number][] = [...MAIN_COLORS.map(k => [k, qtyOf(k)] as [string, number]), ...otherColors.filter(([k]) => allColors || k === color)]
  useEffect(() => { if (!color && colors.length) setColor(MAIN_COLORS.find(k => qtyOf(k) > 0) || colors[0][0]) }, [colors, color])   // eslint-disable-line react-hooks/exhaustive-deps
  const std: Std[] = useMemo(() => (S?.standards || []).map((t: any) => ({ name: t.name, w: Math.round(Number(t.cm) * 10) })), [S])
  const kompl: Std[] = useMemo(() => std.filter(t => !/^изделие/i.test(t.name)).sort((a, b) => komplRank(a.name) - komplRank(b.name) || a.name.localeCompare(b.name, 'ru')), [std])
  const rowTitle = (r: Row) => r.name || (r.kind ? `${r.kind} ${ralLabel(color)}` : '')
  // Комплектующее — в первую пустую строку (иначе новой строкой), курсор сразу в количество
  function addKompl(t: Std) {
    const cm = String(t.w / 10), empty = rows.find(r => !r.name && !r.kind && !Number(r.cm) && !parseInt(r.qty))
    const id = empty ? empty.id : ++seqRef.current
    focusAfter.current = `[data-rsk="qty-${id}"]`
    setRows(rs => empty ? rs.map(r => r.id === id ? { ...r, kind: t.name, cm, manual: false, price: '' } : r) : [...rs, { ...blank(id), kind: t.name, cm }])
    if (plan) resetPlan()
  }
  const cags: any[] = S?.contragents || []
  const contact = cags.find(c => c.id === contactId)
  const prices = { retail: Number(S?.prices?.retail) || 70, opt: Number(S?.prices?.opt) || 60, spec: Number(S?.prices?.spec) || 0 }
  // Кнопки типа цены (слово владельца 30.12.2026: «спец 55 убери, только оставь эти») — только «Розн»; цену клиента по его типу программа ставит сама, руками — в поле ₸/см
  const ptypes = (['retail'] as const)
  const curPT = retail ? 'retail' : (contact?.priceType || 'retail')
  useEffect(() => { if (!active) setPerCm(String((prices as any)[curPT] || prices.retail)) }, [curPT, S])   // eslint-disable-line react-hooks/exhaustive-deps
  const costCm = (z: string) => z === '2.5' ? Number(S?.costs?.per25) || 0 : Number(S?.costs?.per2) || 0
  const wh = whSel && !active
  const who = () => wh ? 'На склад' + (comment ? ' · ' + comment : '') : active ? active.from + (comment ? ' · ' + comment : '') : retail ? 'Розничный' + (comment ? ' · ' + comment : '') : (contact?.name || '—') + (comment ? ' · ' + comment : '')

  const perCmN = Number(perCm) || 0
  const priceOf = (r: Row) => r.manual ? Math.max(0, Number(r.price) || 0) : (Number(r.cm) > 0 ? Math.round(Math.max(0, Number(r.cm)) * perCmN) : 0)
  const sumOf = (r: Row) => priceOf(r) * Math.max(0, Number(r.qty) || 0)
  const grand = rows.reduce((s, r) => s + sumOf(r), 0)

  function warn(msg: string) { setWarnMsg(msg); if (msg) setTimeout(() => warnRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 30) }
  function flash(m: string) { setToast(m); setTimeout(() => setToast(t => t === m ? '' : t), 5000) }
  const stopPick = () => { setPicking(false); setMarks({}) }
  const resetPlan = () => { setPlan(null); setStage('cut'); setRl([]); setAsk(false); stopPick() }

  useEffect(() => {
    const sel = focusAfter.current; if (!sel) return; focusAfter.current = null
    const el = document.querySelector<HTMLInputElement>(sel)
    if (el) { el.focus(); el.select(); el.closest('.rsk-row')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
  }, [rows])
  const setRow = (id: number, patch: Partial<Row>) => { setRows(rs => rs.map(r => r.id === id ? { ...r, ...patch } : r)); if (plan) resetPlan() }
  const addRow = () => setRows(rs => [...rs, newRow()])
  const delRow = (id: number) => { setRows(rs => rs.filter(r => r.id !== id)); if (plan) resetPlan() }
  function focusNext(id: number, field: 'cm' | 'qty') {
    const i = rows.findIndex(r => r.id === id); if (i < 0) return
    let sel: string
    if (field === 'cm') sel = `[data-rsk="qty-${id}"]`
    else if (rows[i + 1]) sel = `[data-rsk="cm-${rows[i + 1].id}"]`
    else { const nr = newRow(); focusAfter.current = `[data-rsk="cm-${nr.id}"]`; setRows(rs => [...rs, nr]); return }
    const el = document.querySelector<HTMLInputElement>(sel)
    if (el) { el.focus(); el.select(); el.closest('.rsk-row')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
  }
  function navKey(e: React.KeyboardEvent, id: number, field: 'cm' | 'qty' | 'price') {
    if (e.key === 'Enter' || e.key === ' ' || e.key === '*') { e.preventDefault(); focusNext(id, field === 'price' ? 'qty' : field) }
  }
  function clearAll() { setRows([newRow(), newRow(), newRow(), newRow()]); setActive(null); resetPlan(); warn('') }

  const settings = () => settingsOf({ sheetLen, gap, tol, grow, useful })
  const getRows = (): CutItem[] => rows.map(r => ({ w: Number(r.cm) || 0, q: Math.max(0, parseInt(r.qty) || 0) })).filter(r => r.w > 0 && r.q > 0)

  function startCalc() {
    warn('')
    const s = settings(), items = getRows()
    if (!items.length) { warn('Заполните хотя бы одну строку: длина (см) и количество (шт).'); return }
    const tooLong = items.filter(r => Math.round(r.w * 10) > s.SL)
    if (tooLong.length) { warn(`Не помещается на лист ${cmOf(s.SL)} см: ` + Array.from(new Set(tooLong.map(r => r.w + ' см'))).join(', ')); return }
    items.forEach((it, i) => it.color = SEG_COLORS[i % SEG_COLORS.length])
    setPlan({ items, sheets: solveGroup(items, s.SL / 10, s.GAP / 10, null), title: '1. РАСКЛАДКА', adjust: false, s, stock: items.map(() => 0) }); setStage('cut'); setAsk(false); stopPick()
    setTimeout(() => cutRef.current?.scrollIntoView({ behavior: 'smooth' }), 30)
  }
  function workRemnants(mix: boolean) {
    if (!plan) { warn('Сначала нажмите «Рассчитать раскрой».'); return }
    const s = settings(); let sh = plan.sheets
    if (mix) { const m = mixSheets(plan.items, plan.sheets, s); sh = m.sheets; warn(m.warn) }
    setPlan({ ...plan, sheets: sh, title: mix ? '2.3 С ПЕРЕСТАНОВКОЙ' : '2. РАБОТА ПО ОСТАТКАМ', adjust: true, mix, s }); setStage('cut'); setAsk(false); stopPick()
    setTimeout(() => cutRef.current?.scrollIntoView({ behavior: 'smooth' }), 30)
  }

  // ── ОСТАТКИ СКЛАД: отмеченные детали сделают из старых кусков — лист на них не идёт, себестоимость 0 ──
  const markN = Object.values(marks).filter(Boolean).length
  const stockList = plan ? plan.items.map((it, i) => ({ w: it.w, n: plan.stock[i], i })).filter(x => x.n > 0) : []
  const stockTxt = stockList.map(x => `${String(x.w).replace('.', ',')} см × ${x.n}`).join(' · ')
  function relayout(items: CutItem[], sheets: CutPattern[], stock: number[]) {
    let sh = sheets
    if (plan!.mix) { const m = mixSheets(items, sheets, plan!.s); sh = m.sheets; warn(m.warn) } else warn('')
    setPlan({ ...plan!, items, sheets: sh, stock }); setStage('cut'); setAsk(false); stopPick()
  }
  function markSize(ii: number) {           // размер в подписи — отметить или снять все его штуки
    const keys = (view || []).flatMap((sh, i) => sh.cuts[ii].map((_, k) => `${i}-${ii}-${k}`))
    const on = !keys.every(k => marks[k])
    setMarks(m => ({ ...m, ...Object.fromEntries(keys.map(k => [k, on])) }))
  }
  function applyPick() {
    if (!plan || !markN) return
    const off = plan.sheets.map(() => plan.items.map(() => 0))
    Object.entries(marks).forEach(([k, on]) => { if (on) { const [i, ii] = k.split('-').map(Number); off[i][ii]++ } })
    const r = withoutPieces(plan.items, plan.sheets, off, plan.s)
    relayout(r.items, r.sheets, plan.stock.map((n, ii) => n + off.reduce((a, o) => a + o[ii], 0)))
    setTimeout(() => cutRef.current?.scrollIntoView({ behavior: 'smooth' }), 30)
  }
  function dropPick() {
    if (!plan) return
    const items = plan.items.map((it, i) => ({ ...it, q: it.q + plan.stock[i] }))
    relayout(items, solveGroup(items, plan.s.SL / 10, plan.s.GAP / 10, null), items.map(() => 0))
  }

  const view = useMemo(() => plan ? sheetViews(plan.items, plan.sheets, plan.s, plan.adjust) : null, [plan])
  const totals = useMemo(() => {
    if (!view || !plan) return null
    return { n: view.length, SL: plan.s.SL, zero: view.filter(x => x.rem === 0).length, good: view.reduce((a, x) => a + x.good, 0), scrap: view.reduce((a, x) => a + x.scrap, 0), dirty: view.filter(x => x.scrap > 0).length }
  }, [view, plan])
  // остатки листа (от 4 см) — одинаковые в одну группу; меньше 4 см — мусор
  const tailOf = (sh: any) => sh.kind === 'plain' ? sh.rem : sh.scrap
  const trash = useMemo(() => (view || []).map(tailOf).filter((t: number) => t > 0 && t < MIN_KEEP), [view])
  useEffect(() => {
    if (!view) { setRl([]); return }
    const out: Rem[] = []
    view.forEach((sh, k) => { const t = tailOf(sh); [...sh.pieces, ...(t >= MIN_KEEP ? [t] : [])].forEach(w => { const g = out.find(x => x.w === w); if (g) { g.cnt++; g.ks.push(k) } else out.push({ ks: [k], w, cnt: 1, alloc: [], keep: false, keepRest: false }) }) })
    setRl(out)
  }, [view])
  const setRem = (i: number, patch: Partial<Rem>) => setRl(rs => rs.map((r, k) => { if (k !== i) return r; const n = { ...r, ...patch }; if (rFree(n) < MIN_KEEP) n.keepRest = false; return n }))

  function remOut() {
    const made: Alloc[] = [], keptW: number[] = []; let scrapRem = 0
    rl.forEach(r => {
      const c = r.cnt || 1
      if (r.keep) { for (let i = 0; i < c; i++) keptW.push(r.w); return }
      r.alloc.forEach(a => made.push({ name: a.name, w: a.w, n: a.n * c, custom: a.custom }))
      const fr = rFree(r)
      if (fr > 0) { if (r.keepRest && fr >= MIN_KEEP) { for (let i = 0; i < c; i++) keptW.push(fr) } else scrapRem += fr * c }
    })
    return { made, keptW, scrapRem }
  }

  // Себестоимость для чека «Производство»: ₸ за 1 см листа (лист 2 м и 2,5 м — свои, задаются в кабинете мастера).
  function finOf() {
    const p = plan!, cc = costCm(size), SLm = p.s.SL, N = view!.length, ro = remOut()
    const cutsMm = sum(view!.map(sh => sum(sh.cuts.map(a => sum(a))))), remMm = sum(rl.map(r => r.w * (r.cnt || 1))), trashMm = sum(trash)
    const gapMm = Math.max(0, N * SLm - cutsMm - remMm - trashMm)
    const stockMm = sum(ro.made.map(m => m.w * m.n)), keptMm = sum(ro.keptW), scrapMm = trashMm + ro.scrapRem + gapMm
    const C = (mm: number) => Math.round(mm / 10 * cc)
    return { cc, sheets: N, sheetOne: Math.round(SLm / 10 * cc), sheetCost: C(N * SLm), stockMm, stock: C(stockMm), keptMm, kept: C(keptMm), scrapMm, scrap: C(scrapMm), detail: C(cutsMm) }
  }
  function cutLabels() {
    const p = plan!
    const txt = view!.map((sh, k) => {
      const m: Record<number, number> = {}; sh.cuts.forEach(a => a.forEach(l => m[l] = (m[l] || 0) + 1))
      const rr = rl.filter(r => r.ks.includes(k)).map(r => { if (r.keep) return 'ост. ' + cmOf(r.w) + ' в отложенные'; const fr = rFree(r); return 'из ост. ' + cmOf(r.w) + ': ' + r.alloc.map(a => a.name + ' ' + cmOf(a.w) + '×' + a.n).join(', ') + (fr > 0 ? (r.keepRest && fr >= MIN_KEEP ? ', ост. ' + cmOf(fr) + ' в отложенные' : ', ' + cmOf(fr) + ' списать') : '') })
      return Object.entries(m).sort((a, b) => +b[0] - +a[0]).map(([l, n]) => cmOf(+l) + '×' + n).join(' + ') + (sh.rem === 0 ? ' · в ноль' : '') + (rr.length ? ' → ' + rr.join('; ') : '')
    })
    const g: { t: string; a: number; b: number }[] = []
    txt.forEach((t, i) => { const x = g[g.length - 1]; if (x && x.t === t && x.b === i - 1) x.b = i; else g.push({ t, a: i, b: i }) })
    void p
    return g.map(x => (x.a === x.b ? 'Л' + (x.a + 1) : `Л${x.a + 1}–${x.b + 1} (×${x.b - x.a + 1})`) + ': ' + x.t)
  }

  function onAccept() {
    if (!plan || !view) return
    if (!color) { warn('Выберите цвет листа.'); return }
    if (!wh && !active && retail && !comment.trim()) { warn('Розничный клиент: впишите имя в комментарий.'); return }
    if (!wh && !active && !retail && !contactId) { warn('Выберите клиента или нажмите «Розничный».'); return }
    const have = stockOf(color, size)
    if (have < view.length) { warn(`Листов ${ralLabel(color)} ${SZ[size]} не хватает: на складе ${have}, нужно ${view.length}.`); return }
    if (stage === 'cut' && rl.length) { warn(''); setStage('rem'); setTimeout(() => remRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30); return }
    const bad = rl.find(r => !rDone(r))
    if (bad) { warn(`Обработайте остаток: ${bad.cnt > 1 ? 'Листы ' + rng(bad.ks) : 'Лист ' + (bad.ks[0] + 1)} · ${cmOf(bad.w)} см — изделие или «В отложенные».`); remRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return }
    warn(''); if (!keyRef.current) keyRef.current = `rs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setAsk(true); armAt.current = Date.now()
  }

  async function doLaunch() {
    if (!plan || !view || busy.current || Date.now() - armAt.current < 500) return
    busy.current = true; setSending(true)
    try {
      const ro = remOut(), fin = finOf(), t = nowTxt()
      const lines = rows.filter(r => Number(r.cm) > 0 && parseInt(r.qty) > 0).map(r => ({ cm: Number(r.cm), q: parseInt(r.qty), price: priceOf(r), name: rowTitle(r), kind: r.kind || '' }))
      const toStockMap = new Map<string, { name: string; cm: number; qty: number }>()
      ro.made.forEach(m => { const k = m.name + '|' + m.w; const x = toStockMap.get(k); if (x) x.qty += m.n; else toStockMap.set(k, { name: m.name, cm: m.w / 10, qty: m.n }) })
      const defMap = new Map<number, number>(); ro.keptW.forEach(w => defMap.set(w, (defMap.get(w) || 0) + 1))
      const tkt = { who: who(), cutter: worker?.name || '', date: t.date, time: t.time, color: ralLabel(color), size, perCm: perCmN, pay, src: active?.cardId || '', lines, fin, cut: cutLabels(), made: ro.made, keptW: ro.keptW, stock: stockList.map(x => ({ cm: x.w, q: x.n })) }
      // ОТВЕТ НЕ ДОШЁЛ — ЭКРАН НЕ ВИСИТ (30.12.2026: раскрой РС-0002-301226 записался за секунду, а телефон минуту
      // показывал «Запускаю…» — ответ потерялся в мобильной сети). Ждём не дольше 25 с, потом сами спрашиваем сервер,
      // есть ли раскрой с нашим ключом операции; есть — это успех, нет — можно нажать ещё раз (тот же ключ, дубля не будет).
      const req = raskroyLaunch({
        color, size, sheets: view.length, cardId: active?.cardId,
        contactId: !wh && !active && !retail ? contactId : undefined, toWarehouse: wh,
        clientName: wh ? '' : active ? active.from : retail ? comment.trim() : (contact?.name || ''),
        comment: wh ? comment.trim() : active || retail ? '' : comment.trim(), pricePerCm: perCmN, payment: wh ? 'none' : pay,
        rows: lines.map(l => ({ cm: l.cm, qty: l.q, price: Math.round(l.price / l.cm * 1e6) / 1e6, ...(l.kind ? { name: l.kind } : {}) })),
        fromStock: stockList.map(x => ({ name: lines[x.i]?.kind || (active ? lines[x.i]?.name : '') || '', cm: x.w, qty: x.n })),
        toStock: Array.from(toStockMap.values()), deferred: Array.from(defMap.entries()).map(([w, n]) => ({ cm: w / 10, qty: n })),
        plan: { tkt }, clientKey: keyRef.current, workerId: worker?.id,
      })
      const LOST = { ok: false, data: {}, error: '', status: -1 } as Awaited<typeof req>
      let res = await Promise.race([req, new Promise<Awaited<typeof req>>(r => setTimeout(() => r(LOST), 25000))])
      if (!res.ok && (res.status === 0 || res.status === -1)) {
        // сеть оборвалась или ответ не пришёл: смотрим, записался ли раскрой с нашим ключом
        const d = await raskroyState()
        const got: any = (d?.runs || []).find((r: any) => r.plan?.clientKey === keyRef.current && !r.undone)
        if (d && !d.error) setS(d)
        if (got) res = { ok: true, data: { id: got.id, number: got.number, cardId: got.cardId, prodNumber: got.plan?.prodNumber || '' }, status: 200 }
        else { warn('Связь прервалась, раскрой НЕ записан. Нажмите «✓ Да, запустить» ещё раз — второй раз он не запишется.'); return }
      }
      if (!res.ok) { warn(res.error || 'Не удалось запустить'); setAsk(false); return }
      keyRef.current = ''
      flash(`✓ ${res.data.number} запущен${res.data.cardId ? ' · заказ мастеру ' + res.data.cardId : ''}${res.data.prodNumber ? ' · в запас ' + res.data.prodNumber : ''}`)
      setRows([newRow(), newRow(), newRow(), newRow()]); setActive(null); setComment(''); setPay('none'); resetPlan()
      await load(); setTktOpen(res.data.id)
    } finally { busy.current = false; setSending(false) }
  }

  function takeCard(c: any, g: any) {
    if (!stockOf(g.color, '2') && !stockOf(g.color, '2.5')) { warn(`Листов цвета ${ralLabel(g.color)} на складе нет.`); return }
    setActive({ cardId: c.id, color: g.color, from: c.from || c.id }); setColor(g.color); setSize(stockOf(g.color, '2') ? '2' : '2.5'); setComment('')
    setRows(g.rows.map((p: any) => { const izd = /^изделие/i.test(p.name); const piece = izd ? p.price * p.cm : p.price
      return { id: ++seqRef.current, cm: String(p.cm), qty: String(p.qty), price: piece > 0 ? String(Math.round(piece)) : '', manual: piece > 0, name: p.name } }))
    resetPlan(); warn(''); window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // Из запаса: позиция заказа закрывается готовым товаром со склада Нипы (или возвращается в раскрой).
  async function stockGo(cardId: string, posIds: string[], on: boolean) {
    if (busy.current) return; busy.current = true; setSending(true)
    try {
      const res = await raskroyStock({ cardId, posIds, on, workerId: worker?.id })
      if (!res.ok) { warn(res.error || 'Не удалось'); return }
      const d: any = res.data || {}
      warn(d.short?.length ? `В запасе нет: ${d.short.join(', ')}` : '')
      if (d.done?.length) flash(on ? `📦 Из запаса: ${d.done.join('; ')}` : `↩ Снова в раскрой: ${d.done.join('; ')}`)
      if (active?.cardId === cardId) { setActive(null); clearAll() }
      await load()
    } finally { busy.current = false; setSending(false) }
  }

  async function defGo(d: any, mode: 'stock' | 'sale') {
    const alloc = defAlloc[d.id] || []
    if (!alloc.length) { warn(`Отложенный ${cmOf(d.cm * 10)} см: сначала выберите изделие.`); return }
    const name = (defName[d.id] || '').trim()
    if (mode === 'sale' && !name) { warn('Для продажи впишите клиента.'); return }
    if (busy.current) return; busy.current = true; setSending(true)
    try {
      const res = await raskroyDeferred({ id: d.id, mode, items: alloc.map(a => ({ name: a.name, cm: a.w / 10, qty: a.n * d.qty })), clientName: name, pricePerCm: perCmN, payment: pay, workerId: worker?.id })
      if (!res.ok) { warn(res.error || 'Не удалось'); return }
      warn(''); flash(mode === 'stock' ? `✓ В запас деталей · ${res.data.ref}` : `✓ В продажу · заказ мастеру ${res.data.ref}`)
      setDefOpen(null); await load()
    } finally { busy.current = false; setSending(false) }
  }

  async function doUndo(id: string) {
    if (busy.current) return; busy.current = true; setSending(true)
    try { const res = await raskroyUndo(id, worker?.id); setUndoAsk(null); if (!res.ok) { warn(res.error || 'Не удалось отменить'); return } flash(`↩ ${res.data.number} отменён — листы вернулись на склад`); await load() }
    finally { busy.current = false; setSending(false) }
  }

  // ── «Заказы»: правка карточки мастера и пересчёт ──
  async function ordGo(body: any, okMsg?: string) {
    if (busy.current) return null; busy.current = true; setSending(true)
    try {
      const res = await raskroyOrder({ ...body, workerId: worker?.id })
      if (!res.ok) { warn(res.error || 'Не удалось'); return null }
      warn(''); if (okMsg) flash(okMsg)
      if (active?.cardId === body.cardId) { setActive(null); clearAll() }
      await load(); return res.data
    } finally { busy.current = false; setSending(false) }
  }
  function saveQty(c: any, p: any) {
    const v = qDraft[p.posId]; if (v == null) return
    const n = parseInt(v); setQDraft(d => { const x = { ...d }; delete x[p.posId]; return x })
    if (!(n > 0) || n === p.qty) return
    ordGo({ cardId: c.id, op: 'qty', posId: p.posId, qty: n }, `✏️ ${p.name}: ${p.qty} → ${n} шт`)
  }
  function delPos(c: any, p: any) {
    if (!window.confirm(`Убрать из заказа ${c.id}: «${p.name}» — ${p.qty} шт?`)) return
    ordGo({ cardId: c.id, op: 'del', posId: p.posId }, `🗑 Убрано: ${p.name}`)
  }
  async function addPos() {
    const a = addF; if (!a) return
    const cm = Number(a.cm), qty = parseInt(a.qty)
    if (!a.color) { warn('Выберите цвет новой позиции.'); return }
    if (!(cm > 0)) { warn('Впишите размер в см.'); return }
    if (!(qty > 0)) { warn('Впишите количество.'); return }
    const d = await ordGo({ cardId: a.cardId, op: 'add', color: a.color, name: a.name, cm, qty, pricePerCm: perCmN }, '➕ Добавлено в заказ')
    if (d) setAddF({ ...a, cm: a.name === 'Изделие' ? '' : a.cm, qty: '' })
  }
  function cutOrder(c: any, g: any) { setOrdOpen(false); takeCard({ id: c.id, from: c.from || c.id }, { color: g.color, rows: g.fresh }) }
  async function recut(c: any, g: any) {
    if (Date.now() - armAt.current < 500) return
    const d: any = await ordGo({ cardId: c.id, op: 'recut', color: g.color })
    setRecutAsk(null)
    if (!d) return
    flash(`♻ Раскрой ${(d.undone || []).join(', ')} отменён — листы на складе, заказ ${c.id} режем заново`)
    if (d.rows?.length) { setOrdOpen(false); takeCard({ id: c.id, from: d.card?.from || c.from || c.id }, { color: g.color, rows: d.rows }) }
  }

  function printTicket(id: string) {
    document.querySelectorAll('.rsk-tkts').forEach(el => el.removeAttribute('data-print'))
    document.querySelector(`.rsk-tkts[data-id="${id}"]`)?.setAttribute('data-print', '1')
    window.print()
  }

  const ro = plan && stage === 'rem' ? remOut() : null
  const deferred: any[] = S?.deferred || []
  const inbox: any[] = S?.inbox || []
  const runs: any[] = S?.runs || []
  const staff: any[] = S?.staff || []
  const orders: any[] = S?.orders || []

  // Экран «Кто за раскроем?»: пока работник не выбран, раскрой не открывается — его имя уходит в раскрой и карточку.
  if (S && (pickWorker || (!worker && staff.length > 0))) {
    return (
      <div className={'rsk-body' + (light ? ' light' : '')}>
        <style dangerouslySetInnerHTML={{ __html: CSS_ALL }} />
        <div className="rsk-app" style={{ maxWidth: 520 }}>
          <div className="rsk-title">ПРИЁМКА · РАСКРОЙ</div>
          <div className="rsk-subtitle" style={{ fontSize: 17, color: 'var(--tx2)', fontWeight: 800, textAlign: 'center' }}>Кто за раскроем?</div>
          {staff.length === 0 && <div className="rsk-card" style={{ textAlign: 'center', color: 'var(--mut)' }}>Работники Нипы ещё не заведены — добавьте их в админке (Сотрудники).</div>}
          {staff.map((e: any) => {
            const on = worker?.id === e.id
            return (
              <button key={e.id} onClick={() => chooseWorker({ id: e.id, name: e.name })} className="rsk-btn"
                style={{ height: 'auto', padding: '18px 16px', justifyContent: 'flex-start', fontSize: 19, background: on ? '#2563eb' : 'var(--card)', color: on ? '#fff' : 'var(--tx)', border: on ? 'none' : '1.5px solid var(--line)' }}>
                <span style={{ fontSize: 22 }}>👤</span>
                <span style={{ flex: 1, textAlign: 'left' }}>{e.name}</span>
                {e.position && <span style={{ fontSize: 12.5, fontWeight: 600, color: on ? '#dbeafe' : 'var(--mut)' }}>{e.position}</span>}
              </button>
            )
          })}
          {worker && <button className="rsk-small" style={{ width: '100%', marginTop: 4 }} onClick={() => setPickWorker(false)}>Отмена</button>}
        </div>
      </div>
    )
  }

  return (
    <div className={'rsk-body' + (light ? ' light' : '')}>
      <style dangerouslySetInnerHTML={{ __html: CSS_ALL }} />
      <div className="rsk-app">
        <div className="rsk-top">
          <div className="rsk-title">ПРИЁМКА · РАСКРОЙ</div>
          <button type="button" className="rsk-gear" onClick={toggleTheme} aria-label={light ? 'Тёмная тема' : 'Светлая тема'} title={light ? 'Тёмная тема' : 'Светлая тема'}>{light ? '🌙' : '☀'}</button>
          <button type="button" className={'rsk-gear' + (setOpen ? ' on' : '')} onClick={() => setSetOpen(v => !v)} aria-label="Настройки раскроя" title="Настройки раскроя">⚙</button>
        </div>
        <div className="rsk-subtitle">склад листов Нипы · {worker
          ? <button onClick={() => setPickWorker(true)} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 }}><b style={{ color: 'var(--tx2)' }}>👤 {worker.name}</b> <span style={{ textDecoration: 'underline' }}>сменить</span></button>
          : userName}</div>
        {setOpen && <div className="rsk-card">
          <div className="rsk-dhd" style={{ marginBottom: 8 }}><b>⚙ Настройки</b><button type="button" className="rsk-small" onClick={() => setSetOpen(false)}>Закрыть</button></div>
          <div className="rsk-settings5">
            <div className="rsk-field"><label>Лист, см</label><input type="number" value={sheetLen} min={1} onChange={e => setSheetLen(e.target.value)} inputMode="decimal" /></div>
            <div className="rsk-field"><label>Зазор, см</label><input type="number" value={gap} min={0} step={0.1} onChange={e => setGap(e.target.value)} inputMode="decimal" /></div>
            <div className="rsk-field"><label>Допуск, мм</label><input type="number" value={tol} min={0} max={20} step={1} onChange={e => setTol(e.target.value)} inputMode="numeric" title="на столько можно изменить размер детали. Больше калькулятор не режет" /></div>
            <div className="rsk-field"><label>Расширять, мм</label><input type="number" value={grow} min={0} max={50} step={1} onChange={e => setGrow(e.target.value)} inputMode="numeric" title="остаток меньше этого не режем, а раскидываем по деталям — лист уходит в ноль" /></div>
            <div className="rsk-field"><label>Полезный, см</label><input type="text" value={useful} onChange={e => setUseful(e.target.value)} title="какие остатки нужны в дело. Несколько — через запятую: 8, 9, 11. Дробные — через точку: 8.5" /></div>
          </div>
          <div className="rsk-note" style={{ marginTop: 6 }}>Enter или пробел — переход к следующему полю.</div>
        </div>}
        {loadErr && <div className="rsk-warn">{loadErr} <button className="rsk-small" onClick={load}>↻ Повторить</button></div>}
        {!S && !loadErr && <div className="rsk-note" style={{ textAlign: 'center', marginBottom: 12 }}>⏳ Загружаю склад листов…</div>}
        {S && <button type="button" className={'rsk-btn rsk-ordbtn' + (ordOpen ? ' on' : '')} onClick={() => setOrdOpen(v => !v)}>📋 Заказы{orders.length ? <span className="rsk-dcnt">{orders.length}</span> : null}<span className="rsk-foldlbl">{ordOpen ? 'закрыть ▴' : 'открыть ▾'}</span></button>}
        {toast && <div className="rsk-ok">{toast}</div>}

        {/* «Заказы»: все открытые карточки мастера — правка позиций и пересчёт раскроя */}
        {ordOpen && <div className="rsk-card">
          <div className="rsk-dhd"><b>Заказы мастера</b><span style={{ color: 'var(--mut)', fontSize: 12.5 }}>ещё не выпущены</span></div>
          {!orders.length && <div className="rsk-note">Открытых заказов нет.</div>}
          {orders.map(c => { const open = ordCard === c.id, nPos = c.colors.reduce((a: number, g: any) => a + g.rows.length, 0) + c.other.length
            const flag = c.colors.some((g: any) => g.status === 'new' || g.status === 'over') ? 'есть изменения' : c.colors.some((g: any) => g.status === 'none' && g.fresh.length) ? 'не раскроен' : c.colors.length ? 'раскроен' : ''
            return <div key={c.id} style={{ marginTop: 8 }}>
              <button type="button" className="rsk-fold rsk-cardhd" onClick={() => { setOrdCard(open ? null : c.id); setRecutAsk(null) }}>
                <span><b>{c.id}</b> · {c.from || '—'}<small style={{ display: 'block', color: 'var(--mut)', fontSize: 12.5, fontWeight: 500 }}>{c.colors.map((g: any) => ralLabel(g.color)).join(' · ') || 'без раскроя'} · {nPos} поз. · {fmt(c.total)} ₸{flag ? ' · ' + flag : ''}</small></span>
                <span className="rsk-foldlbl">{open ? '▴' : '▾'}</span>
              </button>
              {open && <div>
                {c.comment && <div className="rsk-note" style={{ marginTop: 6 }}>{c.comment}</div>}
                {c.colors.map((g: any) => { const rk = c.id + '|' + g.color, sheets = g.runs.reduce((a: number, r: any) => a + (Number(r.sheets) || 0), 0)
                  return <div key={g.color} className="rsk-ogrp" style={{ display: 'block' }}>
                    <div className="rsk-ghd">
                      <span><RalTag k={g.color} /> · {g.rows.length} поз.</span>
                      <span style={{ fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap', color: g.status === 'done' ? 'var(--ok)' : g.status === 'none' ? 'var(--mut)' : 'var(--warn)' }}>
                        {g.status === 'done' ? 'раскроено ' + g.runs.map((r: any) => r.number).join(', ') : g.status === 'none' ? (g.fresh.length ? 'не раскроено' : '📦 всё из запаса') : g.status === 'new' ? 'новое: ' + g.newQty + ' шт' : 'раскроено больше на ' + g.over + ' шт'}</span>
                    </div>
                    {g.rows.map((p: any) => <div key={p.posId} className="rsk-prow">
                      <span className="rsk-pname">{p.name}{p.fromStock > 0 ? <small style={{ color: 'var(--ok)' }}>📦 из запаса {p.fromStock}</small> : null}{g.fresh.find((x: any) => x.posId === p.posId) && g.status === 'new' ? <small style={{ color: 'var(--warn)' }}>не раскроено {g.fresh.filter((x: any) => x.posId === p.posId).reduce((a: number, x: any) => a + x.qty, 0)} шт</small> : null}</span>
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="rsk-qin" type="number" inputMode="numeric" min={1} value={qDraft[p.posId] ?? String(p.qty)} aria-label={'Количество ' + p.name}
                          onChange={e => setQDraft(d => ({ ...d, [p.posId]: e.target.value }))} onFocus={e => e.target.select()}
                          onBlur={() => saveQty(c, p)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
                        <span style={{ fontSize: 12, color: 'var(--mut)' }}>шт</span>
                        <button type="button" className="rsk-small" disabled={sending} onClick={() => delPos(c, p)} aria-label={'Убрать ' + p.name}>🗑</button>
                      </span>
                    </div>)}
                    {g.status === 'none' && g.fresh.length > 0 && <button type="button" className="rsk-btn rsk-ocut" disabled={sending} onClick={() => cutOrder(c, g)}>✂ Взять в раскрой · {g.fresh.reduce((a: number, r: any) => a + r.qty, 0)} шт</button>}
                    {g.status === 'new' && <><button type="button" className="rsk-btn rsk-ocut" disabled={sending} onClick={() => cutOrder(c, g)}>✂ Раскроить только новое · {g.newQty} шт</button>
                      <div className="rsk-note" style={{ margin: '4px 0 0' }}>Прежний раскрой остаётся. Новое режем отдельным раскроем на этот же заказ.</div></>}
                    {g.status !== 'none' && (recutAsk === rk
                      ? <div className="rsk-confirm" style={{ marginTop: 8 }}>
                          <div style={{ fontWeight: 800, marginBottom: 6 }}>Пересчитать весь заказ {ralLabel(g.color)}?</div>
                          <div className="rsk-note" style={{ margin: 0 }}>Раскрой {g.runs.map((r: any) => r.number).join(', ')} отменится: {sheets} лист. вернутся на склад, изделия из его остатков снимутся с запаса, отложенное уберётся. Потом весь заказ этого цвета встанет в раскрой заново.</div>
                          <div className="rsk-half" style={{ marginTop: 8 }}><button className="rsk-btn rsk-clear" onClick={() => setRecutAsk(null)}>✕ Нет</button><button className="rsk-btn rsk-del2" disabled={sending} onClick={() => recut(c, g)}>✓ Да, пересчитать</button></div>
                        </div>
                      : <button type="button" className="rsk-small" style={{ width: '100%', marginTop: 8 }} onClick={() => { setRecutAsk(rk); armAt.current = Date.now() }}>♻ Пересчитать весь заказ</button>)}
                  </div> })}
                {c.other.length > 0 && <div className="rsk-ogrp" style={{ display: 'block' }}>
                  <div className="rsk-ghd"><span>Без раскроя (товар со склада)</span></div>
                  {c.other.map((p: any) => <div key={p.posId} className="rsk-prow">
                    <span className="rsk-pname">{p.name}</span>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input className="rsk-qin" type="number" inputMode="numeric" min={1} value={qDraft[p.posId] ?? String(p.qty)} aria-label={'Количество ' + p.name}
                        onChange={e => setQDraft(d => ({ ...d, [p.posId]: e.target.value }))} onFocus={e => e.target.select()}
                        onBlur={() => saveQty(c, p)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
                      <span style={{ fontSize: 12, color: 'var(--mut)' }}>{p.unit}</span>
                      <button type="button" className="rsk-small" disabled={sending} onClick={() => delPos(c, p)} aria-label={'Убрать ' + p.name}>🗑</button>
                    </span>
                  </div>)}
                </div>}
                {addF?.cardId === c.id
                  ? <div className="rsk-rcard" style={{ marginTop: 8 }}>
                      <div className="rsk-stitle">Новая позиция · {fmt(c.perCm)} ₸/см</div>
                      <div className="rsk-chips">{Array.from(new Set([...c.colors.map((g: any) => g.color), ...colors.map(x => x[0])])).slice(0, 12).map((k: string) =>
                        <button key={k} type="button" className={'rsk-chip' + (addF.color === k ? ' on' : '')} onClick={() => setAddF({ ...addF, color: k })}><RalTag k={k} /></button>)}</div>
                      <div className="rsk-chips">
                        <button type="button" className={'rsk-chip' + (addF.name === 'Изделие' ? ' on' : '')} onClick={() => setAddF({ ...addF, name: 'Изделие', cm: '' })}>Изделие · свой см</button>
                        {std.map(t => <button key={t.name} type="button" className={'rsk-chip' + (addF.name === t.name ? ' on' : '')} onClick={() => setAddF({ ...addF, name: t.name, cm: String(t.w / 10) })}>{t.name} <small>{cmOf(t.w)}</small></button>)}
                      </div>
                      <div className="rsk-half" style={{ marginTop: 8 }}>
                        <input id="rsk-add-cm" type="number" step={0.1} inputMode="decimal" placeholder="см" value={addF.cm} disabled={addF.name !== 'Изделие'} onChange={e => setAddF({ ...addF, cm: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') document.getElementById('rsk-add-qty')?.focus() }} aria-label="Размер, см" />
                        <input id="rsk-add-qty" type="number" inputMode="numeric" placeholder="шт" value={addF.qty} onChange={e => setAddF({ ...addF, qty: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') addPos() }} aria-label="Количество" />
                      </div>
                      <div className="rsk-half" style={{ marginTop: 8 }}>
                        <button className="rsk-btn rsk-clear" onClick={() => setAddF(null)}>Закрыть</button>
                        <button className="rsk-btn rsk-ocut" disabled={sending} onClick={addPos}>＋ Добавить</button>
                      </div>
                    </div>
                  : <button type="button" className="rsk-small" style={{ width: '100%', marginTop: 8 }} onClick={() => { setAddF({ cardId: c.id, color: c.colors[0]?.color || color, name: 'Изделие', cm: '', qty: '' }); setTimeout(() => document.getElementById('rsk-add-cm')?.focus(), 50) }}>＋ Добавить позицию</button>}
              </div>}
            </div> })}
        </div>}

        {/* Отложенные остатки — обработать до конца дня */}
        <div className="rsk-card">
          <div className="rsk-dhd"><b>Отложенные остатки</b>{deferred.length
            ? <span className="rsk-dcnt">{deferred.length} · {cmOf(sum(deferred.map(d => d.cm * 10 * d.qty)))} см</span>
            : <span style={{ color: 'var(--ok)', fontSize: 13, fontWeight: 700 }}>пусто — всё обработано</span>}</div>
          {deferred.length > 0 && <div className="rsk-note">Обработайте до конца дня: в запас деталей или в продажу. Остаётся только отход.</div>}
          {deferred.map(d => { const open = defOpen === d.id, alloc = defAlloc[d.id] || [], r = { w: Math.round(d.cm * 10), cnt: d.qty, alloc }, free = rFree(r)
            return <div key={d.id}>
              <div className="rsk-ditem"><div><b>{ralLabel(d.color)} · {cmOf(d.cm * 10)} см{d.qty > 1 ? ' × ' + d.qty : ''}</b><small>{SZ[d.size]} · {new Date(d.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</small></div>
                <button type="button" className="rsk-small" onClick={() => setDefOpen(open ? null : d.id)}>{open ? 'Свернуть' : 'Обработать'}</button></div>
              {open && <div className={'rsk-rcard' + (alloc.length ? ' ok' : '')}>
                <RemEditor r={r} std={std} onWarn={warn} onChange={a => setDefAlloc(x => ({ ...x, [d.id]: a }))} />
                <div className="rsk-note" style={{ margin: '4px 0' }}>{alloc.length ? (free > 0 ? `Остаток ${cmOf(free)} см → отход` : 'В ноль, отхода нет') : 'Выберите изделие из остатка'}</div>
                <input className="rsk-left" placeholder="Для продажи: клиент, телефон" value={defName[d.id] || ''} onChange={e => setDefName(x => ({ ...x, [d.id]: e.target.value }))} aria-label="Клиент для продажи" />
                <div className="rsk-half" style={{ marginTop: 8 }}>
                  <button type="button" className="rsk-btn" disabled={sending} style={{ background: '#059669', color: '#fff' }} onClick={() => defGo(d, 'stock')}>В запас деталей</button>
                  <button type="button" className="rsk-btn" disabled={sending} style={{ background: '#0284c7', color: '#fff' }} onClick={() => defGo(d, 'sale')}>В продажу · {fmt(perCmN)} ₸/см</button>
                </div>
              </div>}
            </div> })}
        </div>

        {/* Заказы на раскрой — карточки, которые мастер принял */}
        <div className="rsk-card">
          <button type="button" className="rsk-dhd rsk-fold" onClick={() => toggleInbox()} disabled={!inbox.length}>
            <b>Заказы на раскрой</b>
            {inbox.length ? <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="rsk-dcnt">{inbox.length}</span><span className="rsk-foldlbl">{inboxOpen ? 'свернуть ▴' : 'показать ▾'}</span></span>
              : <span style={{ color: 'var(--mut2)', fontSize: 13 }} title="придут, когда мастер нажмёт «Принял»">нет</span>}
          </button>
          {inboxOpen && inbox.map(c => { const open = inbox.length === 1 || cardOpen[c.id]; const nPos = c.colors.reduce((s: number, g: any) => s + g.rows.length, 0)
            return <div key={c.id} style={{ marginTop: 8 }}>
            <button type="button" className="rsk-fold rsk-cardhd" onClick={() => setCardOpen(o => ({ ...o, [c.id]: !open }))}>
              <span><b>{c.id}</b> · от {c.from || '—'}{!open && <small style={{ display: 'block', color: 'var(--mut)', fontSize: 12.5, fontWeight: 500 }}>{c.colors.map((g: any) => ralLabel(g.color)).join(' · ')} · {nPos} поз.</small>}</span>
              {inbox.length > 1 && <span className="rsk-foldlbl">{open ? '▴' : '▾'}</span>}
            </button>
            {open && c.colors.map((g: any) => { const toCut = g.rows.filter((p: any) => p.qty - p.fromStock > 0)
              const canAll = !g.done && g.rows.some((p: any) => p.fromStock < p.qty && p.inStock > 0)
              return <div key={g.color} className="rsk-ogrp" style={{ display: 'block' }}>
              <div className="rsk-ghd">
                <span><RalTag k={g.color} /> · {g.rows.length} поз.</span>
                {g.done ? <span style={{ color: 'var(--ok)', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' }}>раскроено</span>
                  : g.allStock ? <span style={{ color: 'var(--ok)', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' }}>📦 всё из запаса</span>
                  : <button type="button" className="rsk-small" onClick={() => takeCard(c, { ...g, rows: toCut.map((p: any) => ({ ...p, qty: p.qty - p.fromStock })) })}>{active?.cardId === c.id && active.color === g.color ? 'В работе' : 'Взять в раскрой'}</button>}
              </div>
              {g.rows.map((p: any) => { const rest = p.qty - p.fromStock
                return <div key={p.posId} className="rsk-prow">
                  <span className="rsk-pname">{p.name} — <b>{p.qty} шт</b>
                    <small>{p.fromStock > 0 ? <span style={{ color: 'var(--ok)' }}>📦 из запаса {p.fromStock}{rest > 0 ? ` · резать ${rest}` : ''}</span>
                      : p.inStock > 0 ? <span>в запасе {p.inStock}</span> : <span style={{ color: 'var(--mut2)' }}>в запасе нет</span>}</small></span>
                  {!g.done && (p.fromStock > 0
                    ? <button type="button" className="rsk-small" onClick={() => stockGo(c.id, [p.posId], false)}>↩ резать</button>
                    : p.inStock > 0 && <button type="button" className="rsk-small rsk-stockbtn" onClick={() => stockGo(c.id, [p.posId], true)}>📦 из запаса</button>)}
                </div> })}
              {canAll && g.rows.filter((p: any) => p.fromStock < p.qty && p.inStock > 0).length > 1 &&
                <button type="button" className="rsk-small rsk-stockbtn" style={{ width: '100%', marginTop: 6 }} onClick={() => stockGo(c.id, g.rows.filter((p: any) => p.fromStock < p.qty && p.inStock > 0).map((p: any) => p.posId), true)}>📦 Всё, что есть в запасе</button>}
            </div> })}
          </div> })}
        </div>

        {active && <div className="rsk-act">✂ В работе заказ <b>{active.cardId}</b> · {active.from} · цвет {ralLabel(active.color)} — новая карточка не заводится, лист спишет раскрой
          <button type="button" className="rsk-small" onClick={() => { setActive(null); clearAll() }}>Снять</button></div>}

        {/* 1. Клиент + цена за см */}
        <div className="rsk-card">
          <div className="rsk-shd"><span className="rsk-stitle" style={{ margin: 0 }}>1. Клиент</span>
            {!active && <span className="rsk-seg2">
              <button type="button" className={retail && !wh ? 'on' : ''} onClick={() => { setWh(false); setRetail(true); setContactId('') }}>Розничный</button>
              <button type="button" className={!retail && !wh ? 'on' : ''} onClick={() => { setWh(false); setRetail(false) }}>Клиент</button>
              <button type="button" className={wh ? 'on' : ''} onClick={() => { setWh(true); setContactId(''); stopPick() }}>В склад</button>
            </span>}</div>
          {wh && <div className="rsk-note" style={{ marginTop: 0 }}>📦 Без клиента: всё нарезанное уйдёт производством на запас Нипы, карточка мастеру не заводится.</div>}
          {!wh && !active && !retail && <div style={{ marginBottom: 8 }}><ContragentPicker contragents={cags} value={contactId} onPick={c => setContactId(c.id)} placeholder="— клиент Нипы —" /></div>}
          <input className="rsk-left" value={comment} onChange={e => setComment(e.target.value)} placeholder={wh ? 'Комментарий (необязательно)' : retail && !active ? 'Имя розничного клиента, телефон (обязательно)' : 'Комментарий'} aria-label="Комментарий" />
          {!wh && <div className="rsk-ptrow" style={{ marginTop: 8 }}>
            <span className="rsk-plbl">₸/см</span>
            <input type="number" value={perCm} min={0} onChange={e => setPerCm(e.target.value)} inputMode="numeric" style={{ maxWidth: 64, height: 40, flex: '0 0 64px' }} aria-label="Цена за см" />
            {ptypes.map(k => <button key={k} type="button" className={'rsk-chip rsk-pchip' + (perCmN === (prices as any)[k] ? ' on' : '')} title={k === curPT && !active ? 'тип цены клиента' : undefined} onClick={() => setPerCm(String((prices as any)[k]))}>{PT_LABEL[k].slice(0, 4)} {(prices as any)[k]}{k === curPT && !active ? <small style={{ color: '#38bdf8' }}>●</small> : null}</button>)}
          </div>}
        </div>

        {/* 2. Цвет и 3. Размер листа */}
        <div className="rsk-card">
          <div className="rsk-stitle">2. Цвет листа</div>
          {!S ? <div className="rsk-note">⏳ Загружаю склад листов…</div> : <div className="rsk-rals">{shownColors.map(([k, n]) => { const r = ralOfSheetKey(k)
              return <button key={k} type="button" className={'rsk-ral' + (k === color ? ' on' : '') + (n > 0 ? '' : ' zero')} title={`${r.name || k} · ${n} л.`} onClick={() => { if (active && k !== active.color) return; setColor(k); resetPlan() }}><RalDot code={r.code} size={16} /><b>{r.label || k}</b><i className="cnt">{stockOf(k, size)}</i></button> })}
            {otherColors.length > 0 && <button type="button" className="rsk-ral more" onClick={() => setAllColors(v => !v)}>{allColors ? 'скрыть ▴' : `ещё ${otherColors.length} ▾`}</button>}</div>}
          {S && !colors.length && <div className="rsk-note">на складе Нипы листов нет</div>}
          <div className="rsk-shd" style={{ marginTop: 10, marginBottom: 0 }}><span className="rsk-stitle" style={{ margin: 0 }}>3. Лист</span>
            <span className="rsk-seg2">{(['2', '2.5'] as const).map(z => <button key={z} type="button" className={z === size ? 'on' : ''} onClick={() => { setSize(z); resetPlan() }}>{SZ[z].replace(' м', '')} <small>{S ? stockOf(color, z) + ' л.' : '…'}</small></button>)}</span></div>
        </div>

        {/* 🧩 Комплектующие (слово владельца 30.12.2026): стандартные профили с их см — нажал, встала строка, вписал шт */}
        {kompl.length > 0 && <div className="rsk-card">
          <button type="button" className="rsk-shd rsk-kbtn" onClick={toggleKompl}><span className="rsk-stitle" style={{ margin: 0 }}>🧩 Комплектующие · {ralLabel(color)}</span><span className="rsk-mut">{komplOpen ? 'свернуть ▴' : `${kompl.length} ▾`}</span></button>
          {komplOpen && <div className="rsk-klist">{kompl.map(t => { const n = rows.filter(r => r.kind === t.name).reduce((a, r) => a + (parseInt(r.qty) || 0), 0)
            return <button key={t.name} type="button" className={'rsk-chip rsk-kchip' + (n ? ' on' : '')} onClick={() => addKompl(t)}><b>{t.name}</b><small>{cmOf(t.w)} см{n ? ` · ${n} шт` : ''}</small></button> })}</div>}
        </div>}

        {warnMsg && <div ref={warnRef} className="rsk-warn">{warnMsg}</div>}

        <div className="rsk-stitle" style={{ padding: '0 4px' }}>4. Раскрой</div>
        <div className="rsk-grid-head"><div>№</div><div>см</div><div>шт</div><div>₸/шт</div><div>Сумма</div><div></div></div>
        <div className="rsk-row-list">
          {rows.map((r, i) => (
            <div key={r.id}>
              {rowTitle(r) && <div className="rsk-rowname">{r.kind && !r.name ? '🧩 ' : ''}{rowTitle(r)}</div>}
              <div className="rsk-row">
                <div className="rsk-row-no">{i + 1}</div>
                <input data-rsk={`cm-${r.id}`} type="number" min={0} step={0.1} value={r.cm} placeholder="0" inputMode="decimal" enterKeyHint="next" readOnly={!!r.kind} title={r.kind ? 'см из «Типов изделий»' : undefined}
                  onChange={e => setRow(r.id, { cm: e.target.value, manual: false })} onKeyDown={e => navKey(e, r.id, 'cm')} />
                <input data-rsk={`qty-${r.id}`} type="number" min={0} step={1} value={r.qty} placeholder="0" inputMode="numeric" enterKeyHint="next"
                  onChange={e => setRow(r.id, { qty: e.target.value })} onKeyDown={e => navKey(e, r.id, 'qty')} />
                <input type="number" min={0} className={r.manual ? 'manual' : ''} value={r.manual ? r.price : (Number(r.cm) > 0 ? String(priceOf(r)) : '')} placeholder="0" inputMode="decimal" enterKeyHint="next"
                  onChange={e => setRow(r.id, { price: e.target.value, manual: e.target.value.trim() !== '' })} onKeyDown={e => navKey(e, r.id, 'price')} />
                <div className="rsk-sum">{fmt(sumOf(r))}</div>
                <button className="rsk-del" onClick={() => delRow(r.id)} aria-label="Удалить строку">×</button>
              </div>
            </div>
          ))}
        </div>
        <div className="rsk-half">
          <button className="rsk-btn rsk-add" onClick={addRow}>+ СТРОКА</button>
          <button className="rsk-btn rsk-clear" onClick={clearAll}>🗑️ ОЧИСТИТЬ</button>
        </div>
        <div className="rsk-total"><div className="rsk-total-label">ИТОГО:</div><div className="rsk-total-sum">{fmt(grand)} ₸</div></div>
        <button className="rsk-btn rsk-cut" onClick={startCalc} style={{ marginTop: 12 }}>📐 РАССЧИТАТЬ РАСКРОЙ</button>

        {plan && view && totals && (
          <div ref={cutRef}>
            <div className="rsk-tcard">
              <div className="hd">{plan.title} · {ralLabel(color)} · {SZ[size]}</div>
              <div className="rsk-tgrid" style={{ gridTemplateColumns: `repeat(${plan.adjust ? 4 : 3},1fr)` }}>
                <div><div className="lbl">Листов ({cmOf(totals.SL)} см)</div><div className="val">{totals.n}</div></div>
                <div><div className="lbl">В ноль</div><div className="val">{totals.zero}</div></div>
                {plan.adjust
                  ? <><div><div className="lbl">В дело</div><div className="val">{cmOf(totals.good)} см</div></div>
                      <div><div className="lbl">Мусор</div><div className="val" style={{ color: totals.scrap ? '#fecaca' : '#bbf7d0' }}>{cmOf(totals.scrap)} см</div></div></>
                  : <div><div className="lbl">Остаток</div><div className="val">{cmOf(totals.scrap)} см</div></div>}
              </div>
            </div>
            <div className="rsk-half">
              <button className="rsk-btn" onClick={() => workRemnants(false)} style={{ background: '#059669', color: '#fff', fontSize: 14 }}>♻️ 2. ПО ОСТАТКАМ</button>
              <button className="rsk-btn" onClick={() => workRemnants(true)} style={{ background: '#0284c7', color: '#fff', fontSize: 14 }}>🔀 2.3 С ПЕРЕСТАНОВКОЙ</button>
            </div>
            {!picking && !wh && plan.sheets.length > 0 && <button className="rsk-btn" onClick={() => { setAsk(false); setMarks({}); setPicking(true) }} style={{ background: '#b45309', color: '#fff', fontSize: 14 }}>📦 ОСТАТКИ СКЛАД (ОБРЕЗКИ)</button>}
            {stockList.length > 0 && <div className="rsk-stock"><span>📦 Из остатков склада: <b>{stockTxt}</b><small>лист не тратим, себестоимость 0 ₸</small></span><button type="button" className="rsk-small" onClick={dropPick}>Вернуть</button></div>}
            {picking && <div className="rsk-note" style={{ color: 'var(--warn)' }}>Нажмите детали, которые сделаете из старых остатков. Размер целиком — нажмите на него в списке.</div>}
            <div className="rsk-cutbody">
              <div className="rsk-legend">{plan.items.map((it, i) => it.q > 0 && <span key={i} className={'rsk-leg' + (picking ? ' pick' : '')} onClick={picking ? () => markSize(i) : undefined}><span className="dot" style={{ background: it.color }} />{it.w} см × {it.q} шт</span>)}</div>
              {!view.length && <div className="rsk-note" style={{ margin: 0 }}>Листы не нужны — весь заказ из остатков склада.</div>}
              <div className="rsk-sheets">
                {view.map((sh, i) => {
                  const SL = plan.s.SL, s = plan.s; let si = 0
                  const changed: Record<string, number> = {}; let same = 0
                  if (sh.D) sh.cuts.forEach((arr, ii) => arr.forEach(len => { const w0 = Math.round(plan.items[ii].w * 10); if (len === w0) { same++; return } const k = w0 + '|' + len; changed[k] = (changed[k] || 0) + 1 }))
                  const U = sh.kind === 'dirty' ? s.useful.find(u => u >= sh.rem) : undefined
                  const t = tailOf(sh)
                  return (
                    <div key={i} className="rsk-sheet">
                      <div className="rsk-shlbl">
                        <span>Лист {i + 1}</span>
                        {sh.rem === 0 ? <span className="ob zero">в ноль</span>
                          : [...sh.pieces, ...(t >= MIN_KEEP ? [t] : [])].length ? <span className="ob zero">{[...sh.pieces, ...(t >= MIN_KEEP ? [t] : [])].map(cmOf).join(' + ')} → остаток{t > 0 && t < MIN_KEEP ? <span style={{ color: '#f87171' }}> · мусор {cmOf(t)}</span> : null}</span>
                          : <span className="ob">мусор {cmOf(t)} см</span>}
                      </div>
                      <div className={'rsk-bar' + (picking ? ' pick' : '')}>
                        {sh.cuts.map((arr, ii) => arr.map((len, k) => { const first = si++ === 0, mk = `${i}-${ii}-${k}`, on = picking && marks[mk]
                          return <div key={`${ii}-${k}`} className={'rsk-seg' + (on ? ' on' : '')} onClick={picking ? () => setMarks(m => ({ ...m, [mk]: !m[mk] })) : undefined} title={`режем ${cmOf(len)} см`} style={{ width: `${len / SL * 100}%`, background: plan.items[ii].color, borderLeft: first ? undefined : '1px solid rgba(15,23,42,.35)' }}>{on ? '✓' : ''}{len / SL > 0.06 ? cmOf(len) : ''}</div> }))}
                        {sh.pieces.map((u, k) => <div key={'u' + k} className="rsk-seg" style={{ width: `${u / SL * 100}%`, background: '#166534', color: '#bbf7d0', borderLeft: '1px solid #0f172a' }}>{u / SL > 0.05 ? cmOf(u) : ''}</div>)}
                        {t > 0 && <div className={t >= MIN_KEEP ? 'rsk-seg rsk-keep' : 'rsk-waste'} style={{ width: `${t / SL * 100}%` }}>{t / SL > 0.05 ? cmOf(t) : ''}</div>}
                      </div>
                      {plan.adjust && sh.kind === 'dirty' && s.useful.length > 0 && sh.pcs > 0 && (
                        <div style={{ fontSize: 11, color: 'var(--bad)', marginTop: 2 }}>
                          {U ? <>чтобы остаток стал <b>{cmOf(U)} см</b> — снять <b>{Math.ceil((U - sh.rem) / sh.pcs)} мм</b> с каждой из {sh.pcs} дет., а допуск {s.tol} мм</>
                             : <>остаток меньше самого мелкого полезного размера ({cmOf(s.useful[0])} см) — в дело не идёт</>}
                        </div>)}
                      {sh.D !== 0 && (
                        <div style={{ fontSize: 11, color: 'var(--mut)', marginTop: 2 }}>
                          {sh.D < 0 ? 'расширить ' : 'заузить '}
                          {Object.entries(changed).map(([k, v], j) => { const [w0, len] = k.split('|').map(Number); return <span key={k}>{j ? ' · ' : ''}<b style={{ color: sh.D < 0 ? 'var(--teal)' : 'var(--warn)' }}>{v} шт</b>: {cmOf(w0)} → <b>{cmOf(len)}</b></span> })}
                          {same ? ` · остальные ${same} шт по размеру` : ''}
                        </div>)}
                    </div>
                  )
                })}
              </div>
            </div>

            {picking && <div className="rsk-half rsk-pickbar">
              <button className="rsk-btn rsk-clear" onClick={stopPick}>Отмена</button>
              <button className="rsk-btn" disabled={!markN} onClick={applyPick} style={{ background: markN ? '#d97706' : '#57534e', color: '#fff' }}>✓ Из остатков · {markN} шт</button>
            </div>}

            {/* 5. Остатки листа — сделать изделие или отложить */}
            {stage === 'rem' && rl.length > 0 && <div ref={remRef} className="rsk-card" style={{ marginTop: 12 }}>
              <div className="rsk-stitle" style={{ color: 'var(--warn)' }}>5. Остатки листа — сделать изделие или отложить</div>
              <div className="rsk-note">Лист должен быть обработан. Из каждого остатка делаем изделие — стандарт или свой размер — либо кладём в «Отложенные» и обрабатываем сегодня же. Что не поместилось — в списание.</div>
              {rl.map((r, i) => { const free = rFree(r), done = rDone(r)
                return <div key={i} className={'rsk-rcard' + (done ? ' ok' : '')}>
                  <div className="rsk-shlbl" style={{ marginBottom: 6 }}><span><b style={{ color: 'var(--tx)', fontSize: 15 }}>{r.cnt > 1 ? 'Листы ' + rng(r.ks) : 'Лист ' + (r.ks[0] + 1)} · остаток {cmOf(r.w)} см{r.cnt > 1 ? ' × ' + r.cnt : ''}</b></span>
                    {r.keep ? <span className="ob zero">в отложенные</span> : !done ? <span className="ob">не обработан</span> : free <= 0 ? <span className="ob zero">в ноль</span> : r.keepRest && free >= MIN_KEEP ? <span className="ob zero">ост. {cmOf(free)} → в отложенные</span> : <span className="ob">{cmOf(free)} см → списание</span>}</div>
                  {!r.keep && <RemEditor r={r} std={std} onWarn={warn} onChange={alloc => setRem(i, { alloc, keep: false })} />}
                  <div className="rsk-half" style={{ marginTop: 6 }}>
                    {!r.keep && r.alloc.length > 0 && free >= MIN_KEEP ? <button type="button" className={'rsk-tog' + (r.keepRest ? ' on' : '')} onClick={() => setRem(i, { keepRest: !r.keepRest })}>Остаток {cmOf(free)} в отложенные</button> : <span />}
                    <button type="button" className={'rsk-tog' + (r.keep ? ' on' : '')} onClick={() => setRem(i, r.keep ? { keep: false } : { keep: true, alloc: [], keepRest: false })}>{r.keep ? 'В отложенных' : 'В отложенные'}</button>
                  </div>
                </div> })}
            </div>}

            {!wh && <div className="rsk-card" style={{ marginTop: 12 }}>
              <div className="rsk-stitle">Оплата (в чек мастеру)</div>
              <div className="rsk-three">{Object.entries(PAY).map(([k, l]) => <button key={k} type="button" className={'rsk-tog' + (pay === k ? ' on' : '')} onClick={() => setPay(k)}>{l}</button>)}</div>
            </div>}

            {!ask && !picking && <button className="rsk-btn rsk-order" onClick={onAccept}>{stage === 'cut' && rl.length ? 'Далее — обработать остатки' : '🚀 Запустить'}</button>}
            {ask && <div className="rsk-confirm">
              <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 8 }}>Запустить раскрой?</div>
              {stockList.length > 0 && <div className="rsk-ln"><span>Из остатков склада · себестоимость 0 ₸</span><b>{stockTxt}</b></div>}
              <div className="rsk-ln"><span>Листы {ralLabel(color)} · {SZ[size]}</span><b className="neg">−{view.length} (останется {stockOf(color, size) - view.length})</b></div>
              {ro?.made.map((m, i) => <div key={i} className="rsk-ln"><span>В запас: {m.name} {ralLabel(color)}{m.custom || /^изделие/i.test(m.name) ? ' ' + cmOf(m.w) + ' см' : ''}</span><b className="pos">+{m.n} шт</b></div>)}
              {ro && ro.keptW.length > 0 && <div className="rsk-ln"><span>В отложенные — обработать сегодня</span><b className="pos">{grp(ro.keptW)} см</b></div>}
              {ro && ro.scrapRem > 0 && <div className="rsk-ln"><span>Списание из остатков</span><b>{cmOf(ro.scrapRem)} см</b></div>}
              {trash.length > 0 && <div className="rsk-ln"><span>В мусор (меньше 4 см)</span><b>{grp(trash)} см</b></div>}
              {wh ? <>
                {rows.filter(r => Number(r.cm) > 0 && parseInt(r.qty) > 0).map(r => <div key={r.id} className="rsk-ln"><span>На склад: {r.kind ? rowTitle(r) : `Изделие ${ralLabel(color)} ${r.cm} см`}</span><b className="pos">+{parseInt(r.qty)} шт</b></div>)}
                <div className="rsk-ln"><span>Клиент · мастеру</span><b>нет — производство на запас</b></div>
              </> : <>
                <div className="rsk-ln"><span>Клиент</span><b>{who()}</b></div>
                <div className="rsk-ln"><span>Сумма · оплата</span><b>{fmt(grand)} ₸ · {PAY[pay]}</b></div>
                <div className="rsk-ln"><span>Мастеру</span><b>{active ? `в карточку ${active.cardId}` : grand > 0 ? 'новая карточка ЗК' : '—'}</b></div>
              </>}
              <div className="rsk-half" style={{ marginTop: 10 }}>
                <button className="rsk-btn rsk-clear" onClick={() => setAsk(false)}>✕ Нет</button>
                <button className="rsk-btn rsk-order" disabled={sending} onClick={doLaunch}>{sending ? '⏳ Запускаю…' : '✓ Да, запустить'}</button>
              </div>
            </div>}
          </div>
        )}

        {/* Журнал дня: что запущено, чеки, отмена */}
        <div className="rsk-card" style={{ marginTop: 16 }}>
          <div className="rsk-dhd"><b>Запущено сегодня</b><span className="rsk-dcnt">{runs.filter(r => !r.undone).length}</span></div>
          {!runs.length && <div className="rsk-note">Пока ничего — нажмите «Запустить» выше</div>}
          {runs.map(r => <div key={r.id} style={{ marginTop: 8, opacity: r.undone ? 0.5 : 1 }}>
            <div className="rsk-ditem"><div><b>{r.number}</b> · {new Date(r.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })} · {ralLabel(r.color)} · {SZ[r.size]} · листов {r.sheets}
              <small>{r.cardId ? 'заказ ' + r.cardId : r.plan?.toWarehouse ? 'в склад' : 'без заказа'}{r.plan?.prodNumber ? ' · в запас ' + r.plan.prodNumber : ''} · {r.by}{r.undone ? ' · ОТМЕНЁН' : ''}</small></div>
              {r.plan?.tkt && <button type="button" className="rsk-small" onClick={() => setTktOpen(tktOpen === r.id ? null : r.id)}>{tktOpen === r.id ? 'Скрыть' : 'Чеки'}</button>}</div>
            {tktOpen === r.id && r.plan?.tkt && <div className="rsk-tkts" data-id={r.id}>{!r.plan?.toWarehouse && <SaleTicket t={r.plan.tkt} no={r.number} />}<ProdTicket t={r.plan.tkt} no={r.number} /></div>}
            {tktOpen === r.id && <button className="rsk-btn rsk-print" onClick={() => printTicket(r.id)}>🖨️ Распечатать чеки</button>}
            {!r.undone && (undoAsk === r.id
              ? <div className="rsk-half" style={{ marginTop: 6 }}><button className="rsk-btn rsk-clear" onClick={() => setUndoAsk(null)}>✕ Нет</button><button className="rsk-btn rsk-del2" disabled={sending} onClick={() => doUndo(r.id)}>✓ Да, отменить {r.number}</button></div>
              : <button type="button" className="rsk-small" style={{ marginTop: 6 }} onClick={() => setUndoAsk(r.id)}>↩ Отменить раскрой</button>)}
          </div>)}
        </div>
      </div>
    </div>
  )
}

// ── Чеки на ленту 7 см (≈80 мм) ──
const L = ({ a, b }: { a: React.ReactNode; b: React.ReactNode }) => <div className="l"><span>{a}</span><span>{b}</span></div>
function SaleTicket({ t, no }: { t: any; no: string }) {
  const tot = sum(t.lines.map((l: any) => l.q * l.price))
  return <div className="rsk-tkt">
    <div className="c"><b>НИПА ЛИСТОГИБ</b></div><div className="c big">ЧЕК ПРОДАЖИ</div>
    <div className="c">№ {no} · {t.date} {t.time}</div>{t.src && <div className="c">по заказу {t.src}</div>}<hr />
    <div>Клиент: <b>{t.who}</b></div><div>Цвет {t.color} · лист {SZ[t.size]}</div><L a="Цена за см" b={fmt(t.perCm) + ' ₸'} /><hr />
    {t.lines.map((l: any, i: number) => <div key={i}><div>{i + 1}. {l.name ? l.name + ' · ' : ''}{String(l.cm).replace('.', ',')} см × {l.q} шт</div><L a={<span className="ind">({fmt(l.price)} ₸/шт)</span>} b={fmt(l.q * l.price)} /></div>)}
    <hr /><L a={<span className="big">ИТОГО</span>} b={<span className="big">{fmt(tot)} ₸</span>} /><L a="Оплата" b={(PAY[t.pay] || '').toUpperCase()} /><hr /><div className="c">Спасибо за покупку!</div>
  </div>
}
// СЕБЕСТОИМОСТЬ В ЧЕКЕ — ТОЛЬКО У МАСТЕРА (слово владельца 29.12.2026: «в чеке производства себестоимость не надо
// показывать, пусть будет у мастера в кабинете только»). Кабинет раскроя рисует чек без неё (cost=false);
// цифры остаются в записи раскроя (plan.tkt.fin) — для кабинета мастера.
function ProdTicket({ t, no, cost = false }: { t: any; no: string; cost?: boolean }) {
  const f = t.fin, tot = sum(t.lines.map((l: any) => l.q * l.price)), profit = tot - f.detail - f.scrap
  return <div className="rsk-tkt">
    <div className="c big">ПРОИЗВОДСТВО</div><div className="c">№ {no} · {t.date} {t.time}</div>{t.src && <div className="c">по заказу {t.src}</div>}<hr />
    <div>Клиент: <b>{t.who}</b></div>{t.cutter && <div>Раскройщик: <b>{t.cutter}</b></div>}<div>Цвет <b>{t.color}</b> · лист {SZ[t.size]}</div><hr />
    <div className="sec">РАСКРОЙ · листов {f.sheets}</div>{t.cut.map((c: string, i: number) => <div key={i} className="cut">{c}</div>)}
    {t.stock?.length > 0 && <div className="cut">Из остатков склада: {t.stock.map((x: any) => `${String(x.cm).replace('.', ',')}×${x.q}`).join(' + ')}{cost ? ' · себестоимость 0' : ''}</div>}
    {cost && <><hr /><div className="sec">СЕБЕСТОИМОСТЬ · {fmt(f.cc)} ₸/см</div>
    <L a={`Листы ${t.color} ${f.sheets} шт × ${fmt(f.sheetOne)}`} b={fmt(f.sheetCost)} />
    {f.stock > 0 && <L a={`В запас ${cmOf(f.stockMm)} см`} b={'−' + fmt(f.stock)} />}
    {f.kept > 0 && <L a={`В отложенные ${cmOf(f.keptMm)} см`} b={'−' + fmt(f.kept)} />}
    <L a="Себестоимость деталей" b={fmt(f.detail)} />
    <L a={`Списание ${cmOf(f.scrapMm)} см × ${fmt(f.cc)}`} b={fmt(f.scrap)} />
    <hr /><L a="Сумма чека" b={fmt(tot)} /><L a="− себестоимость" b={fmt(f.detail)} /><L a="− списание" b={fmt(f.scrap)} />
    <L a={<span className="big">ИТОГ</span>} b={<span className="big">{fmt(profit)} ₸</span>} /><div className="c">прибыль {tot ? Math.round(profit / tot * 100) : 0}%</div></>}
    {(t.made.length > 0 || t.keptW.length > 0) && <><hr /><div className="sec">В ПРОИЗВОДСТВЕННЫЙ ЗАПАС</div>
      {t.made.map((m: any, i: number) => <L key={i} a={`${m.name} ${t.color}${m.custom || /^изделие/i.test(m.name) ? ' ' + cmOf(m.w) + ' см' : ''}`} b={m.n + ' шт'} />)}
      {t.keptW.length > 0 && <L a="В отложенные" b={grp(t.keptW) + ' см'} />}</>}
    <div style={{ marginTop: 10 }}>Мастер: ________</div>
  </div>
}
// Стили — из калькулятора, с приставкой rsk-, чтобы не задеть остальные экраны.
const CSS = `
.rsk-body *{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
.rsk-body{--mut:#94a3b8;--mut2:#64748b;--tx:#f8fafc;--tx2:#e2e8f0;--ok:#4ade80;--warn:#fbbf24;--bad:#fca5a5;--teal:#5eead4;--card:#1e293b;--line:#334155}
.rsk-body{background:#0f172a;color:#f8fafc;padding:12px 8px 40px;display:flex;justify-content:center;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.rsk-app{width:100%;max-width:520px;min-width:320px;display:flex;flex-direction:column}
.rsk-title{text-align:center;font-size:19px;font-weight:800;letter-spacing:1px;margin:4px 0 2px;color:#38bdf8}
.rsk-subtitle{text-align:left;font-size:12px;color:#64748b;margin-bottom:10px}
.rsk-card{background:#1e293b;padding:12px;border-radius:14px;box-shadow:0 4px 6px -1px rgba(0,0,0,.3);margin-bottom:10px}
.rsk-stitle{font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px}
.rsk-top{display:flex;align-items:center;gap:6px;margin-bottom:2px}
.rsk-top .rsk-title{flex:1;text-align:left;margin:0}
.rsk-gear{flex:0 0 38px;width:38px;height:38px;border-radius:10px;border:1.5px solid #334155;background:#1e293b;color:#94a3b8;font-size:20px;cursor:pointer;font-family:inherit}
.rsk-gear.on{border-color:#38bdf8;color:#38bdf8}
.rsk-shd{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px}
.rsk-seg2{display:inline-flex;background:#0f172a;border:1.5px solid #334155;border-radius:10px;padding:2px;gap:2px}
.rsk-seg2 button{border:none;background:none;color:#94a3b8;font-family:inherit;font-weight:700;font-size:13px;padding:7px 10px;border-radius:8px;cursor:pointer;white-space:nowrap}
.rsk-seg2 button.on{background:#0c4a6e;color:#fff}
.rsk-seg2 small{font-weight:600;color:#64748b;font-size:11px}
.rsk-seg2 button.on small{color:#bae6fd}
.rsk-plbl{font-size:12px;font-weight:700;color:#64748b}
.rsk-rals{display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:6px}
.rsk-ral{display:flex;align-items:center;justify-content:center;gap:6px;height:38px;border:1.5px solid #334155;background:#0f172a;color:#e2e8f0;border-radius:9px;font-size:13.5px;cursor:pointer;font-family:inherit;padding:0 6px;white-space:nowrap;overflow:hidden}
.rsk-ral.on{border-color:#38bdf8;background:#0c4a6e;color:#fff}
.rsk-ral.zero{opacity:.38}
.rsk-ral{position:relative}
.rsk-ral i.cnt{position:absolute;top:1px;right:4px;font-size:11px;line-height:1.1;font-style:normal;font-weight:800;color:#94a3b8}
.rsk-ral.on i.cnt{color:#bae6fd}
.rsk-pchip{padding:7px 7px;font-size:12.5px;white-space:nowrap;flex:0 0 auto}
.rsk-plbl{white-space:nowrap}
.rsk-ptrow{flex-wrap:nowrap!important;gap:6px!important}
.rsk-ral.more{color:#94a3b8;font-size:12px;font-weight:700}
.rsk-settings{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
.rsk-field{display:flex;flex-direction:column;gap:5px}
.rsk-field label{font-size:11px;color:#94a3b8;font-weight:600;text-align:center}
.rsk-body input[type=number]{-moz-appearance:textfield}
.rsk-body input[type=number]::-webkit-outer-spin-button,.rsk-body input[type=number]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.rsk-body input{width:100%;height:46px;border:2px solid #334155;border-radius:10px;background:#0f172a;color:#fff;text-align:center;font-size:17px;font-weight:600;outline:none;font-family:inherit}
.rsk-body input:focus{border-color:#38bdf8}
.rsk-body input::placeholder{color:#475569;font-weight:400}
.rsk-grid-head{display:grid;grid-template-columns:22px 1fr 1fr 1.15fr 1.2fr 32px;gap:5px;padding:0 5px 4px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;text-align:center}
.rsk-row-list{display:flex;flex-direction:column;gap:5px;margin-bottom:10px}
.rsk-row{display:grid;grid-template-columns:22px 1fr 1fr 1.15fr 1.2fr 32px;gap:5px;align-items:center;background:#1e293b;padding:5px;border-radius:10px}
.rsk-row-no{text-align:center;font-size:13px;color:#64748b;font-weight:bold}
.rsk-row input{height:40px;font-size:16px}
.rsk-row input.manual{border-color:#f59e0b}
.rsk-sum{height:40px;display:flex;align-items:center;justify-content:center;font-weight:700;color:#4ade80;font-size:15px;overflow:hidden;white-space:nowrap}
.rsk-del{height:32px;width:32px;border:1.5px solid #7f1d1d;background:transparent;color:#f87171;border-radius:8px;font-size:18px;font-weight:bold;cursor:pointer;line-height:1}
.rsk-btn{width:100%;height:46px;border:none;border-radius:12px;font-size:15px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;margin-bottom:10px;font-family:inherit}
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
.rsk-leg.pick{cursor:pointer;border:1px solid #475569;border-radius:8px;padding:8px 10px;color:#f8fafc}
.rsk-bar.pick{height:46px}
.rsk-bar.pick .rsk-seg{cursor:pointer}
.rsk-seg.on{background:#f8fafc!important;box-shadow:inset 0 0 0 3px #d97706;color:#b45309}
.rsk-pickbar{position:sticky;bottom:0;padding:10px 0 4px;background:#0f172a;z-index:5}
.rsk-stock{display:flex;justify-content:space-between;align-items:center;gap:10px;background:#1e293b;border:1px solid #b45309;border-radius:12px;padding:10px 12px;margin-bottom:12px;font-size:14px}
.rsk-stock small{display:block;color:#94a3b8;font-size:11.5px}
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
.rsk-btn:disabled{opacity:.5}
.rsk-ok{background:#064e3b;border:1px solid #10b981;color:#bbf7d0;padding:10px 12px;border-radius:10px;font-size:13px;margin-bottom:10px}
.rsk-note{font-size:12px;color:#94a3b8;margin:4px 0;line-height:1.4}
.rsk-dhd{display:flex;justify-content:space-between;align-items:center;gap:8px}
.rsk-dhd b{font-size:15px}
.rsk-fold{width:100%;border:none;background:none;padding:0;color:inherit;font-family:inherit;cursor:pointer;text-align:left}
.rsk-fold:disabled{cursor:default}
.rsk-cardhd{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:14px;padding:4px 0}
.rsk-foldlbl{font-size:13px;font-weight:700;color:#38bdf8;white-space:nowrap}
.rsk-dcnt{background:#f59e0b;color:#0f172a;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:800}
.rsk-ditem{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-top:1px solid #334155}
.rsk-ditem small,.rsk-ogrp small{display:block;color:#64748b;font-size:11px;margin-top:2px}
.rsk-ogrp{display:flex;justify-content:space-between;align-items:center;gap:8px;background:#0f172a;border-radius:10px;padding:8px 10px;margin-top:6px}
.rsk-ghd{display:flex;justify-content:space-between;align-items:center;gap:8px}
.rsk-ordbtn{width:100%;margin:0 0 12px;background:#1e293b;color:#e2e8f0;border:1.5px solid #334155;display:flex;gap:10px;justify-content:center;align-items:center}
.rsk-ordbtn.on{border-color:#38bdf8;background:#0c4a6e}
.rsk-body input.rsk-qin{width:64px;height:38px;font-size:15px}
.rsk-ocut{width:100%;margin-top:8px;background:#0284c7;color:#fff}
.rsk-prow{display:flex;justify-content:space-between;align-items:center;gap:8px;border-top:1px solid #1e293b;padding:6px 0 2px;margin-top:6px;font-size:13.5px}
.rsk-pname{overflow-wrap:anywhere}
.rsk-pname small{display:block;font-size:12px;color:#94a3b8;margin-top:1px}
.rsk-stockbtn{background:#14532d;color:#bbf7d0}
.rsk-small{border:none;background:#334155;color:#e2e8f0;border-radius:9px;padding:8px 12px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;white-space:nowrap}
.rsk-act{background:#1e3a8a;border:1px solid #3b82f6;color:#dbeafe;border-radius:12px;padding:10px 12px;font-size:13px;margin-bottom:12px;display:flex;justify-content:space-between;gap:8px;align-items:center}
.rsk-tog{height:44px;border:2px solid #334155;background:#0f172a;color:#cbd5e1;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;width:100%}
.rsk-tog.on{border-color:#38bdf8;background:#0c4a6e;color:#fff}
.rsk-three{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
.rsk-body input.rsk-left{text-align:left;padding:0 12px;font-size:15px;font-weight:500}
.rsk-ptrow{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.rsk-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.rsk-chip{border:1.5px solid #334155;background:#0f172a;color:#e2e8f0;border-radius:9px;padding:7px 10px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;display:inline-flex;gap:5px;align-items:center}
.rsk-chip.on{border-color:#38bdf8;background:#0c4a6e}
.rsk-kbtn{width:100%;background:none;border:0;padding:0;margin:0;cursor:pointer;font-family:inherit;color:inherit}
.rsk-mut{color:var(--mut);font-size:13px;font-weight:700}
.rsk-klist{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:6px;margin-top:10px}
.rsk-kchip{flex-direction:column;align-items:flex-start;gap:1px;padding:8px 10px;text-align:left}
.rsk-kchip b{font-size:14px}
.rsk-chip small{color:#94a3b8;font-weight:600}
.rsk-chip .lf{color:#f87171;font-size:11px;font-weight:800}
.rsk-chip .lf.z,.rsk-combo b.z{color:#4ade80}
.rsk-cmb{margin-top:6px;display:grid;gap:5px}
.rsk-combo{display:flex;justify-content:space-between;gap:8px;border:1.5px dashed #475569;background:#0f172a;color:#e2e8f0;border-radius:9px;padding:7px 10px;font-size:13px;cursor:pointer;font-family:inherit;text-align:left}
.rsk-combo b{color:#f87171;white-space:nowrap}
.rsk-cust{display:grid;grid-template-columns:1fr 70px auto;gap:6px;margin-top:6px}
.rsk-cust input{height:40px;font-size:15px}
.rsk-al{display:grid;grid-template-columns:1fr 34px 34px 34px auto 30px;gap:5px;align-items:center;font-size:13px;margin-bottom:4px}
.rsk-al b{text-align:center}
.rsk-step{height:34px;border:none;background:#334155;color:#fff;border-radius:8px;font-size:18px;font-weight:800;cursor:pointer}
.rsk-x{height:30px;border:none;background:transparent;color:#f87171;font-size:16px;cursor:pointer}
.rsk-rcard{background:#0f172a;border:1.5px solid #b45309;border-radius:12px;padding:10px;margin-top:8px}
.rsk-rcard.ok{border-color:#10b981}
.rsk-keep{background:#166534!important;color:#bbf7d0!important;border-left:1px solid #0f172a}
.rsk-settings5{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
.rsk-settings5 input{height:42px;font-size:15px}
.rsk-settings5 label{font-size:10px}
.rsk-rowname{font-size:11px;color:#94a3b8;padding:0 8px 2px}
.rsk-confirm{background:#1e293b;border:2px solid #10b981;border-radius:14px;padding:14px;margin-top:6px}
.rsk-ln{display:flex;justify-content:space-between;gap:10px;font-size:13px;padding:4px 0;border-bottom:1px dashed #334155}
.rsk-ln b{white-space:nowrap}
.rsk-ln .neg{color:#f87171}
.rsk-ln .pos{color:#4ade80}
.rsk-del2{background:#b91c1c;color:#fff}
.rsk-tkts{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}
.rsk-tkt{background:#fff;color:#111;width:280px;padding:10px 8px;font-family:"Courier New",monospace;font-size:12px;line-height:1.35;border-radius:4px}
.rsk-tkt .c{text-align:center}
.rsk-tkt .big{font-size:15px;font-weight:800}
.rsk-tkt hr{border:none;border-top:1px dashed #555;margin:6px 0}
.rsk-tkt .l{display:flex;justify-content:space-between;gap:6px}
.rsk-tkt .ind{padding-left:12px}
.rsk-tkt .sec{font-weight:800;margin-top:2px}
.rsk-tkt .cut{font-size:11px}
@media(max-width:480px){.rsk-settings5{gap:4px}.rsk-settings5 input{font-size:14px;height:40px;padding:0 2px}.rsk-settings5 label{font-size:9px;min-height:22px;line-height:1.2}}
@media print{
  body *{visibility:hidden}
  .rsk-tkts[data-print="1"],.rsk-tkts[data-print="1"] *{visibility:visible}
  .rsk-body{background:#fff;padding:0}
  .rsk-tkts[data-print="1"]{position:absolute;left:0;top:0;display:block}
  .rsk-tkts[data-print="1"] .rsk-tkt{width:72mm;border-radius:0;page-break-after:always;padding:0 2mm}
}
`

// ── СВЕТЛАЯ ТЕМА: та же таблица стилей, цвета по таблице соответствия. Чеки (белая бумага), полосы раскроя,
//    фиолетовая плашка итогов и янтарный счётчик не меняются — они одинаковы в обеих темах. ──
const LIGHT: Record<string, string> = {
  '#0f172a': '#f1f5f9', '#1e293b': '#ffffff', '#334155': '#cbd5e1', '#475569': '#e2e8f0', '#94a3b8': '#64748b', '#64748b': '#7c8aa0',
  '#e2e8f0': '#1e293b', '#cbd5e1': '#334155', '#f8fafc': '#0f172a', '#f1f5f9': '#0f172a', '#38bdf8': '#0284c7', '#0c4a6e': '#e0f2fe',
  '#4ade80': '#16a34a', '#f87171': '#dc2626', '#bbf7d0': '#166534', '#064e3b': '#dcfce7', '#14532d': '#dcfce7', '#7f1d1d': '#fecaca',
  '#fecaca': '#991b1b', '#1e3a8a': '#dbeafe', '#dbeafe': '#1e3a8a', '#bae6fd': '#0369a1', '#1f2937': '#e5e7eb', '#111827': '#f3f4f6',
  '#fbbf24': '#b45309', '#fca5a5': '#dc2626', '#5eead4': '#0d9488',
}
const KEEP = /^\.rsk-(check|tkt|seg[{.]|tcard|tgrid|dcnt|keep|del2|ocut|add|cut|order)\b|^@media|^\s|^}/
const DARK_BG = /background:(#0c4a6e|#334155|#1e293b|#0f172a|#475569)/
function lightCss(css: string) {
  return css.split('\n').filter(l => l.startsWith('.rsk-') && !KEEP.test(l) && /#[0-9a-f]{6}/i.test(l)).map(l => {
    const i = l.indexOf('{'); if (i < 0) return ''
    const sel = l.slice(0, i).split(',').map(x => x.trim().startsWith('.rsk-body') ? x.trim().replace('.rsk-body', '.rsk-body.light') : '.rsk-body.light ' + x.trim()).join(',')
    let decl = l.slice(i).replace(/#[0-9a-f]{6}/gi, m => LIGHT[m.toLowerCase()] || m)
    // белый текст на тёмной подложке, которая в светлой теме стала светлой, — делаем тёмным
    if (DARK_BG.test(l)) decl = decl.replace(/(^|[;{])color:#fff\b/g, (_m, p) => p + 'color:' + (/#0c4a6e/.test(l) ? '#075985' : '#0f172a'))
    return sel + decl
  }).filter(Boolean).join('\n')
}
const CSS_ALL = CSS + '\n' + lightCss(CSS) + '\n.rsk-body.light input::placeholder{color:#94a3b8}\n.rsk-body.light .rsk-card{box-shadow:0 1px 3px rgba(15,23,42,.12)}'
