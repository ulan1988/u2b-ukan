// Кабинет «Приёмка / Раскрой» — клиентский слой.
import { getObj, send } from './http'

export const raskroyState = () => getObj<any>('/api/raskroy', null as any)
export const raskroyLaunch = (body: any) => send('/api/raskroy', 'POST', body)
export const raskroyUndo = (id: string, workerId?: string) => send(`/api/raskroy/run?id=${encodeURIComponent(id)}${workerId ? `&worker=${encodeURIComponent(workerId)}` : ''}`, 'DELETE')
export const raskroyStock = (body: { cardId: string; posIds: string[]; on: boolean; workerId?: string }) => send('/api/raskroy/stock', 'POST', body)
export const raskroyDeferred =(body: any) => send('/api/raskroy/deferred', 'POST', body)
export const raskroyOrder = (body: { cardId: string; op: 'qty' | 'del' | 'add' | 'recut'; posId?: string; qty?: number; color?: string; name?: string; cm?: number; pricePerCm?: number; workerId?: string }) => send('/api/raskroy/order', 'POST', body)
