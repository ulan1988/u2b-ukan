// Домен: ERP-документы (приход/расход/возвраты/оплаты/производство).
import { getArray, getObj, post, patch, send } from './http'

export const listPurchases = (orgId: string) => getArray(`/api/documents?orgId=${orgId}`)
export const createPurchase = (b: any) => post('/api/documents', b)
// Удалить ошибочную позицию из проведённой накладной (склад/итог пересчитываются).
export const deleteInvoiceLine = (docId: string, lineId: string) => send(`/api/documents/${docId}/line?lineId=${encodeURIComponent(lineId)}`, 'DELETE')
export const getDocument = (id: string) => getObj(`/api/documents/${id}`, null as any)
export const docChain = (id: string) => getObj(`/api/documents/${id}/chain`, null as any)
export const updateDocument = (id: string, b: any) => patch(`/api/documents/${id}`, b)
// Централизованная правка: разослать состав/кол-во/цены матери по дочерним накладным филиалов.
export const applyToChildren = (id: string) => post(`/api/documents/${id}/apply`)

export const listSales = (orgId: string) => getArray(`/api/sales?orgId=${orgId}`)
export const createSale = (b: any) => post('/api/sales', b)

export const listReturns = (orgId: string) => getArray(`/api/returns?orgId=${orgId}`)
export const createReturn = (kind: 'in' | 'out', b: any) => post(`/api/returns?kind=${kind}`, b)

export const listPayments = (orgId: string) => getArray(`/api/payments?orgId=${orgId}`)
export const createPayment = (b: any) => post('/api/payments', b)

export const listProduction = (orgId: string) => getArray(`/api/production?orgId=${orgId}`)
export const createProduction = (b: any) => post('/api/production', b)

export const listTransfers = (orgId: string) => getArray(`/api/transfer?orgId=${orgId}`)
export const createTransfer = (b: any) => post('/api/transfer', b)

export const cancelDocument = (id: string) => post(`/api/documents/${id}/cancel`)
// Удалить ошибочный документ НАСОВСЕМ (склад, связи, оплаты, зеркала; карточка отвязывается).
export const purgeDocument = (id: string) => send(`/api/documents/${id}/purge`, 'DELETE')

// Себестоимость 1 см листа (производство): читать и сохранять. Цвет на закуп не влияет —
// число одно на организацию, изделие = ширина_см × ₸/см.
export const getCostPerCm = (orgId: string) => getObj(`/api/production/cost?orgId=${orgId}`, { costPerCm: 0, sheetPrice: 0, updatedAt: null } as any)
export const saveCostPerCm = (b: { orgId: string; sheetPrice?: number; m2Price?: number; perCm?: number }) => post('/api/production/cost', b)

// «Документ движений»: четыре полосы одной страницы (только чтение).
export const movementBoard = (orgId: string, date?: string) => getObj(`/api/movements?orgId=${orgId}${date ? `&date=${date}` : ''}`, null as any)

// Объединение приходных одного поставщика (поставщик привёз одной накладной).
export const mergeInfo = (id: string) => getObj(`/api/documents/${id}/merge`, { candidates: [], merged: [] } as any)
// Разъединить: вернуть влитую накладную обратно отдельной.
export const unmergeDoc = (id: string, src: string) => send(`/api/documents/${id}/merge?src=${encodeURIComponent(src)}`, 'DELETE')
export const mergeDocs = (id: string, ids: string[], dry = false) => post(`/api/documents/${id}/merge${dry ? '?dry=1' : ''}`, { ids })

// Перепривязка партии приходной («изменить заказчика»): что в партии и кому можно отдать; сама перестановка.
export const lotInfo = (id: string, productId?: string) => getObj(`/api/documents/${id}/lot${productId ? `?productId=${productId}` : ''}`, { ok: false, items: [], candidates: [] } as any)
export const relinkLot = (id: string, b: { productId: string; fromSaleId?: string | null; toSaleId?: string; toContragentId?: string; qty?: number }, dry = false) =>
  post(`/api/documents/${id}/lot${dry ? '?dry=1' : ''}`, b)
