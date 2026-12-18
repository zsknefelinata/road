<script setup lang="ts">
import { computed } from 'vue'
import type { Component } from 'vue'
import { Activity, ArrowDownRight, ArrowUpRight, ClipboardCheck, FolderKanban, Leaf, ScanSearch } from 'lucide-vue-next'
import type { KpiCard } from '@/types'
import { formatNumber } from '@/utils/format'

const props = defineProps<{ kpi: KpiCard; clickable?: boolean }>()

const iconMap: Record<string, Component> = {
  FolderKanban,
  ClipboardCheck,
  ScanSearch,
  Leaf,
  Activity
}

const icon = computed(() => iconMap[props.kpi.icon] || Activity)
const trendUp = computed(() => props.kpi.trend >= 0)

// 兼容后端 / 旧演示数据仍返回浅色主题色值的情况
const LEGACY_TONE: Record<string, string> = {
  '#F5A524': '#F5A524',
  '#2563EB': '#38BDF8',
  '#34D399': '#34D399',
  '#FB7185': '#FB7185',
  '#A78BFA': '#A78BFA',
  '#0E7490': '#22D3EE'
}
const tone = computed(() => LEGACY_TONE[props.kpi.color] ?? props.kpi.color)
</script>

<template>
  <div class="kpi-card panel" :class="{ clickable }" @click="$emit('click')">
    <div class="kpi-icon" :style="{ color: tone, backgroundColor: tone + '1F' }">
      <component :is="icon" :size="18" />
    </div>
    <div class="kpi-main">
      <div class="kpi-label">{{ kpi.label }}</div>
      <div class="kpi-value">
        {{ formatNumber(kpi.value, 2) }}<span class="kpi-unit">{{ kpi.unit }}</span>
      </div>
      <div class="kpi-trend" :style="{ color: trendUp ? '#34D399' : '#FB7185' }">
        <component :is="trendUp ? ArrowUpRight : ArrowDownRight" :size="14" />
        {{ Math.abs(kpi.trend) }}% 环比
      </div>
    </div>
  </div>
</template>

<style scoped>
.kpi-card {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 16px;
}
.kpi-card.clickable {
  cursor: pointer;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.kpi-card.clickable:hover {
  border-color: rgba(34, 211, 238, 0.481);
  box-shadow: 0 0 22px rgba(34, 211, 238, 0.14);
}
.kpi-icon {
  width: 40px;
  height: 40px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}
.kpi-main {
  min-width: 0;
}
.kpi-label {
  color: var(--text-sub);
  font-size: 13px;
}
.kpi-value {
  margin-top: 6px;
  font-size: 24px;
  font-weight: 700;
  line-height: 1.2;
}
.kpi-unit {
  margin-left: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-sub);
}
.kpi-trend {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-top: 8px;
  font-size: 12px;
}
</style>
