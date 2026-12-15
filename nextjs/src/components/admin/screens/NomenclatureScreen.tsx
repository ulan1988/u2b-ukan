'use client'
import { useLoad } from '@/lib/screenActive'
// Номенклатура — портирован из Улкана 1:1 (дерево групп/категорий/подгрупп,
// крошки, инлайн-правка, режим правки цен, модалка добавления). API → /api/products.
import { useState, useEffect, useCallback, useMemo, useRef, Fragment, type CSSProperties, type KeyboardEvent } from 'react'
import { COLORS } from '@/lib/colors'
import { listProducts, addProduct, editProduct, archiveProduct, listUnits, listFolders, createFolder, renameFolder, deleteFolder, moveFolder, hideFolder, bulkSetPrices, copyColorPrices, reorderProducts } from '@/lib/api/refs'
import { useAdmin } from '@/components/admin/AdminChrome'
import { extractRal } from '@/lib/ral'
import { matchWords } from '@/lib/search'
import { cursorTo } from '@/lib/smartCursor'

// Безцветный товар (оцинковка «(ЦВ)», аксессуар) — в имени нет RAL-кода. Хранится ОДИН раз
// на уровне категории (подгруппа пустая) и показывается в каждой цветной подгруппе этой категории.
const isColorless = (name: string) => extractRal(name) === ''

interface NomItem { id: string; name: string; unit: string; group: string; cat: string; subgroup: string; sortOrder?: number; priceIn?: number; priceRetail?: number; priceOpt?: number; priceSpec?: number }

// Цвета колонок цен: у каждого вида цены свой фон, чтобы столбцы делились чётко (Приход/Розн/Опт/Спец).
const PCOL: Record<string, { c: string; hbg: string; bg: string }> = {
  priceIn: { c: '#6b645b', hbg: '#efece7', bg: '#faf8f5' },       // приход — нейтральный
  priceRetail: { c: '#2e8a5e', hbg: '#e4f2ea', bg: '#f2fbf6' },   // розница — зелёный
  priceOpt: { c: '#2a5aaa', hbg: '#e5eefa', bg: '#f2f7fd' },      // опт — синий
  priceSpec: { c: '#7a3aaa', hbg: '#f0e8f9', bg: '#f8f3fd' },     // спец — фиолетовый
}

const INP: React.CSSProperties = { width: '100%', padding: '8px 12px', borderRadius: 7, fontSize: 14, border: '1.5px solid #e6e2dc', background: '#fff', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' }
const LBL: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: '#5f5952', marginBottom: 4, display: 'block', letterSpacing: '.04em' }

export default function NomenclatureScreen() {
  const { orgId, orgName, orgs, switchOrg, canSwitchOrg, orgColor } = useAdmin()   // цены продажи показываем/правим для выбранной орг
  const [items, setItems] = useState<NomItem[]>([])
  const [dragId, setDragId] = useState<string | null>(null)   // перетаскивание строки товара (упорядочить)
  const [loading, setLoading] = useState(false)
  const [selGroup, setSelGroup] = useState<string | null>(null)
  const [selCat, setSelCat] = useState<string | null>(null)
  const [selSubgroup, setSelSubgroup] = useState<string | null>(null)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const [openCats, setOpenCats] = useState<Record<string, boolean>>({})
  const [search, setSearch] = useState('')
  const [showArchived, setShowArchived] = useState(false)   // архивные скрыты по умолчанию
  const [selThick, setSelThick] = useState('')              // фильтр по толщине (0,35/0,4/0,45 — из имени)
  const [editItem, setEditItem] = useState<NomItem | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [newItem, setNewItem] = useState({ name: '', unit: 'шт', group: '', cat: '', subgroup: '' })
  const [units, setUnits] = useState<any[]>([])
  const [folders, setFolders] = useState<{ grp: string; cat: string; sub: string; hidden?: boolean }[]>([])
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [moveSrc, setMoveSrc] = useState<{ grp: string; cat: string; sub: string; label: string } | null>(null)
  const [infoItem, setInfoItem] = useState<any>(null)   // модалка «карточка товара» (полные данные: имя/дерево/ед./алиас)
  const [infoForm, setInfoForm] = useState<{ name: string; unit: string; category: string; group: string; cat: string; subgroup: string; alias: string }>({ name: '', unit: 'шт', category: 'goods', group: '', cat: '', subgroup: '', alias: '' })
  const [infoBusy, setInfoBusy] = useState(false)
  const [toast, setToast] = useState('')
  useEffect(() => { listUnits().then((u: any) => { setUnits(u || []); const def = (u || []).find((x: any) => x.isDefault); if (def) setNewItem(p => ({ ...p, unit: def.name })) }) }, [])
  const reloadFolders = useCallback(async () => { const f = await listFolders(orgId); setFolders((f as any) || []) }, [orgId])
  useLoad(reloadFolders, [reloadFolders])
  // УСТАНОВКА ЦЕН (правило владельца 25.11.2026): одна кнопка сверху — и цены правятся прямо в ячейках.
  // Вышел из ячейки (Enter, Tab, щелчок мимо) — цена сохранена. Карандаш и галочка в строке для цены не нужны.
  // Режим запоминается на устройстве: открыл номенклатуру — ячейки уже готовы к вводу.
  const [priceEdit, setPriceEdit] = useState(false)
  useEffect(() => { try { if (localStorage.getItem('u2b_nom_prices') === '1') setPriceEdit(true) } catch { /* хранилище недоступно */ } }, [])
  const togglePrices = () => setPriceEdit(v => { const n = !v; try { localStorage.setItem('u2b_nom_prices', n ? '1' : '0') } catch { /* хранилище недоступно */ } return n })
  const [cellDraft, setCellDraft] = useState<Record<string, string>>({})                      // «товар:поле» → что набрано, пока не сохранено
  const [cellMark, setCellMark] = useState<Record<string, 'saving' | 'ok' | 'err'>>({})       // подсветка ячейки: сохранено / ошибка
  const cellQueue = useRef<Record<string, Promise<void>>>({})                                 // сохранения одной ячейки идут по очереди
  const cellEsc = useRef('')                                                                  // Esc: выйти из ячейки без сохранения
  const itemsRef = useRef<NomItem[]>([])
  useEffect(() => { setCellDraft({}); setCellMark({}) }, [orgId])                             // у другой орг свои цены — несохранённое не переносим
  const [pricesDraft, setPricesDraft] = useState<Record<string, { priceIn: string; priceRetail: string; priceOpt: string; priceSpec: string }>>({})
  const [bulk, setBulk] = useState({ priceIn: '', priceRetail: '', priceOpt: '', priceSpec: '' })   // цена «на всех показанных»
  const [bulkBusy, setBulkBusy] = useState(false)
  // Копирование цен на другой цвет (подгруппу той же категории)
  const [copyOpen, setCopyOpen] = useState(false)
  const [copyTargets, setCopyTargets] = useState<string[]>([])
  const [copyCols, setCopyCols] = useState({ priceIn: false, retail: true, opt: true, spec: true })
  const [copyBusy, setCopyBusy] = useState(false)
  const [copyRes, setCopyRes] = useState<{ updated: number; missedCount: number } | null>(null)

  function showMsg(msg: string) { setToast(msg); setTimeout(() => setToast(''), 2500) }

  type PField = 'priceIn' | 'priceRetail' | 'priceOpt' | 'priceSpec'
  const priceVal = (item: NomItem, f: PField) => pricesDraft[item.id]?.[f] ?? String(item[f] ?? 0)
  function setPrice(item: NomItem, f: PField, val: string) {
    const clean = val.replace(/[^0-9.,]/g, '')
    setPricesDraft(prev => ({ ...prev, [item.id]: {
      priceIn: prev[item.id]?.priceIn ?? String(item.priceIn ?? 0),
      priceRetail: prev[item.id]?.priceRetail ?? String(item.priceRetail ?? 0),
      priceOpt: prev[item.id]?.priceOpt ?? String(item.priceOpt ?? 0),
      priceSpec: prev[item.id]?.priceSpec ?? String(item.priceSpec ?? 0),
      [f]: clean,
    } }))
  }
  const num = (s: string) => Number((s || '0').replace(',', '.')) || 0
  itemsRef.current = items
  const cellKey = (id: string, f: PField) => `${id}:${f}`
  // Вышли из ячейки — сохраняем ОДНУ цену одного товара. Закуп (priceIn) — общий шаблон на все орг;
  // розница/опт/спец — цены выбранной орг (orgId). Список не перезагружаем: прокрутка и курсор на месте.
  function saveCell(id: string, f: PField) {
    const k = cellKey(id, f); const raw = cellDraft[k]
    const drop = () => setCellDraft(p => { if (p[k] !== raw) return p; const n = { ...p }; delete n[k]; return n })
    if (cellEsc.current === k) { cellEsc.current = ''; setCellDraft(p => { const n = { ...p }; delete n[k]; return n }); return }
    if (raw === undefined) return
    cellQueue.current[k] = (cellQueue.current[k] || Promise.resolve()).then(async () => {
      const cur = itemsRef.current.find(x => x.id === id); if (!cur) return
      const v = num(raw)
      if (Math.abs(v - (Number(cur[f]) || 0)) < 0.0000005) { drop(); return }   // цена не изменилась — на сервер не ходим
      setCellMark(p => ({ ...p, [k]: 'saving' }))
      const r = await bulkSetPrices({ ids: [id], orgId, [f]: v })
      if (!r.ok) { setCellMark(p => ({ ...p, [k]: 'err' })); showMsg('⚠ Цена не сохранена: ' + (r.error || 'ошибка') + ' — ' + cur.name); return }
      itemsRef.current = itemsRef.current.map(x => x.id === id ? { ...x, [f]: v } : x)
      setItems(p => p.map(x => x.id === id ? { ...x, [f]: v } : x))
      drop()   // пока сохраняли, ячейку могли править дальше — тогда набранное остаётся
      setCellMark(p => ({ ...p, [k]: 'ok' }))
      setTimeout(() => setCellMark(p => { if (p[k] !== 'ok') return p; const n = { ...p }; delete n[k]; return n }), 1500)
    }).catch(() => { setCellMark(p => ({ ...p, [k]: 'err' })); showMsg('⚠ Цена не сохранена — нет связи') })
  }
  // УМНЫЙ КУРСОР: Enter и ↓ — в ту же колонку строкой ниже, ↑ — выше, Esc — вернуть прежнюю цену.
  function cellKeys(e: KeyboardEvent<HTMLInputElement>, id: string, f: PField) {
    if (e.key === 'Escape') { cellEsc.current = cellKey(id, f); e.currentTarget.blur(); return }
    const dir = (e.key === 'Enter' || e.key === 'ArrowDown') ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    const all = Array.from(document.querySelectorAll<HTMLInputElement>(`input[data-pcell="${f}"]`))
    const next = all[all.indexOf(e.currentTarget) + dir]
    if (next) cursorTo(next); else e.currentTarget.blur()
  }

  // Цена «на всех показанных»: заполненные поля → всем товарам текущего фильтра (для выбранной орг).
  async function applyBulk() {
    const fields: Record<string, number> = {}
    for (const k of ['priceIn', 'priceRetail', 'priceOpt', 'priceSpec'] as const) {
      const s = (bulk[k] || '').trim(); if (s === '') continue
      const v = Number(s.replace(',', '.')); if (!Number.isNaN(v)) fields[k] = v
    }
    if (!Object.keys(fields).length) { showMsg('Впишите цену в строке сверху'); return }
    const ids = filtered.map(i => i.id)
    if (!ids.length) { showMsg('Нет товаров в списке'); return }
    if (!confirm(`Поставить цену для ${ids.length} товаров — «${orgName || 'орг не выбрана'}»?`)) return
    setBulkBusy(true)
    const r = await bulkSetPrices({ ids, orgId, ...fields })
    setBulkBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Ошибка')); return }
    setBulk({ priceIn: '', priceRetail: '', priceOpt: '', priceSpec: '' }); load(); showMsg(`✓ Цена применена к ${r.data?.count ?? ids.length} товарам`)
  }

  // «Загрузка…» — только при первом открытии. На фоновых перезагрузках (после сохранения цены)
  // НЕ прячем таблицу — иначе тело перемонтируется и список прыгает в начало (теряется прокрутка).
  const didInit = useRef(false)
  const load = useCallback(async () => {
    if (!didInit.current) setLoading(true)
    try {
      const data = await listProducts(orgId, true, true)   // только шаблон: собранные варианты живут на складе
      setItems((data as any[]).map(p => ({ ...p, priceIn: Number(p.priceIn), priceRetail: Number(p.priceRetail), priceOpt: Number(p.priceOpt), priceSpec: Number(p.priceSpec) })))
    } catch { showMsg('Ошибка загрузки') }
    finally { didInit.current = true; setLoading(false) }
  }, [orgId])
  useLoad(load, [load])

  const norm = (s: string) => (s || '').trim().toLowerCase().replace(/ё/g, 'е')
  const inGroup = (i: NomItem, g: string) => norm(i.group) === norm(g) || norm(i.cat) === norm(g)
  const inCat = (i: NomItem, g: string, c: string) =>
    (norm(i.group) === norm(g) && norm(i.cat) === norm(c)) || (norm(i.group) === norm(c) && norm(i.cat) === norm(g))

  // Архивные скрыты, пока не включён показ (тумблер).
  const visible = showArchived ? items : items.filter((i: any) => !i.archived)

  // Толщина из имени («0,45мм», «0,4мм»…) — для фильтра-чипов (как цвет в пикере).
  const extractThick = (n: string) => { const m = (n || '').match(/(\d[.,]\d+)\s*мм/i); return m ? m[1].replace('.', ',') : '' }
  const baseItems = visible.filter(item => {
    if (search) return matchWords(search, item.name)
    if (selSubgroup) return inCat(item, selGroup!, selCat!) && (norm(item.subgroup) === norm(selSubgroup) || isColorless(item.name))
    if (selCat) return inCat(item, selGroup!, selCat!)
    if (selGroup) return inGroup(item, selGroup)
    return true
  })
  // Толщины, реально присутствующие в текущем списке (чипы). Сортировка по значению.
  const thicks = Array.from(new Set(baseItems.map(i => extractThick(i.name)).filter(Boolean)))
    .sort((a, b) => parseFloat(a.replace(',', '.')) - parseFloat(b.replace(',', '.')))
  const effThick = thicks.includes(selThick) ? selThick : ''   // авто-сброс при смене категории
  const filtered = effThick ? baseItems.filter(i => extractThick(i.name) === effThick) : baseItems

  // Перетаскивание: переставить товар ВНУТРИ своей подгруппы, пересчитать и сохранить порядок (sortOrder).
  const sgKey = (x: any) => (x.subgroup || '').trim().toLowerCase()
  async function moveItem(fromId: string, toId: string) {
    if (!fromId || fromId === toId) return
    const from = items.find(i => i.id === fromId); const to = items.find(i => i.id === toId)
    if (!from || !to) return
    if (sgKey(from) !== sgKey(to)) { showMsg('Переставлять можно внутри одной подгруппы'); return }
    const group = items.filter(i => sgKey(i) === sgKey(from))
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.name.localeCompare(b.name, 'ru'))
    const arr = group.filter(i => i.id !== fromId)
    const idx = arr.findIndex(i => i.id === toId)
    arr.splice(idx < 0 ? arr.length : idx, 0, from)   // вставить ПЕРЕД целевым
    const updates = arr.map((i, k) => ({ id: i.id, sortOrder: (k + 1) * 10 }))
    const byId = new Map(updates.map(u => [u.id, u.sortOrder]))
    setItems(prev => prev.map(i => byId.has(i.id) ? { ...i, sortOrder: byId.get(i.id)! } : i))
    try { await reorderProducts(updates) } catch { showMsg('Не удалось сохранить порядок') }
  }

  // Соседние цвета (подгруппы) той же категории — получатели копирования цен.
  const siblingSubs = useMemo(() => {
    if (!selSubgroup || !selGroup || !selCat) return [] as string[]
    const set = new Set<string>()
    for (const i of visible) if (inCat(i, selGroup, selCat) && i.subgroup && norm(i.subgroup) !== norm(selSubgroup)) set.add(i.subgroup)
    for (const f of folders) if (f.sub && norm(f.grp) === norm(selGroup) && norm(f.cat) === norm(selCat) && norm(f.sub) !== norm(selSubgroup)) set.add(f.sub)
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ru'))
  }, [visible, folders, selGroup, selCat, selSubgroup])

  async function doCopy() {
    if (!selSubgroup || !copyTargets.length) { showMsg('Выберите цвета-получатели'); return }
    if (!copyCols.priceIn && !copyCols.retail && !copyCols.opt && !copyCols.spec) { showMsg('Выберите колонки цен'); return }
    setCopyBusy(true); setCopyRes(null)
    try {
      const r: any = await copyColorPrices({ orgId, sourceSub: selSubgroup, targetSubs: copyTargets, cols: copyCols })
      if (!r || r.error) { showMsg('⚠ ' + (r?.error || 'Не удалось')); return }
      setCopyRes({ updated: r.updated, missedCount: r.missedCount })
      await load(); showMsg(`✓ Обновлено ${r.updated}${r.missedCount ? `, без пары ${r.missedCount}` : ''}`)
    } finally { setCopyBusy(false) }
  }

  const countGroup = (g: string) => visible.filter(i => inGroup(i, g)).length
  const countCat = (g: string, c: string) => visible.filter(i => inCat(i, g, c)).length
  const countSubgroup = (g: string, c: string, s: string) => visible.filter(i => inCat(i, g, c) && norm(i.subgroup) === norm(s)).length

  // Карандаш ✏ = построчная правка ЦЕН (имя/дерево не трогаем — это общий шаблон).
  async function handleSave(item: NomItem) {
    const d = pricesDraft[item.id]
    const patch: any = { orgId }
    if ((item.name || '').trim()) patch.name = item.name.trim()   // имя — общий шаблон (для всех орг)
    if (d) { patch.priceIn = num(d.priceIn); patch.priceRetail = num(d.priceRetail); patch.priceOpt = num(d.priceOpt); patch.priceSpec = num(d.priceSpec) }
    const r: any = await editProduct(item.id, patch)
    if (r?.ok === false) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setEditItem(null); setPricesDraft(prev => { const n = { ...prev }; delete n[item.id]; return n }); load(); showMsg('✓ Сохранено')
  }
  async function handleCreate() {
    if (!newItem.name) { showMsg('Введите название'); return }
    const r = await addProduct({ ...newItem, orgId })
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Ошибка')); return }
    setShowAdd(false)
    setNewItem({ name: '', unit: 'шт', group: selGroup || '', cat: selCat || '', subgroup: selSubgroup || '' })
    load(); showMsg('✓ Добавлено')
  }
  async function handleDelete(id: string, name?: string) {
    if (!confirm(`Удалить «${name || 'позицию'}» в архив?`)) return
    await archiveProduct(id); load(); showMsg('✓ В архив')
  }
  // Модалка «инфо товара» — алиас для каталога магазина (напр. «Кронштейн короткий»).
  function openInfo(item: any) {
    setInfoItem(item)
    setInfoForm({ name: item.name || '', unit: item.unit || 'шт', category: (item as any).category || 'goods', group: item.group || '', cat: item.cat || '', subgroup: item.subgroup || '', alias: item.alias || '' })
  }
  async function saveInfo() {
    if (!infoItem) return
    const f = infoForm
    if (!f.name.trim()) { showMsg('⚠ Укажите наименование'); return }
    setInfoBusy(true)
    const r: any = await editProduct(infoItem.id, {
      name: f.name.trim(), unit: f.unit.trim() || 'шт', category: f.category as any,
      group: f.group.trim(), cat: f.cat.trim(), subgroup: f.subgroup.trim(), alias: f.alias.trim(),
    })
    setInfoBusy(false)
    if (r?.ok === false) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setInfoItem(null); load(); reloadFolders(); showMsg('✓ Сохранено')
  }
  // Подсказки для дерева (существующие значения) — чтобы выбрать или ввести новое.
  const allGroups = useMemo(() => Array.from(new Set(items.map(i => i.group).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru')), [items])
  const allCats = useMemo(() => Array.from(new Set(items.filter(i => !infoForm.group || i.group === infoForm.group).map(i => i.cat).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru')), [items, infoForm.group])
  const allSubs = useMemo(() => Array.from(new Set(items.filter(i => (!infoForm.group || i.group === infoForm.group) && (!infoForm.cat || i.cat === infoForm.cat)).map(i => i.subgroup).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru')), [items, infoForm.group, infoForm.cat])
  function openAdd() {
    setNewItem({ name: '', unit: 'шт', group: selGroup || '', cat: selCat || '', subgroup: selSubgroup || '' })
    setShowAdd(true)
  }

  // Дерево строится из папок (nom_folders) + фактических путей товаров — ничто не пропадает.
  const TREE = useMemo(() => {
    const t: Record<string, Record<string, string[]>> = {}
    const eG = (g: string) => { if (g && !t[g]) t[g] = {} }
    const eC = (g: string, c: string) => { eG(g); if (c && t[g] && !t[g][c]) t[g][c] = [] }
    const eS = (g: string, c: string, s: string) => { eC(g, c); if (s && t[g]?.[c] && !t[g][c].includes(s)) t[g][c].push(s) }
    for (const f of folders) { if (f.sub) eS(f.grp, f.cat, f.sub); else if (f.cat) eC(f.grp, f.cat); else if (f.grp) eG(f.grp) }
    for (const i of items) { if (i.group) { eG(i.group); if (i.cat) { eC(i.group, i.cat); if (i.subgroup) eS(i.group, i.cat, i.subgroup) } } }
    return t
  }, [folders, items])
  const groups = Object.keys(TREE)

  // ── Управление папками ───────────────────────────────────────────────
  async function createGroup() {
    const n = prompt('Название новой группы:')?.trim(); if (!n) return
    const r = await createFolder({ grp: n, orgId }); if (!r.ok) { showMsg(r.error || 'Ошибка'); return }
    await reloadFolders(); setOpenGroups(p => ({ ...p, [n]: true })); showMsg('✓ Группа создана')
  }
  async function createCat(g: string) {
    const n = prompt(`Новая категория в «${g}»:`)?.trim(); if (!n) return
    const r = await createFolder({ grp: g, cat: n, orgId }); if (!r.ok) { showMsg(r.error || 'Ошибка'); return }
    await reloadFolders(); setOpenGroups(p => ({ ...p, [g]: true })); showMsg('✓ Категория создана')
  }
  async function createSub(g: string, c: string) {
    const n = prompt(`Новая подгруппа в «${c}»:`)?.trim(); if (!n) return
    const r = await createFolder({ grp: g, cat: c, sub: n, orgId }); if (!r.ok) { showMsg(r.error || 'Ошибка'); return }
    await reloadFolders(); setOpenCats(p => ({ ...p, [`${g}/${c}`]: true })); showMsg('✓ Подгруппа создана')
  }
  async function renameFolderUI(grp: string, cat: string, sub: string, cur: string) {
    const n = prompt('Новое имя папки:', cur)?.trim(); if (!n || n === cur) return
    const r = await renameFolder({ grp, cat, sub, name: n }); if (!r.ok) { showMsg(r.error || 'Ошибка'); return }
    await reloadFolders(); await load(); showMsg('✓ Переименовано')
  }
  async function deleteFolderUI(grp: string, cat: string, sub: string) {
    if (!confirm('Удалить папку?')) return
    const r = await deleteFolder({ grp, cat, sub }); if (!r.ok) { showMsg(r.error || 'Ошибка'); return }
    await reloadFolders(); showMsg('✓ Папка удалена')
  }
  async function doMove(dst: { grp: string; cat: string; sub: string }) {
    if (!moveSrc) return
    const r = await moveFolder({ src: { grp: moveSrc.grp, cat: moveSrc.cat, sub: moveSrc.sub }, dst })
    if (!r.ok) { showMsg(r.error || 'Ошибка переноса'); return }
    setMoveSrc(null); await reloadFolders(); await load(); showMsg('✓ Папка перенесена')
  }
  // Скрытые из каталога папки (в номенклатуре видны, помечены).
  const hiddenSet = new Set(folders.filter(f => f.hidden).map(f => [f.grp, f.cat, f.sub].filter(Boolean).join('||')))
  const isHidden = (g: string, c = '', s = '') => hiddenSet.has([g, c, s].filter(Boolean).join('||'))
  async function toggleHideUI(grp: string, cat: string, sub: string, cur: boolean) {
    const r = await hideFolder({ grp, cat, sub, hidden: !cur }); if (!r.ok) { showMsg(r.error || 'Ошибка'); return }
    await reloadFolders(); showMsg(!cur ? '✓ Скрыто из каталога' : '✓ Показано в каталоге')
  }
  const ICO: React.CSSProperties = { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 12, padding: '0 3px', lineHeight: 1, color: '#5f5952' }

  return (
    /* Общая шапка админки на этом экране скрыта (AdminChrome) — номенклатура занимает всю высоту. */
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {toast && <div style={{ position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)', background: '#211f1c', color: '#fff', padding: '10px 22px', borderRadius: 10, fontSize: 14, fontWeight: 500, zIndex: 9999 }}>{toast}</div>}

      <div style={{ display: 'flex', gap: 16, flex: 1, overflow: 'hidden' }}>
        {/* Дерево групп */}
        <div style={{ width: 240, flexShrink: 0, background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '8px 10px 8px 14px', background: '#f8f6f3', borderBottom: '1px solid #e6e2dc', fontSize: 12, fontWeight: 700, color: '#5f5952', letterSpacing: '.04em', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>ГРУППЫ</span>
            <button onClick={createGroup} title="Новая группа" style={{ border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', borderRadius: 6, fontSize: 13, lineHeight: 1, padding: '3px 8px', color: COLORS.primary, fontWeight: 700 }}>＋ папка</button>
          </div>
          <div style={{ overflowY: 'auto', flex: 1 }}>
            <div onClick={() => { setSelGroup(null); setSelCat(null); setSelSubgroup(null); setSearch('') }}
              style={{ padding: '9px 14px', cursor: 'pointer', fontSize: 14, fontWeight: !selGroup && !search ? 700 : 400, color: !selGroup && !search ? COLORS.primary : '#26231f', background: !selGroup && !search ? '#fff8f5' : '#fff', borderLeft: `3px solid ${!selGroup && !search ? COLORS.primary : 'transparent'}`, display: 'flex', justifyContent: 'space-between' }}>
              <span>Все</span><span style={{ fontSize: 12, color: '#5f5952' }}>{items.length}</span>
            </div>
            {groups.map(g => {
              const cats = Object.keys(TREE[g]); const isOpen = openGroups[g]; const isSelG = selGroup === g && !selCat; const gHidden = isHidden(g)
              return (
                <div key={g}>
                  <div onMouseEnter={() => setHoverKey(g)} onMouseLeave={() => setHoverKey(k => k === g ? null : k)}
                    style={{ display: 'flex', alignItems: 'center', padding: '9px 14px', cursor: 'pointer', background: isSelG ? '#fff8f5' : '#fff', borderLeft: `3px solid ${isSelG ? COLORS.primary : 'transparent'}` }}
                    onClick={() => { setSelGroup(g); setSelCat(null); setSelSubgroup(null); setSearch('') }}>
                    <span onClick={e => { e.stopPropagation(); setOpenGroups(p => ({ ...p, [g]: !p[g] })) }} style={{ marginRight: 6, fontSize: 12, color: '#5f5952', width: 14, textAlign: 'center', flexShrink: 0 }}>{cats.length > 0 ? (isOpen ? '▼' : '▶') : ''}</span>
                    <span style={{ fontSize: 14, marginRight: 6 }}>📁</span>
                    <span style={{ flex: 1, fontSize: 14, fontWeight: isSelG ? 700 : 400, color: isSelG ? COLORS.primary : '#26231f', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: gHidden ? 0.45 : 1 }}>{g}{gHidden && <span style={{ fontSize: 10, color: '#b03020', marginLeft: 4 }}>скрыто</span>}</span>
                    {hoverKey === g
                      ? <span style={{ display: 'flex', flexShrink: 0 }} onClick={e => e.stopPropagation()}>
                          <button title="+ категория" onClick={() => createCat(g)} style={ICO}>＋</button>
                          <button title={gHidden ? 'показать в каталоге' : 'скрыть из каталога'} onClick={() => toggleHideUI(g, '', '', gHidden)} style={ICO}>{gHidden ? '🙈' : '👁'}</button>
                          <button title="перенести папку" onClick={() => setMoveSrc({ grp: g, cat: '', sub: '', label: g })} style={ICO}>⇄</button>
                          <button title="переименовать" onClick={() => renameFolderUI(g, '', '', g)} style={ICO}>✎</button>
                          <button title="удалить папку" onClick={() => deleteFolderUI(g, '', '')} style={ICO}>🗑</button>
                        </span>
                      : <span style={{ fontSize: 12, color: '#5f5952', flexShrink: 0 }}>{countGroup(g)}</span>}
                  </div>
                  {isOpen && cats.map(cat => {
                    const subgroups = TREE[g][cat]; const isCatOpen = openCats[`${g}/${cat}`]; const isSelC = selGroup === g && selCat === cat && !selSubgroup; const cHidden = isHidden(g, cat)
                    return (
                      <div key={cat}>
                        <div onMouseEnter={() => setHoverKey(`${g}/${cat}`)} onMouseLeave={() => setHoverKey(k => k === `${g}/${cat}` ? null : k)}
                          style={{ display: 'flex', alignItems: 'center', padding: '8px 14px 8px 28px', cursor: 'pointer', background: isSelC ? '#fff8f5' : '#fff', borderLeft: `3px solid ${isSelC ? COLORS.primary : 'transparent'}` }}
                          onClick={() => { setSelGroup(g); setSelCat(cat); setSelSubgroup(null); setSearch('') }}>
                          <span onClick={e => { e.stopPropagation(); setOpenCats(p => ({ ...p, [`${g}/${cat}`]: !p[`${g}/${cat}`] })) }} style={{ marginRight: 6, fontSize: 12, color: '#5f5952', width: 12, textAlign: 'center', flexShrink: 0 }}>{subgroups.length > 0 ? (isCatOpen ? '▼' : '▶') : ''}</span>
                          <span style={{ fontSize: 14, marginRight: 6 }}>📂</span>
                          <span style={{ flex: 1, fontSize: 13, fontWeight: isSelC ? 700 : 400, color: isSelC ? COLORS.primary : '#4a4640', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: cHidden ? 0.45 : 1 }}>{cat}{cHidden && <span style={{ fontSize: 10, color: '#b03020', marginLeft: 4 }}>скрыто</span>}</span>
                          {hoverKey === `${g}/${cat}`
                            ? <span style={{ display: 'flex', flexShrink: 0 }} onClick={e => e.stopPropagation()}>
                                <button title="+ подгруппа" onClick={() => createSub(g, cat)} style={ICO}>＋</button>
                                <button title={cHidden ? 'показать в каталоге' : 'скрыть из каталога'} onClick={() => toggleHideUI(g, cat, '', cHidden)} style={ICO}>{cHidden ? '🙈' : '👁'}</button>
                                <button title="перенести папку" onClick={() => setMoveSrc({ grp: g, cat, sub: '', label: cat })} style={ICO}>⇄</button>
                                <button title="переименовать" onClick={() => renameFolderUI(g, cat, '', cat)} style={ICO}>✎</button>
                                <button title="удалить папку" onClick={() => deleteFolderUI(g, cat, '')} style={ICO}>🗑</button>
                              </span>
                            : <span style={{ fontSize: 12, color: '#5f5952', flexShrink: 0 }}>{countCat(g, cat)}</span>}
                        </div>
                        {isCatOpen && subgroups.map(sub => {
                          const isSelS = selGroup === g && selCat === cat && selSubgroup === sub; const sHidden = isHidden(g, cat, sub)
                          return (
                            <div key={sub} onClick={() => { setSelGroup(g); setSelCat(cat); setSelSubgroup(sub); setSearch('') }}
                              onMouseEnter={() => setHoverKey(`${g}/${cat}/${sub}`)} onMouseLeave={() => setHoverKey(k => k === `${g}/${cat}/${sub}` ? null : k)}
                              style={{ display: 'flex', alignItems: 'center', padding: '7px 14px 7px 46px', cursor: 'pointer', background: isSelS ? '#fff8f5' : '#fff', borderLeft: `3px solid ${isSelS ? COLORS.primary : 'transparent'}` }}>
                              <span style={{ fontSize: 13, marginRight: 6 }}>📄</span>
                              <span style={{ flex: 1, fontSize: 13, fontWeight: isSelS ? 700 : 400, color: isSelS ? COLORS.primary : '#6b655b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: sHidden ? 0.45 : 1 }}>{sub}{sHidden && <span style={{ fontSize: 10, color: '#b03020', marginLeft: 4 }}>скрыто</span>}</span>
                              {hoverKey === `${g}/${cat}/${sub}`
                                ? <span style={{ display: 'flex', flexShrink: 0 }} onClick={e => e.stopPropagation()}>
                                    <button title={sHidden ? 'показать в каталоге' : 'скрыть из каталога'} onClick={() => toggleHideUI(g, cat, sub, sHidden)} style={ICO}>{sHidden ? '🙈' : '👁'}</button>
                                    <button title="перенести папку" onClick={() => setMoveSrc({ grp: g, cat, sub, label: sub })} style={ICO}>⇄</button>
                                    <button title="переименовать" onClick={() => renameFolderUI(g, cat, sub, sub)} style={ICO}>✎</button>
                                    <button title="удалить папку" onClick={() => deleteFolderUI(g, cat, sub)} style={ICO}>🗑</button>
                                  </span>
                                : <span style={{ fontSize: 12, color: '#5f5952', flexShrink: 0 }}>{countSubgroup(g, cat, sub)}</span>}
                            </div>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>

        {/* Таблица товаров */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 13, color: '#5f5952', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ cursor: 'pointer', color: COLORS.primary }} onClick={() => { setSelGroup(null); setSelCat(null); setSelSubgroup(null) }}>Все</span>
            {selGroup && <><span>›</span><span style={{ cursor: 'pointer', color: COLORS.primary }} onClick={() => { setSelCat(null); setSelSubgroup(null) }}>{selGroup}</span></>}
            {selCat && <><span>›</span><span style={{ cursor: 'pointer', color: COLORS.primary }} onClick={() => setSelSubgroup(null)}>{selCat}</span></>}
            {selSubgroup && <><span>›</span><span style={{ color: '#26231f', fontWeight: 600 }}>{selSubgroup}</span></>}
            {search && <span style={{ color: '#26231f', fontWeight: 600 }}>Поиск: «{search}»</span>}
            <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {selSubgroup && siblingSubs.length > 0 && <button onClick={() => { setCopyTargets([...siblingSubs]); setCopyRes(null); setCopyOpen(true) }} title="Скопировать цены этого цвета на другие цвета категории" style={{ padding: '6px 12px', borderRadius: 7, border: '1.5px solid #cdbfe6', background: '#f7f3fc', color: '#7a3aaa', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>📋 Копировать цены на другой цвет</button>}
              <span style={{ color: '#5f5952', whiteSpace: 'nowrap' }}>{filtered.length} позиций{items.length !== visible.length ? ` · ${items.length - visible.length} в архиве` : ''}</span>
          {/* Переключатель орг переехал сюда из общей шапки — цены продажи свои у каждой орг. */}
          {orgs.length > 0 && (canSwitchOrg && orgs.length > 1 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px 2px 8px', borderRadius: 10, background: orgColor + '18', boxShadow: `inset 0 0 0 2px ${orgColor}` }}>
              <span style={{ width: 12, height: 12, borderRadius: '50%', background: orgColor, flexShrink: 0 }} />
              <select value={orgId} onChange={e => switchOrg(e.target.value)} title="Организация: её цены продажи и её товары. Имя/дерево/закуп — общий шаблон на все орг."
                style={{ fontWeight: 700, cursor: 'pointer', border: 'none', background: 'transparent', color: orgColor, padding: '6px 4px', fontSize: 14, fontFamily: 'inherit', outline: 'none' }}>
                {orgs.map(o => <option key={o.id} value={o.id} style={{ color: '#26231f' }}>💰 цены: {o.name}</option>)}
              </select>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 10, background: orgColor + '18', boxShadow: `inset 0 0 0 2px ${orgColor}`, color: orgColor, fontWeight: 700, fontSize: 13, whiteSpace: 'nowrap' }}>
              <span style={{ width: 12, height: 12, borderRadius: '50%', background: orgColor, flexShrink: 0 }} />💰 🏢 {orgName}
            </div>
          ))}
          <input style={{ ...INP, width: 210 }} placeholder="🔍 Поиск по названию..." value={search} onChange={e => { setSearch(e.target.value); if (e.target.value) { setSelGroup(null); setSelCat(null); setSelSubgroup(null) } }} />
          <button onClick={() => setShowArchived(v => !v)} title="Показать/скрыть архивные" style={{ padding: '8px 14px', borderRadius: 8, border: `1.5px solid ${showArchived ? '#d4613a' : '#e6e2dc'}`, background: showArchived ? '#fff0ea' : '#fff', color: showArchived ? '#c0532a' : '#5f5952', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit', fontWeight: showArchived ? 700 : 500 }}>🗃 Архив</button>
          <button onClick={load} style={{ padding: '8px 14px', borderRadius: 8, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>⟳</button>
          <button data-price-mode={priceEdit ? 'on' : 'off'} onClick={togglePrices} title={priceEdit ? 'Выключить: ячейки цен снова только для чтения' : 'Включить: цены правятся прямо в ячейках и сохраняются сами'}
            style={{ padding: '8px 16px', borderRadius: 8, border: `1.5px solid ${priceEdit ? '#2e8a5e' : '#e6c9b8'}`, background: priceEdit ? '#2e8a5e' : '#fff8f5', color: priceEdit ? '#fff' : '#c0532a', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>{priceEdit ? '💰 Установка цен · включена' : '💰 Установка цен'}</button>
          <button onClick={openAdd} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>+ Добавить</button>
            </span>
          </div>

          {/* Фильтр по толщине (0,35 / 0,4 / 0,45…) — толщины из имён текущей категории */}
          {thicks.length > 1 && (
            <div style={{ display: 'flex', gap: 7, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: '#5f5952' }}>📏 Толщина:</span>
              {['', ...thicks].map(t => { const on = effThick === t; return (
                <button key={t || 'all'} onClick={() => setSelThick(t)} style={{ padding: '5px 13px', borderRadius: 20, border: `1.5px solid ${on ? COLORS.primary : '#e6e2dc'}`, background: on ? '#fff3ee' : '#fff', color: on ? COLORS.primary : '#5f5952', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>{t ? `${t} мм` : 'все'}</button>
              ) })}
            </div>
          )}

          {priceEdit && (
            <div style={{ background: '#eaf6ef', borderRadius: 10, boxShadow: '0 0 0 1.5px #b9dfc9', padding: '8px 14px', marginBottom: 10, fontSize: 13, color: '#24573f', lineHeight: 1.5 }}>
              <b>Установка цен включена.</b> Впишите цену прямо в ячейке — она сохраняется сама, как только выходите из ячейки. <b>Enter</b> или <b>↓</b> — строка ниже, <b>↑</b> — выше, <b>Esc</b> — вернуть прежнюю.
              {' '}Приход — общий для всех организаций; розница, опт и спец — цены «{orgName || 'выбранной организации'}».
            </div>
          )}
          {/* ЦЕНА НА ВСЕХ ПОКАЗАННЫХ: вписать цену → применить ко всем товарам текущего фильтра (для выбранной орг) */}
          <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', padding: '10px 14px', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: '#c0532a', whiteSpace: 'nowrap' }}>💰 Цена на всех ({filtered.length})</span>
            {([['priceIn', 'Приход'], ['priceRetail', 'Розн.'], ['priceOpt', 'Опт'], ['priceSpec', 'Спец']] as const).map(([k, lbl]) => (
              <label key={k} style={{ fontSize: 11, color: '#5f5952', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {lbl}
                <input value={bulk[k]} inputMode="decimal" placeholder="—" onChange={e => setBulk(b => ({ ...b, [k]: e.target.value.replace(/[^0-9.,]/g, '') }))} style={{ width: 90, padding: '7px 9px', borderRadius: 7, border: '1.5px solid #e6e2dc', fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit', boxSizing: 'border-box' }} />
              </label>
            ))}
            <button onClick={applyBulk} disabled={bulkBusy} style={{ marginLeft: 'auto', padding: '9px 16px', borderRadius: 8, border: 'none', background: bulkBusy ? '#d8b6a6' : '#2e8a5e', color: '#fff', cursor: bulkBusy ? 'default' : 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>{bulkBusy ? '…' : '✓ Применить ко всем'}</button>
          </div>

          <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1.5px #e6e2dc', overflow: 'hidden', flex: 1, display: 'flex', flexDirection: 'column' }}>
            {/* ОДНА таблица: шапка (sticky) и тело делят одни колонки → разделители совпадают.
                Линии шапки — inset box-shadow (border у sticky-ячеек при collapse пропадает). */}
            <div style={{ overflowY: 'auto', flex: 1 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>
                  {([
                    { h: 'НАИМЕНОВАНИЕ' }, { h: 'ЕД.' }, { h: 'ГРУППА' }, { h: 'КАТЕГОРИЯ' }, { h: 'ПОДГРУППА' },
                    { h: 'ПРИХОД', p: 'priceIn' }, { h: 'РОЗН.', p: 'priceRetail' }, { h: 'ОПТ', p: 'priceOpt' }, { h: 'СПЕЦ', p: 'priceSpec' }, { h: '' },
                  ] as Array<{ h: string; p?: PField }>).map(({ h, p }) => {
                    const pc = p ? PCOL[p] : null
                    const noLeft = h === 'НАИМЕНОВАНИЕ' || h === ''   // как в теле: имя и действия без левой линии
                    const left = pc ? 'inset 2px 0 0 #d8d2c8' : (noLeft ? '' : 'inset 1px 0 0 #efece7')
                    return (
                      <th key={h || 'act'} style={{ position: 'sticky', top: 0, zIndex: 1, padding: '10px 12px', fontSize: 12, fontWeight: 700, color: pc ? pc.c : '#5f5952', textAlign: pc ? 'right' : 'left', whiteSpace: 'nowrap', background: pc ? pc.hbg : '#f8f6f3', boxShadow: ['inset 0 -1px 0 #e6e2dc', left].filter(Boolean).join(', ') }}>{h}</th>
                    ) })}
                </tr></thead>
                {loading || filtered.length === 0 ? null : (
                    <tbody>
                      {[...filtered].sort((a, b) => (a.subgroup || '').localeCompare(b.subgroup || '', 'ru') || ((a.sortOrder || 0) - (b.sortOrder || 0)) || a.name.localeCompare(b.name, 'ru')).map((item, i, arr) => {
                        const sg = item.subgroup || ''
                        const showHead = i === 0 || (arr[i - 1].subgroup || '') !== sg   // заголовок подпапки перед её товарами
                        return (
                        <Fragment key={item.id}>
                        {showHead && <tr><td colSpan={10} style={{ padding: '8px 14px', background: '#f1efec', fontWeight: 800, fontSize: 12.5, color: COLORS.primary, letterSpacing: '.02em' }}>📁 {sg || '— без подгруппы —'}</td></tr>}
                        <tr
                          draggable={!priceEdit && editItem?.id !== item.id}
                          onDragStart={() => setDragId(item.id)}
                          onDragEnd={() => setDragId(null)}
                          onDragOver={e => e.preventDefault()}
                          onDrop={e => { e.preventDefault(); if (dragId && dragId !== item.id) moveItem(dragId, item.id) }}
                          style={{ borderTop: '1px solid #f1efec', background: dragId === item.id ? '#fff3ee' : undefined }}>
                          {/* Имя/ед./дерево — только чтение (общий шаблон), правим отдельно/через папки. Лёгкие линии-разделители колонок */}
                          <td style={{ padding: '9px 14px', fontSize: 14, fontWeight: 500 }}>{editItem?.id === item.id ? <input value={editItem.name} onChange={e => setEditItem(p => p ? { ...p, name: e.target.value } : p)} placeholder="Имя товара" style={{ ...INP, fontSize: 14, padding: '6px 9px', fontWeight: 600 }} /> : (
                            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              {!priceEdit && <span title="Перетащите, чтобы упорядочить" style={{ cursor: 'grab', color: '#c3bcae', fontSize: 15, userSelect: 'none', flexShrink: 0 }}>⠿</span>}
                              <span onClick={() => openInfo(item)} title="Открыть карточку товара (алиас для каталога)" style={{ cursor: 'pointer' }}>
                                {item.name}
                              </span>
                            </span>
                          )}</td>
                          <td style={{ padding: '9px 14px', width: 80, borderLeft: '1px solid #f1efec' }}><span style={{ fontSize: 13, color: '#5f5952' }}>{item.unit}</span></td>
                          <td style={{ padding: '9px 14px', width: 130, borderLeft: '1px solid #f1efec' }}><span style={{ fontSize: 13, color: '#5f5952' }}>{item.group || '—'}</span></td>
                          <td style={{ padding: '9px 14px', width: 160, borderLeft: '1px solid #f1efec' }}><span style={{ fontSize: 13, color: '#5f5952' }}>{item.cat || '—'}</span></td>
                          <td style={{ padding: '9px 14px', width: 140, borderLeft: '1px solid #f1efec' }}><span style={{ fontSize: 13, color: '#5f5952' }}>{item.subgroup || '—'}</span></td>
                          {/* Цены: у каждого вида свой фон-цвет + жирная линия слева, чтобы столбцы делились чётко */}
                          {(['priceIn', 'priceRetail', 'priceOpt', 'priceSpec'] as const).map(f => {
                            const editable = editItem?.id === item.id
                            const pc = PCOL[f]
                            // Режим «Установка цен»: ячейка — поле ввода, сохраняется при выходе из неё.
                            if (priceEdit && !editable) {
                              const k = cellKey(item.id, f); const mk = cellMark[k]; const dirty = cellDraft[k] !== undefined
                              return (
                                <td key={f} style={{ padding: '6px 6px', width: 84, background: pc.bg, borderLeft: '2px solid #d8d2c8' }}>
                                  <input data-pcell={f} value={cellDraft[k] ?? ((item[f] ?? 0) > 0 ? String(item[f]) : '')} placeholder="—" inputMode="decimal"
                                    onFocus={e => e.currentTarget.select()}
                                    onChange={e => { const val = e.target.value.replace(/[^0-9.,]/g, ''); setCellDraft(p => ({ ...p, [k]: val })) }}
                                    onBlur={() => saveCell(item.id, f)} onKeyDown={e => cellKeys(e, item.id, f)}
                                    title={mk === 'err' ? 'Не сохранено — выйдите из ячейки ещё раз' : mk === 'ok' ? 'Сохранено' : undefined}
                                    style={{ ...INP, fontSize: 13, fontWeight: 700, padding: '5px 6px', textAlign: 'right', color: pc.c, background: mk === 'ok' ? '#eaf6ef' : mk === 'err' ? '#fdecec' : '#fff', border: `1.5px solid ${mk === 'err' ? '#d64545' : mk === 'ok' ? '#2e8a5e' : dirty ? COLORS.primary : '#e6e2dc'}` }} />
                                </td>
                              )
                            }
                            return (
                              <td key={f} style={{ padding: '9px 8px', width: 84, background: pc.bg, borderLeft: '2px solid #d8d2c8' }}>{editable ? <input value={priceVal(item, f)} inputMode="decimal" autoFocus={editItem?.id === item.id && f === 'priceIn'} onChange={e => setPrice(item, f, e.target.value)} style={{ ...INP, fontSize: 13, padding: '5px 6px', textAlign: 'right', background: '#fff', border: `1.5px solid ${(pricesDraft[item.id]?.[f] !== undefined || editItem?.id === item.id) ? COLORS.primary : '#e6e2dc'}` }} /> : <span style={{ fontSize: 13, fontWeight: 600, color: (item[f] ?? 0) > 0 ? pc.c : '#b3aca2' }}>{(item[f] ?? 0) > 0 ? (item[f] as number).toLocaleString('ru-RU') : '—'}</span>}</td>
                            )
                          })}
                          <td style={{ padding: '9px 14px', width: 120 }}>{editItem?.id === item.id ? <div style={{ display: 'flex', gap: 4 }}><button onClick={() => handleSave(editItem)} style={{ padding: '4px 10px', borderRadius: 6, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: 600 }}>✓</button><button onClick={() => setEditItem(null)} style={{ padding: '4px 8px', borderRadius: 6, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontSize: 13 }}>✕</button></div> : <div style={{ display: 'flex', gap: 4 }}><button onClick={() => setEditItem({ ...item })} style={{ padding: '4px 8px', borderRadius: 6, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontSize: 13 }}>✏️</button><button onClick={() => handleDelete(item.id, item.name)} title="Удалить в архив" style={{ padding: '4px 8px', borderRadius: 6, border: '1.5px solid #faeaea', background: '#fff', cursor: 'pointer', fontSize: 13 }}>🗑</button></div>}</td>
                        </tr>
                        </Fragment>
                      )})}
                    </tbody>
                )}
              </table>
              {loading ? <div style={{ padding: 30, textAlign: 'center', color: '#5f5952' }}>Загрузка...</div>
                : filtered.length === 0 ? <div style={{ padding: 30, textAlign: 'center', color: '#5f5952' }}>{search ? 'Ничего не найдено' : 'Нет позиций в этой группе'}<div style={{ marginTop: 12 }}><button onClick={openAdd} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>+ Добавить позицию</button></div></div>
                : null}
            </div>
          </div>
        </div>
      </div>

      {showAdd && (
        <div onClick={() => setShowAdd(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, padding: 28, width: '100%', maxWidth: 480 }}>
            <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 20 }}>+ Добавить позицию</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div><label style={LBL}>НАИМЕНОВАНИЕ *</label><input style={INP} value={newItem.name} onChange={e => setNewItem(p => ({ ...p, name: e.target.value }))} placeholder="Название товара..." autoFocus /></div>
              <div><label style={LBL}>ЕД. ИЗМЕРЕНИЯ</label><select style={INP} value={newItem.unit} onChange={e => setNewItem(p => ({ ...p, unit: e.target.value }))}>{!units.some((u: any) => u.name === newItem.unit) && newItem.unit && <option value={newItem.unit}>{newItem.unit}</option>}{units.map((u: any) => <option key={u.id} value={u.name}>{u.name}</option>)}</select></div>
              <div><label style={LBL}>ГРУППА</label><select style={INP} value={newItem.group} onChange={e => setNewItem(p => ({ ...p, group: e.target.value, cat: '', subgroup: '' }))}><option value="">— без группы —</option>{Object.keys(TREE).map(g => <option key={g} value={g}>{g}</option>)}</select></div>
              {newItem.group && Object.keys(TREE[newItem.group] || {}).length > 0 && <div><label style={LBL}>КАТЕГОРИЯ</label><select style={INP} value={newItem.cat} onChange={e => setNewItem(p => ({ ...p, cat: e.target.value, subgroup: '' }))}><option value="">—</option>{Object.keys(TREE[newItem.group]).map(c => <option key={c} value={c}>{c}</option>)}</select></div>}
              {newItem.cat && (TREE[newItem.group]?.[newItem.cat] || []).length > 0 && <div><label style={LBL}>ПОДГРУППА</label><select style={INP} value={newItem.subgroup} onChange={e => setNewItem(p => ({ ...p, subgroup: e.target.value }))}><option value="">—</option>{(TREE[newItem.group][newItem.cat] || []).map(s => <option key={s} value={s}>{s}</option>)}</select></div>}
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
              <button onClick={() => setShowAdd(false)} style={{ padding: '9px 18px', borderRadius: 8, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontWeight: 600, fontSize: 14, fontFamily: 'inherit' }}>Отмена</button>
              <button onClick={handleCreate} style={{ padding: '9px 18px', borderRadius: 8, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'inherit' }}>Добавить →</button>
            </div>
          </div>
        </div>
      )}

      {copyOpen && (
        <div onClick={() => { setCopyOpen(false); setCopyRes(null) }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, padding: 24, width: '100%', maxWidth: 460, maxHeight: '85vh', overflowY: 'auto' }}>
            <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 6 }}>📋 Копировать цены на другой цвет</div>
            <div style={{ fontSize: 13, color: '#5f5952', marginBottom: 16 }}>Источник: <b style={{ color: '#26231f' }}>{selSubgroup}</b>. Товары сопоставляются по форме (имя без кода цвета); цены пишутся для «{orgName}».</div>
            <div style={LBL}>КОЛОНКИ ЦЕН</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
              {([['priceIn', 'Приход'], ['retail', 'Розн.'], ['opt', 'Опт'], ['spec', 'Спец']] as const).map(([k, lbl]) => {
                const on = (copyCols as any)[k]
                return <button key={k} onClick={() => setCopyCols(c => ({ ...c, [k]: !(c as any)[k] }))} style={{ padding: '7px 14px', borderRadius: 8, border: `1.5px solid ${on ? COLORS.primary : '#e6e2dc'}`, background: on ? '#fff3ee' : '#fff', color: on ? COLORS.primary : '#5f5952', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>{on ? '✓ ' : ''}{lbl}</button>
              })}
            </div>
            <div style={LBL}>ЦВЕТА-ПОЛУЧАТЕЛИ</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginBottom: 16 }}>
              <label style={{ fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" checked={copyTargets.length === siblingSubs.length && siblingSubs.length > 0} onChange={e => setCopyTargets(e.target.checked ? [...siblingSubs] : [])} style={{ width: 16, height: 16, accentColor: COLORS.primary }} /> Все ({siblingSubs.length})
              </label>
              {siblingSubs.map(s => (
                <label key={s} style={{ fontSize: 13.5, cursor: 'pointer', display: 'flex', gap: 8, alignItems: 'center', paddingLeft: 6 }}>
                  <input type="checkbox" checked={copyTargets.includes(s)} onChange={e => setCopyTargets(p => e.target.checked ? [...p, s] : p.filter(x => x !== s))} style={{ width: 16, height: 16, accentColor: COLORS.primary }} /> {s}
                </label>
              ))}
            </div>
            {copyRes && <div style={{ fontSize: 13, color: '#2e8a5e', marginBottom: 12, fontWeight: 600 }}>✓ Обновлено {copyRes.updated}{copyRes.missedCount ? ` · без пары ${copyRes.missedCount}` : ''}</div>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => { setCopyOpen(false); setCopyRes(null) }} style={{ padding: '9px 16px', borderRadius: 8, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>Закрыть</button>
              <button onClick={doCopy} disabled={copyBusy || !copyTargets.length} style={{ padding: '9px 18px', borderRadius: 8, border: 'none', background: (copyBusy || !copyTargets.length) ? '#a9c9b5' : '#2e8a5e', color: '#fff', cursor: (copyBusy || !copyTargets.length) ? 'default' : 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>{copyBusy ? '…' : '✓ Копировать'}</button>
            </div>
          </div>
        </div>
      )}

      {moveSrc && (() => {
        const srcCh = [moveSrc.grp, moveSrc.cat, moveSrc.sub].filter(Boolean)
        const isDesc = (tc: string[]) => tc.length >= srcCh.length && srcCh.every((s, i) => s === tc[i])
        const isParent = (tc: string[]) => tc.length === srcCh.length - 1 && tc.every((s, i) => s === srcCh[i])
        const opts: { label: string; dst: { grp: string; cat: string; sub: string } }[] = [{ label: '⬆  На верхний уровень (сделать группой)', dst: { grp: '', cat: '', sub: '' } }]
        for (const g of groups) {
          if (!isDesc([g]) && !isParent([g])) opts.push({ label: `📁  ${g}`, dst: { grp: g, cat: '', sub: '' } })
          for (const c of Object.keys(TREE[g])) if (!isDesc([g, c]) && !isParent([g, c])) opts.push({ label: `📂  ${g} › ${c}`, dst: { grp: g, cat: c, sub: '' } })
        }
        return (
          <div onClick={() => setMoveSrc(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, padding: 24, width: '100%', maxWidth: 440, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
              <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 4 }}>⇄ Перенести «{moveSrc.label}»</div>
              <div style={{ fontSize: 13, color: '#5f5952', marginBottom: 14 }}>Куда вложить папку? (макс. 3 уровня)</div>
              <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {opts.map((o, i) => (
                  <button key={i} onClick={() => doMove(o.dst)} style={{ textAlign: 'left', padding: '10px 14px', borderRadius: 8, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}
                    onMouseEnter={e => (e.currentTarget.style.background = '#fff8f5')} onMouseLeave={e => (e.currentTarget.style.background = '#fff')}>{o.label}</button>
                ))}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
                <button onClick={() => setMoveSrc(null)} style={{ padding: '9px 18px', borderRadius: 8, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontWeight: 600, fontSize: 14, fontFamily: 'inherit' }}>Отмена</button>
              </div>
            </div>
          </div>
        )
      })()}

      {infoItem && (
        <div onClick={() => setInfoItem(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 520, maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,.25)', padding: 22 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 16 }}>
              <div><div style={{ fontWeight: 800, fontSize: 16, lineHeight: 1.3 }}>Карточка товара</div><div style={{ fontSize: 12, color: '#8a837a', marginTop: 2 }}>Все данные — имя, дерево, ед., алиас</div></div>
              <button onClick={() => setInfoItem(null)} style={{ border: 'none', background: '#f1efec', width: 36, height: 36, borderRadius: '50%', fontSize: 18, cursor: 'pointer', color: '#5f5952', flexShrink: 0 }}>✕</button>
            </div>
            {(() => {
              const L = (t: string) => <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: '#6b645b', letterSpacing: '.03em', marginBottom: 5 }}>{t}</label>
              const F: CSSProperties = { width: '100%', padding: '10px 12px', border: '1.5px solid #e6e2dc', borderRadius: 10, fontSize: 14.5, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
                  <div>{L('НАИМЕНОВАНИЕ')}<input value={infoForm.name} onChange={e => setInfoForm(p => ({ ...p, name: e.target.value }))} placeholder="Полное имя товара" style={{ ...F, fontWeight: 600 }} /></div>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <div style={{ flex: 1 }}>{L('ТИП')}<select value={infoForm.category} onChange={e => setInfoForm(p => ({ ...p, category: e.target.value }))} style={F}><option value="goods">Товар</option><option value="material">Материал</option><option value="service">Услуга</option></select></div>
                    <div style={{ width: 120 }}>{L('ЕД. ИЗМ.')}<input value={infoForm.unit} onChange={e => setInfoForm(p => ({ ...p, unit: e.target.value }))} placeholder="шт" style={F} /></div>
                  </div>
                  <div>{L('ГРУППА')}<input list="nom-groups" value={infoForm.group} onChange={e => setInfoForm(p => ({ ...p, group: e.target.value }))} placeholder="напр. Водосток" style={F} /><datalist id="nom-groups">{allGroups.map(g => <option key={g} value={g} />)}</datalist></div>
                  <div>{L('КАТЕГОРИЯ')}<input list="nom-cats" value={infoForm.cat} onChange={e => setInfoForm(p => ({ ...p, cat: e.target.value }))} placeholder="напр. Комплектующие" style={F} /><datalist id="nom-cats">{allCats.map(c => <option key={c} value={c} />)}</datalist></div>
                  <div>{L('ПОДГРУППА')}<input list="nom-subs" value={infoForm.subgroup} onChange={e => setInfoForm(p => ({ ...p, subgroup: e.target.value }))} placeholder="напр. 7024 (цвет) / Без цвета" style={{ ...F, border: '1.5px solid #cdb6e2' }} /><datalist id="nom-subs">{allSubs.map(s => <option key={s} value={s} />)}</datalist><div style={{ fontSize: 11.5, color: '#8a837a', marginTop: 4 }}>Можно выбрать существующую или вписать новую подгруппу.</div></div>
                  <div>{L('🏷️ АЛИАС (для каталога магазина)')}<input value={infoForm.alias} onChange={e => setInfoForm(p => ({ ...p, alias: e.target.value }))} placeholder="напр. Кронштейн короткий" style={{ ...F, border: '1.5px solid #cdb6e2' }} /><div style={{ fontSize: 11.5, color: '#8a837a', marginTop: 4 }}>Короткое имя для каталога; поиск — и по алиасу, и по полному имени.</div></div>
                </div>
              )
            })()}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
              <button onClick={() => setInfoItem(null)} style={{ padding: '10px 18px', borderRadius: 9, border: '1.5px solid #e6e2dc', background: '#fff', cursor: 'pointer', fontWeight: 600, fontSize: 14, fontFamily: 'inherit' }}>Отмена</button>
              <button onClick={saveInfo} disabled={infoBusy} style={{ padding: '10px 20px', borderRadius: 9, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'inherit', opacity: infoBusy ? 0.6 : 1 }}>{infoBusy ? 'Сохранение…' : '💾 Записать и закрыть'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
