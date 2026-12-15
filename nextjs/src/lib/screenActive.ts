'use client'
// ЭКРАН-ВКЛАДКА (правило владельца 15.12.2026: «примени ко всем вкладкам — пусть так открывается»).
// Пункты меню админки не пересоздаются при переходе: открытый экран живёт скрытым вкладкой в полосе «ОТКРЫТО»
// внизу, со всем вписанным. Скрытому экрану нельзя ловить клавиши и обновляться впустую, а вернувшись — он
// обязан подтянуть свежие данные (раньше это делал сам заход: экран создавался заново).
import { createContext, useContext, useEffect, useRef } from 'react'

export const ScreenActiveContext = createContext(true)   // вне админки (кабинеты, касса) — всегда «на экране»
export const useScreenActive = () => useContext(ScreenActiveContext)

// Вызвать fn, когда экран снова открыли вкладкой (не при первом показе).
export function useOnReturn(fn: () => void) {
  const active = useScreenActive()
  const was = useRef(active)
  const f = useRef(fn); f.current = fn
  useEffect(() => { if (active && !was.current) f.current(); was.current = active }, [active])
}

// Загрузка данных экрана: при показе и при смене deps, как useEffect, плюс при возврате на вкладку.
export function useLoad(load: () => void, deps: any[]) {
  const f = useRef(load); f.current = load
  useEffect(() => { f.current() }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  useOnReturn(() => f.current())
}
