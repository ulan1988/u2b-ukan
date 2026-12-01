// Суточный отчёт логиста (смена): черновик-накопитель строк приход/расход.
import * as repo from '../repositories/report.repo'
import { today } from '../lib/num'
import type { Session } from '../lib/auth'

// Открытая смена логиста = status 'draft' (в бухгалтерию не показывается, пока не сдана).
// Цепочка: draft (открыта) → processing (сдана, «Новый») → done («Принят») → archive.
async function ensureDraft(orgId: string, logistId: string, date: string) {
  const [ex] = await repo.draftForDay(orgId, logistId, date)
  if (ex) return ex
  const [created] = await repo.createReport({ orgId, logistId, date, status: 'draft' })
  return created
}

// ЧТЕНИЕ СМЕНУ НЕ СОЗДАЁТ (правка 01.12.2026): раньше каждый открытый день заводил пустой черновик — и у логиста,
// и у админа, открывшего кабинет «от имени» (он видел СВОИ пустые смены вместо смен логиста). Черновик появляется
// при первой строке. Сданная смена дня показывается как есть (её статус не «черновик»).
type Who = { id: string; orgId: string }
export async function getDraft(actor: Who, date?: string) {
  const d = date || today()
  const [rep] = await repo.reportsForDay(actor.orgId, actor.id, d)
  if (!rep) return { report: null, rows: [] }
  return { report: rep, rows: await repo.rowsByReport(rep.id) }
}

export async function addRow(actor: Who, row: any, date?: string) {
  const draft = await ensureDraft(actor.orgId, actor.id, date || today())
  const [r] = await repo.addRow({
    reportId: draft.id, posId: row.posId || null,
    fromWho: row.fromWho || '', name: row.name || '',
    qtyIn: String(row.qtyIn || 0), commentIn: row.commentIn || '',
    toWho: row.toWho || '', qtyOut: String(row.qtyOut || 0), commentOut: row.commentOut || '',
    invoiceNum: row.invoiceNum || '',
  })
  return r
}

export const deleteRow = (id: string) => repo.deleteRow(id)

export const updateRow = (id: string, row: any) => repo.updateRow(id, {
  posId: row.posId || null, fromWho: row.fromWho || '', name: row.name || '',
  qtyIn: String(row.qtyIn || 0), commentIn: row.commentIn || '',
  toWho: row.toWho || '', qtyOut: String(row.qtyOut || 0), commentOut: row.commentOut || '', invoiceNum: row.invoiceNum || '',
})

// Прошлые несданные смены — только те, где есть строки (пустые заготовки не показываем).
export const pastDrafts = async (actor: Who) => (await repo.pastDrafts(actor.orgId, actor.id, today())).filter((r: any) => Number(r.rowCount) > 0)

// Логист закрывает/сдаёт смену → 'processing' (бухгалтер видит как «Новый»).
export async function closeShift(actor: Who, date?: string) {
  const draft = await ensureDraft(actor.orgId, actor.id, date || today())
  const [r] = await repo.setStatus(draft.id, 'processing')
  return r
}

export const closedReports = (orgId: string) => repo.closedReports(orgId)

// Отчёты для бухгалтерии (все, кроме draft) с именем логиста и строками.
export async function bookReports(orgId: string) {
  const reps = await repo.reportsForBook(orgId)
  const rows = await repo.rowsByReports(reps.map((r: any) => r.id))
  const byRep: Record<string, any[]> = {}
  for (const row of rows) (byRep[row.reportId] ||= []).push(row)
  return reps.map((r: any) => ({ ...r, logist: { id: r.logistId, name: r.logistName }, rows: byRep[r.id] || [] }))
}

export const setReportStatus = (id: string, status: string) => repo.setStatus(id, status)
