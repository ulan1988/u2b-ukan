'use client'
import { useLoad } from '@/lib/screenActive'
// Производство (филиал-производитель): материалы (сырьё) → изделия. Вкладки:
// Заказы на производство · Материалы · Производство. Связь с головным — через накладные
// (приход материала / расход готового), автоматизированные статусами карточек.
import { useState, useEffect, useCallback } from 'react'
import { COLORS } from '@/lib/colors'
import { fmtMoney, fmtDate } from '@/lib/adminFmt'
import { fetchRefs, stockOverview } from '@/lib/api/refs'
import { listProduction, createProduction, getDocument, cancelDocument, getCostPerCm, saveCostPerCm } from '@/lib/api/docs'
import NomInline from '@/components/NomInline'
import { RAL_COLORS, extractRal } from '@/lib/ral'
import { isIzdelie } from '@/lib/lineAmount'
import { matchWords } from '@/lib/search'

const TABS = [
  { key: 'orders', label: '📋 Заказы на производство', ready: false },
  { key: 'materials', label: '📦 Материалы', ready: true },
  { key: 'produce', label: '🛠️ Производство', ready: true },
] as const
type TabKey = typeof TABS[number]['key']

const INP: React.CSSProperties = { width: '100%', padding: '8px 10px', borderRadius: 7, fontSize: 13, border: '1.5px solid #e6e2dc', background: '#fff', outline: 'none', fontFamily: 'inherit' }
const LBL: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: '#5f5952', marginBottom: 6, display: 'block', letterSpacing: '.04em' }

export default function ProductionScreen({ orgId }: { orgId: string }) {
  const [tab, setTab] = useState<TabKey>('produce')
  const [products, setProducts] = useState<any[]>([])
  const [warehouseId, setWarehouseId] = useState('')
  const [toast, setToast] = useState('')
  const showMsg = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2500) }

  useEffect(() => {
    fetchRefs(orgId).then((r: any) => {
      setProducts(r.products || [])
      const wh = (r.warehouses || []).find((w: any) => w.orgId === orgId && w.isCentral) || (r.warehouses || []).find((w: any) => w.orgId === orgId)
      setWarehouseId(wh?.id || '')
    })
  }, [orgId])

  return (
    <div className="anim-fade">
      {toast && <div style={{ position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)', background: '#211f1c', color: '#fff', padding: '10px 22px', borderRadius: 10, fontSize: 14, zIndex: 9999 }}>{toast}</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <div style={{ fontWeight: 700, fontSize: 20 }}>🛠️ Производство</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {TABS.map(t => (
            <button key={t.key} onClick={() => t.ready && setTab(t.key)} disabled={!t.ready} title={t.ready ? '' : 'Скоро'}
              style={{ padding: '7px 14px', borderRadius: 8, border: 'none', cursor: t.ready ? 'pointer' : 'not-allowed', fontFamily: 'inherit', fontWeight: 700, fontSize: 13, background: tab === t.key ? COLORS.primary : '#fff', color: tab === t.key ? '#fff' : (t.ready ? COLORS.textMuted : '#b8b1a6'), boxShadow: tab === t.key ? 'none' : '0 0 0 1.5px #e6e2dc' }}>
              {t.label}{!t.ready && <span style={{ fontSize: 10, marginLeft: 5, opacity: .8 }}>скоро</span>}
            </button>
          ))}
        </div>
      </div>

      {tab === 'orders' && <div style={{ padding: 40, textAlign: 'center', color: COLORS.textMuted, background: '#fff', borderRadius: 14, boxShadow: '0 0 0 1.5px #e6e2dc' }}>Заказы на производство — добавим на следующем шаге (карточки-заявки на изготовление изделий).</div>}
      {tab === 'materials' && <MaterialsTab orgId={orgId} />}
      {tab === 'produce' && <ProduceTab orgId={orgId} warehouseId={warehouseId} products={products} onMsg={showMsg} />}
    </div>
  )
}

// ─── Материалы: остатки сырья на складе производителя ──────────────────────────
function MaterialsTab({ orgId }: { orgId: string }) {
  const [stock, setStock] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const load = useCallback(() => { setLoading(true); stockOverview(orgId).then((s: any) => setStock(s || [])).finally(() => setLoading(false)) }, [orgId])
  useLoad(load, [load])
  const rows = stock.filter(s => matchWords(q, s.name))
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: COLORS.textMuted }}>на складе позиций: <b style={{ color: COLORS.text }}>{stock.length}</b></span>
        <input style={{ ...INP, maxWidth: 260, marginLeft: 'auto' }} placeholder="🔍 Поиск материала…" value={q} onChange={e => setQ(e.target.value)} />
        <button onClick={load} style={{ ...INP, width: 'auto', cursor: 'pointer' }}>⟳</button>
      </div>
      {loading ? <div style={{ padding: 30, color: COLORS.textMuted }}>Загрузка…</div>
        : rows.length === 0 ? <div style={{ padding: 30, color: COLORS.textMuted, background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', textAlign: 'center' }}>Материалов на складе нет. Они приходят от головного приходной накладной.</div>
          : (
            <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', overflow: 'hidden' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr style={{ background: '#f8f6f3' }}>{['МАТЕРИАЛ', 'ЕД.', 'НА СКЛАДЕ', 'РЕЗЕРВ', 'ДОСТУПНО'].map(h => <th key={h} style={{ padding: '10px 14px', fontSize: 12, fontWeight: 700, color: '#5f5952', textAlign: h === 'МАТЕРИАЛ' ? 'left' : 'center' }}>{h}</th>)}</tr></thead>
                <tbody>
                  {rows.map((s, i) => { const avail = Math.max(0, s.qty - s.reserved); return (
                    <tr key={s.id} style={{ borderTop: i > 0 ? '1px solid #f1efec' : 'none' }}>
                      <td style={{ padding: '10px 14px', fontWeight: 500, fontSize: 14 }}>{s.name}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'center', fontSize: 13, color: '#5f5952' }}>{s.unit}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700 }}>{s.qty}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'center', color: '#4a5aaa' }}>{s.reserved > 0 ? s.reserved : '—'}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 700, color: avail > 0 ? '#2e8a5e' : '#b03020' }}>{avail}</td>
                    </tr>
                  ) })}
                </tbody>
              </table>
            </div>
          )}
    </div>
  )
}

// ─── Производство: список ПРЗ + форма (материалы → изделия) ─────────────────────
function ProduceTab({ orgId, warehouseId, products, onMsg }: { orgId: string; warehouseId: string; products: any[]; onMsg: (m: string) => void }) {
  const [docs, setDocs] = useState<any[]>([])
  const [open, setOpen] = useState(false)
  const [openDocId, setOpenDocId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [ins, setIns] = useState<{ productId: string; qty: string; price: string }[]>([{ productId: '', qty: '', price: '' }])
  const [outs, setOuts] = useState<{ productId: string; qty: string; lengthCm: string; widthCm: string; rate: string; price: string; ral?: string }[]>([{ productId: '', qty: '', lengthCm: '', widthCm: '', rate: '', price: '', ral: '' }])
  const load = useCallback(() => { listProduction(orgId).then((d: any) => setDocs(d || [])) }, [orgId])
  useLoad(load, [load])

  // Отмена производства: сторно документа — изделия снимаются со склада, сырьё возвращается.
  async function cancelProd(d: any) {
    if (!confirm(`Отменить производство ${d.number}?\n\nИзделия будут сняты со склада, списанное сырьё вернётся.`)) return
    const r: any = await cancelDocument(d.id)
    if (r.ok === false) { onMsg('⚠ ' + (r.error || 'Не удалось отменить')); return }
    onMsg(`↩ Производство ${d.number} отменено`); load()
  }

  const pById = (id: string) => products.find(p => p.id === id)
  const setIn = (i: number, patch: any) => setIns(rs => rs.map((r, j) => j === i ? { ...r, ...patch } : r))
  const setOut = (i: number, patch: any) => setOuts(rs => rs.map((r, j) => j === i ? { ...r, ...patch } : r))
  const inCost = ins.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.price) || 0), 0)

  async function submit() {
    const inputs = ins.filter(r => r.productId && Number(r.qty) > 0).map(r => ({ productId: r.productId, qty: Number(r.qty), price: Number(r.price) || 0 }))
    const outputs = outs.filter(r => r.productId && Number(r.qty) > 0).map(r => ({ productId: r.productId, qty: Number(r.qty), lengthCm: r.lengthCm ? Number(r.lengthCm) : undefined, widthCm: r.widthCm ? Number(r.widthCm) : undefined, rate: r.rate ? Number(r.rate) : undefined, price: r.price ? Number(r.price) : undefined, ral: r.ral || undefined }))
    if (!outputs.length) { onMsg('⚠ Добавьте хотя бы одно изделие'); return }
    if (!warehouseId) { onMsg('⚠ Нет склада у этой организации'); return }
    setBusy(true)
    const r: any = await createProduction({ orgId, warehouseId, inputs, outputs })
    setBusy(false)
    if (r.ok || r.data?.id) { onMsg(`✓ Производство ${r.data?.number || ''} проведено`); setOpen(false); setIns([{ productId: '', qty: '', price: '' }]); setOuts([{ productId: '', qty: '', lengthCm: '', widthCm: '', rate: '', price: '', ral: '' }]); load() }
    else onMsg('⚠ ' + (r.error || 'Ошибка'))
  }

  return (
    <div>
      <CostPerCmBar orgId={orgId} onMsg={onMsg} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <span style={{ fontSize: 13, color: COLORS.textMuted }}>проведено: <b style={{ color: COLORS.text }}>{docs.filter((d: any) => d.status !== 'cancelled').length}</b>{docs.some((d: any) => d.status === 'cancelled') && <> · отменено: <b style={{ color: '#b03020' }}>{docs.filter((d: any) => d.status === 'cancelled').length}</b></>}</span>
        <button onClick={() => setOpen(o => !o)} style={{ marginLeft: 'auto', padding: '8px 16px', borderRadius: 8, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>{open ? '× Свернуть' : '+ Новое производство'}</button>
      </div>

      {open && (
        <div style={{ background: '#fff', borderRadius: 14, boxShadow: '0 0 0 1.5px #e6e2dc', padding: 18, marginBottom: 16 }}>
          {/* Материалы (списание) */}
          <div style={LBL}>МАТЕРИАЛЫ (спишутся со склада)</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 6 }}>
            {ins.map((r, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}><NomInline products={products} value={r.productId} name={pById(r.productId)?.name || ''} onPick={p => setIn(i, { productId: p.id, price: r.price || String(p.priceIn ?? '') })} /></div>
                <input style={{ ...INP, width: 80, textAlign: 'right' }} type="number" placeholder="кол-во" value={r.qty} onChange={e => setIn(i, { qty: e.target.value })} />
                <input style={{ ...INP, width: 90, textAlign: 'right' }} type="number" placeholder="цена" value={r.price} onChange={e => setIn(i, { price: e.target.value })} title="себестоимость материала" />
                <button onClick={() => setIns(rs => rs.length > 1 ? rs.filter((_, j) => j !== i) : rs)} style={{ border: 'none', background: 'none', color: '#b03020', fontSize: 16, cursor: 'pointer', paddingTop: 6 }}>×</button>
              </div>
            ))}
          </div>
          <button onClick={() => setIns(rs => [...rs, { productId: '', qty: '', price: '' }])} style={{ border: '1.5px dashed #d8d3cc', borderRadius: 7, padding: '4px 12px', background: 'none', cursor: 'pointer', fontSize: 12.5, color: '#5f5952', fontFamily: 'inherit', marginBottom: 14 }}>＋ материал</button>

          {/* Готовые изделия (приход) */}
          <div style={LBL}>ГОТОВЫЕ ИЗДЕЛИЯ (придут на склад)</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 6 }}>
            {outs.map((r, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 200px', minWidth: 0 }}><NomInline products={products} value={r.productId} name={pById(r.productId)?.name || ''} onPick={p => setOut(i, { productId: p.id, price: r.price || String(p.priceRetail ?? '') })} /></div>
                {/* Изделие без цвета выпускать нельзя — для umbrella «Изделие» обязателен РАЛ */}
                {isIzdelie(pById(r.productId)?.name) && !extractRal(pById(r.productId)?.name || '') && (
                  <select value={r.ral || ''} onChange={e => setOut(i, { ral: e.target.value })} title="цвет изделия (обязателен)" style={{ ...INP, width: 104, border: `1.5px solid ${r.ral ? '#e6e2dc' : COLORS.primary}` }}>
                    <option value="">цвет…</option>
                    {RAL_COLORS.map(c => <option key={c.code} value={c.code}>{c.code === 'decor' ? 'дерево' : `${c.code} · ${c.name}`}</option>)}
                  </select>
                )}
                <input style={{ ...INP, width: 70, textAlign: 'right' }} type="number" placeholder="кол-во" value={r.qty} onChange={e => setOut(i, { qty: e.target.value })} />
                <input style={{ ...INP, width: 64, textAlign: 'right' }} type="number" placeholder="см" value={r.lengthCm} onChange={e => setOut(i, { lengthCm: e.target.value })} title="длина, см (размерное ценообразование)" />
                <input style={{ ...INP, width: 64, textAlign: 'right' }} type="number" placeholder="см" value={r.widthCm} onChange={e => setOut(i, { widthCm: e.target.value })} title="ширина, см" />
                <input style={{ ...INP, width: 74, textAlign: 'right' }} type="number" placeholder="ставка/м²" value={r.rate} onChange={e => setOut(i, { rate: e.target.value })} title="ставка за м²" />
                <input style={{ ...INP, width: 84, textAlign: 'right' }} type="number" placeholder="цена/шт" value={r.price} onChange={e => setOut(i, { price: e.target.value })} title="цена за штуку (если без размеров)" />
                <button onClick={() => setOuts(rs => rs.length > 1 ? rs.filter((_, j) => j !== i) : rs)} style={{ border: 'none', background: 'none', color: '#b03020', fontSize: 16, cursor: 'pointer', paddingTop: 6 }}>×</button>
              </div>
            ))}
          </div>
          <button onClick={() => setOuts(rs => [...rs, { productId: '', qty: '', lengthCm: '', widthCm: '', rate: '', price: '', ral: '' }])} style={{ border: '1.5px dashed #d8d3cc', borderRadius: 7, padding: '4px 12px', background: 'none', cursor: 'pointer', fontSize: 12.5, color: '#5f5952', fontFamily: 'inherit' }}>＋ изделие</button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, paddingTop: 12, borderTop: '1px solid #f1efec' }}>
            <span style={{ fontSize: 13, color: COLORS.textMuted }}>Себестоимость материалов: <b style={{ color: COLORS.text }}>{fmtMoney(inCost)} ₸</b></span>
            <button onClick={submit} disabled={busy} style={{ marginLeft: 'auto', padding: '9px 20px', borderRadius: 8, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', opacity: busy ? .6 : 1 }}>{busy ? 'Провожу…' : '🛠️ Провести производство'}</button>
          </div>
        </div>
      )}

      {/* Список проведённых */}
      {docs.length === 0 ? <div style={{ padding: 30, color: COLORS.textMuted, background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', textAlign: 'center' }}>Производств пока нет.</div>
        : <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr style={{ background: '#f8f6f3' }}>{['НОМЕР', 'ДАТА', 'ИЗДЕЛИЯ', 'СУММА', ''].map(h => <th key={h} style={{ padding: '10px 14px', fontSize: 12, fontWeight: 700, color: '#5f5952', textAlign: h === 'СУММА' ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
              <tbody>
                {docs.map((d, i) => {
                  const off = d.status === 'cancelled'
                  return (
                  <tr key={d.id} onClick={() => setOpenDocId(d.id)} style={{ borderTop: i > 0 ? '1px solid #f1efec' : 'none', cursor: 'pointer', opacity: off ? .55 : 1 }}>
                    <td style={{ padding: '10px 14px', fontFamily: "'JetBrains Mono', monospace", fontWeight: 700, color: off ? '#8a837a' : COLORS.primary, fontSize: 13, textDecoration: off ? 'line-through' : 'none' }}>{d.number}</td>
                    <td style={{ padding: '10px 14px', fontSize: 13, color: '#5f5952' }}>{fmtDate(d.date)}{off && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: '#b03020', background: '#faeaea', padding: '2px 7px', borderRadius: 6 }}>отменено</span>}</td>
                    <td style={{ padding: '10px 14px', fontSize: 13, color: '#5f5952' }}>{d.items || '—'}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 700 }}>{fmtMoney(Number(d.total))} ₸</td>
                    <td style={{ padding: '6px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {!off && <button onClick={e => { e.stopPropagation(); cancelProd(d) }} title="Отменить производство (сторно)" style={{ padding: '7px 12px', borderRadius: 8, border: '1.5px solid #e6c9b8', background: '#fff8f5', color: '#c0532a', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Отменить</button>}
                    </td>
                  </tr>
                )})}
              </tbody>
            </table>
          </div>}

      {openDocId && <ProdDocDrawer id={openDocId} onClose={() => setOpenDocId(null)} onCancelDoc={async (d: any) => { await cancelProd(d); setOpenDocId(null) }} />}
    </div>
  )
}

// ─── Просмотр документа производства (шторка справа) ────────────────────────────
function ProdDocDrawer({ id, onClose, onCancelDoc }: { id: string; onClose: () => void; onCancelDoc?: (d: any) => void }) {
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => { setLoading(true); getDocument(id).then((d: any) => setData(d)).finally(() => setLoading(false)) }, [id])
  const doc = data?.doc
  const lines: any[] = data?.lines || []
  const inputs = lines.filter(l => l.role === 'input')
  const outputs = lines.filter(l => l.role !== 'input')
  const dim = (l: any) => [l.lengthCm && Number(l.lengthCm) ? `${Number(l.lengthCm)}×` : '', l.widthCm && Number(l.widthCm) ? `${Number(l.widthCm)} см` : ''].join('') || null

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.28)', zIndex: 9998, display: 'flex', justifyContent: 'flex-end' }}>
      <div onClick={e => e.stopPropagation()} style={{ width: 'min(460px, 100%)', height: '100%', background: '#faf8f6', boxShadow: '-8px 0 32px rgba(0,0,0,.18)', overflowY: 'auto', padding: 22 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18 }}>
          <div style={{ fontWeight: 800, fontSize: 18, fontFamily: "'JetBrains Mono', monospace", color: COLORS.primary }}>{doc?.number || '…'}</div>
          <span style={{ fontSize: 11, fontWeight: 700, color: '#5f5952', background: '#eee9e2', padding: '3px 9px', borderRadius: 6 }}>🛠️ Производство</span>
          <button onClick={onClose} style={{ marginLeft: 'auto', border: 'none', background: 'none', fontSize: 22, cursor: 'pointer', color: '#8a837a', lineHeight: 1 }}>×</button>
        </div>

        {loading ? <div style={{ color: COLORS.textMuted, padding: 20 }}>Загрузка…</div> : !doc ? <div style={{ color: '#b03020' }}>Документ не найден</div> : (
          <>
            <div style={{ fontSize: 13, color: '#5f5952', marginBottom: 16 }}>Дата: <b>{fmtDate(doc.date)}</b>{data?.warehouse ? <> · Склад: <b>{data.warehouse.name}</b></> : null}</div>

            <div style={LBL}>ГОТОВЫЕ ИЗДЕЛИЯ (приход на склад)</div>
            <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', overflow: 'hidden', marginBottom: 16 }}>
              {outputs.length === 0 ? <div style={{ padding: 14, color: COLORS.textMuted, fontSize: 13 }}>—</div> : outputs.map((l, i) => (
                <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: i > 0 ? '1px solid #f1efec' : 'none' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 500 }}>{l.name}</div>
                    {dim(l) && <div style={{ fontSize: 12, color: COLORS.textMuted }}>{dim(l)}{l.rate && Number(l.rate) ? ` · ${Number(l.rate)}/м²` : ''}</div>}
                  </div>
                  <div style={{ fontSize: 13, color: '#5f5952', whiteSpace: 'nowrap' }}>{Number(l.qty)} {l.unit || 'шт'}</div>
                  <div style={{ fontWeight: 700, fontSize: 13, minWidth: 90, textAlign: 'right' }}>{fmtMoney(Number(l.amount))} ₸</div>
                </div>
              ))}
            </div>

            <div style={LBL}>МАТЕРИАЛЫ (списаны со склада)</div>
            <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', overflow: 'hidden', marginBottom: 16 }}>
              {inputs.length === 0 ? <div style={{ padding: 14, color: COLORS.textMuted, fontSize: 13 }}>Сырьё не указано (списание — раскроем).</div> : inputs.map((l, i) => (
                <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: i > 0 ? '1px solid #f1efec' : 'none' }}>
                  <div style={{ flex: 1, minWidth: 0, fontSize: 14 }}>{l.name}</div>
                  <div style={{ fontSize: 13, color: '#5f5952', whiteSpace: 'nowrap' }}>{Number(l.qty)} {l.unit || 'шт'}</div>
                  <div style={{ fontSize: 13, color: COLORS.textMuted, minWidth: 90, textAlign: 'right' }}>{fmtMoney(Number(l.amount))} ₸</div>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', paddingTop: 12, borderTop: '1px solid #e6e2dc' }}>
              <span style={{ fontWeight: 700, fontSize: 15 }}>Итого выпуск</span>
              <span style={{ marginLeft: 'auto', fontWeight: 800, fontSize: 17, color: COLORS.primary }}>{fmtMoney(Number(doc.total))} ₸</span>
            </div>
            {/* Сторно: изделия снимаются со склада, списанное сырьё возвращается */}
            {doc.status === 'cancelled'
              ? <div style={{ marginTop: 16, padding: '10px 14px', borderRadius: 10, background: '#faeaea', color: '#b03020', fontSize: 13, fontWeight: 700, textAlign: 'center' }}>Производство отменено</div>
              : onCancelDoc && <button onClick={() => onCancelDoc(doc)} style={{ marginTop: 16, width: '100%', padding: '13px', borderRadius: 10, border: '1.5px solid #e6c9b8', background: '#fff8f5', color: '#c0532a', cursor: 'pointer', fontSize: 14.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Отменить производство</button>}
          </>
        )}
      </div>
    </div>
  )
}

// ── СЕБЕСТОИМОСТЬ 1 СМ ─────────────────────────────────────────────────────
// Одно число на организацию: цвет на цену закупа не влияет (решение владельца 09.11.2026).
// Лист 125 см и 2,5 м²: ₸/см = цена листа ÷ 125 = цена м² ÷ 50. Себестоимость изделия
// = ширина_см × ₸/см — повторно на 125 НЕ делим.
function CostPerCmBar({ orgId, onMsg }: { orgId: string; onMsg: (m: string) => void }) {
  const [data, setData] = useState<{ costPerCm: number; sheetPrice: number; updatedAt: any }>({ costPerCm: 0, sheetPrice: 0, updatedAt: null })
  const [open, setOpen] = useState(false)
  const [sheet, setSheet] = useState('')
  const [m2, setM2] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => { getCostPerCm(orgId).then((d: any) => setData(d || { costPerCm: 0, sheetPrice: 0, updatedAt: null })) }, [orgId])
  useLoad(load, [load])

  const n = (v: string) => { const x = Number(String(v).replace(/\s/g, '').replace(',', '.')); return isFinite(x) ? x : 0 }
  // Что ввели последним, то и ведущее: лист ÷ 125 либо м² ÷ 50.
  const perCm = n(sheet) > 0 ? n(sheet) / 125 : (n(m2) > 0 ? n(m2) / 50 : 0)
  const fmt2 = (v: number) => (Math.round(v * 100) / 100).toLocaleString('ru-RU')

  async function save() {
    if (!(perCm > 0)) { onMsg('⚠ Впишите цену листа или цену за м²'); return }
    setBusy(true)
    const r: any = await saveCostPerCm({ orgId, sheetPrice: n(sheet) || undefined, m2Price: n(m2) || undefined })
    setBusy(false)
    if (r.ok === false || r.error) { onMsg('⚠ ' + (r.error || 'Не удалось сохранить')); return }
    onMsg(`✓ Себестоимость 1 см = ${fmt2(r.data?.costPerCm ?? r.costPerCm ?? perCm)} ₸`)
    setOpen(false); setSheet(''); setM2(''); load()
  }

  return (
    <div style={{ marginBottom: 14 }}>
      <button onClick={() => { setOpen(o => !o); setSheet(data.sheetPrice ? String(data.sheetPrice) : ''); setM2('') }}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 14, background: '#fff', border: `2px solid ${data.costPerCm > 0 ? '#2e8a5e' : '#e0b8a0'}`, borderRadius: 14, padding: '12px 16px', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
        <span style={{ fontSize: 22 }}>💰</span>
        <span>
          <div style={{ fontSize: 13, fontWeight: 800, color: data.costPerCm > 0 ? '#19653c' : '#b06a2a' }}>Себестоимость 1 см</div>
          <div style={{ fontSize: 11.5, color: COLORS.textMuted }}>
            {data.costPerCm > 0
              ? `лист ${fmt2(data.sheetPrice)} ₸ · ${fmt2(data.sheetPrice / 2.5)} ₸/м²${data.updatedAt ? ` · изменено ${fmtDate(data.updatedAt)}` : ''}`
              : 'не задана — изделия выпускаются с нулевой себестоимостью'}
          </div>
        </span>
        <span style={{ marginLeft: 'auto', textAlign: 'right' }}>
          <div style={{ fontSize: 26, fontWeight: 800, fontFamily: 'Consolas, monospace', color: data.costPerCm > 0 ? '#19653c' : '#b06a2a' }}>{fmt2(data.costPerCm)} ₸</div>
          <div style={{ fontSize: 11.5, color: COLORS.textMuted }}>нажми, чтобы изменить ✎</div>
        </span>
      </button>

      {open && (
        <div style={{ background: '#fff', borderRadius: 14, boxShadow: '0 0 0 1.5px #e6e2dc', padding: 16, marginTop: 8, maxWidth: 460 }}>
          <div style={{ fontSize: 12.5, color: COLORS.textMuted, marginBottom: 12 }}>Вводишь одно число — цену листа <b>или</b> цену квадрата. Второе считается само.</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <span style={{ ...LBL, width: 150, marginBottom: 0 }}>Цена листа 1,25×2 м</span>
            <input value={sheet} inputMode="decimal" placeholder="0" onChange={e => { setSheet(e.target.value.replace(/[^0-9.,]/g, '')); setM2('') }}
              style={{ ...INP, flex: 1, textAlign: 'right', fontSize: 16, fontWeight: 800, fontFamily: 'Consolas, monospace' }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <span style={{ ...LBL, width: 150, marginBottom: 0 }}>или цена за м²</span>
            <input value={m2} inputMode="decimal" placeholder="0" onChange={e => { setM2(e.target.value.replace(/[^0-9.,]/g, '')); setSheet('') }}
              style={{ ...INP, flex: 1, textAlign: 'right', fontSize: 16, fontWeight: 800, fontFamily: 'Consolas, monospace' }} />
          </div>
          <div style={{ background: '#e7f6ec', border: '1px solid #bfe3cb', color: '#19653c', borderRadius: 10, padding: '10px 12px', fontWeight: 800 }}>1 см = {fmt2(perCm)} ₸</div>
          <div style={{ fontSize: 11.5, color: COLORS.textMuted, marginTop: 6, lineHeight: 1.6 }}>
            лист 2,5 м² · ширина листа 125 см<br />цена листа ÷ 125 &nbsp;·&nbsp; цена м² ÷ 50<br />
            изделие {perCm > 0 ? `26 см = ${fmt2(perCm * 26)} ₸` : '26 см = ширина × ₸/см'}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={save} disabled={busy || !(perCm > 0)} style={{ flex: 1, border: 'none', background: busy || !(perCm > 0) ? '#cfd8d2' : '#2e8a5e', color: '#fff', borderRadius: 10, padding: 13, cursor: busy || !(perCm > 0) ? 'default' : 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : 'Сохранить'}</button>
            <button onClick={() => setOpen(false)} style={{ flex: 1, border: '1.5px solid #e6e2dc', background: '#fff', color: COLORS.textMuted, borderRadius: 10, padding: 13, cursor: 'pointer', fontSize: 14.5, fontWeight: 700, fontFamily: 'inherit' }}>Отмена</button>
          </div>
        </div>
      )}
    </div>
  )
}
