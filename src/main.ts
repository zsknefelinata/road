import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import App from './App.vue'
import router from './router'
import './assets/main.css'
import './assets/tech-theme.css'
import './assets/light-theme.css'
import { applyTheme, themeMode } from './utils/theme'

// 在挂载前同步 html.dark，避免浅色用户先闪一帧深色
applyTheme(themeMode.value)

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.use(ElementPlus, { locale: zhCn })
app.mount('#app')
