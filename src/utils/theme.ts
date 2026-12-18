import { ref } from 'vue'

export type ThemeMode = 'dark' | 'light'

const STORAGE_KEY = 'road-ai:theme:v1'

const readMode = (): ThemeMode => {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // 隐私模式 / 存储被禁用：保持默认深色
  }
  return 'dark'
}

export const themeMode = ref<ThemeMode>(readMode())

/** 同步 <html> 上的 dark 类与 Element Plus 暗色变量开关 */
export const applyTheme = (mode: ThemeMode) => {
  const root = document.documentElement
  root.classList.toggle('dark', mode === 'dark')
  root.setAttribute('data-theme', mode)
  themeMode.value = mode
  try {
    window.localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // 存储被禁用时仅本次会话有效，不影响切换
  }
}

export const toggleTheme = () => applyTheme(themeMode.value === 'dark' ? 'light' : 'dark')
