// Домен: смены логиста (суточный отчёт).
import { getObj, post, getArray, send } from './http'
// uid — кабинет открыт «от имени» (админ смотрит смену логиста): и на чтение, и на запись.
const q = (o: Record<string, string | undefined>) => { const p = Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&'); return p ? `?${p}` : '' }
export const getDraft = (date?: string, uid?: string) => getObj(`/api/reports/draft${q({ date, uid })}`, { report: null, rows: [] })
export const pastDrafts = (uid?: string) => getArray(`/api/reports/draft${q({ scope: 'past', uid })}`)
export const addRow = (row: any, date?: string, uid?: string) => post('/api/reports/draft', { row, date, uid })
export const updateRow = (id: string, row: any) => post('/api/reports/draft', { op: 'update', id, row })
export const deleteRow = (id: string) => post('/api/reports/draft', { op: 'delete', id })
export const closeShift = (date?: string, uid?: string) => post('/api/reports/daily', { date, uid })

// Сводка дашборда (скоуп по организации/филиалу).
const EMPTY_DASH = { kpi: { active: 0, deliveredToday: 0, overdue: 0, inwork: 0, turnoverToday: 0 }, flow: { incoming: 0, reception: 0, outgoing: 0, accounting: 0, bookkeeping: 0, archive: 0 }, progress: { overallPct: 0, inwork: 0, delivered: 0, overdue: 0 }, attention: [], activity: [], topClients: [], specProjects: [] }
export const fetchDashboard = (orgId?: string) => getObj(`/api/dashboard${orgId ? `?orgId=${orgId}` : ''}`, EMPTY_DASH)

// Бухгалтерия: суточные отчёты логистов (все, кроме черновиков) + смены.
export const fetchDailyReports = (orgId?: string) => getArray(`/api/reports/daily${orgId ? `?orgId=${orgId}` : ''}`)
export const updateDailyReport = (id: string, status: string) => send(`/api/reports/daily/${id}`, 'PUT', { status })
export const postAllToBook = (orgId?: string) => post(`/api/orders/all${orgId ? `?orgId=${orgId}` : ''}`, {})
