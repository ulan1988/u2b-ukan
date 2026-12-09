'use client'
// Касса дня (десктоп-финанс): дневная сверка филиала — доходы по способам (нал/каспи/QR/долг),
// проверка «оплаты+долг=продано», счета за день, остаток KASPI GOLD + перевод в банк,
// расходы (ЗП/текущие через «Деньги»), производство в запас, закрытие смены. Орг — из селектора.
import { Fragment, useState, useCallback, useEffect, useRef } from 'react'
import { COLORS } from '@/lib/colors'
import { useLiveData } from '@/lib/live'
import { useAdmin } from '@/components/admin/AdminChrome'
import ModalShell from '@/components/admin/accDocs/ModalShell'
import InvoiceForm from '@/components/admin/InvoiceForm'
import { payDebt } from '@/lib/api/orders'
import { cashDay, cashExpense, cashRemit, cashRemitUndo, cashMove, cashMoveUndo, cashReturnHQ, cashReturnUndo, cashTabelSet, cashTabelWage, cashPayZp, cashCloseShift, cashMonth, profitDay, profitPost, profitUnpost, bonusDay } from '@/lib/api/finmoney'
import { fmtTime, fmtDMY } from '@/lib/adminFmt'
import { shopSplitPct } from '@/lib/shopSplit'
import FreeReturnSheet from '@/components/FreeReturnSheet'

const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const m = (n: any) => Math.round(Number(n) || 0).toLocaleString('ru-RU')

export default function CashDayScreen({ orgId }: { orgId: string }) {
  const orgName = (useAdmin() as any)?.orgName || ''   // чьи счета — подпись в дропдаунах (не путать с головным)
  const [view, setView] = useState<'day' | 'month'>('day')
  // Прибыль дня: раскрытая строка «⚠ без цены» (по платежу) и открытая приходная для правки цены.
  const [noOpen, setNoOpen] = useState('')
  const [openDocId, setOpenDocId] = useState<string | null>(null)
  const [date, setDate] = useState(todayStr())
  // Блок «Движение денег» — шторка: свёрнут, открывают при нужде; выбор помнится на устройстве.
  const [flowOpen, setFlowOpen] = useState(false)
  useEffect(() => { try { setFlowOpen(localStorage.getItem('u2b_cd_flow') === '1') } catch {} }, [])
  const toggleFlow = () => setFlowOpen(v => { try { localStorage.setItem('u2b_cd_flow', v ? '0' : '1') } catch {} ; return !v })
  // Делёж магазина с головным на открытый день (lib/shopSplit: обычно 60/40, декабрь 2026 — 80/20).
  const SP = shopSplitPct(date)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [flash, setFlash] = useState('')
  const [cur, setCur] = useState({ articleId: '', who: '', accountId: '', amount: '' })   // текущий расход
  const [wageAcc, setWageAcc] = useState('')                    // счёт списания ЗП (дефолт/запасной)
  const [wpick, setWpick] = useState<Record<string, boolean>>({})  // ЗП: отмеченные счета списания (птички)
  const [wamt, setWamt] = useState<Record<string, string>>({})     // ЗП: сколько снять с каждого (пусто = остаток)
  const [wsel, setWsel] = useState<Record<string, boolean>>({})    // Табель: кто отмечен на смене (из employee_shifts)
  const [wedit, setWedit] = useState<Record<string, string>>({})   // Табель: ЗП за день, пока правят в поле
  const [wbonus, setWbonus] = useState<Record<string, string>>({})  // Выплата: бонус «+40%» вручную по сотруднику
  const [incas, setIncas] = useState({ cash: '', kaspi: '' })   // инкассация Нипа→головной (нал/каспи)
  const [retm, setRetm] = useState({ accountId: '', amount: '' })
  const [mvf, setMvf] = useState({ from: '', to: '', amount: '' })   // перевод между своими счетами (нал ⇄ каспи ⇄ банк)  // возврат денег ОТ головного на счёт филиала
  const [openCheck, setOpenCheck] = useState('')              // раскрытый чек в журнале дня
  const [bonus, setBonus] = useState<any>(null)        // бонусы дня: товар соседа мимо склада
  const [profit, setProfit] = useState<any>(null)             // прибыль дня: деление денег (себест / наценка)
  const [profitBusy, setProfitBusy] = useState(false)
  // Погашение долга прямо из блока «ДОЛГИ»: счёт + сумма, деньги приходят сегодняшним днём.
  const [debtFor, setDebtFor] = useState<any>(null)
  const [debtsOpen, setDebtsOpen] = useState(false)   // долги свёрнуты по умолчанию — разворачиваем кнопкой
  const [remitAmt, setRemitAmt] = useState<Record<string, string>>({})   // инкассация: сумма по каждому счёту филиала
  const [remitTo, setRemitTo] = useState<Record<string, string>>({})     // …и счёт-получатель у головного (по умолчанию — по правилу)
  const [debtAcc, setDebtAcc] = useState('')
  const [debtSum, setDebtSum] = useState('')
  const [debtBusy, setDebtBusy] = useState(false)
  const [ym, setYm] = useState(() => todayStr().slice(0, 7))
  const [month, setMonth] = useState<any>(null)
  const toast = (t: string) => { setFlash(t); setTimeout(() => setFlash(''), 2200) }
  const [frOpen, setFrOpen] = useState(false)   // «↩ Возврат без чека» — окно возврата (Нипа листогиб)

  const loadedKey = useRef('')
  const load = useCallback(async () => { const k = orgId + date; if (loadedKey.current !== k) setLoading(true); const d = await cashDay(orgId, date); loadedKey.current = k; setData(d); setWsel(Object.fromEntries(((d?.attendance || []) as string[]).map(id => [id, true]))); const defAcc = (d?.accounts || []).find((a: any) => a.name === 'Основная касса')?.id || (d?.accounts || [])[0]?.id || ''; setWageAcc(prev => prev || defAcc); setWpick(prev => Object.values(prev).some(Boolean) ? prev : (defAcc ? { [defAcc]: true } : {})); setLoading(false) }, [orgId, date])
  const monthKey = useRef('')
  const loadMonth = useCallback(async () => {
    if (monthKey.current !== orgId + ym) setLoading(true)
    const [y, mo] = ym.split('-').map(Number); const last = new Date(y, mo, 0).getDate()
    setMonth(await cashMonth(orgId, `${ym}-01`, `${ym}-${String(last).padStart(2, '0')}`)); monthKey.current = orgId + ym; setLoading(false)
  }, [orgId, ym])
  // Бонусы дня грузим вместе с днём — блок показывается, только если они были.
  useEffect(() => { if (view === 'day') bonusDay(orgId, date).then(setBonus).catch(() => setBonus(null)) }, [orgId, date, view])
  // Живое обновление: перезагрузка активного вида при realtime-сигнале (продажа/оплата в кабинете).
  useLiveData(() => { view === 'month' ? loadMonth() : load() }, [view, load, loadMonth])

  // Прибыль дня: посчитать (деньги дня делятся на себестоимость и наценку), провести, отменить.
  // «💵 Вернуть долг»: приход на выбранный счёт, привязан к накладной этого чека.
  // ДЕНЬ ПРИХОДА = ДЕНЬ, ОТКРЫТЫЙ В «КАССЕ ДНЯ» (правка 03.12.2026): раньше дата не передавалась и приход всегда
  // ложился сегодняшним днём — долг, принятый на экране 29.11 и 30.11, встал 03.12 и в тех днях его не было видно.
  async function doPayDebt() {
    if (!debtFor) return
    const sum = Math.round(Number(String(debtSum).replace(/\s/g, '').replace(',', '.')) || 0)
    if (!(sum > 0)) { toast('Укажите сумму'); return }
    if (!debtAcc) { toast('Выберите счёт'); return }
    setDebtBusy(true)
    const r: any = await payDebt({ cardId: debtFor.id, splits: [{ accountId: debtAcc, amount: sum }], date })
    setDebtBusy(false)
    if (r.ok) { toast(`✓ Погашено ${m(sum)} ₸ · ${debtFor.customer || ''} · день ${fmtDMY(date)}`); setDebtFor(null); setDebtSum(''); load() }
    else toast('⚠ ' + (r.error || 'Не удалось'))
  }

  const calcProfit = useCallback(async () => { setProfitBusy(true); setProfit(await profitDay(orgId, date)); setProfitBusy(false) }, [orgId, date])
  async function doProfitPost() {
    setProfitBusy(true); const r: any = await profitPost(orgId, date); setProfitBusy(false)
    if (r.ok) { toast(`✓ Прибыль проведена · ${m(r.data?.profit ?? 0)} ₸`); await calcProfit(); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  async function doProfitUnpost() {
    setProfitBusy(true); const r: any = await profitUnpost(orgId, date); setProfitBusy(false)
    if (r.ok) { toast('↩ Проводка прибыли отменена'); await calcProfit(); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }

  async function addCurrent() {
    const amount = Number((cur.amount || '').replace(',', '.')) || 0
    if (!cur.accountId || amount <= 0) { toast('Выберите счёт и сумму'); return }
    const art = (data?.expenseArticles || []).find((a: any) => a.id === cur.articleId)
    const article = art ? art.name : 'Текущий расход'
    const r: any = await cashExpense(orgId, { kind: 'current', who: cur.who, article, expenseArticleId: cur.articleId || undefined, accountId: cur.accountId, amount, date })
    if (r.ok) { toast('✓ Расход добавлен'); setCur({ articleId: '', who: '', accountId: '', amount: '' }); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  // Табель: отметить/снять сотрудника на смене — СРАЗУ сохраняем набор дня (начисление, деньги не трогаем).
  async function saveMarks(next: Record<string, boolean>) {
    setWsel(next)
    const ids = (data?.staff || []).filter((u: any) => next[u.id]).map((u: any) => u.id)
    const r: any = await cashTabelSet(orgId, ids, date)
    if (r.ok) load(); else toast('⚠ Табель не сохранился')
  }
  const toggleMark = (id: string) => saveMarks({ ...wsel, [id]: !wsel[id] })
  // ЗП за день, вписанная руками: что сейчас в поле (строкой), и сохранение по уходу из поля.
  const wageDay = (u: any) => Math.round(Number((data?.attWage || {})[u.id] ?? u.dailyWage) || 0)
  const wageStr = (id: string, def: number) => (wedit[id] !== undefined ? wedit[id] : String(Math.round((data?.attWage || {})[id] ?? def)))
  async function saveWage(id: string, val: string) {
    const num = Math.round(Number(String(val).replace(/s/g, '').replace(',', '.')) || 0)
    setWedit(w => { const n = { ...w }; delete n[id]; return n })
    const cur = Math.round((data?.attWage || {})[id] ?? Number((data?.staff || []).find((u: any) => u.id === id)?.dailyWage) ?? 0)
    if (num === cur) return
    const r: any = await cashTabelWage(orgId, id, num > 0 ? num : null, date)
    if (r.ok) { toast('✓ ЗП обновлена'); load() } else toast('⚠ ' + (r.error || 'Не вышло'))
  }
  // Бонус «+40%» сотрудника (введён вручную), число.
  const bonusEff = (id: string): number => Math.max(0, Math.round(Number(String(wbonus[id] ?? '').replace(/\s/g, '').replace(',', '.')) || 0))
  // Выплата ЗП+40% отмеченным: оклад (табель) + бонус (вручную по каждому).
  // Сумма со счёта при выдаче ЗП: вписанная руками, иначе «остаток» поровну между пустыми птичками.
  function zpSplits(payTotal: number) {
    const picked = (data?.accounts || []).filter((a: any) => wpick[a.id])
    const val = (id: string) => String(wamt[id] ?? '').trim()
    const typed = picked.filter((a: any) => val(a.id)), blanks = picked.filter((a: any) => !val(a.id))
    const typedSum = typed.reduce((s: number, a: any) => s + (Number(val(a.id).replace(',', '.')) || 0), 0)
    const rest = Math.max(0, Math.round(payTotal - typedSum))
    const each = blanks.length ? Math.floor(rest / blanks.length) : 0
    return picked.map((a: any, i: number) => {
      if (val(a.id)) return { accountId: a.id, amount: Math.round(Number(val(a.id).replace(',', '.')) || 0) }
      const isLast = blanks[blanks.length - 1]?.id === a.id
      return { accountId: a.id, amount: isLast ? rest - each * (blanks.length - 1) : each }
    }).filter((x: any) => x.amount > 0)
  }
  async function payZp(payTotal: number, names?: string[], opts?: { skip?: boolean }) {
    const bonuses = (data?.staff || []).filter((u: any) => wsel[u.id]).map((u: any) => ({ employeeId: u.id, amount: bonusEff(u.id) }))
    if (!bonuses.length) { toast('Отметьте в табеле кто на смене'); return }
    // Переспрашиваем ВСЕГДА: деньги списываются со счёта, повтор по ошибке дорого стоит.
    // opts.skip — вызывающий уже переспросил (повторная выдача «уже выдано»), второй раз не спрашиваем.
    const who = (names || []).length ? `: ${(names || []).join(', ')}` : ''
    if (!opts?.skip && !confirm(`Выдать ${m(payTotal)} ₸${who}? Деньги спишутся со счёта.`)) return
    const splits = zpSplits(payTotal)
    if (!splits.length) { toast('Отметьте счёт списания и сумму'); return }
    const r: any = await cashPayZp(orgId, splits[0].accountId, date, bonuses, splits)
    if (r.ok) { toast(`✓ Выдано ${data?.kind === 'producer_seller' ? 'ЗП' : 'ЗП+' + SP.shop + '%'}: ${r.count} чел · ${m(r.total)}`); setWbonus({}); setWamt({}); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  // Инкассация Нипа → головной СО СПЛИТОМ: нал → ГО Осн.касса, каспи(GOLD) → ГО Банковский счёт.
  // Сдача головному ПО КАЖДОМУ СЧЁТУ: сколько ушло с Осн.кассы, с KASPI GOLD, с банка —
  // у каждого свой счёт-получатель у головного (каспи-голд не валится в банк).
  async function doRemit() {
    const splits = Object.entries(remitAmt).map(([accountId, v]) => ({ accountId, amount: Number(String(v).replace(',', '.')) || 0, toAccountId: remitTo[accountId] || undefined })).filter(x => x.amount > 0)
    if (!splits.length) { toast('Укажите сумму хотя бы по одному счёту'); return }
    const r: any = await cashRemit(orgId, 0, 0, date, splits)
    if (r.ok) { toast(`🏢 Сдано головному: ${m(splits.reduce((s, x) => s + x.amount, 0))} ₸`); setRemitAmt({}); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  // Отмена сдачи за день: убирает обе проводки пары (у филиала и у головного).
  async function undoRemit() {
    if (!confirm('Отменить сдачу головному за этот день? Деньги вернутся на счета филиала.')) return
    const r: any = await cashRemitUndo(orgId, date)
    if (r.ok) { toast(`↩ Сдача отменена: ${m(r.total)}`); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  // 🔄 Перевод между СВОИМИ счетами: деньги остаются в орг (нал положили на каспи и т.п.).
  // Пишется строкой «Перемещение» в «Деньгах», долг перед головным не трогает.
  async function doMove() {
    const accs = data?.accounts || []
    const from = mvf.from || accs[0]?.id || '', to = mvf.to || accs.find((a: any) => a.id !== from)?.id || ''
    const amount = Number((mvf.amount || '').replace(',', '.')) || 0
    if (!from || !to || from === to) { toast('Выберите разные счета'); return }
    if (amount <= 0) { toast('Укажите сумму'); return }
    const r: any = await cashMove(orgId, from, to, amount, date)
    if (r.ok) { toast(`🔄 ${m(r.amount)} ₸: ${r.from} → ${r.to}`); setMvf({ from, to, amount: '' }); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  async function undoMove(rowId: string) {
    if (!confirm('Удалить этот перевод? Деньги вернутся на счёт списания.')) return
    const r: any = await cashMoveUndo(orgId, rowId, date)
    if (r.ok) { toast('↩ Перевод удалён'); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  // Возврат от головного: выручка уже сдана, а на ЗП денег нет — ГО возвращает на выбранный счёт.
  async function doReturn() {
    const acc = retm.accountId || (data?.accounts || []).find((a: any) => /банков/i.test(a.name))?.id || (data?.accounts || [])[0]?.id
    const amount = Number((retm.amount || '').replace(',', '.')) || 0
    if (!acc || amount <= 0) { toast('Выберите счёт и сумму'); return }
    const r: any = await cashReturnHQ(orgId, acc, amount, date)
    if (r.ok) { toast(`↩ Головной вернул ${m(r.amount)} → ${r.to}`); setRetm({ accountId: acc, amount: '' }); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  async function undoReturn() {
    if (!confirm('Отменить возврат от головного за этот день?')) return
    const r: any = await cashReturnUndo(orgId, date)
    if (r.ok) { toast(`↩ Возврат отменён: ${m(r.total)}`); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }
  async function close() {
    if (!confirm('Закрыть смену? Расходы будут проведены.')) return
    const r: any = await cashCloseShift(orgId, date)
    if (r.ok) { toast(r.warn ? '✓ Смена закрыта · ⚠ ' + r.warn : '✓ Смена закрыта'); load() } else toast('⚠ ' + (r.error || 'Не удалось'))
  }

  const inc = data?.income || { cash: 0, kaspi: 0, qr: 0, debt: 0, total: 0 }
  // Факт по счетам за день (из payments) — то же, что видно в «Деньгах»/финансах.
  const fact: any = (data?.income as any)?.fact || {}
  // Лента чеков дня: продажи и «прочий доход» вперемешку по времени.
  const tsOf = (v: any) => { const x = String(v || ''); const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(x) ? x : x.replace(' ', 'T') + 'Z'); return isFinite(d.getTime()) ? d.getTime() : 0 }
  const dayFeed = [
    ...((data?.cards || []) as any[]).map(c => ({ kind: 'check' as const, t: tsOf(c.ts), c })),
    ...((data?.otherIncome?.rows || []) as any[]).map(r => ({ kind: 'oi' as const, t: tsOf(r.ts), r })),
  ].sort((a, b) => b.t - a.t)
  const chk = data?.check || { ok: true, diff: 0 }
  const accts = data?.accounts || []
  const card: React.CSSProperties = { background: COLORS.white, borderRadius: 14, boxShadow: `0 0 0 1.5px ${COLORS.border}`, padding: 16 }
  const kpi = (label: string, val: string, color: string, sub?: React.ReactNode) => (
    <div style={{ ...card, padding: '12px 14px', flex: 1, minWidth: 120 }}>
      <div style={{ fontSize: 12, color: COLORS.textLight, fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color, marginTop: 4 }}>{val}</div>
      {sub ? <div style={{ fontSize: 11.5, color: COLORS.textLight, marginTop: 2 }}>{sub}</div> : null}
    </div>
  )

  return (
    <div className="anim-fade cd-root">
      {frOpen && <FreeReturnSheet orgId={orgId} adminOrg date={date} who="Касса дня" onClose={() => setFrOpen(false)} onDone={load} />}
      {flash && <div style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: COLORS.dark, color: '#fff', padding: '10px 22px', borderRadius: 10, fontSize: 14, zIndex: 9999 }}>{flash}</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18, flexWrap: 'wrap' }}>
        <div style={{ fontWeight: 700, fontSize: 22 }}>💵 Касса</div>
        <div style={{ display: 'flex', gap: 4, background: COLORS.bg, borderRadius: 9, padding: 3 }}>
          {(['day', 'month'] as const).map(v => <button key={v} onClick={() => setView(v)} style={{ padding: '6px 16px', borderRadius: 7, border: 'none', fontSize: 13.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: view === v ? COLORS.white : 'transparent', color: view === v ? COLORS.primary : COLORS.textMuted, boxShadow: view === v ? `0 0 0 1px ${COLORS.border}` : 'none' }}>{v === 'day' ? 'День' : 'Месяц'}</button>)}
        </div>
        {view === 'day'
          ? <input type="date" value={date} onChange={e => setDate(e.target.value)} style={{ padding: '8px 12px', borderRadius: 8, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontFamily: 'inherit' }} />
          : <input type="month" value={ym} onChange={e => setYm(e.target.value)} style={{ padding: '8px 12px', borderRadius: 8, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontFamily: 'inherit' }} />}
        <button onClick={() => view === 'day' ? load() : loadMonth()} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: COLORS.primary, color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>Обновить</button>
        {loading && <span style={{ color: COLORS.textMuted }}>Загрузка…</span>}
        {/* КОПИЛКА ДОЛИ МАГАЗИНА: наши 40% с каспи/QR и 50% с наличных копятся с начала месяца,
            из них платится ЗП. Видно всегда — владелец следит, сколько ещё осталось. */}
        {(data as any)?.share && (() => {
          const sh = (data as any).share
          const left = Math.round(Number(sh.left) || 0)
          const neg = left < 0
          return (
            <div title={`Доля магазина с ${String(sh.from).slice(8)}.${String(sh.from).slice(5, 7)}: накоплено ${m(sh.earned)} ₸ (доля магазина в прочем доходе), выдано ЗП ${m(sh.zp)} ₸`}
              style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, background: neg ? '#fdeeea' : '#e8f5ee', border: `1.5px solid ${neg ? '#f0c4b8' : '#b7d9c6'}`, borderRadius: 10, padding: '6px 12px' }}>
              <span style={{ fontSize: 12, color: COLORS.textMuted }}>💼 доля магазина за месяц</span>
              <span style={{ fontSize: 12.5, color: COLORS.textLight }}>накоплено <b style={{ color: COLORS.text }}>{m(sh.earned)}</b></span>
              <span style={{ fontSize: 12.5, color: COLORS.textLight }}>· ЗП <b style={{ color: COLORS.text }}>{m(sh.zp)}</b></span>
              <span style={{ fontSize: 13.5, fontWeight: 800, color: neg ? '#b03020' : '#2e8a5e' }}>остаток {m(left)} ₸</span>
            </div>
          )
        })()}
      </div>

      {view === 'month' ? (!month ? <div style={{ ...card, textAlign: 'center', color: COLORS.textMuted }}>Нет данных</div> : (() => {
        const t = month.totals || {}
        const accts = month.accounts || []
        const endBal = month.endBal || {}
        const cell: React.CSSProperties = { padding: '6px 9px', fontSize: 12.5, textAlign: 'right', whiteSpace: 'nowrap' }
        const th: React.CSSProperties = { ...cell, fontWeight: 700, color: COLORS.textLight, fontSize: 11.5, borderBottom: `1.5px solid ${COLORS.border}` }
        const grp: React.CSSProperties = { ...cell, textAlign: 'center', fontWeight: 800, fontSize: 11, color: COLORS.textSubtle, letterSpacing: '.03em', borderBottom: `1px solid ${COLORS.borderLight}`, background: COLORS.bgCard }
        const dim = { color: COLORS.textLight }
        // Нипа-листогиб (производитель) — раскладка как в Excel «месяц»:
        // ТОВАРНАЯ ЧАСТЬ (Продажа/Возврат/Долг/Отпуск/прав-ложь) · КАССА (QR/Каспи/Нал/Банк) ·
        // МАРЖА · ЗАРПЛАТА · Расход · ДЕНЕЖНАЯ ЧАСТЬ (остатки счетов + ИТОГ).
        if (month.kind === 'producer_seller') {
          // ПО ФОРМУЛЕ EXCEL «МЕСЯЦ» (слово владельца 03.12.2026). Колонки и порядок — как в файле Даурена:
          // ТОВАРНАЯ ЧАСТЬ (продажа · возврат · долг · отпуск · прав/ложь) · ОПЛАТА ДОЛГА · ЗП · РАСХОДЫ · КАССА по счетам ·
          // ВОЗВРАТ деньгами · ДЕНЕЖНАЯ ЧАСТЬ по счетам + ИТОГ. БОЛЬШЕ НИЧЕГО (слово владельца 05.12.2026: «как в Excel Даурена устроено —
          // так и сделай, нового ничего не надо»): колонок «Инкассация», «Маржа», «Остаток» здесь нет и добавлять их не надо.
          // СОБРАННО (слово владельца в тот же день: «невозможно видеть, надо чтобы видно было всю таблицу»): строка в одну
          // линию, счёт — буквой после суммы, пустые счета не показываем, шапка и ИТОГО прилипают, таблица в высоту экрана.
          const xt = month.xlTotals || { sale: 0, debt: 0, otpusk: 0, kassaT: 0, dpT: 0, zpT: 0, expT: 0, retM: 0, buyT: 0, itog: 0, kassa: {}, dp: {}, money: {} }
          const mdays: any[] = month.days || []
          const hasBuy = Number(xt.buyT) > 0
          // короткое имя счёта в шапке и буква счёта после суммы (в Excel это соседняя колонка «счёт»)
          const short = (n: string) => (/банк/i.test(n) ? 'Банк' : /kaspi|каспи|gold|голд/i.test(n) ? 'Каспи' : /касс|нал/i.test(n) ? 'Нал' : (n || '').slice(0, 8))
          const accOf = (id: string) => accts.find((a: any) => a.id === id) || {}
          const letters = (o: any) => Object.keys(o || {}).filter(k => Number(o[k])).map(k => short(accOf(k).name || '').slice(0, 1)).join('+')
          const names = (o: any) => Object.keys(o || {}).filter(k => Number(o[k])).map(k => `${accOf(k).name}: ${m(o[k])}`).join(' · ')
          // счёт показываем в блоке, только если по нему за месяц что-то было
          const used = (pick: (d: any) => any) => accts.filter((a: any) => mdays.some(d => Number((pick(d) || {})[a.id])))
          const kAcc = used(d => d.xl?.kassa), mAcc = used(d => d.xl?.money)
          const c2: React.CSSProperties = { padding: '1px 4px', fontSize: 11.5, lineHeight: '16px', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
          const h2: React.CSSProperties = { ...c2, fontWeight: 700, color: COLORS.textLight, fontSize: 10.5, background: '#fff', position: 'sticky', top: 19, zIndex: 2, borderBottom: `1.5px solid ${COLORS.border}` }
          const g2: React.CSSProperties = { ...c2, textAlign: 'center', fontWeight: 800, fontSize: 10.5, color: COLORS.textSubtle, letterSpacing: '.03em', background: COLORS.bgCard, position: 'sticky', top: 0, zIndex: 2, height: 19, boxSizing: 'border-box' }
          const f2: React.CSSProperties = { ...c2, fontWeight: 800, background: COLORS.bgCard, position: 'sticky', bottom: 0, zIndex: 2, borderTop: `2px solid ${COLORS.border}` }
          const tag: React.CSSProperties = { fontSize: 9.5, color: COLORS.textLight, fontWeight: 600, marginLeft: 2 }
          const sep: React.CSSProperties = { borderLeft: `2px solid ${COLORS.border}` }
          const neg = (v: number) => (v < 0 ? COLORS.primaryDark : COLORS.text)
          const nCols = 1 + 5 + 3 + (hasBuy ? 1 : 0) + (kAcc.length || 1) + 1 + mAcc.length + 1
          const withAcc = (sum: number, o: any) => <span title={names(o)}>{m(sum)}<span style={tag}>{letters(o)}</span></span>
          return <div style={{ ...card, padding: 0 }}>
            <div style={{ overflow: 'auto', maxHeight: 'calc(100vh - 96px)' }}>
            <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0 }}>
              <thead>
                <tr>
                  <th style={{ ...g2, textAlign: 'left' }}></th>
                  <th style={g2} colSpan={5}>ТОВАРНАЯ ЧАСТЬ</th>
                  <th style={{ ...g2, ...sep }} title="платежи по накладным прошлых дней">ОПЛ. ДОЛГА</th>
                  <th style={{ ...g2, ...sep }}>ЗП</th>
                  <th style={g2}>РАСХОД</th>
                  {hasBuy && <th style={g2} title="оплата поставщику из кассы — вычитается">ПРИХОД</th>}
                  <th style={{ ...g2, ...sep }} colSpan={kAcc.length || 1}>КАССА</th>
                  <th style={g2} title="возврат покупателю деньгами">ВОЗВР.</th>
                  <th style={{ ...g2, ...sep }} colSpan={mAcc.length + 1}>ДЕНЕЖНАЯ ЧАСТЬ</th>
                </tr>
                <tr>
                  <th style={{ ...h2, textAlign: 'left' }}>Дата</th>
                  <th style={h2}>Продажа</th><th style={h2}>Возврат</th><th style={h2}>Долг</th><th style={h2}>Отпуск</th><th style={{ ...h2, textAlign: 'center' }} title="прав/ложь: касса − возврат деньгами + долг = отпуск">✓</th>
                  <th style={{ ...h2, ...sep }}>сумма</th>
                  <th style={{ ...h2, ...sep }}>сумма</th>
                  <th style={h2}>сумма</th>
                  {hasBuy && <th style={h2}>сумма</th>}
                  {kAcc.length ? kAcc.map((a: any, i: number) => <th key={a.id} style={{ ...h2, ...(i === 0 ? sep : {}) }} title={a.name}>{short(a.name)}</th>) : <th style={{ ...h2, ...sep }}>—</th>}
                  <th style={h2}>сумма</th>
                  {mAcc.map((a: any, i: number) => <th key={a.id} style={{ ...h2, ...(i === 0 ? sep : {}) }} title={a.name}>{short(a.name)}</th>)}
                  <th style={{ ...h2, ...(mAcc.length ? {} : sep) }}>ИТОГ</th>
                </tr>
              </thead>
              <tbody>
                {mdays.map((d: any, ri: number) => { const x = d.xl || {}; const bg = x.ok === false ? '#fdf1ef' : (ri % 2 ? '#faf9f6' : '#fff'); const c: React.CSSProperties = { ...c2, background: bg, borderBottom: `1px solid ${COLORS.borderLight}` }; return <tr key={d.day}>
                  <td style={{ ...c, textAlign: 'left', fontWeight: 700 }}>{d.day.slice(8)}.{d.day.slice(5, 7)}</td>
                  <td style={{ ...c, fontWeight: 700 }}>{x.sale ? m(x.sale) : '—'}</td>
                  <td style={{ ...c, color: d.ret ? COLORS.primaryDark : COLORS.textLight }}>{d.ret ? m(d.ret) : '—'}</td>
                  <td style={{ ...c, color: COLORS.primaryDark }}>{x.debt ? m(x.debt) : '—'}</td>
                  <td style={{ ...c, fontWeight: 700 }}>{m(x.otpusk)}</td>
                  <td style={{ ...c, textAlign: 'center', fontWeight: 800, color: x.ok === false ? '#b03020' : '#2e8a5e' }} title="касса − возврат деньгами + долг = отпуск">{x.ok === false ? `ЛОЖЬ ${m(x.diff)}` : '✓'}</td>
                  <td style={{ ...c, ...sep }}>{x.dpT ? withAcc(x.dpT, x.dp) : '—'}</td>
                  <td style={{ ...c, ...sep }}>{x.zpT ? withAcc(x.zpT, x.zp) : (d.salary ? <span style={dim} title="начислено по табелю, со счёта не списано">{m(d.salary)}</span> : '—')}</td>
                  <td style={c}>{x.expT ? withAcc(x.expT, x.exp) : '—'}</td>
                  {hasBuy && <td style={c}>{x.buyT ? withAcc(x.buyT, x.buy) : '—'}</td>}
                  {kAcc.length ? kAcc.map((a: any, i: number) => <td key={a.id} style={{ ...c, ...(i === 0 ? sep : {}) }}>{x.kassa?.[a.id] ? m(x.kassa[a.id]) : '—'}</td>) : <td style={{ ...c, ...sep }}>—</td>}
                  <td style={{ ...c, color: x.retM ? COLORS.primaryDark : COLORS.textLight }}>{x.retM ? withAcc(x.retM, x.retm) : '—'}</td>
                  {mAcc.map((a: any, i: number) => <td key={a.id} style={{ ...c, ...(i === 0 ? sep : {}), color: neg(x.money?.[a.id] || 0) }}>{x.money?.[a.id] ? m(x.money[a.id]) : '—'}</td>)}
                  <td style={{ ...c, ...(mAcc.length ? {} : sep), fontWeight: 800, color: neg(x.itog || 0) }}>{m(x.itog || 0)}</td>
                </tr> })}
                {mdays.length === 0 && <tr><td colSpan={nCols} style={{ ...c2, textAlign: 'center', color: COLORS.textMuted, padding: 24 }}>Продаж за месяц нет</td></tr>}
              </tbody>
              <tfoot><tr>
                <td style={{ ...f2, textAlign: 'left' }}>ИТОГО</td>
                <td style={f2}>{m(xt.sale)}</td>
                <td style={{ ...f2, color: COLORS.primaryDark }}>{m(t.ret)}</td>
                <td style={{ ...f2, color: COLORS.primaryDark }}>{m(xt.debt)}</td>
                <td style={f2}>{m(xt.otpusk)}</td>
                <td style={{ ...f2, textAlign: 'center', color: month.ok ? '#2e8a5e' : '#b03020' }}>{month.ok ? '✓' : 'ЛОЖЬ'}</td>
                <td style={{ ...f2, ...sep }}>{m(xt.dpT)}</td>
                <td style={{ ...f2, ...sep }}>{m(xt.zpT)}</td>
                <td style={f2}>{m(xt.expT)}</td>
                {hasBuy && <td style={f2}>{m(xt.buyT)}</td>}
                {kAcc.length ? kAcc.map((a: any, i: number) => <td key={a.id} style={{ ...f2, ...(i === 0 ? sep : {}) }}>{m(xt.kassa?.[a.id] || 0)}</td>) : <td style={{ ...f2, ...sep }}>—</td>}
                <td style={{ ...f2, color: COLORS.primaryDark }}>{m(xt.retM)}</td>
                {mAcc.map((a: any, i: number) => <td key={a.id} style={{ ...f2, ...(i === 0 ? sep : {}), color: neg(xt.money?.[a.id] || 0) }}>{m(xt.money?.[a.id] || 0)}</td>)}
                <td style={{ ...f2, ...(mAcc.length ? {} : sep), color: neg(xt.itog || 0) }}>{m(xt.itog)}</td>
              </tr></tfoot>
            </table>
            </div>
            <div style={{ padding: '3px 10px', fontSize: 10.5, color: COLORS.textLight, borderTop: `1px solid ${COLORS.borderLight}`, lineHeight: 1.35 }}>
              <b>Отпуск</b> = продажа + долг − возврат · <b>✓</b>: касса − возврат деньгами + долг = отпуск · <b>Денежная часть</b> = оплата долга + касса − ЗП − расходы − возврат{hasBuy ? ' − приход' : ''} · буква после суммы — счёт: {accts.map((a: any) => `${short(a.name).slice(0, 1)} — ${a.name}`).join(', ')}
            </div>
          </div>
        }
        return <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1180 }}>
            <thead>
              <tr>
                <th style={{ ...grp, textAlign: 'left', background: 'transparent' }}></th>
                <th style={grp} colSpan={5}>ТОВАРНАЯ ЧАСТЬ</th>
                <th style={grp} colSpan={3}>КАССА</th>
                <th style={grp} colSpan={3}>МАРЖА</th>
                <th style={grp} colSpan={2}>ЗАРПЛАТА</th>
                <th style={grp}></th>
                {accts.length > 0 && <th style={grp} colSpan={accts.length}>ОСТАТКИ СЧЕТОВ</th>}
              </tr>
              <tr>
                <th style={{ ...th, textAlign: 'left' }}>Дата</th>
                <th style={th}>Себест.</th><th style={th}>Возврат</th><th style={th}>Долг</th><th style={th}>Отпуск</th><th style={{ ...th, textAlign: 'center' }}>✓</th>
                <th style={th}>Наличка</th><th style={th}>Каспи</th><th style={th}>QR</th>
                <th style={th}>100%</th><th style={th}>{SP.hq}%</th><th style={th}>{SP.shop}%</th>
                <th style={th}>ЗП</th><th style={th}>ЗП+{SP.shop}</th>
                <th style={th}>Расход</th>
                {accts.map((a: any) => <th key={a.id} style={th} title={a.name}>{a.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {(month.days || []).map((d: any) => <tr key={d.day} style={{ borderBottom: `1px solid ${COLORS.borderLight}` }}>
                <td style={{ ...cell, textAlign: 'left', fontWeight: 600 }}>{d.day.slice(8)}.{d.day.slice(5, 7)}</td>
                <td style={{ ...cell, fontWeight: 700 }}>{m(d.cost)}</td>
                <td style={{ ...cell, color: d.ret ? COLORS.primaryDark : COLORS.textLight }}>{d.ret ? m(d.ret) : '—'}</td>
                <td style={{ ...cell, color: COLORS.primaryDark }}>{m(d.debt)}</td>
                <td style={{ ...cell, fontWeight: 700 }}>{m(d.otpusk)}</td>
                <td style={{ ...cell, textAlign: 'center' }}>{d.ok ? '✅' : '❌'}</td>
                <td style={cell}>{m(d.cash)}</td><td style={cell}>{m(d.kaspi)}</td><td style={cell}>{m(d.qr)}</td>
                <td style={{ ...cell, fontWeight: 700, color: '#2e8a5e' }}>{m(d.margin)}</td>
                <td style={{ ...cell, ...dim }}>{m(d.split60)}</td><td style={{ ...cell, ...dim }}>{m(d.split40)}</td>
                <td style={cell}>{d.salary ? m(d.salary) : '—'}</td>
                <td style={{ ...cell, fontWeight: 600 }}>{m(d.zpPlus40)}</td>
                <td style={cell}>{d.current ? m(d.current) : '—'}</td>
                {accts.map((a: any) => <td key={a.id} style={{ ...cell, color: (d.bal?.[a.id] || 0) < 0 ? COLORS.primaryDark : COLORS.text }}>{m(d.bal?.[a.id] || 0)}</td>)}
              </tr>)}
              {(month.days || []).length === 0 && <tr><td colSpan={15 + accts.length} style={{ ...cell, textAlign: 'center', color: COLORS.textMuted, padding: 24 }}>Продаж за месяц нет</td></tr>}
            </tbody>
            <tfoot><tr style={{ borderTop: `2px solid ${COLORS.border}`, background: COLORS.bgCard }}>
              <td style={{ ...cell, textAlign: 'left', fontWeight: 800 }}>ИТОГО ({t.cnt || 0})</td>
              <td style={{ ...cell, fontWeight: 800 }}>{m(t.cost)}</td>
              <td style={{ ...cell, fontWeight: 800, color: COLORS.primaryDark }}>{m(t.ret)}</td>
              <td style={{ ...cell, fontWeight: 800, color: COLORS.primaryDark }}>{m(t.debt)}</td>
              <td style={{ ...cell, fontWeight: 800 }}>{m(t.otpusk)}</td>
              <td style={{ ...cell, textAlign: 'center' }}>{month.ok ? '✅' : '❌'}</td>
              <td style={{ ...cell, fontWeight: 800 }}>{m(t.cash)}</td><td style={{ ...cell, fontWeight: 800 }}>{m(t.kaspi)}</td><td style={{ ...cell, fontWeight: 800 }}>{m(t.qr)}</td>
              <td style={{ ...cell, fontWeight: 800, color: '#2e8a5e' }}>{m(t.margin)}</td>
              <td style={{ ...cell, fontWeight: 800, ...dim }}>{m(t.split60)}</td><td style={{ ...cell, fontWeight: 800, ...dim }}>{m(t.split40)}</td>
              <td style={{ ...cell, fontWeight: 800 }}>{m(t.salary)}</td>
              <td style={{ ...cell, fontWeight: 800 }}>{m(t.zpPlus40)}</td>
              <td style={{ ...cell, fontWeight: 800 }}>{m(t.current)}</td>
              {accts.map((a: any) => <td key={a.id} style={{ ...cell, fontWeight: 800, color: (endBal[a.id] || 0) < 0 ? COLORS.primaryDark : COLORS.text }}>{m(endBal[a.id] || 0)}</td>)}
            </tr></tfoot>
          </table>
          {accts.length > 0 && <div style={{ padding: '8px 14px', fontSize: 12, color: COLORS.textLight, borderTop: `1px solid ${COLORS.borderLight}` }}>Старт остатков на 1-е число (из истории): {accts.map((a: any) => `${a.name} ${m((month.opening || {})[a.id] || 0)}`).join(' · ')}</div>}
        </div>
      })()) : !data ? <div style={{ ...card, textAlign: 'center', color: COLORS.textMuted }}>Нет данных</div> : <>
        {/* ДВИЖЕНИЕ ДЕНЕГ — раскладка отчёта 1С «Движение денег» (слово владельца 09.12.2026): счёт → статья →
            поступление / расход / чистый поток, чтобы сверить день с 1С строка в строку. Инкассация и переводы
            между своими счетами в 1С магазина не проводятся — серой строкой, в итог счёта не входят. */}
        {((data as any).flow?.accounts || []).length > 0 && (() => {
          const accs: any[] = (data as any).flow.accounts
          const c: React.CSSProperties = { padding: '4px 12px', fontSize: 13.5, textAlign: 'right', whiteSpace: 'nowrap', fontFamily: 'Consolas, monospace' }
          const h: React.CSSProperties = { ...c, fontFamily: 'inherit', fontWeight: 700, fontSize: 12, color: COLORS.textLight, borderBottom: `1.5px solid ${COLORS.border}` }
          const f2 = (n: number) => Math.abs(Number(n) || 0) > 0.004 ? (Number(n) || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''
          const neg = (n: number) => (Number(n) || 0) < -0.004 ? '#c0392b' : COLORS.text
          const hasOwn = accs.some(a => (a.own || []).length > 0)
          return (
            <div style={{ ...card, marginBottom: 16, padding: 0, overflow: 'hidden', borderLeft: '4px solid #2e8a5e' }}>
              <button onClick={toggleFlow} title={flowOpen ? 'Свернуть' : 'Показать движение денег по счетам и статьям'}
                style={{ width: '100%', display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', padding: '12px 16px', border: 'none', background: flowOpen ? '#f3faf6' : '#fff', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
                <span style={{ fontSize: 15, fontWeight: 800, color: COLORS.text }}>📊 ДВИЖЕНИЕ ДЕНЕГ</span>
                <span style={{ fontSize: 12.5, color: COLORS.textLight }}>{fmtDMY(date)} · раскладка отчёта 1С «Движение денег»</span>
                <span style={{ marginLeft: 'auto', fontSize: 12.5, fontWeight: 700, color: '#2e8a5e' }}>{flowOpen ? 'свернуть ▴' : 'показать ▾'}</span>
              </button>
              {flowOpen && <div style={{ padding: '0 16px 14px' }}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', minWidth: 560 }}>
                  <thead>
                    <tr>
                      <th style={{ ...h, textAlign: 'left' }}>Счёт, касса · статья</th>
                      <th style={h}>Поступление</th><th style={h}>Расход</th><th style={h}>Чистый денежный поток</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accs.map((a: any) => (
                      <Fragment key={a.id}>
                        <tr style={{ borderTop: `1px solid ${COLORS.borderLight}`, background: '#f6f8f7' }}>
                          <td style={{ ...c, textAlign: 'left', fontFamily: 'inherit', fontWeight: 800 }}>{a.name}</td>
                          <td style={{ ...c, fontWeight: 800 }}>{f2(a.in)}</td>
                          <td style={{ ...c, fontWeight: 800 }}>{f2(a.out)}</td>
                          <td style={{ ...c, fontWeight: 800, color: neg(a.net) }}>{f2(a.net) || '0,00'}</td>
                        </tr>
                        {(a.rows || []).map((r: any) => (
                          <tr key={r.article}>
                            <td style={{ ...c, textAlign: 'left', fontFamily: 'inherit', paddingLeft: 30 }}>{r.article}</td>
                            <td style={c}>{f2(r.in)}</td><td style={c}>{f2(r.out)}</td>
                            <td style={{ ...c, color: neg(r.net) }}>{f2(r.net)}</td>
                          </tr>
                        ))}
                        {(a.own || []).map((r: any) => (
                          <tr key={'own' + r.label} title="В 1С магазина не проводится — в итог счёта не входит">
                            <td style={{ ...c, textAlign: 'left', fontFamily: 'inherit', paddingLeft: 30, color: COLORS.textLight, fontStyle: 'italic' }}>{r.label} · нет в 1С</td>
                            <td style={{ ...c, color: COLORS.textLight }}>{f2(r.in)}</td><td style={{ ...c, color: COLORS.textLight }}>{f2(r.out)}</td>
                            <td style={c} />
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              {hasOwn && <div style={{ fontSize: 11.5, color: COLORS.textLight, marginTop: 6 }}>Серые строки (инкассация головному, перевод между своими счетами) в 1С не проводятся — в итог счёта не входят, чтобы итог сходился с отчётом 1С.</div>}
              </div>}
            </div>
          )
        })()}

        {/* ОТЧЁТ ДНЯ (как Excel «Отчет дня»): ПРОДАЖА · РАСХОД · ИТОГ — считается при закрытии смены */}
        {data.report && (() => {
          const r = data.report
          const sub: React.CSSProperties = { fontSize: 12, fontWeight: 800, letterSpacing: '.04em', color: COLORS.textSubtle, marginBottom: 6 }
          const line: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', padding: '4px 0', fontSize: 13.5 }
          return (
            <div style={{ ...card, marginBottom: 16, borderLeft: `4px solid ${COLORS.primary}` }}>
              <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 12 }}>📄 ОТЧЁТ ДНЯ</div>
              <div className="cd-rep">
                {/* ПРОДАЖА */}
                <div>
                  <div style={sub}>ПРОДАЖА</div>
                  <div style={line}><span>Продано</span><b>{m(r.sold)} ₸</b></div>
                  <div style={line} title={`Сверху себестоимости (100%): товар плюс прочий доход. Из неё ${SP.hq}% головному, ${SP.shop}% магазину`}><span>Наценка (100%)</span><b style={{ color: '#2e8a5e' }}>{m(r.margin)} ₸ · {Math.round((r.marginPct || 0) * 100)}%</b></div>
                  <div style={line}><span>Долг</span><b style={{ color: COLORS.primaryDark }}>{m(r.debt)} ₸</b></div>
                  {/* Возврат: товар принят обратно по себестоимости; из кассы ушли деньги (минус). */}
                  {(Number(r.ret) > 0 || Number(r.refund) > 0) && (
                    <div style={line}><span>Возврат <span style={{ color: COLORS.textLight }}>(по себест.)</span></span><b style={{ color: '#c0532a' }}>−{m(r.ret)} ₸{Number(r.refund) > 0 ? <span style={{ fontWeight: 600, color: COLORS.textLight }}> · касса −{m(r.refund)}</span> : null}</b></div>
                  )}
                  <div style={{ ...line, color: COLORS.textLight, fontSize: 12.5, borderTop: `1px solid ${COLORS.borderLight}`, marginTop: 4, paddingTop: 6 }}><span>нал {m(r.cash)} · каспи {m(r.kaspi)} · QR {m(r.qr)}</span></div>
                </div>
                {/* РАСХОД */}
                <div>
                  <div style={sub}>РАСХОД</div>
                  {(r.sellers || []).map((s: any, i: number) => (
                    <div key={i} style={{ ...line, fontSize: 12.5 }}><span>👤 {s.name}<span style={{ color: COLORS.textLight }}> · оклад {m(s.oklad)}{data?.kind === 'producer_seller' ? '' : ` + ${SP.shop}% ${m(s.bonus)}`}</span></span><b>{m(s.zp)}</b></div>
                  ))}
                  <div style={{ ...line, fontWeight: 800, borderTop: `1px solid ${COLORS.borderLight}`, marginTop: 2, paddingTop: 6 }}><span>ЗП всего</span><b>{m(r.zpTotal)} ₸</b></div>
                  <div style={line}><span>Расходы магазина</span><b style={{ color: COLORS.primaryDark }}>{m(r.shopExp)} ₸</b></div>
                </div>
                {/* ИТОГ */}
                <div style={{ background: '#eef7f1', borderRadius: 10, padding: '10px 14px' }}>
                  <div style={sub}>ИТОГ</div>
                  <div style={line}><span>Продажа</span><span>{m(r.sold)}</span></div>
                  {Number(r.ret) > 0 && <div style={line}><span>− Возврат</span><span>{m(r.ret)}</span></div>}
                  <div style={line}><span>− ЗП</span><span>{m(r.zpTotal)}</span></div>
                  <div style={line}><span>− Расходы</span><span>{m(r.shopExp)}</span></div>
                  <div style={{ ...line, fontWeight: 800, fontSize: 18, color: '#2e8a5e', borderTop: `1px solid #cfe6d8`, marginTop: 4, paddingTop: 8 }}><span>Итого</span><span>{m(r.result)} ₸</span></div>
                </div>
                {/* ИНКАССАЦИЯ: сдавали ли выручку головному, с какого счёта, и остаток счетов
                    на конец дня (уже с учётом сдачи). Раньше отчёт об этом молчал. */}
                {data.remit && (
                  <div>
                    <div style={sub}>ИНКАССАЦИЯ</div>
                    {(data.remit.rows || []).length === 0
                      ? <div style={{ ...line, color: COLORS.textLight, fontSize: 12.5 }}><span>за этот день не сдавали</span></div>
                      : (data.remit.rows || []).map((x: any, i: number) => (
                        <div key={i} style={{ ...line, fontSize: 12.5 }}>
                          <span>{x.direction === 'out' ? '🏦 головному' : '↩ от головного'} · <span style={{ color: COLORS.textLight }}>{x.account}</span></span>
                          <b style={{ color: x.direction === 'out' ? COLORS.primaryDark : '#2e8a5e' }}>{x.direction === 'out' ? '−' : '+'}{m(x.amount)}</b>
                        </div>
                      ))}
                    {Number(data.remit.out) > 0 && (
                      <div style={{ ...line, fontWeight: 800, borderTop: `1px solid ${COLORS.borderLight}`, marginTop: 2, paddingTop: 6 }}><span>Сдано всего</span><b>{m(data.remit.out)} ₸</b></div>
                    )}
                    <div style={{ ...sub, marginTop: 10 }}>ОСТАТОК НА КОНЕЦ ДНЯ</div>
                    {(data.remit.accounts || []).map((a: any) => (
                      <div key={a.id} style={{ ...line, fontSize: 12.5 }}>
                        <span>{a.name}{Number(a.remit) > 0 ? <span style={{ color: COLORS.textLight }}> · сдано {m(a.remit)}</span> : null}</span>
                        <b style={{ color: Number(a.end) < 0 ? '#b03020' : COLORS.text }}>{m(a.end)} ₸</b>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        })()}

        {/* ДОЛГИ (дебиторка) — непогашенные чеки орг (не по дню) */}
        {(data.debts || []).length > 0 && (
          <div style={{ ...card, marginBottom: 16, padding: 0, overflow: 'hidden', borderLeft: `4px solid ${COLORS.primaryDark}` }}>
            <button onClick={() => setDebtsOpen(v => !v)}
              title={debtsOpen ? 'Свернуть список долгов' : 'Показать все непогашенные чеки'}
              style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', border: 'none',
                background: debtsOpen ? '#fff6f3' : '#fff', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
              <span style={{ fontSize: 15, fontWeight: 800, color: COLORS.primaryDark, letterSpacing: '.04em' }}>💳 ДОЛГИ</span>
              <span style={{ fontSize: 13, color: COLORS.textLight }}>{(data.debts || []).length} чек.</span>
              <b style={{ marginLeft: 'auto', fontSize: 17, color: COLORS.primaryDark }}>{m(data.debtTotal)} ₸</b>
              <span style={{ fontSize: 13, fontWeight: 800, color: COLORS.primaryDark, background: '#fde3d0', borderRadius: 20, padding: '5px 14px', whiteSpace: 'nowrap' }}>
                {debtsOpen ? '▲ Свернуть' : '▼ Показать'}</span>
            </button>
            {debtsOpen && (data.debts || []).map((x: any) => (
              <div key={x.id} className="cd-row" style={{ padding: '9px 16px', borderTop: `1px solid ${COLORS.borderLight}` }}>
                <span style={{ fontSize: 13.5, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>{x.customer || 'Розница'}</span>
                <span style={{ fontFamily: 'monospace', fontSize: 12.5, color: '#2e8a5e', width: 150 }}>{x.docNumber || x.id}</span>
                <span style={{ fontSize: 12.5, color: COLORS.textLight, width: 100 }}>{x.seller ? `👤 ${x.seller}` : '—'}</span>
                <b style={{ fontSize: 14.5, width: 110, textAlign: 'right', color: COLORS.primaryDark }}>{m(x.debt)} ₸</b>
                <button onClick={() => { setDebtFor(x); setDebtSum(String(Math.round(Number(x.debt) || 0))); setDebtAcc(prev => prev || (accts[0]?.id || '')) }}
                  style={{ marginLeft: 10, border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 12.5, fontWeight: 800, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>💵 Вернуть долг</button>
              </div>
            ))}
            {debtsOpen && <div style={{ padding: '6px 16px 10px', fontSize: 11.5, color: COLORS.textLight }}>Клиент принёс деньги — «💵 Вернуть долг»: приход на выбранный счёт днём, открытым на этом экране ({fmtDMY(date)}).</div>}
          </div>
        )}

        {/* Окно погашения долга — через общий ModalShell (портал в body, Esc/фон/✕). */}
        {debtFor && (
          <ModalShell title={`💵 Вернуть долг · ${debtFor.customer || 'Розница'}`} width={440} onClose={() => setDebtFor(null)}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12.5, color: COLORS.textLight }}>{debtFor.docNumber || debtFor.id} · долг {m(debtFor.debt)} ₸</div>
              <div>
                <div style={{ fontSize: 12, color: COLORS.textLight, marginBottom: 4 }}>Счёт прихода</div>
                <select value={debtAcc} onChange={e => setDebtAcc(e.target.value)} style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontFamily: 'inherit', fontWeight: 600, background: '#fff' }}>
                  {accts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
              <div>
                <div style={{ fontSize: 12, color: date === todayStr() ? COLORS.textLight : '#c0532a', fontWeight: date === todayStr() ? 400 : 800, marginBottom: 4 }}>Сумма · день прихода {fmtDMY(date)}{date === todayStr() ? ' (сегодня)' : ' — задним числом'}</div>
                <input value={debtSum} inputMode="decimal" autoFocus onChange={e => setDebtSum(e.target.value.replace(/[^0-9.,]/g, ''))}
                  style={{ width: '100%', padding: 12, borderRadius: 10, border: `1.5px solid ${COLORS.border}`, fontSize: 20, fontFamily: 'Consolas, monospace', fontWeight: 800, textAlign: 'right', boxSizing: 'border-box' }} />
              </div>
              <button onClick={doPayDebt} disabled={debtBusy} style={{ border: 'none', background: debtBusy ? '#cfd8d2' : '#2e8a5e', color: '#fff', borderRadius: 11, padding: 14, cursor: debtBusy ? 'default' : 'pointer', fontSize: 15, fontWeight: 800, fontFamily: 'inherit' }}>{debtBusy ? '…' : 'Принять оплату'}</button>
            </div>
          </ModalShell>
        )}

        {/* Доходы */}
        {/* Ячейки = ФАКТ по счетам (как в «Деньгах»): оплаты чеков + погашения долгов +
            прочий доход. Мелкой строкой — сколько из этого по чекам дня. */}
        <div style={{ fontSize: 13, fontWeight: 800, color: '#2e8a5e', letterSpacing: '.04em', marginBottom: 8 }}>📥 ДОХОДЫ <span style={{ fontWeight: 600, color: COLORS.textLight }}>(приход на счета за день)</span></div>
        <div style={{ display: 'flex', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
          {kpi('Наличка', m(fact.cash ?? inc.cash), '#2e8a5e', fact.byCheck ? <>по чекам {m(fact.byCheck.cash)}</> : null)}
          {kpi('Каспи (GOLD)', m(fact.kaspi ?? inc.kaspi), '#2a5aaa', fact.byCheck ? <>по чекам {m(fact.byCheck.kaspi)}</> : null)}
          {kpi('QR (банк)', m(fact.qr ?? inc.qr), '#2a5aaa', fact.byCheck ? <>по чекам {m(fact.byCheck.qr)}</> : null)}
          {kpi('Долг', m(inc.debt), COLORS.primaryDark, <>не оплачено по чекам дня</>)}
          {kpi('Продано', m(inc.total), COLORS.text, <>чеки дня</>)}
        </div>
        {/* Чем приход отличается от продаж дня — чтобы сходилось с «Деньгами». */}
        {(Number(fact.debtPay) > 0 || Number(fact.otherIn) > 0 || Number(fact.out?.cash) + Number(fact.out?.kaspi) + Number(fact.out?.qr) > 0) && (
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12.5, color: COLORS.textLight, marginBottom: 10 }}>
            {Number(fact.debtPay) > 0 && <span>💳 погашение долгов: <b style={{ color: '#2e8a5e' }}>{m(fact.debtPay)} ₸</b></span>}
            {Number(fact.otherIn) > 0 && <span>➕ прочий доход: <b style={{ color: '#7a3aaa' }}>{m(fact.otherIn)} ₸</b></span>}
            {Number(fact.out?.cash) + Number(fact.out?.kaspi) + Number(fact.out?.qr) > 0 && (
              <span>↘ ушло со счетов (возвраты/инкассация): <b style={{ color: '#c0532a' }}>−{m(Number(fact.out?.cash) + Number(fact.out?.kaspi) + Number(fact.out?.qr))} ₸</b></span>
            )}
          </div>
        )}
        {/* Проверка */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: chk.ok ? '#e8f5ee' : '#faeaea', borderRadius: 10, padding: '10px 16px', marginBottom: 18, fontSize: 15 }}>
          <b style={{ color: chk.ok ? '#2e8a5e' : '#b03020', fontSize: 16 }}>{chk.ok ? '✅ Проверка: сходится' : `❌ Расхождение ${m(chk.diff)}`}</b>
          <span style={{ color: COLORS.textMuted, marginLeft: 'auto' }}>по чекам: нал + каспи + QR + долг = продано · {(data.cards || []).length} продаж</span>
        </div>

        {/* Журнал чеков дня — у магазина продажи собираются по ЧЕКАМ (в других орг это расходные накладные) */}
        <div style={{ ...card, marginBottom: 16, padding: 0, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '12px 16px 10px' }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: COLORS.textSubtle, letterSpacing: '.04em' }}>🧾 ЧЕКИ ДНЯ</span>
            <span style={{ fontSize: 12.5, color: COLORS.textLight }}>{(data.cards || []).length} шт</span>
            {data?.kind === 'producer_seller' && <button onClick={() => setFrOpen(true)} title="Клиент вернул товар: найти товар поиском, указать количество и счёт — товар встанет на склад, деньги уйдут со счёта" style={{ border: `1.5px solid ${COLORS.primary}`, background: '#fff', color: COLORS.primaryDark, borderRadius: 7, padding: '4px 11px', cursor: 'pointer', fontSize: 12.5, fontWeight: 800, fontFamily: 'inherit' }}>↩ Возврат без чека</button>}
            {Number(data.otherIncome?.total) > 0 && <span title="операции «Прочий доход», внесённые за день" style={{ fontSize: 12.5, fontWeight: 800, color: '#7a3aaa', marginLeft: 'auto' }}>+ внесено прочим доходом {m(data.otherIncome.total)} ₸</span>}
            <b style={{ marginLeft: Number(data.otherIncome?.total) > 0 ? 10 : 'auto', fontSize: 15 }}>{m(inc.total)} ₸</b>
            <span style={{ fontSize: 12.5, color: COLORS.textLight, width: 108, textAlign: 'right' }}>
              себест {m((data.cards || []).reduce((s: number, c: any) => s + Number(c.cost || 0), 0))}
            </span>
            {/* ПРОЧИЙ ДОХОД ПО ЧЕКАМ (просьба владельца 27.11.2026): сразу за себестоимостью — продажа − себестоимость,
                общий за день, у каждого чека и у каждой строки. */}
            <span title="прочий доход по чекам дня = продажа − себестоимость" style={{ fontSize: 12.5, fontWeight: 800, color: '#7a3aaa', minWidth: 118, whiteSpace: 'nowrap', textAlign: 'right' }}>
              прочий доход {m((data.cards || []).reduce((s: number, c: any) => s + Number(c.total || 0) - Number(c.cost || 0), 0))}
            </span>
            <span style={{ width: 14 }} />
          </div>
          {(data.cards || []).length === 0 && (data.otherIncome?.rows || []).length === 0
            ? <div style={{ padding: '18px 16px 22px', textAlign: 'center', color: COLORS.textMuted, fontSize: 13.5 }}>За этот день чеков нет</div>
            : dayFeed.map((it: any) => {
              // Прочий доход — операция без товара: такая же строка журнала, со своим номером.
              if (it.kind === 'oi') {
                const r = it.r
                return (
                  <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 14px', borderTop: `1px solid ${COLORS.borderLight}`, background: '#faf7fd' }}>
                    <span style={{ fontSize: 12.5, color: COLORS.textLight, width: 46 }}>{fmtTime(r.ts)}</span>
                    <span style={{ fontFamily: 'monospace', fontSize: 12.5, fontWeight: 700, color: '#7a3aaa', width: 150 }}>{r.docNumber || '—'}</span>
                    <span style={{ fontSize: 12, fontWeight: 800, color: '#7a3aaa', background: '#f0e8fa', borderRadius: 7, padding: '3px 8px', whiteSpace: 'nowrap' }}>➕ прочий доход</span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: COLORS.textLight, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{String(r.comment || '').replace(/^Прочий доход\s*·?\s*/, '') || 'без товара'}</span>
                    <span style={{ fontSize: 12.5, color: COLORS.textLight, whiteSpace: 'nowrap' }}>{r.account}</span>
                    <b style={{ fontSize: 14, color: '#5b3a8a', width: 110, textAlign: 'right' }}>{m(Number(r.amount) || 0)} ₸</b>
                    {/* ДЕЛЁЖ ПОКАЗЫВАЕМ ФАКТИЧЕСКИЙ (правило владельца 21.11.2026): по умолчанию
                        60 головному / 40 магазину; 50/50 бывает только по отметке в самой операции. */}
                    <span style={{ width: 122, textAlign: 'right', fontSize: 12, color: '#7a3aaa' }} title="доля головного / доля магазина">
                      {(() => { const pct = Number(r.hqPct) > 0 ? Math.round(Number(r.hqPct)) : SP.hq; return pct + '/' + (100 - pct) })()}
                    </span>
                    <span style={{ width: 14 }} />
                  </div>
                )
              }
              const c = it.c
              const open = openCheck === c.id
              const time = fmtTime(c.ts)
              const paid = Number(c.paidCash || 0) + Number(c.paidKaspi || 0) + Number(c.paidQr || 0)
              // repaid — долг чека, погашенный уже после пробития (приходы по накладной сверх снимка оплаты)
              const repaid = Number(c.repaid || 0)
              const debt = Math.max(0, Math.round((Number(c.total || 0) - paid - repaid) * 100) / 100)
              const repDay = c.repaidDate && c.repaidDate !== date ? ` ${String(c.repaidDate).slice(8, 10)}.${String(c.repaidDate).slice(5, 7)}` : ''
              return (
                <div key={c.id} style={{ borderTop: `1px solid ${COLORS.borderLight}` }}>
                  <div onClick={() => setOpenCheck(open ? '' : c.id)} className="cd-row" style={{ padding: '10px 16px', cursor: 'pointer', background: open ? COLORS.bgCard : 'transparent' }}>
                    <span style={{ fontSize: 12, color: COLORS.textLight, width: 42 }}>{time}</span>
                    <span style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 700, color: '#2e8a5e', width: 130 }}>{c.docNumber || c.id}</span>
                    <span style={{ fontSize: 13.5, width: 110, color: c.seller ? COLORS.text : COLORS.textLight }}>{c.seller ? `👤 ${c.seller}` : '—'}</span>
                    <span style={{ fontSize: 13.5, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.customer || 'Розница'}</span>
                    <span style={{ fontSize: 12.5, color: COLORS.textLight, width: 74 }}>{c.cnt} поз.</span>
                    <span title={repaid > 0 ? `Долг погашен: ${m(repaid)} ₸${c.repaidAcc ? ' · ' + c.repaidAcc : ''}${repDay ? ' ·' + repDay : ''}` : undefined}
                      style={{ fontSize: 12.5, width: repaid > 0 ? 250 : 120, color: debt > 0 ? COLORS.primaryDark : repaid > 0 ? '#2e8a5e' : COLORS.textLight }}>
                      {c.payment || '—'}
                      {repaid > 0 ? (debt > 0 ? ` · погашено ${m(repaid)} · долг ${m(debt)}` : ` · погашен ${m(repaid)}${c.repaidAcc ? ` (${c.repaidAcc}${repDay})` : repDay}`) : (debt > 0 ? ` · долг ${m(debt)}` : '')}
                    </span>
                    <b style={{ fontSize: 14.5, width: 110, textAlign: 'right' }}>{m(c.total)} ₸</b>
                    {/* себестоимость чека рядом с суммой: сколько из этих денег — закуп товара */}
                    <span title={c.nocost ? `${c.nocost} поз. без закупочной цены — себестоимость неполная` : 'себестоимость товара в чеке'}
                      style={{ fontSize: 13, width: 108, textAlign: 'right', color: c.nocost ? COLORS.primaryDark : COLORS.textLight }}>
                      {m(c.cost)}{c.nocost ? ' ⚠' : ''}
                    </span>
                    <span title="прочий доход чека = сумма − себестоимость" style={{ fontSize: 13, fontWeight: 700, width: 118, textAlign: 'right', color: Number(c.total) - Number(c.cost) < 0 ? COLORS.primaryDark : '#7a3aaa' }}>
                      {m(Number(c.total || 0) - Number(c.cost || 0))}
                    </span>
                    <span style={{ color: COLORS.textLight, fontSize: 12, width: 14 }}>{open ? '▾' : '▸'}</span>
                  </div>
                  {open && (
                    <div className="cd-lines" style={{ padding: '2px 16px 12px 70px', background: COLORS.bgCard }}>
                      {(c.lines || []).map((l: any, i: number) => {
                        const sum = /^изделие/i.test(l.name || '') && Number(l.widthCm) > 0
                          ? Number(l.qty) * Number(l.widthCm) * Number(l.price)
                          : Number(l.qty) * Number(l.price)
                        return (
                          <div key={i} className="cd-line" style={{ padding: '4px 0', fontSize: 13, color: COLORS.textSubtle }}>
                            <span style={{ flex: 1, minWidth: 0 }}>{l.name}</span>
                            <span style={{ width: 110, textAlign: 'right', color: COLORS.textLight }}>{Number(l.qty)} {l.unit || 'шт'}{Number(l.widthCm) > 0 ? ` × ${Number(l.widthCm)} см` : ''}</span>
                            <span style={{ width: 90, textAlign: 'right', color: COLORS.textLight }}>{m(l.price)}</span>
                            <span style={{ width: 100, textAlign: 'right', fontWeight: 600 }}>{m(sum)}</span>
                            <span title="себестоимость строки" style={{ width: 108, textAlign: 'right', color: COLORS.textLight }}>{m(Number(l.qty) * Number(l.unitCost || 0))}</span>
                            <span title="прочий доход строки = сумма − себестоимость" style={{ width: 118, textAlign: 'right', fontWeight: 600, color: sum - Number(l.qty) * Number(l.unitCost || 0) < 0 ? COLORS.primaryDark : '#7a3aaa' }}>{m(sum - Number(l.qty) * Number(l.unitCost || 0))}</span>
                            <span style={{ width: 14 }} />
                          </div>
                        )
                      })}
                      {Number(c.changeSum) > 0 && <div style={{ fontSize: 12.5, color: COLORS.textLight, paddingTop: 4 }}>сдача {m(c.changeSum)} ₸</div>}
                    </div>
                  )}
                </div>
              )
            })}
        </div>

        {/* 📦 ДОЛГ ТОВАРОВ — движения дня (правило владельца 25.11.2026): что взяли / отдали / вернули / оплатили у
            соседей за этот день и какие деньги по этому ушли со счёта или пришли. Склад эти записи не трогают. */}
        {(data.goodsMoves?.moves || []).length > 0 && (() => {
          const gm = data.goodsMoves
          const LBL: Record<string, { t: string; c: string }> = {
            take: { t: '➕ взяли в долг', c: COLORS.primaryDark }, return: { t: '↩ вернули товаром', c: '#2e8a5e' }, pay: { t: '💵 оплатили деньгами', c: '#2e8a5e' },
            give: { t: '➖ отдали в долг', c: '#3a6ea5' }, giveback: { t: '↩ приняли товаром', c: '#2e8a5e' }, receive: { t: '💵 получили деньгами', c: '#2e8a5e' },
          }
          const q = (v: number) => Number((v || 0).toFixed(3)).toLocaleString('ru-RU')
          return (
            <div style={{ ...card, marginBottom: 16, padding: 0, overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '12px 16px 10px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: COLORS.textSubtle, letterSpacing: '.04em' }}>📦 ДОЛГ ТОВАРОВ — движения дня</span>
                <span style={{ fontSize: 12.5, color: COLORS.textLight }}>{gm.moves.length} действ.</span>
                <span style={{ marginLeft: 'auto', fontSize: 12.5, color: COLORS.textLight }}>
                  {gm.moneyOut > 0 && <>ушло со счетов <b style={{ color: COLORS.primaryDark }}>−{m(gm.moneyOut)} ₸</b></>}
                  {gm.moneyOut > 0 && gm.moneyIn > 0 && ' · '}
                  {gm.moneyIn > 0 && <>пришло <b style={{ color: '#2e8a5e' }}>+{m(gm.moneyIn)} ₸</b></>}
                  {!(gm.moneyOut > 0) && !(gm.moneyIn > 0) && 'денег по счетам не было'}
                </span>
              </div>
              {gm.moves.map((g: any) => {
                const L = LBL[g.direction] || { t: g.direction, c: COLORS.textLight }
                const total = (g.items || []).reduce((a: number, it: any) => a + Number(it.qty || 0), 0)
                return (
                  <div key={g.id} style={{ borderTop: `1px solid ${COLORS.borderLight}`, padding: '9px 16px', display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                    <span style={{ fontSize: 12, color: COLORS.textLight, width: 42, flexShrink: 0, paddingTop: 2 }}>{g.t}</span>
                    <span style={{ fontSize: 13.5, width: 190, flexShrink: 0, fontWeight: 600 }}>{g.contragentName || '—'}</span>
                    <span style={{ fontSize: 12.5, fontWeight: 800, color: L.c, width: 160, flexShrink: 0 }}>{L.t}</span>
                    <span style={{ fontSize: 13, flex: 1, minWidth: 0, color: COLORS.text }}>
                      {(g.items || []).map((it: any, i: number) => <span key={i}>{i ? ' · ' : ''}{it.name} <b>×{q(it.qty)}</b>{it.unit && it.unit !== 'шт' ? ' ' + it.unit : ''}</span>)}
                      {(g.items || []).length > 1 && <span style={{ color: COLORS.textLight }}> — {g.items.length} позиц., всего {q(total)}</span>}
                    </span>
                    <span style={{ fontSize: 13.5, width: 210, flexShrink: 0, textAlign: 'right', color: COLORS.textLight }}>
                      {g.amount > 0 ? <><b style={{ fontSize: 14.5, color: g.direction === 'pay' ? COLORS.primaryDark : '#2e8a5e' }}>{g.direction === 'pay' ? '−' : '+'}{m(g.amount)} ₸</b>{g.account ? ` · ${g.account}` : ''}</>
                        : (g.direction === 'pay' || g.direction === 'receive') ? 'без движения денег' : ''}
                    </span>
                  </div>
                )
              })}
            </div>
          )
        })()}

        {/* 💰 ПРИБЫЛЬ ДНЯ — чек делится на две части ДЕНЕГ: себестоимость («Оплата от покупателей»)
            и наценка («Прочие доходы»). Накладная не трогается. Счёт прибыли — куда пришли деньги. */}
        <div style={{ ...card, marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: profit ? 12 : 0 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: COLORS.textSubtle, letterSpacing: '.04em' }}>💰 ПРИБЫЛЬ ДНЯ</span>
            {profit && <span style={{ fontSize: 12, padding: '2px 9px', borderRadius: 20, fontWeight: 700, background: profit.posted ? '#e8f5ee' : '#fef3c7', color: profit.posted ? '#2e8a5e' : '#92700a' }}>{profit.posted ? 'проведена' : 'не проведена'}</span>}
            <button onClick={calcProfit} disabled={profitBusy} style={{ marginLeft: 'auto', border: `1.5px solid ${COLORS.border}`, background: COLORS.white, color: COLORS.text, borderRadius: 9, padding: '8px 14px', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>🧮 Сформировать прибыль</button>
          </div>
          {profit && (
            <>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                {[['поступило денег', profit.totals.paid, COLORS.text], ['себестоимость', profit.totals.cost, COLORS.text], ['прибыль', profit.totals.profit, '#2e8a5e']].map(([l, v, c]: any) => (
                  <div key={l} style={{ background: COLORS.bgCard, borderRadius: 10, padding: '9px 14px', minWidth: 150 }}>
                    <div style={{ fontSize: 12, color: COLORS.textLight }}>{l}</div>
                    <div style={{ fontSize: 18, fontWeight: 700, color: c }}>{m(v)} ₸</div>
                  </div>
                ))}
              </div>
              {profit.lines.length === 0
                ? <div style={{ fontSize: 13, color: COLORS.textMuted }}>За этот день денег по чекам не было</div>
                : profit.byAccount.map((a: any) => (
                  <div key={a.accountId || 'none'} style={{ background: COLORS.bgCard, borderRadius: 10, padding: '9px 12px', marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13.5, fontWeight: 700, marginBottom: 4 }}>
                      <span>{a.accountName}</span>
                      <span style={{ fontSize: 12, fontWeight: 500, color: COLORS.textLight }}>оплата от покупателей {m(a.cost)}</span>
                      <b style={{ marginLeft: 'auto', color: '#2e8a5e' }}>прочие доходы {m(a.profit)} ₸</b>
                    </div>
                    {profit.lines.filter((l: any) => (l.accountId || 'none') === (a.accountId || 'none')).map((l: any) => (
                      <Fragment key={l.paymentId}>
                      <div style={{ display: 'flex', gap: 8, fontSize: 12.5, color: COLORS.textLight, padding: '2px 0' }}>
                        <span style={{ fontFamily: 'monospace' }}>{l.docNumber || l.cardId}</span>
                        {l.kind === 'return' && <span style={{ color: COLORS.primaryDark }}>возврат</span>}
                        {l.nocost > 0 && <button onClick={() => setNoOpen(k => k === l.paymentId ? '' : l.paymentId)}
                          title="Показать, по каким товарам нет закупочной цены"
                          style={{ border: 'none', background: '#ffe3dc', color: '#b03020', borderRadius: 20, padding: '1px 8px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11.5, fontWeight: 800 }}>⚠ без цены · {l.nocost}</button>}
                        <span style={{ marginLeft: 'auto' }}>{m(l.paid)}</span>
                        <span style={{ width: 92, textAlign: 'right' }}>себест {m(l.cost)}</span>
                        <span style={{ width: 92, textAlign: 'right', color: '#2e8a5e', fontWeight: 600 }}>{m(l.profit)}</span>
                      </div>
                      {noOpen === l.paymentId && (
                        <div style={{ background: '#fff6f3', border: '1px solid #f3cfc5', borderRadius: 9, padding: '7px 10px', margin: '2px 0 6px' }}>
                          <div style={{ fontSize: 11.5, color: '#8a4b3a', marginBottom: 4 }}>Нет закупочной цены по товарам — впишите цену в приходной, затем «Сформировать прибыль» заново:</div>
                          {(l.noItems || []).map((it: any, k: number) => (
                            <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5, padding: '2px 0' }}>
                              <b style={{ color: COLORS.text }}>{it.name}</b>
                              <span style={{ color: COLORS.textLight }}>{it.qty} шт</span>
                              {it.docs.length === 0
                                ? <span style={{ color: '#8a6f00' }}>приход без цены не найден — цена берётся из карточки товара (закуп)</span>
                                : it.docs.map((dd: any) => (
                                  <button key={dd.id} onClick={() => setOpenDocId(dd.id)} title="Открыть приходную и вписать цену"
                                    style={{ border: `1.5px solid ${COLORS.border}`, background: COLORS.white, color: COLORS.primary, borderRadius: 7, padding: '2px 8px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 700 }}>📄 {dd.number} · {fmtDMY(dd.date)}</button>
                                ))}
                            </div>
                          ))}
                        </div>
                      )}
                      </Fragment>
                    ))}
                  </div>
                ))}
              {profit.warn.count > 0 && (
                <div style={{ background: '#fffaf0', border: '1px solid #f3e0b8', borderRadius: 10, padding: '8px 12px', fontSize: 12.5, color: '#8a6f00', marginBottom: 10 }}>
                  ⚠ {profit.warn.count} накл. без закупочной цены ({profit.warn.docs.join(', ')}) — их прибыль {m(profit.warn.profit)} ₸ завышена. Головной впишет цену в приходной → нажмите «Сформировать» и проведите заново.
                </div>
              )}
              {profit.lines.length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button onClick={doProfitPost} disabled={profitBusy} style={{ flex: 1, minWidth: 220, border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 10, padding: '11px 14px', cursor: 'pointer', fontSize: 14, fontWeight: 800, fontFamily: 'inherit' }}>✓ {profit.posted ? 'Провести заново' : 'Провести прибыль'} · {m(profit.totals.profit)} ₸</button>
                  {profit.posted && <button onClick={doProfitUnpost} disabled={profitBusy} style={{ border: `1.5px solid ${COLORS.border}`, background: COLORS.white, color: COLORS.primaryDark, borderRadius: 10, padding: '11px 14px', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Отменить проводку</button>}
                </div>
              )}
            </>
          )}
        </div>

        {openDocId && <InvoiceForm id={openDocId} drawer onClose={() => setOpenDocId(null)} onSaved={() => { setOpenDocId(null); calcProfit() }} />}

      {/* 🎁 БОНУС ДНЯ и ➕ ПРОЧИЙ ДОХОД — строки bonus_rows. ДВА РАЗНЫХ БЛОКА (правило владельца 27.11.2026):
            товар соседа (agent_id есть) делится 50/50, ПРОЧИЙ ДОХОД — 60/40 (50/50 только по галочке в кассе).
            Раньше всё шло одним блоком «Бонус дня · 50/50» — прочий доход 60/40 выглядел как 50/50.
            Проценты и подписи считаем ИЗ ДАННЫХ (hq_share каждой строки), а не пишем текстом. */}
        {bonus && bonus.rows?.length > 0 && ([
          { key: 'agent', rows: bonus.rows.filter((r: any) => r.agent), title: '🤝 БОНУС ДНЯ', sub: 'товар соседей (мимо склада)' },
          { key: 'other', rows: bonus.rows.filter((r: any) => !r.agent), title: '➕ ПРОЧИЙ ДОХОД', sub: 'без товара · наценка дня' },
        ].filter(g => g.rows.length > 0).map(g => {
          const t = g.rows.reduce((a: any, r: any) => ({
            sold: a.sold + Number(r.price) * Number(r.qty), toAgent: a.toAgent + Number(r.cost) * Number(r.qty),
            bonus: a.bonus + Number(r.bonus), hq: a.hq + Number(r.hqShare),
          }), { sold: 0, toAgent: 0, bonus: 0, hq: 0 })
          const hqPct = t.bonus > 0 ? Math.round(t.hq / t.bonus * 100) : 0
          const split = hqPct + '/' + (100 - hqPct)
          return (
          <div key={g.key} style={{ ...card, marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: COLORS.textSubtle, letterSpacing: '.04em' }}>{g.title} · {split}</span>
              <span style={{ fontSize: 12.5, color: COLORS.textLight }}>{g.sub} · {g.rows.length} поз. · {hqPct}% Адал Строй 2, {100 - hqPct}% магазину</span>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              {([['продано', t.sold, COLORS.text], ...(g.key === 'agent' ? [['вернуть соседям', t.toAgent, COLORS.primaryDark]] : []), [g.key === 'agent' ? 'бонус' : 'доход', t.bonus, '#2e8a5e'], ['наша доля ' + (100 - hqPct) + '%', t.bonus - t.hq, '#2e8a5e'], ['Адал Строй 2 ' + hqPct + '%', t.hq, '#7a3aaa']] as any[]).map(([l, v, c]: any) => (
                <div key={l} style={{ background: COLORS.bgCard, borderRadius: 10, padding: '9px 14px', minWidth: 130 }}>
                  <div style={{ fontSize: 12, color: COLORS.textLight }}>{l}</div>
                  <div style={{ fontSize: 17, fontWeight: 700, color: c }}>{m(v)} ₸</div>
                </div>
              ))}
            </div>
            {g.rows.map((r: any) => {
              const pct = Number(r.bonus) > 0 ? Math.round(Number(r.hqShare) / Number(r.bonus) * 100) : 0
              return (
              <div key={r.id} style={{ display: 'flex', gap: 8, fontSize: 12.5, color: COLORS.textLight, padding: '3px 0', borderTop: `1px solid ${COLORS.borderLight}` }}>
                <span style={{ fontFamily: 'monospace' }}>{r.docNumber || r.cardId}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: COLORS.text }}>{r.productName} · {Number(r.qty)} × {m(r.price)}</span>
                {g.key === 'agent' && <span style={{ color: '#7a3aaa' }}>{r.agent}</span>}
                {g.key === 'agent' && <span style={{ width: 92, textAlign: 'right' }}>соседу {m(Number(r.cost) * Number(r.qty))}</span>}
                <span style={{ width: 60, textAlign: 'right', color: '#7a3aaa' }}>{pct}/{100 - pct}</span>
                <span style={{ width: 96, textAlign: 'right', color: '#2e8a5e', fontWeight: 600 }}>{g.key === 'agent' ? 'бонус' : 'доход'} {m(r.bonus)}</span>
              </div>
            ) })}
          </div>
        ) }))}

        <div className="cd-cols">
          {/* Левая: счета + GOLD */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={card}>
              <div style={{ fontSize: 13, fontWeight: 800, color: COLORS.textSubtle, letterSpacing: '.04em', marginBottom: 10 }}>💰 СЧЕТА ЗА ДЕНЬ (продажи − расходы)</div>
              {/* Каждый счёт — отдельный блок (карточка), чтобы не сливались в один */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {accts.map((a: any) => (
                  <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', borderRadius: 10, background: COLORS.bgCard, boxShadow: `0 0 0 1.5px ${COLORS.border}`, fontSize: 14 }}>
                    <span><b>{a.name}</b><span style={{ color: COLORS.textLight, fontSize: 12 }}>{a.fromSales ? ` · продажи ${m(a.fromSales)}` : ''}{a.fromFin ? ` · движ ${m(a.fromFin)}` : ''}</span></span>
                    <b style={{ fontSize: 15, color: a.net < 0 ? COLORS.primaryDark : COLORS.text }}>{m(a.net)} ₸</b>
                  </div>
                ))}
              </div>
            </div>
            {/* Инкассация: деньги проходят 3 уровня — у мастера → у филиала → у головного (закрывает долг) */}
            <div style={{ ...card, background: '#fff8ef', boxShadow: '0 0 0 1.5px #f0d9b0' }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: '#8a6f00', letterSpacing: '.04em', marginBottom: 10 }}>💼 ИНКАССАЦИЯ</div>
              {(() => { const L = data.levels || {}; return <>
                {/* Инкассация Нипа → головной СО СПЛИТОМ по счетам */}
                <div style={{ background: '#fff', borderRadius: 10, padding: '10px 12px', marginBottom: 8, boxShadow: `0 0 0 1px ${COLORS.border}` }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: '#8a6f00' }}>💰 У Нипы</span>
                    <span style={{ fontSize: 12, color: COLORS.textLight }}>Наличка {m(L.masterCash)} · KASPI GOLD {m(L.masterGold)}</span>
                    <b style={{ fontSize: 16, marginLeft: 'auto', color: '#8a6f00' }}>{m(L.master)} ₸</b>
                  </div>
                  {/* По счёту на колонку: сверху СВОЙ счёт, снизу — куда уйдёт у головного. */}
                  <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(150px, 1fr))`, gap: 8, marginTop: 10 }}>
                    {(data.remit?.map || data.accounts || []).map((a: any) => (
                      <div key={a.id} style={{ border: `1.5px solid ${COLORS.border}`, borderRadius: 9, padding: '8px 9px', background: '#fff' }}>
                        <div style={{ fontSize: 12, fontWeight: 800, color: COLORS.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.name}</div>
                        <div style={{ fontSize: 11, color: COLORS.textLight, marginBottom: 5 }}>остаток {m((data.remit?.accounts || []).find((x: any) => x.id === a.id)?.end || 0)} ₸</div>
                        <input value={remitAmt[a.id] || ''} inputMode="decimal" placeholder="0"
                          onChange={e => setRemitAmt(x => ({ ...x, [a.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                          style={{ display: 'block', width: '100%', padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit', boxSizing: 'border-box' }} />
                        <div style={{ fontSize: 10.5, color: '#2a5aaa', marginTop: 6, fontWeight: 700 }}>↓ У ГОЛОВНОГО</div>
                        <select value={remitTo[a.id] || a.toId || ''} onChange={e => setRemitTo(x => ({ ...x, [a.id]: e.target.value }))}
                          title="Куда лягут деньги у головного"
                          style={{ width: '100%', marginTop: 2, padding: '6px 8px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 12, fontFamily: 'inherit', background: '#fff', color: '#2a5aaa', fontWeight: 700 }}>
                          {(data.remit?.hqAccounts || []).map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                  <button onClick={doRemit} style={{ marginTop: 8, width: '100%', border: 'none', background: '#2a5aaa', color: '#fff', borderRadius: 7, padding: '10px', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, fontFamily: 'inherit' }}>🏢 Сдать головному ↓ (каждый счёт — на свой)</button>
                  <button onClick={undoRemit} style={{ marginTop: 6, width: '100%', border: `1.5px solid ${COLORS.border}`, background: '#fff', color: '#b03020', borderRadius: 7, padding: '8px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Отменить сдачу за этот день</button>
                </div>
                {/* 🔄 Перевод между СВОИМИ счетами — деньги не выходят из орг (нал ⇄ каспи ⇄ банк) */}
                <div style={{ background: '#fff', borderRadius: 10, padding: '10px 12px', marginBottom: 8, boxShadow: `0 0 0 1px ${COLORS.border}` }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: '#7a3aaa', marginBottom: 7 }}>🔄 Перевод между своими счетами <span style={{ color: COLORS.textLight, fontWeight: 600 }}>· деньги остаются в орг</span></div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <select value={mvf.from || (data.accounts || [])[0]?.id || ''} onChange={e => setMvf(x => ({ ...x, from: e.target.value }))} title="Откуда списать" style={{ flex: '1 1 130px', minWidth: 0, padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 13, fontFamily: 'inherit', background: '#fff' }}>
                      {(data.accounts || []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                    <span style={{ fontSize: 15, color: '#7a3aaa', fontWeight: 800 }}>→</span>
                    <select value={mvf.to || (data.accounts || []).find((a: any) => a.id !== (mvf.from || (data.accounts || [])[0]?.id))?.id || ''} onChange={e => setMvf(x => ({ ...x, to: e.target.value }))} title="Куда зачислить" style={{ flex: '1 1 130px', minWidth: 0, padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 13, fontFamily: 'inherit', background: '#fff' }}>
                      {(data.accounts || []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                    <input value={mvf.amount} inputMode="decimal" onChange={e => setMvf(x => ({ ...x, amount: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="сумма" style={{ width: 110, padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit' }} />
                  </div>
                  <button onClick={doMove} style={{ marginTop: 8, width: '100%', border: 'none', background: '#7a3aaa', color: '#fff', borderRadius: 7, padding: '10px', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, fontFamily: 'inherit' }}>🔄 Перевести между счетами</button>
                  {(data.moves || []).length > 0 && (
                    <div style={{ marginTop: 8, borderTop: `1px solid ${COLORS.borderLight}`, paddingTop: 6 }}>
                      {(data.moves || []).map((mv: any) => (
                        <div key={mv.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, padding: '3px 0' }}>
                          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{mv.from || '—'} → <b>{mv.to || '—'}</b></span>
                          <b style={{ color: '#7a3aaa' }}>{m(mv.amount)} ₸</b>
                          <button onClick={() => undoMove(mv.id)} title="Удалить перевод" style={{ border: 'none', background: 'none', color: '#b03020', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>🗑</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {/* Возврат ОТ головного: денег на ЗП не хватает — ГО возвращает на счёт филиала (1 действие) */}
                <div style={{ background: '#fff', borderRadius: 10, padding: '10px 12px', marginBottom: 8, boxShadow: `0 0 0 1px ${COLORS.border}` }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: '#2a5aaa', marginBottom: 7 }}>↩ Вернуть деньги от головного</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select value={retm.accountId || (data.accounts || []).find((a: any) => /банков/i.test(a.name))?.id || ''} onChange={e => setRetm(x => ({ ...x, accountId: e.target.value }))} style={{ flex: 1, padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 13, fontFamily: 'inherit', background: '#fff' }}>
                      {(data.accounts || []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                    <input value={retm.amount} inputMode="decimal" onChange={e => setRetm(x => ({ ...x, amount: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="сумма" style={{ width: 110, padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit' }} />
                  </div>
                  <button onClick={doReturn} style={{ marginTop: 8, width: '100%', border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 7, padding: '10px', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Получить от головного (деньги на счёт → можно платить ЗП)</button>
                  <button onClick={undoReturn} style={{ marginTop: 6, width: '100%', border: `1.5px solid ${COLORS.border}`, background: '#fff', color: '#b03020', borderRadius: 7, padding: '8px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>↩ Отменить возврат за этот день</button>
                </div>
                {/* Уровень 3: у головного + долг */}
                <div style={{ background: '#eef7f1', borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: '#2e8a5e' }}>🏢 Отдано головному</span>
                    <b style={{ fontSize: 16, marginLeft: 'auto', color: '#2e8a5e' }}>{m(L.hq)} ₸</b>
                  </div>
                  <div style={{ fontSize: 13, color: COLORS.primaryDark, marginTop: 6, fontWeight: 700 }}>Долг перед головным: {m(L.debtHQ)} ₸</div>
                </div>
              </> })()}
            </div>
            <div style={card}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: '#7a3aaa', letterSpacing: '.04em' }}>📦 СДЕЛАНО НА ЗАПАС СЕГОДНЯ</span>
                <span style={{ fontSize: 12.5, color: COLORS.textLight, marginLeft: 'auto' }}>всего <b style={{ color: COLORS.text }}>{m(data.stock?.qty)}</b> шт</span>
              </div>
              {(data.stock?.items || []).length === 0
                ? <div style={{ fontSize: 13, color: COLORS.textMuted }}>Сегодня на запас ничего не сделано</div>
                : <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {(data.stock?.items || []).map((it: any, i: number) => (
                      <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: i ? `1px solid ${COLORS.borderLight}` : 'none' }}>
                        <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.name}</span>
                        {it.widthCm > 0 && !/см/i.test(it.name || '') && <span style={{ fontSize: 11.5, color: '#7a3aaa', fontWeight: 700, background: '#f3eeff', padding: '1px 8px', borderRadius: 20, flexShrink: 0 }}>{it.widthCm} см</span>}
                        <b style={{ fontSize: 14, width: 70, textAlign: 'right', flexShrink: 0 }}>{m(it.qty)} шт</b>
                      </div>
                    ))}
                  </div>}
            </div>
          </div>

          {/* Правая: расходы */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={card}>
              <div style={{ display: 'flex', gap: 16, marginBottom: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: COLORS.primaryDark, letterSpacing: '.04em' }}>📤 РАСХОДЫ</div>
                <div style={{ marginLeft: 'auto', fontSize: 13, color: COLORS.textMuted }}>ЗП <b>{m(data.expenses?.salaryTotal)}</b> · текущие <b>{m(data.expenses?.currentTotal)}</b> · итого <b style={{ color: COLORS.primaryDark }}>{m(data.expenses?.total)}</b></div>
              </div>
              {(data.expenses?.rows || []).length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  {data.expenses.rows.map((r: any, i: number) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: `1px solid ${COLORS.borderLight}`, fontSize: 13.5 }}>
                      <span>{r.article === 'ЗП' ? '👤 ЗП' : '🧾 ' + r.article}{r.who ? ` · ${r.who}` : ''}{r.status !== 'posted' ? ' (черновик)' : ''}</span>
                      <b style={{ color: COLORS.primaryDark }}>−{m(-r.amt)}</b>
                    </div>
                  ))}
                </div>
              )}
              {/* ТАБЕЛЬ — отметить кто на смене (НАЧИСЛЕНИЕ: оклад попадает в колонку ЗП; деньги НЕ списываются) */}
              <div style={{ borderTop: `1px solid ${COLORS.borderLight}`, paddingTop: 10, marginBottom: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700 }}>👤 ТАБЕЛЬ — кто на смене</span>
                  {(data.staff || []).length > 0 && (() => {
                    const allOn = (data.staff || []).every((u: any) => wsel[u.id])
                    return <button onClick={() => saveMarks(allOn ? {} : Object.fromEntries((data.staff || []).map((u: any) => [u.id, true])))} style={{ border: 'none', background: COLORS.bg, color: COLORS.textMuted, borderRadius: 6, padding: '3px 9px', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 700 }}>{allOn ? 'Снять всех' : 'Все'}</button>
                  })()}
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: COLORS.textMuted }}>оклад → колонка ЗП (начисление)</span>
                </div>
                {(data.staff || []).length === 0 ? <div style={{ fontSize: 13, color: COLORS.textMuted, padding: '6px 0' }}>Нет сотрудников — добавьте в разделе «👥 Сотрудники»</div>
                  : (data.staff || []).map((u: any) => {
                    const on = !!wsel[u.id]
                    const wage = wageDay(u)
                    return (
                      <div key={u.id} className="cd-wrap" style={{ padding: '8px 8px', borderBottom: `1px solid ${COLORS.borderLight}`, background: on ? '#e8f5ee' : 'transparent' }}>
                        <button onClick={() => toggleMark(u.id)} style={{ width: 20, height: 20, borderRadius: 5, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 800, color: '#fff', background: on ? '#2e8a5e' : 'transparent', boxShadow: `inset 0 0 0 2px ${on ? '#2e8a5e' : COLORS.border}`, border: 'none', cursor: 'pointer', padding: 0 }}>{on ? '✓' : ''}</button>
                        <span onClick={() => toggleMark(u.id)} style={{ flex: 1, fontSize: 13.5, cursor: 'pointer' }}>{u.name}{u.position ? <span style={{ color: COLORS.textLight, fontSize: 12 }}> · {u.position}</span> : ''}</span>
                        {/* ЗП за ЭТОТ день: можно вписать руками (пусто → дневной оклад) */}
                        <input value={wageStr(u.id, wage)} disabled={!on} inputMode="decimal"
                          onChange={e => setWedit(w => ({ ...w, [u.id]: e.target.value }))}
                          onBlur={e => saveWage(u.id, e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                          title={on ? 'ЗП за этот день — можно изменить' : 'Отметьте на смене, чтобы менять ЗП'}
                          style={{ width: 120, textAlign: 'right', fontSize: 13.5, fontWeight: 700, color: on ? COLORS.text : COLORS.textLight, fontFamily: 'Consolas, monospace', border: `1.5px solid ${on ? COLORS.border : 'transparent'}`, borderRadius: 7, padding: '4px 7px', background: on ? '#fff' : 'transparent' }} />
                        <span style={{ fontSize: 13, color: COLORS.textMuted }}>₸</span>
                      </div>
                    )
                  })}
                {/* Выдача ЗП+40% — реальная выплата: оклад (табель) + бонус, который админ делит ВРУЧНУЮ */}
                {(() => {
                  const marked = (data.staff || []).filter((u: any) => wsel[u.id])
                  const N = marked.length
                  const noPct = data?.kind === 'producer_seller'   // листогиб: процентов нет, только оклад
                  // Пул ЗП: 40% маржи по чекам ПЛЮС доля магазина в прочем доходе дня — чеки
                  // пробиваются по себестоимости, и заработок приходит именно прочим доходом.
                  // Пул на ЗП = что осталось в копилке доли магазина (40% каспи/QR + 50% нал)
                  // за месяц; если копилки ещё нет — ориентир 40% маржи дня + доля этого дня.
                  const left = Number((data as any).share?.left)
                  const pool = Math.round(isFinite(left) ? left : (Number(data.report?.margin) || 0) * (SP.shop / 100) + (Number((data as any).otherShare?.ours) || 0))
                  const paidSet = new Set<string>((data?.zpPaidWho || []).map((x: string) => String(x).trim().toLowerCase()))
                  const rows = marked.map((u: any) => { const oklad = wageDay(u); const bonus = bonusEff(u.id)
                    return { u, oklad, bonus, total: oklad + bonus, paid: paidSet.has(String(u.name || '').trim().toLowerCase()) } })
                  const bonusSum = rows.filter((r: any) => !r.paid).reduce((s: number, r: any) => s + r.bonus, 0)
                  const payTotal = rows.filter((r: any) => !r.paid).reduce((s: number, r: any) => s + r.total, 0)
                  if (N === 0) return null
                  return (
                    <div style={{ marginTop: 12, background: '#eef7f1', borderRadius: 10, padding: '10px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, fontWeight: 800, color: '#2e8a5e', letterSpacing: '.03em' }}>{noPct ? '💵 ВЫДАТЬ ЗП' : `💵 ВЫДАТЬ ЗП+${SP.shop}%`}</span>
                        {!noPct && <span style={{ fontSize: 11.5, color: COLORS.textLight }}>пул на ЗП: <b style={{ color: '#2e8a5e' }}>{m(pool)}</b> · роздано {m(bonusSum)}</span>}
                      </div>
                      {/* Счета списания: птичка + сумма с каждого (пусто = остаток). Если на одном
                          счёте денег не хватает — отмечаем второй и делим сумму между ними. */}
                      <div style={{ background: '#fff', borderRadius: 8, padding: '6px 9px', marginBottom: 8, boxShadow: `0 0 0 1px ${COLORS.border}` }}>
                        <div style={{ fontSize: 11.5, color: COLORS.textLight, marginBottom: 4 }}>Снять со счетов (пусто = остаток) — <b>ЗП и проценты платим с наличных</b>:</div>
                        {accts.map((a: any) => {
                          const on = !!wpick[a.id]
                          const auto = (zpSplits(payTotal).find((x: any) => x.accountId === a.id) || { amount: 0 }).amount
                          return (
                            <div key={a.id} className="cd-wrap" style={{ padding: '4px 0', gap: 8 }}>
                              <button onClick={() => setWpick(p => ({ ...p, [a.id]: !p[a.id] }))} style={{ width: 19, height: 19, borderRadius: 5, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12.5, fontWeight: 800, color: '#fff', background: on ? '#2e8a5e' : 'transparent', boxShadow: `inset 0 0 0 2px ${on ? '#2e8a5e' : COLORS.border}`, border: 'none', cursor: 'pointer', padding: 0 }}>{on ? '✓' : ''}</button>
                              <span onClick={() => setWpick(p => ({ ...p, [a.id]: !p[a.id] }))} style={{ flex: 1, minWidth: 0, fontSize: 13, cursor: 'pointer', color: on ? COLORS.text : COLORS.textLight, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
                              <input value={wamt[a.id] ?? ''} inputMode="decimal" disabled={!on} placeholder={on ? m(auto) : ''}
                                onChange={e => setWamt(w => ({ ...w, [a.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                                style={{ width: 100, textAlign: 'right', padding: '5px 8px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 13.5, fontFamily: 'Consolas, monospace', fontWeight: 700, outline: 'none', background: on ? '#fff' : COLORS.bg }} />
                            </div>
                          )
                        })}
                      </div>
                      {rows.map((r: any) => (
                        <div key={r.u.id} className="cd-wrap" style={{ padding: '5px 0', borderTop: `1px solid ${COLORS.borderLight}`, opacity: r.paid ? 0.55 : 1 }}>
                          <span style={{ flex: 1, minWidth: 0, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>👤 {r.u.name}</span>
                          {r.paid
                            ? <span style={{ fontSize: 12, fontWeight: 700, color: '#2e8a5e', background: '#e8f5ee', borderRadius: 6, padding: '3px 9px', whiteSpace: 'nowrap' }}>✓ уже выдано</span>
                            : <>
                              <span style={{ width: 90, textAlign: 'right', fontSize: 12.5, color: COLORS.textLight }}>оклад {m(r.oklad)}</span>
                              <span style={{ fontSize: 13, color: COLORS.textMuted }}>+</span>
                              <input value={wbonus[r.u.id] ?? ''} inputMode="decimal" placeholder={noPct ? 'бонус' : SP.shop + '%'}
                                onChange={e => setWbonus(w => ({ ...w, [r.u.id]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                                style={{ width: 90, textAlign: 'right', padding: '6px 8px', borderRadius: 7, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontFamily: 'Consolas, monospace', fontWeight: 700, outline: 'none' }} />
                              <b style={{ width: 90, textAlign: 'right', fontSize: 13.5 }}>{m(r.total)}</b>
                            </>}
                        </div>
                      ))}
                      {/* Остался кто-то (нового отметили/правили сумму) — выдаём только им, с переспросом.
                          Всем выдано — кнопка НЕ мёртвая: клик переспрашивает «выдать ещё раз?» (бэкенд
                          идемпотентен — повторно уже выданным не платит, просто подтвердит, что выдано). */}
                      <button
                        onClick={() => {
                          if (payTotal > 0) { payZp(payTotal, rows.filter((r: any) => !r.paid).map((r: any) => r.u.name)); return }
                          if (confirm('ЗП за этот день уже выдана всем отмеченным. Выдать ещё раз?'))
                            payZp(rows.reduce((s: number, r: any) => s + r.total, 0), rows.map((r: any) => r.u.name), { skip: true })
                        }}
                        style={{ marginTop: 10, width: '100%', padding: '11px', borderRadius: 8, border: payTotal > 0 ? 'none' : `1.5px solid #2e8a5e`, background: payTotal > 0 ? '#2e8a5e' : '#eef7f1', color: payTotal > 0 ? '#fff' : '#2e8a5e', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>
                        {payTotal > 0 ? `${noPct ? '💵 Выдать ЗП' : `💵 Выдать ЗП+${SP.shop}%`} · ${m(payTotal)}` : '✓ ЗП за этот день выдана — нажмите, чтобы выдать повторно'}
                      </button>
                    </div>
                  )
                })()}
              </div>
              {/* Текущий расход — по статье (как в 1С) */}
              <div style={{ borderTop: `1px solid ${COLORS.borderLight}`, paddingTop: 10 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>🧾 Текущий расход</div>
                <select value={cur.articleId} onChange={e => setCur(x => ({ ...x, articleId: e.target.value }))} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontFamily: 'inherit', background: '#fff', boxSizing: 'border-box', marginBottom: 8 }}>
                  <option value="">— статья ДДС —</option>
                  {(() => { const ACT: any = { operating: 'Операционная', transfer: 'Перемещения', financial: 'Финансовая', investing: 'Инвестиционная' }; return Object.entries((data.expenseArticles || []).reduce((g: any, a: any) => { const k = ACT[a.activity] || a.activity || 'Прочее'; (g[k] = g[k] || []).push(a); return g }, {})).map(([grp, arts]: any) => <optgroup key={grp} label={grp}>{arts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup>) })()}
                </select>
                <div className="cd-wrap" style={{ gap: 8 }}>
                  <input value={cur.who} onChange={e => setCur(x => ({ ...x, who: e.target.value }))} placeholder="комментарий (необязательно)" style={{ flex: 1, padding: '9px 11px', borderRadius: 8, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box' }} />
                  <select value={cur.accountId} onChange={e => setCur(x => ({ ...x, accountId: e.target.value }))} style={{ width: 150, padding: '9px 11px', borderRadius: 8, border: `1.5px solid ${COLORS.border}`, fontSize: 14, fontFamily: 'inherit', background: '#fff' }}>
                    <option value="">— счёт —</option>{accts.map((a: any) => <option key={a.id} value={a.id}>{orgName ? `${orgName} · ` : ''}{a.name}</option>)}
                  </select>
                  <input value={cur.amount} inputMode="decimal" onChange={e => setCur(x => ({ ...x, amount: e.target.value.replace(/[^0-9.,]/g, '') }))} placeholder="сумма" style={{ width: 110, padding: '9px 11px', borderRadius: 8, border: `1.5px solid ${COLORS.border}`, fontSize: 15, fontWeight: 700, textAlign: 'right', fontFamily: 'inherit' }} />
                  <button onClick={addCurrent} style={{ border: 'none', background: '#2e8a5e', color: '#fff', borderRadius: 8, padding: '9px 18px', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>＋</button>
                </div>
              </div>
            </div>
            <button onClick={close} disabled={!data.hasDraft} style={{ padding: '14px', borderRadius: 10, border: 'none', background: data.hasDraft ? COLORS.primary : COLORS.border, color: '#fff', cursor: data.hasDraft ? 'pointer' : 'not-allowed', fontSize: 15, fontWeight: 700, fontFamily: 'inherit' }}>{data.hasDraft ? '🔒 Закрыть смену (провести расходы)' : '✓ Расходы проведены'}</button>
          </div>
        </div>
      </>}
    </div>
  )
}
