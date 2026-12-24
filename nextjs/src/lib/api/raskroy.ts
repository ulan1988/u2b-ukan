// Кабинет «Приёмка / Раскрой» — клиентский слой.
import { getObj, send } from './http'

export const raskroyState = () => getObj<any>('/api/raskroy', null as any)
export const raskroyLaunch = (body: any) => send('/api/raskroy', 'POST', body)
export const raskroyUndo = (id: string, workerId?: string) => send(`/api/raskroy/run?id=${encodeURIComponent(id)}${workerId ? `&worker=${encodeURIComponent(workerId)}` : ''}`, 'DELETE')
export const raskroyDeferred = (body: any) => send('/api/raskroy/deferred', 'POST', body)
