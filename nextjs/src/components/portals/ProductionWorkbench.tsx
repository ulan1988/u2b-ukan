'use client'
// Рабочий стол мастера производства. Заказчик + цена за см, таблица изделий
// (№ / номенклатура / цвет / см / шт / тг за шт / сумма / ✕ клон), расчёт материала
// (см ÷ 125 = листов). «Выполнено» → карточка уходит из стола обратно в «Заказы на
// производство» (готова к логисту). Прямой заказ (без карточки) — «Создать карточку».
import { useState, useRef, useEffect } from 'react'
import { confirmSimilar } from '@/lib/similarAsk'
import ContragentPicker from '@/components/ContragentPicker'
import NomInline from '@/components/NomInline'
import NomPicker, { PickedPos } from '@/components/NomPicker'
import { extractRal, RalDot, ralOrdered } from '@/lib/ral'
import { overlayFor, NomItem } from '@/lib/nomTree'
import { updatePosition, addPosition, deletePosition, orderAction, createClientOrder, produceStock, updateCard } from '@/lib/api/orders'
import { listProjectsByClient, autoPrices } from '@/lib/api/refs'
import { itemName } from '@/lib/itemName'
import { lineAmount, isIzdelie, priceForClient as priceByType } from '@/lib/lineAmount'

const PRIMARY = '#d4613a'
interface Row { id?: string; productId: string; name: string; color: string; cm: string; qty: string; price: string }
// Потолок цены изделия ЗА СМ: выше — это уже цена за штуку, вписанная не в то поле (см. tooBig ниже).
const IZD_MAX_PER_CM = 200
const inp: React.CSSProperties = { padding: '6px 8px', borderRadius: 6, border: '1.5px solid #e6e2dc', fontSize: 13, outline: 'none', fontFamily: 'inherit', width: '100%', boxSizing: 'border-box' }

function rowFromPos(p: any): Row {
  return { id: p.id, productId: p.productId || '', name: p.name1c || p.oral || '', color: extractRal(p.name1c || p.oral || ''), cm: p.widthCm ? String(p.widthCm) : '', qty: String(Number(p.qty) || 1), price: p.price != null ? String(Number(p.price)) : '' }
}

export default function ProductionWorkbench({ order, uid, hqOrgId, contragents, products, specProjects = [], onDone, showMsg, stockMode = false, editOnly = false, onCancel, workDate }: {
  order: any | null; uid?: string; hqOrgId?: string; contragents: any[]; products: any[]; specProjects?: any[]; onDone: () => void; showMsg: (m: string) => void; stockMode?: boolean
  editOnly?: boolean; onCancel?: () => void; workDate?: string   // editOnly: правка карточки на месте (этап не меняется), без «В работу»
}) {
  const [cid, setCid] = useState(order?.contactId || '')
  const [note, setNote] = useState(order?.comment && order.comment !== 'Прямой заказ на производство' ? order.comment : '')
  const [specProjectId, setSpecProjectId] = useState(order?.specProjectId || '')   // проект заказчика (spec_projects)
  const [clientProjs, setClientProjs] = useState<any[]>([])              // проекты выбранного заказчика
  const [priceCm, setPriceCm] = useState('')
  // ДОЛГ К ГОЛОВНОМУ: заказ уходит в долг Адал Строй 2, поэтому и цены берём ЕГО —
  // по прайсу головного и типу цены заказчика (розница/опт/спец), а не по прайсу филиала.
  const [debtHq, setDebtHq] = useState(!!order?.pendingDebtHead)
  const [hqPrices, setHqPrices] = useState<Record<string, number>>({})
  useEffect(() => { if (cid) listProjectsByClient(cid).then(setClientProjs).catch(() => setClientProjs([])); else setClientProjs([]) }, [cid])
  const [rows, setRows] = useState<Row[]>(() => order?.positions?.length ? order.positions.map(rowFromPos) : [blank()])
  // Имя позиции (ручное либо собранное «вид цвет N см») — нужно уже здесь, в ценах головного.
  const rowName = (r: Row) => r.name || itemName(r as any)
  const rowsRef = useRef(rows); rowsRef.current = rows
  // Цены головного под этого заказчика: по id товара и по имени (у изделия — цена за см).
  // Заказчик — сам головной (мост)? Тогда это продажа ЕМУ: цены наши, по его типу цены
  // (у моста «Адал Строй 2» стоит спец), прайс головного тут ни при чём.
  const sellingToHq = !!contragents.find((c: any) => c.id === cid)?.orgRefId
  const askHqPrices = async (rs: Row[]) => {
    if (!debtHq || !hqOrgId || !cid || sellingToHq) return {} as Record<string, number>
    const ids = Array.from(new Set(rs.map(r => r.productId).filter(Boolean))) as string[]
    const names = Array.from(new Set(rs.map(r => rowName(r)).filter(Boolean)))
    if (!ids.length && !names.length) return {} as Record<string, number>
    try { const m: any = await autoPrices(ids, cid, names, hqOrgId); return (m && typeof m === 'object' ? m : {}) as Record<string, number> } catch { return {} as Record<string, number> }
  }
  // Включили «долг к головному» или сменили заказчика — переставляем цены по прайсу ГО.
  useEffect(() => {
    if (!debtHq || !hqOrgId || !cid) { setHqPrices({}); return }
    askHqPrices(rowsRef.current).then(m => {
      if (!Object.keys(m).length) return
      setHqPrices(m)
      setRows(cur => cur.map(r => { const p = m[r.productId] ?? m[rowName(r)]; return p > 0 ? { ...r, price: String(p) } : r }))
    })
  }, [debtHq, cid, hqOrgId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Добавили позицию — цену ей тоже берём у головного, уже вписанные руками не трогаем.
  useEffect(() => {
    if (!debtHq || !hqOrgId || !cid) return
    const need = rows.filter(r => (r.productId || rowName(r)) && !(Number(r.price) > 0))
    if (!need.length) return
    askHqPrices(need).then(m => {
      if (!Object.keys(m).length) return
      setHqPrices(p => ({ ...p, ...m }))
      setRows(rs => rs.map(r => { if (Number(r.price) > 0) return r; const p = m[r.productId] ?? m[rowName(r)]; return p > 0 ? { ...r, price: String(p) } : r }))
    })
  }, [rows.map(r => `${r.productId}|${rowName(r)}`).join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false)
  const [catalog, setCatalog] = useState(false)
  const [qColor, setQColor] = useState('')                 // наружная моделька: выбранный цвет
  const [allColors, setAllColors] = useState(false)        // показать все цвета (глазок)
  const [qKind, setQKind] = useState('')                   // …и вид из «Комплектующие»
  const [qCm, setQCm] = useState('')                       // длина для «Изделие · см»
  const [qQty, setQQty] = useState('')                    // кол-во для быстрого добавления
  const cmRef = useRef<HTMLInputElement>(null)
  const qtyRef = useRef<HTMLInputElement>(null)
  const advRef = useRef<any>(null)   // таймер авто-перехода на след. ячейку (пауза после набора)
  function blank(): Row { return { productId: '', name: '', color: '', cm: '', qty: '', price: '' } }
  const setRow = (i: number, patch: Partial<Row>) => setRows(rs => rs.map((r, j) => j === i ? { ...r, ...patch } : r))
  // Автоцена по типу клиента (розница/опт/спец) — тянется по прайсу заказчика.
  // Для изделий это цена ЗА СМ; для профилей — за штуку.
  const clientPT = (contragents.find((c: any) => c.id === cid)?.priceType) || 'retail'
  const priceForClient = (p: any, pt: string = clientPT) => priceByType(p, pt)

  // Наружная моделька: сверху цвета, снизу виды из папки «Комплектующие» (Изделие/Нар.угол/H-профиль).
  const inCompl = (p: any) => `${p.group || ''} ${p.cat || ''}`.toLowerCase().includes('комплект')
  // Базовый вид товара = имя без цвета и см («J фаска 7004 20 см» → «J фаска»).
  const kindOf = (name: string) => {
    let n = (name || '').trim().replace(/\s*\d+([.,]\d+)?\s*см\s*$/i, '').trim()
    const ral = extractRal(name)
    if (ral && ral !== 'decor') n = n.replace(new RegExp('\\s*' + ral.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![0-9])', 'i'), ' ')
    else n = n.replace(/\s*(дерево|дуб|3d)\b/i, ' ')
    return n.replace(/\s{2,}/g, ' ').trim()
  }
  // Виды комплектующих ДИНАМИЧНО: базовый набор (nomTree) + всё, что реально есть в номенклатуре
  // (папка «Комплектующие») — новый вид (напр. «J фаска») появляется чипом сам.
  const STATIC = overlayFor('комплектующие')[0]?.items || []
  const FAV_EXTRA = new Set(['h - профиль дерево', 'j фазка'])
  const staticLabels = new Set(STATIC.map((i: any) => (i.label || '').toLowerCase().replace(/ё/g, 'е')))
  const dynKinds = Array.from(new Set(products.filter(inCompl).map((p: any) => kindOf(p.name)).filter(Boolean)))
    // ИЗБРАННЫЕ (правило владельца 29.11.2026): в чипах стол мастера держит только свои виды, а не всю папку
    // «Комплектующие» (Аквилон, Конёк, Откос… — мусор для быстрого набора). Остальное — через 📖 Каталог.
    .filter(nm => { const l = nm.toLowerCase().replace(/ё/g, 'е'); return !staticLabels.has(l) && !/издели/i.test(l) && FAV_EXTRA.has(l) })
    .sort((a, b) => a.localeCompare(b, 'ru'))
    .map((nm): NomItem => ({ key: 'dyn_' + nm.toLowerCase().replace(/[^a-zа-я0-9]+/gi, '_'), label: nm, terms: [nm] }))
  const ACC: NomItem[] = [...STATIC, ...dynKinds]
  const accKind = ACC.find(k => k.key === qKind)
  const norm = (s: string) => (s || '').toLowerCase().replace(/ё/g, 'е')
  function findProd(kind: NomItem, colorCode: string) {
    const words = kind.terms ?? [kind.label]
    return products.filter(inCompl).filter(p => {
      const n = norm(p.name)
      if (!words.every(w => n.includes(norm(w)))) return false
      if (!colorCode) return true
      return colorCode === 'decor' ? /дерев|дуб|3d/i.test(p.name) : extractRal(p.name) === colorCode
    }).sort((a, b) => a.name.length - b.name.length)[0]
  }
  // Авто-фокус на «Длину», как только выбран вид с размером — сразу набирай см.
  useEffect(() => { if (accKind?.measure) setTimeout(() => cmRef.current?.focus(), 0) }, [qKind])   // eslint-disable-line react-hooks/exhaustive-deps
  function addQuick() {
    if (!accKind) return
    // Комплектующие (Изделие / H·J / углы) НЕЛЬЗЯ добавить без цвета — требуем реальный RAL.
    if (!qColor) { showMsg('⚠ Сначала выберите цвет'); return }
    const prod = findProd(accKind, qColor)
    const base = prod?.name || accKind.terms?.[0] || accKind.label
    // Имя строки собираем сразу по формуле «вид + цвет + см» (видно в таблице)
    const name = itemName({ name: base, color: qColor, cm: accKind.measure ? qCm : '' })
    const qty = Math.max(1, Number(qQty) || 1)
    // Изделие с размером — НЕ привязываем к найденной карточке (там чужие см: «Изделие 7024 7 см»): поле имени
    // показывало бы её имя, а накладная провела бы не тот товар. Товар заведётся по имени с реальными см.
    const row: Row = { productId: accKind.measure ? '' : (prod?.id || ''), name, color: qColor === 'decor' ? 'decor' : (qColor || extractRal(name)), cm: accKind.measure ? qCm : '', qty: String(qty), price: '' }
    setRows(rs => [...rs.filter(r => r.name || r.productId || r.cm), row])
    setQCm(''); setQQty('')
    if (accKind.measure) setTimeout(() => cmRef.current?.focus(), 0)
  }

  // Выбор из каталога-модельки (NomPicker) → строки стола. Цвет и «· NN см» тянутся из имени.
  function addFromCatalog(items: PickedPos[]) {
    const add: Row[] = items.map(it => {
      const nm = (it.name1c || it.oral || '').trim()
      const cmM = nm.match(/(\d+)\s*см/)
      const clean = nm.replace(/\s*·?\s*\d+\s*см\s*$/, '').trim() || nm
      // Сопоставляем выбранный товар с базой → productId + автоцена по типу клиента (розн/опт/спец).
      const prod = products.find((p: any) => norm(p.name) === norm(nm)) || products.find((p: any) => norm(p.name) === norm(clean))
      const pr = prod ? priceForClient(prod) : 0
      return { productId: prod?.id || '', name: prod?.name || clean, color: extractRal(prod?.name || clean), cm: it.widthCm != null ? String(it.widthCm) : (cmM ? cmM[1] : ''), qty: String(it.qty || 1), price: pr > 0 ? String(pr) : '' }
    })
    setRows(rs => [...rs.filter(r => r.name || r.productId || r.cm), ...add])
    setCatalog(false)
  }
  // Единая цена позиции: изделие → цена ЗА СМ (из прайса клиента или ручная r.price,
  // иначе общая «цена/см» priceCm). Профиль/прочее → цена за штуку (r.price).
  const unitPrice = (r: Row) => Number(r.price) || (isIzdelie(rowName(r)) ? (Number(priceCm) || 0) : 0)
  // сумма строки: изделие = qty×см×цена/см; иначе qty×цена
  const rowSum = (r: Row) => lineAmount({ name: rowName(r), qty: r.qty, price: unitPrice(r), widthCm: r.cm })
  const totalCm = rows.reduce((s, r) => s + (Number(r.cm) || 0) * (Number(r.qty) || 0), 0)
  const grand = rows.reduce((s, r) => s + rowSum(r), 0)
  const hasPos = rows.some(r => (r.name || r.productId) && Number(r.qty) > 0)
  const needCustomer = !stockMode && !order?.id    // прямой заказ обязан иметь заказчика; запас — нет
  // Изделия без цены уходили в карточку по 0 ₸ — выручка и рентабельность по ним обнулялись.
  // Цена = «за см × см» либо ручная; строка без цены блокирует создание карточки.
  const filled = (r: Row) => (r.name || r.productId) && Number(r.qty) > 0
  const noPrice = rows.filter(r => filled(r) && !(rowSum(r) > 0))
  // ЦЕНА ИЗДЕЛИЯ — ЗА СМ, А НЕ ЗА ШТУКУ (правило владельца 26.11.2026). Мастер вписывал в это поле цену
  // штуки (950 ₸ за «19 см» = 50 ₸/см), программа читала её как цену за см и умножала на см ещё раз:
  // 200 шт × 19 см × 950 = 3 610 000 ₸ вместо 190 000 ₸ — ложный долг на миллионы по всей цепочке.
  // Цена за см выше IZD_MAX_PER_CM не бывает (частный клиент 70, опт 60) — такую строку не пропускаем
  // и предлагаем пересчитать одной кнопкой: цена ÷ см.
  const izdRow = (r: Row) => isIzdelie(rowName(r)) && Number(r.cm) > 0
  const pieceOf = (r: Row) => unitPrice(r) * (Number(r.cm) || 0)                      // цена штуки = см × цена за см
  const tooBig = rows.filter(r => filled(r) && izdRow(r) && unitPrice(r) > IZD_MAX_PER_CM)
  const perCmOf = (r: Row) => Math.round(unitPrice(r) / Number(r.cm) * 1e6) / 1e6
  const fixPerCm = () => setRows(rs => rs.map(r => (filled(r) && izdRow(r) && unitPrice(r) > IZD_MAX_PER_CM) ? { ...r, price: String(perCmOf(r)) } : r))
  // Изделие без цвета — ошибка: у комплектующих обязателен реальный RAL (не «дерево» тоже ок).
  const noColor = rows.filter(r => filled(r) && isIzdelie(rowName(r)) && !r.color && !extractRal(rowName(r)))
  const valid = hasPos && (!needCustomer || !!cid) && (stockMode || noPrice.length === 0) && noColor.length === 0 && (stockMode || tooBig.length === 0)

  // Синхронизировать строки → позиции существующей карточки (плечо-заказ).
  async function syncPositions(cardId: string) {
    const keep = new Set<string>()
    for (const r of rows) {
      if (!(r.name || r.productId) || !(Number(r.qty) > 0)) continue
      const name = itemName(r)
      const body: any = { name1c: name, oral: name, qty: Number(r.qty), unit: 'шт', price: Math.round(unitPrice(r) * 1e6) / 1e6, productId: r.productId || undefined, widthCm: Number(r.cm) || undefined }
      if (r.id) { await updatePosition(cardId, r.id, body); keep.add(r.id) }
      else { const res: any = await addPosition(cardId, body); if (res?.data?.position?.id) keep.add(res.data.position.id) }
    }
    // удалить убранные мастером позиции
    for (const p of (order?.positions || [])) if (!keep.has(p.id) && !rows.some(r => r.id === p.id)) { try { await deletePosition(cardId, p.id) } catch {} }
  }

  async function done() {
    if (!hasPos) { showMsg('Добавьте хотя бы одну позицию'); return }
    if (noColor.length) { showMsg(`⚠ Выберите цвет для изделия: ${noColor.map(r => rowName(r)).join(', ')}`); return }
    if (!stockMode && needCustomer && !cid) { showMsg('Выберите заказчика — без него карточку создать нельзя'); return }
    if (!stockMode && noPrice.length) { showMsg(`Укажите цену: ${noPrice.map(r => r.name || 'позиция').join(', ')}`); return }
    setBusy(true)
    try {
      // Производство НА ЗАПАС: без покупателя/оплаты — просто выпуск на склад Нипы.
      if (stockMode) {
        const items = rows.filter(r => (r.name || r.productId) && Number(r.qty) > 0).map(r => ({ name: rowName(r), color: r.color || undefined, cm: r.cm || undefined, qty: Number(r.qty), productId: r.productId || undefined }))
        const res: any = await produceStock({ uid, items, date: workDate })
        showMsg(res?.ok ? `📦 Выпущено на склад: ${res.produced} поз.${res.number ? ` (${res.number})` : ''}` : `⚠ ${res?.error || 'Не удалось'}`)
        if (res?.ok === false) { setBusy(false); return }
      }
      else if (order?.id && editOnly) {
        // Правка на месте: позиции/цены/кол-во + заказчик, комментарий, проект. Этап карточки (Принял/В работе/…) не меняем.
        await syncPositions(order.id)
        const LABEL = 'Прямой заказ на производство'
        // Отказ сервера показываем как есть: «Долг к головному» на уже проведённой карточке
        // не включается (нужна отмена продажи) — молчать нельзя, иначе мастер думает, что сохранилось.
        const up: any = await updateCard(order.id, { contactId: cid || undefined, specProjectId: specProjectId || '', comment: note.trim() || (order.comment === LABEL ? LABEL : ''), debtHead: debtHq })
        if (up?.ok === false || up?.data?.ok === false) { showMsg('⚠ ' + (up?.error || up?.data?.error || 'Не удалось сохранить')); setBusy(false); return }
        showMsg('✓ Изменения сохранены')
      }
      else if (order?.id) { await syncPositions(order.id); await orderAction(order.id, 'produceStart'); showMsg('✓ Обновлено') }
      else {
        // Прямой заказ: создаём карточку сразу изготовленной (готова к логисту)
        const positions = rows.filter(r => (r.name || r.productId) && Number(r.qty) > 0).map(r => { const name = itemName(r); return { name1c: name, oral: name, qty: Number(r.qty), unit: 'шт', price: Math.round(unitPrice(r) * 1e6) / 1e6, productId: r.productId || undefined, widthCm: Number(r.cm) || undefined } })
        // ДОЛГ К ГОЛОВНОМУ уходит ОДНИМ запросом с карточкой (debtHead): карточка заднего дня
        // проводится сразу внутри createOrder, и пометка отдельным updateCard опаздывала —
        // расходная выписывалась прямо на заказчика, цепочка в головной не поднималась.
        // похожая карточка этого заказчика уже есть — спросить, прежде чем заводить вторую
        if (!(await confirmSimilar({ kind: 'sale', contactId: cid || undefined, uid, positions: positions.map((p: any) => ({ name: p.name1c, qty: Number(p.qty) })) }))) { setBusy(false); return }
        const res: any = await createClientOrder({ comment: note.trim() || 'Прямой заказ на производство', prodOrder: true, contactId: cid, specProjectId: specProjectId || undefined, positions, date: workDate, debtHead: debtHq }, uid)
        if (res?.ok && res.data?.id) {
          // Если приём не прошёл — карточка осталась с пустым prod_phase. Она видна во вкладке
          // «Заказы на производство» (leg=1), мастер примет её вручную; молчать нельзя.
          const acc: any = await orderAction(res.data.id, 'produceAccept')
          showMsg(acc?.ok === false
            ? `⚠ Карточка ${res.data.id} создана, но не принята — примите во вкладке «Заказы на производство»`
            : '✓ Заказ создан — к выполнению')
        }
        else { showMsg('⚠ ' + (res?.error || 'Не удалось создать')); setBusy(false); return }
      }
      onDone()
    } catch { showMsg('⚠ Ошибка') } finally { setBusy(false) }
  }

  const th: React.CSSProperties = { padding: '6px 6px', fontSize: 11, fontWeight: 700, color: '#5f5952', textAlign: 'left', whiteSpace: 'nowrap' }
  const qpill = (on: boolean): React.CSSProperties => ({ padding: '7px 13px', borderRadius: 20, border: 'none', fontSize: 13, fontWeight: on ? 700 : 500, cursor: 'pointer', fontFamily: 'inherit', background: on ? PRIMARY : '#f1efec', color: on ? '#fff' : '#4a4640' })
  return (
    <div style={{ background: '#fff', borderRadius: 14, boxShadow: '0 0 0 1.5px #e6e2dc', padding: 14, marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>{stockMode ? '📦 Запасы на склад' : `${editOnly ? '✎ Изменение' : '🔧'} ${order?.id || 'Прямой заказ'}`}</span>
        {editOnly && onCancel && <button onClick={onCancel} style={{ marginLeft: 'auto', border: '1.5px solid #e6e2dc', background: '#fff', color: '#5f5952', borderRadius: 8, padding: '5px 12px', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 700, fontSize: 13 }}>✕ Закрыть</button>}
        <span style={{ fontSize: 11, background: '#f3eeff', color: '#7a3aaa', padding: '2px 8px', borderRadius: 20, fontWeight: 700, order: -1 }}>{stockMode ? 'Без покупателя и оплаты' : order ? (order.status || 'К выполнению') : 'Новый заказ'}</span>
      </div>
      {stockMode && <div style={{ background: '#eef7f0', color: '#2e8a5e', borderRadius: 8, padding: '8px 11px', marginBottom: 10, fontSize: 12.5, fontWeight: 600 }}>📦 Укажите, сколько комплектующих/изделий сделано на запас — выпустим прямо на склад Нипы (без чека, в Кассе дня → «производство в запас»).</div>}

      <div style={{ display: stockMode ? 'none' : 'flex', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <label style={{ fontSize: 11, fontWeight: 700, color: '#5f5952' }}>ЗАКАЗЧИК {needCustomer && <span style={{ color: '#c1121c' }}>*</span>}</label>
          <div style={{ borderRadius: 8, boxShadow: needCustomer && !cid ? '0 0 0 1.5px #e6a6a6' : 'none' }}>
            <ContragentPicker contragents={contragents} value={cid} onPick={(c: any) => { setCid(c.id); setSpecProjectId(''); const pt = c.priceType || 'retail'; setRows(rs => rs.map(r => { const pr = r.productId ? priceForClient(products.find((x: any) => x.id === r.productId), pt) : 0; return pr > 0 ? { ...r, price: String(pr) } : r })) }} placeholder="— выберите заказчика —" />
          </div>
          {needCustomer && !cid && <div style={{ fontSize: 11, color: '#c1121c', marginTop: 3 }}>Обязательно — без заказчика карточку не создать</div>}
          {/* Долг к головному: цены считаются по прайсу Адал Строй 2 под тип цены заказчика. */}
          {hqOrgId && (
            <button type="button" onClick={() => setDebtHq(v => !v)}
              title="Заказ уходит в долг головному: цена берётся из прайса Адал Строй 2 по типу цены заказчика"
              style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 7, border: `1.5px solid ${debtHq ? '#7a3aaa' : '#e6e2dc'}`, background: debtHq ? '#f3eeff' : '#fff', color: debtHq ? '#7a3aaa' : '#5f5952', borderRadius: 9, padding: '6px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 700 }}>
              <span style={{ width: 16, height: 16, borderRadius: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: '#fff', background: debtHq ? '#7a3aaa' : 'transparent', boxShadow: `inset 0 0 0 2px ${debtHq ? '#7a3aaa' : '#cfc8bf'}` }}>{debtHq ? '✓' : ''}</span>
              🏢 Долг к головному{debtHq && <span style={{ fontWeight: 500, color: '#8a7fa8' }}>· цены Адал Строй 2</span>}
            </button>
          )}
        </div>
        {/* Проекты заказчика — появляются при выборе клиента, если у него есть проекты */}
        {cid && clientProjs.length > 0 && (
          <div style={{ flex: '1 1 180px', minWidth: 0 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#7a3aaa' }}>🏷 ＋ ДОБАВИТЬ В ПРОЕКТ</label>
            <select value={specProjectId} onChange={e => setSpecProjectId(e.target.value)} style={{ ...inp, height: 34, border: '1.5px solid #e6ddf3' }}>
              <option value="">— без проекта —</option>
              {clientProjs.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        )}
        <div style={{ width: 130 }}>
          <label style={{ fontSize: 11, fontWeight: 700, color: '#5f5952' }}>ЦЕНА ЗА СМ</label>
          <input style={inp} inputMode="decimal" value={priceCm} onChange={e => setPriceCm(e.target.value.replace(/[^0-9.,]/g, ''))} placeholder="тг/см" />
        </div>
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <label style={{ fontSize: 11, fontWeight: 700, color: '#5f5952' }}>КОММЕНТАРИЙ</label>
          <input style={inp} value={note} onChange={e => setNote(e.target.value)} placeholder="напр. для Асета, к 15:00…" />
        </div>
      </div>

      {/* Наружная моделька: сверху цвета, снизу виды из папки «Комплектующие» (Изделие/Нар.угол/H-профиль) */}
      <div style={{ border: '1.5px solid #ece8e2', borderRadius: 12, padding: 12, marginBottom: 10, background: '#fcfbf9' }}>
        <div style={{ fontSize: 11, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em', marginBottom: 8 }}>ЦВЕТ</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 9, marginBottom: 12, alignItems: 'flex-start' }}>
          {ralOrdered(allColors).map(c => {
            const on = qColor === c.code
            return (
              <button key={c.code} type="button" onClick={() => setQColor(on ? '' : c.code)} title={`${c.code} · ${c.name}`}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, border: 'none', background: 'none', cursor: 'pointer', padding: 0, fontFamily: 'inherit', width: 38 }}>
                <span style={{ width: on ? 32 : 26, height: on ? 32 : 26, borderRadius: '50%', background: c.bg || c.hex, boxShadow: on ? '0 0 0 3px rgba(212,97,58,.3), inset 0 0 0 1.5px rgba(0,0,0,.12)' : 'inset 0 0 0 1.5px rgba(0,0,0,.14)', transition: 'all .12s' }} />
                <span style={{ fontSize: 9, fontWeight: on ? 800 : 500, color: on ? PRIMARY : '#6b645b' }}>{c.code === 'decor' ? 'дерево' : c.code}</span>
              </button>
            )
          })}
          <button type="button" onClick={() => setAllColors(v => !v)} title={allColors ? 'Скрыть' : 'Показать все цвета'}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, border: 'none', background: 'none', cursor: 'pointer', padding: 0, fontFamily: 'inherit', width: 38 }}>
            <span style={{ width: 26, height: 26, borderRadius: '50%', background: '#f1efec', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, boxShadow: 'inset 0 0 0 1.5px rgba(0,0,0,.1)' }}>{allColors ? '🙈' : '👁'}</span>
            <span style={{ fontSize: 9, color: '#6b645b' }}>{allColors ? 'скрыть' : 'ещё'}</span>
          </button>
        </div>
        <div style={{ fontSize: 11, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em', marginBottom: 8 }}>КОМПЛЕКТУЮЩИЕ</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
          {ACC.map(k => <button key={k.key} type="button" onClick={() => setQKind(qKind === k.key ? '' : k.key)} style={qpill(qKind === k.key)}>{k.label}</button>)}
        </div>
        {accKind && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            {accKind.measure && <>
              <span style={{ fontSize: 13, color: '#5f5952' }}>Длина:</span>
              <input ref={cmRef} style={{ ...inp, width: 74, textAlign: 'center' }} inputMode="numeric" value={qCm}
                onChange={e => setQCm(e.target.value.replace(/\D/g, '').slice(0, 4))}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (advRef.current) clearTimeout(advRef.current); qtyRef.current?.focus(); qtyRef.current?.select() } }}
                placeholder="см" />
              <span style={{ fontSize: 13, color: '#5f5952' }}>см ×</span>
            </>}
            <input ref={qtyRef} style={{ ...inp, width: 56, textAlign: 'center' }} inputMode="numeric" value={qQty}
              onChange={e => setQQty(e.target.value.replace(/\D/g, '').slice(0, 3))}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addQuick() } }}
              placeholder="шт" />
            <button type="button" onClick={addQuick} style={{ border: 'none', borderRadius: 8, padding: '7px 16px', background: '#2e8a5e', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>＋ Добавить{qColor ? ` · ${qColor === 'decor' ? 'дерево' : qColor}` : ''}</button>
          </div>
        )}
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
          <thead><tr style={{ background: '#f8f6f3' }}>
            <th style={th}>№</th><th style={{ ...th, minWidth: 150 }}>НОМЕНКЛАТУРА (цвет)</th><th style={{ ...th, textAlign: 'right' }}>СМ</th><th style={{ ...th, textAlign: 'right' }}>ШТ</th><th style={{ ...th, textAlign: 'right' }}>ЦЕНА</th><th style={{ ...th, textAlign: 'right' }}>СУММА</th><th style={th}></th>
          </tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} style={{ borderTop: '1px solid #f1efec' }}>
                <td style={{ padding: '4px 6px', fontSize: 12, color: '#837c72' }}>{i + 1}</td>
                <td style={{ padding: '4px 4px', minWidth: 150 }}><NomInline products={products} value={r.productId} name={r.name} onPick={(p: any) => { const pr = priceForClient(p); setRow(i, { productId: p.id, name: p.name, color: p.color || extractRal(p.name), ...(p.widthCm != null ? { cm: String(p.widthCm) } : {}), ...(pr > 0 ? { price: String(pr) } : {}) }) }} /></td>
                <td style={{ padding: '4px 4px', width: 64 }}><input style={{ ...inp, width: 58, textAlign: 'right' }} inputMode="decimal" value={r.cm} onChange={e => { const cm = e.target.value.replace(/[^0-9.,]/g, ''); setRow(i, { cm, name: r.name ? itemName({ name: r.name, color: r.color, cm }) : r.name }) }} placeholder="см" /></td>
                <td style={{ padding: '4px 4px', width: 56 }}><input data-qty style={{ ...inp, width: 50, textAlign: 'right' }} inputMode="numeric" value={r.qty} onChange={e => setRow(i, { qty: e.target.value.replace(/[^0-9.,]/g, '') })} placeholder="шт" /></td>
                <td style={{ padding: '4px 4px', width: 84, textAlign: 'right', fontSize: 13 }}>
                  <input style={{ ...inp, width: 74, textAlign: 'right' }} inputMode="decimal" value={r.price} onChange={e => setRow(i, { price: e.target.value.replace(/[^0-9.,]/g, '') })} placeholder={isIzdelie(rowName(r)) ? 'за см' : 'цена'} title={isIzdelie(rowName(r)) ? 'цена за см (сумма = см × кол-во × цена)' : 'цена за штуку'} />
                  {izdRow(r) && unitPrice(r) > 0 && <div data-izd-piece style={{ fontSize: 10.5, lineHeight: 1.25, marginTop: 2, fontWeight: 700, color: unitPrice(r) > IZD_MAX_PER_CM ? '#c1121c' : '#7a3aaa', whiteSpace: 'nowrap' }}>1 шт = {Math.round(pieceOf(r)).toLocaleString('ru-RU')} ₸ ({r.cm} см × {unitPrice(r)})</div>}
                </td>
                <td style={{ padding: '4px 6px', width: 90, textAlign: 'right', fontSize: 13, fontWeight: 700 }}>{rowSum(r) ? Math.round(rowSum(r)).toLocaleString('ru-RU') : '—'}</td>
                <td style={{ padding: '4px 4px', width: 46, whiteSpace: 'nowrap' }}>
                  <button onClick={() => setRows(rs => [...rs.slice(0, i + 1), { ...r, id: undefined }, ...rs.slice(i + 1)])} title="Клонировать" style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 13 }}>📋</button>
                  <button onClick={() => setRows(rs => rs.length > 1 ? rs.filter((_, j) => j !== i) : rs)} title="Удалить" style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 14, color: '#c1121c' }}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button onClick={() => setCatalog(true)} style={{ border: 'none', borderRadius: 8, padding: '7px 16px', background: PRIMARY, color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>📖 Каталог</button>
        <button onClick={() => setRows(rs => [...rs, blank()])} style={{ border: '1.5px dashed #d8d3cc', borderRadius: 7, padding: '5px 14px', background: 'none', cursor: 'pointer', fontSize: 13, color: '#5f5952', fontFamily: 'inherit' }}>＋ Пустая строка</button>
      </div>
      {catalog && <NomPicker onPick={addFromCatalog} onClose={() => setCatalog(false)} />}

      <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 12, paddingTop: 12, borderTop: '1px solid #f1efec', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: '#5f5952' }}>Всего: <b style={{ color: '#26231f' }}>{totalCm}</b> см</span>
        <span style={{ fontSize: 13 }}>Итого: <b>{Math.round(grand).toLocaleString('ru-RU')} ₸</b></span>
        {noColor.length > 0 && <span style={{ fontSize: 12.5, fontWeight: 700, color: '#c1121c' }}>⚠ Без цвета: {noColor.length} изд. — выберите цвет (RAL)</span>}
        {!stockMode && tooBig.length > 0 && (
          <span data-izd-toobig style={{ fontSize: 12.5, fontWeight: 700, color: '#c1121c', display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            ⚠ {rowName(tooBig[0])}: {unitPrice(tooBig[0]).toLocaleString('ru-RU')} ₸ за см — это цена за штуку?{tooBig.length > 1 ? ` (и ещё ${tooBig.length - 1})` : ''}
            <button type="button" onClick={fixPerCm} style={{ border: 'none', borderRadius: 7, padding: '5px 11px', background: '#c1121c', color: '#fff', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>Пересчитать: {unitPrice(tooBig[0]).toLocaleString('ru-RU')} ÷ {Number(tooBig[0].cm)} см = {perCmOf(tooBig[0]).toLocaleString('ru-RU')} ₸/см</button>
          </span>
        )}
        {!stockMode && noPrice.length > 0 && <span style={{ fontSize: 12.5, fontWeight: 600, color: '#c0532a' }}>⚠ Без цены: {noPrice.length} поз. — впишите «тг за шт» или цену за см</span>}
        <button onClick={done} disabled={busy || !valid} style={{ marginLeft: 'auto', padding: '9px 20px', borderRadius: 8, border: 'none', background: valid ? (stockMode ? '#2e8a5e' : '#7a3aaa') : '#e6e2dc', color: '#fff', cursor: valid ? 'pointer' : 'not-allowed', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', opacity: busy ? .6 : 1 }}>{busy ? '...' : stockMode ? '📦 Внести на склад' : editOnly ? '✓ Сохранить изменения' : '✓ Создать карточку'}</button>
      </div>
    </div>
  )
}
