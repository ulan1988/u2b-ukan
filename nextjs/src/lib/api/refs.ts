// Домен: справочники (организации, товары, контрагенты, склады, кассы, остаток).
import { getArray, getObj, post, patch, send } from './http'

// orgId — видящая орг (выбранная в шапке): фильтрует контрагентов (свои + головного + мосты).
export const fetchRefs = (orgId?: string) => getObj(`/api/refs${orgId ? `?orgId=${orgId}` : ''}`)

// orgId → цены продажи этой орг; all → включая архивные (для номенклатуры).
export const listProducts = (orgId?: string, all = false, templateOnly = false) => {
  const qs = [all ? 'all=1' : '', orgId ? `orgId=${orgId}` : '', templateOnly ? 'template=1' : ''].filter(Boolean).join('&')
  return getArray(`/api/products${qs ? `?${qs}` : ''}`)
}
export const addProduct = (b: any) => post('/api/products', b)
// Массовая установка цен на список товаров (для выбранной орг).
export const bulkSetPrices = (b: { ids: string[]; orgId?: string; priceIn?: number; priceRetail?: number; priceOpt?: number; priceSpec?: number }) => post('/api/products/bulk-price', b)
export const editProduct = (id: string, b: any) => patch(`/api/products/${id}`, b)
export const archiveProduct = (id: string) => patch(`/api/products/${id}`, { archived: true })
// Сохранить порядок товаров (перетаскивание в номенклатуре).
export const reorderProducts = (items: { id: string; sortOrder: number }[]) => post('/api/products/reorder', { items })

// Папки номенклатуры (динамическое дерево grp/cat/sub).
export const listFolders = (orgId?: string) => getArray(orgId ? `/api/folders?orgId=${orgId}` : '/api/folders')
export const createFolder = (b: { grp: string; cat?: string; sub?: string; orgId?: string }) => post('/api/folders', b)
export const renameFolder = (b: { grp: string; cat?: string; sub?: string; name: string }) => send('/api/folders', 'PATCH', b)
export const deleteFolder = (b: { grp: string; cat?: string; sub?: string }) => send('/api/folders', 'DELETE', b)
export const moveFolder = (b: { src: { grp: string; cat: string; sub: string }; dst: { grp: string; cat: string; sub: string } }) => send('/api/folders', 'PUT', b)
export const hideFolder = (b: { grp: string; cat?: string; sub?: string; hidden: boolean }) => send('/api/folders', 'PATCH', b)

// all=1 — ВСЕ орг (служебное). Обычно передаём orgId: контрагенты по правилу владельца
// (головной и магазин видят строго своих, Нипа — своих + головного).
export const listContragents = (all = false, orgId?: string) =>
  getArray(`/api/contragents${all ? '?all=1' : orgId ? `?orgId=${orgId}` : ''}`)
// Справочник единиц измерения.
export const listUnits = () => getArray('/api/units')
export const saveUnits = (items: any[]) => post('/api/units', items)
// Акт сверки по контрагенту (нарастающее сальдо, с датами).
// Финансовая сводка по орг: дебиторка/кредиторка + долги по каждому контрагенту.
export const financeSummary = (orgId: string) =>
  getObj(`/api/finance?orgId=${orgId}`, { receivable: 0, payable: 0, cash: 0, stockValue: 0, contragents: [] as any[] })
export const reconcile = (contragentId: string, from?: string, to?: string) =>
  getObj(`/api/finance/reconcile?contragentId=${contragentId}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`, null as any)
export const addContragent = (b: any) => post('/api/contragents', b)
export const editContragent = (id: string, b: any) => patch(`/api/contragents/${id}`, b)

export const addWarehouse = (b: any) => post('/api/warehouses', b)
export const addCashAccount = (b: any) => post('/api/cash-accounts', b)
// Начальный остаток счёта: сумма + дата отсечения (баланс = остаток + движения с этой даты).
export const setAccountOpening = (id: string, b: { openingBalance?: number; openingAsOf?: string | null }) => patch(`/api/cash-accounts/${id}`, b)

export const stock = (orgId: string, warehouseId: string) => getArray(`/api/stock?orgId=${orgId}&warehouseId=${warehouseId}`)
// Ревизии логиста (склад не трогают): список, документ, пометка «разобрано», удаление.
export const stockChecks = (orgId: string) => getArray<any>(`/api/stock/checks?orgId=${orgId}`)
export const stockCheck = (id: string, orgId: string) => getObj<any>(`/api/stock/checks/${id}?orgId=${orgId}`, { ok: false, lines: [] })
export const stockCheckAccept = (id: string, orgId: string) => patch(`/api/stock/checks/${id}`, { orgId })
export const stockCheckDelete = (id: string, orgId: string) => send(`/api/stock/checks/${id}?orgId=${orgId}`, 'DELETE')
export const stockOverview = (orgId: string) => getArray(`/api/stock?orgId=${orgId}&overview=1`)
export const stockMovements = (orgId: string) => getArray(`/api/stock/movements?orgId=${orgId}`)
// Движение одного товара по всем накладным (приход/расход/возвраты) — «Движение товара».
export const productMoves = (orgId: string, productId: string) => getArray(`/api/stock/product-moves?orgId=${orgId}&productId=${productId}`)
export const stockIncome = (b: { name: string; qty: number; unit: string }) => post('/api/stock/income', b)

export const settings = (orgId: string) => getObj(`/api/settings?orgId=${orgId}`, { suppliers: [], projects: [], specProjects: [] })

export const categoryRules = (orgId: string) => getArray(`/api/settings/category-rules?orgId=${orgId}`)
export const saveCategoryRule = (b: any) => send('/api/settings/category-rules', 'PUT', b)
export const setDefaultLogist = (orgId: string, defaultLogistId: string) => send('/api/settings', 'PATCH', { orgId, defaultLogistId })
export const setDefaultContragent = (orgId: string, defaultContragentId: string) => send('/api/settings', 'PATCH', { orgId, defaultContragentId })
export const setOrgColor = (orgId: string, color: string) => send('/api/settings', 'PATCH', { orgId, color })

export const listProjectsByClient = (clientId?: string) => getArray(`/api/projects${clientId ? `?clientId=${clientId}` : ''}`)
export const createSpecProject = (b: any) => post('/api/spec-projects', b)
// Проекты с остатками (кол-во/вынесено/остаток) + деталь + вынос в карточку.
export const listSpecProjects = (orgId: string) => getArray(`/api/spec-projects?orgId=${orgId}`)
export const specProjectDetail = (id: string) => getObj(`/api/spec-projects/${id}`, null as any)
export const carveCard = (projectId: string, b: any) => post(`/api/spec-projects/${projectId}/carve`, b)
// Финанализ проектов: акт сверки нескольких вместе, аванс, распределение, закрытие.
export const reconcileProjects = (orgId: string, ids: string[]) => getObj(`/api/spec-projects/reconcile?orgId=${orgId}&ids=${ids.join(',')}`, null as any)
export const addProjectAdvance = (b: any) => post('/api/spec-projects/advance', b)
export const allocateProjectAdvance = (b: any) => post('/api/spec-projects/allocate', b)
export const setProjectStatus = (id: string, status: string, orgId: string) => post(`/api/spec-projects/${id}/status`, { status, orgId })
// Кабинет мастера: вынести часть спец-проекта сразу к логисту (минуя производство).
export const carveToLogist = (projectId: string, lines: { specItemId: string; qty: number }[]) => post(`/api/spec-projects/${projectId}/carve`, { mode: 'logist', lines })

// Спецификации (типы изделий) + склад материала (листы/обрезь).
export const listSpecTypes = (orgId: string, all = false) => getArray(`/api/spec-types?orgId=${orgId}${all ? '&all=1' : ''}`)
export const createSpecType = (b: any) => post('/api/spec-types', b)
export const editSpecType = (id: string, b: any) => patch(`/api/spec-types/${id}`, b)
export const materialStock = (orgId: string) => getArray(`/api/material?orgId=${orgId}`)
export const reviseSheet = (b: any) => post('/api/material', b)   // ревизия склада материала (факт кол-ва)
export const produceToStock = (items: any[]) => post('/api/material/produce', { items })   // «В запас» (листогиб → свой склад)
// Остаток склада на конец выбранного дня (отчёт «Остаток по дням»).
export const stockOnDate = (orgId: string, date: string) => getObj(`/api/stock?orgId=${orgId}&onDate=${date}`)
// Ревизия на дату: шлём ФАКТ по позициям, бэкенд проводит разницу одним документом.
export const stockRevision = (orgId: string, date: string, rows: Array<{ productId: string; qty: number }>) =>
  post('/api/stock', { action: 'revision', orgId, date, rows })
// Кабинет-передатчик листов: остатки по цветам + списание «взял N».
export const sheetsByColor = (orgId: string) => getArray(`/api/material/sheets?orgId=${orgId}`)
export const sheetsAll = () => getArray('/api/material/sheets?all=1')   // все орг (для дашборда)
export const sheetsByOrgApi = () => getArray('/api/material/sheets?byOrg=1')   // по филиалам (дашборд ГО)
export const materialReport = (orgId: string, from: string, to: string) => getObj(`/api/material/report?orgId=${orgId}&from=${from}&to=${to}`, null as any)
export const takeSheet = (color: string, qty: number) => post('/api/material/take', { color, qty })

// Справочник статей ДДС (дерево деятельность→группа→статья).
export const listDdsArticles = (orgId: string) => getArray(`/api/dds-articles?orgId=${orgId}`)
export const saveDdsArticle = (b: any) => post('/api/dds-articles', b)
export const archiveDdsArticle = (id: string) => send(`/api/dds-articles?id=${id}`, 'DELETE')

// Справочник сотрудников (для ЗП).
export const listEmployees = (orgId: string, all = false) => getArray(`/api/employees?orgId=${orgId}${all ? '&all=1' : ''}`)
export const saveEmployee = (b: any) => post('/api/employees', b)
export const archiveEmployee = (id: string) => send(`/api/employees?id=${id}`, 'DELETE')

// Быстрый ввод цены «на ходу»: сохранить цену/см изделия (по имени) в прайс.
export const saveItemPrice = (name: string, price: number, priceType?: string) => post('/api/pricing', { name, price, priceType })
// Копировать цены с цвета-источника на другие цвета (подгруппы) той же категории.
export const copyColorPrices = (b: { orgId?: string; sourceSub: string; targetSubs: string[]; cols: { priceIn?: boolean; retail?: boolean; opt?: boolean; spec?: boolean } }) => post('/api/pricing/copy-color', b)
// orgId — чьи цены продажи брать (по умолчанию орг сессии). Нужен прямому заказу филиала:
// при «долге к головному» цена считается так, как ГОЛОВНОЙ продаёт этому заказчику.
export const autoPrices = (productIds: string[], contragentId?: string, names?: string[], orgId?: string) =>
  getObj(`/api/pricing?productIds=${productIds.join(',')}${names && names.length ? `&names=${encodeURIComponent(names.join('|'))}` : ''}${contragentId ? `&contragentId=${contragentId}` : ''}${orgId ? `&orgId=${orgId}` : ''}`, {})

// Цены по поставщикам: { productId: цена } и запись цен (кнопка «Обновить цены поставщика»).
export const supplierPrices = (supplierId: string): Promise<Record<string, number>> => getObj(`/api/supplier-prices?supplierId=${encodeURIComponent(supplierId)}`)
export const saveSupplierPrices = (supplierId: string, items: Array<{ productId: string; price: number }>) => post('/api/supplier-prices', { supplierId, items })
