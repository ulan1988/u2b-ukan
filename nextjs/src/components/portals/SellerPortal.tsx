'use client'
// Кабинет филиала-МАГАЗИНА (kind='seller', напр. «Магазин Кристалл») — рабочее место кассира
// с телефона. Производства здесь нет: каталог открыт СРАЗУ (без кнопки), рабочие папки
// продавца вкладками — Водосток / Евро брус / Комплектующие / Металлочерепица, под ними цвет
// RAL, дальше товары папки строками: тап «+» кладёт в чек. Чек — шторка снизу: строки, итог и
// оплата в один тап (Нал / Каспи / В долг), развёрнутая оплата (QR, сдача, смешанная) — по «⋯».
// Чек = карточка-продажа в книге филиала + расходная (склад филиала −) + оплаты, всё это
// делает `cashier.service.sellDirect`.
// ВАЖНО: магазин — НЕ листогиб. Изделие здесь обычный ШТУЧНЫЙ товар: цена в чеке — за штуку,
// сумма = кол-во × цена (см уже внутри имени «Изделие 9003 19 см»). Поэтому чек не ставит
// widthCm в строки и не подставляет цену за см (прайс запрашивается с exact=1).
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { fmtTime, fmtDateTime } from '@/lib/adminFmt'
import StoreCatalog from '@/components/StoreCatalog'
import { isBonusProduct } from '@/lib/catalogNav'
import GutterScheme from '@/components/GutterScheme'
import { useGutterScheme, useKomplScheme } from '@/lib/useGutterScheme'
import { type PickedPos } from '@/components/NomPicker'
import ContragentPicker from '@/components/ContragentPicker'
import { lineAmount, isIzdelie } from '@/lib/lineAmount'
import { itemName } from '@/lib/itemName'
import { extractRal, ralOrdered } from '@/lib/ral'
import { otherIncomeDay, otherIncome, branchOrders, sellCheck, editCheck, returnSale, exchangeCheck, payDebt, goodsDebts as fetchGoodsDebts, goodsDebtDay, addGoodsDebtBatch, settleGoodsDebt, deleteGoodsDebt, cancelStoreSale, encashment, moveMoney } from '@/lib/api/orders'
import { freeReturn, freeReturnsDay, cancelFreeReturn } from '@/lib/api/orders'
import { checkPayments, changeCheckPayments, type CheckPayGroup } from '@/lib/api/orders'
import ClientApp from '@/components/portals/ClientApp'
import { useChatNew } from '@/components/ChatWidget'
import { fetchRefs } from '@/lib/api/refs'
import { logout } from '@/lib/api/auth'
import { useLiveData } from '@/lib/live'
import PushSetup from '@/components/PushSetup'
import { matchWords } from '@/lib/search'
import { shopHqShare, shopSplitLabel } from '@/lib/shopSplit'
import { cursorHere, cursorInRow, cursorSoon, enterTo } from '@/lib/smartCursor'

const PRIMARY = '#d4613a', BG = '#f1efec', DARK = '#26231f', GREEN = '#2e8a5e', BLUE = '#3a6ea5'
type Tab = 'cash' | 'checks' | 'debts' | 'order'

const money = (n: number) => Math.round(n).toLocaleString('ru-RU')

// Остаток склада прямо в строке каталога: сколько есть / нет / в минусе.
function StockTag({ qty, unit }: { qty: number | undefined; unit: string }) {
  const q = Number(qty) || 0
  const st = q > 0 ? { bg: '#e8f5ee', c: '#2e8a5e' } : q < 0 ? { bg: '#faeaea', c: '#b03020' } : { bg: '#f1efec', c: '#8a8377' }
  return <span style={{ background: st.bg, color: st.c, fontWeight: 800, fontSize: 11.5, padding: '2px 8px', borderRadius: 20, whiteSpace: 'nowrap' }}>
    {q === 0 ? 'нет' : `${q.toLocaleString('ru-RU')} ${unit}`}
  </span>
}
const qfmt = (n: number) => Number((n || 0).toFixed(3)).toLocaleString('ru-RU')   // кол-во (до 3 знаков, лист по частям)
const num = (s: string) => Number((s || '').replace(',', '.')) || 0
// строка «возврата без чека»: cost — себестоимость (подсказка «по себестоимости / цена вручную»)
type FrRow = { productId: string | null; name: string; unit: string; qty: string; price: string; widthCm?: number; cost: number }
const norm = (s: string) => (s || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')
// Толщина из имени товара: «…0,45мм» → «0,45мм» (для фильтра толщины в каталоге).
const thickOf = (name: string) => { const m = (name || '').match(/(\d+(?:[.,]\d+)?)\s*мм/i); return m ? m[1].replace('.', ',') + 'мм' : '' }
const thickNum = (t: string) => Number((t || '').replace('мм', '').replace(',', '.')) || 0
const THICK_SET = ['0,35мм', '0,4мм', '0,45мм']   // толщина только для Евро бруса — строго этот набор
// Быстрый фильтр в Комплектующих — строго этот порядок (по просьбе).
const KOMPLEKT_CHIPS = ['Изделие', 'J - профиль', 'H - профиль', 'Внут. угол (пр)', 'Нар. угол (пр)']
// Локальный день (YYYY-MM-DD), без UTC-сдвига — как today() на сервере.
const localDay = (d?: any) => {
  const x = d ? new Date(d) : new Date()
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}
// Сумма чека из позиций (в orders нет поля total — считаем по строкам), минус скидка по чеку.
const cardSubtotal = (o: any) => (o.positions || []).reduce((s: number, p: any) => s + lineAmount({ name: p.name1c || p.oral, qty: p.qty, price: p.price, widthCm: p.widthCm }), 0)
const cardTotal = (o: any) => Math.max(0, Math.round((cardSubtotal(o) - (Number(o.discountSum) || 0)) * 100) / 100)
// Остаток долга по чеку = итог(net) − всего оплачено (продажа + погашения).
const checkDebt = (o: any) => Math.max(0, Math.round((cardTotal(o) - (Number(o.paidTotal) || 0)) * 100) / 100)
// Подпись оплаты чека. «Долг»/«Частично» — снимок на момент пробития: если долг потом погасили, так и пишем,
// иначе в журнале висит «Долг», хотя денег уже не должны (правило 25.11.2026).
// Куда легли деньги чека: «Основная касса 100 000 · KASPI GOLD 290 000» (по платежам накладной, а не по снимку).
const paidWhere = (o: any) => ((o.paidBy || []) as { account: string; amount: number }[]).map(x => `${x.account} ${money(x.amount)}`).join(' · ')
const payLabel = (o: any) => { const p = o.payment || '—'; return /долг|частично/i.test(p) && (o.linkedDocId || o.docNumber) && checkDebt(o) <= 0 ? `${p} · погашен` : p }

// Рабочие папки продавца — реальные категории базы (Водосток 87, Евро брус 72,
// Комплектующие 35, Металлочерепица 48). «Комплектующие» — базы «Без цвета»:
// конкретный товар собирается как цвет + см (та же формула, что у мастера — lib/itemName).
// levels — поля дерева для «подпапок» внутри раздела (компактные чипы над цветами):
// Водосток дробится cat→subgroup (Дёке/Модерн → Дёке люкс/…), остальные — только subgroup.
const FOLDERS = [
  { key: 'vodostok', label: 'Водосток', match: (p: any) => norm(p.group) === 'водосток', levels: ['cat', 'subgroup'] },
  { key: 'evrobrus', label: 'Евро брус', match: (p: any) => norm(p.cat) === 'евро брус', levels: ['subgroup'], thickness: true },
  { key: 'kompl', label: 'Комплект.', match: (p: any) => norm(p.cat).includes('комплект'), build: true, levels: ['subgroup'] },
  { key: 'material', label: 'Материалы', match: (p: any) => norm(p.group) === 'материалы', levels: [] },
  { key: 'cherep', label: 'Металлоч.', match: (p: any) => norm(p.cat) === 'металлочерепица', levels: ['subgroup'] },
]

interface Row { key: string; name1c: string; oral: string; qty: number; unit: string; price: number; widthCm?: number; productId?: string; bonusCost?: number; bonusAgentId?: string; amt?: string }

export default function SellerPortal({ user, orgName }: { user: { id: string; name: string; orgId: string; slug?: string }; orgName?: string }) {
  const [tab, setTab] = useState<Tab>('cash')
  const [toast, setToast] = useState('')
  const [cags, setCags] = useState<any[]>([]); const [products, setProducts] = useState<any[]>([])
  const [stock, setStock] = useState<Record<string, number>>({})   // остаток склада магазина: productId → кол-во
  const [rows, setRows] = useState<Row[]>([]); const [showCatalog, setShowCatalog] = useState(false)
  const [contactId, setContactId] = useState(''); const [showClient, setShowClient] = useState(false)
  const [bonusPick, setBonusPick] = useState<string | null>(null)   // строка, для которой выбираем соседа
  const [clientCode, setClientCode] = useState('')        // код чека: последние цифры телефона покупателя
  const [holds, setHolds] = useState<any[]>([])           // отложенные заказы (этого устройства)
  const [holdOpen, setHoldOpen] = useState(false)         // раскрыт список отложенных
  const [chkQ, setChkQ] = useState('')                    // поиск чека по коду или номеру (по всем дням)
  const [checkExpanded, setCheckExpanded] = useState(false)   // чек-шторка: свёрнута (видно каталог) / раскрыта
  const [pay, setPay] = useState({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' })
  const [payOpen, setPayOpen] = useState(false)
  const [disc, setDisc] = useState<{ mode: 'sum' | 'pct'; val: string }>({ mode: 'sum', val: '' })   // скидка по чеку: ₸ или %
  const [showCost, setShowCost] = useState(false)   // 👁 себестоимость чека: нажал — видно, нажал ещё раз — скрыто (правило 25.11.2026)
  const [encOpen, setEncOpen] = useState(false); const [encAcc, setEncAcc] = useState(''); const [encAmt, setEncAmt] = useState('')   // инкассация: счёт + сумма
  // Та же шторка — два режима: 🏢 сдать головному и 🔄 перевод между СВОИМИ счетами (деньги из орг не уходят).
  const [encMode, setEncMode] = useState<'hq' | 'move'>('hq'); const [encTo, setEncTo] = useState('')
  const [busy, setBusy] = useState(false)
  // ── КНОПКИ ОПЛАТЫ (правило владельца 25.11.2026) ──
  // busyRef — замок от двойного нажатия: disabled={busy} включается только после перерисовки, а два быстрых
  // тапа успевали оба, и чек пробивался дважды. Ref меняется сразу.
  const busyRef = useRef(false)
  // ask — контрольный шаг: кнопка способа оплаты чек НЕ пробивает, а спрашивает «Пробить: Каспи · 38 400 ₸?».
  const [ask, setAsk] = useState<null | 'cash' | 'kaspi' | 'qr' | 'debt' | 'head'>(null)
  const askAt = useRef(0)                                  // когда спросили: второй тап двойного нажатия — не ответ «да»
  const [needClient, setNeedClient] = useState(false)      // подсветить выбор покупателя (без него чек не пробить)
  const checkKey = useRef('')                              // ключ чека: с ним сервер не пробьёт один чек дважды
  const [draft, setDraft] = useState<any | null>(null)     // очищенный чек — лежит черновиком, пока не вернут
  const draftOn = useRef(false)
  const [checks, setChecks] = useState<any[]>([])
  const [accounts, setAccounts] = useState<any[]>([])
  const [hqBridge, setHqBridge] = useState<any>(null)   // контрагент-мост «Адал Строй» (головной) — для «долга на головного»
  // Журнал чеков: фильтр по дню (по умолчанию сегодня) + возврат чека/позиций.
  // РАБОЧАЯ ДАТА КАССЫ: чек/возврат/прочий доход лягут на этот день (можно задним числом —
  // «забыли пробить»). Дефолт — сегодня; журнал чеков следует за ней.
  const [workDate, setWorkDate] = useState(localDay())
  const chatNew = useChatNew(user.id, user.orgId)   // новые сообщения чата по заказам — метка на вкладке «Заказ»
  const [checksDay, setChecksDay] = useState(localDay())
  const [oiDay, setOiDay] = useState<{ rows: any[]; total: number }>({ rows: [], total: 0 })   // прочий доход за день
  const [viewChk, setViewChk] = useState<any>(null)      // чек, раскрытый шторкой (состав)
  // правка пробитого чека: строки, оплата, скидка
  const [editFor, setEditFor] = useState<any>(null)
  const [editRows, setEditRows] = useState<{ posId?: string; productId?: string; name1c: string; qty: string; price: string; unit: string; widthCm?: number; amt?: string }[]>([])
  const [editPay, setEditPay] = useState({ cash: '', kaspi: '', qr: '' })
  const [editDisc, setEditDisc] = useState('')
  const [editCat, setEditCat] = useState(false)   // открыт каталог для добавления позиции в чек
  const [rcpt, setRcpt] = useState<any>(null)            // чек-превью для показа/отправки (WhatsApp)
  const [repayDate, setRepayDate] = useState(localDay())  // день погашения долга (можно задним числом)
  const [retFor, setRetFor] = useState<any>(null)        // чек, по которому открыт возврат
  const [retSel, setRetSel] = useState<Set<string>>(new Set())
  const [retQty, setRetQty] = useState<Record<string, number>>({})  // кол-во к возврату по позиции
  const [retPrice, setRetPrice] = useState<Record<string, string>>({}) // цена возврата (пусто = себестоимость)
  // Обмен по чеку: что покупатель сдаёт (позиции чека) и что выдаём взамен. Только равная сумма.
  const [exFor, setExFor] = useState<any>(null)
  const [exSel, setExSel] = useState<Set<string>>(new Set())
  const [exQty, setExQty] = useState<Record<string, number>>({})
  const [exOut, setExOut] = useState<any[]>([])
  const [exCat, setExCat] = useState(false)
  const [retAcc, setRetAcc] = useState('')
  const [repayFor, setRepayFor] = useState<any>(null)                   // чек, по которому открыто погашение
  const [repaySplit, setRepaySplit] = useState<Record<string, string>>({})  // сумма по каждому счёту (смешанная)
  // «Изменить оплату» чека: как приняты деньги (группы «день + вид») и новая раскладка той же суммы по счетам
  const [peFor, setPeFor] = useState<any>(null)
  const [peData, setPeData] = useState<null | { groups: CheckPayGroup[]; locked: { date: string; account: string; amount: number; comment: string }[] }>(null)
  const [peErr, setPeErr] = useState('')
  const [peVals, setPeVals] = useState<Record<string, Record<string, string>>>({})   // группа → счёт → сумма
  const [peAsk, setPeAsk] = useState(false)                 // контрольный вопрос перед сменой оплаты
  const peAskAt = useRef(0); const peLock = useRef(false); const peCard = useRef('')
  // «Долги»: под-вкладки «Долг клиентов» (чеки) / «Долг товаров» (взяли у соседа — вернём товаром).
  const [debtTab, setDebtTab] = useState<'clients' | 'goods' | 'history'>('clients')
  // «История» долга товаров: действия за выбранный день (по умолчанию сегодня; на следующий день откроется уже его день)
  const [gHistDay, setGHistDay] = useState(localDay())
  const [gHist, setGHist] = useState<{ moves: any[]; moneyOut: number; moneyIn: number; day: string } | null>(null)
  const [gDebt, setGDebt] = useState<{ entries: any[]; balances: any[] }>({ entries: [], balances: [] })
  // Шторка «взяли / отдали в долг» — ЧЕК (правило владельца 25.11.2026): все товары, выбранные в каталоге, строками
  // с правкой количества. Раньше из каталога бралась только ПЕРВАЯ позиция — остальные молча терялись.
  const [gForm, setGForm] = useState<null | { mode: 'take' | 'give'; contragentId: string; rows: { productId: string | null; productName: string; unit: string; qty: string }[]; note: string }>(null)
  // Шторка «погасить / принять» — ЧЕК соседа (правило владельца 25.11.2026): все его позиции этой стороны с остатком,
  // у каждой своё количество; отмеченные гасятся одним действием — товаром или деньгами.
  const [gRet, setGRet] = useState<null | { dir: 'return' | 'giveback'; mode: 'goods' | 'money'; contragentId: string; contragentName: string; rows: { productId: string | null; productName: string; unit: string; left: number; total: number; back: number; paid: number; qty: string }[]; accountId: string; amount: string }>(null)
  const gLock = useRef(false)   // замок от двойного нажатия «Записать»
  const [gExpand, setGExpand] = useState<string>('')   // раскрытый сосед (журнал по нему)
  // «↩ Возврат без чека»: шторка, каталог для неё, возвраты выбранного дня (журнал «Чеки»)
  const [fr, setFr] = useState<null | { contactId: string; rows: FrRow[]; pay: Record<string, string>; touched: boolean; note: string; key: string; askAt: number }>(null)
  const [showFrCatalog, setShowFrCatalog] = useState(false)
  const [frDay, setFrDay] = useState<{ rows: any[]; total: number }>({ rows: [], total: 0 })
  const [showGCatalog, setShowGCatalog] = useState(false)   // каталог для выбора товара в «долг товаров»
  // каталог на экране
  const [folder, setFolder] = useState(FOLDERS[0].key)
  const [path, setPath] = useState<string[]>([])   // выбранные подпапки по уровням раздела
  const [thick, setThick] = useState('')           // фильтр толщины (0,35мм / 0,4мм / 0,45мм)
  const [kfilter, setKfilter] = useState('')        // быстрый фильтр в Комплектующих (Изделие/J/H/углы)
  const [color, setColor] = useState('')
  const [allColors, setAllColors] = useState(false)
  const [q, setQ] = useState('')
  const [build, setBuild] = useState<any>(null)   // сборка комплектующего: база + цвет + см
  // Продавец за кассой: выбирается на своём телефоне и держится (localStorage), пока не сменят.
  const [staff, setStaff] = useState<any[]>([])
  const [seller, setSeller] = useState<{ id: string; name: string } | null>(null)
  const [pickSeller, setPickSeller] = useState(false)
  const [sellerReady, setSellerReady] = useState(false)
  const [installPrompt, setInstallPrompt] = useState<any>(null)   // PWA: событие установки кабинета
  // «Прочий доход» (как в «Расчёте»): деньги без товара — счёт + сумма + отправить.
  const [incMode, setIncMode] = useState(false)
  const [incAcc, setIncAcc] = useState<'cash' | 'kaspi' | 'qr'>('cash')
  const [incSum, setIncSum] = useState('')
  const [incNote, setIncNote] = useState('')
  // Делёж прочего дохода: обычно 60 головному / 40 магазину; 50/50 — только по галочке.
  const [incHalf, setIncHalf] = useState(false)

  // Кнопка «Установить» — ловим beforeinstallprompt (когда браузер готов предложить установку).
  useEffect(() => {
    const h = (e: any) => { e.preventDefault(); setInstallPrompt(e) }
    window.addEventListener('beforeinstallprompt', h)
    return () => window.removeEventListener('beforeinstallprompt', h)
  }, [])
  async function doInstall() { if (!installPrompt) return; installPrompt.prompt(); try { await installPrompt.userChoice } catch {}; setInstallPrompt(null) }

  // Новое сообщение сбрасывает таймер прежнего — иначе оно гасло раньше времени (старый таймер стирал новое),
  // и «⚠ Выберите покупателя» кассир не успевал увидеть: казалось, что кнопка не сработала.
  const toastT = useRef<any>(null)
  function showMsg(m: string) { setToast(m); clearTimeout(toastT.current); toastT.current = setTimeout(() => setToast(''), 3500) }

  // «Прочий доход»: деньги без товара — ложатся на выбранный счёт, делёж 60/40 с головным
  // (50/50 — только если отметили галочку, правило владельца 21.11.2026).
  // Склад и накладные не трогаются; в журнале дня идёт отдельной строкой со своим номером ПД.
  async function doOtherIncome() {
    const sum = num(incSum)
    if (!(sum > 0)) { showMsg('⚠ Впишите сумму'); return }
    setBusy(true)
    const r = await otherIncome({
      uid: user.id, contactId: contactId || undefined,
      cash: incAcc === 'cash' ? sum : 0, kaspi: incAcc === 'kaspi' ? sum : 0, qr: incAcc === 'qr' ? sum : 0,
      comment: incNote, seller: seller?.name, date: wd(), ...(incHalf ? { hqPct: 0.5 } : {}),
    })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setIncSum(''); setIncNote(''); setIncMode(false); setIncHalf(false)
    await load(); loadOi()
    showMsg(`➕ Прочий доход ${money(r.sum || sum)} ₸ · вам ${money(r.ourShare || 0)} · Адал Строй 2 ${money(r.hqShare || 0)}`)
  }

  useEffect(() => {
    fetchRefs(user.orgId).then((r: any) => {   // цены/справочники СВОЕЙ орг (не сессии зрителя-админа)
      // Покупатели кассы — ТОЛЬКО свои контрагенты (не шарятся от головного, не мосты).
      setCags((r.contragents || []).filter((c: any) => !c.archived && c.orgId === user.orgId && !c.orgRefId))
      setProducts(r.products || [])
      setAccounts((r.cashAccounts || []).filter((a: any) => a.orgId === user.orgId))
      // Мост на головной (Адал Строй) в книге магазина — для долга магазина перед головным.
      const hq = (r.organizations || []).find((o: any) => o.kind === 'hq')
      setHqBridge(hq ? ((r.contragents || []).find((c: any) => c.orgId === user.orgId && c.orgRefId === hq.id && !c.archived) || null) : null)
    })
  }, [user.orgId])

  // Остаток склада магазина — показываем прямо в каталоге, чтобы продавец сразу видел, сколько есть.
  const loadStock = useCallback(() => {
    fetch(`/api/stock?orgId=${user.orgId}&overview=1`).then(r => r.ok ? r.json() : []).then((d: any[]) => {
      const m: Record<string, number> = {}
      for (const s of (Array.isArray(d) ? d : [])) m[s.id] = Number(s.qty) || 0
      setStock(m)
    }).catch(() => {})
  }, [user.orgId])
  useEffect(() => { loadStock() }, [loadStock])

  const SELLER_KEY = `u2b_seller_${user.orgId}`
  // ── ОТЛОЖЕННЫЕ ЗАКАЗЫ: чек можно отложить, обслужить следующего и вернуться к нему ──
  // Живут на ЭТОМ устройстве (localStorage): ничего не проводится, склад и касса не трогаются.
  const HOLD_KEY = `u2b_hold_${user.orgId}`
  const readHold = (): any[] => { try { const v = JSON.parse(localStorage.getItem(HOLD_KEY) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }
  const writeHold = (v: any[]) => { try { localStorage.setItem(HOLD_KEY, JSON.stringify(v.slice(0, 20))) } catch { /* приватный режим */ } }
  useEffect(() => {
    fetch(`/api/employees?orgId=${user.orgId}`).then(r => r.ok ? r.json() : []).then((d: any[]) => setStaff(Array.isArray(d) ? d : []))
    try {
      const raw = localStorage.getItem(SELLER_KEY)
      if (raw) setSeller(JSON.parse(raw))
    } catch {}
    setSellerReady(true)
  }, [user.orgId, SELLER_KEY])

  function chooseSeller(s: { id: string; name: string } | null) {
    setSeller(s); setPickSeller(false)
    try { s ? localStorage.setItem(SELLER_KEY, JSON.stringify(s)) : localStorage.removeItem(SELLER_KEY) } catch {}
  }

  // Высота экранной клавиатуры телефона. Панель чека прибита position:fixed к низу экрана,
  // а клавиатура ужимает только видимую область — панель оставалась под клавиатурой и
  // «прыгала» при вводе сумм в смешанной оплате. Поднимаем её ровно на высоту клавиатуры.
  const [kb, setKb] = useState(0)
  useEffect(() => {
    const vv: any = typeof window !== 'undefined' ? (window as any).visualViewport : null
    if (!vv) return
    const sync = () => setKb(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)))
    vv.addEventListener('resize', sync); vv.addEventListener('scroll', sync); sync()
    return () => { vv.removeEventListener('resize', sync); vv.removeEventListener('scroll', sync) }
  }, [])
  // За компьютером (≥1000px) раскладка кассы как в каталоге: слева один столбец номенклатуры
  // с кол-вом, а собранный чек — панелью справа (не шторкой снизу). На планшете/телефоне — как было.
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1000px)')
    const on = () => setWide(mq.matches); on()
    mq.addEventListener('change', on); return () => mq.removeEventListener('change', on)
  }, [])

  // Работаем задним числом? Тогда все операции кассы уходят этой датой (wd()), а журнал
  // и погашение долга показывают тот же день — чтобы кассир видел, что пробил.
  const backdated = workDate !== localDay()
  const wd = () => (backdated ? workDate : undefined)
  const ddmm = (d: string) => { const [y, m, dd] = (d || '').split('-'); return y ? dd + '.' + m : d }
  function pickWorkDate(d: string) { const v = d || localDay(); setWorkDate(v); setChecksDay(v); setRepayDate(v) }

  // Чеки — только карточки СВОЕЙ организации. Список кабинета с 01.12.2026 отдаёт ещё и собственные заказы магазина
  // головному (они в книге головного) — в журнале чеков они вставали «чеком в долг» с кнопкой «Погасить» и
  // завышали итог дня (ПР-0179-071226 на 294 000). Такие заказы живут во вкладке «📦 Заказ».
  const load = useCallback(async () => {
    const all = await branchOrders(user.id)
    setChecks((Array.isArray(all) ? all : []).filter((o: any) => !o.orgId || o.orgId === user.orgId))
  }, [user.id, user.orgId])
  // Прочий доход (деньги без товара) живёт не в накладных, а в платежах — тянем отдельно.
  const loadOi = useCallback(() => {
    otherIncomeDay(checksDay, user.id)
      .then((d: any) => setOiDay({ rows: d?.rows || [], total: Number(d?.total) || 0 }))
      .catch(() => setOiDay({ rows: [], total: 0 }))
  }, [checksDay, user.id])
  useEffect(() => { loadOi() }, [loadOi])
  useEffect(() => { load() }, [load])
  useLiveData(() => { if (!showCatalog && !busy) load() }, [])

  // «Долг товаров» — грузим при открытии вкладки «Долги».
  const loadGDebt = useCallback(async () => { setGDebt(await fetchGoodsDebts(user.id)) }, [user.id])
  useEffect(() => { if (tab === 'debts') loadGDebt() }, [tab, loadGDebt])
  const loadGHist = useCallback(async () => { const r = await goodsDebtDay(gHistDay, user.id); setGHist({ ...r, day: gHistDay }) }, [gHistDay, user.id])
  useEffect(() => { if (tab === 'debts' && debtTab === 'history') loadGHist() }, [tab, debtTab, loadGHist])

  // Товары для «долга товаров» — из НАШЕГО каталога. В чек встают ВСЕ выбранные позиции; тот же товар, выбранный
  // ещё раз, не дублируется строкой — количество складывается.
  function onPickGForm(picked: PickedPos[]) {
    setShowGCatalog(false)
    if (!picked.length) return
    let focus = -1
    setGForm(f => {
      if (!f) return f
      const rows = f.rows.map(r => ({ ...r }))
      for (const p of picked) {
        const name = (p.oral || p.name1c || '').trim(); if (!name) continue
        const unit = p.unit || 'шт'
        const at = rows.findIndex(r => r.productName === name && r.unit === unit)
        if (at >= 0) { rows[at].qty = String(Number((num(rows[at].qty) + (Number(p.qty) || 0)).toFixed(3)) || ''); if (focus < 0) focus = at }
        else { rows.push({ productId: (p as any).productId || null, productName: name, unit, qty: p.qty ? String(p.qty) : '' }); if (focus < 0) focus = rows.length - 1 }
      }
      const empty = rows.findIndex(r => !(num(r.qty) > 0))
      cursorSoon(`input[data-gform-qty="${empty >= 0 ? empty : focus}"]`)   // умный курсор: в количестве, которое ещё не вписано
      return { ...f, rows }
    })
  }

  const gFormLock = useRef(false)
  async function submitGForm() {
    if (!gForm || gFormLock.current) return
    if (!gForm.contragentId) { showMsg('⚠ Выберите соседа'); return }
    if (!gForm.rows.length) { showMsg('⚠ Добавьте товар из каталога'); return }
    const bad = gForm.rows.find(r => !(num(r.qty) > 0))
    if (bad) { showMsg(`⚠ ${bad.productName}: впишите количество (или уберите строку)`); return }
    const items = gForm.rows.map(r => ({ productId: r.productId, productName: r.productName.trim(), unit: r.unit || 'шт', qty: num(r.qty) }))
    gFormLock.current = true; setBusy(true)
    const r = await addGoodsDebtBatch({ uid: user.id, contragentId: gForm.contragentId, direction: gForm.mode, items, note: gForm.note })
    gFormLock.current = false; setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    showMsg(`${gForm.mode === 'give' ? '✓ Записано: отдали в долг' : '✓ Записано: взяли в долг'} · ${items.length} позиц.`)
    setGForm(null); await loadGDebt()
  }
  // ── «↩ ВОЗВРАТ БЕЗ ЧЕКА» (универсальный возврат, правило владельца 01.12.2026) ─────────────────
  // Товары набираются из каталога (какой чек их продал — не важно), цена возврата = себестоимость магазина
  // (правится в строке), деньги — по счетам; товар встаёт на склад возвратной накладной рабочей датой кассы.
  const loadFr = useCallback(() => {
    freeReturnsDay(checksDay, user.id, undefined, true)   // вместе с возвратами по чеку — они стоят в журнале днём возврата
      .then((d: any) => setFrDay({ rows: d?.rows || [], total: Number(d?.total) || 0 }))
      .catch(() => setFrDay({ rows: [], total: 0 }))
  }, [checksDay, user.id])
  useEffect(() => { loadFr() }, [loadFr])
  const frAmt = (r: FrRow) => lineAmount({ name: r.name, qty: num(r.qty), price: num(r.price), widthCm: r.widthCm })
  const frTotal = fr ? Math.round(fr.rows.reduce((s, r) => s + frAmt(r), 0) * 100) / 100 : 0
  // Пока кассир не трогал счета — вся сумма стоит на первом (наличка); тронул — как вписал.
  const frPay = (accId: string) => !fr ? 0 : fr.touched ? num(fr.pay[accId] || '') : (accounts[0]?.id === accId ? frTotal : 0)
  const frPaid = Math.round(accounts.reduce((s: number, a: any) => s + frPay(a.id), 0) * 100) / 100
  const frRest = Math.round((frTotal - frPaid) * 100) / 100   // > 0 — без выплаты, в счёт долга покупателя; < 0 — перебор
  function openFr() {
    setFr({ contactId: '', rows: [], pay: {}, touched: false, note: '', key: `fr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, askAt: 0 })
    setShowFrCatalog(true)   // сразу каталог: возврат начинается с товара
  }
  function onPickFr(picked: PickedPos[]) {
    setShowFrCatalog(false)
    if (!picked.length) return
    let focus = -1
    setFr(f => {
      if (!f) return f
      const rows = f.rows.map(r => ({ ...r }))
      for (const p of picked) {
        const name = (p.name1c || p.oral || '').trim(); if (!name) continue
        const unit = p.unit || 'шт'
        const at = rows.findIndex(r => r.name === name)
        if (at >= 0) { rows[at].qty = String(Number((num(rows[at].qty) + (Number(p.qty) || 0)).toFixed(3)) || ''); if (focus < 0) focus = at; continue }
        const prod: any = byName[norm(name)]
        const cost = Number(prod?.orgCost) || Number(prod?.priceIn) || 0
        const cm = Number(p.widthCm) || (isIzdelie(name) ? Number((/(\d+(?:[.,]\d+)?)\s*см\s*$/i.exec(name) || [])[1]?.replace(',', '.')) || 0 : 0)
        const price = cm > 0 && isIzdelie(name) ? cost / cm : cost   // у изделия цена за см
        rows.push({ productId: prod?.id || (p as any).productId || null, name, unit, qty: p.qty ? String(p.qty) : '', price: price > 0 ? String(Number(price.toFixed(6))) : '', widthCm: cm > 0 ? cm : undefined, cost: price })
        if (focus < 0) focus = rows.length - 1
      }
      // умный курсор: сначала туда, где нет цены (себестоимости нет в карточке), иначе в количество первой добавленной
      const noPrice = rows.findIndex(r => !(num(r.price) > 0))
      const noQty = rows.findIndex(r => !(num(r.qty) > 0))
      cursorSoon(noQty >= 0 ? `input[data-fr-qty="${noQty}"]` : noPrice >= 0 ? `input[data-fr-price="${noPrice}"]` : `input[data-fr-qty="${focus}"]`)
      return { ...f, rows, askAt: 0 }
    })
  }
  const frLock = useRef(false)
  // Шаг 1 — проверка и контрольный вопрос; шаг 2 (frConfirm) — проводка. Одним касанием возврат не проводится.
  function frAsk() {
    if (!fr) return
    if (!fr.rows.length) { showMsg('⚠ Добавьте товар из каталога'); return }
    const noQty = fr.rows.find(r => !(num(r.qty) > 0)); if (noQty) { showMsg(`⚠ ${noQty.name}: впишите количество`); return }
    const noPrice = fr.rows.find(r => !(num(r.price) > 0)); if (noPrice) { showMsg(`⚠ ${noPrice.name}: впишите цену возврата`); return }
    if (frRest < -0.5) { showMsg(`⚠ К выплате ${money(frPaid)} ₸ — больше суммы возврата ${money(frTotal)} ₸`); return }
    if (frRest > 0.5 && !fr.contactId) { showMsg(`⚠ ${money(frRest)} ₸ без выплаты уйдёт в счёт долга — выберите покупателя`); return }
    setFr(f => f ? { ...f, askAt: Date.now() } : f)
  }
  async function frConfirm() {
    if (!fr || frLock.current || !fr.askAt || Date.now() - fr.askAt < 500) return   // первые полсекунды — это второй тап двойного нажатия
    const items = fr.rows.map(r => ({ productId: r.productId, name: r.name, qty: num(r.qty), unit: r.unit || 'шт', price: num(r.price), widthCm: r.widthCm }))
    const splits = accounts.map((a: any) => ({ accountId: a.id as string, amount: frPay(a.id) })).filter(s => s.amount > 0)
    frLock.current = true; setBusy(true)
    const r = await freeReturn({ uid: user.id, contactId: fr.contactId || undefined, items, splits, date: workDate, seller: seller?.name || '', comment: fr.note, clientKey: fr.key })
    frLock.current = false; setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось провести возврат')); setFr(f => f ? { ...f, askAt: 0 } : f); return }
    showMsg(r.repeated ? `Этот возврат уже был проведён · ${r.number}` : `✓ Возврат ${r.number}: на склад ${items.length} поз. · ${money(r.returned)} ₸${r.refund ? ` · выдано ${money(r.refund)} ₸` : ''}${r.toDebt > 0.5 ? ` · в счёт долга ${money(r.toDebt)} ₸` : ''}`)
    setFr(null); loadFr(); load()
  }
  async function frCancel(d: any) {
    if (frLock.current) return
    if (!confirm(`Отменить возврат № ${d.number} на ${money(Number(d.total) || 0)} ₸?\n\nТовар уйдёт со склада обратно${Number(d.refund) > 0 ? `, выплата ${money(Number(d.refund))} ₸ вернётся на счёт (${d.accounts || 'счёт'})` : ''}.`)) return
    frLock.current = true; setBusy(true)
    const r = await cancelFreeReturn(d.id, user.id)
    frLock.current = false; setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось отменить')); return }
    showMsg(`✓ Возврат ${d.number} отменён`); loadFr()
  }

  // Открыть чек соседа: dir='return' — мы гасим свой долг, 'giveback' — сосед гасит свой. Нажатая позиция уже
  // отмечена на весь остаток, остальные пустые — впишите количество там, где тоже возвращают.
  function openGRet(g: any, dir: 'return' | 'giveback', picked?: any) {
    const ours = dir === 'return'
    const rows = (g.items || []).filter((it: any) => (ours ? it.took : it.given) > 0.0005).map((it: any) => {
      const left = Number((ours ? it.weOwe : it.theyOwe).toFixed(3))
      const mine = !!picked && it.productName === picked.productName && it.unit === picked.unit
      return { productId: it.productId || null, productName: it.productName, unit: it.unit || 'шт', left, total: ours ? it.took : it.given, back: ours ? it.returned : it.givenBack, paid: ours ? it.paid : it.received, qty: mine ? String(left) : '' }
    })
    rows.sort((a: any, b: any) => (b.left > 0.0005 ? 1 : 0) - (a.left > 0.0005 ? 1 : 0))   // с остатком — сверху, закрытые — ниже
    if (!rows.some((r: any) => r.left > 0.0005)) return
    setGRet({ dir, mode: 'goods', contragentId: g.contragentId, contragentName: g.contragentName, rows, accountId: accounts[0]?.id || '', amount: '' })
    const at = Math.max(0, rows.findIndex((r: any) => r.qty !== ''))
    cursorSoon(`input[data-gret-qty="${at}"]`)   // умный курсор: сразу в количестве нажатой позиции
  }
  async function submitGRet() {
    if (!gRet || gLock.current) return
    const byMoney = gRet.mode === 'money'
    const items = gRet.rows.map(r => ({ productId: r.productId, productName: r.productName, unit: r.unit, qty: num(r.qty) })).filter(r => r.qty > 0)
    if (!items.length) { showMsg('⚠ Впишите количество хотя бы по одной позиции'); return }
    if (byMoney && !gRet.accountId) { showMsg('⚠ Выберите счёт'); return }
    const amount = num(gRet.amount)
    if (byMoney && !(amount > 0) && !confirm('Сумма не вписана — долг по товару погасится БЕЗ движения денег по счёту. Записать так?')) return
    gLock.current = true; setBusy(true)
    const r = await settleGoodsDebt({ uid: user.id, contragentId: gRet.contragentId, dir: gRet.dir, mode: gRet.mode, items, ...(byMoney ? { accountId: gRet.accountId, amount, date: wd() } : {}) })
    gLock.current = false; setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    const cnt = items.length
    showMsg(byMoney ? `✓ Оплата записана · ${cnt} позиц. · ${money(amount)} ₸` : (gRet.dir === 'giveback' ? `✓ Сосед вернул — записано · ${cnt} позиц.` : `✓ Возврат товаром записан · ${cnt} позиц.`))
    setGRet(null); await loadGDebt()
  }
  async function removeGEntry(id: string) {
    setBusy(true)
    const r = await deleteGoodsDebt(id, user.id)
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    await loadGDebt(); showMsg('Запись удалена')
  }
  const gWeOweTotal = gDebt.balances.reduce((s, g: any) => s + (g.weOweTotal || 0), 0)   // мы должны
  const gTheyOweTotal = gDebt.balances.reduce((s, g: any) => s + (g.theyOweTotal || 0), 0) // нам должны

  const byName = useMemo(() => {
    const m: Record<string, any> = {}
    for (const p of products) m[norm(p.name)] = p
    return m
  }, [products])

  // Цена из каталога под тип клиента (для изделий — цена ЗА СМ). Продавец может её править.
  const pullPrices = useCallback(async (items: Row[], client: string) => {
    const names = items.map(r => r.name1c).filter(Boolean)
    if (!names.length) return items
    const p = new URLSearchParams({ names: names.join('|') })
    if (client) p.set('contragentId', client)
    p.set('exact', '1')   // цена ТОЧНО этого товара (за штуку); откат на цену/см листогиба не берём
    p.set('orgId', user.orgId)   // розничные цены СВОЕЙ орг (не сессии зрителя)
    const ids = items.map(r => r.productId).filter(Boolean) as string[]
    if (ids.length) p.set('productIds', ids.join(','))
    const map: Record<string, number> = await fetch(`/api/pricing?${p}`).then(r => r.ok ? r.json() : {}).catch(() => ({}))
    // Изделие без своей цены за штуку: берём цену за см (по цвету → общую «Изделие») и умножаем на см из имени — это цена ШТУКИ.
    const cmOf = (n: string) => { const m = isIzdelie(n) ? n.match(/(\d+(?:[.,]\d+)?)\s*см\s*$/i) : null; return m ? Number(m[1].replace(',', '.')) : 0 }
    const need = items.filter(r => !((r.productId && map[r.productId]) || map[r.name1c]) && cmOf(r.name1c) > 0)
    let perCm: Record<string, number> = {}
    if (need.length) {
      const q = new URLSearchParams({ names: need.map(r => r.name1c).join('|'), orgId: user.orgId })
      if (client) q.set('contragentId', client)
      perCm = await fetch(`/api/pricing?${q}`).then(r => r.ok ? r.json() : {}).catch(() => ({}))
    }
    return items.map(r => {
      const v = (r.productId && map[r.productId]) || map[r.name1c] || ((perCm[r.name1c] || 0) * cmOf(r.name1c)) || 0
      return v > 0 && !r.price ? { ...r, price: Math.round(v * 100) / 100 } : r
    })
  }, [user.orgId])

  // «Водосток → Модерн бюджет» открывается схемой (как в общем каталоге); список — по кнопке.
  const gs = useGutterScheme(products, folder, path, setPath, q)

  // Недостающие папки из номенклатуры: все категории товаров, кроме уже покрытых 4 основными.
  // Добавляются справа (лента табов прокручивается), чтобы касса видела всю номенклатуру.
  const extraFolders = useMemo(() => {
    const covered = new Set(['водосток', 'евро брус', 'комплектующие', 'металлочерепица'])
    const cats = new Set<string>()
    for (const p of products) {
      const g = norm(p.group)
      // Водосток покрыт своей папкой (Дёке/Модерн бюджет — его категории); материалы/услуги в кассу не тащим.
      if (g === 'водосток' || g === 'материалы' || g === 'услуги') continue
      const c = (p.cat || '').trim()
      if (c && !covered.has(norm(c))) cats.add(c)
    }
    return Array.from(cats).sort((a, b) => a.localeCompare(b, 'ru')).map(c => ({ key: 'cat:' + norm(c), label: c, match: (p: any) => norm(p.cat) === norm(c), levels: [] as string[] }))
  }, [products])
  const folders = useMemo(() => [...FOLDERS, ...extraFolders], [extraFolders])

  // Товары открытой папки: фильтр по цвету (RAL из имени) и поиску.
  const activeFolder: any = folders.find(f => f.key === folder) || folders[0]
  const levels: string[] = (activeFolder as any).levels || []
  // «Комплект.» тоже открывается схемой (H-профиль, J-профиль, углы); цвет схемы = цвет каталога.
  const ks = useKomplScheme(products, !!activeFolder.build, color, setColor, q)
  // Подпапки по уровням: чипы над цветами. Уровень i показывается, если родитель выбран
  // и есть >1 варианта (иначе выбирать нечего — не занимаем место).
  const subRows = useMemo(() => {
    const rows: { level: number; field: string; vals: string[] }[] = []
    let scope = products.filter(activeFolder.match)
    for (let i = 0; i < levels.length; i++) {
      const field = levels[i]
      const vals = Array.from(new Set(scope.map((p: any) => (p[field] || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru'))
      if (vals.length > 1) rows.push({ level: i, field, vals })
      if (path[i]) scope = scope.filter((p: any) => (p[field] || '').trim() === path[i]); else break
    }
    return rows
  }, [products, activeFolder, levels, path])

  // Толщины — ТОЛЬКО для Евро бруса и строго набор 0,35/0,4/0,45 (показываем те, что есть в товарах).
  const thicks = useMemo(() => {
    if (!(activeFolder as any).thickness) return []
    let scope = products.filter(activeFolder.match)
    for (let i = 0; i < levels.length; i++) if (path[i]) scope = scope.filter((p: any) => (p[levels[i]] || '').trim() === path[i])
    const present = new Set(scope.map((p: any) => thickOf(p.name)))
    return THICK_SET.filter(t => present.has(t))
  }, [products, activeFolder, levels, path])

  const list = useMemo(() => {
    // Общий поиск: если что-то введено — ищем по ВСЕЙ номенклатуре (не только в открытой папке).
    const sQ = norm(q)
    if (sQ) return products.filter(p => matchWords(q, p.name, p.alias)).slice(0, 150)   // по СЛОВАМ: «евро 7024» находит «Евро брус … RAL7024»
    let base = products.filter(activeFolder.match)
    // Подпапка: сузить по выбранным уровням дерева.
    // Подпапка: товар с ПУСТЫМ значением уровня (напр. «Воронка выпускная 76х102 (ЦВ)»
    // с подгруппой '') общий для всей ветки — показываем в каждой подпапке категории.
    for (let i = 0; i < levels.length; i++) if (path[i]) base = base.filter((p: any) => { const v = (p[levels[i]] || '').trim(); return v === path[i] || v === '' })
    if (thick) base = base.filter((p: any) => thickOf(p.name) === thick)
    if (activeFolder.build) {
      // Комплектующие: показываем только базы «Без цвета» — цвет и см добавляются при выборе.
      base = base.filter(p => !extractRal(p.name))
      if (kfilter) base = base.filter(p => norm(p.name) === norm(kfilter))   // быстрый фильтр по типу
      // «Изделие» (per-cm) — сразу наверх, остальные комплектующие ниже.
      base = [...base].sort((a, b) => (isIzdelie(b.name) ? 1 : 0) - (isIzdelie(a.name) ? 1 : 0))
    } else if (color) {
      // Цвет: кроме товаров этого RAL показываем БЕЗЦВЕТНЫЕ (без RAL в имени, «(ЦВ)») —
      // они выпускаются во всех цветах, значит нужны в любой цветной подпапке.
      base = base.filter(p => { const r = extractRal(p.name); return r === color || !r })
    }
    if (q.trim()) base = base.filter(p => matchWords(q, p.name, p.alias))
    return base.slice(0, 150)
  }, [products, activeFolder, levels, path, thick, kfilter, color, q])

  const inCheck = useMemo(() => {
    const m: Record<string, Row> = {}
    for (const r of rows) if (r.productId) m[r.productId] = r
    return m
  }, [rows])

  async function addRow(fresh: Row) {
    const [priced] = await pullPrices([fresh], contactId)
    setRows(rs => [...rs, priced])
  }

  // Прямой ввод кол-ва в строке товара (без дефолта/степпера): пусто/0 → убрать из чека,
  // >0 → добавить/обновить. Цену подтягиваем при первом добавлении (в фоне).
  function upsertQty(p: any, str: string) {
    const q = num(str)
    const wasIn = rows.some(r => r.productId === p.id)
    setRows(rs => {
      const i = rs.findIndex(r => r.productId === p.id)
      if (q <= 0) return i >= 0 ? rs.filter((_, j) => j !== i) : rs
      if (i >= 0) return rs.map((r, j) => j === i ? { ...r, qty: q } : r)
      return [...rs, { key: `${Date.now()}-${p.id}`, name1c: p.name, oral: p.name, qty: q, unit: p.unit || 'шт', price: 0, productId: p.id }]
    })
    if (!wasIn && q > 0) {
      pullPrices([{ key: '', name1c: p.name, oral: p.name, qty: q, unit: p.unit || 'шт', price: 0, productId: p.id }], contactId)
        .then(([priced]) => { if (priced?.price) setRows(rs => rs.map(r => (r.productId === p.id && !r.price) ? { ...r, price: priced.price } : r)) })
    }
  }

  // Комплектующее (не Изделие): ввод кол-ва прямо в строке. Имя = база + выбранный цвет
  // (без см). Идентичность строки чека — по имени (name1c), т.к. product_id может быть пуст.
  function upsertKomplekt(base: any, str: string) {
    const q = num(str)
    const name = itemName({ name: base.name, color })
    const pid = byName[norm(name)]?.id
    const wasIn = rows.some(r => r.name1c === name)
    setRows(rs => {
      const i = rs.findIndex(r => r.name1c === name)
      if (q <= 0) return i >= 0 ? rs.filter((_, j) => j !== i) : rs
      if (i >= 0) return rs.map((r, j) => j === i ? { ...r, qty: q } : r)
      return [...rs, { key: `${Date.now()}-k`, name1c: name, oral: name, qty: q, unit: base.unit || 'шт', price: 0, productId: pid }]
    })
    if (!wasIn && q > 0) {
      pullPrices([{ key: '', name1c: name, oral: name, qty: q, unit: base.unit || 'шт', price: 0, productId: pid }], contactId)
        .then(([priced]) => { if (priced?.price) setRows(rs => rs.map(r => (r.name1c === name && !r.price) ? { ...r, price: priced.price } : r)) })
    }
  }

  function tapProduct(p: any) {
    // Комплектующее (база «Без цвета») — собираем: цвет сверху + см, если это «Изделие».
    if (activeFolder.build) {
      if (!color) { showMsg('⚠ Сначала выберите цвет'); return }
      setBuild({ base: p, cm: '', qty: '1' })
      return
    }
    const exist = rows.find(r => r.productId === p.id)
    if (exist) { patchRow(exist.key, { qty: exist.qty + 1 }); return }
    addRow({ key: `${Date.now()}-${p.id}`, name1c: p.name, oral: p.name, qty: 1, unit: p.unit || 'шт', price: 0, productId: p.id })
  }

  function addBuilt() {
    const b = build; if (!b) return
    const name = itemName({ name: b.base.name, color, cm: b.cm })
    const prod = byName[norm(name)]
    const qty = Math.max(1, num(b.qty) || 1)
    setBuild(null)
    // см уже в имени — в строку чека его НЕ кладём, иначе сумма пойдёт за см (это режим листогиба)
    addRow({ key: `${Date.now()}-b`, name1c: name, oral: name, qty, unit: b.base.unit || 'шт', price: 0, productId: prod?.id })
  }

  async function addFromCatalog(picked: PickedPos[]) {
    setShowCatalog(false)
    const fresh: Row[] = picked.map((p, i) => ({ ...p, key: `${Date.now()}-${i}`, price: 0, widthCm: undefined, productId: byName[norm(p.name1c)]?.id }))
    const priced = await pullPrices(fresh, contactId)
    setRows(rs => [...rs, ...priced])
  }

  const total = rows.reduce((s, r) => s + lineAmount({ name: r.name1c, qty: r.qty, price: r.price, widthCm: r.widthCm }), 0)
  // Скидка по чеку: ₸ напрямую или % от суммы. Итог к оплате = сумма − скидка.
  const discPctN = disc.mode === 'pct' ? num(disc.val) : 0
  const discSum = Math.min(total, Math.max(0, disc.mode === 'pct' ? Math.round(total * discPctN / 100) : num(disc.val)))
  const net = Math.max(0, total - discSum)
  // Бонусный товар — тот, что лежит в папке «Долг товар» (берём у соседа, мимо склада).
  // Бонусный товар — из папки соседей; правило одно на все экраны (lib/catalogNav).
  const normS = (s: any) => String(s || '').trim().toLowerCase().replace(/ё/g, 'е')
  const prodOf = (r: Row) => products.find((p: any) => (r.productId && p.id === r.productId) || normS(p.name) === normS(r.name1c))
  const isBonusRow = (r: Row) => isBonusProduct(prodOf(r))
  // Итоги по бонусу для подсказки продавцу: сколько вернуть соседу и как делится бонус.
  const bonusRowsCart = rows.filter(isBonusRow)
  const bonusToAgent = bonusRowsCart.reduce((s, r) => s + (Number(r.bonusCost) || 0) * Number(r.qty), 0)
  const bonusSum = bonusRowsCart.reduce((s, r) => s + Math.max(0, (Number(r.price) - (Number(r.bonusCost) || 0)) * Number(r.qty)), 0)
  const bonusHq = Math.round(bonusSum * 0.5)
  // Себестоимость чека (закуп priceIn по товарам) — для скрытого «глазка». Изделия/см считает lineAmount.
  const totalCost = rows.reduce((s, r) => { const p = byName[norm(r.name1c)] || products.find((x: any) => x.id === r.productId); return s + lineAmount({ name: r.name1c, qty: r.qty, price: (Number((p as any)?.orgCost) || Number((p as any)?.priceIn)) || 0, widthCm: r.widthCm }) }, 0)
  const margin = net - totalCost
  const cashN = num(pay.cash), kaspiN = num(pay.kaspi), qrN = num(pay.qr)
  const debtN = Math.max(0, net - cashN - kaspiN - qrN)
  const client = cags.find(c => c.id === contactId)
  const noPrice = rows.some(r => !r.price)

  function patchRow(key: string, patch: Partial<Row>) { setRows(rs => rs.map(r => r.key === key ? { ...r, ...patch } : r)) }
  // СУММУ СТРОКИ ВПИСЫВАЕМ РУКАМИ (как в накладной): вписал сумму → цена = сумма ÷ кол-во
  // (у изделия ещё ÷ см — цена там за см). Правишь кол-во/цену → сумма считается обратно.
  const r2 = (v: number) => Math.round(v * 100) / 100
  // Цена из суммы — с 6 знаками (колонка price numeric(18,6)): 25 200 ÷ 24 ÷ 19 = 55,263158,
  // и обратно сумма даёт ровно 25 200. С двумя знаками (55,26) выходило 25 198,56.
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6
  const priceFromAmt = (amount: number, qty: number, name: string, widthCm?: number | null) => {
    const cm = isIzdelie(name) && Number(widthCm) > 0 ? Number(widthCm) : 1
    const base = (Number(qty) || 0) * cm
    return base > 0 ? r6(amount / base) : 0
  }
  // Что показать в поле суммы: пока кассир печатает — его ввод, иначе посчитанную сумму.
  const amtView = (draft: string | undefined, sum: number) => (draft !== undefined ? draft : String(r2(sum)))

  // БЫСТРАЯ ОПЛАТА — В ДВА КАСАНИЯ (правило владельца 25.11.2026: «кнопки иногда неправильно работают — сразу
  // пробивается»). Первое касание кнопки способа (Нал / Каспи / QR / В долг / В долг → Адал Строй) чек НЕ
  // пробивает: на месте кнопок встаёт вопрос «Пробить чек: Каспи · 38 400 ₸?» с «✕ Нет» и «✓ Да, пробить».
  // Раньше задел кнопку пальцем при прокрутке — и чек уже пробит не тем способом (а «В долг → Адал Строй»
  // одним касанием вешал долг на головного). Проверки (цена, покупатель, сосед) — ДО вопроса.
  function askClient() {
    setShowClient(true); setNeedClient(true); setTimeout(() => setNeedClient(false), 2600)
    showMsg('⚠ Сначала выберите покупателя')
  }
  function quickPay(how: 'cash' | 'kaspi' | 'qr' | 'debt' | 'head') {
    if (busyRef.current || !rows.length) return
    if (noPrice) { showMsg('⚠ Есть позиции без цены — впишите цену в чеке'); return }
    if (how === 'head') { if (!hqBridge) { showMsg('⚠ Контрагент «Адал Строй» (головной) не найден'); return } }
    else if (!contactId) { askClient(); return }
    const badBonus = bonusRowsCart.find(r => !(Number(r.bonusCost) > 0) || !r.bonusAgentId)
    if (badBonus) { showMsg(`⚠ ${badBonus.name1c}: укажите цену соседа и у кого взяли`); return }
    askAt.current = Date.now(); setPayOpen(false); setAsk(how)
  }
  async function confirmPay() {
    const how = ask
    if (!how || busyRef.current) return
    if (Date.now() - askAt.current < 500) return   // это второй тап двойного нажатия по кнопке способа, а не «да»
    if (how === 'head') await sellDebtToHead()
    else await doSell({ cash: how === 'cash' ? net : 0, kaspi: how === 'kaspi' ? net : 0, qr: how === 'qr' ? net : 0, change: 0, changeFrom: '' })
    setAsk(null)
  }
  const askLabel = ask === 'cash' ? '💵 Наличка' : ask === 'kaspi' ? 'Каспи' : ask === 'qr' ? 'QR' : ask === 'debt' ? 'В ДОЛГ' : ask === 'head' ? '🏢 В долг → Адал Строй' : ''
  const askCol = ask === 'debt' ? '#c0532a' : ask === 'head' ? '#7a3aaa' : GREEN
  const buyerName = cags.find((c: any) => c.id === contactId)?.name || ''
  useEffect(() => { if (!rows.length) setAsk(null) }, [rows.length])

  async function doSell(p?: { cash: number; kaspi: number; qr: number; change: number; changeFrom: string }) {
    if (busyRef.current) return   // чек уже пробивается — второе нажатие не считается
    if (!rows.length) { showMsg('⚠ Чек пустой'); return }
    if (noPrice) { showMsg('⚠ Есть позиции без цены'); return }
    const body = p || { cash: cashN, kaspi: kaspiN, qr: qrN, change: num(pay.change), changeFrom: pay.changeFrom }
    // Покупатель обязателен для ЛЮБОГО чека (без контрагента чек не пробиваем).
    if (!contactId) { askClient(); return }
    // Смешанная оплата («⋯»): на кнопке стоит полная сумма чека, а недовнесённое молча уходило в долг —
    // не вписал суммы и нажал «Продать», и весь чек уже в долге. Теперь остаток в долг называем и спрашиваем.
    if (!p && debtN > 0.005 && !confirm(`Внесено ${money(net - debtN)} ₸ из ${money(net)} ₸.\n\nОстаток ${money(debtN)} ₸ уйдёт В ДОЛГ на «${buyerName}». Пробить чек?`)) return
    // Бонусный товар без цены соседа или без самого соседа проводить нельзя: он пошёл бы
    // как обычная продажа — списался бы наш склад, которого по этому товару нет.
    const badBonus = bonusRowsCart.find(r => !(Number(r.bonusCost) > 0) || !r.bonusAgentId)
    if (badBonus) { showMsg(`⚠ ${badBonus.name1c}: укажите цену соседа и у кого взяли`); return }
    if (!checkKey.current) checkKey.current = newKey()
    busyRef.current = true; setBusy(true)
    const r = await sellCheck({
      uid: user.id, contactId: contactId || undefined, date: wd(),
      sellerId: seller?.id, seller: seller?.name, clientCode, clientKey: checkKey.current,
      discountSum: discSum, discountPct: discPctN,
      ...body,
      positions: rows.map(x => ({ productId: x.productId, name1c: x.name1c, oral: x.oral, qty: x.qty, unit: x.unit, price: x.price, widthCm: x.widthCm, bonusCost: x.bonusCost || undefined, bonusAgentId: x.bonusAgentId || undefined })),
    })
    busyRef.current = false; setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось пробить чек') + ' — чек остался в кассе, нажмите ещё раз'); return }
    checkKey.current = ''
    setRows([]); setPay({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }); setDisc({ mode: 'sum', val: '' }); setContactId(''); setClientCode(''); setPayOpen(false)
    // Сообщение — СРАЗУ: раньше оно ждало перезагрузки списков (секунды), чек с экрана уже пропал, а «пробит»
    // ещё не написано — кассир не понимал, прошёл ли чек.
    // repeated — сервер нашёл этот чек уже пробитым (прошлый ответ потерялся по связи): второго не создал.
    showMsg(r.repeated
      ? `✓ Этот чек уже был пробит${r.number ? ` (${r.number})` : ''} · ${money(r.total || total)} ₸ — второй раз не пробиваю`
      : `💵 Чек пробит${r.number ? ` (${r.number})` : ''} · ${money(r.total || total)} ₸${r.debt ? ` · долг ${money(r.debt)}` : ''}`)
    await load(); loadStock()
  }

  // Долг НА ГОЛОВНОГО (Адал Строй): чек в долг на мост-контрагент головного — его дебиторка
  // гасит долг магазина перед головным (сразу, на отпускную сумму). Склад/оплаты как обычный долг.
  async function sellDebtToHead() {
    if (busyRef.current) return
    if (!rows.length) { showMsg('⚠ Чек пустой'); return }
    if (noPrice) { showMsg('⚠ Есть позиции без цены'); return }
    if (!hqBridge) { showMsg('⚠ Контрагент «Адал Строй» (головной) не найден'); return }
    if (!checkKey.current) checkKey.current = newKey()
    busyRef.current = true; setBusy(true)
    const r = await sellCheck({
      uid: user.id, contactId: hqBridge.id, sellerId: seller?.id, seller: seller?.name, clientCode, clientKey: checkKey.current, date: wd(),
      discountSum: discSum, discountPct: discPctN, cash: 0, kaspi: 0, qr: 0, change: 0, changeFrom: '',
      positions: rows.map(x => ({ productId: x.productId, name1c: x.name1c, oral: x.oral, qty: x.qty, unit: x.unit, price: x.price, widthCm: x.widthCm, bonusCost: x.bonusCost || undefined, bonusAgentId: x.bonusAgentId || undefined })),
    })
    busyRef.current = false; setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось') + ' — чек остался в кассе'); return }
    checkKey.current = ''
    setRows([]); setPay({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }); setDisc({ mode: 'sum', val: '' }); setContactId(''); setClientCode(''); setPayOpen(false)
    showMsg(`🏢 Долг на Адал Строй · ${money(net)} ₸ — долг магазина уменьшен`)
    await load(); loadStock()
  }

  // Остаток к возврату по позиции = продано − уже возвращено.
  const retRemain = (o: any, p: any) => Number(p.qty) - Number((o.returnedByPos || {})[p.id] || 0)
  // Возврат: открыть шторку по чеку (все ещё не возвращённые позиции отмечены на полный остаток).
  // Цена возврата по умолчанию = СЕБЕСТОИМОСТЬ единицы (у изделия — за см, как цена продажи).
  // Нет себестоимости (0) — откат на цену продажи, иначе приняли бы товар за 0.
  const costPriceOf = (p: any) => {
    const perUnit = Number(p.unitCost) || 0
    const cm = Number(p.widthCm) || 0
    const asPrice = isIzdelie(p.name1c || p.oral) && cm > 0 ? perUnit / cm : perUnit
    return asPrice > 0 ? Math.round(asPrice * 100) / 100 : Number(p.price) || 0
  }
  const retPriceOf = (p: any) => { const v = retPrice[p.id]; return v === undefined || v === '' ? costPriceOf(p) : num(v) }
  function openReturn(o: any) {
    const sel = new Set<string>(); const qty: Record<string, number> = {}
    for (const p of (o.positions || [])) { const rem = retRemain(o, p); if (rem > 0) { sel.add(p.id); qty[p.id] = rem } }
    setRetFor(o); setRetSel(sel); setRetQty(qty); setRetPrice({})
    setRetAcc(payAccOf(o))   // счёт по способу оплаты чека (нал → касса, каспи → GOLD, QR → банк)
  }
  // Каким счётом платили чек — тем и возвращаем. Смешанная — берём счёт с большей суммой.
  function payAccOf(o: any) {
    const find = (re: RegExp) => accounts.find((a: any) => re.test(String(a.name || '').toLowerCase()))?.id || ''
    const opts = [
      { sum: Number(o?.paidCash) || 0, id: find(/налич|касса/) },
      { sum: Number(o?.paidKaspi) || 0, id: find(/kaspi|касп/) },
      { sum: Number(o?.paidQr) || 0, id: find(/банк/) },
    ].filter(x => x.sum > 0 && x.id).sort((a, b) => b.sum - a.sum)
    return opts[0]?.id || ''   // чек в долг — счёт не подставляем (возврат гасит долг)
  }
  // Инкассация: отправить сумму со счёта филиала в QR-счёт головного.
  function openEnc() { setEncAcc(accounts[0]?.id || ''); setEncAmt(''); setEncOpen(true) }
  async function doEncashment() {
    const amt = num(encAmt)
    if (!encAcc) { showMsg('⚠ Выберите счёт'); return }
    if (amt <= 0) { showMsg('⚠ Сумма больше 0'); return }
    setBusy(true)
    const r = await encashment({ uid: user.id, fromAccountId: encAcc, amount: amt })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setEncOpen(false); setEncAmt('')
    showMsg(`🏦 Инкассировано ${money(amt)} ₸ → ${r.headQR || 'головной'}`)
  }

  // 🔄 Перевод между своими счетами (нал ⇄ каспи ⇄ QR): деньги остаются в магазине,
  // долг перед головным не меняется. Проводится рабочей датой кассы.
  async function doMoveMoney() {
    const amt = num(encAmt)
    if (!encAcc || !encTo) { showMsg('⚠ Выберите оба счёта'); return }
    if (encAcc === encTo) { showMsg('⚠ Счета должны быть разные'); return }
    if (amt <= 0) { showMsg('⚠ Сумма больше 0'); return }
    setBusy(true)
    const r: any = await moveMoney({ uid: user.id, fromAccountId: encAcc, toAccountId: encTo, amount: amt, date: workDate })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setEncOpen(false); setEncAmt('')
    showMsg(`🔄 ${money(amt)} ₸: ${r.from} → ${r.to}`)
  }

  // Отмена продажи: товар на склад, деньги снимаются, чек аннулируется (для ошибок).
  async function doCancelSale(o: any) {
    const qrPaid = Number(o.paidQr || 0) > 0
    if (!confirm('Точно удалить чек № ' + (o.docNumber || o.id) + ' на ' + money(cardTotal(o)) + ' ₸?\n\nТовар вернётся на склад, оплата снимется со счёта' + (qrPaid ? ' (QR — и у головного)' : '') + '. Чек исчезнет из журнала, вернуть его нельзя — только пробить заново.')) return
    setBusy(true)
    const r = await cancelStoreSale({ uid: user.id, cardId: o.id })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setViewChk(null); await load(); loadStock(); showMsg('✓ Чек удалён')
  }
  function toggleRetPos(id: string) {
    setRetSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  }
  function setRetQ(id: string, v: number, max: number) {
    setRetQty(m => ({ ...m, [id]: Math.max(0, Math.min(v, max)) }))
  }
  async function doReturn() {
    if (!retFor) return
    if (!retAcc) { showMsg('⚠ Выберите счёт возврата'); return }
    const posById = new Map<string, any>((retFor.positions || []).map((p: any) => [p.id, p]))
    const items = Array.from(retSel)
      .map(id => ({ posId: id, qty: retQty[id] || 0, price: retPriceOf(posById.get(id) || {}) }))
      .filter(i => i.qty > 0)
    if (items.length === 0) { showMsg('⚠ Отметьте позиции и кол-во к возврату'); return }
    setBusy(true)
    const r = await returnSale({ uid: user.id, cardId: retFor.id, items, accountId: retAcc, date: wd() })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setRetFor(null); await load(); loadStock(); loadFr()   // возврат по чеку сразу встаёт строкой в журнале дня
    showMsg(`↩ Возврат ${r.number || ''} · ${money(r.returned || 0)} ₸${r.refund ? ` · со счёта ${money(r.refund)}` : ''}`)
  }

  // ── ОБМЕН ПО ЧЕКУ ──────────────────────────────────────────────────────────
  // Покупатель принёс товар и берёт другой. Исходный чек не трогаем: сданное уходит
  // возвратной накладной на склад, выданное — расходной, деньги не двигаются,
  // поэтому сумма сданного и выданного должна совпасть.
  function openExchange(o: any) {
    setExFor(o); setExSel(new Set()); setExQty({}); setExOut([])
  }
  function toggleExPos(id: string, rem: number) {
    setExSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else { n.add(id); setExQty(m => ({ ...m, [id]: m[id] || rem })) } return n })
  }
  const setExQ = (id: string, v: number, max: number) => setExQty(m => ({ ...m, [id]: Math.max(0, Math.min(v, max)) }))
  const exOutSum = (rows: any[]) => rows.reduce((s, r) => s + lineAmount({ name: r.name1c, qty: num(r.qty), price: num(r.price), widthCm: r.widthCm != null ? num(r.widthCm) : undefined }), 0)
  async function doExchange() {
    if (!exFor) return
    const back = Array.from(exSel).map(id => ({ posId: id, qty: exQty[id] || 0 })).filter(i => i.qty > 0)
    if (!back.length) { showMsg('⚠ Отметьте, что покупатель сдаёт'); return }
    const out = exOut.filter(r => String(r.name1c || '').trim() && num(r.qty) > 0)
    if (!out.length) { showMsg('⚠ Добавьте товар, который выдаёте'); return }
    setBusy(true)
    const r = await exchangeCheck({
      uid: user.id, cardId: exFor.id, back,
      out: out.map(x => ({ productId: x.productId, name1c: x.name1c, qty: num(x.qty), unit: x.unit || 'шт', price: num(x.price), widthCm: x.widthCm != null ? num(x.widthCm) : undefined })),
    })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setExFor(null); await load(); loadStock()
    showMsg(`🔄 Обмен проведён · ${money(r.sum || 0)} ₸ · ${r.retNumber || ''} → ${r.saleNumber || ''}`)
  }

  // Отложить текущий заказ: запоминаем состав, покупателя, код и скидку; касса очищается.
  function holdCurrent() {
    if (!rows.length) { showMsg('⚠ Чек пустой'); return }
    const h = { id: 'h' + Date.now(), ts: Date.now(), rows, contactId, clientCode, disc, seller: seller?.name || '', key: checkKey.current }
    checkKey.current = ''
    const next = [h, ...readHold()]
    writeHold(next); setHolds(next)
    setRows([]); setContactId(''); setClientCode(''); setDisc({ mode: 'sum', val: '' }); setPay({ cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }); setPayOpen(false)
    showMsg('⏸ Заказ отложен')
  }
  // Вернуть отложенный в кассу (текущий непустой чек сначала откладываем, чтобы не потерять).
  function resumeHold(h: any) {
    if (rows.length) holdCurrent()
    setRows(h.rows || []); setContactId(h.contactId || ''); setClientCode(h.clientCode || '')
    setDisc(h.disc || { mode: 'sum', val: '' }); checkKey.current = h.key || ''
    const next = readHold().filter((x: any) => x.id !== h.id)
    writeHold(next); setHolds(next); setHoldOpen(false); setCheckExpanded(true)
    showMsg('▶ Заказ в кассе — можно оплатить')
  }
  function dropHold(id: string) { const next = readHold().filter((x: any) => x.id !== id); writeHold(next); setHolds(next) }
  useEffect(() => { setHolds(readHold()) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── ЧЕРНОВИК ЧЕКА (правило владельца 25.11.2026: «если случайно закрыл — сохрани как черновик») ──
  // Набранный чек жил только в памяти страницы: закрыл вкладку, обновил страницу, телефон выгрузил браузер —
  // и чек пропал. Теперь каждая правка (состав, покупатель, код, скидка, суммы оплаты) сразу пишется на
  // устройство. Открыл кассу снова — чек стоит как был. «Очистить» тоже не выбрасывает: чек ложится
  // черновиком (один, последний) и возвращается кнопкой «↩ Вернуть», пока не начали новый.
  const DRAFT_KEY = `u2b_draft_${user.orgId}`
  const emptyPay = { cash: '', kaspi: '', qr: '', change: '', changeFrom: '' }
  const readDraft = (): any | null => { try { const v = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); return v && Array.isArray(v.rows) && v.rows.length ? v : null } catch { return null } }
  const writeDraft = (v: any | null) => { try { if (v) localStorage.setItem(DRAFT_KEY, JSON.stringify(v)); else localStorage.removeItem(DRAFT_KEY) } catch { /* приватный режим */ } }
  const newKey = () => { try { return crypto.randomUUID() } catch { return 'k' + Date.now() + '-' + Math.round(Math.random() * 1e9) } }
  function applyDraft(d: any) {
    setRows(d.rows || []); setContactId(d.contactId || ''); setClientCode(d.clientCode || '')
    setDisc(d.disc || { mode: 'sum', val: '' }); setPay({ ...emptyPay, ...(d.pay || {}) })
    checkKey.current = d.key || ''; setDraft(null)
  }
  function clearCheck() {
    if (!rows.length) return
    const d = { rows, contactId, clientCode, disc, pay, key: checkKey.current, ts: Date.now(), cleared: true }
    writeDraft(d); setDraft(d); checkKey.current = ''
    setRows([]); setContactId(''); setClientCode(''); setDisc({ mode: 'sum', val: '' }); setPay(emptyPay); setPayOpen(false); setAsk(null)
    showMsg('🗒 Чек убран в черновик — вернуть можно кнопкой сверху')
  }
  // запись: стоит ВЫШЕ восстановления — при первом показе она ещё выключена и не сотрёт то, что лежит на устройстве
  useEffect(() => {
    if (!draftOn.current) return
    if (rows.length) {
      if (!checkKey.current) checkKey.current = newKey()
      writeDraft({ rows, contactId, clientCode, disc, pay, key: checkKey.current, ts: Date.now() })
      if (draft) setDraft(null)
    } else if (!draft) { writeDraft(null); checkKey.current = '' }
  }, [rows, contactId, clientCode, disc, pay]) // eslint-disable-line react-hooks/exhaustive-deps
  // восстановление при открытии кассы: свежий незакрытый чек (до 12 ч) встаёт сам, старый или очищенный — плашкой
  useEffect(() => {
    const d = readDraft()
    if (d && !d.cleared && Date.now() - (Number(d.ts) || 0) < 12 * 3600 * 1000) {
      applyDraft(d); showMsg(`↩ Незакрытый чек восстановлен · ${d.rows.length} поз.`)
    } else if (d) setDraft(d)
    const t = setTimeout(() => { draftOn.current = true }, 0)
    return () => clearTimeout(t)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── ПРАВКА ЧЕКА: кол-во, цена, состав и счета оплаты (без возврата/перепробития) ──
  function openEdit(o: any) {
    setEditFor(o)
    setEditRows((o.positions || []).map((p: any) => ({
      posId: p.id, productId: p.productId || undefined, name1c: p.name1c || p.oral,
      qty: String(Number(p.qty)), price: String(Number(p.price) || 0), unit: p.unit || 'шт',
      widthCm: p.widthCm != null ? Number(p.widthCm) : undefined,
    })))
    setEditPay({ cash: String(Number(o.paidCash) || ''), kaspi: String(Number(o.paidKaspi) || ''), qr: String(Number(o.paidQr) || '') })
    setEditDisc(String(Number(o.discountSum) || ''))
  }
  const editTotal = editRows.reduce((s, r) => s + lineAmount({ name: r.name1c, qty: num(r.qty), price: num(r.price), widthCm: r.widthCm }), 0)
  const editNet = Math.max(0, editTotal - num(editDisc))
  async function saveEdit() {
    if (!editFor) return
    const positions = editRows.filter(r => num(r.qty) > 0).map(r => ({ posId: r.posId, productId: r.productId, name1c: r.name1c, qty: num(r.qty), unit: r.unit, price: num(r.price), widthCm: r.widthCm }))
    if (!positions.length) { showMsg('⚠ В чеке должна остаться хотя бы одна позиция'); return }
    setBusy(true)
    const r = await editCheck({ uid: user.id, cardId: editFor.id, positions, cash: num(editPay.cash), kaspi: num(editPay.kaspi), qr: num(editPay.qr), discountSum: num(editDisc) })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось изменить чек')); return }
    setEditFor(null); await load(); loadStock()
    showMsg(`✏️ Чек изменён${r.number ? ' · ' + r.number : ''} · ${money(r.total || editNet)} ₸${r.debt ? ' · долг ' + money(r.debt) : ''}`)
  }

  // Открыть погашение долга (шторка со смешанной оплатой): по умолчанию весь остаток на 1-й счёт.
  function openRepay(o: any) {
    setRepayFor(o)
    setRepayDate(localDay())
    setRepaySplit(accounts[0] ? { [accounts[0].id]: String(Math.round(checkDebt(o))) } : {})
  }
  async function doRepaySubmit() {
    if (!repayFor) return
    const splits = accounts.map((a: any) => ({ accountId: a.id, amount: num(repaySplit[a.id] || '') })).filter(s => s.amount > 0)
    if (!splits.length) { showMsg('⚠ Впишите сумму хотя бы на один счёт'); return }
    setBusy(true)
    const r = await payDebt({ uid: user.id, cardId: repayFor.id, splits, date: repayDate })
    setBusy(false)
    if (!r.ok) { showMsg('⚠ ' + (r.error || 'Не удалось')); return }
    setRepayFor(null); await load()
    showMsg(`✓ Погашено ${money(r.paid || 0)} ₸${repayDate !== localDay() ? ' (' + repayDate + ')' : ''}${r.debtLeft ? ` · остаток долга ${money(r.debtLeft)}` : ''}`)
  }

  // ── «ИЗМЕНИТЬ ОПЛАТУ» ЧЕКА (слово владельца 05.12.2026) ──
  // Деньги приняли не на тот счёт: окно показывает, как они приняты, и даёт разложить ту же сумму по счетам заново.
  // Счета окна: счета кассы + счёт из старой оплаты, которого в списке уже нет (архивный) — чтобы сумма сходилась.
  const peAccs = (g: CheckPayGroup) => [...accounts, ...g.rows.filter(r => !accounts.some((a: any) => a.id === r.accountId)).map(r => ({ id: r.accountId, name: r.account }))]
  const peSum = (g: CheckPayGroup) => Math.round(peAccs(g).reduce((s: number, a: any) => s + num((peVals[g.key] || {})[a.id] || ''), 0) * 100) / 100
  const peChanged = (g: CheckPayGroup) => peAccs(g).some((a: any) => Math.abs(num((peVals[g.key] || {})[a.id] || '') - (g.rows.find(r => r.accountId === a.id)?.amount || 0)) > 0.005)
  const peNew = (g: CheckPayGroup) => peAccs(g).map((a: any) => ({ accountId: a.id as string, account: a.name as string, amount: num((peVals[g.key] || {})[a.id] || '') })).filter(x => x.amount > 0)
  const peText = (rows: { account: string; amount: number }[]) => rows.map(r => `${r.account} ${money(r.amount)}`).join(' + ') || '—'
  const dmyOf = (d: string) => String(d || '').split('-').reverse().join('.')
  async function openPayEdit(o: any) {
    peCard.current = o.id
    setPeFor(o); setPeData(null); setPeErr(''); setPeAsk(false); setPeVals({})
    const r = await checkPayments(o.id, user.id)
    if (peCard.current !== o.id) return   // окно уже закрыли или открыли другой чек
    if (!r.ok) { setPeErr(r.error || 'нет ответа сервера'); return }
    const v: Record<string, Record<string, string>> = {}
    for (const g of r.groups) { v[g.key] = {}; for (const x of g.rows) v[g.key][x.accountId] = String(x.amount) }
    setPeVals(v); setPeData({ groups: r.groups, locked: r.locked })
  }
  function closePayEdit() { peCard.current = ''; setPeFor(null); setPeAsk(false) }
  async function confirmPayEdit() {
    if (!peFor || !peData || peLock.current) return
    if (Date.now() - peAskAt.current < 500) return   // второй тап двойного нажатия — не ответ «да»
    const groups = peData.groups.filter(peChanged).map(g => ({ key: g.key, splits: peNew(g).map(x => ({ accountId: x.accountId, amount: x.amount })) }))
    if (!groups.length) return
    peLock.current = true; setBusy(true)
    const r = await changeCheckPayments({ uid: user.id, cardId: peFor.id, groups })
    peLock.current = false; setBusy(false)
    if (!r.ok) { setPeAsk(false); showMsg('⚠ ' + (r.error || 'Не удалось изменить оплату')); return }
    closePayEdit(); await load()
    showMsg(`✓ Оплата изменена${r.trimmed ? ` · инкассация QR головному уменьшена на ${money(r.trimmed)} ₸` : ''}`)
  }

  const sold = checks.filter((o: any) => o.prodPhase === 'sold' || o.linkedDocId)
  const debtChecks = sold.filter((o: any) => checkDebt(o) > 0.5).sort((a: any, b: any) => new Date(b.delivered || b.createdAt).getTime() - new Date(a.delivered || a.createdAt).getTime())
  const debtTotal = debtChecks.reduce((s: number, o: any) => s + checkDebt(o), 0)
  // Поиск по коду чека (последние цифры телефона) или номеру — ищет по ВСЕМ дням:
  // клиент приходит на возврат через неделю и называет код, день искать не нужно.
  const chkQn = chkQ.trim().toLowerCase()
  const soldDay = chkQn
    ? sold.filter((o: any) => String(o.clientCode || '').includes(chkQn) || String(o.docNumber || o.id).toLowerCase().includes(chkQn))
        .sort((a: any, b: any) => new Date(b.delivered || b.createdAt).getTime() - new Date(a.delivered || a.createdAt).getTime()).slice(0, 50)
    : sold.filter((o: any) => localDay(o.delivered || o.createdAt) === checksDay)
  // Лента дня: чеки и «прочий доход» вперемешку по времени (операция без товара —
  // такая же строка журнала, со своим номером ПД-…).
  const tsOf = (v: any) => { const x = String(v || ''); const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(x) ? x : x.replace(' ', 'T') + 'Z'); return isFinite(d.getTime()) ? d.getTime() : 0 }
  const dayFeed = [
    ...soldDay.map((o: any) => ({ kind: 'check' as const, t: tsOf(o.delivered || o.createdAt), o })),
    ...(chkQn ? [] : oiDay.rows.map((r: any) => ({ kind: 'oi' as const, t: tsOf(r.ts), r }))),
    ...(chkQn ? [] : frDay.rows.map((d: any) => ({ kind: 'fr' as const, t: tsOf(d.ts), d }))),
  ].sort((a, b) => b.t - a.t)

  const daySum = soldDay.reduce((s: number, o: any) => s + cardTotal(o), 0)
  const soldToday = sold.filter((o: any) => localDay(o.delivered || o.createdAt) === localDay())
  const todaySum = soldToday.reduce((s: number, o: any) => s + cardTotal(o), 0)
  // В шапке — итог РАБОЧЕГО дня: при задней дате кассир должен видеть тот день, а не сегодня.
  const headSum = backdated ? sold.filter((o: any) => localDay(o.delivered || o.createdAt) === workDate).reduce((s: number, o: any) => s + cardTotal(o), 0) : todaySum

  // Строки чека (для превью/текста/печати): имя, кол-во, цена, сумма, см (для изделий).
  function rLines(o: any) {
    return (o.positions || []).map((p: any) => {
      const nm = p.name1c || p.oral || ''
      const qty = Number(p.qty) || 0, price = Number(p.price) || 0
      const sum = lineAmount({ name: p.name1c || p.oral, qty, price, widthCm: p.widthCm })
      const cm = (p.widthCm && isIzdelie(p.name1c || p.oral)) ? ` ${p.widthCm}см` : ''
      return { nm, qty, price, sum, cm }
    })
  }
  // Текст чека для отправки в WhatsApp (* = жирный в WhatsApp).
  function receiptText(o: any) {
    const disc = Number(o.discountSum) || 0, total = cardTotal(o)
    const buyer = o.toName || o.contactName || o.fromName || 'Розница'
    const L: string[] = [`🧾 *${orgName || 'ЧЕК'}*`, `Чек № ${o.docNumber || o.id}`, fmtDateTime(o.delivered || o.createdAt), `Продавец: ${o.seller || '—'}`, `Покупатель: ${buyer}`, '--------------------------------']
    for (const r of rLines(o)) { L.push(r.nm); L.push(`  ${r.qty}${r.cm} × ${money(r.price)} = ${money(r.sum)}`) }
    L.push('--------------------------------')
    if (disc > 0) L.push(`Скидка: -${money(disc)}`)
    L.push(`*ИТОГО: ${money(total)} ₸*`)
    L.push(`Оплата: ${payLabel(o)}`)
    L.push('Спасибо за покупку!')
    return L.join('\n')
  }
  const sendWhatsApp = (o: any) => window.open('https://wa.me/?text=' + encodeURIComponent(receiptText(o)), '_blank')

  // Печать/отправка чека — узкий термо-формат (72 мм), открывается print-окно.
  function printCheck(o: any) {
    const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const disc = Number(o.discountSum) || 0
    const total = cardTotal(o)
    const dt = fmtDateTime(o.delivered || o.createdAt)
    const buyer = o.toName || o.contactName || o.fromName || 'Розница'
    const lines = (o.positions || []).map((p: any) => {
      const nm = p.name1c || p.oral || ''
      const qty = Number(p.qty) || 0, price = Number(p.price) || 0
      const sum = lineAmount({ name: p.name1c || p.oral, qty, price, widthCm: p.widthCm })
      const cm = (p.widthCm && isIzdelie(p.name1c || p.oral)) ? ` ${p.widthCm}см` : ''
      return `<tr class="nm"><td colspan="2">${esc(nm)}</td></tr><tr class="sub"><td>${qty}${cm} × ${money(price)}</td><td class="r">${money(sum)}</td></tr>`
    }).join('')
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Чек ${esc(o.docNumber || o.id)}</title><style>
      @page{size:72mm auto;margin:0}*{box-sizing:border-box}
      body{width:72mm;margin:0;padding:8px 9px;font-family:'Courier New',monospace;font-size:12px;color:#000}
      h1{font-size:15px;margin:0 0 3px;text-align:center}.c{text-align:center}.b{font-weight:bold}.muted{font-size:11px;color:#000}
      hr{border:none;border-top:1px dashed #000;margin:7px 0}
      table{width:100%;border-collapse:collapse}td{padding:1px 0;vertical-align:top}
      .r{text-align:right;white-space:nowrap}.nm td{padding-top:4px;font-weight:bold}.sub td{font-size:11px}
      .tot td{font-size:15px;font-weight:bold;padding-top:3px}
      @media print{.noprint{display:none}}
      .noprint{text-align:center;margin-top:12px}.noprint button{font-size:13px;padding:8px 16px;margin:0 4px;border:1px solid #888;border-radius:8px;background:#fff;cursor:pointer}
    </style></head><body>
      <h1>${esc(orgName || 'ЧЕК')}</h1>
      <div class="c b">Чек № ${esc(o.docNumber || o.id)}</div>
      <div class="c muted">${esc(dt)}</div>
      <hr>
      <div class="muted">Продавец: ${esc(o.seller || '—')}</div>
      <div class="muted">Покупатель: ${esc(buyer)}</div>
      <hr>
      <table>${lines}</table>
      <hr>
      ${disc > 0 ? `<table><tr><td>Скидка</td><td class="r">-${money(disc)}</td></tr></table>` : ''}
      <table><tr class="tot"><td>ИТОГО</td><td class="r">${money(total)} ₸</td></tr></table>
      <div class="muted">Оплата: ${esc(payLabel(o))}</div>
      <hr>
      <div class="c muted">Спасибо за покупку!</div>
      <div class="noprint"><button onclick="window.print()">🖨 Печать</button><button onclick="window.close()">Закрыть</button></div>
    </body></html>`
    const w = window.open('', '_blank', 'width=360,height=640')
    if (!w) { showMsg('Разрешите всплывающие окна для печати'); return }
    w.document.write(html); w.document.close(); w.focus()
    setTimeout(() => { try { w.print() } catch { } }, 350)
  }

  const inp = { padding: '9px 10px', borderRadius: 9, border: '1.5px solid #e6e2dc', fontSize: 15, fontWeight: 700, textAlign: 'right' as const, fontFamily: 'inherit', boxSizing: 'border-box' as const, width: '100%' }
  // Высота, которую резервируем под чек-шторку: свёрнута — узкая полоска (видно каталог).
  const checkH = rows.length ? (checkExpanded ? (payOpen ? 422 : 306) : 66) : 0

  // Экран выбора продавца: показывается при первом заходе с этого телефона и по кнопке «сменить».
  if (sellerReady && (!seller || pickSeller)) {
    return (
      <div className="sp-root" style={{ minHeight: '100vh', background: BG, fontFamily: "'Golos Text', system-ui, sans-serif" }}>
        <div style={{ background: DARK, color: '#fff', padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 22 }}>🏪</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 15 }}>Кто за кассой?</div>
            <div style={{ fontSize: 12, color: '#b8b1a6' }}>{orgName || user.name}</div>
          </div>
          {seller && <button onClick={() => setPickSeller(false)} style={{ background: '#3a3630', border: 'none', color: '#d8d2c8', borderRadius: 8, padding: '7px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Отмена</button>}
        </div>
        <div style={{ padding: 16, maxWidth: 520, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {staff.length === 0 && (
            <div style={{ background: '#fff', borderRadius: 12, padding: 24, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc', color: '#8a8377' }}>
              Продавцы ещё не заведены — добавьте сотрудников филиала в админке (Сотрудники).
            </div>
          )}
          {staff.map((e: any) => {
            const on = seller?.id === e.id
            return (
              <button key={e.id} onClick={() => chooseSeller({ id: e.id, name: e.name })} style={{ border: on ? 'none' : '1.5px solid #e6e2dc', background: on ? PRIMARY : '#fff', color: on ? '#fff' : DARK, borderRadius: 14, padding: '20px 18px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 19, fontWeight: 800, textAlign: 'left', display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ fontSize: 24 }}>👤</span>
                <span style={{ flex: 1 }}>{e.name}</span>
                {e.position && <span style={{ fontSize: 12.5, fontWeight: 600, color: on ? '#ffe8de' : '#8a8377' }}>{e.position}</span>}
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <div className="sp-root" style={{ minHeight: '100vh', background: BG, fontFamily: "'Golos Text', system-ui, sans-serif" }}>
      {/* шапка */}
      <div style={{ background: DARK, color: '#fff', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, position: 'sticky', top: 0, zIndex: 60 }}>
        <span style={{ fontSize: 20 }}>🏪</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 14.5 }}>Касса магазина</div>
          <button onClick={() => setPickSeller(true)} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ color: '#f0c8b6', fontWeight: 700 }}>👤 {seller?.name || 'продавец не выбран'}</span>
            <span style={{ color: '#b8b1a6', textDecoration: 'underline' }}>сменить</span>
          </button>
        </div>
        {/* Рабочая дата кассы: чек/возврат/прочий доход лягут на этот день (задним числом). */}
        <div title="Рабочая дата: чек, возврат и прочий доход лягут на этот день" style={{ display: 'flex', alignItems: 'center', gap: 5, background: backdated ? '#5a2c18' : '#2e2b27', border: backdated ? '1.5px solid #d4613a' : '1.5px solid #3a3630', borderRadius: 9, padding: '4px 7px', marginRight: 6 }}>
          <span style={{ fontSize: 12 }}>🗓</span>
          <input type="date" value={workDate} max={localDay()} onChange={e => pickWorkDate(e.target.value)} style={{ background: 'transparent', border: 'none', color: '#fff', fontSize: 12.5, fontFamily: 'inherit', outline: 'none', colorScheme: 'dark', width: 118 }} />
          {backdated && <button onClick={() => pickWorkDate(localDay())} title="Вернуть на сегодня" style={{ fontSize: 10.5, fontWeight: 800, color: '#ffd9c7', background: '#d4613a', border: 'none', borderRadius: 20, padding: '2px 7px', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>задн. {ddmm(workDate)} ✕</button>}
        </div>
        <div style={{ textAlign: 'right', marginRight: 6 }}>
          <div style={{ fontSize: 10.5, color: backdated ? '#ffb48c' : '#b8b1a6' }}>{backdated ? ddmm(workDate) : 'сегодня'}</div>
          <div style={{ fontSize: 13.5, fontWeight: 800 }}>{money(headSum)} ₸</div>
        </div>
        {installPrompt && <button onClick={doInstall} title="Установить кассу как приложение" style={{ background: PRIMARY, border: 'none', color: '#fff', borderRadius: 8, padding: '7px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700, marginRight: 6, whiteSpace: 'nowrap' }}>📲 Установить</button>}
        <button onClick={async () => { await logout(); location.href = '/login' }} style={{ background: '#3a3630', border: 'none', color: '#d8d2c8', borderRadius: 8, padding: '7px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Выйти</button>
      </div>

      {toast && <div style={{ position: 'fixed', top: 66, left: '50%', transform: 'translateX(-50%)', background: DARK, color: '#fff', padding: '10px 16px', borderRadius: 10, fontSize: 13.5, zIndex: 300, maxWidth: '92vw' }}>{toast}</div>}

      {tab === 'order' ? (
        <div style={{ paddingBottom: 74 }}>
          {/* Заказ товара у головного — тот же «Кабинет заказчика» (ClientApp), встроен вкладкой */}
          <ClientApp user={{ id: user.id, name: orgName || user.name, orgId: user.orgId, slug: user.slug }} embedded viewAs />
        </div>
      ) : tab === 'cash' ? (
        <div style={{ paddingBottom: wide ? 24 : 74 + checkH, paddingRight: (wide && rows.length > 0) ? 400 : undefined }}>
          {/* Черновик чека: то, что убрали кнопкой «очистить» (или незакрытый чек старше 12 ч). */}
          {draft && rows.length === 0 && (
            <div data-check-draft style={{ background: '#fff7e8', borderBottom: '1px solid #f0dfbd', padding: '8px 10px', display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#6b5a2e' }}>🗒 Черновик чека · {draft.rows.length} поз. · {money((draft.rows || []).reduce((a: number, r: any) => a + lineAmount({ name: r.name1c, qty: r.qty, price: r.price, widthCm: r.widthCm }), 0))} ₸</div>
                <div style={{ fontSize: 11.5, color: '#9a8a5e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{(draft.rows || []).map((r: any) => r.name1c).join(' · ')}</div>
              </div>
              <button onClick={() => { applyDraft(draft); setCheckExpanded(true); showMsg('↩ Чек возвращён в кассу') }} style={{ border: 'none', background: GREEN, color: '#fff', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>↩ Вернуть</button>
              <button onClick={() => { writeDraft(null); setDraft(null) }} title="Удалить черновик" style={{ border: '1.5px solid #e6d3a8', background: '#fff', color: '#9a8a5e', borderRadius: 9, width: 34, height: 34, cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, flexShrink: 0, padding: 0 }}>✕</button>
            </div>
          )}
          {/* Отложенные заказы — сверху: нажал, выбрал, заказ вернулся в кассу и можно оплатить. */}
          {holds.length > 0 && (
            <div style={{ background: '#f7f3fc', borderBottom: '1px solid #e7ddf3', padding: '7px 10px' }}>
              <button onClick={() => setHoldOpen(v => !v)} style={{ border: 'none', background: 'none', color: '#7a3aaa', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, padding: 0 }}>
                ⏸ Отложенные заказы · {holds.length} {holdOpen ? '▾' : '▸'}
              </button>
              {holdOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 7 }}>
                  {holds.map((h: any) => {
                    const sum = (h.rows || []).reduce((s: number, r: any) => s + lineAmount({ name: r.name1c, qty: r.qty, price: r.price, widthCm: r.widthCm }), 0)
                    const who = cags.find((c: any) => c.id === h.contactId)?.name || 'Розница'
                    return (
                      <div key={h.id} style={{ background: '#fff', borderRadius: 10, padding: '8px 10px', boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{who}{h.clientCode ? ` · код ${h.clientCode}` : ''}</div>
                          <div style={{ fontSize: 11.5, color: '#8a8377' }}>{new Date(h.ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })} · {(h.rows || []).length} поз. · {money(sum)} ₸</div>
                        </div>
                        <button onClick={() => resumeHold(h)} style={{ border: 'none', background: GREEN, color: '#fff', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 800, whiteSpace: 'nowrap' }}>▶ В кассу</button>
                        <button onClick={() => dropHold(h.id)} title="Удалить отложенный" style={{ border: '1.5px solid #e6c9b8', background: '#fff', color: '#c0532a', borderRadius: 9, padding: '8px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5 }}>🗑</button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* ПРОЧИЙ ДОХОД — та же галочка, что в «Расчёте»: деньги без товара.
              Позиции не нужны, склад и накладные не трогаются, прибыль 60/40 с головным. */}
          <div style={{ padding: '8px 10px', background: incMode ? '#f7f3fc' : '#fff', borderBottom: '1px solid #e6e2dc' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input type="checkbox" checked={incMode} onChange={e => setIncMode(e.target.checked)} style={{ width: 18, height: 18, accentColor: '#7a3aaa', cursor: 'pointer' }} />
              <span style={{ fontSize: 13.5, fontWeight: 800, color: incMode ? '#7a3aaa' : DARK }}>➕ Прочий доход</span>
              <span style={{ fontSize: 11.5, color: '#a09889' }}>без товара · {shopSplitLabel(wd())}</span>
            </label>
            {incMode && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 8 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  {([['cash', '💵 Нал', '#e7f6ec', '#19653c'], ['kaspi', 'Каспи', '#eaf1fb', '#15447c'], ['qr', 'QR', '#f3edfb', '#4a2a7a']] as const).map(([k, label, bg, fg]) => (
                    <button key={k} onClick={() => setIncAcc(k)}
                      style={{ flex: 1, border: incAcc === k ? `2px solid ${fg}` : '1.5px solid #e6e2dc', background: incAcc === k ? bg : '#fff', color: incAcc === k ? fg : '#8a8377', borderRadius: 10, padding: '11px 6px', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit' }}>{label}</button>
                  ))}
                </div>
                <input ref={cursorHere} value={incSum} inputMode="decimal" placeholder="сумма" onChange={e => setIncSum(e.target.value.replace(/[^0-9.,]/g, ''))}
                  style={{ ...inp, padding: '13px 12px', fontSize: 21, fontWeight: 800, textAlign: 'right' }} />
                {/* 50/50 ТОЛЬКО ПО ОТМЕТКЕ — обычный делёж 60/40. */}
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: '#6b645b', cursor: 'pointer' }}>
                  <input type="checkbox" checked={incHalf} onChange={e => setIncHalf(e.target.checked)} style={{ width: 16, height: 16, accentColor: '#7a3aaa', cursor: 'pointer' }} />
                  <span>делить <b style={{ color: incHalf ? '#7a3aaa' : DARK }}>{incHalf ? '50/50' : shopSplitLabel(wd())}</b> с головным</span>
                </label>
                <input value={incNote} onChange={e => setIncNote(e.target.value)} placeholder="за что (необязательно)" style={{ ...inp, fontSize: 13 }} />
                {num(incSum) > 0 && (
                  <div style={{ background: '#f7f3fc', border: '1px solid #cdb6e2', color: '#5b3a8a', borderRadius: 9, padding: '8px 10px', fontSize: 13, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span style={{ display: 'flex', justifyContent: 'space-between' }}><span>вам</span><b>{money(num(incSum) - Math.round(num(incSum) * (incHalf ? 0.5 : shopHqShare(wd()))))} ₸</b></span>
                    <span style={{ display: 'flex', justifyContent: 'space-between' }}><span>Адал Строй 2</span><b>{money(Math.round(num(incSum) * (incHalf ? 0.5 : shopHqShare(wd()))))} ₸</b></span>
                  </div>
                )}
                <button onClick={doOtherIncome} disabled={busy || !(num(incSum) > 0)}
                  style={{ border: 'none', background: (busy || !(num(incSum) > 0)) ? '#cfc6dd' : '#7a3aaa', color: '#fff', borderRadius: 12, padding: '14px 10px', cursor: (busy || !(num(incSum) > 0)) ? 'default' : 'pointer', fontSize: 16, fontWeight: 800, fontFamily: 'inherit' }}>
                  {busy ? '…' : `➕ Отправить ${money(num(incSum))} ₸`}
                </button>
                <div style={{ fontSize: 11.5, color: '#a09889' }}>Деньги лягут на выбранный счёт. Товар не списывается, в журнале дня — отдельной строкой ПД.</div>
              </div>
            )}
          </div>

          {/* папки продавца — лента вкладок (все категории номенклатуры), прокручивается вправо */}
          <div style={{ display: 'flex', background: '#fff', borderBottom: '1px solid #e6e2dc', position: 'sticky', top: 56, zIndex: 50, overflowX: 'auto' }}>
            {folders.map(f => {
              const on = folder === f.key
              return (
                <button key={f.key} onClick={() => { setFolder(f.key); setBuild(null); setPath(f.key === 'vodostok' && gs.gCat ? [gs.gCat] : []); setThick(''); setKfilter(''); setColor('') }} style={{ flexShrink: 0, border: 'none', background: 'none', padding: '11px 14px 8px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: on ? 800 : 600, color: on ? PRIMARY : '#6b645b', borderBottom: `3px solid ${on ? PRIMARY : 'transparent'}`, whiteSpace: 'nowrap' }}>{f.label}</button>
              )
            })}
            <button onClick={() => setShowCatalog(true)} title="Весь каталог" style={{ flexShrink: 0, width: 44, border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 17, color: '#6b645b', borderBottom: '3px solid transparent' }}>⋯</button>
          </div>

          {/* подпапки раздела — компактные чипы (уровни дерева), появляются только при наличии выбора */}
          {subRows.filter(row => !(gs.showScheme && row.level > 0)).map(row => (
            <div key={row.level} style={{ display: 'flex', gap: 6, padding: '7px 10px', background: '#faf8f5', borderBottom: '1px solid #efeae3', overflowX: 'auto' }}>
              {row.vals.map(v => {
                const on = path[row.level] === v
                return (
                  <button key={v} onClick={() => { setThick(''); setColor(''); setPath(prev => { const next = prev.slice(0, row.level); if (prev[row.level] !== v) next[row.level] = v; return next }) }}
                    style={{ flexShrink: 0, border: on ? 'none' : '1.5px solid #e2ddd5', background: on ? PRIMARY : '#fff', color: on ? '#fff' : '#5f5952', borderRadius: 20, padding: '6px 13px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: on ? 800 : 600, whiteSpace: 'nowrap' }}>{v}</button>
                )
              })}
            </div>
          ))}

          {/* толщина — фильтр (только Евро брус, набор 0,35/0,4/0,45) */}
          {thicks.length > 0 && (
            <div style={{ display: 'flex', gap: 6, padding: '7px 10px', background: '#f4f6f8', borderBottom: '1px solid #e6eaef', overflowX: 'auto', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, flexShrink: 0 }}>толщина:</span>
              <button onClick={() => setThick('')} style={{ flexShrink: 0, border: thick === '' ? 'none' : '1.5px solid #cfd6df', background: thick === '' ? DARK : '#fff', color: thick === '' ? '#fff' : '#5f5952', borderRadius: 20, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: thick === '' ? 800 : 600, whiteSpace: 'nowrap' }}>все</button>
              {thicks.map(tk => {
                const on = thick === tk
                return <button key={tk} onClick={() => setThick(on ? '' : tk)} style={{ flexShrink: 0, border: on ? 'none' : '1.5px solid #cfd6df', background: on ? '#2a5aaa' : '#fff', color: on ? '#fff' : '#3a4a5f', borderRadius: 20, padding: '6px 13px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: on ? 800 : 600, whiteSpace: 'nowrap' }}>{tk}</button>
              })}
            </div>
          )}

          {/* быстрый фильтр Комплектующих — Изделие / J / H / углы (строгий порядок) */}
          {activeFolder.build && (
            <div style={{ display: 'flex', gap: 6, padding: '7px 10px', background: '#faf8f5', borderBottom: '1px solid #efeae3', overflowX: 'auto' }}>
              <button onClick={() => { setKfilter(''); if (ks.show) ks.setScheme(false) }} style={{ flexShrink: 0, border: kfilter === '' && !ks.show ? 'none' : '1.5px solid #e2ddd5', background: kfilter === '' && !ks.show ? DARK : '#fff', color: kfilter === '' && !ks.show ? '#fff' : '#5f5952', borderRadius: 20, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: kfilter === '' ? 800 : 600, whiteSpace: 'nowrap' }}>все</button>
              {KOMPLEKT_CHIPS.map(nm => {
                const on = kfilter === nm && !ks.show
                return <button key={nm} onClick={() => { if (ks.show) { setKfilter(nm); ks.setScheme(false) } else setKfilter(on ? '' : nm) }} style={{ flexShrink: 0, border: on ? 'none' : '1.5px solid #e2ddd5', background: on ? PRIMARY : '#fff', color: on ? '#fff' : '#5f5952', borderRadius: 20, padding: '6px 13px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: on ? 800 : 600, whiteSpace: 'nowrap' }}>{nm}</button>
              })}
            </div>
          )}

          {gs.showScheme && gs.sys && gs.gFolder && (
            <GutterScheme key={gs.sys.id} system={gs.sys} products={products} folder={gs.gFolder} folders={gs.folders} onFolder={gs.pick} onList={() => gs.setScheme(false)}
              qtyOf={name => (rows.find(r => r.name1c === name) || { qty: 0 }).qty || 0} setQty={(p, qty) => upsertQty(p, String(qty))}
              stockTag={p => <StockTag qty={stock[p.id]} unit={p.unit || 'шт'} />} />
          )}

          {ks.show && ks.gFolder && (
            <GutterScheme key="kompl" system={ks.sys} products={products} folder={ks.gFolder} folders={ks.folders} onFolder={ks.pick} onList={() => ks.setScheme(false)}
              qtyOf={name => (rows.find(r => r.name1c === name) || { qty: 0 }).qty || 0} setQty={(p, qty) => upsertKomplekt(p.komplBase || p, String(qty))}
              stockTag={p => <StockTag qty={stock[p.id]} unit={p.unit || 'шт'} />} />
          )}

          {!gs.showScheme && !ks.show && (<>
          {/* цвет */}
          <div style={{ background: '#fff', padding: '9px 10px 10px', borderBottom: '1px solid #e6e2dc', display: 'flex', gap: 9, overflowX: 'auto' }}>
            {/* «без цвета» — сброс фильтра цвета: показать все товары папки (по умолчанию активно) */}
            {(() => {
              const on = color === ''
              return (
                <button onClick={() => setColor('')} title="Без фильтра по цвету — показать все" style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  <span style={{ width: 46, height: 46, borderRadius: 13, background: 'linear-gradient(45deg, transparent 44%, #c1121c 44%, #c1121c 56%, transparent 56%), #fff', boxShadow: on ? `0 0 0 3px ${PRIMARY}, inset 0 0 0 1px #ddd8d0` : '0 0 0 1px #ddd8d0' }} />
                  <span style={{ fontSize: 10.5, fontWeight: on ? 800 : 600, color: on ? DARK : '#6b645b', whiteSpace: 'nowrap' }}>без цвета</span>
                </button>
              )
            })()}
            {ralOrdered(allColors).map(c => {
              const on = color === c.code
              return (
                <button key={c.code} onClick={() => setColor(on ? '' : c.code)} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  <span style={{ width: 46, height: 46, borderRadius: 13, background: c.hex || c.bg, boxShadow: on ? `0 0 0 3px ${PRIMARY}, inset 0 0 0 1px #ddd8d0` : '0 0 0 1px #ddd8d0' }} />
                  <span style={{ fontSize: 10.5, fontWeight: on ? 800 : 600, color: on ? DARK : '#6b645b' }}>{c.code === 'decor' ? 'дерево' : c.code}</span>
                </button>
              )
            })}
            <button onClick={() => setAllColors(v => !v)} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <span style={{ width: 46, height: 46, borderRadius: 13, background: '#f7f5f2', boxShadow: '0 0 0 1px #ddd8d0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 17 }}>👁</span>
              <span style={{ fontSize: 10.5, fontWeight: 600, color: '#8a8377' }}>{allColors ? 'меньше' : 'ещё'}</span>
            </button>
          </div>

          {/* поиск + счётчик */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px 6px' }}>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="🔍 поиск по названию" style={{ flex: 1, padding: '9px 11px', borderRadius: 10, border: '1.5px solid #e6e2dc', background: '#fff', fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }} />
            <span style={{ fontSize: 11.5, color: '#a09889', whiteSpace: 'nowrap' }}>{list.length} поз.</span>
            {activeFolder.build && ks.has && !ks.scheme && <button onClick={() => { setQ(''); setKfilter(''); setBuild(null); ks.setScheme(true) }} style={{ flexShrink: 0, border: 'none', background: PRIMARY, color: '#fff', borderRadius: 10, padding: '9px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>🧩 схема</button>}
            {gs.inGutter && !gs.scheme && <button onClick={() => { setQ(''); gs.setScheme(true) }} style={{ flexShrink: 0, border: 'none', background: PRIMARY, color: '#fff', borderRadius: 10, padding: '9px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>🧩 схема</button>}
          </div>

          {/* сборка комплектующего: цвет уже выбран сверху, тут см и количество */}
          {build && (
            <div style={{ margin: '0 12px 8px', background: '#fff', borderRadius: 12, padding: 12, boxShadow: `0 0 0 2px ${PRIMARY}`, display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div style={{ fontSize: 14.5, fontWeight: 700 }}>{itemName({ name: build.base.name, color, cm: build.cm })}</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>Размер, см<input value={build.cm} inputMode="decimal" autoFocus onChange={e => setBuild((b: any) => ({ ...b, cm: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder={isIzdelie(build.base.name) ? 'обязательно' : 'если нужен'} style={{ ...inp, marginTop: 3 }} /></label>
                <label style={{ width: 90, fontSize: 11, color: '#5f5952' }}>Кол-во<input value={build.qty} inputMode="decimal" onChange={e => setBuild((b: any) => ({ ...b, qty: e.target.value.replace(/[^0-9.,]/g, '') }))} style={{ ...inp, marginTop: 3 }} /></label>
                <button onClick={addBuilt} style={{ border: 'none', background: PRIMARY, color: '#fff', borderRadius: 10, padding: '11px 16px', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>В чек</button>
                <button onClick={() => setBuild(null)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', color: '#6b645b', borderRadius: 10, padding: '11px 12px', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>✕</button>
              </div>
            </div>
          )}

          {/* товары папки */}
          {activeFolder.build && !color ? (
            <div style={{ margin: '0 12px', background: '#fff', borderRadius: 14, boxShadow: '0 0 0 1px #e6e2dc', padding: 32, textAlign: 'center' }}>
              <div style={{ fontSize: 34, marginBottom: 8 }}>🎨</div>
              <div style={{ fontWeight: 800, fontSize: 15, color: '#c0532a', marginBottom: 6 }}>Сначала выберите цвет ↑</div>
              <div style={{ fontSize: 13, color: '#8a8377' }}>Для изделий и комплектующих цвет обязателен.</div>
            </div>
          ) : (
          <div className="sp-list" style={{ margin: '0 12px', background: '#fff', borderRadius: 14, boxShadow: '0 0 0 1px #e6e2dc', overflow: 'hidden' }}>
            {list.length === 0 && <div style={{ padding: 28, textAlign: 'center', color: '#8a8377', fontSize: 13.5 }}>{color ? 'В этом цвете ничего нет — снимите цвет или выберите другой' : 'Ничего не найдено'}</div>}
            {list.map(p => {
              const izd = activeFolder.build && isIzdelie(p.name)   // «Изделие» — нужен см (сборка)
              // Строка в чеке: обычный товар — по productId; комплектующее — по собранному имени.
              const row = activeFolder.build && !izd ? rows.find(r => r.name1c === itemName({ name: p.name, color })) : inCheck[p.id]
              const price = Number(p.priceRetail) || 0
              return (
                <div key={p.id} onClick={e => { if (izd && !build) tapProduct(p); else if (!izd) cursorInRow(e.currentTarget) }} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderBottom: '1px solid #f4f1ed', background: row ? '#fdf6f2' : '#fff', cursor: izd ? 'pointer' : 'default' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {/* Показываем 1С-название (алиасы отключены). */}
                    <div style={{ fontSize: 14, fontWeight: 600, color: DARK, lineHeight: 1.25, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div>
                    <div style={{ fontSize: 11.5, color: '#a09889', display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span>{izd ? 'выбор см и кол-ва →' : price > 0 ? `${money(price)} ₸/${p.unit || 'шт'}` : 'цена — впишите в чеке'}</span>
                      <StockTag qty={stock[p.id]} unit={p.unit || 'шт'} />
                    </div>
                  </div>
                  {izd ? (
                    // Изделие: см задаётся в карточке (per-cm) — кнопка открывает выбор см+кол-во.
                    <span style={{ width: 40, height: 40, borderRadius: 11, background: PRIMARY, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 21, fontWeight: 700, flexShrink: 0 }}>+</span>
                  ) : (
                    // Обычный товар / комплектующее — просто ввод кол-ва (без дефолта и ±).
                    <input data-qty-cell value={row ? String(row.qty) : ''} inputMode="decimal" placeholder="кол-во" onClick={e => e.stopPropagation()} onFocus={e => e.currentTarget.select()}
                      onChange={e => (activeFolder.build ? upsertKomplekt(p, e.target.value.replace(/[^0-9.,]/g, '')) : upsertQty(p, e.target.value.replace(/[^0-9.,]/g, '')))}
                      style={{ width: 74, padding: '9px 8px', borderRadius: 10, border: `1.5px solid ${row ? PRIMARY : '#e6e2dc'}`, background: '#fff', fontSize: 15, fontWeight: 800, textAlign: 'center', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box', flexShrink: 0 }} />
                  )}
                </div>
              )
            })}
          </div>
          )}
          </>)}
        </div>
      ) : (
        <div style={{ padding: 12, maxWidth: 760, margin: '0 auto', paddingBottom: 86 }}>
          {tab === 'checks' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {/* фильтр по дню: сегодня / выбор даты + итог дня */}
              <div style={{ background: '#fff', borderRadius: 12, padding: '10px 12px', boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button onClick={() => setChecksDay(localDay())} style={{ border: checksDay === localDay() ? 'none' : '1.5px solid #e6e2dc', background: checksDay === localDay() ? PRIMARY : '#fff', color: checksDay === localDay() ? '#fff' : DARK, borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700 }}>Сегодня</button>
                <input type="date" value={checksDay} max={localDay()} onChange={e => setChecksDay(e.target.value || localDay())} style={{ border: '1.5px solid #e6e2dc', borderRadius: 9, padding: '7px 10px', fontFamily: 'inherit', fontSize: 13.5, color: DARK }} />
                <button data-fr-open onClick={openFr} title="Вернуть товар без поиска чека: товары из каталога, деньги со счёта" style={{ border: `1.5px solid ${PRIMARY}`, background: '#fff', color: PRIMARY, borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 800, whiteSpace: 'nowrap' }}>↩ Возврат без чека</button>
                <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
                  <div style={{ fontSize: 10.5, color: '#a09889' }}>{chkQn ? 'найдено' : ''} {soldDay.length} чек.{oiDay.total > 0 ? ' + прочий доход' : ''}</div>
                  <div style={{ fontSize: 14.5, fontWeight: 800 }}>{money(daySum)} ₸</div>
                  {oiDay.total > 0 && <div style={{ fontSize: 12, fontWeight: 800, color: '#7a3aaa' }}>+ {money(oiDay.total)} ₸</div>}
                  {!chkQn && frDay.total > 0 && <div style={{ fontSize: 12, fontWeight: 800, color: PRIMARY }}>− {money(frDay.total)} ₸ возврат</div>}
                </div>
              </div>
              {/* поиск чека по коду (последние цифры телефона) или номеру — по всем дням */}
              <div style={{ background: '#fff', borderRadius: 12, padding: '8px 10px', boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', alignItems: 'center', gap: 8 }}>
                <input value={chkQ} inputMode="numeric" onChange={e => setChkQ(e.target.value)} placeholder="🔍 код чека (цифры телефона) или № чека" style={{ ...inp, flex: 1 }} />
                {chkQ && <button onClick={() => setChkQ('')} style={{ border: 'none', background: '#f7f5f2', color: '#8a8377', borderRadius: 8, padding: '8px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>✕</button>}
              </div>
              {soldDay.length === 0 && oiDay.rows.length === 0 && frDay.rows.length === 0 && <div style={{ background: '#fff', borderRadius: 12, padding: 30, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc', color: '#8a8377' }}>{chkQn ? 'По этому коду чеков нет' : checksDay === localDay() ? 'Сегодня продаж ещё нет' : 'За этот день продаж нет'}</div>}
              {dayFeed.map((it: any) => {
                if (it.kind === 'fr') {
                  const d = it.d
                  // Возврат по чеку: строка открывает исходный чек (он в журнале своего дня продажи).
                  const src = d.byCheck ? checks.find((o: any) => o.id === d.checkId) : null
                  return (
                    <div key={d.id} data-fr-row={d.number} onClick={src ? () => setViewChk(src) : undefined} style={{ background: '#fdf6f3', borderRadius: 12, padding: 12, boxShadow: '0 0 0 1px #f0d5c8', display: 'flex', alignItems: 'flex-start', gap: 10, cursor: src ? 'pointer' : 'default' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontFamily: 'monospace', fontSize: 12.5, fontWeight: 700, color: PRIMARY }}>№ {d.number}</span>
                          <span style={{ fontSize: 11.5, color: '#a09889' }}>{fmtTime(d.ts)}</span>
                          <span style={{ fontSize: 11, fontWeight: 800, color: PRIMARY, background: '#fbe6dc', borderRadius: 6, padding: '2px 7px' }}>{d.byCheck ? '↩ возврат по чеку' : '↩ возврат без чека'}</span>
                        </div>
                        {d.byCheck && <div style={{ fontSize: 12.5, fontWeight: 700, color: DARK, marginTop: 3, overflowWrap: 'anywhere' }}>чек № {d.checkNumber || d.checkId}{d.checkDate ? ' от ' + String(d.checkDate).split('-').reverse().join('.') : ''}</div>}
                        <div style={{ fontSize: 12.5, color: '#6b645b', marginTop: 3 }}>
                          {d.buyer || 'Розничный покупатель'} · {Number(d.refund) > 0 ? `выдано ${money(Number(d.refund))} ₸ (${d.accounts || 'счёт'})` : 'без выдачи денег'}{Number(d.total) - Number(d.refund) > 0.5 ? ` · в счёт долга ${money(Number(d.total) - Number(d.refund))} ₸` : ''}
                        </div>
                        <div style={{ fontSize: 12.5, color: DARK, marginTop: 4, lineHeight: 1.5 }}>
                          {(d.lines || []).map((l: any, k: number) => <div key={k}>{l.name} — <b>{qfmt(Number(l.qty) || 0)}</b> {l.unit || 'шт'} × {money(Number(l.price) || 0)}</div>)}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <b style={{ fontSize: 15, color: PRIMARY, whiteSpace: 'nowrap' }}>− {money(Number(d.total) || 0)} ₸</b>
                        {!d.byCheck && <div><button onClick={e => { e.stopPropagation(); frCancel(d) }} disabled={busy} title="Отменить возврат" style={{ border: 'none', background: 'none', color: '#b9b2a6', cursor: 'pointer', fontSize: 15, padding: '6px 0 0' }}>🗑</button></div>}
                      </div>
                    </div>
                  )
                }
                if (it.kind === 'oi') {
                  const r = it.r
                  return (
                    <div key={r.id} style={{ background: '#faf7fd', borderRadius: 12, padding: 12, boxShadow: '0 0 0 1px #e0d2ef', display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontFamily: 'monospace', fontSize: 12.5, fontWeight: 700, color: '#7a3aaa' }}>№ {r.docNumber || '—'}</span>
                          <span style={{ fontSize: 11.5, color: '#a09889' }}>{fmtTime(r.ts)}</span>
                        </div>
                        <div style={{ fontSize: 12.5, color: '#6b645b', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          ➕ прочий доход · {String(r.comment || '').replace(/^Прочий доход\s*·?\s*/, '') || 'без товара'}
                        </div>
                      </div>
                      <b style={{ fontSize: 15, color: '#5b3a8a', whiteSpace: 'nowrap' }}>{money(Number(r.amount) || 0)} ₸</b>
                    </div>
                  )
                }
                const o = it.o
                const t = cardTotal(o)
                const retSum = Number(o.returnedSum || 0)
                const time = fmtTime(o.delivered || o.createdAt)
                const allBack = (o.positions || []).length > 0 && (o.positions || []).every((p: any) => retRemain(o, p) <= 0.0000001)
                return (
                  <div key={o.id} onClick={() => setViewChk(o)} style={{ background: '#fff', borderRadius: 12, padding: 12, boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', flexDirection: 'column', gap: 6, cursor: 'pointer' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 700, color: GREEN, whiteSpace: 'nowrap' }}>№ {o.docNumber || o.id}</span>
                        <span style={{ fontSize: 11.5, color: '#a09889' }}>{time}</span>
                        {o.clientCode && <span title="Код чека (цифры телефона покупателя)" style={{ fontSize: 11, fontWeight: 800, color: '#4a4a8a', background: '#ececf8', borderRadius: 6, padding: '2px 7px', letterSpacing: '.06em' }}>код {o.clientCode}</span>}
                        {chkQn && <span style={{ fontSize: 11, color: '#a09889' }}>{localDay(o.delivered || o.createdAt).split('-').reverse().slice(0, 2).join('.')}</span>}
                        {allBack && <span style={{ fontSize: 10.5, fontWeight: 800, color: '#c0532a', background: '#fbe9e1', borderRadius: 6, padding: '2px 6px' }}>возврат</span>}
                        {Number(o.exchangeSum || 0) > 0 && <span style={{ fontSize: 10.5, fontWeight: 800, color: '#2f5aa8', background: '#e7eefb', borderRadius: 6, padding: '2px 6px' }}>обмен{o.exchangeDate ? ` ${String(o.exchangeDate).split('-').reverse().slice(0, 2).join('.')}` : ''}</span>}
                      </div>
                      <div style={{ fontSize: 12.5, color: '#5f5952', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.seller ? `👤 ${o.seller} · ` : ''}{o.toName || o.contactName || o.fromName || 'Розница'} · {payLabel(o)} · {(o.positions || []).length} поз.</div>
                      {/* куда поступили деньги чека — видно снаружи, не открывая чек */}
                      {(paidWhere(o) || checkDebt(o) > 0.5) && <div style={{ fontSize: 12, color: '#3f7a57', fontWeight: 700 }}>{paidWhere(o) ? `💰 ${paidWhere(o)}` : ''}{checkDebt(o) > 0.5 ? <span style={{ color: '#c0532a' }}>{paidWhere(o) ? ' · ' : ''}долг {money(checkDebt(o))}</span> : null}</div>}
                      {/* возвраты и обмены идут одними и теми же возвратными накладными —
                          в строке показываем их раздельно, иначе обмен читается как возврат денег */}
                      {retSum - Number(o.exchangeSum || 0) > 0.5 && <div style={{ fontSize: 11.5, color: '#c0532a', fontWeight: 700 }}>↩ возвращено {money(retSum - Number(o.exchangeSum || 0))} ₸</div>}
                      {Number(o.exchangeSum || 0) > 0 && <div style={{ fontSize: 11.5, color: '#2f5aa8', fontWeight: 700 }}>🔄 обмен {money(Number(o.exchangeSum))} ₸ · {(o.exchangeIn || []).map((x: any) => x.name).join(', ')} → {(o.exchangeOut || []).map((x: any) => x.name).join(', ')}</div>}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {/* Удалить чек («клиент передумал») — слева и мелко, чтобы не нажать случайно; с контрольным вопросом.
                          Нет кнопки у чека с возвратом/обменом — там деньги и товар уже разнесены по дням. */}
                      {retSum < 0.5 && !(Number(o.exchangeSum || 0) > 0) && <button disabled={busy} onClick={e => { e.stopPropagation(); doCancelSale(o) }} title="Удалить чек — если клиент передумал"
                        style={{ border: '1px solid #e6e2dc', background: '#faf8f6', color: '#a09889', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', fontSize: 14, flexShrink: 0, padding: 0 }}>🗑</button>}
                      <div style={{ fontSize: 16, fontWeight: 800, textDecoration: allBack ? 'line-through' : 'none', color: allBack ? '#a09889' : DARK, whiteSpace: 'nowrap' }}>{money(t)} ₸</div>
                      <span style={{ flex: 1 }} />
                    <button onClick={e => { e.stopPropagation(); setRcpt(o) }} title="Показать / отправить чек" style={{ border: '1.5px solid #d6d0c7', background: '#fff', color: '#5f5952', borderRadius: 9, padding: '8px 11px', cursor: 'pointer', fontSize: 15, fontFamily: 'inherit' }}>🧾</button>
                    {!allBack && <button onClick={e => { e.stopPropagation(); openReturn(o) }} style={{ border: '1.5px solid #e6c9b8', background: '#fff', color: '#c0532a', borderRadius: 9, padding: '8px 10px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>↩ Возврат</button>}
                    {!allBack && <button onClick={e => { e.stopPropagation(); openExchange(o) }} title="Покупатель сдаёт товар и берёт другой на ту же сумму" style={{ border: '1.5px solid #c7d6f0', background: '#fff', color: '#2f5aa8', borderRadius: 9, padding: '8px 10px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>🔄 Обмен</button>}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {tab === 'debts' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {/* под-вкладки: Долг клиентов (чеки) / Долг товаров (взяли у соседа) */}
              <div style={{ display: 'flex', gap: 6, background: '#fff', borderRadius: 12, padding: 5, boxShadow: '0 0 0 1px #e6e2dc' }}>
                {([['clients', '💳 Долг клиентов'], ['goods', '📦 Долг товаров'], ['history', '🕘 История']] as const).map(([k, lbl]) => (
                  <button key={k} onClick={() => { setDebtTab(k); if (k === 'history') setGHistDay(localDay()) }} style={{ flex: k === 'history' ? '0 0 auto' : 1, border: 'none', borderRadius: 9, padding: k === 'history' ? '9px 12px' : '9px 6px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, background: debtTab === k ? PRIMARY : 'transparent', color: debtTab === k ? '#fff' : '#8a8377' }}>{lbl}</button>
                ))}
              </div>

              {debtTab === 'clients' && (<>
                <div style={{ background: '#fff', borderRadius: 12, padding: '12px 14px', boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div><div style={{ fontSize: 15, fontWeight: 800 }}>💳 Долг клиентов</div><div style={{ fontSize: 12, color: '#a09889' }}>{debtChecks.length} чек. с долгом</div></div>
                  <div style={{ marginLeft: 'auto', textAlign: 'right' }}><div style={{ fontSize: 10.5, color: '#a09889' }}>всего</div><div style={{ fontSize: 16, fontWeight: 800, color: '#c0532a' }}>{money(debtTotal)} ₸</div></div>
                </div>
                {debtChecks.length === 0 && <div style={{ background: '#fff', borderRadius: 12, padding: 30, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc', color: '#8a8377' }}>Долгов нет 🎉</div>}
                {debtChecks.map((o: any) => {
                  const debt = checkDebt(o)
                  const time = new Date(o.delivered || o.createdAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit' })
                  return (
                    <div key={o.id} style={{ background: '#fff', borderRadius: 12, padding: 12, boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 700 }}>{o.toName || o.contactName || o.fromName || 'Розница'}</div>
                        <div style={{ fontSize: 11.5, color: '#a09889', fontFamily: 'monospace' }}>№ {o.docNumber || o.id} · {time}{o.seller ? ` · ${o.seller}` : ''}</div>
                      </div>
                      <div style={{ textAlign: 'right' }}><div style={{ fontSize: 10.5, color: '#a09889' }}>долг</div><div style={{ fontSize: 16, fontWeight: 800, color: '#c0532a' }}>{money(debt)} ₸</div></div>
                      <button onClick={() => openRepay(o)} style={{ border: 'none', background: GREEN, color: '#fff', borderRadius: 10, padding: '10px 14px', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>💵 Погасить</button>
                    </div>
                  )
                })}
              </>)}

              {debtTab === 'goods' && (<>
                <div style={{ background: '#fff', borderRadius: 12, padding: '12px 14px', boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>📦 Долг товаров</div>
                  <div style={{ marginLeft: 'auto', display: 'flex', gap: 14 }}>
                    <div style={{ textAlign: 'right' }}><div style={{ fontSize: 10, color: '#a09889' }}>мы должны</div><div style={{ fontSize: 16, fontWeight: 800, color: '#c0532a' }}>{qfmt(gWeOweTotal)}</div></div>
                    <div style={{ textAlign: 'right' }}><div style={{ fontSize: 10, color: '#a09889' }}>нам должны</div><div style={{ fontSize: 16, fontWeight: 800, color: BLUE }}>{qfmt(gTheyOweTotal)}</div></div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={() => setGForm({ mode: 'take', contragentId: '', rows: [], note: '' })} style={{ flex: 1, border: 'none', background: PRIMARY, color: '#fff', borderRadius: 11, padding: '13px 6px', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit' }}>➕ Взяли в долг</button>
                  <button onClick={() => setGForm({ mode: 'give', contragentId: '', rows: [], note: '' })} style={{ flex: 1, border: 'none', background: BLUE, color: '#fff', borderRadius: 11, padding: '13px 6px', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit' }}>➖ Отдали в долг</button>
                </div>
                {gDebt.balances.length === 0 && <div style={{ background: '#fff', borderRadius: 12, padding: 30, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc', color: '#8a8377' }}>Долгов по товарам нет 🎉</div>}
                {gDebt.balances.map((g: any) => {
                  const open = gExpand === g.contragentId
                  const log = (gDebt.entries || []).filter((e: any) => e.contragentId === g.contragentId)
                  return (
                    <div key={g.contragentId} style={{ background: '#fff', borderRadius: 12, boxShadow: '0 0 0 1px #e6e2dc', overflow: 'hidden' }}>
                      <div onClick={() => setGExpand(open ? '' : g.contragentId)} style={{ padding: 12, display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14.5, fontWeight: 800 }}>{g.contragentName || 'Сосед'}</div>
                          <div style={{ fontSize: 11.5, color: '#a09889' }}>{g.items.filter((i: any) => i.weOwe > 0.0005 || i.theyOwe > 0.0005).length} позиц.</div>
                        </div>
                        {g.weOweTotal > 0.0005 && <div style={{ textAlign: 'right' }}><div style={{ fontSize: 9.5, color: '#a09889' }}>мы должны</div><div style={{ fontSize: 15, fontWeight: 800, color: '#c0532a' }}>{qfmt(g.weOweTotal)}</div></div>}
                        {g.theyOweTotal > 0.0005 && <div style={{ textAlign: 'right' }}><div style={{ fontSize: 9.5, color: '#a09889' }}>нам должны</div><div style={{ fontSize: 15, fontWeight: 800, color: BLUE }}>{qfmt(g.theyOweTotal)}</div></div>}
                        <span style={{ color: open ? PRIMARY : '#8a8377', fontSize: 15, width: 22, textAlign: 'center' }}>{open ? '▴' : '▾'}</span>
                      </div>
                      {/* СВЁРНУТО ПО УМОЛЧАНИЮ (правило владельца 25.11.2026): в списке — только сосед и итог долга;
                          нажал на соседа — раскрылось содержание (позиции с кнопками и журнал), нажал ещё раз — свернулось. */}
                      {open && <div style={{ borderTop: '1px solid #f1efec' }}>
                        {g.items.map((it: any, i: number) => (
                          <div key={i} style={{ padding: '9px 12px', borderTop: i ? '1px solid #f6f3f0' : 'none' }}>
                            <div style={{ fontSize: 13.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginBottom: 4 }}>{it.productName}</div>
                            {/* МЫ ДОЛЖНЫ: взяли → вернули */}
                            {it.took > 0.0005 && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
                                <div style={{ flex: 1, minWidth: 0, fontSize: 11, color: '#a09889' }}>взяли {qfmt(it.took)} · вернули товаром {qfmt(it.returned)}{it.paid > 0.0005 ? ` · деньгами ${qfmt(it.paid)}` : ''} {it.unit}</div>
                                <div style={{ textAlign: 'right', minWidth: 48 }}><div style={{ fontSize: 9.5, color: '#a09889' }}>мы должны</div><div style={{ fontSize: 14, fontWeight: 800, color: it.weOwe > 0.0005 ? '#c0532a' : GREEN }}>{qfmt(it.weOwe)}</div></div>
                                {it.weOwe > 0.0005 && <button onClick={() => openGRet(g, 'return', it)} style={{ border: '1.5px solid #bfe3cd', background: '#f2fbf6', color: GREEN, borderRadius: 9, padding: '7px 9px', cursor: 'pointer', fontSize: 12, fontWeight: 800, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>↩ Вернул</button>}
                              </div>
                            )}
                            {/* НАМ ДОЛЖНЫ: отдали → сосед вернул */}
                            {it.given > 0.0005 && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
                                <div style={{ flex: 1, minWidth: 0, fontSize: 11, color: '#a09889' }}>отдали {qfmt(it.given)} · вернул товаром {qfmt(it.givenBack)}{it.received > 0.0005 ? ` · деньгами ${qfmt(it.received)}` : ''} {it.unit}</div>
                                <div style={{ textAlign: 'right', minWidth: 48 }}><div style={{ fontSize: 9.5, color: '#a09889' }}>нам должны</div><div style={{ fontSize: 14, fontWeight: 800, color: it.theyOwe > 0.0005 ? BLUE : GREEN }}>{qfmt(it.theyOwe)}</div></div>
                                {it.theyOwe > 0.0005 && <button onClick={() => openGRet(g, 'giveback', it)} style={{ border: '1.5px solid #bcd3ea', background: '#f1f7fc', color: BLUE, borderRadius: 9, padding: '7px 9px', cursor: 'pointer', fontSize: 12, fontWeight: 800, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>↩ Принял</button>}
                              </div>
                            )}
                          </div>
                        ))}
                        {open && (
                          <div style={{ borderTop: '1px solid #f1efec', padding: '8px 12px', background: '#faf8f6' }}>
                            <div style={{ fontSize: 11, color: '#a09889', fontWeight: 700, marginBottom: 4 }}>ЖУРНАЛ</div>
                            {log.map((e: any) => {
                              const L = e.direction === 'return' ? { t: '↩ вернул', c: GREEN } : e.direction === 'give' ? { t: '➖ отдал', c: BLUE } : e.direction === 'giveback' ? { t: '↩ принял', c: GREEN } : e.direction === 'pay' ? { t: '💵 оплатили', c: GREEN } : e.direction === 'receive' ? { t: '💵 оплатил', c: GREEN } : { t: '➕ взял', c: '#c0532a' }
                              return (
                                <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 12.5 }}>
                                  <span style={{ width: 70, color: '#a09889', fontFamily: 'monospace', fontSize: 11 }}>{fmtDateTime(e.createdAt)}</span>
                                  <span style={{ fontWeight: 700, color: L.c, whiteSpace: 'nowrap' }}>{L.t}</span>
                                  <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{e.productName} · {qfmt(Number(e.qty))} {e.unit}</span>
                                  <button onClick={() => removeGEntry(e.id)} title="Удалить запись" style={{ border: 'none', background: 'none', color: '#c88', cursor: 'pointer', fontSize: 14 }}>🗑</button>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>}
                    </div>
                  )
                })}
              </>)}

              {/* 🕘 ИСТОРИЯ долга товаров (правило владельца 25.11.2026): что взяли / отдали / вернули / оплатили за день.
                  По умолчанию — сегодня; завтра вкладка откроется уже на завтрашнем дне. Прошлые дни — «Вчера» или дата. */}
              {debtTab === 'history' && (() => {
                const LBL: Record<string, { t: string; c: string }> = {
                  take: { t: '➕ взяли в долг', c: '#c0532a' }, return: { t: '↩ вернули товаром', c: GREEN }, pay: { t: '💵 оплатили деньгами', c: GREEN },
                  give: { t: '➖ отдали в долг', c: BLUE }, giveback: { t: '↩ приняли товаром', c: GREEN }, receive: { t: '💵 получили деньгами', c: GREEN },
                }
                const ready = gHist && gHist.day === gHistDay
                const moves = ready ? [...gHist!.moves].reverse() : []   // свежее действие — сверху
                const dayBtn = (d: string, lbl: string) => (
                  <button onClick={() => setGHistDay(d)} style={{ border: gHistDay === d ? 'none' : '1.5px solid #e6e2dc', background: gHistDay === d ? PRIMARY : '#fff', color: gHistDay === d ? '#fff' : DARK, borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700 }}>{lbl}</button>
                )
                return (<>
                  <div style={{ background: '#fff', borderRadius: 12, padding: '10px 12px', boxShadow: '0 0 0 1px #e6e2dc', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {dayBtn(localDay(), 'Сегодня')}
                    {dayBtn(localDay(Date.now() - 86400000), 'Вчера')}
                    <input type="date" value={gHistDay} max={localDay()} onChange={e => setGHistDay(e.target.value || localDay())} style={{ border: '1.5px solid #e6e2dc', borderRadius: 9, padding: '7px 10px', fontFamily: 'inherit', fontSize: 13.5, color: DARK }} />
                    <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
                      <div style={{ fontSize: 10.5, color: '#a09889' }}>{ready ? `${moves.length} действ.` : 'загрузка…'}</div>
                      {ready && (gHist!.moneyOut > 0 || gHist!.moneyIn > 0) && <div style={{ fontSize: 12.5, fontWeight: 800 }}>
                        {gHist!.moneyOut > 0 && <span style={{ color: '#c0532a' }}>−{money(gHist!.moneyOut)} ₸</span>}
                        {gHist!.moneyOut > 0 && gHist!.moneyIn > 0 && ' · '}
                        {gHist!.moneyIn > 0 && <span style={{ color: GREEN }}>+{money(gHist!.moneyIn)} ₸</span>}
                      </div>}
                    </div>
                  </div>
                  {ready && moves.length === 0 && <div style={{ background: '#fff', borderRadius: 12, padding: 30, textAlign: 'center', boxShadow: '0 0 0 1px #e6e2dc', color: '#8a8377' }}>За этот день движений по долгу товаров не было</div>}
                  {moves.map((g: any) => {
                    const L = LBL[g.direction] || { t: g.direction, c: '#8a8377' }
                    return (
                      <div key={g.id} data-ghist-row style={{ background: '#fff', borderRadius: 12, padding: '10px 12px', boxShadow: '0 0 0 1px #e6e2dc' }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                          <span style={{ fontSize: 11.5, color: '#a09889', fontFamily: 'monospace' }}>{g.t}</span>
                          <span style={{ fontSize: 14, fontWeight: 800, flex: 1, minWidth: 0 }}>{g.contragentName || 'Сосед'}</span>
                          <span style={{ fontSize: 12.5, fontWeight: 800, color: L.c, whiteSpace: 'nowrap' }}>{L.t}</span>
                        </div>
                        <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                          {(g.items || []).map((it: any, i: number) => (
                            <div key={i} style={{ display: 'flex', gap: 8, fontSize: 13, color: '#4a443c' }}>
                              <span style={{ flex: 1, minWidth: 0 }}>{it.name}</span>
                              <b style={{ whiteSpace: 'nowrap' }}>{qfmt(Number(it.qty))} {it.unit || 'шт'}</b>
                            </div>
                          ))}
                        </div>
                        {(g.direction === 'pay' || g.direction === 'receive') && (
                          <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid #f6f3f0', fontSize: 13, display: 'flex', gap: 8 }}>
                            <span style={{ flex: 1, color: '#8a8377' }}>{g.amount > 0 ? (g.account || 'счёт') : 'без движения денег'}</span>
                            {g.amount > 0 && <b style={{ color: g.direction === 'pay' ? '#c0532a' : GREEN }}>{g.direction === 'pay' ? '−' : '+'}{money(g.amount)} ₸</b>}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </>)
              })()}
            </div>
          )}
        </div>
      )}

      {/* ЧЕК — на телефоне/планшете шторка снизу, на компьютере (wide) панель справа */}
      {tab === 'cash' && rows.length > 0 && (
        <div style={wide
          ? { position: 'fixed', top: 56, right: 0, bottom: 62, width: 384, background: '#fff', borderLeft: '1px solid #e6e2dc', boxShadow: '-6px 0 20px rgba(38,35,31,.08)', zIndex: 90, display: 'flex', flexDirection: 'column' }
          : { position: 'fixed', left: 0, right: 0, bottom: kb > 0 ? kb : 62, background: '#fff', borderRadius: '16px 16px 0 0', boxShadow: '0 -6px 20px rgba(38,35,31,.16)', zIndex: 90, maxWidth: 760, margin: '0 auto' }}>
          {/* компьютер: шапка панели; телефон: ручка-тумблер сворачивает/раскрывает чек */}
          {wide ? (
            <div style={{ padding: '11px 14px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <span style={{ fontSize: 14, fontWeight: 800 }}>🧾 Чек</span>
              <span style={{ fontSize: 12.5, color: '#a09889' }}>{rows.length} поз.</span>
              {noPrice && <span style={{ fontSize: 11.5, color: PRIMARY, fontWeight: 700 }}>впишите цены</span>}
              <span style={{ marginLeft: 'auto', fontSize: 18, fontWeight: 800 }}>{money(net)} ₸</span>
            </div>
          ) : (
          <div onClick={() => setCheckExpanded(v => !v)} style={{ padding: '8px 14px 6px', cursor: 'pointer' }}>
            <div style={{ width: 40, height: 4, borderRadius: 3, background: '#e0dbd3', margin: '0 auto' }} />
            {!checkExpanded && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 6 }}>
                <span style={{ fontSize: 13.5, fontWeight: 800 }}>🧾 {rows.length} поз.</span>
                {noPrice && <span style={{ fontSize: 11.5, color: PRIMARY, fontWeight: 700 }}>впишите цены ↑</span>}
                <span style={{ marginLeft: 'auto', fontSize: 19, fontWeight: 800 }}>{money(net)} ₸</span>
                <span style={{ color: '#a09889', fontSize: 15 }}>▲</span>
              </div>
            )}
          </div>
          )}
          {(wide || checkExpanded) && (
          <div style={{ padding: '2px 14px 10px', display: 'flex', flexDirection: 'column', gap: 7, ...(wide ? { flex: 1, minHeight: 0, overflowY: 'auto', paddingTop: 10 } : {}) }}>
            {/* покупатель */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button onClick={() => setShowClient(v => !v)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 9, padding: '6px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: '#4a443c', maxWidth: '62%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>👤 {client ? client.name : 'Розница'}</button>
              {contactId && <button onClick={() => setContactId('')} style={{ border: 'none', background: '#f7f5f2', color: '#8a8377', borderRadius: 8, padding: '6px 9px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 }}>сброс</button>}
              {/* 👁 Себестоимость — переключатель наверху чека: нажал — строка с себестоимостью видна сразу под ним,
                  нажал ещё раз — скрыта. Раньше глаз стоял у «ИТОГО» и работал, только пока держишь палец. */}
              <button onClick={() => setShowCost(v => !v)} aria-pressed={showCost} title={showCost ? 'Скрыть себестоимость' : 'Показать себестоимость'}
                style={{ marginLeft: 'auto', border: 'none', background: showCost ? '#211f1c' : '#f1efec', color: showCost ? '#fff' : '#8a8377', borderRadius: 9, width: 38, height: 32, fontSize: 18, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>👁</button>
              <button onClick={holdCurrent} title="Отложить заказ и обслужить следующего — вернётесь и оплатите" style={{ whiteSpace: 'nowrap', flexShrink: 0, border: '1.5px solid #cdb6e2', background: '#f7f3fc', color: '#7a3aaa', borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 800 }}>⏸ Отложить</button>
              <button onClick={clearCheck} title="Убрать чек — он ляжет черновиком, вернуть можно кнопкой сверху" style={{ border: 'none', background: '#f7f5f2', color: '#c0532a', borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 }}>очистить</button>
            </div>
            {showCost && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#211f1c', color: '#fff', borderRadius: 9, padding: '7px 10px', fontSize: 13, fontWeight: 700 }}>
                <span>себест <b style={{ color: '#ffb59a' }}>{money(totalCost)} ₸</b></span>
                <span style={{ marginLeft: 'auto' }}>наценка <b style={{ color: margin >= 0 ? '#8fe0b0' : '#ffb59a' }}>{money(margin)} ₸</b></span>
              </div>
            )}
            {/* выбор покупателя — всегда видим (не прячем за кнопкой) */}
            <div style={needClient ? { borderRadius: 11, boxShadow: '0 0 0 3px ' + PRIMARY } : undefined}>
              <ContragentPicker contragents={cags} value={contactId} onPick={(c: any) => { setContactId(c?.id || ''); setShowClient(false); setNeedClient(false) }} placeholder="— найти покупателя —" />
            </div>
            {/* Код чека — последние цифры телефона: придёт на возврат, назовёт их, чек найдётся. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12.5, color: '#5f5952', whiteSpace: 'nowrap' }}>Код чека</span>
              <input value={clientCode} inputMode="numeric" onChange={e => setClientCode(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="последние 4 цифры телефона" style={{ ...inp, flex: 1, fontWeight: 700, letterSpacing: '.08em' }} />
            </div>

            {/* строки чека */}
            <div style={{ maxHeight: wide ? 'none' : (payOpen ? 96 : 150), overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {rows.map(r => {
                const perCm = isIzdelie(r.name1c) && Number(r.widthCm) > 0
                const sum = lineAmount({ name: r.name1c, qty: r.qty, price: r.price, widthCm: r.widthCm })
                const bon = isBonusRow(r)
                return (
                  <div key={r.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, ...(bon ? { background: '#f4f1fb', borderRadius: 8, padding: '4px 6px', margin: '0 -6px' } : {}) }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <div style={{ flex: 1, minWidth: 0, fontSize: 13, color: '#4a443c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name1c}</div>
                    {/* Количество — своя плашка, цветом: в конце названия его срезало «…», и не было видно, сколько штук. */}
                    <b title="количество" style={{ flexShrink: 0, fontSize: 13.5, fontWeight: 800, color: '#fff', background: PRIMARY, borderRadius: 8, padding: '4px 8px', whiteSpace: 'nowrap' }}>{r.qty}{r.widthCm ? `×${r.widthCm}см` : ''}</b>
                    <input value={r.price ? String(r.price) : ''} inputMode="decimal" placeholder={perCm ? '₸/см' : '₸'} onChange={e => patchRow(r.key, { price: num(e.target.value.replace(/[^0-9.,]/g, '')), amt: undefined })} style={{ ...inp, width: 78, padding: '6px 8px', fontSize: 13, border: r.price ? '1.5px solid #e6e2dc' : `1.5px solid ${PRIMARY}` }} />
                    <input value={amtView(r.amt, sum)} inputMode="decimal" title="сумма строки — можно вписать, цена пересчитается"
                      onChange={e => { const v = e.target.value.replace(/[^0-9.,]/g, ''); patchRow(r.key, { amt: v, price: priceFromAmt(num(v), r.qty, r.name1c, r.widthCm) }) }}
                      onBlur={() => patchRow(r.key, { amt: undefined })}
                      style={{ ...inp, width: 86, padding: '6px 8px', fontSize: 13, fontWeight: 800, textAlign: 'right' }} />
                    <button onClick={() => setRows(rs => rs.filter(x => x.key !== r.key))} style={{ border: 'none', background: 'none', color: '#c0532a', cursor: 'pointer', fontSize: 13, padding: '2px 2px' }}>✕</button>
                  </div>
                  {showCost && (() => { const pc = ((pp: any) => Number(pp?.orgCost) || Number(pp?.priceIn) || 0)(byName[norm(r.name1c)] || products.find((x: any) => x.id === r.productId))
                    return <div style={{ fontSize: 11.5, color: '#8a8377', marginTop: -2 }}>себест {pc > 0 ? <b style={{ color: '#c0532a' }}>{money(pc)}{perCm ? ' ₸/см' : ' ₸'}</b> : <b style={{ color: '#c0532a' }}>нет в карточке</b>} · наценка {money(sum - lineAmount({ name: r.name1c, qty: r.qty, price: pc, widthCm: r.widthCm }))} ₸</div> })()}
                  {/* Бонусный товар («Долг товар»): цена соседа и у кого взяли — мелко и неярко,
                      клиенту через прилавок не прочитать. Бонус = (цена − цена соседа) × кол-во. */}
                  {bon && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 10.5, color: '#a09889' }}>соседа</span>
                      <input value={r.bonusCost ? String(r.bonusCost) : ''} inputMode="decimal" placeholder="0"
                        onChange={e => patchRow(r.key, { bonusCost: num(e.target.value.replace(/[^0-9.,]/g, '')) })}
                        style={{ width: 62, height: 26, padding: '2px 6px', fontSize: 11.5, color: '#8a8377', background: 'transparent', border: '1px dashed #ddd7cd', borderRadius: 7, fontFamily: 'inherit', outline: 'none' }} />
                      <button onClick={() => setBonusPick(r.key)} style={{ border: 'none', background: '#efeaf8', color: r.bonusAgentId ? '#5b4a8a' : '#a09889', borderRadius: 6, padding: '3px 8px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 10.5, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {cags.find((c: any) => c.id === r.bonusAgentId)?.name || 'у кого ▾'}
                      </button>
                      <span style={{ marginLeft: 'auto', fontSize: 10.5, color: '#2e8a5e' }}>{r.bonusCost ? `бонус ${money(Math.max(0, (Number(r.price) - Number(r.bonusCost)) * Number(r.qty)))}` : 'впишите цену соседа'}</span>
                    </div>
                  )}
                  </div>
                )
              })}
            </div>

            {/* Бонус по чеку — мелкой серой строкой для продавца (клиент видит только сумму). */}
            {bonusRowsCart.length > 0 && bonusSum > 0 && (
              <div style={{ fontSize: 11, color: '#8a8377', lineHeight: 1.6 }}>
                бонус {money(bonusSum)} · вам {money(bonusSum - bonusHq)} · Адал Строй 2 {money(bonusHq)} · соседу вернуть {money(bonusToAgent)}
              </div>
            )}

            {/* скидка по чеку: ₸ или % */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 5 }}>
              <span style={{ fontSize: 12.5, color: '#5f5952' }}>Скидка</span>
              <div style={{ display: 'flex', border: '1.5px solid #e6e2dc', borderRadius: 9, overflow: 'hidden', flexShrink: 0 }}>
                {(['sum', 'pct'] as const).map(mo => <button key={mo} onClick={() => setDisc(d => ({ ...d, mode: mo }))} style={{ border: 'none', background: disc.mode === mo ? PRIMARY : '#fff', color: disc.mode === mo ? '#fff' : '#6b645b', padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 800 }}>{mo === 'sum' ? '₸' : '%'}</button>)}
              </div>
              <input value={disc.val} inputMode="decimal" placeholder="0" onChange={e => setDisc(d => ({ ...d, val: e.target.value.replace(/[^0-9.,]/g, '') }))} style={{ ...inp, width: 84, fontSize: 14 }} />
              {discSum > 0 && <span style={{ marginLeft: 'auto', fontSize: 13, color: '#c0532a', fontWeight: 800 }}>−{money(discSum)} ₸</span>}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 5, borderTop: '1px solid #f1ede8' }}>
              <span style={{ fontSize: 11.5, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em' }}>ИТОГО</span>
              <span style={{ fontSize: 12, color: '#a09889' }}>{rows.length} поз.</span>
              <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'baseline', gap: 8 }}>
                {discSum > 0 && <span style={{ fontSize: 13.5, color: '#a09889', textDecoration: 'line-through', fontWeight: 600 }}>{money(total)}</span>}
                <span style={{ fontSize: 19, fontWeight: 800 }}>{money(net)} ₸</span>
              </span>
            </div>

            {payOpen ? (
              <>
                <div style={{ display: 'flex', gap: 6 }}>
                  <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>Наличка<input value={pay.cash} inputMode="decimal" onChange={e => setPay(p => ({ ...p, cash: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ ...inp, marginTop: 3 }} /></label>
                  <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>Каспи<input value={pay.kaspi} inputMode="decimal" onChange={e => setPay(p => ({ ...p, kaspi: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ ...inp, marginTop: 3 }} /></label>
                  <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>QR<input value={pay.qr} inputMode="decimal" onChange={e => setPay(p => ({ ...p, qr: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ ...inp, marginTop: 3 }} /></label>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12.5, color: '#5f5952' }}>Сдача</span>
                  <input value={pay.change} inputMode="decimal" onChange={e => setPay(p => ({ ...p, change: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ ...inp, width: 78, fontSize: 13.5 }} />
                  <span style={{ marginLeft: 'auto', fontSize: 14, fontWeight: 800, color: debtN > 0 ? '#c0532a' : GREEN }}>долг {money(debtN)} ₸</span>
                </div>
                <div style={{ display: 'flex', gap: 7 }}>
                  <button onClick={() => setPayOpen(false)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', color: '#6b645b', borderRadius: 11, padding: '13px 14px', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>↑ Свернуть</button>
                  <button disabled={busy} onClick={() => doSell()} style={{ flex: 1, border: 'none', background: busy ? '#9bb5a6' : GREEN, color: '#fff', borderRadius: 11, padding: '13px 8px', cursor: busy ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : `💵 Продать · ${money(net)} ₸`}</button>
                </div>
              </>
            ) : ask ? (
              /* КОНТРОЛЬНЫЙ ШАГ: способ и сумма названы, чек пробивается только по «✓ Да, пробить». «Нет» — слева,
                 «Да» — широкая справа; первые полсекунды «Да» не принимается (второй тап двойного нажатия). */
              <div data-pay-ask style={{ border: `2px solid ${askCol}`, background: '#fff', borderRadius: 12, padding: '9px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 14, color: '#4a443c', lineHeight: 1.35 }}>
                  Пробить чек: <b style={{ color: askCol }}>{askLabel}</b> · <b>{money(net)} ₸</b>
                  <div style={{ fontSize: 12, color: '#6b645b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ask === 'head' ? 'долг чека уйдёт на Адал Строй (головной)' : ask === 'debt' ? `весь чек в долг на: ${buyerName}` : `покупатель: ${buyerName}`}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 7 }}>
                  <button disabled={busy} onClick={() => setAsk(null)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', color: '#6b645b', borderRadius: 11, padding: '13px 16px', cursor: 'pointer', fontSize: 14.5, fontWeight: 700, fontFamily: 'inherit' }}>✕ Нет</button>
                  <button disabled={busy} onClick={confirmPay} style={{ flex: 1, border: 'none', background: busy ? '#9bb5a6' : askCol, color: '#fff', borderRadius: 11, padding: '13px 8px', cursor: busy ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '… пробиваю' : '✓ Да, пробить'}</button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 7 }}>
                <button disabled={busy} onClick={() => quickPay('cash')} style={{ flex: 1, border: 'none', background: busy ? '#9bb5a6' : GREEN, color: '#fff', borderRadius: 11, padding: '13px 6px', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>💵 Нал</button>
                <button disabled={busy} onClick={() => quickPay('kaspi')} style={{ flex: 1, border: '1.5px solid #e6e2dc', background: '#fff', color: DARK, borderRadius: 11, padding: '13px 6px', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>Каспи</button>
                <button disabled={busy} onClick={() => quickPay('qr')} style={{ flex: 1, border: '1.5px solid #e6e2dc', background: '#fff', color: DARK, borderRadius: 11, padding: '13px 6px', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>QR</button>
                <button disabled={busy} onClick={() => quickPay('debt')} style={{ flex: 1, border: '1.5px solid #e6c9b8', background: '#fff8f5', color: '#c0532a', borderRadius: 11, padding: '13px 6px', cursor: 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>В долг</button>
                <button onClick={() => setPayOpen(true)} title="QR, сдача, смешанная оплата" style={{ width: 46, border: '1.5px solid #e6e2dc', background: '#fff', color: '#6b645b', borderRadius: 11, cursor: 'pointer', fontSize: 17, fontFamily: 'inherit' }}>⋯</button>
              </div>
            )}
            {/* Долг на головного: чек в долг на Адал Строй — гасит долг магазина перед ним (сразу, на отпускную). */}
            {hqBridge && !ask && <button disabled={busy} onClick={() => quickPay('head')} title="Долг чека уходит на Адал Строй и уменьшает долг магазина перед головным" style={{ marginTop: 7, width: '100%', border: '1.5px solid #cdb6e2', background: '#f7f3fc', color: '#7a3aaa', borderRadius: 11, padding: '11px 6px', cursor: busy ? 'default' : 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit' }}>🏢 В долг → Адал Строй (гасит долг магазина)</button>}
          </div>
          )}
        </div>
      )}

      {/* нижняя навигация */}
      {/* пока открыта клавиатура, нижние вкладки прячем — иначе они лезут поверх полей ввода */}
      <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, background: '#fff', borderTop: '1px solid #e6e2dc', display: kb > 0 ? 'none' : 'flex', zIndex: 100 }}>
        {([
          { key: 'cash' as Tab, icon: '💵', label: 'Касса' },
          { key: 'checks' as Tab, icon: '🧾', label: 'Чеки' },
          { key: 'debts' as Tab, icon: '💳', label: 'Долги' },
          { key: 'order' as Tab, icon: '📦', label: 'Заказ' },
        ]).map(({ key, icon, label }) => {
          const active = tab === key
          return (
            <button key={key} onClick={() => setTab(key)} style={{ flex: 1, border: 'none', background: 'none', padding: '7px 2px 9px', cursor: 'pointer', fontFamily: 'inherit', color: active ? PRIMARY : '#8a8377' }}>
              <div style={{ fontSize: 18, position: 'relative', display: 'inline-block' }}>{icon}{key === 'order' && chatNew > 0 && <span title="новые сообщения в чате по заказам" style={{ position: 'absolute', top: -4, right: -14, minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8, background: '#b03020', color: '#fff', fontSize: 10.5, fontWeight: 800, lineHeight: '16px', textAlign: 'center' }}>💬{chatNew}</span>}</div>
              <div style={{ fontSize: 10.5, fontWeight: active ? 800 : 600 }}>{label}</div>
            </button>
          )
        })}
      </div>

      {/* ВОЗВРАТ — шторка: выбрать позиции, КОЛ-ВО к возврату и счёт; сумма считается на лету */}
      {/* ПРАВКА ЧЕКА — шторка: кол-во, цена, удалить/добавить позицию, счета оплаты, скидка */}
      {editFor && (
        <div onClick={() => setEditFor(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 800 }}>✏️ Правка чека</div>
                <div style={{ fontSize: 12, color: '#8a8377', fontFamily: 'monospace' }}>№ {editFor.docNumber || editFor.id}</div>
              </div>
              <button onClick={() => setEditFor(null)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
            </div>

            <div style={{ padding: 12, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {editRows.map((r, i) => {
                const perCm = isIzdelie(r.name1c) && Number(r.widthCm) > 0
                const sum = lineAmount({ name: r.name1c, qty: num(r.qty), price: num(r.price), widthCm: r.widthCm })
                return (
                  <div key={r.posId || `new-${i}`} style={{ border: '1px solid #f1ede8', borderRadius: 10, padding: 9, display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600, color: DARK }}>{r.name1c}{r.widthCm ? ` · ${r.widthCm} см` : ''}</div>
                      <button onClick={() => setEditRows(rs => rs.filter((_, j) => j !== i))} title="Убрать позицию" style={{ border: 'none', background: '#f7f5f2', color: '#c0532a', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', fontSize: 14 }}>🗑</button>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <label style={{ fontSize: 11, color: '#8a8377' }}>кол-во
                        <input value={r.qty} inputMode="decimal" onChange={e => { const v = e.target.value.replace(/[^0-9.,]/g, ''); setEditRows(rs => rs.map((x, j) => j === i ? { ...x, qty: v, amt: undefined } : x)) }} style={{ ...inp, width: 78, marginTop: 3, textAlign: 'center' }} />
                      </label>
                      <label style={{ fontSize: 11, color: '#8a8377' }}>{perCm ? 'цена ₸/см' : 'цена ₸'}
                        <input value={r.price} inputMode="decimal" onChange={e => { const v = e.target.value.replace(/[^0-9.,]/g, ''); setEditRows(rs => rs.map((x, j) => j === i ? { ...x, price: v, amt: undefined } : x)) }} style={{ ...inp, width: 96, marginTop: 3, textAlign: 'right' }} />
                      </label>
                      <label style={{ marginLeft: 'auto', fontSize: 11, color: '#8a8377', textAlign: 'right' }}>сумма ₸
                        <input value={amtView(r.amt, sum)} inputMode="decimal" title="сумма строки — можно вписать, цена пересчитается"
                          onChange={e => { const v = e.target.value.replace(/[^0-9.,]/g, ''); setEditRows(rs => rs.map((x, j) => j === i ? { ...x, amt: v, price: String(priceFromAmt(num(v), num(x.qty), x.name1c, x.widthCm)) } : x)) }}
                          onBlur={() => setEditRows(rs => rs.map((x, j) => j === i ? { ...x, amt: undefined } : x))}
                          style={{ ...inp, width: 106, marginTop: 3, textAlign: 'right', fontWeight: 800 }} />
                      </label>
                    </div>
                  </div>
                )
              })}
              <button onClick={() => setEditCat(true)} style={{ border: '1.5px dashed #d8d3cc', background: '#fff', color: '#5f5952', borderRadius: 11, padding: '12px', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>＋ Добавить позицию из каталога</button>
            </div>

            <div style={{ padding: 12, borderTop: '1px solid #f1ede8', display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>Наличка<input value={editPay.cash} inputMode="decimal" onChange={e => setEditPay(p => ({ ...p, cash: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ ...inp, marginTop: 3, textAlign: 'right' }} /></label>
                <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>Каспи<input value={editPay.kaspi} inputMode="decimal" onChange={e => setEditPay(p => ({ ...p, kaspi: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ ...inp, marginTop: 3, textAlign: 'right' }} /></label>
                <label style={{ flex: 1, fontSize: 11, color: '#5f5952' }}>QR<input value={editPay.qr} inputMode="decimal" onChange={e => setEditPay(p => ({ ...p, qr: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="0" style={{ ...inp, marginTop: 3, textAlign: 'right' }} /></label>
                <label style={{ width: 96, fontSize: 11, color: '#5f5952' }}>Скидка ₸<input value={editDisc} inputMode="decimal" onChange={e => setEditDisc(e.target.value.replace(/[^0-9.,]/g, ''))} placeholder="0" style={{ ...inp, marginTop: 3, textAlign: 'right' }} /></label>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', fontSize: 13, color: '#5f5952' }}>
                <span>Итого к оплате</span>
                <span style={{ marginLeft: 'auto', fontSize: 18, fontWeight: 800, color: DARK }}>{money(editNet)} ₸</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', fontSize: 13, color: '#5f5952' }}>
                <span>Оплачено / долг</span>
                <span style={{ marginLeft: 'auto', fontWeight: 800, color: Math.max(0, editNet - (num(editPay.cash) + num(editPay.kaspi) + num(editPay.qr))) > 0 ? '#c0532a' : GREEN }}>
                  {money(num(editPay.cash) + num(editPay.kaspi) + num(editPay.qr))} / {money(Math.max(0, editNet - (num(editPay.cash) + num(editPay.kaspi) + num(editPay.qr))))} ₸
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: '#8a8377' }}>Старая накладная сторнируется, чек проводится заново — склад и касса пересчитаются.</div>
              <button disabled={busy} onClick={saveEdit} style={{ border: 'none', background: busy ? '#9bb5a6' : GREEN, color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: busy ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : `💾 Сохранить чек · ${money(editNet)} ₸`}</button>
            </div>
          </div>
        </div>
      )}

      {/* каталог для добавления позиции в правку чека */}
      {editCat && <StoreCatalog orgId={user.orgId} onPick={items => {
        setEditRows(rs => [...rs, ...items.map((it: any) => {
          const prod = products.find((p: any) => norm(p.name) === norm(it.name1c))
          return { productId: prod?.id, name1c: it.name1c, qty: String(it.qty || 1), price: String(Number(prod?.priceRetail) || 0), unit: it.unit || 'шт' }
        })])
        setEditCat(false)
      }} onClose={() => setEditCat(false)} />}

      {/* каталог для выдачи взамен при обмене */}
      {exCat && <StoreCatalog orgId={user.orgId} onPick={items => {
        setExOut(rs => [...rs, ...items.map((it: any) => {
          const prod = products.find((p: any) => norm(p.name) === norm(it.name1c))
          return { productId: prod?.id, name1c: it.name1c, qty: String(it.qty || 1), price: String(Number(prod?.priceRetail) || 0), unit: it.unit || 'шт' }
        })])
        setExCat(false)
      }} onClose={() => setExCat(false)} />}

      {/* ОБМЕН ПО ЧЕКУ: сверху — что сдают, снизу — что выдаём; суммы должны сойтись */}
      {exFor && (() => {
        const poss = (exFor.positions || [])
        const backSum = poss.filter((p: any) => exSel.has(p.id)).reduce((s: number, p: any) => s + lineAmount({ name: p.name1c || p.oral, qty: exQty[p.id] || 0, price: p.price, widthCm: p.widthCm }), 0)
        const outSum = exOutSum(exOut)
        const diff = Math.round(outSum - backSum)
        const even = backSum > 0 && outSum > 0 && Math.abs(diff) <= 0
        return (
          <div onClick={() => setExFor(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>🔄 Обмен по чеку</div>
                  <div style={{ fontSize: 12, color: '#8a8377', fontFamily: 'monospace' }}>№ {exFor.docNumber || exFor.id}</div>
                </div>
                <button onClick={() => setExFor(null)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
              </div>
              <div style={{ padding: 14, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 12.5, color: '#5f5952', fontWeight: 700 }}>Покупатель сдаёт — вернём на склад</div>
                {poss.map((p: any) => {
                  const rem = retRemain(exFor, p)
                  const done = rem <= 0.0000001
                  const on = exSel.has(p.id)
                  const q = exQty[p.id] || 0
                  const sum = lineAmount({ name: p.name1c || p.oral, qty: q, price: p.price, widthCm: p.widthCm })
                  return (
                    <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 11px', borderRadius: 10, border: `1.5px solid ${on ? '#2f5aa8' : '#eee9e2'}`, background: done ? '#f7f5f2' : on ? '#f2f6fd' : '#fff', opacity: done ? 0.6 : 1 }}>
                      <div onClick={() => !done && toggleExPos(p.id, rem)} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: done ? 'default' : 'pointer' }}>
                        <span style={{ width: 22, height: 22, borderRadius: 6, border: done ? 'none' : `2px solid ${on ? '#2f5aa8' : '#cfc8bd'}`, background: on ? '#2f5aa8' : done ? '#ddd6cc' : '#fff', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, flexShrink: 0 }}>{(on || done) ? '✓' : ''}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, color: DARK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name1c || p.oral}</div>
                          <div style={{ fontSize: 11.5, color: '#a09889' }}>продано {Number(p.qty)}{p.widthCm ? `×${p.widthCm}см` : ''} · {done ? 'уже возвращено' : `можно сдать ${rem}`}</div>
                        </div>
                        {on && <span style={{ fontSize: 13.5, fontWeight: 800 }}>{money(sum)}</span>}
                      </div>
                      {on && !done && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 32 }}>
                          <span style={{ fontSize: 12, color: '#5f5952' }}>Кол-во</span>
                          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 7 }}>
                            <button onClick={() => setExQ(p.id, q - 1, rem)} style={{ width: 32, height: 32, borderRadius: 8, border: '1.5px solid #e6e2dc', background: '#fff', fontSize: 17, cursor: 'pointer', color: '#6b645b' }}>−</button>
                            <input value={q} inputMode="decimal" onChange={e => setExQ(p.id, num(e.target.value.replace(/[^0-9.,]/g, '')), rem)} style={{ ...inp, width: 60, padding: '7px 6px', fontSize: 14, textAlign: 'center' }} />
                            <button onClick={() => setExQ(p.id, q + 1, rem)} style={{ width: 32, height: 32, borderRadius: 8, border: 'none', background: '#2f5aa8', color: '#fff', fontSize: 18, fontWeight: 700, cursor: 'pointer' }}>+</button>
                          </div>
                          <span style={{ fontSize: 11, color: '#a09889', width: 38, textAlign: 'right' }}>/ {rem}</span>
                        </div>
                      )}
                    </div>
                  )
                })}

                <div style={{ fontSize: 12.5, color: '#5f5952', fontWeight: 700, marginTop: 6 }}>Выдаём взамен</div>
                {exOut.map((r, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 11px', borderRadius: 10, border: '1.5px solid #eee9e2', background: '#fff' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, color: DARK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name1c}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 5 }}>
                        <input value={r.qty} inputMode="decimal" onChange={e => setExOut(rs => rs.map((x, j) => j === i ? { ...x, qty: e.target.value.replace(/[^0-9.,]/g, '') } : x))} style={{ ...inp, width: 62, padding: '6px', fontSize: 13, textAlign: 'center' }} />
                        <span style={{ fontSize: 12, color: '#a09889' }}>×</span>
                        <input value={r.price} inputMode="decimal" onChange={e => setExOut(rs => rs.map((x, j) => j === i ? { ...x, price: e.target.value.replace(/[^0-9.,]/g, '') } : x))} style={{ ...inp, width: 86, padding: '6px', fontSize: 13, textAlign: 'right' }} />
                      </div>
                    </div>
                    <span style={{ fontSize: 13.5, fontWeight: 800 }}>{money(lineAmount({ name: r.name1c, qty: num(r.qty), price: num(r.price) }))}</span>
                    <button onClick={() => setExOut(rs => rs.filter((_, j) => j !== i))} style={{ border: 'none', background: 'transparent', color: '#b3261e', cursor: 'pointer', fontSize: 16 }}>🗑</button>
                  </div>
                ))}
                <button onClick={() => setExCat(true)} style={{ border: '1.5px dashed #c7d6f0', background: '#f7faff', color: '#2f5aa8', borderRadius: 10, padding: '11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 700 }}>＋ добавить из каталога</button>
              </div>
              <div style={{ padding: 14, borderTop: '1px solid #f1ede8', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', background: even ? '#e9f6ee' : '#fdf3e4', borderRadius: 10, padding: '9px 12px', fontSize: 13, fontWeight: 700, color: even ? '#1f6b43' : '#8a5a12' }}>
                  <span>сдали {money(backSum)} ₸</span>
                  <span>выдали {money(outSum)} ₸</span>
                  <span style={{ marginLeft: 'auto' }}>{even ? '✓ суммы сходятся' : (backSum > 0 && outSum > 0 ? `разница ${money(Math.abs(diff))} ₸ — обмен только на равную сумму` : 'отметьте обе стороны')}</span>
                </div>
                <button disabled={busy || !even} onClick={doExchange} style={{ border: 'none', background: (busy || !even) ? '#bcc7da' : '#2f5aa8', color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: (busy || !even) ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : `🔄 Провести обмен · ${money(backSum)} ₸`}</button>
                <div style={{ fontSize: 11.5, color: '#8a8377' }}>Деньги не двигаются: сданное вернётся на склад, выданное спишется. Исходный чек остаётся в отчёте своего дня.</div>
              </div>
            </div>
          </div>
        )
      })()}

      {retFor && (() => {
        const poss = (retFor.positions || [])
        // Считаем по ЦЕНЕ ВОЗВРАТА (себестоимость или вписанная), а не по цене продажи.
        const selTotal = poss.filter((p: any) => retSel.has(p.id)).reduce((s: number, p: any) => s + lineAmount({ name: p.name1c || p.oral, qty: retQty[p.id] || 0, price: retPriceOf(p), widthCm: p.widthCm }), 0)
        const total = cardTotal(retFor)
        const paid = (Number(retFor.paidCash) || 0) + (Number(retFor.paidKaspi) || 0) + (Number(retFor.paidQr) || 0)
        const curDebt = Math.max(0, total - paid - Number(retFor.returnedSum || 0))
        const refund = Math.max(0, selTotal - curDebt)
        const selectAll = () => { const s = new Set<string>(); const q: Record<string, number> = {}; for (const p of poss) { const rem = retRemain(retFor, p); if (rem > 0) { s.add(p.id); q[p.id] = rem } } setRetSel(s); setRetQty(q) }
        return (
          <div onClick={() => setRetFor(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>↩ Возврат по чеку</div>
                  <div style={{ fontSize: 12, color: '#8a8377', fontFamily: 'monospace' }}>№ {retFor.docNumber || retFor.id}</div>
                </div>
                {/* Ошиблись товаром — не возврат, а правка чека: меняем позицию прямо отсюда
                    (пока по чеку нет возврата — после возврата править нельзя). */}
                {Number(retFor.returnedSum || 0) === 0 && (
                  <button onClick={() => { const c = retFor; setRetFor(null); openEdit(c) }} title="Поменять позицию, кол-во или цену в чеке"
                    style={{ border: '1.5px solid #d8d3cc', background: '#fff', color: DARK, borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 800, whiteSpace: 'nowrap' }}>✏️ Изменить чек</button>
                )}
                <button onClick={() => setRetFor(null)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
              </div>
              <div style={{ padding: 14, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={selectAll} style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 8, padding: '6px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: '#4a443c' }}>Весь чек</button>
                  <button onClick={() => setRetSel(new Set())} style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 8, padding: '6px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: '#4a443c' }}>Снять всё</button>
                </div>
                {poss.map((p: any) => {
                  const rem = retRemain(retFor, p)
                  const back = rem <= 0.0000001
                  const on = retSel.has(p.id)
                  const q = retQty[p.id] || 0
                  const perCm = isIzdelie(p.name1c || p.oral) && Number(p.widthCm) > 0
                  const cost = costPriceOf(p)
                  const pr = retPriceOf(p)
                  const sum = lineAmount({ name: p.name1c || p.oral, qty: q, price: pr, widthCm: p.widthCm })
                  return (
                    <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 11px', borderRadius: 10, border: `1.5px solid ${on ? PRIMARY : '#eee9e2'}`, background: back ? '#f7f5f2' : on ? '#fdf6f2' : '#fff', opacity: back ? 0.6 : 1 }}>
                      <div onClick={() => !back && toggleRetPos(p.id)} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: back ? 'default' : 'pointer' }}>
                        <span style={{ width: 22, height: 22, borderRadius: 6, border: back ? 'none' : `2px solid ${on ? PRIMARY : '#cfc8bd'}`, background: on ? PRIMARY : back ? '#ddd6cc' : '#fff', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, flexShrink: 0 }}>{(on || back) ? '✓' : ''}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, color: DARK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name1c || p.oral}</div>
                          <div style={{ fontSize: 11.5, color: '#a09889' }}>продано {Number(p.qty)}{p.widthCm ? `×${p.widthCm}см` : ''} · {back ? 'всё возвращено' : `можно вернуть ${rem}`}</div>
                        </div>
                        {on && <span style={{ fontSize: 13.5, fontWeight: 800 }}>{money(sum)}</span>}
                      </div>
                      {/* редактор кол-ва к возврату (не для полностью возвращённых) */}
                      {on && !back && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 32 }}>
                          <span style={{ fontSize: 12, color: '#5f5952' }}>Кол-во к возврату</span>
                          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 7 }}>
                            <button onClick={() => setRetQ(p.id, q - 1, rem)} style={{ width: 32, height: 32, borderRadius: 8, border: '1.5px solid #e6e2dc', background: '#fff', fontSize: 17, cursor: 'pointer', color: '#6b645b' }}>−</button>
                            <input value={q} inputMode="decimal" onChange={e => setRetQ(p.id, num(e.target.value.replace(/[^0-9.,]/g, '')), rem)} style={{ ...inp, width: 60, padding: '7px 6px', fontSize: 14, textAlign: 'center' }} />
                            <button onClick={() => setRetQ(p.id, q + 1, rem)} style={{ width: 32, height: 32, borderRadius: 8, border: 'none', background: PRIMARY, color: '#fff', fontSize: 18, fontWeight: 700, cursor: 'pointer' }}>+</button>
                          </div>
                          <span style={{ fontSize: 11, color: '#a09889', width: 38, textAlign: 'right' }}>/ {rem}{perCm ? ' шт' : ''}</span>
                        </div>
                      )}
                      {/* ЦЕНА ВОЗВРАТА: по умолчанию себестоимость, можно вписать свою. */}
                      {on && !back && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 32 }}>
                          <span style={{ fontSize: 12, color: '#5f5952' }}>Цена возврата{perCm ? ' (за см)' : ''}</span>
                          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 7 }}>
                            <input value={retPrice[p.id] ?? ''} inputMode="decimal" placeholder={String(cost)}
                              onChange={e => setRetPrice(m => ({ ...m, [p.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                              style={{ ...inp, width: 92, padding: '7px 6px', fontSize: 14, textAlign: 'right' }} />
                            {retPrice[p.id] ? (
                              <button onClick={() => setRetPrice(m => { const n = { ...m }; delete n[p.id]; return n })} title="Вернуть себестоимость"
                                style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 8, padding: '6px 9px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: '#6b645b' }}>↺</button>
                            ) : <span style={{ fontSize: 11, color: GREEN, fontWeight: 700, width: 86 }}>себестоим.</span>}
                          </div>
                        </div>
                      )}
                      {on && !back && pr !== cost && (
                        <div style={{ fontSize: 11, color: '#c0532a', paddingLeft: 32 }}>цена изменена вручную · себестоимость {money(cost)}{perCm ? ' /см' : ''}</div>
                      )}
                    </div>
                  )
                })}
                {/* счёт возврата */}
                <div style={{ marginTop: 4 }}>
                  <div style={{ fontSize: 12, color: '#5f5952', marginBottom: 6, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span>Счёт возврата</span>
                    {/* чем платили — тем и возвращаем: подсказка, чтобы деньги не ушли не с того счёта */}
                    <span style={{ fontWeight: 600, color: '#8a8377' }}>
                      чек оплачен: {[Number(retFor.paidCash) > 0 && `нал ${money(Number(retFor.paidCash))}`, Number(retFor.paidKaspi) > 0 && `каспи ${money(Number(retFor.paidKaspi))}`, Number(retFor.paidQr) > 0 && `QR ${money(Number(retFor.paidQr))}`].filter(Boolean).join(' · ') || 'в долг'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                    {accounts.length === 0 && <span style={{ fontSize: 12.5, color: '#c0532a' }}>Нет счетов кассы</span>}
                    {accounts.map((a: any) => {
                      const on = retAcc === a.id
                      const rec = payAccOf(retFor) === a.id   // рекомендованный — тот, которым платили
                      return <button key={a.id} onClick={() => setRetAcc(a.id)} style={{ border: on ? 'none' : `1.5px solid ${rec ? GREEN : '#e6e2dc'}`, background: on ? DARK : '#fff', color: on ? '#fff' : '#4a443c', borderRadius: 9, padding: '9px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700 }}>{a.name}{rec && !on ? ' ✓' : ''}</button>
                    })}
                  </div>
                </div>
              </div>
              <div style={{ padding: 14, borderTop: '1px solid #f1ede8', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', fontSize: 13, color: '#5f5952' }}>
                  <span>К возврату <span style={{ color: '#a09889' }}>(по себестоимости)</span></span><span style={{ marginLeft: 'auto', fontWeight: 800, color: DARK }}>{money(selTotal)} ₸</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', fontSize: 13, color: '#5f5952' }}>
                  <span>Касса минус <span style={{ color: '#a09889' }}>(остальное — в долг)</span></span><span style={{ marginLeft: 'auto', fontWeight: 800, color: refund > 0 ? '#c0532a' : GREEN }}>−{money(refund)} ₸</span>
                </div>
                <button disabled={busy || selTotal <= 0 || !retAcc} onClick={doReturn} style={{ border: 'none', background: (busy || selTotal <= 0 || !retAcc) ? '#d8b6a6' : '#c0532a', color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: (busy || selTotal <= 0 || !retAcc) ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : `↩ Провести возврат · ${money(selTotal)} ₸`}</button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* СОСТАВ ЧЕКА — шторка по тапу на чек */}
      {viewChk && (() => {
        const o = viewChk
        const poss = o.positions || []
        const t = cardTotal(o)
        const paidCash = Number(o.paidCash) || 0, paidKaspi = Number(o.paidKaspi) || 0, paidQr = Number(o.paidQr) || 0
        const paid = paidCash + paidKaspi + paidQr
        const debt = Math.max(0, t - paid)
        const time = fmtDateTime(o.delivered || o.createdAt)
        const retSum = Number(o.returnedSum || 0)
        return (
          <div onClick={() => setViewChk(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>🧾 Чек № {o.docNumber || o.id}</div>
                  <div style={{ fontSize: 12, color: '#8a8377' }}>{time}{o.seller ? ` · 👤 ${o.seller}` : ''} · {o.toName || o.contactName || o.fromName || 'Розница'}</div>
                </div>
                <button onClick={() => setViewChk(null)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
              </div>
              <div style={{ padding: 14, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {poss.map((p: any) => {
                  const sum = lineAmount({ name: p.name1c || p.oral, qty: p.qty, price: p.price, widthCm: p.widthCm })
                  const back = Number((o.returnedByPos || {})[p.id] || 0)
                  return (
                    <div key={p.id} style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '7px 0', borderBottom: '1px solid #f4f1ed' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, color: DARK }}>{p.name1c || p.oral}</div>
                        <div style={{ fontSize: 11.5, color: '#a09889' }}>{Number(p.qty)}{p.widthCm ? `×${p.widthCm}см` : ''} × {money(Number(p.price) || 0)}{back > 0 ? ` · ↩ возвращено ${back}` : ''}</div>
                      </div>
                      <span style={{ fontSize: 13.5, fontWeight: 800 }}>{money(sum)}</span>
                    </div>
                  )
                })}
              </div>
              <div style={{ padding: 14, borderTop: '1px solid #f1ede8', display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', fontSize: 13, color: '#5f5952' }}><span>Оплата</span><span style={{ marginLeft: 'auto' }}>{paidWhere(o) || [paidCash && `нал ${money(paidCash)}`, paidKaspi && `каспи ${money(paidKaspi)}`, paidQr && `QR ${money(paidQr)}`].filter(Boolean).join(' · ') || '—'}</span></div>
                {Number(o.discountSum) > 0 && <div style={{ display: 'flex', fontSize: 13, color: '#c0532a', fontWeight: 700 }}><span>Скидка</span><span style={{ marginLeft: 'auto' }}>−{money(Number(o.discountSum))} ₸{Number(o.discountPct) > 0 ? ` (${Number(o.discountPct)}%)` : ''}</span></div>}
                {checkDebt(o) > 0 && <div style={{ display: 'flex', fontSize: 13, color: '#c0532a', fontWeight: 700 }}><span>Долг (остаток)</span><span style={{ marginLeft: 'auto' }}>{money(checkDebt(o))} ₸</span></div>}
                {Number(o.changeSum) > 0 && <div style={{ display: 'flex', fontSize: 13, color: '#5f5952' }}><span>Сдача</span><span style={{ marginLeft: 'auto' }}>{money(Number(o.changeSum))} ₸</span></div>}
                {retSum > 0 && <div style={{ display: 'flex', fontSize: 13, color: '#c0532a', fontWeight: 700 }}><span>Возвращено</span><span style={{ marginLeft: 'auto' }}>{money(retSum)} ₸</span></div>}
                <div style={{ display: 'flex', alignItems: 'center', paddingTop: 6, borderTop: '1px solid #f1ede8' }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: '#6b645b', letterSpacing: '.04em' }}>ИТОГО · {poss.length} поз.</span>
                  <span style={{ marginLeft: 'auto', fontSize: 19, fontWeight: 800 }}>{money(t)} ₸</span>
                </div>
                {/* Погасить долг — открывает шторку со смешанной оплатой */}
                {checkDebt(o) > 0 && (
                  <button onClick={() => { const c = viewChk; setViewChk(null); openRepay(c) }} style={{ marginTop: 6, border: 'none', background: GREEN, color: '#fff', borderRadius: 11, padding: '12px', cursor: 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>💵 Погасить долг · {money(checkDebt(o))} ₸</button>
                )}
                {/* Правка чека: кол-во, цена, позиции и счета оплаты — без возврата и перепробития */}
                {retSum === 0 && (
                  <button onClick={() => { const c = viewChk; setViewChk(null); openEdit(c) }} style={{ marginTop: 6, border: '1.5px solid #d8d3cc', background: '#fff', color: DARK, borderRadius: 11, padding: '12px', cursor: 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>✏️ Изменить чек</button>
                )}
                {/* Изменить оплату: деньги приняли не на тот счёт — та же сумма раскладывается по счетам заново */}
                {Number(o.paidTotal) > 0 && (
                  <button onClick={() => { const c = viewChk; setViewChk(null); openPayEdit(c) }} style={{ border: '1.5px solid #d8d3cc', background: '#fff', color: DARK, borderRadius: 11, padding: '12px', cursor: 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>💳 Изменить оплату</button>
                )}
                <button onClick={() => { const c = viewChk; setViewChk(null); openReturn(c) }} style={{ marginTop: 6, border: '1.5px solid #e6c9b8', background: '#fff', color: '#c0532a', borderRadius: 11, padding: '12px', cursor: 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>↩ Возврат по чеку</button>
                <button onClick={() => { const c = viewChk; setViewChk(null); openExchange(c) }} style={{ border: '1.5px solid #c7d6f0', background: '#fff', color: '#2f5aa8', borderRadius: 11, padding: '12px', cursor: 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>🔄 Обмен по чеку</button>
                <button disabled={busy} onClick={() => doCancelSale(viewChk)} title="Полностью отменить продажу (товар на склад, деньги снять, чек аннулировать)" style={{ marginTop: 6, border: '1.5px solid #e6c9b8', background: '#fff8f5', color: '#c0532a', borderRadius: 11, padding: '12px', cursor: busy ? 'default' : 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>🗑 Отменить продажу</button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ИЗМЕНИТЬ ОПЛАТУ — как приняты деньги по чеку и новая раскладка той же суммы по счетам */}
      {peFor && (() => {
        const o = peFor
        const groups = peData?.groups || []
        const changed = groups.filter(peChanged)
        const bad = groups.find(g => Math.abs(peSum(g) - g.total) > 0.005)
        const ready = !!peData && changed.length > 0 && !bad
        const isBank = (name: string) => /банк/i.test(name || '')
        // Домино QR: насколько изменится сумма на банковском счёте (она же — инкассация головному за этот день)
        const qrMoves = changed.map(g => {
          const was = g.rows.filter(r => isBank(r.account)).reduce((s, r) => s + r.amount, 0)
          const now = peNew(g).filter(r => isBank(r.account)).reduce((s, r) => s + r.amount, 0)
          return { date: g.date, d: Math.round((now - was) * 100) / 100 }
        }).filter(x => Math.abs(x.d) > 0.005)
        const sm = { border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 8, padding: '8px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: '#4a443c', fontWeight: 700 } as const
        return (
          <div onClick={closePayEdit} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>💳 Изменить оплату</div>
                  <div style={{ fontSize: 12, color: '#8a8377' }}>{o.toName || o.contactName || o.fromName || 'Розница'} · № {o.docNumber || o.id} · чек {money(cardTotal(o))} ₸</div>
                </div>
                <button onClick={closePayEdit} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
              </div>
              {peAsk ? (
                <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto' }}>
                  <div style={{ fontSize: 21, fontWeight: 800, color: DARK }}>Изменить оплату?</div>
                  {changed.map(g => (
                    <div key={g.key} style={{ border: '1.5px solid #e6e2dc', borderRadius: 12, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div style={{ fontSize: 12.5, color: '#8a8377', fontWeight: 700 }}>{dmyOf(g.date)} · {g.kind === 'repay' ? 'погашение долга' : 'оплата при продаже'} · {money(g.total)} ₸</div>
                      <div style={{ fontSize: 15, color: '#8a8377' }}>Было: <span style={{ textDecoration: 'line-through' }}>{peText(g.rows)}</span></div>
                      <div style={{ fontSize: 17, fontWeight: 800, color: DARK }}>Станет: {peText(peNew(g))}</div>
                    </div>
                  ))}
                  <div style={{ fontSize: 13, color: '#5f5952', lineHeight: 1.45 }}>
                    Старая оплата по накладной отменится, новая встанет тем же днём. Чек, склад и долг покупателя не меняются — меняются остатки счетов и «Касса дня» за этот день.
                    {qrMoves.map(x => <div key={x.date} style={{ color: '#b4791a', fontWeight: 700 }}>QR за {dmyOf(x.date)}: инкассация головному {x.d > 0 ? 'вырастет' : 'уменьшится'} на {money(Math.abs(x.d))} ₸</div>)}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button disabled={busy} onClick={() => setPeAsk(false)} style={{ flex: 1, border: '1.5px solid #d8d3cc', background: '#fff', color: DARK, borderRadius: 12, padding: '16px 8px', cursor: 'pointer', fontSize: 16, fontWeight: 800, fontFamily: 'inherit' }}>✕ Нет</button>
                    <button disabled={busy} onClick={confirmPayEdit} style={{ flex: 2, border: 'none', background: busy ? '#9bb5a6' : GREEN, color: '#fff', borderRadius: 12, padding: '16px 8px', cursor: busy ? 'default' : 'pointer', fontSize: 16, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : '✓ Да, изменить'}</button>
                  </div>
                </div>
              ) : (
                <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto' }}>
                  {!peData && !peErr && <div style={{ fontSize: 14, color: '#8a8377', padding: '14px 0' }}>⏳ Загружаю оплаты чека…</div>}
                  {peErr && (
                    <div style={{ fontSize: 13.5, color: '#c0532a', fontWeight: 700 }}>
                      Не удалось загрузить оплаты чека ({peErr})
                      <button onClick={() => openPayEdit(o)} style={{ ...sm, marginLeft: 8 }}>↻ Повторить</button>
                    </div>
                  )}
                  {peData && !groups.length && (
                    <div style={{ fontSize: 13.5, color: '#5f5952', lineHeight: 1.45 }}>
                      {peData.locked.length ? 'Оплат, которые можно поменять здесь, по чеку нет.' : 'Денег по чеку ещё не принимали — весь чек в долге. Деньги принимает кнопка «Погасить долг».'}
                    </div>
                  )}
                  {groups.map((g, gi) => {
                    const accs = peAccs(g)
                    const left = Math.round((g.total - peSum(g)) * 100) / 100
                    return (
                      <div key={g.key} style={{ border: '1.5px solid #e6e2dc', borderRadius: 12, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 7 }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                          <span style={{ fontSize: 13, fontWeight: 800, color: DARK }}>{dmyOf(g.date)} · {g.kind === 'repay' ? 'погашение долга' : 'оплата при продаже'}</span>
                          <span style={{ marginLeft: 'auto', fontSize: 16, fontWeight: 800 }}>{money(g.total)} ₸</span>
                        </div>
                        <div style={{ fontSize: 12.5, color: '#8a8377' }}>Принято сейчас: {peText(g.rows)}</div>
                        {accs.map((a: any, ai: number) => (
                          <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ flex: 1, fontSize: 13.5, color: '#4a443c' }}>{a.name}</span>
                            <input ref={gi === 0 && ai === 0 ? cursorHere : undefined} data-pe={`${gi}-${ai}`} value={(peVals[g.key] || {})[a.id] ?? ''} inputMode="decimal" placeholder="0"
                              onFocus={e => e.target.select()}
                              onChange={e => { const val = e.target.value.replace(/[^0-9.,]/g, ''); setPeVals(m => ({ ...m, [g.key]: { ...(m[g.key] || {}), [a.id]: val } })) }}
                              onKeyDown={enterTo(ai + 1 < accs.length ? `input[data-pe="${gi}-${ai + 1}"]` : gi + 1 < groups.length ? `input[data-pe="${gi + 1}-0"]` : 'button[data-pe-go]') as any}
                              style={{ ...inp, width: 124 }} />
                            <button onClick={() => setPeVals(m => ({ ...m, [g.key]: { [a.id]: String(g.total) } }))} style={sm}>всё</button>
                          </div>
                        ))}
                        <div style={{ fontSize: 12.5, fontWeight: 700, color: Math.abs(left) <= 0.005 ? GREEN : '#c0532a' }}>
                          {Math.abs(left) <= 0.005 ? '✓ распределено' : left > 0 ? `осталось распределить ${money(left)} ₸` : `перебор ${money(-left)} ₸`}
                        </div>
                      </div>
                    )
                  })}
                  {!!peData?.locked.length && (
                    <div style={{ fontSize: 12.5, color: '#8a8377', lineHeight: 1.45 }}>
                      Здесь не меняется (внесено не кассой):
                      {peData.locked.map((l, i) => <div key={i}>{dmyOf(l.date)} · {l.account || 'без счёта'} · {money(l.amount)} ₸</div>)}
                    </div>
                  )}
                  {!!groups.length && <div style={{ fontSize: 12, color: '#8a8377' }}>Сумма оплаты не меняется — меняются только счета.</div>}
                  {!!groups.length && (
                    <button data-pe-go disabled={!ready} onClick={() => { if (!ready) return; peAskAt.current = Date.now(); setPeAsk(true) }}
                      style={{ border: 'none', background: ready ? GREEN : '#9bb5a6', color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: ready ? 'pointer' : 'default', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>
                      {bad ? 'Сумма по счетам не сходится' : !changed.length ? 'Оплата не изменена' : '💳 Изменить оплату'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )
      })()}

      {/* ПОГАШЕНИЕ ДОЛГА — шторка со смешанной оплатой (сумма по каждому счёту) */}
      {repayFor && (() => {
        const debt = checkDebt(repayFor)
        const entered = accounts.reduce((s: number, a: any) => s + num(repaySplit[a.id] || ''), 0)
        const over = entered > debt + 0.5
        return (
          <div onClick={() => setRepayFor(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, display: 'flex', flexDirection: 'column' }}>
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>💵 Погашение долга</div>
                  <div style={{ fontSize: 12, color: '#8a8377' }}>{repayFor.toName || repayFor.contactName || 'Розница'} · № {repayFor.docNumber || repayFor.id} · долг {money(debt)} ₸</div>
                </div>
                <button onClick={() => setRepayFor(null)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
              </div>
              <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, color: '#5f5952', fontWeight: 700 }}>📅 День погашения</span>
                  <input type="date" value={repayDate} onChange={e => setRepayDate(e.target.value || localDay())} style={{ ...inp, marginLeft: 'auto', width: 160 }} />
                </div>
                {repayDate !== localDay() && <div style={{ fontSize: 11.5, color: '#b4791a' }}>задним числом — деньги попадут в кассу за {repayDate}</div>}
                <div style={{ fontSize: 12, color: '#5f5952', fontWeight: 700 }}>Сумма по счетам (можно смешанно):</div>
                {accounts.map((a: any) => (
                  <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ flex: 1, fontSize: 13.5, color: '#4a443c' }}>{a.name}</span>
                    <input value={repaySplit[a.id] ?? ''} inputMode="decimal" placeholder="0" onChange={e => setRepaySplit(m => ({ ...m, [a.id]: e.target.value.replace(/[^0-9.,]/g, '') }))} style={{ ...inp, width: 120 }} />
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={() => setRepaySplit(accounts[0] ? { [accounts[0].id]: String(Math.round(debt)) } : {})} style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 8, padding: '6px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: '#4a443c' }}>Весь долг на 1-й счёт</button>
                  <button onClick={() => setRepaySplit({})} style={{ border: '1.5px solid #e6e2dc', background: '#fff', borderRadius: 8, padding: '6px 11px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: '#4a443c' }}>Очистить</button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', paddingTop: 6, borderTop: '1px solid #f1ede8' }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: '#6b645b' }}>К погашению</span>
                  <span style={{ marginLeft: 'auto', fontSize: 18, fontWeight: 800, color: over ? '#c0532a' : DARK }}>{money(Math.min(entered, debt))} ₸{over ? ` (лишнее ${money(entered - debt)} не спишется)` : ''}</span>
                </div>
                <button disabled={busy || entered <= 0} onClick={doRepaySubmit} style={{ border: 'none', background: (busy || entered <= 0) ? '#9bb5a6' : GREEN, color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: (busy || entered <= 0) ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : `💵 Погасить · ${money(Math.min(entered, debt))} ₸`}</button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ВЗЯЛИ / ОТДАЛИ ТОВАР В ДОЛГ — шторка: сосед (свой контрагент) + товар + кол-во */}
      {/* ↩ ВОЗВРАТ БЕЗ ЧЕКА — шторка: покупатель (необязательно) · товары из каталога (кол-во, цена, сумма) · счета выплаты. */}
      {fr && (() => {
        const setRow = (i: number, patch: Partial<FrRow>) => setFr(f => f ? { ...f, askAt: 0, rows: f.rows.map((r, k) => k === i ? { ...r, ...patch } : r) } : f)
        const dropRow = (i: number) => setFr(f => f ? { ...f, askAt: 0, rows: f.rows.filter((_, k) => k !== i) } : f)
        // правка счёта: до первой правки вся сумма стоит на первом счёте — фиксируем это и дальше правим вручную
        const setPay = (accId: string, v: string) => setFr(f => {
          if (!f) return f
          const base: Record<string, string> = f.touched ? { ...f.pay } : Object.fromEntries(accounts.map((a: any, k: number) => [a.id, k === 0 && frTotal > 0 ? String(frTotal) : '']))
          return { ...f, askAt: 0, touched: true, pay: { ...base, [accId]: v } }
        })
        const allTo = (accId: string) => setFr(f => f ? { ...f, askAt: 0, touched: true, pay: Object.fromEntries(accounts.map((a: any) => [a.id, a.id === accId ? String(frTotal) : ''])) } : f)
        const close = () => { if (!fr.rows.length || confirm('Закрыть возврат? Набранные товары не сохранятся.')) setFr(null) }
        const buyer = cags.find((c: any) => c.id === fr.contactId)?.name || 'Розничный покупатель'
        const ready = fr.rows.length > 0 && frTotal > 0
        return (
        <div onClick={() => { if (!fr.rows.length) setFr(null) }} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div data-fr onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '94vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 15, fontWeight: 800 }}>↩ Возврат без чека</div>
                <div style={{ fontSize: 12, color: '#8a8377' }}>товар — на склад, деньги — со счёта{backdated ? ` · днём ${workDate.split('-').reverse().join('.')}` : ''}</div>
              </div>
              <button onClick={close} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
            </div>
            <div style={{ padding: '12px 14px 0', display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
              <div>
                <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>ПОКУПАТЕЛЬ <span style={{ fontWeight: 500 }}>· можно не выбирать</span></div>
                <ContragentPicker contragents={cags} value={fr.contactId} onPick={(c: any) => setFr(f => f ? { ...f, askAt: 0, contactId: c?.id || '' } : f)} placeholder="Розничный покупатель" />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ flex: 1, fontSize: 11.5, color: '#8a8377', fontWeight: 700 }}>ТОВАРЫ{fr.rows.length ? ` · ${fr.rows.length} позиц.` : ''}</div>
                <button type="button" onClick={() => setShowFrCatalog(true)} style={{ border: `1.5px solid ${PRIMARY}`, background: '#fff', color: PRIMARY, borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>📖 {fr.rows.length ? 'Добавить ещё' : 'Выбрать из каталога'}</button>
              </div>
            </div>
            <div style={{ padding: '4px 14px', overflowY: 'auto', flex: 1, minHeight: 0 }}>
              {fr.rows.length === 0 && (
                <div onClick={() => setShowFrCatalog(true)} style={{ margin: '8px 0', padding: '18px 12px', border: '1.5px dashed #d9d3ca', borderRadius: 12, textAlign: 'center', color: '#8a8377', fontSize: 13, cursor: 'pointer' }}>
                  Выберите в каталоге, что вернули, — товары встанут сюда строками. Цена возврата подставится по себестоимости, её можно поправить.
                </div>
              )}
              {fr.rows.length > 0 && (
                <div style={{ display: 'flex', gap: 8, fontSize: 10.5, color: '#a09889', fontWeight: 700, padding: '6px 0 2px' }}>
                  <span style={{ flex: 1 }}>ТОВАР</span><span style={{ width: 70, textAlign: 'right' }}>КОЛ-ВО</span><span style={{ width: 92, textAlign: 'right' }}>ЦЕНА</span><span style={{ width: 86, textAlign: 'right' }}>СУММА</span><span style={{ width: 20 }} />
                </div>
              )}
              {fr.rows.map((r, i) => {
                const manual = r.cost > 0 && Math.abs(num(r.price) - r.cost) > 0.005
                return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderTop: i ? '1px solid #f6f3f0' : 'none' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700 }}>{r.name}</div>
                    <div style={{ fontSize: 11, color: manual ? '#b5651d' : '#a09889' }}>
                      {r.cost > 0 ? (manual ? <>цена вручную · себест. {money(r.cost)} <span onClick={() => setRow(i, { price: String(Number(r.cost.toFixed(6))) })} style={{ cursor: 'pointer', textDecoration: 'underline' }}>↺ вернуть</span></> : `по себестоимости${r.widthCm ? ' · за см' : ''}`) : 'себестоимости нет — впишите цену'}
                    </div>
                  </div>
                  <input data-fr-qty={i} value={r.qty} inputMode="decimal" placeholder="0"
                    onChange={e => setRow(i, { qty: e.target.value.replace(/[^0-9.,]/g, '') })} onFocus={e => e.target.select()}
                    onKeyDown={enterTo(`input[data-fr-price="${i}"]`) as any}
                    style={{ ...inp, width: 70, flexShrink: 0, fontSize: 16, fontWeight: 800, borderColor: num(r.qty) > 0 ? PRIMARY : '#e0a48d' }} />
                  <input data-fr-price={i} value={r.price} inputMode="decimal" placeholder="цена"
                    onChange={e => setRow(i, { price: e.target.value.replace(/[^0-9.,]/g, '') })} onFocus={e => e.target.select()}
                    onKeyDown={enterTo(`input[data-fr-qty="${i + 1}"]`) as any}
                    style={{ ...inp, width: 92, flexShrink: 0, fontSize: 14, borderColor: num(r.price) > 0 ? '#e6e2dc' : '#e0a48d' }} />
                  <b style={{ width: 86, flexShrink: 0, textAlign: 'right', fontSize: 14 }}>{money(frAmt(r))}</b>
                  <button onClick={() => dropRow(i)} title="Убрать строку" style={{ border: 'none', background: 'none', color: '#c88', cursor: 'pointer', fontSize: 17, padding: '4px 2px', flexShrink: 0, width: 20 }}>✕</button>
                </div>
                )
              })}
            </div>
            <div style={{ padding: '10px 14px 14px', display: 'flex', flexDirection: 'column', gap: 9, borderTop: '1px solid #f1ede8', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'baseline' }}>
                <span style={{ fontSize: 12.5, color: '#6b645b' }}>К возврату{fr.rows.length ? ` · ${fr.rows.length} позиц.` : ''}</span>
                <b style={{ marginLeft: 'auto', fontSize: 20 }}>{money(frTotal)} ₸</b>
              </div>
              {ready && <>
                <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700 }}>С КАКОГО СЧЁТА ВЫДАТЬ ДЕНЬГИ</div>
                {accounts.map((a: any) => (
                  <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600 }}>{a.name}</span>
                    <button type="button" onClick={() => allTo(a.id)} style={{ border: '1.5px solid #e6e2dc', background: frPay(a.id) >= frTotal - 0.005 ? '#eef7f1' : '#fff', color: frPay(a.id) >= frTotal - 0.005 ? GREEN : '#6b645b', borderRadius: 8, padding: '7px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 700 }}>всё</button>
                    <input data-fr-pay={a.id} value={fr.touched ? (fr.pay[a.id] || '') : (frPay(a.id) ? String(frPay(a.id)) : '')} inputMode="decimal" placeholder="0"
                      onChange={e => setPay(a.id, e.target.value.replace(/[^0-9.,]/g, ''))} onFocus={e => e.target.select()}
                      style={{ ...inp, width: 120, flexShrink: 0, fontSize: 15 }} />
                  </div>
                ))}
                {Math.abs(frRest) > 0.5 && (
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: frRest < 0 ? '#c0392b' : '#b5651d' }}>
                    {frRest < 0 ? `перебор ${money(-frRest)} ₸ — выдаёте больше суммы возврата` : `${money(frRest)} ₸ без выплаты — уйдёт в счёт долга покупателя${fr.contactId ? '' : ' (выберите покупателя)'}`}
                  </div>
                )}
              </>}
              {fr.askAt ? (
                <div data-fr-ask style={{ background: '#fdf3ee', border: `1.5px solid ${PRIMARY}`, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 2 }}>Провести возврат на {money(frTotal)} ₸?</div>
                  <div style={{ fontSize: 12.5, color: '#6b645b', marginBottom: 9 }}>
                    {fr.rows.length} позиц. встанут на склад · {frPaid > 0 ? `выдать ${accounts.filter((a: any) => frPay(a.id) > 0).map((a: any) => `${money(frPay(a.id))} ₸ (${a.name})`).join(' + ')}` : 'без выдачи денег'}{frRest > 0.5 ? ` · ${money(frRest)} ₸ в счёт долга` : ''} · {buyer}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={() => setFr(f => f ? { ...f, askAt: 0 } : f)} style={{ flex: 1, border: '1.5px solid #e6e2dc', background: '#fff', color: DARK, borderRadius: 11, padding: '12px 8px', cursor: 'pointer', fontSize: 14.5, fontWeight: 700, fontFamily: 'inherit' }}>✕ Нет</button>
                    <button data-fr-yes disabled={busy} onClick={frConfirm} style={{ flex: 2, border: 'none', background: busy ? '#cbb5a8' : PRIMARY, color: '#fff', borderRadius: 11, padding: '12px 8px', cursor: busy ? 'default' : 'pointer', fontSize: 14.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : '✓ Да, провести возврат'}</button>
                  </div>
                </div>
              ) : (
                <button data-fr-go disabled={busy || !ready} onClick={frAsk} style={{ border: 'none', background: (busy || !ready) ? '#cbb5a8' : PRIMARY, color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: (busy || !ready) ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>
                  {!fr.rows.length ? 'Сначала выберите товары' : `↩ Сделать возврат · ${money(frTotal)} ₸`}
                </button>
              )}
            </div>
          </div>
        </div>
        )
      })()}

      {/* ВЗЯЛИ / ОТДАЛИ В ДОЛГ — ЧЕК: сосед + все выбранные в каталоге товары строками, количество правится в строке. */}
      {gForm && (() => {
        const give = gForm.mode === 'give'; const acc = give ? BLUE : PRIMARY
        const totalQty = gForm.rows.reduce((a, r) => a + num(r.qty), 0)
        const setRow = (i: number, patch: Partial<{ qty: string; unit: string }>) => setGForm(f => f ? { ...f, rows: f.rows.map((r, k) => k === i ? { ...r, ...patch } : r) } : f)
        const dropRow = (i: number) => setGForm(f => f ? { ...f, rows: f.rows.filter((_, k) => k !== i) } : f)
        return (
        <div onClick={() => setGForm(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div data-gform onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              <div style={{ flex: 1 }}><div style={{ fontSize: 15, fontWeight: 800 }}>{give ? '➖ Отдали товар в долг' : '➕ Взяли товар в долг'}</div><div style={{ fontSize: 12, color: '#8a8377' }}>{give ? 'соседу — он вернёт товаром' : 'у соседа — вернём товаром'}</div></div>
              <button onClick={() => setGForm(null)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
            </div>
            <div style={{ padding: '14px 14px 0', display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
              <div>
                <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СОСЕД</div>
                <ContragentPicker contragents={cags} value={gForm.contragentId} onPick={(c: any) => setGForm(f => f ? { ...f, contragentId: c?.id || '' } : f)} placeholder="— выберите соседа —" />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ flex: 1, fontSize: 11.5, color: '#8a8377', fontWeight: 700 }}>ТОВАРЫ{gForm.rows.length ? ` · ${gForm.rows.length} позиц.` : ''}</div>
                <button type="button" onClick={() => setShowGCatalog(true)} style={{ border: `1.5px solid ${acc}`, background: '#fff', color: acc, borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>📖 {gForm.rows.length ? 'Добавить ещё' : 'Выбрать из каталога'}</button>
              </div>
            </div>
            {/* позиции чека — прокручиваются; шапка и кнопка записи стоят на месте */}
            <div style={{ padding: '4px 14px', overflowY: 'auto', flex: 1, minHeight: 0 }}>
              {gForm.rows.length === 0 && (
                <div onClick={() => setShowGCatalog(true)} style={{ margin: '8px 0', padding: '18px 12px', border: '1.5px dashed #d9d3ca', borderRadius: 12, textAlign: 'center', color: '#8a8377', fontSize: 13, cursor: 'pointer' }}>
                  Выберите в каталоге все товары сразу — они встанут сюда строками, количество можно поправить.
                </div>
              )}
              {gForm.rows.map((r, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 0', borderTop: i ? '1px solid #f6f3f0' : 'none' }}>
                  <div style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 700 }}>{r.productName}</div>
                  <input data-gform-qty={i} value={r.qty} inputMode="decimal" placeholder="0"
                    onChange={e => setRow(i, { qty: e.target.value.replace(/[^0-9.,]/g, '') })}
                    onFocus={e => e.target.select()}
                    onKeyDown={enterTo(`input[data-gform-qty="${i + 1}"]`) as any}
                    style={{ ...inp, width: 78, flexShrink: 0, boxSizing: 'border-box', textAlign: 'right', fontSize: 17, fontWeight: 800, borderColor: num(r.qty) > 0 ? acc : '#e0a48d' }} />
                  <input value={r.unit} onChange={e => setRow(i, { unit: e.target.value })} placeholder="шт" title="единица"
                    style={{ ...inp, width: 48, flexShrink: 0, boxSizing: 'border-box', textAlign: 'center', fontSize: 13, padding: '8px 4px' }} />
                  <button onClick={() => dropRow(i)} title="Убрать строку" style={{ border: 'none', background: 'none', color: '#c88', cursor: 'pointer', fontSize: 17, padding: '4px 2px', flexShrink: 0 }}>✕</button>
                </div>
              ))}
            </div>
            <div style={{ padding: '10px 14px 14px', display: 'flex', flexDirection: 'column', gap: 10, borderTop: '1px solid #f1ede8', flexShrink: 0 }}>
              {gForm.rows.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'baseline', fontSize: 12.5, color: '#6b645b' }}>
                  <span>{gForm.rows.length} позиц.</span>
                  <span style={{ marginLeft: 'auto' }}>всего <b style={{ fontSize: 15, color: DARK }}>{qfmt(totalQty)}</b></span>
                </div>
              )}
              <button disabled={busy || !gForm.rows.length} onClick={submitGForm} style={{ border: 'none', background: (busy || !gForm.rows.length) ? '#cbb5a8' : acc, color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: (busy || !gForm.rows.length) ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>
                {busy ? '…' : !gForm.rows.length ? 'Сначала выберите товары' : (give ? `➖ Записать (отдали) · ${gForm.rows.length} позиц.` : `➕ Записать долг · ${gForm.rows.length} позиц.`)}
              </button>
            </div>
          </div>
        </div>
        )
      })()}

      {/* ВЕРНУЛ / ПРИНЯЛ ТОВАРОМ — шторка: кол-во по позиции долга */}
      {/* ДОЛГ ТОВАРОВ — ЧЕК СОСЕДА (правило владельца 25.11.2026). В окне не одна позиция, а весь его долг этой
          стороны: по каждой видно, сколько отдали/взяли, сколько уже вернули товаром и деньгами, и остаток.
          Вписал количество там, где возвращают, выбрал «товаром» или «деньгами» — отмеченные гасятся одним действием. */}
      {gRet && (() => {
        const ours = gRet.dir === 'return'
        const col = ours ? '#c0532a' : BLUE
        const sel = gRet.rows.filter(r => num(r.qty) > 0)
        const selQty = sel.reduce((a, r) => a + num(r.qty), 0)
        const leftAll = gRet.rows.reduce((a, r) => a + r.left, 0)
        const setRow = (i: number, qty: string) => setGRet(g => g ? { ...g, rows: g.rows.map((r, k) => k === i ? { ...r, qty } : r) } : g)
        const fillAll = (on: boolean) => setGRet(g => g ? { ...g, rows: g.rows.map(r => ({ ...r, qty: on && r.left > 0.0005 ? String(r.left) : '' })) } : g)
        const openRows = gRet.rows.filter(r => r.left > 0.0005).length
        return (
        <div onClick={() => setGRet(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div data-gret onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 800 }}>{ours ? 'Погасить: товаром или деньгами' : 'Принять: товаром или деньгами'}</div>
                <div style={{ fontSize: 12, color: '#8a8377', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{gRet.contragentName} · {ours ? 'мы должны' : 'нам должны'} <b style={{ color: col }}>{qfmt(leftAll)}</b> · {openRows} позиц. с долгом{gRet.rows.length > openRows ? ` · ${gRet.rows.length - openRows} закрыто` : ''}</div>
              </div>
              <button onClick={() => setGRet(null)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
            </div>
            <div style={{ padding: '12px 14px 0', display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
              {/* переключатель: товаром / деньгами */}
              <div style={{ display: 'flex', gap: 8 }}>
                {([['goods', '↩ Товаром'], ['money', '💵 Деньгами']] as const).map(([m, lbl]) => (
                  <button key={m} onClick={() => setGRet(r => r ? { ...r, mode: m } : r)} style={{ flex: 1, border: 'none', borderRadius: 10, padding: '11px 6px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 800, background: gRet.mode === m ? (m === 'money' ? GREEN : PRIMARY) : '#f1efec', color: gRet.mode === m ? '#fff' : '#8a8377' }}>{lbl}</button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ flex: 1, fontSize: 11.5, color: '#8a8377', fontWeight: 700 }}>{gRet.mode === 'money' ? 'ПОЗИЦИИ ДОЛГА — сколько гасим деньгами' : (ours ? 'ПОЗИЦИИ ДОЛГА — сколько возвращаем' : 'ПОЗИЦИИ ДОЛГА — сколько принимаем')}</div>
                <button onClick={() => fillAll(true)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', color: '#4a443c', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 700 }}>все</button>
                <button onClick={() => fillAll(false)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', color: '#8a8377', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 }}>снять</button>
              </div>
            </div>
            {/* позиции долга: прокручиваются, шапка и кнопка записи остаются на месте */}
            <div style={{ padding: '4px 14px', overflowY: 'auto', flex: 1, minHeight: 0 }}>
              {gRet.rows.map((r, i) => {
                const on = num(r.qty) > 0
                // закрытая позиция: долга по ней уже нет — показываем для полноты чека, без поля ввода
                if (!(r.left > 0.0005)) return (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderTop: i ? '1px solid #f6f3f0' : 'none', opacity: .62 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#6b645b' }}>{r.productName}</div>
                      <div style={{ fontSize: 11.5, color: '#8a8377' }}>{ours ? 'взяли' : 'отдали'} {qfmt(r.total)}{r.back > 0.0005 ? ` · товаром ${qfmt(r.back)}` : ''}{r.paid > 0.0005 ? ` · деньгами ${qfmt(r.paid)}` : ''} {r.unit}</div>
                    </div>
                    <span style={{ fontSize: 11.5, fontWeight: 800, color: GREEN, whiteSpace: 'nowrap' }}>✓ закрыто</span>
                  </div>
                )
                return (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 0', borderTop: i ? '1px solid #f6f3f0' : 'none' }}>
                    <div onClick={() => { if (!on) setRow(i, String(r.left)); cursorSoon(`input[data-gret-qty="${i}"]`) }} style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: on ? DARK : '#4a443c' }}>{r.productName}</div>
                      <div style={{ fontSize: 11.5, color: '#8a8377' }}>
                        {ours ? 'взяли' : 'отдали'} {qfmt(r.total)}{r.back > 0.0005 ? ` · товаром ${qfmt(r.back)}` : ''}{r.paid > 0.0005 ? ` · деньгами ${qfmt(r.paid)}` : ''} · <b style={{ color: col }}>остаток {qfmt(r.left)} {r.unit}</b>
                      </div>
                    </div>
                    <input data-gret-qty={i} value={r.qty} inputMode="decimal" placeholder="0"
                      onChange={e => setRow(i, e.target.value.replace(/[^0-9.,]/g, ''))}
                      onFocus={e => e.target.select()}
                      onKeyDown={enterTo(`input[data-gret-qty="${i + 1}"]`) as any}
                      style={{ ...inp, width: 84, flexShrink: 0, boxSizing: 'border-box', textAlign: 'right', fontSize: 17, fontWeight: 800, borderColor: on ? col : '#e6e2dc', background: on ? '#fff' : '#faf8f6' }} />
                  </div>
                )
              })}
            </div>
            <div style={{ padding: '10px 14px 14px', display: 'flex', flexDirection: 'column', gap: 10, borderTop: '1px solid #f1ede8', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12.5, color: '#6b645b' }}>
                <span>Отмечено <b style={{ color: DARK }}>{sel.length}</b> из {openRows} позиц.</span>
                <span style={{ marginLeft: 'auto' }}>всего <b style={{ fontSize: 15, color: DARK }}>{qfmt(selQty)}</b></span>
              </div>
              {gRet.mode === 'money' && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>{ours ? 'СЧЁТ ОПЛАТЫ' : 'СЧЁТ ПРИХОДА'}</div>
                    <select value={gRet.accountId} onChange={e => setGRet(r => r ? { ...r, accountId: e.target.value } : r)} style={{ ...inp, width: '100%', boxSizing: 'border-box', fontSize: 15 }}>
                      <option value="">— выберите счёт —</option>
                      {accounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </div>
                  <div style={{ width: 150 }}>
                    <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СУММА (₸)</div>
                    <input data-gret-amount value={gRet.amount} inputMode="decimal" placeholder="0" onChange={e => setGRet(r => r ? { ...r, amount: e.target.value.replace(/[^0-9.,]/g, '') } : r)} style={{ ...inp, width: '100%', boxSizing: 'border-box', fontSize: 18, fontWeight: 800, textAlign: 'right' }} />
                  </div>
                </div>
              )}
              <div style={{ fontSize: 11.5, color: '#a09889' }}>можно указать больше остатка (переплата) — остаток не уйдёт в минус</div>
              <button disabled={busy || !sel.length} onClick={submitGRet} style={{ border: 'none', background: (busy || !sel.length) ? '#b9c4bd' : (gRet.mode === 'money' ? GREEN : (ours ? GREEN : BLUE)), color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: (busy || !sel.length) ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>
                {busy ? '…' : !sel.length ? 'Впишите количество' : gRet.mode === 'money' ? `💵 ${ours ? 'Оплатить' : 'Принять деньги'} · ${sel.length} позиц.` : (ours ? `↩ Записать возврат · ${sel.length} позиц.` : `↩ Записать (принял) · ${sel.length} позиц.`)}
              </button>
            </div>
          </div>
        </div>
        )
      })()}

      {/* ИНКАССАЦИЯ — шторка: счёт магазина + сумма → в QR-счёт головного */}
      {encOpen && (
        <div onClick={() => setEncOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1ede8', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1 }}><div style={{ fontSize: 15, fontWeight: 800 }}>{encMode === 'hq' ? '🏦 Инкассация → головной' : '🔄 Перевод между счетами'}</div><div style={{ fontSize: 12, color: '#8a8377' }}>{encMode === 'hq' ? 'деньги придут в QR-счёт магазина у головного' : 'деньги остаются в магазине · ' + ddmm(workDate)}</div></div>
              <button onClick={() => setEncOpen(false)} style={{ border: 'none', background: '#f7f5f2', color: '#6b645b', borderRadius: 9, padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>✕</button>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Переключатель режима: сдать головному ИЛИ перекинуть между своими счетами */}
              <div style={{ display: 'flex', gap: 6 }}>
                {([['hq', '🏢 Головному'], ['move', '🔄 Между счетами']] as const).map(([k, t]) => (
                  <button key={k} onClick={() => setEncMode(k as any)} style={{ flex: 1, border: 'none', borderRadius: 10, padding: '10px 6px', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit', background: encMode === k ? (k === 'hq' ? BLUE : '#7a3aaa') : '#f3f0ec', color: encMode === k ? '#fff' : '#6b645b' }}>{t}</button>
                ))}
              </div>
              <div>
                <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СЧЁТ СПИСАНИЯ</div>
                <select value={encAcc} onChange={e => setEncAcc(e.target.value)} style={{ ...inp, width: '100%', boxSizing: 'border-box', fontSize: 15 }}>
                  <option value="">— выберите счёт —</option>
                  {accounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
              {encMode === 'move' && (
                <div>
                  <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СЧЁТ ЗАЧИСЛЕНИЯ</div>
                  <select value={encTo} onChange={e => setEncTo(e.target.value)} style={{ ...inp, width: '100%', boxSizing: 'border-box', fontSize: 15 }}>
                    <option value="">— выберите счёт —</option>
                    {accounts.filter((a: any) => a.id !== encAcc).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </div>
              )}
              <div>
                <div style={{ fontSize: 11.5, color: '#8a8377', fontWeight: 700, marginBottom: 4 }}>СУММА (₸)</div>
                <input ref={cursorHere} value={encAmt} inputMode="decimal" placeholder="0" onChange={e => setEncAmt(e.target.value.replace(/[^0-9.,]/g, ''))} style={{ ...inp, width: '100%', boxSizing: 'border-box', fontSize: 20, fontWeight: 800 }} />
              </div>
              <button disabled={busy} onClick={encMode === 'hq' ? doEncashment : doMoveMoney} style={{ border: 'none', background: busy ? '#9bb5a6' : (encMode === 'hq' ? BLUE : '#7a3aaa'), color: '#fff', borderRadius: 12, padding: '14px 8px', cursor: busy ? 'default' : 'pointer', fontSize: 15.5, fontWeight: 800, fontFamily: 'inherit' }}>{busy ? '…' : (encMode === 'hq' ? '🏦 Инкассировать' : '🔄 Перевести')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Превью чека: чёткий вид + отправка в WhatsApp (принтера нет) */}
      {rcpt && (() => {
        const o = rcpt; const disc = Number(o.discountSum) || 0; const total = cardTotal(o)
        const buyer = o.toName || o.contactName || o.fromName || 'Розница'
        const payColor = (() => { const s = String(o.payment || '').toLowerCase(); if (s.includes('qr') || s.includes('кюар')) return BLUE; if (s.includes('касп') || s.includes('kaspi')) return '#7a3aaa'; if (s.includes('нал')) return GREEN; if (s.includes('долг')) return '#b4791a'; return '#6b7280' })()
        return (
          <div onClick={() => setRcpt(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(20,16,12,.55)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, backdropFilter: 'blur(2px)' }}>
            <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 350, maxHeight: '90vh', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ background: '#fff', borderRadius: 20, overflow: 'hidden', boxShadow: '0 16px 50px rgba(0,0,0,.3)', display: 'flex', flexDirection: 'column', maxHeight: '78vh' }}>
                {/* Шапка */}
                <div style={{ background: `linear-gradient(135deg, ${PRIMARY} 0%, #b94e2c 100%)`, color: '#fff', padding: '18px 20px 16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ fontSize: 19, fontWeight: 800, lineHeight: 1.1 }}>{orgName || 'Чек'}</div>
                    <div style={{ fontSize: 28, lineHeight: 1 }}>🧾</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                    <span style={{ background: 'rgba(255,255,255,.22)', borderRadius: 20, padding: '3px 11px', fontSize: 12.5, fontWeight: 700, fontFamily: 'ui-monospace, monospace' }}>№ {o.docNumber || o.id}</span>
                    <span style={{ fontSize: 12.5, opacity: .92 }}>{fmtDateTime(o.delivered || o.createdAt)}</span>
                  </div>
                </div>
                {/* Контрагенты */}
                <div style={{ padding: '12px 20px 4px', display: 'flex', gap: 18 }}>
                  <div><div style={{ fontSize: 10, color: PRIMARY, fontWeight: 800, letterSpacing: '.04em' }}>ПРОДАВЕЦ</div><div style={{ fontSize: 13.5, fontWeight: 700, color: BLUE }}>{o.seller || '—'}</div></div>
                  <div><div style={{ fontSize: 10, color: PRIMARY, fontWeight: 800, letterSpacing: '.04em' }}>ПОКУПАТЕЛЬ</div><div style={{ fontSize: 13.5, fontWeight: 700, color: GREEN }}>{buyer}</div></div>
                </div>
                {/* Позиции */}
                <div style={{ padding: '6px 20px', overflowY: 'auto' }}>
                  {rLines(o).map((r: any, i: number) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, padding: '9px 0', borderBottom: '1px solid #f3f0ec' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 700, color: DARK }}>{r.nm}</div>
                        <div style={{ fontSize: 12, color: BLUE, fontWeight: 600, marginTop: 1 }}>{r.qty}{r.cm} × {money(r.price)} ₸</div>
                      </div>
                      <div style={{ fontSize: 15, fontWeight: 800, color: GREEN, whiteSpace: 'nowrap' }}>{money(r.sum)}</div>
                    </div>
                  ))}
                </div>
                {/* Итог */}
                <div style={{ background: '#fdeee7', padding: '13px 20px' }}>
                  {disc > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#b94e2c', fontWeight: 600, marginBottom: 5 }}><span>Скидка</span><span>−{money(disc)} ₸</span></div>}
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 14, fontWeight: 800, color: DARK, letterSpacing: '.02em' }}>ИТОГО</span>
                    <span style={{ fontSize: 24, fontWeight: 800, color: PRIMARY }}>{money(total)} <span style={{ fontSize: 15 }}>₸</span></span>
                  </div>
                  <div style={{ marginTop: 9 }}><span style={{ background: payColor, color: '#fff', borderRadius: 20, padding: '4px 13px', fontSize: 12.5, fontWeight: 700 }}>💳 {payLabel(o)}</span></div>
                </div>
                <div style={{ textAlign: 'center', fontSize: 12.5, color: PRIMARY, fontWeight: 700, padding: '11px' }}>Спасибо за покупку! 🙌</div>
              </div>
              {checkDebt(o) > 0.5 && (
                <button onClick={() => { setRcpt(null); openRepay(o) }} style={{ border: 'none', background: GREEN, color: '#fff', borderRadius: 11, padding: '14px', fontSize: 15, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>💵 Погасить долг · {money(checkDebt(o))} ₸</button>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => sendWhatsApp(o)} style={{ flex: 1, border: 'none', background: '#25D366', color: '#fff', borderRadius: 11, padding: '13px', fontSize: 15, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>📲 WhatsApp</button>
                <button onClick={() => printCheck(o)} title="Печать (если есть принтер)" style={{ border: '1.5px solid #c9c3b8', background: '#fff', color: '#3a362f', borderRadius: 11, padding: '13px 14px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>🖨 Печать</button>
                <button onClick={() => setRcpt(null)} style={{ border: '1.5px solid #e0dbd2', background: '#fff', color: '#5f5952', borderRadius: 11, padding: '13px 14px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Закрыть</button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* У кого взяли бонусный товар: только свои контрагенты магазина. */}
      {bonusPick && (
        <div onClick={() => setBonusPick(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(38,35,31,.45)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 760, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 15, fontWeight: 800 }}>У кого взяли товар</div>
            <ContragentPicker contragents={cags} value={rows.find(r => r.key === bonusPick)?.bonusAgentId || ''}
              onPick={(c: any) => { patchRow(bonusPick, { bonusAgentId: c?.id || undefined }); setBonusPick(null) }} placeholder="— найти соседа —" />
            <button onClick={() => setBonusPick(null)} style={{ border: '1.5px solid #e6e2dc', background: '#fff', color: '#6b645b', borderRadius: 11, padding: '12px', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>Закрыть</button>
          </div>
        </div>
      )}
      {showCatalog && <StoreCatalog orgId={user.orgId} onPick={addFromCatalog} onClose={() => setShowCatalog(false)} />}
      {showGCatalog && <StoreCatalog orgId={user.orgId} onPick={onPickGForm} onClose={() => setShowGCatalog(false)} />}
      {showFrCatalog && <StoreCatalog orgId={user.orgId} onPick={onPickFr} onClose={() => { setShowFrCatalog(false); setFr(f => (f && !f.rows.length ? null : f)) }} />}
      <PushSetup />
    </div>
  )
}
