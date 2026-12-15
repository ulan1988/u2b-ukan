'use client'
import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import Sidebar, { type NavItem } from '@/components/admin/Sidebar'
import Topbar from '@/components/admin/Topbar'
import CardModal from '@/components/admin/CardModal'
import ChatWidget from '@/components/ChatWidget'
import AppBadge from '@/components/AppBadge'
import PushSetup from '@/components/PushSetup'
import { COLORS } from '@/lib/colors'
import { fetchOrders, orderAction, logout, fetchUsers } from '@/lib/adminApi'
import { fetchRefs } from '@/lib/api/refs'
import { getOrgId, setOrgId as persistOrg } from '@/lib/org'
import { useLiveData } from '@/lib/live'
import { matchWords } from '@/lib/search'
import InvoiceForm from '@/components/admin/InvoiceForm'
import ScreenView from '@/components/admin/ScreenView'
import { ScreenActiveContext } from '@/lib/screenActive'

// ПАНЕЛЬ ОТКРЫТЫХ ОКОН, как в 1С (слово владельца 15.12.2026: «переключусь — и вся моя работа исчезнет; хочу, чтобы
// открывалось снизу, как в 1С — приходные, расходные и финанс»). Документы открываются в оболочке и живут, пока их не
// закроют: ушли в другой пункт меню — окно свернулось вкладкой вниз со всем вписанным.
// ВСЕ ПУНКТЫ МЕНЮ — ВКЛАДКИ (слово владельца 15.12.2026: «примени ко всем вкладкам»): открытый экран не пересоздаётся
// при переходе, а живёт скрытым вкладкой в полосе (фильтры, вписанное, прокрутка — как были). Вернулись — экран
// подтягивает свежие данные (lib/screenActive: useLoad / useLiveData). Держим не больше MAX_KEPT экранов: лишний —
// тот, к которому дольше всех не возвращались.
const MAX_KEPT = 10
export type DocSpec = { id?: string; createKind?: 'purchase' | 'sale'; orgId?: string; fromId?: string; withLines?: boolean; linesOnly?: boolean; label?: string; onSaved?: () => void }
type DocWin = DocSpec & { key: string; label: string; dirty?: boolean }

export const NAV: NavItem[] = [
  { key: 'dashboard', label: 'Дашборд', icon: '📊' },
  { key: 'history', label: 'История', icon: '🕓' },
  // Доска логиста — копия кабинета логиста для админа (режим просмотра / режим логиста), правило 26.11.2026.
  { key: 'logistdesk', label: 'Доска логиста', icon: '🚚' },
  { key: 'incoming', label: 'Входящие', icon: '📥' },
  { key: 'reception', label: 'Приёмка', icon: '🔄' },
  { key: 'outgoing', label: 'Исходящие', icon: '📤' },
  { key: 'procurement', label: 'Закуп-отчёт', icon: '🛒' },
  // Воронка одной страницей: заказы → заказы поставщикам → приход → расход. Только показ.
  { key: 'movements', label: 'Документ движений', icon: '🔽' },
  { key: 'filter', label: 'Фильтр', icon: '🔍' },
  { key: 'accounting', label: 'У-Канбан', icon: '🗂' },
  { key: 'bookkeeping', label: 'Бухгалтерия', icon: '📒' },
  { key: 'money', label: 'Финанс', icon: '💵' },
  { key: 'cashday', label: 'Касса дня', icon: '🧾' },
  { key: 'calc', label: 'Расчёт', icon: '🧮' },
  { key: 'employees', label: 'Сотрудники', icon: '👥' },
  { key: 'dds', label: 'Статьи ДДС', icon: '📊' },
  { key: 'invoice_in', label: 'Приходные накладные', icon: '🧾' },
  { key: 'invoice_out', label: 'Расходные накладные', icon: '📄' },
  { key: 'archive', label: 'Архив', icon: '🗂' },
  { key: 'warehouse', label: 'Склад', icon: '🏭' },
  { key: 'production', label: 'Производство', icon: '🛠️' },
  { key: 'nomenclature', label: 'Номенклатура', icon: '📦' },
  { key: 'material', label: 'Материал', icon: '🧱' },
  { key: 'projects', label: 'Проекты', icon: '📁' },
  { key: 'settings', label: 'Настройки', icon: '⚙️' },
]

interface Ctx {
  user: any; orders: any[]; visible: any[]; loading: boolean; orgId: string; orgName: string
  act: (id: string, action: string) => Promise<void>; reload: () => Promise<void>; openCard: (o: any) => void
  openDoc: (spec: DocSpec) => void   // открыть накладную окном панели открытых окон
  // Орг-переключатель отдан экранам без общей шапки (Номенклатура и т.п.) — функция не теряется.
  orgs: { id: string; name: string; kind?: string; color?: string }[]; switchOrg: (id: string) => void; canSwitchOrg: boolean; orgColor: string
}
// Экраны-«листы» без общей шапки: своя шапка/поиск, рабочая область на всю высоту.
const BARE = ['money', 'accounting', 'calc', 'nomenclature', 'logistdesk']
const AdminContext = createContext<Ctx | null>(null)
export const useAdmin = () => useContext(AdminContext) as Ctx

function Toast({ msg, onClose }: { msg: string; onClose: () => void }) {
  useEffect(() => { const t = setTimeout(onClose, 2300); return () => clearTimeout(t) }, [onClose])
  return <div style={{ position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)', background: '#211f1c', color: '#fff', padding: '10px 22px', borderRadius: 10, fontSize: 14, fontWeight: 500, zIndex: 9999, animation: 'uktoast .25s ease both' }}>{msg}</div>
}

export default function AdminChrome({ user, children }: { user: { id: string; name: string; role: string; orgId: string }; children: React.ReactNode }) {
  const [orders, setOrders] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [sideOpen, setSideOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const pathname = usePathname() || ''
  const router = useRouter()
  const screen = pathname.split('/')[2] || 'incoming'

  // Организация: админ может переключаться между головной и филиалами (localStorage).
  const [orgId, setOrg] = useState<string>(user.orgId)
  const [orgs, setOrgs] = useState<{ id: string; name: string; kind?: string; color?: string }[]>([])
  // Пользователи-кабинеты филиалов (role='branch') — чтобы открыть кабинет мастера с ноутбука.
  const [branchUsers, setBranchUsers] = useState<{ orgId: string; slug?: string; active?: boolean }[]>([])
  useEffect(() => {
    fetchRefs().then((r: any) => {
      const os = r.organizations || []; setOrgs(os)
      const myKind = os.find((o: any) => o.id === user.orgId)?.kind
      const locked = user.role !== 'super_admin' && myKind && myKind !== 'hq'   // филиал-админ замкнут на свою орг
      const urlOrg = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('org') : null
      if (locked) {
        // Филиал видит ТОЛЬКО свою орг — игнорируем чужой ?org и переключатель.
        if (orgId !== user.orgId) setOrg(user.orgId)
        persistOrg(user.orgId)
        if (urlOrg !== user.orgId) router.replace(`${pathname}?org=${user.orgId}`)
      } else {
        // Головной: орг из URL (?org=) — приоритет (свой адрес у каждой орг), иначе localStorage.
        const pick = [urlOrg, getOrgId()].find((x: any) => x && os.some((o: any) => o.id === x))
        if (pick) { setOrg(pick as string); persistOrg(pick as string); if (!urlOrg) router.replace(`${pathname}?org=${pick}`) }
      }
    })
    // Кабинеты филиалов (для кнопки «Кабинет мастера») — пользователи со слагом (branch/admin филиала).
    fetchUsers().then((us: any[]) => setBranchUsers((us || []).filter(u => u.slug && ['branch', 'admin', 'super_admin'].includes(u.role)))).catch(() => {})
  }, [])
  const myKind = orgs.find(o => o.id === user.orgId)?.kind
  const canSwitchOrg = user.role === 'super_admin' || !myKind || myKind === 'hq'   // переключать орг может только головной
  const branchSlug = branchUsers.find(u => u.orgId === orgId && u.active !== false)?.slug
  // Смена орг → пишем её в URL (?org=); только для головного (филиал замкнут на свою орг).
  function switchOrg(id: string) { if (!canSwitchOrg) return; persistOrg(id); setOrg(id); router.replace(`${pathname}?org=${id}`) }
  const orgQ = (k: string) => `/admin/${k}?org=${orgId}`   // навигация сохраняет орг в адресе
  const orgColor = orgs.find(o => o.id === orgId)?.color || '#6b7280'   // цвет текущей орг — сквозной индикатор
  async function changeOrgColor(id: string, color: string) {
    setOrgs(prev => prev.map(o => o.id === id ? { ...o, color } : o))
    try { const { setOrgColor } = await import('@/lib/api/refs'); await setOrgColor(id, color) } catch {}
  }

  const load = useCallback(async () => { setOrders(await fetchOrders(orgId)); setLoading(false) }, [orgId])
  // Живое обновление: поллинг-страховка + при возврате на вкладку (из Улкана).
  useLiveData(load, [orgId])

  async function act(id: string, action: string) {
    const payload = action === 'cancel' ? { reason: (typeof window !== 'undefined' && window.prompt('Причина отмены?')) || '' } : {}
    const r = await orderAction(id, action, payload)
    if (!r.ok) { setToast(r.error || 'Ошибка'); return }
    await load()
  }
  const openCard = (o: any) => setSelectedId(o.id)

  // ── Панель открытых окон ─────────────────────────────────────────────────
  const [docs, setDocs] = useState<DocWin[]>([])
  const [activeDoc, setActiveDoc] = useState<string | null>(null)   // развёрнутое окно; null — все свёрнуты
  const [kept, setKept] = useState<string[]>(() => screen ? [screen] : [])     // открытые экраны (живут скрытыми), порядок — как открывали
  const seenAt = useRef<Record<string, number>>({})                             // когда экран последний раз был на виду
  useEffect(() => {
    if (!screen) return
    seenAt.current[screen] = Date.now()
    setKept(k => {
      let next = k.includes(screen) ? k : [...k, screen]
      while (next.length > MAX_KEPT) {
        const old = next.filter(x => x !== screen).sort((a, b) => (seenAt.current[a] || 0) - (seenAt.current[b] || 0))[0]
        next = next.filter(x => x !== old)
      }
      return next
    })
  }, [screen])
  // Прокрутка своя у каждого экрана: уходя — запоминаем, вернувшись — ставим как было.
  const mainRef = useRef<HTMLDivElement>(null)
  const scrollOf = useRef<Record<string, number>>({})
  const prevScreen = useRef(screen)
  useEffect(() => {
    const el = mainRef.current
    if (el && prevScreen.current !== screen) {
      scrollOf.current[prevScreen.current] = el.scrollTop
      requestAnimationFrame(() => { if (mainRef.current) mainRef.current.scrollTop = scrollOf.current[screen] || 0 })
    }
    prevScreen.current = screen
  }, [screen])
  useEffect(() => { setActiveDoc(null) }, [pathname])   // ушли в другой пункт меню — окна сворачиваются вниз
  const docsRef = useRef<DocWin[]>([]); docsRef.current = docs
  const openDoc = useCallback((spec: DocSpec) => {
    // Эта накладная уже открыта — просто разворачиваем её окно (второе окно того же документа не нужно).
    const same = spec.id ? docsRef.current.find(d => d.id === spec.id) : null
    if (same) { setActiveDoc(same.key); return }
    const key = 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const label = spec.label || (spec.id ? 'Накладная…' : spec.createKind === 'sale' ? 'Новая расходная' : 'Новая приходная')
    setDocs(prev => [...prev, { ...spec, key, label }]); setActiveDoc(key)
  }, [])
  const patchDoc = (key: string, p: Partial<DocWin>) => setDocs(prev => prev.map(d => d.key === key ? { ...d, ...p } : d))
  function closeDoc(key: string) { setDocs(prev => prev.filter(d => d.key !== key)); setActiveDoc(a => a === key ? null : a) }
  function askCloseDoc(d: DocWin) { if (d.dirty && !confirm(`«${d.label}»: есть несохранённые правки. Закрыть без сохранения?`)) return; closeDoc(d.key) }
  function closeScreen(k: string) { setKept(prev => prev.filter(x => x !== k)) }

  // Счётчики сайдбара = как показывают экраны: toacc-карточки идут в «К учёту»,
  // а не «Входящие» (иначе счётчик Входящих врёт, а вкладки пустые).
  const counts: Record<string, number> = {}
  for (const o of orders) {
    if (o.isCancelled) continue
    const key = (o.screen === 'incoming' && o.toacc) ? 'accounting' : o.screen
    counts[key] = (counts[key] || 0) + 1
  }
  // Новые карточки (как «Входящие» в дашборде) → бейдж на иконке PWA.
  const newCount = orders.filter(o => o.screen === 'incoming' && !o.toacc && !o.isDraft && !o.isCancelled).length
  const q = search.trim().toLowerCase()
  // В строку поиска карточки входит и id МАТЕРИ (parentCardId) — ищешь ЗКП, находишь и ПРД.
  const visible = q ? orders.filter(o => matchWords(q, o.id, o.parentCardId, o.fromName, o.comment)) : orders
  const title = NAV.find(n => n.key === screen)?.label || ''

  // Меню под выбранную орг: у ФИЛИАЛА (листогиб/магазин, kind ≠ hq) свои кабинеты (касса/стол
  // мастера) — прячем головные экраны потока заявок. У МАГАЗИНА (seller) вдобавок нет
  // производства/материала/проектов — прячем и их (не нужны, не грузят данные).
  const selKind = orgs.find(o => o.id === orgId)?.kind
  const isBranchOrg = !!selKind && selKind !== 'hq'
  const isSellerOrg = selKind === 'seller'
  const BRANCH_HIDE = ['logistdesk', 'incoming', 'reception', 'outgoing', 'procurement', 'movements']
  // Магазин (как в 1С): документы (приход/расход), ДДС, склад, касса. Карточные экраны убраны, кроме У-Канбан («всевидящее око»).
  const SELLER_HIDE = ['production', 'material', 'projects', 'dashboard', 'history', 'filter', 'bookkeeping', 'archive']
  // Головной (Адал Строй 2) не производит: без кабинета мастера, Производства, Материала и Расчёта.
  const isHqOrg = selKind === 'hq'
  const HQ_HIDE = ['production', 'material', 'calc']
  // «Расчёт» — только магазин (Кристалл): остальным орг он не нужен.
  const nav = NAV.filter(n => !(isBranchOrg && BRANCH_HIDE.includes(n.key)) && !(isSellerOrg && SELLER_HIDE.includes(n.key)) && !(isHqOrg && HQ_HIDE.includes(n.key)) && !(n.key === 'calc' && !isSellerOrg))

  // Открыт скрытый для магазина карточный экран (старая ссылка/закладка) → уходим на «Кассу дня».
  useEffect(() => {
    if (isSellerOrg && [...BRANCH_HIDE, ...SELLER_HIDE].includes(screen)) router.replace(`/admin/cashday?org=${orgId}`)
    else if (isHqOrg && HQ_HIDE.includes(screen)) router.replace(`/admin/dashboard?org=${orgId}`)
    // «Расчёт» открыт по старой ссылке не у магазина — уводим на дашборд. Только когда вид
    // орг уже известен (selKind пуст, пока грузятся организации — иначе выкинет и магазин).
    else if (selKind && !isSellerOrg && screen === 'calc') router.replace(`/admin/dashboard?org=${orgId}`)
  }, [isSellerOrg, isHqOrg, selKind, screen, orgId])

  const orgName = orgs.find(o => o.id === orgId)?.name || ''
  const ctx: Ctx = { user, orders, visible, loading, orgId, orgName, act, reload: load, openCard, openDoc, orgs, switchOrg, canSwitchOrg, orgColor }
  const navOf = (k: string) => NAV.find(n => n.key === k)
  // Экран, которого нет в меню этой организации (переадресация, чужой раздел), вкладкой не держим.
  const tabs = kept.filter(k => k === screen || nav.some(n => n.key === k))
  const showDock = docs.length > 0 || tabs.length > 1

  return (
    <div className="adm-shell" style={{ display: 'flex', background: COLORS.bg, fontFamily: "'Golos Text', system-ui, sans-serif", overflow: 'hidden' }}>
      {toast && <Toast msg={toast} onClose={() => setToast('')} />}
      {sideOpen && <div className="mobile-overlay" onClick={() => setSideOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 99, display: 'none' }} />}

      <Sidebar nav={nav} screen={screen} counts={counts} user={user}
        onNav={k => { router.push(orgQ(k)); setSideOpen(false) }} onRefresh={load}
        onLogout={async () => { await logout(); location.href = '/login' }}
        open={sideOpen} onClose={() => setSideOpen(false)}
        orgs={orgs} orgId={orgId} onOrg={switchOrg} orgColor={orgColor} canSwitchOrg={canSwitchOrg} />

      {/* Весь фон рабочей области = оттенок цвета текущей орг/филиала (чтобы не путать книги) */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: orgs.length > 1 ? orgColor + '1f' : COLORS.bg, transition: 'background .25s' }}>
        {/* Сквозная цветная полоса сверху = насыщенный цвет орг */}
        {orgs.length > 1 && <div style={{ height: 4, background: orgColor, flexShrink: 0 }} title={orgs.find(o => o.id === orgId)?.name} />}
        {/* Topbar скрыт на Финанс (money) и У-Канбан (accounting) — там своя шапка/поиск, старая мешает */}
        {/* На экранах со своей шапкой Topbar скрыт — даём отдельный бургер для телефона,
            иначе сайдбар (а в нём «Выйти») с телефона недоступен. */}
        {BARE.includes(screen) && (
          <button className="adm-burger" onClick={() => setSideOpen(true)} title="Меню"
            style={{ display: 'none', position: 'fixed', left: 10, bottom: 14, zIndex: 120, width: 46, height: 46, borderRadius: 14, border: 'none', background: COLORS.sidebar.bg, color: '#fff', fontSize: 20, alignItems: 'center', justifyContent: 'center', boxShadow: '0 6px 18px rgba(0,0,0,.28)', cursor: 'pointer', fontFamily: 'inherit' }}>☰</button>
        )}
        {/* «Расчёт» — лист на весь экран: шапку прячем, чтобы помещалось 15–18 позиций. */}
        {!BARE.includes(screen) && <Topbar title={title} orders={orders} search={search} onSearch={setSearch} onBurger={() => setSideOpen(v => !v)} orgs={orgs} orgId={orgId} onOrg={switchOrg} orgColor={orgColor} onOrgColor={changeOrgColor} branchSlug={isHqOrg ? undefined : branchSlug} canSwitchOrg={canSwitchOrg} hideOrderInfo={isSellerOrg} quiet={screen === 'reception'} extra={<ChatWidget placement="inline" myId={user.id} orgId={orgId} />} />}
        <div ref={mainRef} className={'adm-main' + (screen === 'logistdesk' ? ' adm-flush' : '')} style={{ flex: 1, overflowY: 'auto' }}>
          {loading ? <div style={{ padding: 40, color: COLORS.textMuted }}>Загрузка…</div>
            : <AdminContext.Provider value={ctx}>
                {children}
                {tabs.map(k => (
                  <div key={k} style={{ display: k === screen ? 'block' : 'none' }}>
                    <ScreenActiveContext.Provider value={k === screen}><ScreenView screen={k} /></ScreenActiveContext.Provider>
                  </div>
                ))}
              </AdminContext.Provider>}
        </div>
        {showDock && (
          <div className="adm-dock" style={{ height: 44, flexShrink: 0, background: '#2b2926', display: 'flex', alignItems: 'stretch', gap: 2, padding: '0 8px', overflowX: 'auto', position: 'relative', zIndex: 1001 }}>
            <span style={{ color: '#8f8a83', fontSize: 11, fontWeight: 700, letterSpacing: '.04em', display: 'flex', alignItems: 'center', padding: '0 8px', flexShrink: 0 }}>ОТКРЫТО</span>
            {tabs.map(k => {
              const on = k === screen && !activeDoc
              return (
                <span key={k} onClick={() => { setActiveDoc(null); if (k !== screen) router.push(orgQ(k)) }} title={`Экран «${navOf(k)?.label}» — вернуться к нему`}
                  style={{ ...dockTab, ...(on ? dockOn : {}) }}>
                  {navOf(k)?.icon} {navOf(k)?.label}
                  {k !== screen && <span onClick={e => { e.stopPropagation(); closeScreen(k) }} title="Закрыть экран" style={dockX}>✕</span>}
                </span>
              )
            })}
            {docs.map(d => {
              const on = activeDoc === d.key
              return (
                <span key={d.key} onClick={() => setActiveDoc(on ? null : d.key)} title={on ? 'Свернуть' : 'Открыть'} style={{ ...dockTab, ...(on ? dockOn : {}) }}>
                  📄 {d.label}{d.dirty && <span title="Есть несохранённые правки" style={{ color: '#f0a020' }}>●</span>}
                  <span onClick={e => { e.stopPropagation(); askCloseDoc(d) }} title="Закрыть" style={dockX}>✕</span>
                </span>
              )
            })}
          </div>
        )}
      </div>

      {/* Окна документов панели: свёрнутые живут скрытыми — вписанное не теряется. */}
      {!loading && <AdminContext.Provider value={ctx}>{docs.map(d => (
        <InvoiceForm key={d.key} id={d.id} createKind={d.createKind} orgId={d.orgId} fromId={d.fromId} withLines={d.withLines} linesOnly={d.linesOnly}
          docked hidden={activeDoc !== d.key} onMinimize={() => setActiveDoc(null)}
          onDirty={dirty => patchDoc(d.key, { dirty })} onTitle={t => patchDoc(d.key, { label: t })}
          onClose={() => closeDoc(d.key)} onSaved={() => { try { d.onSaved?.() } catch {} }} />
      ))}</AdminContext.Provider>}
      {selectedId && <CardModal id={selectedId} myId={user.id} onClose={() => setSelectedId(null)} onAction={act} onReload={load} />}
      {BARE.includes(screen) && screen !== 'calc' && <ChatWidget placement="top" myId={user.id} orgId={orgId} />}   {/* на экранах без общей шапки — плавающая сверху */}
      <AppBadge count={newCount} baseTitle="U2B ERP" />
      <PushSetup />
    </div>
  )
}

const dockTab: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', color: '#d9d5cf', fontSize: 13, whiteSpace: 'nowrap', cursor: 'pointer', borderTop: '3px solid transparent', flexShrink: 0, userSelect: 'none' }
const dockOn: React.CSSProperties = { background: '#fff', color: '#211f1c', borderTopColor: '#d24c1f', fontWeight: 700 }
const dockX: React.CSSProperties = { opacity: .55, fontSize: 12, padding: '2px 3px' }
