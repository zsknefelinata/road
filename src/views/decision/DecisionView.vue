<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { EChartsOption } from 'echarts'
import {
  BadgeCheck,
  Calculator,
  CheckCircle2,
  Clock3,
  FlaskConical,
  Leaf,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Truck
} from 'lucide-vue-next'
import { ElMessage } from 'element-plus'
import { decisionApi } from '@/api'
import type { DecisionData, SchemeItem } from '@/types'
import { CHART_PALETTE } from '@/constants/business'
import { useAppStore } from '@/stores/app'
import { recalcWithEngine, recommendByEngine, evaluateScheme, attributionOf, engineMeta } from '@/engine'
import BaseChart from '@/components/charts/BaseChart.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PageHeader from '@/components/common/PageHeader.vue'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const loading = ref(true)
const saving = ref(false)
const data = ref<DecisionData | null>(null)
const calculatedAt = ref('')
const edited = ref(false)

const taskId = computed(() => String(route.params.taskId || 'RD-20260902-003'))

const formatMoney = (value: number) => `¥${value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`

/* 全部碳排结论改由 LCA 引擎重算（Leontief 逆矩阵 + GWP100 + 蒙特卡洛），
   不再在页面硬编码排放系数；因子库与版本可溯源。 */
const recalcSchemes = () => {
  if (!data.value) return
  data.value = recalcWithEngine(data.value)
  calculatedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  edited.value = true
}

/* data 初始为 null（接口未返回），先做空值守卫再交给引擎 */
const recommendedScheme = computed(() => (data.value ? recommendByEngine(data.value) : null))

const recommendationText = computed(() => {
  const recommended = recommendedScheme.value
  const repair = data.value?.schemes.find((item) => item.type === 'repair')
  if (!recommended || !repair || !data.value) return ''
  const reduction = Math.round((1 - recommended.totalCo2e / repair.totalCo2e) * 100)
  const perYear = recommended.serviceYears > 0 ? Math.round(recommended.totalCo2e / recommended.serviceYears) : 0
  const ev = evaluateScheme(recommended, data.value.params.area)
  const iv = ev.interval
  return `推荐 ${recommended.name}：周期累计碳排 ${recommended.totalCo2e.toLocaleString()} kg CO2e，较传统热补低 ${reduction}%；按 ${recommended.serviceYears} 年服务期折算，年均碳排约 ${perYear.toLocaleString()} kg CO2e。蒙特卡洛 ${iv.n.toLocaleString()} 次抽样，年均碳强度 95% 区间 ${iv.p5.toFixed(2)}–${iv.p95.toFixed(2)} ${iv.unit}（CV ${(iv.cv * 100).toFixed(1)}%）。`
})

/* 因子来源标签改为引擎元数据（真实出处，非硬编码倍率） */
const sourceTags = [
  { name: '核算内核', value: engineMeta.method, unit: '', source: 'engine.ts' },
  { name: '因子版本', value: engineMeta.version, unit: '', source: '可溯源' },
  { name: '抽样次数', value: engineMeta.samples, unit: '次', source: `seed ${engineMeta.seed}` }
]

/* 主贡献归属表：回答「这个数字该找谁核对」 */
const attributionRows = computed(() => {
  const scheme = recommendedScheme.value
  if (!scheme) return []
  return attributionOf(scheme).map((row) => ({
    ...row,
    sharePct: (row.share * 100).toFixed(1)
  }))
})

const costCarbonOption = computed<EChartsOption>(() => {
  const list = data.value?.schemes || []
  return {
    color: CHART_PALETTE.slice(0, 3),
    grid: { left: 12, right: 24, top: 30, bottom: 8, containLabel: true },
    tooltip: { trigger: 'item', formatter: (params: unknown) => {
      const item = params as { data: { name: string; value: number[]; itemStyle?: { color?: string } } }
      return `${item.data.name}<br/>成本：${formatMoney(item.data.value[0])}<br/>碳排：${item.data.value[1].toLocaleString()} kg CO2e`
    } },
    xAxis: { type: 'value', name: '成本 (元)', nameTextStyle: { fontSize: 11 }, splitLine: { lineStyle: { color: '#152C46' } } },
    yAxis: { type: 'value', name: '碳排 (kg CO2e)', nameTextStyle: { fontSize: 11 }, splitLine: { lineStyle: { color: '#152C46' } } },
    series: [{
      name: '方案',
      type: 'scatter',
      symbolSize: 30,
      label: { show: true, position: 'top', formatter: '{b}', fontSize: 11 },
      data: list.map((item, i) => ({
        name: item.name,
        value: [item.cost, item.totalCo2e],
        itemStyle: { color: CHART_PALETTE[i % CHART_PALETTE.length] }
      })),
      itemStyle: { color: CHART_PALETTE[0] }
    }]
  }
})

const stackedOption = computed<EChartsOption>(() => {
  const list = data.value?.schemes || []
  return {
    color: CHART_PALETTE.slice(0, 4),
    grid: { left: 12, right: 14, top: 38, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8, textStyle: { fontSize: 11 } },
    xAxis: { type: 'category', data: list.map((item) => item.name), axisLabel: { fontSize: 11 } },
    yAxis: { type: 'value', name: 'kg CO2e', nameTextStyle: { fontSize: 11 }, splitLine: { lineStyle: { color: '#152C46' } } },
    series: [
      { name: '材料', type: 'bar', stack: 'carbon', barWidth: 26, data: list.map((item) => item.carbon.material) },
      { name: '运输', type: 'bar', stack: 'carbon', data: list.map((item) => item.carbon.transport) },
      { name: '施工', type: 'bar', stack: 'carbon', data: list.map((item) => item.carbon.machinery) },
      { name: '其他', type: 'bar', stack: 'carbon', data: list.map((item) => item.carbon.other) }
    ]
  }
})

const saveDecision = async () => {
  if (!data.value) return
  saving.value = true
  try {
    const response = await decisionApi.save(taskId.value, data.value.schemes)
    ElMessage.success(response.message || '方案已保存')
    appStore.addAuditLog('低碳决策', '保存方案', taskId.value, `保存 ${data.value.schemes.length} 个方案，含参数版本 ${calculatedAt.value || '初始'}`)
    edited.value = false
  } finally {
    saving.value = false
  }
}

const goReport = () => {
  void saveDecision().then(() => {
    router.push({ path: '/reports', query: { taskId: taskId.value, generate: '1' } })
  })
}

onMounted(async () => {
  try {
    data.value = await decisionApi.data(taskId.value)
    calculatedAt.value = '初始参数（Mock 库）'
    recalcSchemes()
    calculatedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="page">
    <PageHeader title="低碳决策" subtitle="所有减排结论由本页参数实时重算，保存方案时记录参数来源与计算时间">
      <template #actions>
        <span class="calced-at"><Clock3 :size="14" /> 计算时间 {{ calculatedAt }}</span>
        <el-button @click="recalcSchemes"><RefreshCw :size="15" /> 重算方案</el-button>
      </template>
    </PageHeader>

    <el-skeleton v-if="loading" :rows="6" animated />

    <template v-else-if="data">
      <section class="panel">
        <div class="panel-header">
          参数配置
          <span class="panel-extra">材料 / 运输 / 机械参数按任务实际情况修改后点击重算</span>
        </div>
        <div class="panel-body params-grid">
          <div class="param-item">
            <label>病害规模（㎡）</label>
            <el-input-number v-model="data.params.area" :min="1" :step="1" style="width: 150px" @change="recalcSchemes" />
          </div>
          <div class="param-item">
            <label>服务期（年）</label>
            <el-input-number v-model="data.params.serviceYears" :min="1" :max="20" :step="1" style="width: 150px" @change="recalcSchemes" />
          </div>
          <div class="param-item">
            <label>运输距离（km）</label>
            <el-input-number v-model="data.params.transportDistance" :min="0" :step="1" style="width: 150px" @change="recalcSchemes" />
          </div>
          <div class="param-item">
            <label>材料用量（t）</label>
            <el-input-number v-model="data.params.materialUsage" :min="0" :step="0.1" style="width: 150px" @change="recalcSchemes" />
          </div>
          <div class="param-item">
            <label>机械台班（h）</label>
            <el-input-number v-model="data.params.machineryHours" :min="0" :step="0.5" style="width: 150px" @change="recalcSchemes" />
          </div>
          <div class="param-item">
            <label>燃油消耗（kg）</label>
            <el-input-number v-model="data.params.fuelConsumption" :min="0" :step="1" style="width: 150px" @change="recalcSchemes" />
          </div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          方案对比
          <span class="panel-extra">推荐标记随重算结果变化</span>
        </div>
        <el-table :data="data.schemes" style="width: 100%">
          <el-table-column label="方案" min-width="150">
            <template #default="{ row }">
              <div class="scheme-name">
                <FlaskConical v-if="row.type === 'custom'" :size="15" color="#22D3EE" />
                <Truck v-else-if="row.type === 'repair'" :size="15" color="#F5A524" />
                <Leaf v-else :size="15" color="#34D399" />
                <span>{{ row.name }}</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="成本" width="110" align="right">
            <template #default="{ row }">{{ formatMoney(row.cost) }}</template>
          </el-table-column>
          <el-table-column label="材料碳排 (kg)" width="120" align="right">
            <template #default="{ row }">{{ row.carbon.material.toLocaleString() }}</template>
          </el-table-column>
          <el-table-column label="运输碳排 (kg)" width="120" align="right">
            <template #default="{ row }">{{ row.carbon.transport.toLocaleString() }}</template>
          </el-table-column>
          <el-table-column label="施工碳排 (kg)" width="120" align="right">
            <template #default="{ row }">{{ row.carbon.machinery.toLocaleString() }}</template>
          </el-table-column>
          <el-table-column label="周期累计碳排 (kg)" width="140" align="right">
            <template #default="{ row }">
              <strong class="carbon-total">{{ row.totalCo2e.toLocaleString() }}</strong>
            </template>
          </el-table-column>
          <el-table-column label="服务期" width="90" align="center">
            <template #default="{ row }">{{ row.serviceYears }} 年</template>
          </el-table-column>
          <el-table-column label="推荐" width="80" align="center">
            <template #default="{ row }">
              <CheckCircle2 v-if="recommendedScheme?.id === row.id" :size="17" color="#34D399" />
              <span v-else class="dash">—</span>
            </template>
          </el-table-column>
        </el-table>
      </section>

      <div class="decision-charts">
        <section class="panel">
          <div class="panel-header">分项碳排构成<span class="panel-extra">kg CO2e</span></div>
          <div class="panel-body">
            <BaseChart :option="stackedOption" :height="270" />
          </div>
        </section>
        <section class="panel">
          <div class="panel-header">成本-碳排分布<span class="panel-extra">低成本低碳方案优先</span></div>
          <div class="panel-body">
            <BaseChart :option="costCarbonOption" :height="270" />
          </div>
        </section>
      </div>

      <section class="panel recommendation">
        <div class="recommend-icon"><Sparkles :size="18" /></div>
        <div class="recommend-main">
          <div class="recommend-title">推荐理由</div>
          <div class="recommend-text">{{ recommendationText }}</div>
        </div>
        <div class="recommend-tags">
          <span v-for="tag in sourceTags" :key="tag.name" class="factor-chip">
            <BadgeCheck :size="13" /> {{ tag.name }} {{ tag.value }} {{ tag.unit }} · {{ tag.source }}
          </span>
        </div>
      </section>

      <div class="decision-actions">
        <el-button @click="recalcSchemes"><SlidersHorizontal :size="15" /> 调整后重算</el-button>
        <el-button :loading="saving" @click="saveDecision"><Save :size="15" /> 保存方案</el-button>
        <el-button type="primary" @click="goReport"><Calculator :size="15" /> 生成养护报告</el-button>
      </div>
    </template>

    <EmptyState v-else icon="list" title="暂无决策数据" description="请先完成量化评估后再进入低碳决策。">
      <el-button type="primary" @click="router.push(`/measure/${taskId}`)">前往量化评估</el-button>
    </EmptyState>
  </div>
</template>

<style scoped>
.calced-at {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-sub);
  font-size: 12px;
}

.params-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 14px;
}

.param-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.param-item label {
  color: var(--text-main);
  font-size: 13px;
  font-weight: 500;
}

.scheme-name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}

.carbon-total {
  color: #22D3EE;
}

.dash {
  color: #A9C4DC;
}

.decision-charts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.decision-charts .panel-body {
  padding: 12px 8px 6px;
}

.recommendation {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 16px;
  border: 1px solid rgba(52, 211, 153, 0.32);
  background: rgba(52, 211, 153, 0.07);
}

.recommend-icon {
  width: 36px;
  height: 36px;
  flex: 0 0 auto;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #34D399;
  color: #fff;
}

.recommend-main {
  flex: 1;
  min-width: 0;
}

.recommend-title {
  font-weight: 700;
  margin-bottom: 5px;
}

.recommend-text {
  color: var(--text-main);
  line-height: 1.6;
  font-size: 13px;
}

.recommend-tags {
  max-width: 380px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}

.factor-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #6EE7B7;
  background: var(--panel);
  border: 1px solid rgba(52, 211, 153, 0.32);
  padding: 3px 8px;
  border-radius: 11px;
}

.decision-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 1100px) {
  .params-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 900px) {
  .decision-charts {
    grid-template-columns: 1fr;
  }

  .params-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .recommendation {
    flex-direction: column;
  }

  .recommend-tags {
    justify-content: flex-start;
    max-width: none;
  }
}
</style>
