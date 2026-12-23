'use client'
// Портал филиала — портирован из Улкана 1:1. Вкладки Входящие/Исходящие/Новый/Финансы,
// карточки (позиции/история/чат), действия филиала (Принял/К логисту/Вернуть),
// правка кол-ва, добавление из каталога (NomPicker). Адаптировано под модель u2b.
import { useState, useEffect, useCallback, useRef } from 'react'
import { confirmSimilar } from '@/lib/similarAsk'
import { cardProgress, fmtCreated } from '@/lib/adminFmt'
import { toYMD } from '@/lib/num'
import { RalDot, extractRal, ralOrdered } from '@/lib/ral'
import { itemName } from '@/lib/itemName'
import { lineAmount, isIzdelie } from '@/lib/lineAmount'
import DateFilter, { inPeriod, type Period } from '@/components/DateFilter'
import StoreCatalog from '@/components/StoreCatalog'
import { type PickedPos } from '@/components/NomPicker'
import FinanceView from '@/components/portals/FinanceView'
import ShiftView from '@/components/portals/ShiftView'
import ProfitView from '@/components/portals/ProfitView'
import DocsView from '@/components/portals/DocsView'
import ChatWidget from '@/components/ChatWidget'
import AppBadge from '@/components/AppBadge'
import PushSetup from '@/components/PushSetup'
import { branchOrders, orderAction, createClientOrder, getCard, updatePosition, addPosition, deletePosition, listMessages, sendMessage, sendOrder, splitCard, updateCard, payCard, unpostSale, produceToBase, sendToHq } from '@/lib/api/orders'
import { fetchRefs, listSpecProjects, carveToLogist, carveCard, sheetsByColor, takeSheet, listProjectsByClient } from '@/lib/api/refs'
import { logout } from '@/lib/api/auth'
import { useLiveData } from '@/lib/live'
import { cursorHere } from '@/lib/smartCursor'
import ProductionWorkbench from '@/components/portals/ProductionWorkbench'
import SpecProjectWorkbench from '@/components/portals/SpecProjectWorkbench'
import ContragentPicker from '@/components/ContragentPicker'
import IncomingCall from '@/components/portals/IncomingCall'
import FreeReturnSheet from '@/components/FreeReturnSheet'
import CopyIcon from '@/components/CopyIcon'
import { copyText } from '@/lib/copyText'

const PRIMARY = '#d4613a', BG = '#f1efec'
type Tab = 'production' | 'spec' | 'sheets' | 'produce' | 'out' | 'new' | 'finance' | 'shift' | 'profit' | 'docs'

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { bg: string; color: string }> = {
    'В работе': { bg: '#fff0ea', color: '#c0532a' }, 'В ожидании': { bg: '#eef2ff', color: '#4a5aaa' }, 'В обработке': { bg: '#fff0ea', color: '#c0532a' },
    'В пути': { bg: '#fdf8e1', color: '#8a6f00' }, 'Доставлено': { bg: '#e8f5ee', color: '#2e8a5e' }, 'Принято филиалом': { bg: '#e8f5ee', color: '#2e8a5e' }, 'Архив': { bg: '#efece8', color: '#6b655b' },
    'К выполнению': { bg: '#f3eeff', color: '#7a3aaa' }, 'Выполнено': { bg: '#e8f5ee', color: '#2e8a5e' },
    'Производство': { bg: '#f3eeff', color: '#7a3aaa' }, 'Изготовлено': { bg: '#e8f5ee', color: '#2e8a5e' },
    'Принял': { bg: '#f3eeff', color: '#7a3aaa' }, 'Готов к доставке': { bg: '#e8f5ee', color: '#2e8a5e' }, 'Отправлено': { bg: '#e8f1ff', color: '#2a5aaa' },
    'Забрано (Самовывоз)': { bg: '#eef3fb', color: '#2a5aaa' },
  }
  const s = map[status] || { bg: '#efece8', color: '#6b655b' }
  return <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 20, fontWeight: 600, background: s.bg, color: s.color }}>{status}</span>
}
const barColor = (pct: number) => pct >= 100 ? '#3a9d6e' : pct >= 60 ? '#c4a832' : PRIMARY
// Метки БД в UTC → по Астане (UTC+5). Нормализуем 'Z' и фиксируем timeZone.
const _utc = (d: any) => { if (!d) return null; let s = String(d).trim().replace(' ', 'T'); if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s += 'Z'; const x = new Date(s); return isNaN(x.getTime()) ? null : x }
const fmtDate = (d?: string | null) => { const x = _utc(d); return x ? x.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Asia/Almaty' }) : '—' }
const fmtTime = (d?: string | null) => { const x = _utc(d); return x ? x.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Almaty' }) + ' · ' + x.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' }) : '—' }
// Рабочая дата (проведение задним числом) — локальный день, не UTC-срез.
const todayYMD = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const ddmm = (ymd: string) => { const [y, m, d] = (ymd || '').split('-'); return d && m ? `${d}.${m}` : ymd }

// viewAs — кабинет открыт админом «от имени» филиала: звонок о новых заказах ему не показываем (не мешаем просмотру).
export default function BranchPortal({ user, viewAs }: { user: { id: string; name: string; orgId: string; slug?: string }; viewAs?: boolean }) {
  const [orders, setOrders] = useState<any[]>([])
  const [loading, setLoading] = useState(false)
  const [tab, setTab] = useState<Tab>('produce')   // по умолчанию — Стол мастера (Производство)
  const [toast, setToast] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [handling, setHandling] = useState<string | null>(null)   // карточка, открытая по звонку «Принять»
  const [editCard, setEditCard] = useState<string | null>(null)   // ✏️ режим правки своего заказа («Исходящие»)
  const acceptedRef = useRef<Set<string>>(new Set())              // по ним уже нажали «Принял» — звонок больше не встаёт
  const [, bumpCalls] = useState(0)                               // перерисовать очередь звонков после «Принял»
  const [detailTab, setDetailTab] = useState<'positions' | 'history' | 'chat'>('positions')
  const [details, setDetails] = useState<Record<string, any>>({})
  const [editQty, setEditQty] = useState<Record<string, string>>({}); const [addCatalogFor, setAddCatalogFor] = useState<string | null>(null)
  // Инлайн-правка позиции в шторке: цвет / см / кол-во (не блокируется этапом «Принял»).
  const [editPos, setEditPos] = useState<string | null>(null)
  const [ev, setEv] = useState<{ color: string; cm: string; qty: string; price: string }>({ color: '', cm: '', qty: '', price: '' })
  const [evAll, setEvAll] = useState(false)
  const [msg, setMsg] = useState('')
  const [newTo, setNewTo] = useState(''); const [newText, setNewText] = useState(''); const [newLoading, setNewLoading] = useState(false); const [newDone, setNewDone] = useState<any>(null)
  const [behalf, setBehalf] = useState(''); const [hqId, setHqId] = useState('')   // «от имени заказчика» = контрагент головного
  const [catalogPos, setCatalogPos] = useState<PickedPos[]>([]); const [showCatalog, setShowCatalog] = useState(false)
  const [period, setPeriod] = useState<Period>('today'); const [day, setDay] = useState('')   // по умолчанию — сегодня
  const [cags, setCags] = useState<any[]>([]); const [products, setProducts] = useState<any[]>([]); const [showDirect, setShowDirect] = useState(false); const [showStock, setShowStock] = useState(false)
  const [specProjects, setSpecProjects] = useState<any[]>([]); const [showSpecBuilder, setShowSpecBuilder] = useState(false); const [specQ, setSpecQ] = useState<Record<string, string>>({})
  const [carveFor, setCarveFor] = useState<string | null>(null)   // проект в режиме «Создать карточку»
  const [sheets, setSheets] = useState<any[]>([]); const [takeColor, setTakeColor] = useState(''); const [takeQty, setTakeQty] = useState('')
  const [drawerId, setDrawerId] = useState<string | null>(null)   // шторка позиций заказа мастера
  const [clientProjs, setClientProjs] = useState<any[]>([])       // проекты заказчика открытой карточки (для тега)
  const [sel, setSel] = useState<Record<string, boolean>>({})     // выбор позиций в шторке для частичной отправки
  const [pay, setPay] = useState({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' })   // касса мастера
  // Рабочая дата кабинета: все операции (касса/оплата, производство, смена) проводятся этим днём.
  // По умолчанию — сегодня; разрешена любая дата (в т.ч. будущая) — на случай «забыли провести».
  const [workDate, setWorkDate] = useState(todayYMD())
  const backdated = workDate !== todayYMD()
  // Дата для записи: undefined когда сегодня (бэкенд сам ставит today), иначе выбранный день.
  const wd = () => (backdated ? workDate : undefined)
  const isZK = (o: any) => /^ЗК-/.test(o.id || '')
  const fmtCode = (id: string) => isZK({ id }) ? id.replace(/-/g, ' ') : id
  function showMsg(m: string) { setToast(m); setTimeout(() => setToast(''), 3000) }
  const [frOpen, setFrOpen] = useState(false)   // «↩ Возврат без чека» — окно возврата товара от клиента
  // Товары/контрагенты — по орг ФИЛИАЛА (не по сессии смотрящего), иначе цены продажи (product_prices)
  // берутся от чужой орг (админ = головной → цены 0) и не подтягиваются в стол мастера.
  useEffect(() => { fetchRefs(user.orgId).then((r: any) => { setCags((r.contragents || []).filter((c: any) => !c.archived)); setProducts(r.products || []); setBpAccounts((r.cashAccounts || []).filter((a: any) => a.orgId === user.orgId)); const hq = (r.organizations || []).find((o: any) => o.kind === 'hq'); if (hq) setHqId(hq.id) }) }, [user.orgId])
  const [bpAccounts, setBpAccounts] = useState<any[]>([])
  const [encOpen, setEncOpen] = useState(false); const [encAcc, setEncAcc] = useState(''); const [encAmt, setEncAmt] = useState('')
  // Та же шторка — два режима: 🏢 сдать головному и 🔄 перевод между СВОИМИ счетами (деньги из орг не уходят).
  const [encMode, setEncMode] = useState<'hq' | 'move'>('hq'); const [encTo, setEncTo] = useState('')
  async function doEncashment() {
    const amt = Number((encAmt || '').replace(',', '.')) || 0
    if (!encAcc) { showMsg('⚠ Выберите счёт'); return }
    if (amt <= 0) { showMsg('⚠ Сумма больше 0'); return }
    const { encashment } = await import('@/lib/api/orders')
    const r = await encashment({ uid: user.id, fromAccountId: encAcc, amount: amt })
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setEncOpen(false); setEncAmt(''); showMsg(`🏦 Инкассировано ${Math.round(amt).toLocaleString('ru-RU')} ₸ → ${r.headQR || 'головной'}`)
  }
  // 🔄 Перевод между своими счетами (нал ⇄ KASPI GOLD ⇄ банк): деньги остаются у Нипы,
  // долг перед головным не меняется. Проводится рабочей датой кабинета.
  async function doMoveMoney() {
    const amt = Number((encAmt || '').replace(',', '.')) || 0
    if (!encAcc || !encTo) { showMsg('⚠ Выберите оба счёта'); return }
    if (encAcc === encTo) { showMsg('⚠ Счета должны быть разные'); return }
    if (amt <= 0) { showMsg('⚠ Сумма больше 0'); return }
    const { moveMoney } = await import('@/lib/api/orders')
    const r: any = await moveMoney({ uid: user.id, fromAccountId: encAcc, toAccountId: encTo, amount: amt, date: workDate })
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setEncOpen(false); setEncAmt(''); showMsg(`🔄 ${Math.round(amt).toLocaleString('ru-RU')} ₸: ${r.from} → ${r.to}`)
  }
  // «От имени заказчика» = ТОЛЬКО контрагенты головного (заказ уходит головному, в его книгу/кабинет).
  // Заказчик «от имени»: клиенты головного + мост на другой филиал (Магазин Кристалл); мост на себя исключён.
  const hqCags = cags.filter((c: any) => c.kind !== 'supplier' && (!hqId || c.orgId === hqId) && c.orgRefId !== user.orgId)

  // uid — если кабинет открыт админом «от имени» филиала, все запросы идут от этого филиала.
  const didInit = useRef(false)
  const load = useCallback(async () => { if (!didInit.current) setLoading(true); setOrders(await branchOrders(user.id)); didInit.current = true; setLoading(false) }, [user.id])
  // Пауза live-обновления пока идёт правка: каталог, правка кол-ва, чат, заполнение прямого
  // заказа мастера (showDirect) или открыта шторка — иначе перезагрузка списка сбрасывает ввод.
  const pausedRef = useRef(false); pausedRef.current = addCatalogFor !== null || Object.keys(editQty).length > 0 || (selected !== null && detailTab === 'chat') || showDirect || showStock || drawerId !== null || showSpecBuilder || carveFor !== null
  useLiveData(() => { if (!pausedRef.current) load() }, [])
  // focusRef — карточка, которую открыть после смены вкладки (звонок «Принять»): иначе эта же смена вкладки сбросила бы выбор.
  const focusRef = useRef<string | null>(null)
  useEffect(() => { const f = focusRef.current; focusRef.current = null; setSelected(f); setDetailTab('positions') }, [tab])

  // Спец-проекты мастера (очередь) — грузим при заходе на вкладку.
  const loadSpec = useCallback(async () => { setSpecProjects(await listSpecProjects(user.orgId)) }, [user.orgId])
  useEffect(() => { if (tab === 'spec') loadSpec() }, [tab, loadSpec])
  useEffect(() => { loadSpec() }, [loadSpec])   // проекты нужны и в «Прямом заказе» (фильтр по клиенту)
  // Список проектов нужен и в шторке (Ф-B: «Добавить в проект»); касса сбрасывается на новую карточку.
  useEffect(() => { if (drawerId) loadSpec(); setPay({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }) }, [drawerId, loadSpec])
  // Вынести часть позиции спец-проекта → сразу к логисту (Исходящие), остаток вычитается.
  // Собрать введённые кол-ва проекта в строки (specItemId + qty).
  const carveLines = () => Object.entries(specQ).map(([specItemId, v]) => ({ specItemId, qty: Number(String(v).replace(',', '.')) || 0 })).filter(l => l.qty > 0)
  // «Создать карточку» из проекта → заявка в Приёмку (пойдёт по потоку производства). Остаток проекта уменьшается.
  async function doCarveCard(projectId: string) {
    const lines = carveLines(); if (!lines.length) { showMsg('Укажите количество'); return }
    const r: any = await carveCard(projectId, { lines, prod: true })
    if (r.ok) { showMsg(`✓ Карточка создана${r.data?.id ? ' ' + r.data.id : ''}`); setSpecQ({}); setCarveFor(null); await loadSpec(); await load() }
    else showMsg('⚠ ' + (r.error || 'Не удалось'))
  }
  async function doCarveLogist(projectId: string) {
    const lines = carveLines(); if (!lines.length) { showMsg('Укажите количество'); return }
    const r: any = await carveToLogist(projectId, lines)
    if (r.ok) { showMsg(`✓ Отправлено логисту${r.data?.id ? ' ' + r.data.id : ''}`); setSpecQ({}); setCarveFor(null); await loadSpec(); await load() }
    else showMsg('⚠ ' + (r.error || 'Не удалось'))
  }


  // Кабинет-передатчик листов: остатки по цветам + списание «взял N».
  const loadSheets = useCallback(async () => { setSheets(await sheetsByColor(user.orgId)) }, [user.orgId])
  useEffect(() => { if (tab === 'sheets') loadSheets() }, [tab, loadSheets])
  // Проекты заказчика открытой карточки — для тега клиентского проекта.
  useEffect(() => {
    if (!drawerId) { setClientProjs([]); return }
    const o = orders.find((x: any) => x.id === drawerId)
    if (o?.contactId) listProjectsByClient(o.contactId).then(setClientProjs).catch(() => setClientProjs([]))
    else setClientProjs([])
  }, [drawerId]) // eslint-disable-line react-hooks/exhaustive-deps
  const sheetQtyOf = (code: string) => { const s = sheets.find((x: any) => (x.color || '') === code); return s ? Number(s.glyan) || 0 : 0 }
  async function takeLeaf() {
    const n = Number((takeQty || '').replace(',', '.')) || 0
    if (!takeColor || n <= 0) { showMsg('Выберите цвет и кол-во'); return }
    const r: any = await takeSheet(takeColor, n)
    if (r.ok) { showMsg(`− ${n} листов ${takeColor}${r.shortfall ? ` (не хватило ${r.shortfall})` : ''}`); setTakeColor(''); setTakeQty(''); await loadSheets() }
    else showMsg('⚠ ' + (r.error || 'Не удалось'))
  }

  const inDate = (o: any) => inPeriod(o.createdAt, period, day)
  // ВЫПОЛНЕННАЯ КАРТОЧКА СТОИТ ДНЁМ ВЫПОЛНЕНИЯ, А НЕ СОЗДАНИЯ (слово владельца 18.12.2026: «создание карточки ничего не
  // значит, нам важен день его выполнения»). Карточка от 15.12, отправленная 18.12, в «Сегодня» не показывалась —
  // фильтр брал день создания, и мастер её терял. День выполнения = день накладной карточки (docDate). Накладной ещё
  // нет (карточка у логиста) — работа не закрыта, по дате не прячем.
  const doneAt = (o: any) => (o.docDate ? o.docDate + 'T12:00:00' : '')
  const inDoneDate = (o: any) => (o.docDate ? inPeriod(doneAt(o), period, day) : (notClosed(o) || inDate(o)))
  const byDone = (a: any, b: any) => (b.docDate || '').localeCompare(a.docDate || '') || (b.createdAt || '').localeCompare(a.createdAt || '')
  const dm = (ymd: string) => ymd.slice(8, 10) + '.' + ymd.slice(5, 7)
  // Подпись времени карточки: создана и выполнена в один день — время; иначе день выполнения и когда создана.
  const doneLabel = (o: any) => {
    const made = o.createdAt ? toYMD(new Date(o.createdAt)) : ''
    return o.docDate && made && o.docDate !== made ? '📅 ' + dm(o.docDate) + ' · создан ' + dm(made) : '🕒 ' + fmtCreated(o.createdAt)
  }
  // НЕЗАВЕРШЁННУЮ РАБОТУ ПО ДАТЕ НЕ ПРЯЧЕМ: день применяется только там, где он закрывается
  // (касса, отправлено). Иначе карточка, заведённая задним числом или вчера, пропадала со
  // стола мастера — её нельзя было ни принять, ни оплатить.
  // Заказ на производство: карточка с позицией плеча-1 (филиал = изготовитель/поставщик), ещё не переданная логисту.
  // МОЯ ЗАЯВКА: кабинет сам оформил заказ в чужую книгу («＋ Новый» → головному). Это исходящий заказ Нипы, а не
  // заказ ей: в «Заказы на производство», стол мастера и звонок он не попадает — только во вкладку «Исходящие».
  const isMyRequest = (o: any) => o.fromId === user.id && o.orgId !== user.orgId
  const isProd = (o: any) => !isMyRequest(o) && (o.positions || []).some((p: any) => Number(p.leg) === 1)
  // ЗАКАЗ ГОЛОВНОГО (04.12.2026): карточка из книги головного, где мы — поставщик (прямой заказ ЗКП, закуп ЗП, заявка ПР).
  // Она и так идёт через «Адал Строй 2», поэтому кнопки отправки видны БЕЗ пометки «долг к головному»: раньше мастер ставил
  // пометку только ради кнопок, и она вставала на чужую карточку (ЗКП-0042-041226 — «Только филиал-производитель»).
  const ofHead = (o: any) => !!o && !isMyRequest(o) && !!o.orgId && String(o.orgId) !== String(user.orgId || '')
  const toHead = (o: any) => !!o?.pendingDebtHead || ofHead(o)
  // «К Адал Строй 2» на заказе головного — только у закупа (проводит его приход); заявку-продажу головного везёт логист.
  const canHq = (o: any) => !ofHead(o) || o.kind === 'purchase'
  const notClosed = (o: any) => !['bookkeeping', 'archive'].includes(o.screen)
  // Этап мастера живёт в prodPhase: '' → accepted (Принял) → working (В работе) → ready (Готов к доставке) → sent (Отправлено).
  const phase = (o: any) => o.prodPhase || ''
  const custName = (o: any) => cags.find((c: any) => c.id === o.contactId)?.name || ''
  // Комментарий карточки для показа рядом с именем (кроме служебной метки прямого заказа).
  const cmt = (o: any) => { const c = (o?.comment || '').trim(); return c && c !== 'Прямой заказ на производство' ? c : '' }
  // 📋 КОПИРОВАТЬ КАРТОЧКУ (слово владельца 17.12.2026: «нам в карточках надо иконку копировать тут»): тот же значок и тот же
  // текст, что на доске логиста и в «Моих заявках» — номер · время, заказчик, позиции с количеством (наш алиас), всего.
  const [copiedId, setCopiedId] = useState<string | null>(null)
  async function copyCard(o: any) {
    const ps = ((details[o.id]?.positions || o.positions || []) as any[]).filter(p => Number(p.qty) > 0)
    const who = custName(o) || o.toName || o.fromName || ''
    const text = [o.id + ' · ' + fmtCreated(o.createdAt), ...(who ? ['от ' + who] : []),
      ...ps.map((p, i) => (i + 1) + '. ' + (p.alias || p.name1c || p.oral || '') + ' — ' + Number(p.qty) + ' ' + (p.unit || 'шт')), 'Всего позиций: ' + ps.length].join(String.fromCharCode(10))
    if (await copyText(text)) { setCopiedId(o.id); setTimeout(() => setCopiedId(c => (c === o.id ? null : c)), 1500) }
    else showMsg('Не удалось скопировать')
  }
  const CopyBtn = ({ o }: { o: any }) => (o.positions || []).length > 0 ? (
    <button type="button" title="Скопировать карточку с позициями" aria-label="Скопировать карточку" onClick={e => { e.stopPropagation(); copyCard(o) }}
      style={{ border: '1px solid #e6e2dc', background: copiedId === o.id ? '#eaf7ef' : '#fff', color: copiedId === o.id ? '#1f7a4d' : '#7a7368', borderRadius: 7, padding: '4px 6px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontFamily: 'inherit', flexShrink: 0 }}>
      <CopyIcon size={14} />{copiedId === o.id && 'скопировано'}</button>
  ) : null
  const NoteTag = ({ o }: { o: any }) => cmt(o) ? <span style={{ fontSize: 12, color: '#7a3aaa', background: '#f3eeff', padding: '2px 8px', borderRadius: 20, fontWeight: 600, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={cmt(o)}>💬 {cmt(o)}</span> : null
  // База стола мастера: плечо-1 ИЛИ прямой заказ (ЗК), не отменён, не закрыт. Частично-отправленная
  // карточка (часть позиций уже у логиста, часть в работе) остаётся тут, пока есть leg=1.
  const prodBase = (o: any) => (isProd(o) || isZK(o)) && !o.isCancelled && notClosed(o)
  // Заказы на производство — ещё НЕ принятые мастером (prodPhase пуст): плечо-1 (пришли от
  // головного) + прямые ЗК, пока лежат на входных экранах. Без второго условия ЗК с пустой
  // фазой не попадала НИ В ОДНУ вкладку кабинета и терялась для мастера.
  const awaitingZK = (o: any) => isZK(o) && ['incoming', 'reception'].includes(o.screen)
  const production = orders.filter(o => (isProd(o) || awaitingZK(o)) && !o.isCancelled && notClosed(o) && phase(o) === '')
  // Стол мастера по этапам.
  // Активные этапы — только ещё НЕ проданные и НЕ «долг головному» (те уходят в свои разделы).
  const notDisposed = (o: any) => !o.pendingDebtHead && !o.linkedDocId
  const accepted = orders.filter(o => prodBase(o) && phase(o) === 'accepted' && notDisposed(o))
  const working = orders.filter(o => prodBase(o) && phase(o) === 'working' && notDisposed(o))
  const ready = orders.filter(o => prodBase(o) && phase(o) === 'ready' && notDisposed(o))
  const inWork = [...accepted, ...working, ...ready]
  // 🏢 Долг головному — помечены «Долг к головному», ждут отправки логисту.
  const headDebt = orders.filter(o => prodBase(o) && !!o.pendingDebtHead).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  // 💵 Касса Нипы — внутренняя продажа (расходная проведена), НЕ долг головному. Делим: оплачено / забрано (в долг).
  const cardSum = (o: any) => (o.positions || []).reduce((s: number, p: any) => s + lineAmount({ name: p.name1c || p.oral, qty: p.qty, price: p.price, widthCm: p.widthCm }), 0)
  const cardDebt = (o: any) => Math.max(0, Math.round(cardSum(o) - (Number(o.paidCash || 0) + Number(o.paidKaspi || 0) + Number(o.paidQr || 0))))
  const kassaDone = orders.filter(o => (isProd(o) || isZK(o)) && !o.isCancelled && !o.pendingDebtHead && (phase(o) === 'sold' || (!!o.linkedDocId && notClosed(o))) && inDoneDate(o)).sort(byDone)
  const kassaPaid = kassaDone.filter(o => cardDebt(o) <= 0)   // Оплатили
  const kassaTaken = kassaDone.filter(o => cardDebt(o) > 0)    // Забрано (в долг)
  // 🏢 Отправлено — карточка ушла к головному (кнопка «К Адал Строй 2») или уже у логиста:
  // этап 'sent', экран — бухгалтерия. Без этой секции карточка пропадала из кабинета совсем,
  // и мастер не видел, что именно он сегодня отгрузил.
  // Заказ ГОЛОВНОГО (закуп ЗКП/заявка ПР), который мастер сделал и отдал логисту, тоже здесь: после отправки у него
  // нет строк leg=1 и номер не «ЗК-», и он пропадал из кабинета совсем (ЗКП-0045-231226, 23.12.2026).
  const sentOut = orders.filter(o => (isProd(o) || isZK(o) || ofHead(o)) && !o.isCancelled && phase(o) === 'sent' && inDoneDate(o))
    .sort(byDone)
  const sold = [...kassaDone, ...sentOut]   // совместимость: пустой экран — когда нет ни работы, ни продаж
  const incoming = orders.filter(o => ['incoming', 'reception'].includes(o.screen) && !o.isCancelled && !isProd(o) && !isZK(o) && !isMyRequest(o))
  // Для филиала входящее = заказы на производство: объединяем в одну вкладку (без дубля «Входящие»).
  const prodQueue = [...production, ...incoming].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  // 📞 ЗВОНОК О НОВОМ ЗАКАЗЕ (правило владельца 28.11.2026): все ещё не принятые карточки «Заказов на производство»,
  // по порядку прихода. Пока они есть — кабинет закрыт экраном-звонком (IncomingCall). «Принять» открывает карточку
  // с подсвеченной кнопкой «✓ Принял»; мастер жмёт её сам. Закрыл карточку, не приняв, — звонок возвращается.
  // Звонок — только на карточки, пришедшие ПОСЛЕ запуска звонков (28.11.2026): старые непринятые остаются во вкладке
  // «Заказы на производство» как были, но кабинет не блокируют.
  const CALL_SINCE = Date.parse('2026-11-28T00:00:00+05:00')
  // Звонят только ВХОДЯЩИЕ: карточку, созданную самим кабинетом (прямой заказ мастера ЗК — он принимается сам через
  // секунду), не берём, иначе каждый свой заказ «звонил» (правило владельца 01.12.2026). acceptedRef — карточки, по
  // которым мастер уже нажал «Принял»: из очереди уходят сразу, не дожидаясь обновления списка (раньше звонок вставал
  // снова, и ПР-0152 «приняли» 9 раз подряд).
  const callQueue = prodQueue.filter(o => (production.includes(o) || o.status !== 'Принято филиалом') && Date.parse(o.createdAt || '') >= CALL_SINCE
    && o.fromId !== user.id && !acceptedRef.current.has(o.id))
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
  const handlingOpen = !!handling && selected === handling && callQueue.some(o => o.id === handling)
  const showCall = !viewAs && !loading && callQueue.length > 0 && !handlingOpen
  function focusCall(id: string) {
    setHandling(id)
    if (tab !== 'production') { focusRef.current = id; setTab('production') } else { setSelected(id); setDetailTab('positions') }
    if (!details[id]) getCard(id).then((c: any) => { if (c) setDetails(prev => ({ ...prev, [id]: c })) })
    setTimeout(() => { try { document.querySelector(`[data-card-id="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }) } catch {} }, 250)
  }
  // Пришли из push-звонка (?call=id) — сразу открыть эту карточку, ссылку очистить.
  const callParamDone = useRef(false)
  useEffect(() => {
    if (loading || callParamDone.current || !orders.length) return
    callParamDone.current = true
    try {
      const u = new URL(window.location.href); const id = u.searchParams.get('call')
      if (!id) return
      u.searchParams.delete('call'); window.history.replaceState(null, '', u.pathname + (u.search || ''))
      if (callQueue.some(o => o.id === id)) focusCall(id)
    } catch {}
  }, [loading, orders.length]) // eslint-disable-line react-hooks/exhaustive-deps
  // Исходящие филиала — только НЕ плечо-производство (leg 1). Полностью отправленная карточка (все
  // позиции → логисту, leg=2, screen=outgoing) сюда попадает; частично-отправленная — ещё в «Производстве».
  // «ИСХОДЯЩИЕ» = ЗАКАЗЫ, КОТОРЫЕ НИПА ОФОРМИЛА САМА (правило владельца 01.12.2026: «нажал ＋, заказал товар — это и
  // должно быть в исходящих»). Незакрытые видны всегда, проведённые — за выбранный период сверху. Раньше тут были
  // её же отправленные изделия (они и так видны на столе мастера в «Отправлено» / «Касса Нипы»).
  const myOpen = (o: any) => !['bookkeeping', 'archive'].includes(o.screen)
  const outgoing = orders.filter(o => isMyRequest(o) && !o.isCancelled && (myOpen(o) || inDate(o)))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  // Бейдж PWA: входящие + заказы на производство + производство (без фильтра по дате).
  const badgeCount = orders.filter(o => !o.isCancelled && !isMyRequest(o) && ((isProd(o) && notClosed(o)) || ['incoming', 'reception'].includes(o.screen))).length

  async function openOrder(id: string) {
    if (selected === id) { setSelected(null); return }
    setSelected(id); setDetailTab('positions')
    if (!details[id]) { const c: any = await getCard(id); if (c) setDetails(prev => ({ ...prev, [id]: c })) }
  }
  const refreshDetail = async (id: string) => { const c: any = await getCard(id); if (c) setDetails(prev => ({ ...prev, [id]: c })) }

  async function act(id: string, action: string, okMsg: string) {
    if (action === 'produceAccept' || action === 'branchAccept') {
      if (acceptedRef.current.has(id)) return   // повторное нажатие «Принял», пока идёт первое, — не шлём ещё раз
      acceptedRef.current.add(id); bumpCalls(x => x + 1); if (handling === id) setHandling(null)
    }
    try {
      // Рабочая дата — в payload: produceReady (авто-производство на «Готов к доставке») проведёт документ этим днём.
      const r = await orderAction(id, action, backdated ? { date: workDate } : {})
      if (!r.ok) { acceptedRef.current.delete(id); bumpCalls(x => x + 1); showMsg('⚠ ' + (r.error || 'Не удалось выполнить')); return }
      await load(); await refreshDetail(id); showMsg(okMsg)
    } catch { acceptedRef.current.delete(id); bumpCalls(x => x + 1); showMsg('⚠ Ошибка сети') }
  }
  // Вернуть карточку в «Заказы на производство» (изменить/переоформить и заново принять).
  const [editOrder, setEditOrder] = useState<any>(null)   // карточка, открытая на правку в моделе (в этой же вкладке «Производство»)
  async function returnToQueue(id: string) {
    if (!confirm('Вернуть карточку в «Заказы на производство»? Там её можно изменить и заново принять.')) return
    setDrawerId(null); await act(id, 'produceReset', '↩ Возвращена в заказы на производство')
  }
  // Отменить (удалить) карточку со стола мастера.
  async function cancelCard(id: string) {
    if (!confirm('Отменить (удалить) карточку? Она уйдёт из стола мастера.')) return
    setDrawerId(null); await act(id, 'cancel', '🗑 Карточка отменена')
  }
  // Отправить логисту: целиком (posIds не задан) или частями (выбранные позиции).
  // Пока остаются leg=1 позиции — карточка остаётся у мастера; когда всё отправлено — уходит в Исходящие.
  async function sendCard(id: string, posIds?: string[], pickup?: boolean) {
    // Продать перед отправкой: карточку нельзя отправить логисту, пока не проведена продажа (чек).
    const ord = orders.find((x: any) => x.id === id)
    if (ord && !(ord.prodPhase === 'sold' || ord.linkedDocId || toHead(ord))) { showMsg('Сначала проведите продажу: касса или «Долг к головному»'); return }
    try {
      const r = await sendOrder(id, posIds, pickup); if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
      const done = pickup ? '✓ Забрано (самовывоз)' : '✓ Отправлено логисту'
      setSel({}); if (r.remaining && r.remaining > 0) { showMsg(`${pickup ? '✓ Забрано' : '✓ Отправлено'} · осталось ${r.remaining}`); await refreshDetail(id) } else { setDrawerId(null); showMsg(done) }
      await load()
    } catch { showMsg('⚠ Ошибка сети') }
  }
  // Отправить СРАЗУ головному (без логиста): цепочка трёх накладных проводится здесь же,
  // у головного появляется карточка-ознакомление «Выполнено · филиал».
  async function sendHq(id: string) {
    const ord = orders.find((x: any) => x.id === id)
    if (ord?.linkedDocId) { showMsg('По карточке уже проведена накладная'); return }
    // заказ самого головного (ЗКП/ЗП, мы — поставщик): проводится его приходная, заказчику дальше везёт логист
    const hqCard = !!ord && String(ord.orgId || '') !== String(user.orgId || '')
    if (!confirm(hqCard
      ? 'Отдать заказ головному (Адал Строй 2)? Сразу проведутся приходная головного и наша расходная на него. Заказчику товар дальше везёт логист.'
      : 'Отправить к Адал Строй 2? Сразу проведутся накладные: расходная Нипы → приходная головного → расходная головного заказчику. Логист не участвует.')) return
    try {
      const r: any = await sendToHq(id, wd())
      const err = r?.error || r?.data?.error
      if (err || r?.ok === false) { showMsg('⚠ ' + (err || 'Не удалось отправить')); return }
      setDrawerId(null); setSel({})
      showMsg(`🏢 Отправлено в Адал Строй 2${r?.data?.docOut ? ' · ' + r.data.docOut : (r?.data?.docIn ? ' · приходная ' + r.data.docIn : '')}`)
      await load()
    } catch { showMsg('⚠ Ошибка сети') }
  }
  // Ф-B: действия карточки — проект, сплит (выбранные → новая карточка).
  async function attachProject(id: string, specProjectId: string) { const r = await updateCard(id, { specProjectId }); if (r.ok) { await refreshDetail(id); await load(); showMsg(specProjectId ? '📁 Добавлено в проект' : 'Отвязано от проекта') } else showMsg('⚠ Не удалось') }
  async function saveComment(id: string, comment: string) { const r = await updateCard(id, { comment }); if (r.ok) { await refreshDetail(id); await load(); showMsg('💬 Комментарий сохранён') } else showMsg('⚠ Не удалось') }
  async function attachCustomer(id: string, contactId: string) {
    const r = await updateCard(id, { contactId })
    if (!r.ok) { showMsg('⚠ Не удалось'); return }
    await refreshDetail(id); await load()
    if (contactId) { listProjectsByClient(contactId).then(setClientProjs).catch(() => setClientProjs([])); showMsg('👤 Заказчик назначен') }
    else { setClientProjs([]); showMsg('Заказчик убран') }
  }
  async function doSplit(id: string, posIds: string[]) {
    const r = await splitCard(id, posIds); if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setSel({}); setDrawerId(null); await load(); showMsg(`✓ Создана карточка ${r.id || ''}`)
  }
  // Касса: оплатить (продать) → расходная + оплаты; отменить продажу → сторно.
  // Оплатить: принять нал/каспи/QR, ОСТАТОК долга остаётся дебиторкой Нипы на заказчика (localDebt).
  async function doPay(id: string) {
    const body = { cash: Number((pay.cash || '').replace(',', '.')) || 0, kaspi: Number((pay.kaspi || '').replace(',', '.')) || 0, qr: Number((pay.qr || '').replace(',', '.')) || 0, change: Number((pay.change || '').replace(',', '.')) || 0, changeFrom: pay.changeFrom, localDebt: true, date: wd() }
    const r = await payCard(id, body); if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setPay({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }); setDrawerId(null); await load(); showMsg(`💵 Продано${r.number ? ` (${r.number})` : ''}${r.debt ? ` · долг ${r.debt}` : ''}`)
  }
  // Долг Нипе: вся карточка в долг, дебиторка ОСТАЁТСЯ у Нипы (учёт в её кабинете) — свои клиенты.
  async function payDebtLocal(id: string) {
    if (!confirm('Продать в ДОЛГ Нипе? Долг останется дебиторкой филиала (учёт в его кабинете).')) return
    const r = await payCard(id, { cash: 0, kaspi: 0, qr: 0, change: 0, changeFrom: '', localDebt: true, date: wd() }); if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setPay({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }); setDrawerId(null); await load(); showMsg(`🏪 Долг Нипе${r.number ? ` (${r.number})` : ''}${r.debt ? ` · ${r.debt}` : ''}`)
  }
  // Долг к головному: ПОМЕТИТЬ карточку (долг, цепочка в головной) — расходная проведётся
  // автоматически на ДОСТАВКЕ логистом (с финальными кол-вами). Сейчас накладная НЕ создаётся.
  async function payDebt(id: string) {
    if (!confirm('Отметить «Долг к головному»? Расходная проведётся на доставке логистом.')) return
    const r = await payCard(id, { cash: 0, kaspi: 0, qr: 0, change: 0, changeFrom: '', markOnly: true }); if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setPay({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }); setDrawerId(null); await load(); showMsg('🏢 Долг к головному помечен — отправьте логисту, накладная проведётся на доставке')
  }
  async function doUnpay(id: string) {
    if (!confirm('Отменить продажу? Документы будут сторнированы, карточка вернётся в работу.')) return
    const r = await unpostSale(id); if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    await load(); showMsg('↩ Продажа отменена')
  }
  // Производство: внести изделия карточки в базу (создать товар + выпуск на склад).

  async function saveQty(orderId: string, posId: string, qty: string) { await updatePosition(orderId, posId, { qty: Number(qty.replace(',', '.')) || 0 }); setEditQty(prev => { const n = { ...prev }; delete n[posId]; return n }); await refreshDetail(orderId); showMsg('✓ Количество изменено') }
  async function addToOrder(orderId: string, items: PickedPos[]) { setAddCatalogFor(null); if (!items.length) return; for (const it of items) await addPosition(orderId, { name1c: it.name1c || '', oral: it.oral, qty: it.qty, unit: it.unit, widthCm: it.widthCm, supplierId: undefined }); await refreshDetail(orderId); showMsg(`✓ Добавлено: ${items.length}`) }
  // База наименования без цвета и см (для пересборки при правке): «Изделие 7004 6 см» → «Изделие».
  function baseKind(name: string): string {
    let n = (name || '').trim().replace(/\s*\d+([.,]\d+)?\s*см\s*$/i, '').trim()
    const ral = extractRal(name)
    if (ral && ral !== 'decor') n = n.replace(new RegExp('\\s*' + ral.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![0-9])', 'i'), ' ')
    else n = n.replace(/\s*(дерево|дуб|3d)\b/i, ' ')
    return n.replace(/\s{2,}/g, ' ').trim() || 'Изделие'
  }
  function startEditPos(p: any) {
    setEditPos(p.id); setEvAll(false)
    setEv({ color: extractRal(p.name1c || p.oral) || '', cm: p.widthCm != null ? String(Number(p.widthCm)) : '', qty: String(Number(p.qty)), price: Number(p.price) ? String(Number(p.price)) : '' })
  }
  async function saveEditPos(orderId: string, p: any) {
    const qtyN = Number((ev.qty || '').replace(',', '.')) || 0
    if (qtyN <= 0) { showMsg('⚠ Кол-во должно быть больше 0'); return }
    const base = baseKind(p.name1c || p.oral)
    const isKomplekt = /издели|профиль|угол/i.test(base)
    if (isKomplekt && !ev.color) { showMsg('⚠ Выберите цвет'); return }
    const nm = itemName({ name: base, color: ev.color || undefined, cm: ev.cm || undefined })
    const patch: any = { qty: qtyN, name1c: nm, oral: nm, widthCm: ev.cm ? Number(ev.cm) : (p.widthCm != null ? Number(p.widthCm) : undefined) }
    if (ev.price !== '') patch.price = Number((ev.price || '').replace(',', '.')) || 0
    const r = await updatePosition(orderId, p.id, patch)
    if (!r.ok) { showMsg('⚠ Не удалось изменить'); return }
    setEditPos(null); await refreshDetail(orderId); showMsg('✓ Позиция изменена')
  }
  async function removePos(orderId: string, posId: string) {
    if (!confirm('Удалить позицию из карточки?')) return
    const r = await deletePosition(orderId, posId)
    if (!r.ok) { showMsg('⚠ Не удалось удалить'); return }
    setEditPos(null); await refreshDetail(orderId); showMsg('✓ Позиция удалена')
  }
  async function sendChat(orderId: string) { const t = msg.trim(); if (!t) return; setMsg(''); await sendMessage(orderId, t); const m = await listMessages(orderId); setDetails(prev => ({ ...prev, [orderId]: { ...prev[orderId], messages: m } })) }
  async function openChat(orderId: string) { const m = await listMessages(orderId); setDetails(prev => ({ ...prev, [orderId]: { ...prev[orderId], messages: m } })) }

  async function handleNewOrder(e?: React.FormEvent) {
    e?.preventDefault()
    if (!newText.trim() && catalogPos.length === 0) { showMsg('Выберите товары из каталога или опишите заявку'); return }
    setNewLoading(true)
    try {
      const positions = catalogPos.map(p => ({ name1c: p.name1c || p.oral, oral: p.oral, qty: p.qty, unit: p.unit, widthCm: p.widthCm }))
      // похожая заявка уже есть — спросить, прежде чем отправлять вторую
      if (!(await confirmSimilar({ kind: 'sale', contactId: behalf || undefined, uid: user.id, positions: positions.map(p => ({ name: p.name1c, qty: Number(p.qty) })) }))) return
      const r = await createClientOrder({ comment: newText, positions, contactId: behalf || undefined }, user.id)
      if (r.ok) { setNewDone({ id: r.data.id }); setNewTo(''); setNewText(''); setCatalogPos([]); setBehalf(''); load() }
      else showMsg('⚠ ' + (r.error || 'Не удалось отправить заявку'))
    } catch { showMsg('⚠ Ошибка сети — попробуйте ещё раз') }
    finally { setNewLoading(false) }
  }

  const INP: React.CSSProperties = { width: '100%', padding: '10px 14px', borderRadius: 8, fontSize: 14, border: '1.5px solid #e6e2dc', background: '#fff', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' }

  function OrderCard({ o, showActions, prodFlow }: { o: any; showActions: boolean; prodFlow?: boolean }) {
    const pct = cardProgress(o); const isOpen = selected === o.id; const d = details[o.id]
    const positions = d?.positions || o.positions || []; const hist = d?.history || []; const chat = d?.messages
    const canEdit = !o.isCancelled && o.status !== 'Доставлено' && o.status !== 'Архив'
    return (
      <div data-card-id={o.id} style={{ background: '#fff', borderRadius: 14, marginBottom: 10, boxShadow: handling === o.id ? '0 0 0 3px #2e8a5e' : '0 0 0 1.5px #e6e2dc', overflow: 'hidden' }}>
        <div style={{ padding: '14px 16px', cursor: 'pointer' }} onClick={() => openOrder(o.id)}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 14, color: PRIMARY }}>{o.id}</span><StatusBadge status={o.status} /></div>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}><span style={{ fontSize: 12, color: '#5f5952' }}>🕒 {fmtCreated(o.createdAt)}</span><CopyBtn o={o} /></span>
          </div>
          <div style={{ fontSize: 14, marginBottom: 8 }}><strong>{o.fromName || 'не распределено'}</strong>{custName(o) && <span style={{ color: '#4a4640', fontSize: 13, marginLeft: 8, fontWeight: 600 }}>· 👤 {custName(o)}</span>}{o.deadline && <span style={{ color: '#5f5952', fontSize: 13, marginLeft: 8 }}>до {fmtDate(o.deadline)}</span>}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><div style={{ flex: 1, height: 5, background: '#f1efec', borderRadius: 3, overflow: 'hidden' }}><div style={{ height: '100%', width: `${pct}%`, background: barColor(pct), borderRadius: 3, transition: 'width .3s' }} /></div><span style={{ fontSize: 13, fontWeight: 700, color: barColor(pct), minWidth: 36, textAlign: 'right' }}>{pct}%</span></div>
        </div>
        {isOpen && (
          <div style={{ borderTop: '1px solid #f1efec' }}>
            {showActions && (
              <div style={{ padding: '12px 16px', background: '#f8f6f3', borderBottom: '1px solid #f1efec', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {prodFlow ? (
                  <button data-accept={o.id} onClick={() => act(o.id, 'produceAccept', '✓ Принял — на столе мастера')} style={{ ...(handling === o.id ? { animation: 'callPulse 1.5s infinite' } : {}), flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: '#7a3aaa', color: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'inherit' }}>✓ Принял</button>
                ) : (
                  <>
                    {o.status !== 'Принято филиалом' && <button data-accept={o.id} onClick={() => act(o.id, 'branchAccept', '✓ Принято — передайте логисту')} style={{ ...(handling === o.id ? { animation: 'callPulse 1.5s infinite' } : {}), flex: 1, padding: '10px', borderRadius: 8, border: '1.5px solid #b8e0c8', background: '#e8f5ee', color: '#2e8a5e', cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'inherit' }}>✓ Принял</button>}
                    {o.status === 'Принято филиалом' && <button onClick={() => act(o.id, 'branchForward', '✓ Передано логисту')} style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: PRIMARY, color: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'inherit' }}>К логисту →</button>}
                  </>
                )}
                {o.screen === 'outgoing' && <button onClick={() => act(o.id, 'branchRecall', '✓ Возвращена')} style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1.5px solid #e6c9b8', background: '#fff0ea', color: '#c0532a', cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'inherit' }}>← Вернуть</button>}
              </div>
            )}
            <div style={{ display: 'flex', gap: 4, padding: '10px 16px 0' }}>
              {(['positions', 'history', 'chat'] as const).map(t => <button key={t} onClick={() => { setDetailTab(t); if (t === 'chat' && chat === undefined) openChat(o.id) }} style={{ padding: '5px 12px', borderRadius: 7, border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: detailTab === t ? PRIMARY : '#f1efec', color: detailTab === t ? '#fff' : '#5f5952' }}>{t === 'positions' ? `Позиции (${positions.length})` : t === 'history' ? 'История' : '💬 Чат'}</button>)}
            </div>
            {detailTab === 'positions' && (
              <div style={{ padding: '10px 16px' }} onClick={e => e.stopPropagation()}>
                {isMyRequest(o) && canEdit && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
                    {editCard === o.id
                      ? <button data-edit-done onClick={() => { setEditCard(null); setEditQty({}) }} style={{ border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 8, padding: '6px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>✓ Готово</button>
                      : <button data-edit-card onClick={() => setEditCard(o.id)} style={{ border: `1.5px solid ${PRIMARY}`, background: '#fff', color: PRIMARY, borderRadius: 8, padding: '6px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>✏️ Изменить карточку</button>}
                  </div>
                )}
                {positions.length === 0 ? <div style={{ fontSize: 14, color: '#5f5952', padding: '8px 0' }}>Нет позиций</div>
                  : positions.map((p: any) => {
                    // Свой заказ головному («Исходящие») правится только в режиме «✏️ Изменить карточку» — как у всех кабинетов-заказчиков.
                    const q = editQty[p.id]; const changed = q !== undefined && q !== String(Number(p.qty)); const editable = canEdit && p.status !== 'Доставлено' && (!isMyRequest(o) || editCard === o.id)
                    return (
                      <div key={p.id} style={{ padding: '8px 0', borderBottom: '1px solid #f8f6f3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ minWidth: 0, flex: 1 }}><div style={{ fontSize: 14, fontWeight: 500, display: 'flex', alignItems: 'flex-start', gap: 6 }}><span style={{ flexShrink: 0, marginTop: 3 }}><RalDot code={extractRal(p.name1c || p.oral)} size={13} /></span><span style={{ flex: 1, minWidth: 0, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{p.name1c || p.oral || '—'}</span></div></div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
                          {p.widthCm != null && <span style={{ fontSize: 12, color: '#7a3aaa', fontWeight: 700, background: '#f3eeff', padding: '2px 8px', borderRadius: 20, whiteSpace: 'nowrap' }}>📏 {Number(p.widthCm)} см</span>}
                          {editable ? <><input value={q ?? String(Number(p.qty))} inputMode="decimal" onChange={e => setEditQty(prev => ({ ...prev, [p.id]: e.target.value.replace(/[^0-9.,]/g, '') }))} style={{ width: 52, padding: '4px 6px', borderRadius: 6, border: `1.5px solid ${changed ? PRIMARY : '#e6e2dc'}`, fontSize: 13, textAlign: 'right', fontFamily: 'inherit' }} /><span style={{ fontSize: 13, color: '#5f5952' }}>{p.unit}</span>{changed && <button onClick={() => saveQty(o.id, p.id, q)} style={{ border: 'none', background: PRIMARY, color: '#fff', borderRadius: 6, padding: '4px 8px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>✓</button>}{isMyRequest(o) && <button title="убрать позицию" onClick={() => removePos(o.id, p.id)} style={{ border: '1.5px solid #f3d6d6', background: '#fff', color: '#c1121c', borderRadius: 6, padding: '3px 7px', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>🗑</button>}</> : <span style={{ fontSize: 13, color: '#5f5952' }}>{Number(p.qty)} {p.unit}</span>}
                          <StatusBadge status={p.status} />
                        </div>
                      </div>
                    )
                  })}
                {canEdit && (!isMyRequest(o) || editCard === o.id) && <button onClick={() => setAddCatalogFor(o.id)} style={{ marginTop: 10, width: '100%', padding: '9px', border: '1.5px dashed #d8d3cc', borderRadius: 8, background: 'none', cursor: 'pointer', fontSize: 14, color: '#5f5952', fontFamily: 'inherit', fontWeight: 600 }}>＋ Добавить позицию</button>}
              </div>
            )}
            {detailTab === 'history' && <div style={{ padding: '10px 16px' }}>{hist.length === 0 ? <div style={{ fontSize: 14, color: '#5f5952', padding: '8px 0' }}>Нет истории</div> : hist.map((h: any) => <div key={h.id} style={{ display: 'flex', gap: 10, padding: '7px 0', borderBottom: '1px solid #f8f6f3', alignItems: 'flex-start' }}><div style={{ width: 6, height: 6, borderRadius: '50%', background: '#e6e2dc', marginTop: 6, flexShrink: 0 }} /><div style={{ flex: 1 }}><div style={{ fontSize: 14 }}>{h.detail || h.action}</div><div style={{ fontSize: 12, color: '#5f5952' }}>{h.userName} · {fmtTime(h.createdAt)}</div></div></div>)}</div>}
            {detailTab === 'chat' && (
              <div style={{ padding: '10px 16px' }} onClick={e => e.stopPropagation()}>
                <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>{(chat || []).length === 0 ? <div style={{ color: '#837c72', fontSize: 13 }}>Сообщений нет</div> : chat.map((m: any) => <div key={m.id} style={{ background: '#f8f6f3', borderRadius: 8, padding: '6px 10px', fontSize: 13 }}><b style={{ color: PRIMARY }}>{m.userName}</b>: {m.text}</div>)}</div>
                <div style={{ display: 'flex', gap: 6 }}><input value={msg} onChange={e => setMsg(e.target.value)} onKeyDown={e => e.key === 'Enter' && sendChat(o.id)} placeholder="Сообщение…" style={{ ...INP, padding: '8px 10px' }} /><button onClick={() => sendChat(o.id)} style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: PRIMARY, color: '#fff', cursor: 'pointer', fontWeight: 700 }}>▶</button></div>
              </div>
            )}
            <div style={{ padding: '10px 16px 14px' }}><a href={`/track?id=${encodeURIComponent(o.id)}`} target="_blank" rel="noreferrer" style={{ color: PRIMARY, fontSize: 14, textDecoration: 'none', fontWeight: 500 }}>Трекинг →</a></div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="branch-shell" style={{ minHeight: '100vh', background: BG, fontFamily: "'Golos Text', system-ui, sans-serif" }}>
      <style>{`@keyframes callPulse{0%{box-shadow:0 0 0 0 rgba(46,138,94,.6)}70%{box-shadow:0 0 0 14px rgba(46,138,94,0)}100%{box-shadow:0 0 0 0 rgba(46,138,94,0)}}`}</style>
      {showCall && (() => { const c = callQueue[0]; return (
        <IncomingCall key={c.id} order={c} index={1} total={callQueue.length} client={custName(c) || c.fromName || 'Заказчик'} time={fmtCreated(c.createdAt)} onAccept={() => focusCall(c.id)} />
      ) })()}
      {frOpen && <FreeReturnSheet orgId={user.orgId} uid={user.id} date={workDate} who={user.name} onClose={() => setFrOpen(false)} onDone={load} />}
      {toast && <div style={{ position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)', background: '#211f1c', color: '#fff', padding: '10px 22px', borderRadius: 10, fontSize: 14, fontWeight: 500, zIndex: 9999, whiteSpace: 'nowrap' }}>{toast}</div>}
      {addCatalogFor && <StoreCatalog orgId={user.orgId} onPick={items => addToOrder(addCatalogFor, items)} onClose={() => setAddCatalogFor(null)} />}
      {/* ИНКАССАЦИЯ Нипы → QR-счёт головного */}
      {encOpen && (
        <div onClick={() => setEncOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 480, margin: '0 auto', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1 }}><div style={{ fontSize: 15, fontWeight: 800 }}>{encMode === 'hq' ? '🏦 Инкассация → головной' : '🔄 Перевод между счетами'}</div><div style={{ fontSize: 12, color: '#8a8377' }}>{encMode === 'hq' ? 'деньги придут в QR-счёт Нипы у головного' : 'деньги остаются у Нипы · ' + ddmm(workDate)}</div></div>
              <button onClick={() => setEncOpen(false)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Переключатель режима: сдать головному ИЛИ перекинуть между своими счетами */}
              <div style={{ display: 'flex', gap: 6 }}>
                {([['hq', '🏢 Головному'], ['move', '🔄 Между счетами']] as const).map(([k, t]) => (
                  <button key={k} onClick={() => setEncMode(k as any)} style={{ flex: 1, border: 'none', borderRadius: 10, padding: '10px 6px', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit', background: encMode === k ? (k === 'hq' ? '#2a5aaa' : '#7a3aaa') : '#f3f0ec', color: encMode === k ? '#fff' : '#6b645b' }}>{t}</button>
                ))}
              </div>
              <div><div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СЧЁТ СПИСАНИЯ</div>
                <select value={encAcc} onChange={e => setEncAcc(e.target.value)} style={{ width: '100%', padding: '10px 12px', borderRadius: 9, border: '1.5px solid #e6e2dc', fontSize: 15, fontFamily: 'inherit', boxSizing: 'border-box' }}>
                  <option value="">— выберите счёт —</option>{bpAccounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select></div>
              {encMode === 'move' && (
                <div><div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СЧЁТ ЗАЧИСЛЕНИЯ</div>
                  <select value={encTo} onChange={e => setEncTo(e.target.value)} style={{ width: '100%', padding: '10px 12px', borderRadius: 9, border: '1.5px solid #e6e2dc', fontSize: 15, fontFamily: 'inherit', boxSizing: 'border-box' }}>
                    <option value="">— выберите счёт —</option>{bpAccounts.filter((a: any) => a.id !== encAcc).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select></div>
              )}
              <div><div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СУММА (₸)</div>
                <input ref={cursorHere} value={encAmt} inputMode="decimal" placeholder="0" onChange={e => setEncAmt(e.target.value.replace(/[^0-9.,]/g, ''))} style={{ width: '100%', padding: '10px 12px', borderRadius: 9, border: '1.5px solid #e6e2dc', fontSize: 20, fontWeight: 800, fontFamily: 'inherit', boxSizing: 'border-box' }} /></div>
              <button onClick={encMode === 'hq' ? doEncashment : doMoveMoney} style={{ border: 'none', background: encMode === 'hq' ? '#2a5aaa' : '#7a3aaa', color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{encMode === 'hq' ? '🏦 Инкассировать' : '🔄 Перевести'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Шторка позиций карточки мастера: смена статуса + отправка логисту (целиком/частями) */}
      {drawerId && (() => {
        const base: any = orders.find(x => x.id === drawerId) || {}
        const det: any = details[drawerId]?.positions ? details[drawerId] : null
        const o: any = det ? { ...base, ...det, contactId: det.contactId || base.contactId } : base   // contactId надёжно из списка
        if (!o.id) return null
        const pos = o.positions || []
        const leg1 = pos.filter((p: any) => Number(p.leg) === 1)   // ещё у мастера, можно отправить
        const sent = pos.filter((p: any) => Number(p.leg) !== 1)   // уже у логиста
        const selIds = leg1.filter((p: any) => sel[p.id]).map((p: any) => p.id)
        const ph = phase(o)
        const total = pos.reduce((s: number, p: any) => s + lineAmount({ name: p.name1c || p.oral, qty: p.qty, price: p.price, widthCm: p.widthCm }), 0)
        const isSold = ph === 'sold' || !!o.linkedDocId
        const cashN = Number((pay.cash || '').replace(',', '.')) || 0, kaspiN = Number((pay.kaspi || '').replace(',', '.')) || 0, qrN = Number((pay.qr || '').replace(',', '.')) || 0
        const changeN = Number((pay.change || '').replace(',', '.')) || 0
        // Оплачено минус выданная сдача = сколько реально закрыто. Переплата (без сдачи) = сдача к выдаче.
        const debtN = Math.max(0, total - (cashN + kaspiN + qrN) + changeN)
        const overpayN = Math.max(0, (cashN + kaspiN + qrN) - changeN - total)   // сдача к выдаче
        const fmtMoney = (n: number) => Math.round(n).toLocaleString('ru-RU')
        return (
          <div onClick={() => { setDrawerId(null); setSel({}) }} style={{ position: 'fixed', inset: 0, background: 'rgba(20,18,16,.4)', zIndex: 200, display: 'flex', justifyContent: 'flex-end' }}>
            <div onClick={e => e.stopPropagation()} style={{ width: 'min(400px, 92vw)', height: '100%', background: '#fff', boxShadow: '-8px 0 30px rgba(0,0,0,.2)', display: 'flex', flexDirection: 'column' }}>
              <div style={{ padding: '14px 16px', borderBottom: '1px solid #f1efec', display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 15, color: '#7a3aaa' }}>{fmtCode(o.id)}</span>
                <StatusBadge status={o.status} />
                <button onClick={() => { setDrawerId(null); setSel({}) }} style={{ marginLeft: 'auto', border: 'none', background: '#f1efec', width: 30, height: 30, borderRadius: '50%', cursor: 'pointer', fontSize: 15, color: '#5f5952' }}>✕</button>
              </div>
              {/* Комментарий карточки — правится прямо тут */}
              <div style={{ padding: '8px 16px', borderBottom: '1px solid #f1efec', display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 14 }}>💬</span>
                <input defaultValue={cmt(o)} key={o.id} onBlur={e => { const v = e.target.value.trim(); if (v !== cmt(o)) saveComment(o.id, v) }} placeholder="комментарий к карточке…" style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1.5px solid #e6e2dc', fontSize: 13, fontFamily: 'inherit', color: '#7a3aaa', background: '#faf8fc' }} />
              </div>
              {/* Смена статуса всей карточки */}
              <div style={{ padding: '10px 16px', borderBottom: '1px solid #f1efec', display: 'flex', gap: 6 }}>
                {(['accepted', 'working', 'ready'] as const).map((k, i) => {
                  const label = ['Принял', 'В работе', 'Готов'][i]
                  const rank = { accepted: 0, working: 1, ready: 2 }
                  const cur = rank[ph as 'accepted' | 'working' | 'ready'] ?? -1
                  const on = cur >= i
                  const action = k === 'accepted' ? 'produceAccept' : k === 'working' ? 'produceStart' : 'produceReady'
                  return <button key={k} onClick={() => cur !== i && act(o.id, action, `✓ ${label}`)} style={{ flex: 1, padding: '8px 4px', borderRadius: 7, border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: on ? PRIMARY : '#f1efec', color: on ? '#fff' : '#5f5952' }}>{label}</button>
                })}
              </div>
              {/* Единый скролл: касса + заказчик + позиции (иначе редактор позиции не влезает) */}
              <div style={{ overflowY: 'auto', flex: 1 }}>
              {/* Ф-C: касса (нал/каспи/долг/сдача) + проект */}
              <div style={{ padding: '10px 16px', borderBottom: '1px solid #f1efec', display: 'flex', flexDirection: 'column', gap: 9 }}>
                {isSold ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: '#2e8a5e' }}>💵 Продано · {fmtMoney(total)} ₸</span>
                    <span style={{ fontSize: 12, color: '#5f5952' }}>{o.payment || ''}{Number(o.paidCash) > 0 ? ` · нал ${fmtMoney(Number(o.paidCash))}` : ''}{Number(o.paidKaspi) > 0 ? ` · каспи ${fmtMoney(Number(o.paidKaspi))}` : ''}</span>
                    <button onClick={() => doUnpay(o.id)} style={{ marginLeft: 'auto', border: '1.5px solid #e6c9b8', background: '#fff', color: '#c0532a', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Отменить продажу</button>
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                      <span style={{ fontSize: 11, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em' }}>КАССА</span>
                      <span style={{ fontSize: 13, color: '#5f5952' }}>сумма <b style={{ color: '#26231f' }}>{fmtMoney(total)}</b> ₸</span>
                      {overpayN > 0
                        ? <span style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 700, color: '#2a5aaa' }}>сдача {fmtMoney(overpayN)}</span>
                        : <span style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 700, color: debtN > 0 ? '#8a6f00' : '#2e8a5e' }}>{debtN > 0 ? `к оплате ${fmtMoney(debtN)}` : 'оплачено'}</span>}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>Наличка<input value={pay.cash} inputMode="decimal" onFocus={e => { const el = e.currentTarget; if (!(Number((pay.cash || '').replace(',', '.')) > 0) && debtN > 0) setPay(p => ({ ...p, cash: String(Math.round(debtN)) })); setTimeout(() => el.select(), 0) }} onChange={e => setPay(p => ({ ...p, cash: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ width: '100%', padding: '8px 8px', borderRadius: 8, border: '1.5px solid #e6e2dc', fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit', boxSizing: 'border-box', marginTop: 3 }} /></label>
                      <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>Каспи<span style={{ color: '#b8b1a6' }}> (GOLD)</span><input value={pay.kaspi} inputMode="decimal" onFocus={e => { const el = e.currentTarget; if (!(Number((pay.kaspi || '').replace(',', '.')) > 0) && debtN > 0) setPay(p => ({ ...p, kaspi: String(Math.round(debtN)) })); setTimeout(() => el.select(), 0) }} onChange={e => setPay(p => ({ ...p, kaspi: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ width: '100%', padding: '8px 8px', borderRadius: 8, border: '1.5px solid #e6e2dc', fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit', boxSizing: 'border-box', marginTop: 3 }} /></label>
                      <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>QR<span style={{ color: '#b8b1a6' }}> (банк)</span><input value={pay.qr} inputMode="decimal" onFocus={e => { const el = e.currentTarget; if (!(Number((pay.qr || '').replace(',', '.')) > 0) && debtN > 0) setPay(p => ({ ...p, qr: String(Math.round(debtN)) })); setTimeout(() => el.select(), 0) }} onChange={e => setPay(p => ({ ...p, qr: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ width: '100%', padding: '8px 8px', borderRadius: 8, border: '1.5px solid #e6e2dc', fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit', boxSizing: 'border-box', marginTop: 3 }} /></label>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, color: '#5f5952' }}>Сдача</span>
                      <input value={pay.change} inputMode="decimal" onChange={e => setPay(p => ({ ...p, change: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ width: 80, padding: '6px 8px', borderRadius: 7, border: '1.5px solid #e6e2dc', fontSize: 13, textAlign: 'right', fontFamily: 'inherit' }} />
                      <span style={{ fontSize: 12, color: '#5f5952' }}>с</span>
                      {(['cash', 'kaspi'] as const).map(cf => { const on = pay.changeFrom === cf; return <button key={cf} onClick={() => setPay(p => ({ ...p, changeFrom: on ? '' : cf }))} style={{ padding: '5px 10px', borderRadius: 7, border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: on ? PRIMARY : '#f1efec', color: on ? '#fff' : '#5f5952' }}>{cf === 'cash' ? 'нал' : 'каспи'}</button> })}
                      {(() => { const sd = Math.max(0, (cashN + kaspiN + qrN) - total); return sd > 0 && Math.abs(sd - changeN) > 0.5 ? <button onClick={() => setPay(p => ({ ...p, change: String(Math.round(sd)), changeFrom: p.changeFrom || 'cash' }))} style={{ marginLeft: 'auto', padding: '5px 10px', borderRadius: 7, border: '1.5px solid #a9c3ea', background: '#eef3fb', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', color: '#2a5aaa' }}>↩ выдать сдачу {fmtMoney(sd)}</button> : null })()}
                    </div>
                    {/* Долг: у Нипы (своя дебиторка, свои клиенты) или уходит в головной */}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button onClick={() => payDebtLocal(o.id)} title="Долг остаётся дебиторкой Нипы (учёт в её кабинете)" style={{ flex: 1, border: '1.5px solid #cdbfe6', background: '#f7f3fc', color: '#7a3aaa', borderRadius: 9, padding: '11px 8px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>🏪 Долг Нипе</button>
                      <button onClick={() => payDebt(o.id)} title="Долг уходит в головной (цепочка)" style={{ flex: 1, border: '1.5px solid #e6c9b8', background: '#fff8f5', color: '#c0532a', borderRadius: 9, padding: '11px 8px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>🏢 Долг к головному</button>
                    </div>
                    <button onClick={() => doPay(o.id)} style={{ width: '100%', border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 9, padding: '12px 8px', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>💵 Оплатить{debtN > 0 ? ` (остаток ${fmtMoney(debtN)} — долг Нипе)` : ''}</button>
                    <div style={{ fontSize: 11.5, color: '#8a6f00', marginTop: 2 }}>Сначала продайте (чек), потом отправка логисту. Остаток по «Оплатить» — дебиторка Нипы.</div>
                  </>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} title="Проект заказчика — для акта сверки по проектам">
                  <span style={{ fontSize: 11, fontWeight: 800, color: '#7a3aaa', letterSpacing: '.04em', width: 54, flexShrink: 0 }}>🏷 ＋</span>
                  <select value={o.specProjectId || ''} onChange={e => attachProject(o.id, e.target.value)} style={{ flex: 1, padding: '7px 8px', borderRadius: 8, border: '1.5px solid #e6ddf3', fontSize: 13, fontFamily: 'inherit', background: '#fff' }}>
                    <option value="">{o.contactId ? '— добавить в проект заказчика —' : '— сначала укажите заказчика —'}</option>
                    {clientProjs.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
              </div>
              <div style={{ padding: '10px 16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em', flexShrink: 0 }}>ЗАКАЗЧИК</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <ContragentPicker contragents={cags} value={o.contactId || ''} onPick={(c: any) => attachCustomer(o.id, c.id)} placeholder="— выберите заказчика —" />
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em' }}>ПОЗИЦИИ · {pos.length}</span>
                  <button onClick={() => setAddCatalogFor(o.id)} title="Добавить позицию (вдруг забыли)" style={{ border: '1.5px solid #e6c9b8', background: '#fff8f5', color: '#c0532a', borderRadius: 7, padding: '4px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>📖 ＋ Добавить</button>
                  {leg1.length > 0 && <button onClick={() => setSel(selIds.length === leg1.length ? {} : Object.fromEntries(leg1.map((p: any) => [p.id, true])))} style={{ marginLeft: 'auto', border: 'none', background: 'none', color: PRIMARY, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>{selIds.length === leg1.length ? 'Снять всё' : 'Выбрать всё'}</button>}
                </div>
                {pos.length === 0 ? <div style={{ color: '#837c72', fontSize: 14, padding: 8 }}>Нет позиций</div>
                  : pos.map((p: any) => {
                    const isSent = Number(p.leg) !== 1
                    const on = !!sel[p.id]
                    const editing = editPos === p.id
                    return (
                      <div key={p.id} style={{ borderBottom: '1px solid #f6f3f0' }}>
                      <div onClick={() => !isSent && !editing && setSel(s => ({ ...s, [p.id]: !s[p.id] }))} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 0', cursor: isSent || editing ? 'default' : 'pointer' }}>
                        {!isSent && <span style={{ width: 20, height: 20, borderRadius: 6, flexShrink: 0, border: on ? 'none' : '1.5px solid #d8d3cc', background: on ? PRIMARY : '#fff', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 800 }}>{on ? '✓' : ''}</span>}
                        <RalDot code={extractRal(p.name1c || p.oral)} size={14} />
                        <span style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 1.3, overflowWrap: 'anywhere', color: isSent ? '#9a938a' : '#26231f' }}>{p.name1c || p.oral}</span>
                        {p.widthCm != null && <span style={{ fontSize: 11, color: '#7a3aaa', fontWeight: 700, background: '#f3eeff', padding: '1px 7px', borderRadius: 20, flexShrink: 0 }}>{Number(p.widthCm)} см</span>}
                        <span style={{ fontSize: 13, color: '#5f5952', fontWeight: 600, flexShrink: 0 }}>{Number(p.qty)} {p.unit}</span>
                        {isSent ? <span style={{ fontSize: 12, color: '#2a5aaa', fontWeight: 700, flexShrink: 0 }}>🚚 у логиста</span>
                          : <button onClick={e => { e.stopPropagation(); editing ? setEditPos(null) : startEditPos(p) }} title="Изменить цвет / см / кол-во / цену" style={{ flexShrink: 0, border: 'none', background: editing ? PRIMARY : '#f1efec', color: editing ? '#fff' : '#7a3aaa', borderRadius: 7, width: 28, height: 28, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>✎</button>}
                      </div>
                      {editing && !isSent && (
                        <div onClick={e => e.stopPropagation()} style={{ padding: '4px 0 12px', display: 'flex', flexDirection: 'column', gap: 9 }}>
                          <div style={{ fontSize: 11, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em' }}>ЦВЕТ</div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {ralOrdered(evAll).map(c => { const sc = ev.color === c.code; return (
                              <button key={c.code} onClick={() => setEv(v => ({ ...v, color: c.code }))} title={c.name} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, border: 'none', background: 'none', cursor: 'pointer', padding: 0, fontFamily: 'inherit', width: 38 }}>
                                <span style={{ boxShadow: sc ? `0 0 0 2.5px ${PRIMARY}` : '0 0 0 1px #e0dbd4', borderRadius: '50%' }}><RalDot code={c.code} size={22} /></span>
                                <span style={{ fontSize: 9.5, fontWeight: sc ? 800 : 500, color: sc ? PRIMARY : '#6b645b' }}>{c.code === 'decor' ? 'дерево' : c.code}</span>
                              </button>) })}
                            <button onClick={() => setEvAll(v => !v)} style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 11, color: PRIMARY, fontWeight: 700, width: 38 }}>{evAll ? '−' : '👁 все'}</button>
                          </div>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                            <label style={{ fontSize: 11, color: '#5f5952' }}>См (длина)<input value={ev.cm} inputMode="decimal" onChange={e => setEv(v => ({ ...v, cm: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="—" style={{ display: 'block', marginTop: 3, width: 70, padding: '8px', borderRadius: 8, border: '1.5px solid #e6e2dc', fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit' }} /></label>
                            <label style={{ fontSize: 11, color: '#5f5952' }}>Кол-во<input value={ev.qty} inputMode="decimal" onChange={e => setEv(v => ({ ...v, qty: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ display: 'block', marginTop: 3, width: 64, padding: '8px', borderRadius: 8, border: '1.5px solid #e6e2dc', fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit' }} /></label>
                            <label style={{ fontSize: 11, color: '#5f5952' }}>{isIzdelie(p.name1c || p.oral) ? 'Цена/см' : 'Цена'}<input value={ev.price} inputMode="decimal" onChange={e => setEv(v => ({ ...v, price: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" title={isIzdelie(p.name1c || p.oral) ? 'цена за см (сумма = см × кол-во × цена)' : 'цена за штуку'} style={{ display: 'block', marginTop: 3, width: 74, padding: '8px', borderRadius: 8, border: `1.5px solid ${!ev.price ? '#e6a6a6' : '#e6e2dc'}`, fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit' }} /></label>
                          </div>
                          <button onClick={() => saveEditPos(o.id, p)} style={{ width: '100%', border: 'none', background: PRIMARY, color: '#fff', borderRadius: 8, padding: '10px', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit' }}>✓ Сохранить</button>
                          <button onClick={() => removePos(o.id, p.id)} style={{ alignSelf: 'flex-start', border: '1.5px solid #e6c9b8', background: '#fff', color: '#c0532a', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>🗑 Удалить позицию</button>
                        </div>
                      )}
                      </div>
                    )
                  })}
                {leg1.length === 0 && sent.length > 0 && <div style={{ marginTop: 10, fontSize: 13, color: '#2e8a5e', fontWeight: 600 }}>✓ Все позиции отправлены логисту</div>}
              </div>
              </div>
              {leg1.length > 0 && (
                <div style={{ padding: '12px 16px', borderTop: '1px solid #f1efec', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {selIds.length > 0 && selIds.length < pos.length && (
                    <button onClick={() => doSplit(o.id, selIds)} style={{ width: '100%', border: '1.5px solid #d8c4ec', background: '#f3eeff', color: '#7a3aaa', borderRadius: 9, padding: '10px', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, fontFamily: 'inherit' }}>➕ Вынести в новую карточку ({selIds.length})</button>
                  )}
                  {/* Отправка логисту — ТОЛЬКО для «Долг к головному» (карточка идёт к головному).
                      Внутренняя продажа (касса) и долг Нипы логисту не отправляются. */}
                  {toHead(o)
                    ? (() => { const partial = selIds.length > 0 && selIds.length < leg1.length; const ids = partial ? selIds : undefined; return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <button onClick={() => sendCard(o.id, ids)} style={{ width: '100%', border: 'none', background: PRIMARY, color: '#fff', borderRadius: 9, padding: '11px', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>{partial ? `🚚 Отправить головному: выбранные (${selIds.length}) →` : `🚚 Отправить головному (${leg1.length}) →`}</button>
                        {canHq(o) && <button onClick={() => sendHq(o.id)} title="Без логиста: сразу проводятся расходная Нипы, приходная головного и расходная головного заказчику" style={{ width: '100%', border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 9, padding: '11px', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>🏢 Отправить к Адал Строй 2 →</button>}
                        <button onClick={() => sendCard(o.id, ids, true)} title="Покупатель забрал сам — уходит в отчёт логиста со статусом «Забрано (Самовывоз)»" style={{ width: '100%', border: '1.5px solid #2a5aaa55', background: '#eef3fb', color: '#2a5aaa', borderRadius: 9, padding: '11px', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>🙋 Забрано (самовывоз){partial ? ` — ${selIds.length}` : ''}</button>
                      </div>
                    ) })()
                    : !isSold
                      ? <button disabled title="Сначала проведите продажу" style={{ width: '100%', border: 'none', background: '#e6e2dc', color: '#8a857c', borderRadius: 9, padding: '11px', cursor: 'not-allowed', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>🔒 Сначала продажа (касса / долг)</button>
                      : <div style={{ width: '100%', textAlign: 'center', background: '#f2fbf5', color: '#2e8a5e', borderRadius: 9, padding: '11px', fontSize: 13.5, fontWeight: 700 }}>✓ Внутренняя продажа — логисту не отправляется</div>}
                </div>
              )}
            </div>
          </div>
        )
      })()}

      <div className="bp-hdr" style={{ background: '#211f1c', position: 'sticky', top: 0, zIndex: 100 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/icon-192.png" alt="U2B" style={{ width: 42, height: 42, borderRadius: 10, display: 'block' }} />
          <div><div style={{ color: '#fff', fontWeight: 700, fontSize: 14 }}>U2B · Филиал <span style={{ color: '#5a544c', fontSize: 10, fontWeight: 500 }}>v{process.env.NEXT_PUBLIC_BUILD_SHA}</span></div><div style={{ color: '#8c857a', fontSize: 12 }}>{user.name}</div></div>
        </div>
        <div className="bp-hdr-date"><DateFilter dark period={period} day={day} onChange={(p, d) => { setPeriod(p); setDay(d) }} /></div>
        {/* 🗓 Рабочая дата: все операции (касса/оплата, производство, смена) проводятся этим днём.
            Дефолт — сегодня; при другой дате — оранжевая подсветка «задним числом dd.mm». */}
        <div title="Рабочая дата: продажи и производство лягут на этот день (на случай «забыли провести»)" style={{ display: 'flex', alignItems: 'center', gap: 6, background: backdated ? '#5a2c18' : '#2e2b27', border: `1.5px solid ${backdated ? '#d4613a' : '#3a3630'}`, borderRadius: 9, padding: '4px 8px' }}>
          <span style={{ fontSize: 14 }}>🗓</span>
          <input type="date" value={workDate} onChange={e => setWorkDate(e.target.value || todayYMD())} style={{ background: 'transparent', border: 'none', color: '#fff', fontSize: 13, fontFamily: 'inherit', outline: 'none', colorScheme: 'dark' }} />
          {backdated
            ? <button onClick={() => setWorkDate(todayYMD())} title="Вернуть на сегодня" style={{ fontSize: 10.5, fontWeight: 800, color: '#ffd9c7', background: '#d4613a', border: 'none', borderRadius: 20, padding: '2px 7px', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>задн. {ddmm(workDate)} ✕</button>
            : <span style={{ fontSize: 10.5, fontWeight: 700, color: '#8c857a', whiteSpace: 'nowrap' }}>сегодня</span>}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><ChatWidget placement="inline" myId={user.id} orgId={user.orgId} /><button onClick={load} style={{ background: 'none', border: 'none', color: '#8c857a', fontSize: 18, cursor: 'pointer', padding: 4 }}>⟳</button><button onClick={async () => { await logout(); location.href = '/login' }} style={{ background: 'none', border: '1px solid #444', color: '#ccc', fontSize: 13, padding: '4px 10px', borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit' }}>Выйти</button></div>
      </div>

      <div className="bp-main">
        {loading && orders.length === 0 && <div style={{ textAlign: 'center', padding: 40, color: '#5f5952' }}>Загрузка...</div>}
        {tab === 'production' && <div>
          <div style={{ background: '#f3eeff', color: '#7a3aaa', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 13, fontWeight: 600 }}>📋 Входящие заказы на производство. «✓ Принял» → карточка на столе мастера (вкладка 🛠️ Производство).</div>
          {prodQueue.length === 0 ? <div style={{ background: '#fff', borderRadius: 14, padding: 40, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc' }}><div style={{ fontSize: 32, marginBottom: 10 }}>📋</div><div style={{ fontWeight: 600, marginBottom: 6 }}>Нет заказов на производство</div></div> : prodQueue.map(o => <OrderCard key={o.id} o={o} showActions={true} prodFlow={isProd(o) || isZK(o)} />)}
        </div>}
        {tab === 'spec' && <div>
          <div style={{ background: '#e8f1ff', color: '#2a5aaa', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 13, fontWeight: 600 }}>🧰 Проект = мастер-список (не карточка). Из него по частям «➕ Создать карточку»: серым — базовое кол-во/остаток, в пустое поле впиши сколько нужно.</div>
          <button onClick={() => setShowSpecBuilder(v => !v)} style={{ marginBottom: 12, padding: '9px 16px', borderRadius: 8, border: showSpecBuilder ? '1.5px solid #e6e2dc' : 'none', background: showSpecBuilder ? '#fff' : PRIMARY, color: showSpecBuilder ? '#5f5952' : '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>{showSpecBuilder ? '× Отмена' : '＋ Новый проект'}</button>
          {showSpecBuilder && <SpecProjectWorkbench products={products} contragents={cags} showMsg={showMsg} onDone={() => { setShowSpecBuilder(false); loadSpec() }} />}
          {specProjects.length === 0 && !showSpecBuilder ? <div style={{ background: '#fff', borderRadius: 14, padding: 40, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc' }}><div style={{ fontSize: 32, marginBottom: 10 }}>🧰</div><div style={{ fontWeight: 600, marginBottom: 6 }}>Проектов нет</div><div style={{ fontSize: 13, color: '#5f5952' }}>Создай проект — набери что нужно, потом вытаскивай карточками.</div></div>
            : specProjects.map((sp: any) => {
              const done = sp.items.every((i: any) => Number(i.remaining) <= 0)
              const carving = carveFor === sp.id
              return (
                <div key={sp.id} style={{ background: '#fff', borderRadius: 14, marginBottom: 10, boxShadow: carving ? '0 0 0 2px #b8cdea' : '0 0 0 1.5px #e6e2dc', padding: '14px 16px', opacity: done && !carving ? .6 : 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700, fontSize: 15 }}>{sp.name}</span>
                    <span style={{ fontSize: 12, color: '#5f5952', marginLeft: 'auto' }}>вынесено {sp.totalDrawn} / {sp.totalQty}</span>
                  </div>
                  {sp.items.map((it: any) => {
                    const rem = Number(it.remaining)
                    const q = specQ[it.id] ?? ''
                    return (
                      <div key={it.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: '1px solid #f6f3f0' }}>
                        <RalDot code={extractRal(it.name)} size={14} />
                        <span style={{ flex: 1, minWidth: 0, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: rem <= 0 ? '#9a938a' : '#26231f', textDecoration: rem <= 0 ? 'line-through' : 'none' }}>{it.name}</span>
                        {it.widthCm != null && <span style={{ fontSize: 11, color: '#7a3aaa', fontWeight: 700, background: '#f3eeff', padding: '1px 7px', borderRadius: 20, flexShrink: 0 }}>{Number(it.widthCm)} см</span>}
                        {/* серым — базовое кол-во / остаток (только показ) */}
                        <span style={{ fontSize: 12, color: '#9a938a', fontWeight: 600, flexShrink: 0, minWidth: 78, textAlign: 'right' }}>ост. {rem} / {Number(it.qty)}</span>
                        {/* пустое поле для ввода нужного кол-ва — только в режиме создания карточки */}
                        {carving && rem > 0 && <input value={q} inputMode="decimal" placeholder="сколько" onChange={e => setSpecQ(p => ({ ...p, [it.id]: e.target.value.replace(/[^0-9.,]/g, '') }))} style={{ width: 68, padding: '6px 8px', borderRadius: 6, border: `1.5px solid ${Number(q) > rem ? '#e0a0a0' : '#b8cdea'}`, fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit', flexShrink: 0 }} />}
                        {carving && rem <= 0 && <span style={{ fontSize: 12, color: '#2e8a5e', fontWeight: 700, flexShrink: 0 }}>✓</span>}
                      </div>
                    )
                  })}
                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    {carving ? <>
                      <button onClick={() => doCarveCard(sp.id)} style={{ flex: 1, border: 'none', background: PRIMARY, color: '#fff', borderRadius: 9, padding: '10px', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>✓ Создать карточку</button>
                      <button onClick={() => doCarveLogist(sp.id)} title="Сразу логисту (минуя производство)" style={{ border: '1.5px solid #b8cdea', background: '#e8f1ff', color: '#2a5aaa', borderRadius: 9, padding: '10px 12px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>🚚 Логисту</button>
                      <button onClick={() => { setCarveFor(null); setSpecQ({}) }} style={{ border: '1.5px solid #e6e2dc', background: '#fff', color: '#5f5952', borderRadius: 9, padding: '10px 12px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>✕</button>
                    </> : <button disabled={done} onClick={() => { setCarveFor(sp.id); setSpecQ({}) }} style={{ width: '100%', border: 'none', background: done ? '#e6e2dc' : '#7a3aaa', color: '#fff', borderRadius: 9, padding: '10px', cursor: done ? 'not-allowed' : 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>{done ? '✓ Проект выполнен' : '➕ Создать карточку'}</button>}
                  </div>
                </div>
              )
            })}
        </div>}
        {tab === 'sheets' && <div>
          <div style={{ background: '#e8f5ee', color: '#2e8a5e', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 13, fontWeight: 600 }}>📄 Индикатор целых листов. Взял лист — тапни цвет, впиши сколько взял, счётчик обновится (видно на главном дашборде).</div>
          <a href={user.slug ? `/listy/${user.slug}` : '/listy'} target="_blank" rel="noreferrer" style={{ display: 'inline-block', marginBottom: 12, padding: '9px 16px', borderRadius: 8, background: '#111312', color: '#E75B12', textDecoration: 'none', fontSize: 14, fontWeight: 700 }}>🖥 Открыть кабинет листов (по ссылке) →</a>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
            {ralOrdered(false).map((c: any) => {
              const cnt = sheetQtyOf(c.code); const on = takeColor === c.code
              return (
                <button key={c.code} type="button" onClick={() => { setTakeColor(on ? '' : c.code); setTakeQty('') }}
                  style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '12px 6px 10px', borderRadius: 14, cursor: 'pointer', fontFamily: 'inherit', background: '#fff', border: on ? `2.5px solid ${PRIMARY}` : '1.5px solid #e6e2dc', boxShadow: on ? '0 4px 14px rgba(212,97,58,.25)' : '0 1px 4px rgba(0,0,0,.06)' }}>
                  <span style={{ fontSize: 26, fontWeight: 800, color: cnt > 0 ? '#26231f' : '#c9c3ba', lineHeight: 1 }}>{cnt}</span>
                  <span style={{ width: 30, height: 30, borderRadius: '50%', background: c.bg || c.hex, boxShadow: 'inset 0 0 0 1.5px rgba(0,0,0,.14)' }} />
                  <span style={{ fontSize: 12, fontWeight: 700, color: on ? PRIMARY : '#5f5952' }}>{c.code === 'decor' ? 'дерево' : c.code}</span>
                </button>
              )
            })}
          </div>
          {takeColor && (
            <div style={{ marginTop: 14, background: '#fff', borderRadius: 14, boxShadow: '0 0 0 1.5px #e6e2dc', padding: '14px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 14 }}>
                <RalDot code={takeColor} size={16} /><b>{takeColor === 'decor' ? 'дерево' : takeColor}</b>
                <span style={{ color: '#5f5952' }}>· в наличии {sheetQtyOf(takeColor)} листов</span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input autoFocus value={takeQty} inputMode="numeric" onChange={e => setTakeQty(e.target.value.replace(/\D/g, ''))} onKeyDown={e => e.key === 'Enter' && takeLeaf()} placeholder="сколько взял"
                  style={{ flex: 1, padding: '12px 14px', borderRadius: 10, border: '1.5px solid #e6e2dc', fontSize: 18, fontWeight: 700, textAlign: 'center', fontFamily: 'inherit', outline: 'none' }} />
                <button onClick={takeLeaf} disabled={!(Number(takeQty) > 0)} style={{ padding: '12px 20px', borderRadius: 10, border: 'none', background: Number(takeQty) > 0 ? PRIMARY : '#e6e2dc', color: '#fff', cursor: Number(takeQty) > 0 ? 'pointer' : 'not-allowed', fontWeight: 700, fontSize: 15, fontFamily: 'inherit' }}>✓ Записать</button>
              </div>
            </div>
          )}
        </div>}
        {tab === 'produce' && <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <button onClick={() => { setShowDirect(v => !v); setShowStock(false) }} style={{ padding: '9px 16px', borderRadius: 8, border: showDirect ? '1.5px solid #e6e2dc' : 'none', background: showDirect ? '#fff' : PRIMARY, color: showDirect ? '#5f5952' : '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>{showDirect ? '× Отмена' : '＋ Прямой заказ на производство'}</button>
            <button onClick={() => { setShowStock(v => !v); setShowDirect(false) }} title="Выпустить комплектующие/изделия на склад Нипы (без покупателя и оплаты)" style={{ padding: '9px 16px', borderRadius: 8, border: showStock ? '1.5px solid #e6e2dc' : '1.5px solid #2e8a5e', background: showStock ? '#fff' : '#e8f5ee', color: showStock ? '#5f5952' : '#2e8a5e', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>{showStock ? '× Отмена' : '📦 Создать запасы на склад'}</button>
            <button onClick={() => setFrOpen(true)} title="Клиент вернул товар: найти товар поиском, указать количество и счёт" style={{ padding: '9px 16px', borderRadius: 8, border: '1.5px solid #c0532a', background: '#fff', color: '#c0532a', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>↩ Возврат без чека</button>
          </div>
          {editOrder && <ProductionWorkbench key={editOrder.id} order={editOrder} editOnly uid={user.id} hqOrgId={hqId} contragents={cags} products={products} specProjects={specProjects} onCancel={() => setEditOrder(null)} onDone={() => { setEditOrder(null); load(); loadSpec() }} showMsg={showMsg} />}
          {showDirect && <ProductionWorkbench order={null} uid={user.id} hqOrgId={hqId} workDate={wd()} contragents={cags} products={products} specProjects={specProjects} onDone={() => { setShowDirect(false); load(); loadSpec() }} showMsg={showMsg} />}
          {showStock && <ProductionWorkbench order={null} uid={user.id} workDate={wd()} contragents={cags} products={products} specProjects={specProjects} stockMode onDone={() => { setShowStock(false); load() }} showMsg={showMsg} />}
          {inWork.length === 0 && sold.length === 0 && !showDirect && !showStock && <div style={{ background: '#fff', borderRadius: 14, padding: 40, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc' }}><div style={{ fontSize: 32, marginBottom: 10 }}>🔧</div><div style={{ fontWeight: 600, marginBottom: 6 }}>Нет заказов в работе</div><div style={{ fontSize: 13, color: '#5f5952' }}>Прими заказ во вкладке «Заказы на производство» или создай прямой.</div></div>}

          {([
            { key: 'accepted', title: '📥 ПРИНЯЛ', color: '#7a3aaa', items: accepted, next: { action: 'produceStart', label: '▶ В работу' } },
            { key: 'working', title: '🔧 В РАБОТЕ', color: '#c0532a', items: working, next: { action: 'produceReady', label: '✓ Готов к доставке' } },
            { key: 'ready', title: '✅ ГОТОВ К ДОСТАВКЕ', color: '#2e8a5e', items: ready, next: null as null | { action: string; label: string } },
            { key: 'headDebt', title: '🏢 ДОЛГ ГОЛОВНОМУ', color: '#c0532a', items: headDebt, next: null as null | { action: string; label: string } },
          ] as const).map(g => g.items.length === 0 ? null : (
            <div key={g.key} style={{ marginTop: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: g.color, letterSpacing: '.04em', marginBottom: 8 }}>{g.title} · {g.items.length}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))', gap: 10, alignItems: 'start', gridAutoFlow: 'row dense' }}>
              {g.items.map(o => {
                const leg1 = (o.positions || []).filter((p: any) => Number(p.leg) === 1)
                const total = (o.positions || []).length
                const sum = (o.positions || []).reduce((s: number, p: any) => s + lineAmount({ name: p.name1c || p.oral, qty: p.qty, price: p.price, widthCm: p.widthCm }), 0)
                // Оплата НЕ выкидывает карточку из «В работе». Цвет по оплате:
                //  жёлт = ещё не оплачена (касса ждёт) · зелён = оплачено · оранж = долг.
                const paidSum = Number(o.paidCash || 0) + Number(o.paidKaspi || 0) + Number(o.paidQr || 0)
                const isPaid = !!o.linkedDocId
                const debtLeft = Math.max(0, Math.round(sum - paidSum))
                const accent = !isPaid ? '#eab308' : (debtLeft > 0 ? '#e0894a' : '#2e8a5e')
                const bg = !isPaid ? '#fffdf5' : (debtLeft > 0 ? '#fff8f2' : '#f2fbf5')
                return (
                  <div key={o.id} style={{ position: 'relative', background: bg, borderRadius: 12, boxShadow: `0 0 0 1.5px ${accent}`, padding: '11px 13px', marginBottom: 8 }}>
                    <button onClick={() => cancelCard(o.id)} title="Отменить / удалить карточку" aria-label="Удалить карточку" style={{ position: 'absolute', top: 7, right: 7, border: '1.5px solid #e8a8a0', background: '#fff0ee', color: '#c1121c', borderRadius: 9, width: 34, height: 34, padding: 0, cursor: 'pointer', fontSize: 17, fontFamily: 'inherit', lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>🗑</button>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingRight: 40 }}>
                      <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 14, color: g.color }}>{fmtCode(o.id)}</span>
                      <StatusBadge status={o.status} />
                      {!isPaid
                        ? <span style={{ fontSize: 11.5, background: '#fef3c7', color: '#92700a', padding: '2px 9px', borderRadius: 20, fontWeight: 800 }} title="Не оплачено — касса ждёт оплату">💰 к оплате</span>
                        : debtLeft > 0
                          ? <span style={{ fontSize: 11.5, background: '#fde3d0', color: '#c0532a', padding: '2px 9px', borderRadius: 20, fontWeight: 800 }} title="Оплачено частично — остаток в долг">🟠 долг {debtLeft.toLocaleString('ru-RU')} ₸</span>
                          : <span style={{ fontSize: 11.5, background: '#e8f5ee', color: '#2e8a5e', padding: '2px 9px', borderRadius: 20, fontWeight: 800 }} title="Оплачено полностью">✓ оплачено</span>}
                      <NoteTag o={o} />
                      <span style={{ fontSize: 12, color: '#5f5952', marginLeft: 'auto' }}>{doneLabel(o)}</span>
                      <CopyBtn o={o} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 8 }}>
                      <span style={{ fontSize: 16, fontWeight: 700, color: '#26231f', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>👤 {custName(o) || o.toName || 'Без клиента'}</span>
                      <span style={{ fontSize: 13, color: '#5f5952', whiteSpace: 'nowrap' }}>{total} поз.</span>
                      <b style={{ marginLeft: 'auto', fontSize: 16, color: g.color, whiteSpace: 'nowrap' }}>{Math.round(sum).toLocaleString('ru-RU')} ₸</b>
                    </div>
                    <div className="bp-actions bp-pair" style={{ display: 'flex', gap: 8, marginTop: 9 }}>
                      <button onClick={() => setDrawerId(o.id)} title="Открыть карточку: касса/оплата (нал·каспи·QR·долг) + позиции" style={{ border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 8, padding: '7px 13px', cursor: 'pointer', fontSize: 13, fontWeight: 800, fontFamily: 'inherit' }}>💳 Открыть карточку</button>
                      {g.next && <button onClick={() => act(o.id, g.next!.action, `✓ ${g.next!.label.replace(/^[▶✓]\s*/, '')}`)} style={{ marginLeft: 'auto', border: `1.5px solid ${g.color}55`, background: `${g.color}14`, color: g.color, borderRadius: 8, padding: '7px 13px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>{g.next.label}</button>}
                      {/* «Отправить» логисту — ТОЛЬКО если карточка идёт к головному (Долг к головному).
                          Внутренняя продажа (оплачено касса) и долг самой Нипы логисту не отправляются. */}
                      {toHead(o) && (isProd(o)
                        ? <>
                            {canHq(o) && <button onClick={() => sendHq(o.id)} title="Без логиста: цепочка накладных проводится сразу" style={{ border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 8, padding: '7px 13px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>🏢 К Адал Строй 2</button>}
                            <button onClick={() => sendCard(o.id)} style={{ border: 'none', background: PRIMARY, color: '#fff', borderRadius: 8, padding: '7px 13px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>🚚 Логисту</button>
                          </>
                        : <span title="Все позиции уже переданы логисту" style={{ alignSelf: 'center', fontSize: 12.5, fontWeight: 700, color: '#2e8a5e', background: '#e8f5ee', borderRadius: 8, padding: '7px 11px' }}>✓ У логиста</span>)}
                    </div>
                    <div className="bp-actions" style={{ display: 'flex', gap: 8, marginTop: 7 }}>
                      <button onClick={() => { setEditOrder(o); setShowDirect(false); setShowStock(false); window.scrollTo({ top: 0, behavior: 'smooth' }) }} title="Открыть карточку в моделе: поменять позиции, кол-во, цены, заказчика" style={{ border: '1.5px solid #d8c4ec', background: '#f7f3fc', color: '#7a3aaa', borderRadius: 8, padding: '6px 11px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>✎ Изменить</button>
                    </div>
                  </div>
                )
              })}
              </div>
            </div>
          ))}

          {/* 💵 КАССА НИПЫ — внутренняя продажа (логисту не отправляется). Два подраздела: Оплатили / Забрано (в долг). */}
          {([
            { key: 'paid', title: '💵 КАССА НИПЫ · ОПЛАТИЛИ', color: '#2e8a5e', ring: '#cfeadd', bg: '#fff', items: kassaPaid },
            { key: 'taken', title: '🟠 КАССА НИПЫ · ЗАБРАНО (В ДОЛГ)', color: '#c0532a', ring: '#e0894a', bg: '#fff8f2', items: kassaTaken },
            { key: 'sent', title: '🏢 ОТПРАВЛЕНО (АДАЛ СТРОЙ 2 / ЛОГИСТ)', color: '#2f6fed', ring: '#cfe0ff', bg: '#f6f9ff', items: sentOut },
          ] as const).map(sec => sec.items.length === 0 ? null : (
            <div key={sec.key} style={{ marginTop: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: sec.color, letterSpacing: '.04em', marginBottom: 8 }}>{sec.title} · {sec.items.length}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))', gap: 10, alignItems: 'start', gridAutoFlow: 'row dense' }}>
              {sec.items.map(o => {
                const total = cardSum(o)
                const debtLeft = cardDebt(o)
                return (
                  <div key={o.id} style={{ background: sec.bg, borderRadius: 12, boxShadow: `0 0 0 1.5px ${sec.ring}`, padding: '11px 13px', marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 14, color: sec.color }}>{fmtCode(o.id)}</span>
                      {o.payment && <span style={{ fontSize: 11, background: '#e8f5ee', color: '#2e8a5e', padding: '2px 8px', borderRadius: 20, fontWeight: 700 }}>{o.payment}</span>}
                      {debtLeft > 0 && <span style={{ fontSize: 11.5, background: '#fde3d0', color: '#c0532a', padding: '2px 9px', borderRadius: 20, fontWeight: 800 }} title="Забрано в долг — не погашено">🟠 долг {debtLeft.toLocaleString('ru-RU')} ₸</span>}
                      <NoteTag o={o} />
                      <span style={{ fontSize: 12, color: '#5f5952', marginLeft: 'auto' }}>{doneLabel(o)}</span>
                      <CopyBtn o={o} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 8 }}>
                      <span style={{ fontSize: 16, fontWeight: 700, color: '#26231f', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>👤 {custName(o) || o.toName || 'Без клиента'}</span>
                      <span style={{ fontSize: 13, color: '#5f5952', whiteSpace: 'nowrap' }}>{(o.positions || []).length} поз.</span>
                      <b style={{ marginLeft: 'auto', fontSize: 16, color: sec.color, whiteSpace: 'nowrap' }}>{Math.round(total).toLocaleString('ru-RU')} ₸</b>
                    </div>
                    <div className="bp-actions" style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
                      <span style={{ fontSize: 12, color: '#5f5952' }}>{Number(o.paidCash) > 0 ? `нал ${Math.round(Number(o.paidCash)).toLocaleString('ru-RU')}` : ''}{Number(o.paidKaspi) > 0 ? ` · каспи ${Math.round(Number(o.paidKaspi)).toLocaleString('ru-RU')}` : ''}{Number(o.paidQr) > 0 ? ` · QR ${Math.round(Number(o.paidQr)).toLocaleString('ru-RU')}` : ''}</span>
                      <button onClick={() => setDrawerId(o.id)} style={{ marginLeft: 'auto', border: '1.5px solid #e6e2dc', background: '#fff', color: '#5f5952', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>📋 Состав</button>
                      {/* Отправленную карточку сторнировать отсюда нельзя: у головного уже есть
                          зеркальные накладные и карточка-ознакомление — отмена делается у него. */}
                      {sec.key !== 'sent'
                        ? <button onClick={() => doUnpay(o.id)} title="Отменить продажу (сторно)" style={{ border: '1.5px solid #e6c9b8', background: '#fff', color: '#c0532a', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Отменить</button>
                        : <span title="Накладные уже проведены у головного" style={{ fontSize: 12, fontWeight: 700, color: '#2f6fed', background: '#eaf1ff', borderRadius: 8, padding: '6px 10px' }}>🏢 у головного</span>}
                    </div>
                  </div>
                )
              })}
              </div>
            </div>
          ))}
        </div>}
        {tab === 'out' && <div>{outgoing.length === 0 ? <div style={{ background: '#fff', borderRadius: 14, padding: 40, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc' }}><div style={{ fontSize: 32, marginBottom: 10 }}>📤</div><div style={{ fontWeight: 600, marginBottom: 6 }}>Нет исходящих</div></div> : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))', gap: 10, alignItems: 'start', gridAutoFlow: 'row dense' }}>{outgoing.map(o => <OrderCard key={o.id} o={o} showActions={false} />)}</div>}</div>}
        {tab === 'new' && (
          <div>
            {newDone ? (
              <div style={{ background: '#fff', borderRadius: 14, padding: 32, boxShadow: '0 0 0 1px #e6e2dc', textAlign: 'center' }}><div style={{ fontSize: 40, marginBottom: 12 }}>✅</div><div style={{ fontWeight: 700, fontSize: 20, color: '#2e8a5e', marginBottom: 8 }}>Заявка {newDone.id} создана!</div><button onClick={() => { setNewDone(null); setTab('production') }} style={{ marginTop: 8, padding: '10px 20px', background: PRIMARY, color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>← К заказам</button></div>
            ) : (
              <div style={{ background: '#fff', borderRadius: 14, padding: 24, boxShadow: '0 0 0 1px #e6e2dc' }}>
                <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 16 }}>Новая заявка</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 700, color: '#c0532a', marginBottom: 6, display: 'block' }}>ОТ ИМЕНИ ЗАКАЗЧИКА <span style={{ fontWeight: 400, color: '#837c72' }}>(необязательно)</span></label>
                    <ContragentPicker contragents={hqCags} value={behalf} onPick={(c: any) => setBehalf(c?.id || '')} placeholder="— заявка от себя —" />
                    <div style={{ fontSize: 11.5, color: '#837c72', marginTop: 4 }}>Заказчик головного — карточка появится в его кабинете, как будто создал он.</div>
                  </div>
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 700, color: '#5f5952', marginBottom: 8, display: 'block' }}>ТОВАРЫ ИЗ КАТАЛОГА{catalogPos.length ? ` · ${catalogPos.length}` : ''}</label>
                    {catalogPos.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>{catalogPos.map((p, i) => <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#f8f6f3', borderRadius: 8, padding: '8px 10px' }}><RalDot code={extractRal(p.name1c || p.oral)} /><span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name1c || p.oral}</span><span style={{ fontSize: 13, color: '#5f5952', flexShrink: 0, fontWeight: 600 }}>{p.qty} {p.unit}</span><button type="button" onClick={() => setCatalogPos(prev => prev.filter((_, j) => j !== i))} style={{ border: 'none', background: 'none', color: '#c1121c', fontSize: 18, cursor: 'pointer', lineHeight: 1, flexShrink: 0 }}>×</button></div>)}</div>}
                    <button type="button" onClick={() => setShowCatalog(true)} style={{ width: '100%', padding: '13px', border: `1.5px ${catalogPos.length ? 'solid' : 'dashed'} ${PRIMARY}`, background: catalogPos.length ? '#fff' : '#fff8f5', color: PRIMARY, borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'inherit' }}>📖 {catalogPos.length ? 'Добавить ещё товар' : 'Выбрать товары из каталога'}</button>
                  </div>
                  <div><label style={{ fontSize: 13, fontWeight: 600, color: '#5f5952', marginBottom: 4, display: 'block' }}>КОММЕНТАРИЙ</label><textarea style={{ ...INP, minHeight: 70, resize: 'vertical' }} value={newText} onChange={e => setNewText(e.target.value)} placeholder="Уточнения — или опишите заявку словами" /></div>
                  <button type="button" onClick={() => handleNewOrder()} disabled={newLoading} style={{ padding: '13px', background: PRIMARY, color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 15, cursor: 'pointer', fontFamily: 'inherit', opacity: newLoading ? 0.6 : 1 }}>{newLoading ? 'Отправка...' : 'ОТПРАВИТЬ ЗАЯВКУ →'}</button>
                </div>
                {showCatalog && <StoreCatalog orgId={user.orgId} onPick={items => setCatalogPos(prev => [...prev, ...items])} onClose={() => setShowCatalog(false)} />}
              </div>
            )}
          </div>
        )}
        {tab === 'finance' && <FinanceView />}
        {tab === 'shift' && <ShiftView uid={user.id} workDate={workDate} onWorkDate={setWorkDate} />}
        {tab === 'profit' && <ProfitView uid={user.id} />}
        {tab === 'docs' && <DocsView orgId={user.orgId} />}
      </div>

      <div className="bp-rail">
        {[{ key: 'produce' as Tab, icon: '🛠️', label: 'Производство', badge: inWork.length }, { key: 'production' as Tab, icon: '📋', label: 'Заказы на производство', badge: prodQueue.length }, { key: 'spec' as Tab, icon: '🏭', label: 'Произв. проект', badge: specProjects.filter((sp: any) => sp.remaining > 0).length }, { key: 'sheets' as Tab, icon: '📄', label: 'Листы', badge: 0 }, { key: 'out' as Tab, icon: '📤', label: 'Исходящие', badge: outgoing.filter(myOpen).length }, { key: 'new' as Tab, icon: '➕', label: 'Новый', badge: 0 }].map(({ key, icon, label, badge }) => {
          const active = tab === key
          return <button key={key} onClick={() => setTab(key)} title={label} className={'bp-rail-btn' + (active ? ' on' : '')}><span className="bp-rail-ic">{icon}</span><span className="bp-rail-lbl">{label}</span>{badge > 0 && <span style={{ position: 'absolute', top: -3, right: -3, background: active ? '#fff' : PRIMARY, color: active ? PRIMARY : '#fff', fontSize: 11, fontWeight: 800, padding: '1px 5px', borderRadius: 10, minWidth: 16, textAlign: 'center' }}>{badge}</span>}</button>
        })}
      </div>
      <AppBadge count={badgeCount} baseTitle="Филиал · U2B" />
      <PushSetup />
    </div>
  )
}
