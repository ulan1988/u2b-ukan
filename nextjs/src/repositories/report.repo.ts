// Суточные отчёты логиста (смены). Только запросы Drizzle.
import { db } from '../lib/db'
import { dailyReports, dailyReportRows, users } from '../db/schema'
import { and, or, eq, desc, lt, ne, inArray, sql } from 'drizzle-orm'

// Открытая (несданная) смена логиста за день = status 'draft'.
export const draftForDay = (orgId: string, logistId: string, date: string) =>
  db.select().from(dailyReports).where(and(
    eq(dailyReports.orgId, orgId), eq(dailyReports.logistId, logistId),
    eq(dailyReports.date, date), eq(dailyReports.status, 'draft'),
  )).limit(1)

// Смена логиста за день в ЛЮБОМ статусе: черновик первым, иначе последняя сданная (её показываем только для чтения).
export const reportsForDay = (orgId: string, logistId: string, date: string) =>
  db.select().from(dailyReports).where(and(eq(dailyReports.orgId, orgId), eq(dailyReports.logistId, logistId), eq(dailyReports.date, date)))
    .orderBy(sql`case when ${dailyReports.status} = 'draft' then 0 else 1 end`, desc(dailyReports.createdAt))

export const createReport = (v: typeof dailyReports.$inferInsert) => db.insert(dailyReports).values(v).returning()
export const rowsByReport = (reportId: string) =>
  db.select().from(dailyReportRows).where(eq(dailyReportRows.reportId, reportId))

export const addRow = (v: typeof dailyReportRows.$inferInsert) => db.insert(dailyReportRows).values(v).returning()
export const deleteRow = (id: string) => db.delete(dailyReportRows).where(eq(dailyReportRows.id, id))
// Шаг назад на доске логиста: авто-строки этих позиций уходят из НЕСДАННЫХ смен (сданные не трогаем).
export const deleteDraftRowsByPos = (posIds: string[]) => posIds.length
  ? db.delete(dailyReportRows).where(and(inArray(dailyReportRows.posId, posIds),
      inArray(dailyReportRows.reportId, db.select({ id: dailyReports.id }).from(dailyReports).where(eq(dailyReports.status, 'draft')))))
  : Promise.resolve()
// Шаг назад продажи: в общей строке сделки («поставщик → заказчик») снимаем «отдал»; строка закупа остаётся.
export const releaseDraftOutByPos = (posIds: string[]) => posIds.length
  ? db.update(dailyReportRows).set({ outPosId: null, qtyOut: '0' }).where(and(inArray(dailyReportRows.outPosId, posIds),
      inArray(dailyReportRows.reportId, db.select({ id: dailyReports.id }).from(dailyReports).where(eq(dailyReports.status, 'draft')))))
  : Promise.resolve()
// Шаг назад отгрузки получателю: строка «только отдал» (закуп взят в другой день) уходит из несданных смен целиком.
export const deleteDraftOutOnlyByPos = (posIds: string[]) => posIds.length
  ? db.delete(dailyReportRows).where(and(inArray(dailyReportRows.outPosId, posIds), sql`${dailyReportRows.posId} is null`,
      inArray(dailyReportRows.reportId, db.select({ id: dailyReports.id }).from(dailyReports).where(eq(dailyReports.status, 'draft')))))
  : Promise.resolve()
// Строки смен по позициям (свои и «отдал» в общей строке сделки) вместе со сменой — для переноса дня карточки.
export const rowsWithReportByPos = (posIds: string[]) => posIds.length
  ? db.select({ row: dailyReportRows, rep: dailyReports }).from(dailyReportRows)
      .innerJoin(dailyReports, eq(dailyReports.id, dailyReportRows.reportId))
      .where(or(inArray(dailyReportRows.posId, posIds), inArray(dailyReportRows.outPosId, posIds)))
  : Promise.resolve([] as any[])
export const updateRow = (id: string, patch: Partial<typeof dailyReportRows.$inferInsert>) =>
  db.update(dailyReportRows).set(patch).where(eq(dailyReportRows.id, id)).returning()

// Незакрытые смены прошлых дней (draft, дата < сегодня) + число строк.
export const pastDrafts = (orgId: string, logistId: string, todayStr: string) =>
  db.select({
    id: dailyReports.id, date: dailyReports.date,
    // имена таблиц пишем явно: в запросе по одной таблице Drizzle опускает префикс, и условие сравнивало бы строку саму с собой (счётчик всегда 0)
    rowCount: sql<number>`(select count(*)::int from daily_report_rows w where w.report_id = daily_reports.id)`,
  }).from(dailyReports).where(and(
    eq(dailyReports.orgId, orgId), eq(dailyReports.logistId, logistId),
    eq(dailyReports.status, 'draft'), lt(dailyReports.date, todayStr),
  )).orderBy(desc(dailyReports.date))
export const setStatus = (id: string, status: string) =>
  db.update(dailyReports).set({ status }).where(eq(dailyReports.id, id)).returning()

// Закрытые отчёты организации (для админа).
export const closedReports = (orgId: string) =>
  db.select().from(dailyReports).where(and(eq(dailyReports.orgId, orgId), eq(dailyReports.status, 'done'))).orderBy(desc(dailyReports.date))

// Все отчёты организации, кроме незакрытых черновиков логистов (для бухгалтерии),
// с именем логиста. Строки подтягиваются отдельно (rowsByReports).
export const reportsForBook = (orgId: string) =>
  db.select({
    id: dailyReports.id, logistId: dailyReports.logistId, date: dailyReports.date,
    comment: dailyReports.comment, status: dailyReports.status, createdAt: dailyReports.createdAt,
    logistName: users.name,
  }).from(dailyReports).innerJoin(users, eq(dailyReports.logistId, users.id))
    .where(and(eq(dailyReports.orgId, orgId), ne(dailyReports.status, 'draft')))
    .orderBy(desc(dailyReports.date))

export const rowsByReports = (ids: string[]) =>
  ids.length ? db.select().from(dailyReportRows).where(inArray(dailyReportRows.reportId, ids)) : Promise.resolve([] as any[])
