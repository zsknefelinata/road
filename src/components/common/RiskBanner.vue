<script setup lang="ts">
import { AlertTriangle, CircleAlert, Info } from 'lucide-vue-next'

interface RiskItem {
  level: 'warning' | 'danger' | 'info'
  text: string
}

withDefaults(defineProps<{ risks: RiskItem[]; title?: string }>(), {
  title: '风险提示'
})
</script>

<template>
  <div class="risk-banner panel">
    <div class="risk-head">
      <AlertTriangle :size="16" color="#F5A524" />
      <span class="risk-title">{{ title }}</span>
    </div>
    <div class="risk-items">
      <div v-for="risk in risks" :key="risk.text" class="risk-item">
        <CircleAlert v-if="risk.level === 'danger'" :size="15" color="#FB7185" />
        <AlertTriangle v-else-if="risk.level === 'warning'" :size="15" color="#F5A524" />
        <Info v-else :size="15" color="#38BDF8" />
        <span>{{ risk.text }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.risk-banner {
  padding: 12px 16px;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  background: rgba(245, 165, 36, 0.055);
}
.risk-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 92px;
}
.risk-title {
  font-weight: 600;
  font-size: 13px;
  color: var(--text-main);
}
.risk-items {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--text-sub);
}
.risk-item {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
