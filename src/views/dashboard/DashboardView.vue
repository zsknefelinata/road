<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { EChartsOption } from 'echarts'
import { ArrowRight, FileDown, FolderPlus, ScanSearch, SlidersHorizontal } from 'lucide-vue-next'
import { dashboardApi } from '@/api'
import type { DashboardCharts, KpiCard as KpiCardType, TaskItem, TaskStatus } from '@/types'
import { CHART_PALETTE, TASK_STATUS_META } from '@/constants/business'
import BaseChart from '@/components/charts/BaseChart.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import KpiCard from '@/components/common/KpiCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import RiskBanner from '@/components/common/RiskBanner.vue'
import StatusTag from '@/components/common/StatusTag.vue'

const router = useRouter()
// 链路环节为系统固有能力，不随演示数据编造数值
const chain = ['影像上传', '智能识别', '量化评估', '低碳决策', '报告输出']
const loading = ref(true)
const kpis = ref<KpiCardType[]>([])
const charts = ref<DashboardCharts | null>(null)
const tasks = ref<TaskItem[]>([])

const chartCommon = {
  textStyle: { fontFamily: 'inherit', color: '#8FA9C4' },
  color: CHART_PALETTE
}

const diseaseOption = computed<EChartsOption>(() => {
  const items = charts.value?.diseaseDist || []
  return {
    ...chartCommon,
    tooltip: { trigger: 'item', formatter: '{b}<br/>{c} 处（{d}%）' },
    legend: { bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { fontSize: 12 } },
    series: [
      {
        type: 'pie',
        radius: ['46%', '70%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        label: { show: false },
        emphasis: { label: { show: true, formatter: '{b}\n{c} 处', fontSize: 13 } },
        data: items.map((item) => ({ name: item.name, value: item.count }))
      }
    ]
  }
})

const routeOption = computed<EChartsOption>(() => {
  const items = [...(charts.value?.routeDist || [])].reverse()
  return {
    ...chartCommon,
    grid: { left: 14, right: 24, top: 12, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (params: unknown) => {
      const list = params as { name: string; value: number; seriesName: string }[]
      if (!list.length) return ''
      const row = items.find((item) => item.road === list[0].name)
      return `${list[0].name}<br/>病害 ${row?.count ?? 0} 处<br/>已完成 ${row?.completed ?? 0} 处`
    } },
    xAxis: { type: 'value', splitLine: { lineStyle: { color: '#152C46' } }, axisLabel: { fontSize: 11 } },
    yAxis: {
      type: 'category',
      data: items.map((item) => item.road),
      axisLabel: { fontSize: 11, width: 118, overflow: 'truncate' },
      axisTick: { show: false },
      axisLine: { show: false }
    },
    series: [
      {
        name: '病害数',
        type: 'bar',
        barWidth: 12,
        itemStyle: { borderRadius: [0, 6, 6, 0], color: '#7BA7DE' },
        data: items.map((item) => item.count)
      }
    ]
  }
})

const trendOption = computed<EChartsOption>(() => {
  const items = charts.value?.trend || []
  return {
    ...chartCommon,
    grid: { left: 12, right: 16, top: 34, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis' },
    legend: { top: 0, right: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { fontSize: 12 } },
    xAxis: { type: 'category', boundaryGap: false, data: items.map((item) => item.date), axisLabel: { fontSize: 11 } },
    yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: '#152C46' } } },
    series: [
      {
        name: '识别病害',
        type: 'line',
        smooth: true,
        symbolSize: 5,
        itemStyle: { color: '#C9A46B' },
        areaStyle: { color: 'rgba(123, 167, 222, 0.101)' },
        data: items.map((item) => item.count)
      },
      {
        name: '复核通过',
        type: 'line',
        smooth: true,
        symbolSize: 5,
        itemStyle: { color: '#63B89B' },
        data: items.map((item) => item.reviewed)
      }
    ]
  }
})

const risks = computed(() => {
  const result: { level: 'warning' | 'danger' | 'info'; text: string }[] = []
  const reviewing = tasks.value.filter((task) => task.status === 'reviewing').length
  const failed = tasks.value.filter((task) => task.status === 'failed').length
  if (reviewing) result.push({ level: 'warning', text: `${reviewing} 个任务存在 AI 结果待人工复核，建议优先处理 江门大道 蓬江段专项巡检。` })
  if (failed) result.push({ level: 'danger', text: `${failed} 个任务识别异常：X545 赤坎镇雨后巡检存在 3 张图片格式错误，请核查后重新上传。` })
  result.push({ level: 'info', text: '部分影像无标定记录，量化结果仅输出像素量与相对等级，不可用于实物量结算。' })
  return result
})

const taskStatusMeta = (status: TaskStatus) => TASK_STATUS_META[status]
const openTask = (task: TaskItem) => {
  if (task.status === 'reviewing' || task.status === 'failed') {
    router.push(`/recognition?taskId=${task.id}`)
  } else {
    router.push(`/tasks?taskId=${task.id}`)
  }
}

onMounted(async () => {
  try {
    const [kpiData, chartData, taskData] = await Promise.all([
      dashboardApi.getKpi(),
      dashboardApi.getCharts(30),
      dashboardApi.getRecentTasks()
    ])
    kpis.value = kpiData
    charts.value = chartData
    tasks.value = taskData
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="page dashboard-page">
    <PageHeader title="首页工作台" subtitle="今日待办、待复核结果与低碳效益总览">
      <template #actions>
        <el-button @click="router.push('/tasks?new=1')">
          <FolderPlus :size="15" /> 新建任务
        </el-button>
        <el-button type="primary" @click="router.push('/recognition')">
          <ScanSearch :size="15" /> 批量识别
        </el-button>
        <el-button @click="router.push('/reports')">
          <FileDown :size="15" /> 生成报告
        </el-button>
        <el-button @click="router.push('/settings')">
          <SlidersHorizontal :size="15" /> 参数库
        </el-button>
      </template>
    </PageHeader>

    <el-skeleton v-if="loading" :rows="5" animated class="dashboard-skeleton" />

    <template v-else>
      <section class="panel hud-hero">
        <div class="hud-hero__info">
          <span class="hud-label">SYSTEM STATUS / INSPECTION CHAIN</span>
          <div class="hud-hero__title">
            路面病害智能检测与低碳养护全链路
            <span class="hud-chip"><span class="hud-dot" /> 链路运行中</span>
          </div>
          <div class="hud-hero__desc">从影像采集到报告归档的 5 个环节已贯通，各页面数据均可回查到原始任务与参数版本。</div>
          <div class="hud-hero__steps">
            <span v-for="(step, index) in chain" :key="step" class="hud-step">
              <span class="hud-dot" /> {{ String(index + 1).padStart(2, '0') }} {{ step }}
            </span>
          </div>
        </div>
        <div class="hud-orbit" aria-hidden="true">
          <span class="orbit orbit-1" />
          <span class="orbit orbit-2" />
          <span class="orbit orbit-3" />
          <span class="orbit-tick" />
          <span class="orbit-core"><strong>05</strong><span>STAGES</span></span>
        </div>
      </section>

      <div class="kpi-grid">
        <KpiCard
          v-for="kpi in kpis"
          :key="kpi.key"
          :kpi="kpi"
          clickable
          @click="kpi.key === 'review' ? router.push('/tasks?status=reviewing') : router.push('/tasks')"
        />
      </div>

      <div class="quick-row">
        <button class="quick-entry orange" @click="router.push('/tasks?new=1')">
          <FolderPlus :size="18" /><span>新建任务</span>
        </button>
        <button class="quick-entry blue" @click="router.push('/recognition')">
          <ScanSearch :size="18" /><span>批量识别</span>
        </button>
        <button class="quick-entry green" @click="router.push('/reports')">
          <FileDown :size="18" /><span>生成报告</span>
        </button>
        <button class="quick-entry slate" @click="router.push('/settings')">
          <SlidersHorizontal :size="18" /><span>参数库</span>
        </button>
      </div>

      <RiskBanner :risks="risks" />

      <div class="chart-grid dashboard-charts">
        <section class="panel chart-panel">
          <div class="panel-header">病害类型分布<span class="panel-extra">本月</span></div>
          <div class="panel-body chart-body">
            <BaseChart :option="diseaseOption" :height="256" />
          </div>
        </section>
        <section class="panel chart-panel">
          <div class="panel-header">路段分布<span class="panel-extra">病害点数</span></div>
          <div class="panel-body chart-body">
            <BaseChart :option="routeOption" :height="256" />
          </div>
        </section>
        <section class="panel chart-panel">
          <div class="panel-header">月度趋势<span class="panel-extra">最近 30 天</span></div>
          <div class="panel-body chart-body">
            <BaseChart :option="trendOption" :height="256" />
          </div>
        </section>
      </div>

      <section class="panel recent-panel">
        <div class="panel-header">
          最近任务
          <el-button text type="primary" class="link-more" @click="router.push('/tasks')">
            查看全部 <ArrowRight :size="14" />
          </el-button>
        </div>
        <el-table v-if="tasks.length" :data="tasks" style="width: 100%">
          <el-table-column prop="id" label="任务号" min-width="150" fixed="left" />
          <el-table-column prop="road" label="路段" min-width="180" show-overflow-tooltip />
          <el-table-column prop="diseaseCount" label="病害数" width="84" align="right">
            <template #default="{ row }">{{ row.diseaseCount }} 处</template>
          </el-table-column>
          <el-table-column label="识别状态" width="104">
            <template #default="{ row }">
              <StatusTag :status="row.status" :label="taskStatusMeta(row.status).label" :color="taskStatusMeta(row.status).color" />
            </template>
          </el-table-column>
          <el-table-column prop="updatedAt" label="更新时间" width="150" />
          <el-table-column label="操作" width="92" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" @click="openTask(row)">打开</el-button>
            </template>
          </el-table-column>
        </el-table>
        <EmptyState v-else icon="list" title="暂无任务数据" description="新建巡检任务后，识别与养护闭环将在这里汇总。">
          <el-button type="primary" @click="router.push('/tasks?new=1')">新建任务</el-button>
        </EmptyState>
      </section>
    </template>
  </div>
</template>

<style scoped>
.hud-hero {
  display: flex;
  align-items: center;
  gap: 28px;
  padding: 20px 26px;
  min-height: 168px;
  background:
    radial-gradient(ellipse 55% 130% at 88% 50%, rgba(34, 211, 238, 0.11), transparent 70%),
    linear-gradient(158deg, rgba(16, 36, 60, 0.94), rgba(9, 20, 36, 0.96));
}

.hud-hero__info {
  flex: 1;
  min-width: 0;
}

.hud-hero__title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin: 9px 0 8px;
  font-size: 19px;
  font-weight: 600;
  letter-spacing: 0.5px;
  color: var(--text-main);
  text-shadow: 0 0 20px rgba(34, 211, 238, 0.219);
}

.hud-hero__title .hud-chip {
  font-size: 11px;
  letter-spacing: 0.3px;
  color: #9FE9F5;
}

.hud-hero__desc {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-sub);
  max-width: 620px;
}

.hud-hero__steps {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}

.hud-step {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 26px;
  padding: 0 11px;
  border: 1px solid rgba(56, 189, 248, 0.2);
  border-radius: 13px;
  background: rgba(16, 36, 59, 0.6);
  font-size: 11px;
  color: var(--text-sub);
  font-variant-numeric: tabular-nums;
}

.hud-step .hud-dot {
  width: 5px;
  height: 5px;
  background: #22D3EE;
  box-shadow: 0 0 8px #22D3EE;
}

.dashboard-skeleton {
  padding: 4px;
}

.quick-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.quick-entry {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 42px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--text-main);
  cursor: pointer;
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

.quick-entry:hover {
  border-color: rgba(34, 211, 238, 0.5);
  box-shadow: 0 0 18px rgba(34, 211, 238, 0.119);
}

.quick-entry.orange svg { color: #F5A524; }
.quick-entry.blue svg { color: #38BDF8; }
.quick-entry.green svg { color: #34D399; }
.quick-entry.slate svg { color: #22D3EE; }

.chart-panel {
  min-width: 0;
}

.chart-body {
  padding: 12px 8px 8px;
}

.recent-panel .link-more {
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

@media (max-width: 900px) {
  .quick-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 768px) {
  .hud-hero { padding: 16px; gap: 12px; }
  .hud-hero__title { font-size: 16px; }
  .hud-orbit { width: 104px; height: 104px; flex-basis: 104px; }
  .hud-orbit .orbit-2 { inset: 11px; }
  .hud-orbit .orbit-3 { inset: 22px; }
  .hud-orbit .orbit-core { width: 54px; height: 54px; }
  .hud-orbit .orbit-core strong { font-size: 14px; }
}

@media (max-width: 560px) {
  .hud-orbit { display: none; }
}
</style>
