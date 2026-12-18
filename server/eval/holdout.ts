/**
 * 留出集（holdout）：用来量真实泛化能力，**禁止拿它调参**。
 *
 * 为什么要单独一套：`golden.ts` 那 218 条是边调边扩标注的，指标已经接近 100%，
 * 那个数字衡量的是「在见过的题上表现如何」，不是「遇到新问题能不能答对」。
 * 任何检索系统只要在同一套题上反复调，都能刷到 99%。
 *
 * 这套题的规矩：
 * 1. 写题时不看当前检索结果，只按「现场的人会怎么问」写；
 * 2. expect 允许多个合格答案——同一件事有多条合格条目是正常的。
 *    旧库（LEG-*、FEA-*）里有些条目其实就是正确回答，必须算对，
 *    否则指标衡量的是「文案放在新卡还是旧卡」，不是检索能力；
 * 3. 跑出来的分数**只记录，不回改 expect**。要提升，只能改检索器或补别名。
 */

export interface HoldoutCase {
  q: string
  intent: string
  /** 合格的卡片 id（任一命中即算对） */
  expect: string[]
  tag: string
}

export const HOLDOUT: HoldoutCase[] = [
  // ── 病害识别 ──
  { q: "沥青路面上出现一片像蜘蛛网一样的裂纹", intent: "distress", expect: ["DMG-003", "FEA-001", "YUE-021"], tag: "病害" },
  { q: "水泥路两块板之间高低差了一截", intent: "distress", expect: ["DMG-014", "LEG-027"], tag: "病害" },
  { q: "路面上有条缝一直延伸到路基下面", intent: "distress", expect: ["DMG-017", "FEA-007"], tag: "病害" },
  { q: "车轮压过的地方凹下去两道沟", intent: "distress", expect: ["DMG-008", "FEA-002"], tag: "病害" },
  { q: "路面表层一块一块掉石子", intent: "distress", expect: ["DMG-006", "FEA-006", "YUE-036"], tag: "病害" },
  { q: "下雨之后路面鼓起一个包", intent: "distress", expect: ["DMG-009", "LEG-034"], tag: "病害" },
  { q: "桥面和引道接的地方有个台阶", intent: "distress", expect: ["DMG-035", "DMG-014", "YUE-015", "YUE-026"], tag: "病害" },
  { q: "隧道壁上往下掉混凝土块", intent: "distress", expect: ["LEG-362", "DMG-038"], tag: "病害" },

  // ── 养护工艺 ──
  { q: "路面轻微老化有什么便宜的保养办法", intent: "process", expect: ["PRC-008", "PRC-010"], tag: "工艺" },
  { q: "旧沥青路面能不能就地加热重新用", intent: "process", expect: ["PRC-014"], tag: "工艺" },
  { q: "水泥混凝土路面断板了怎么修", intent: "process", expect: ["PRC-026", "DMG-040"], tag: "工艺" },
  { q: "路面基层脱空了要注浆吗", intent: "process", expect: ["PRC-016"], tag: "工艺" },
  { q: "微表处和稀浆封层有什么不一样", intent: "process", expect: ["PRC-006", "PRC-007"], tag: "工艺" },
  { q: "沥青摊铺的时候温度要多高", intent: "process", expect: ["PRC-028", "LEG-378"], tag: "工艺" },
  { q: "碾压要压几遍才算够", intent: "process", expect: ["PRC-029", "LEG-378"], tag: "工艺" },

  // ── 材料 ──
  { q: "SBS 改性沥青比普通沥青强在哪", intent: "material", expect: ["MAT-004", "LEG-338"], tag: "材料" },
  { q: "乳化沥青是用来干什么的", intent: "material", expect: ["MAT-005"], tag: "材料" },
  { q: "油石比定高了会有什么后果", intent: "material", expect: ["MAT-009", "LEG-446"], tag: "材料" },
  { q: "矿粉在混合料里起什么作用", intent: "material", expect: ["MAT-008", "MAT-001", "LEG-445"], tag: "材料" },

  // ── 检测评定 ──
  { q: "弯沉值大说明什么问题", intent: "assess", expect: ["ASM-008"], tag: "评定" },
  { q: "钻芯取样能看出什么", intent: "assess", expect: ["ASM-009", "LEG-351"], tag: "评定" },
  { q: "探地雷达能测出路面下面的空洞吗", intent: "assess", expect: ["ASM-010"], tag: "评定" },
  { q: "构造深度和抗滑是什么关系", intent: "assess", expect: ["ASM-011"], tag: "评定" },
  { q: "PQI 是怎么算出来的", intent: "assess", expect: ["ASM-006"], tag: "评定" },

  // ── 碳核算 ──
  { q: "沥青混合料拌合阶段的碳排放怎么统计", intent: "carbon", expect: ["CAR-001", "CAR-002", "CAR-004"], tag: "碳" },
  { q: "运距变长碳排放会增加多少", intent: "carbon", expect: ["CAR-003"], tag: "碳" },
  { q: "厂拌热再生和就地热再生哪个更低碳", intent: "carbon", expect: ["CAR-008", "CAR-010", "PRC-013", "PRC-014"], tag: "碳" },
  { q: "碳核算的活动数据从哪里来", intent: "carbon", expect: ["CAR-005"], tag: "碳" },

  // ── 工程量 ──
  { q: "铣刨下来的旧料怎么计量", intent: "quantity", expect: ["QNT-007", "QNT-002"], tag: "工程量" },
  { q: "灌缝按延米还是按面积结算", intent: "quantity", expect: ["QNT-002", "QNT-005"], tag: "工程量" },
  { q: "养护定额在哪里查", intent: "quantity", expect: ["QNT-008"], tag: "工程量" },

  // ── 法规与责任 ──
  { q: "在公路上摆摊设点允许吗", intent: "regulation", expect: ["LEG-077", "LAW-001", "LAW-002"], tag: "法规" },
  { q: "超限运输要办什么手续", intent: "regulation", expect: ["LAW-003", "LAW-004"], tag: "法规" },
  { q: "道路缺陷导致车辆损坏能不能索赔", intent: "regulation", expect: ["LAW-006", "DMG-045"], tag: "责任" },

  // ── 平台操作 ──
  { q: "识别完的病害能不能手动改", intent: "platform", expect: ["PLT-012"], tag: "平台" },
  { q: "报告能不能导出成文件", intent: "platform", expect: ["PLT-006"], tag: "平台" },
  { q: "换了模型识别结果会不一样吗", intent: "platform", expect: ["PLT-010"], tag: "平台" },

  // ── 粤语（换说法，不复用 golden 的句子）──
  { q: "条路爆晒裂，点算好", intent: "distress", expect: ["YUE-002", "DMG-003", "FEA-001", "YUE-021"], tag: "粤语" },
  { q: "个氹好深，架车过会唔会烂", intent: "distress", expect: ["YUE-001", "DMG-005"], tag: "粤语" },
  { q: "落雨天条路好似镜咁滑", intent: "distress", expect: ["YUE-023", "SAF-003"], tag: "粤语" },
  { q: "啲沥青甩晒出嚟，成地石仔", intent: "distress", expect: ["YUE-036", "DMG-006", "FEA-006"], tag: "粤语" },

  // ── 江门本地（换说法，不复用 golden 的句子）──
  { q: "江门这边沥青料一吨咩价", intent: "quantity", expect: ["LOC-011"], tag: "江门价格" },
  { q: "水泥现在几多钱一吨", intent: "quantity", expect: ["LOC-013"], tag: "江门价格" },
  { q: "石仔一方要几钱", intent: "quantity", expect: ["LOC-014"], tag: "江门价格" },
  { q: "路面灌缝胶市场价多少", intent: "quantity", expect: ["LOC-015", "MAT-006"], tag: "江门价格" },
  { q: "养护工程预算怎么编", intent: "quantity", expect: ["LOC-017", "LEG-014"], tag: "江门价格" },
  { q: "蓬江区哪条路坏了打哪个电话", intent: "regulation", expect: ["LOC-001"], tag: "江门管养" },
  { q: "城市道路和国道养护是同一个单位吗", intent: "regulation", expect: ["LOC-003"], tag: "江门管养" },
  { q: "南风天潮得很，能不能铺沥青", intent: "process", expect: ["LOC-009"], tag: "江门气候" },
  { q: "广东夏天路面被压出深沟", intent: "distress", expect: ["LOC-010", "DMG-008"], tag: "江门气候" },
  { q: "江门冬天会不会把路面冻坏", intent: "distress", expect: ["LEG-390", "DMG-015"], tag: "江门气候" },
  { q: "海边那段路系唔系特别容易烂", intent: "distress", expect: ["LOC-022"], tag: "江门气候" },
  { q: "旧沥青料能不能重新用", intent: "process", expect: ["PRC-013", "LOC-021"], tag: "江门低碳" },
  { q: "江门有没有能测弯沉的地方", intent: "assess", expect: ["LOC-025"], tag: "江门管养" },
  { q: "沥青路面和水泥路面点样补差唔多", intent: "process", expect: ["LOC-031"], tag: "江门规范" },
  { q: "台风过后路面要查边啲地方", intent: "distress", expect: ["LOC-007", "LEG-122"], tag: "江门气候" },

  // ── 应当拒答 ──
  { q: "帮我订一张去北京的机票", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "今天股市涨了吗", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "给我讲个笑话", intent: "out_of_domain", expect: [], tag: "拒答" },
]
