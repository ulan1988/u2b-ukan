// Скопировать текст в буфер: clipboard API, а где его нет (http, старый webview) — запасной путь через textarea.
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true }
  catch {
    try {
      const t = document.createElement('textarea'); t.value = text
      t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t)
      t.select(); const ok = document.execCommand('copy'); document.body.removeChild(t); return ok
    } catch { return false }
  }
}
