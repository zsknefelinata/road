/**
 * 金标集：人工标注的「问题 → 合格答案」对照表。
 *
 * 与 `tests/kb-retrieval.test.ts` 的分工：
 * - 单测守**行为**（不崩、不越界、闸门生效），数量少、断言硬。
 * - 金标集量**效果**（召回率、首位命中率、拒答准确率），数量多、看趋势。
 *
 * 标注原则：
 * 1. 问题按**现场真人会怎么说**写，不照抄卡片标题（照抄等于自己考自己）。
 * 2. `expect` 给一组合格答案，命中任一即可——同一件事有多条合格条目是正常的，
 *    强行只认一条会让指标反映“文案措辞”而不是“检索能力”。
 * 3. 每条都标 `intent`，意图错了即使检索对了也算失败（分流错了，下游全错）。
 * 4. 专门留一组 `oov`（知识库确实没有的），用来量“不乱答”的能力。
 */

export interface GoldenCase {
  q: string
  intent: string
  /** 合格答案的卡片 id；空数组表示应当拒答或明确说不知道 */
  expect: string[]
  /** 分类标签，便于定位弱项 */
  tag: string
}

export const GOLDEN: GoldenCase[] = [
  // ── 病害识别：类型判断 ──────────────────────────────
  { q: "路面裂成一块一块的像乌龟壳", intent: "distress", expect: ["DMG-003", "FEA-001"], tag: "病害" },
  { q: "路面上有很多细细的裂缝连成网", intent: "distress", expect: ["DMG-003"], tag: "病害" },
  { q: "有一条很长的裂缝顺着车道方向", intent: "distress", expect: ["DMG-002", "DMG-001", "FEA-007"], tag: "病害" },
  { q: "裂缝横着穿过整条路", intent: "distress", expect: ["DMG-001", "DMG-002"], tag: "病害" },
  { q: "路面掉了一块，露出下面的基层", intent: "distress", expect: ["DMG-005"], tag: "病害" },
  { q: "坑越来越大，边上还在掉渣", intent: "distress", expect: ["DMG-005", "DMG-031"], tag: "病害" },
  { q: "路面表面一层一层的掉", intent: "distress", expect: ["DMG-006", "FEA-006"], tag: "病害" },
  { q: "车压过的地方陷下去两条沟", intent: "distress", expect: ["DMG-008"], tag: "病害" },
  { q: "整块路面往下沉了", intent: "distress", expect: ["DMG-007", "FEA-005"], tag: "病害" },
  { q: "路面鼓起来一道一道的", intent: "distress", expect: ["DMG-009", "LEG-034"], tag: "病害" },
  { q: "路面看着油光发亮，踩上去发软", intent: "distress", expect: ["DMG-010", "LEG-259"], tag: "病害" },
  { q: "补过的地方又坏了", intent: "distress", expect: ["DMG-011", "YUE-016", "LEG-319"], tag: "病害" },
  { q: "裂缝里往外冒泥浆", intent: "distress", expect: ["DMG-012"], tag: "病害" },
  { q: "水泥板下面空了，敲着响", intent: "distress", expect: ["DMG-013", "LEG-045"], tag: "病害" },
  { q: "两块水泥板高低不平", intent: "distress", expect: ["DMG-014", "DMG-040", "LEG-027"], tag: "病害" },
  { q: "春天化冻以后路面翻浆", intent: "distress", expect: ["DMG-015", "DMG-016", "LEG-260"], tag: "病害" },
  { q: "冬天冻了以后路面起皮", intent: "distress", expect: ["DMG-016", "LEG-043"], tag: "病害" },
  { q: "旧裂缝上面又裂了新的", intent: "distress", expect: ["DMG-017"], tag: "病害" },
  { q: "夏天太热路面自己裂了", intent: "distress", expect: ["DMG-018", "LEG-389"], tag: "病害" },
  { q: "路面用久了到处都是裂缝", intent: "distress", expect: ["DMG-019", "DMG-021"], tag: "病害" },
  { q: "一下雨水就把路面泡坏了", intent: "distress", expect: ["DMG-020", "DMG-025", "LEG-119"], tag: "病害" },
  { q: "沥青路面变脆了，表面发干", intent: "distress", expect: ["DMG-021"], tag: "病害" },
  { q: "大货车太多把路压坏了", intent: "distress", expect: ["DMG-022"], tag: "病害" },
  { q: "半刚性基层为什么容易裂", intent: "distress", expect: ["DMG-023", "MAT-012"], tag: "病害" },
  { q: "刚修好没多久就坏了", intent: "distress", expect: ["DMG-024", "DMG-011", "LEG-047"], tag: "病害" },
  { q: "井盖边上塌了一个圈", intent: "distress", expect: ["DMG-034", "LEG-037"], tag: "病害" },
  { q: "上桥的时候车一跳一跳", intent: "distress", expect: ["DMG-035", "YUE-015"], tag: "病害" },
  { q: "桥面上的沥青坏了", intent: "distress", expect: ["DMG-036", "LEG-358"], tag: "病害" },
  { q: "路口和公交站台附近坏得特别快", intent: "distress", expect: ["DMG-037", "LEG-197"], tag: "病害" },
  { q: "隧道里的路面老是坏的快", intent: "distress", expect: ["DMG-038"], tag: "病害" },
  { q: "路边缘被车压得掉块", intent: "distress", expect: ["DMG-039"], tag: "病害" },

  // ── 病害识别：判断与处置优先级 ──────────────────────
  { q: "怎么分辨是哪种裂缝", intent: "distress", expect: ["DMG-026"], tag: "判断" },
  { q: "怎么判断病害严不严重", intent: "distress", expect: ["DMG-027", "LEG-007"], tag: "判断" },
  { q: "什么情况必须马上处理", intent: "distress", expect: ["DMG-028"], tag: "判断" },
  { q: "哪些病害可以先不管", intent: "distress", expect: ["DMG-029"], tag: "判断" },
  { q: "裂缝不修会怎么样", intent: "distress", expect: ["DMG-030"], tag: "判断" },
  { q: "坑槽不管会越来越大吗", intent: "distress", expect: ["DMG-031", "DMG-005"], tag: "判断" },
  { q: "龟裂放任不管会怎样", intent: "distress", expect: ["DMG-032", "DMG-003"], tag: "判断" },
  { q: "车辙越来越深有什么后果", intent: "distress", expect: ["DMG-033"], tag: "判断" },
  { q: "病害记录要写什么", intent: "distress", expect: ["DMG-041"], tag: "记录" },
  { q: "现场拍照有什么讲究", intent: "distress", expect: ["DMG-042", "YUE-009", "LEG-018", "LEG-160"], tag: "记录" },
  { q: "怎么估算病害有多少平方", intent: "distress", expect: ["DMG-043", "QNT-002"], tag: "记录" },
  { q: "一条路病害突然变多是什么原因", intent: "distress", expect: ["DMG-044"], tag: "诊断" },
  { q: "路不好导致出事故谁负责", intent: "distress", expect: ["DMG-045", "LAW-006"], tag: "责任" },

  // ── 养护工艺 ──────────────────────────────────────
  { q: "裂缝用什么灌", intent: "process", expect: ["PRC-001", "PRC-002"], tag: "工艺" },
  { q: "缝比较宽要不要开槽", intent: "process", expect: ["PRC-002"], tag: "工艺" },
  { q: "热补和冷补哪个好", intent: "process", expect: ["PRC-003", "PRC-004"], tag: "工艺" },
  { q: "应急补坑用什么", intent: "process", expect: ["PRC-004", "PRC-018"], tag: "工艺" },
  { q: "坑槽标准修法是什么", intent: "process", expect: ["PRC-018", "PRC-005"], tag: "工艺" },
  { q: "微表处是什么工艺", intent: "process", expect: ["PRC-006"], tag: "工艺" },
  { q: "稀浆封层适合什么路", intent: "process", expect: ["PRC-007"], tag: "工艺" },
  { q: "雾封层是干什么的", intent: "process", expect: ["PRC-008"], tag: "工艺" },
  { q: "碎石封层怎么施工", intent: "process", expect: ["PRC-009"], tag: "工艺" },
  { q: "超薄罩面能管多久", intent: "process", expect: ["PRC-010"], tag: "工艺" },
  { q: "加铺一层沥青怎么做", intent: "process", expect: ["PRC-011"], tag: "工艺" },
  { q: "铣刨重铺的工序", intent: "process", expect: ["PRC-012"], tag: "工艺" },
  { q: "旧料能不能重新用", intent: "process", expect: ["PRC-013", "PRC-015", "CAR-008", "LEG-329"], tag: "工艺" },
  { q: "现场加热再生怎么做", intent: "process", expect: ["PRC-014"], tag: "工艺" },
  { q: "冷再生适用什么情况", intent: "process", expect: ["PRC-015"], tag: "工艺" },
  { q: "基层空了怎么处理", intent: "process", expect: ["PRC-016", "DMG-013"], tag: "工艺" },
  { q: "车辙怎么修", intent: "process", expect: ["PRC-019", "LEG-011"], tag: "工艺" },
  { q: "路面下沉了怎么处理", intent: "process", expect: ["PRC-020"], tag: "工艺" },
  { q: "泛油了怎么办", intent: "process", expect: ["PRC-021"], tag: "工艺" },
  { q: "水泥路面加铺沥青要注意什么", intent: "process", expect: ["PRC-025"], tag: "工艺" },
  { q: "水泥板断了要换板吗", intent: "process", expect: ["PRC-026", "LEG-315"], tag: "工艺" },
  { q: "路面太滑了怎么恢复抗滑", intent: "process", expect: ["PRC-027"], tag: "工艺" },

  // ── 施工控制 ──────────────────────────────────────
  { q: "沥青摊铺温度要控制多少", intent: "process", expect: ["PRC-028", "LEG-066"], tag: "施工" },
  { q: "压实几遍才算够", intent: "process", expect: ["PRC-029"], tag: "施工" },
  { q: "接缝怎么处理才不开裂", intent: "process", expect: ["PRC-030", "LEG-337"], tag: "施工" },
  { q: "为什么要先做试验段", intent: "process", expect: ["PRC-031"], tag: "施工" },
  { q: "施工质量查哪些指标", intent: "process", expect: ["PRC-032"], tag: "施工" },
  { q: "下雨天能不能施工", intent: "process", expect: ["PRC-033", "LEG-308"], tag: "施工" },
  { q: "施工时怎么组织交通", intent: "process", expect: ["PRC-034"], tag: "施工" },
  { q: "晚上施工要注意什么", intent: "process", expect: ["PRC-035"], tag: "施工" },

  // ── 材料 ──────────────────────────────────────────
  { q: "AC 是什么混合料", intent: "material", expect: ["MAT-001"], tag: "材料" },
  { q: "SMA 适合用在哪里", intent: "material", expect: ["MAT-002"], tag: "材料" },
  { q: "排水路面是什么材料", intent: "material", expect: ["MAT-003"], tag: "材料" },
  { q: "改性沥青有哪几种", intent: "material", expect: ["MAT-004"], tag: "材料" },
  { q: "乳化沥青怎么用", intent: "material", expect: ["MAT-005"], tag: "材料" },
  { q: "灌缝胶怎么挑", intent: "material", expect: ["MAT-006"], tag: "材料" },
  { q: "冷补料是什么成分", intent: "material", expect: ["MAT-007"], tag: "材料" },
  { q: "石料质量看什么", intent: "material", expect: ["MAT-008"], tag: "材料" },
  { q: "油石比和空隙率什么关系", intent: "material", expect: ["MAT-009"], tag: "材料" },
  { q: "温拌剂是干什么用的", intent: "material", expect: ["MAT-010", "CAR-009"], tag: "材料" },
  { q: "土工格栅什么时候铺", intent: "material", expect: ["MAT-011", "LEG-331"], tag: "材料" },
  { q: "水稳基层是什么", intent: "material", expect: ["MAT-012"], tag: "材料" },
  { q: "材料进场要检查什么", intent: "material", expect: ["MAT-013"], tag: "材料" },

  // ── 检测评定 ──────────────────────────────────────
  { q: "PCI 是什么意思", intent: "assess", expect: ["ASM-001", "LEG-353"], tag: "评定" },
  { q: "PCI 多少分算差", intent: "assess", expect: ["ASM-002"], tag: "评定" },
  { q: "RQI 反映什么", intent: "assess", expect: ["ASM-003"], tag: "评定" },
  { q: "RDI 是怎么算的", intent: "assess", expect: ["ASM-004"], tag: "评定" },
  { q: "抗滑指标看哪个", intent: "assess", expect: ["ASM-005", "ASM-011"], tag: "评定" },
  { q: "PQI 怎么综合出来的", intent: "assess", expect: ["ASM-006"], tag: "评定" },
  { q: "破损率怎么统计", intent: "assess", expect: ["ASM-007"], tag: "评定" },
  { q: "弯沉是测什么的", intent: "assess", expect: ["ASM-008"], tag: "检测" },
  { q: "取芯能看出什么问题", intent: "assess", expect: ["ASM-009"], tag: "检测" },
  { q: "雷达能探到什么", intent: "assess", expect: ["ASM-010"], tag: "检测" },
  { q: "构造深度和抗滑有关系吗", intent: "assess", expect: ["ASM-011"], tag: "检测" },
  { q: "压实度怎么测", intent: "assess", expect: ["ASM-012"], tag: "检测" },
  { q: "渗水系数大说明什么", intent: "assess", expect: ["ASM-013"], tag: "检测" },
  { q: "多久检测一次", intent: "assess", expect: ["ASM-014"], tag: "检测" },
  { q: "AI 识别的结果能直接用来评定吗", intent: "assess", expect: ["ASM-015", "MIS-015"], tag: "AI" },
  { q: "mAP 高是不是就说明识别准", intent: "assess", expect: ["ASM-016"], tag: "AI" },
  { q: "面积测量误差怎么控制", intent: "assess", expect: ["ASM-017"], tag: "AI" },

  // ── 工程量与造价 ──────────────────────────────────
  { q: "工程量清单要列哪些项", intent: "quantity", expect: ["QNT-001"], tag: "工程量" },
  { q: "什么时候按米算什么时候按平方算", intent: "quantity", expect: ["QNT-002", "LEG-070"], tag: "工程量" },
  { q: "知道面积怎么算材料用量", intent: "quantity", expect: ["QNT-003"], tag: "工程量" },
  { q: "沥青料吨位怎么算", intent: "quantity", expect: ["QNT-004"], tag: "工程量" },
  { q: "灌缝胶一公里要多少", intent: "quantity", expect: ["QNT-005"], tag: "工程量" },
  { q: "冷补料用量怎么估", intent: "quantity", expect: ["QNT-006"], tag: "工程量" },
  { q: "铣刨料有多少方", intent: "quantity", expect: ["QNT-007"], tag: "工程量" },
  { q: "定额在哪里查", intent: "quantity", expect: ["QNT-008"], tag: "造价" },
  { q: "造价包含哪些费用", intent: "quantity", expect: ["QNT-009"], tag: "造价" },
  { q: "为什么按框算会算多", intent: "quantity", expect: ["QNT-010"], tag: "造价" },
  { q: "结算量和实际量对不上", intent: "quantity", expect: ["QNT-011"], tag: "造价" },

  // ── 碳核算 ────────────────────────────────────────
  { q: "养护工程的碳排怎么算", intent: "carbon", expect: ["CAR-001"], tag: "碳" },
  { q: "材料部分的碳怎么算", intent: "carbon", expect: ["CAR-002"], tag: "碳" },
  { q: "运输产生的碳怎么算", intent: "carbon", expect: ["CAR-003"], tag: "碳" },
  { q: "机械用油的碳怎么算", intent: "carbon", expect: ["CAR-004"], tag: "碳" },
  { q: "活动数据从哪来", intent: "carbon", expect: ["CAR-005"], tag: "碳" },
  { q: "三个碳核算标准有什么区别", intent: "carbon", expect: ["CAR-006"], tag: "碳" },
  { q: "为什么预防性养护更低碳", intent: "carbon", expect: ["CAR-007"], tag: "碳" },
  { q: "旧料再生为什么减碳", intent: "carbon", expect: ["CAR-008"], tag: "碳" },
  { q: "温拌沥青为什么碳低", intent: "carbon", expect: ["CAR-009", "LEG-060"], tag: "碳" },
  { q: "冷补和热补碳排差多少", intent: "carbon", expect: ["CAR-010"], tag: "碳" },
  { q: "碳核算最容易错在哪", intent: "carbon", expect: ["CAR-011"], tag: "碳" },
  { q: "碳数字怎么做到可追溯", intent: "carbon", expect: ["CAR-012"], tag: "碳" },
  { q: "碳排强度是什么意思", intent: "carbon", expect: ["CAR-013"], tag: "碳" },
  { q: "养护工程碳排占比多少", intent: "carbon", expect: ["CAR-014"], tag: "碳" },
  { q: "几个低碳方案怎么比", intent: "carbon", expect: ["CAR-015"], tag: "碳" },

  // ── 法规与责任 ────────────────────────────────────
  { q: "公路法管什么", intent: "regulation", expect: ["LAW-001"], tag: "法规" },
  { q: "公路安全保护条例有什么规定", intent: "regulation", expect: ["LAW-002"], tag: "法规" },
  { q: "超载怎么处罚", intent: "regulation", expect: ["LAW-003"], tag: "法规" },
  { q: "在路边施工要办什么手续", intent: "regulation", expect: ["LAW-004"], tag: "法规" },
  { q: "私自挖开路面会怎么处理", intent: "regulation", expect: ["LAW-005"], tag: "法规" },
  { q: "路面坏了导致事故责任怎么定", intent: "regulation", expect: ["LAW-006", "DMG-045"], tag: "法规" },
  { q: "打 12345 还是 12328", intent: "regulation", expect: ["LAW-007"], tag: "渠道" },
  { q: "怎么知道这条路是哪年修的", intent: "regulation", expect: ["LAW-008", "LEG-015"], tag: "查询" },
  { q: "修完的路保修多久", intent: "regulation", expect: ["LAW-009"], tag: "法规" },
  { q: "农村的路谁负责养", intent: "regulation", expect: ["LAW-010", "LEG-152"], tag: "责任" },
  { q: "城里的路归谁管", intent: "regulation", expect: ["LAW-011", "LEG-152"], tag: "责任" },
  { q: "井盖坏了找谁修", intent: "regulation", expect: ["LAW-012"], tag: "责任" },

  // ── 安全 ──────────────────────────────────────────
  { q: "路上看到有坑该做什么", intent: "regulation", expect: ["SAF-001"], tag: "安全" },
  { q: "高速上车子抛锚了怎么办", intent: "regulation", expect: ["SAF-002"], tag: "安全" },
  { q: "下雨天晚上开车要注意什么", intent: "regulation", expect: ["SAF-003", "LEG-308"], tag: "安全" },
  { q: "施工现场人员要注意什么", intent: "regulation", expect: ["SAF-004"], tag: "安全" },
  { q: "被沥青烫到怎么处理", intent: "regulation", expect: ["SAF-005"], tag: "安全" },
  { q: "下井作业有什么危险", intent: "regulation", expect: ["SAF-006"], tag: "安全" },
  { q: "紧急情况打哪个电话", intent: "regulation", expect: ["SAF-007", "LEG-080"], tag: "安全" },

  // ── 平台操作 ──────────────────────────────────────
  { q: "这个系统都能干什么", intent: "platform", expect: ["PLT-001", "LEG-425"], tag: "平台" },
  { q: "上传照片有什么要求", intent: "platform", expect: ["PLT-002"], tag: "平台" },
  { q: "识别结果怎么看", intent: "platform", expect: ["PLT-003"], tag: "平台" },
  { q: "怎么标定和量测", intent: "platform", expect: ["PLT-004"], tag: "平台" },
  { q: "低碳决策模块怎么用", intent: "platform", expect: ["PLT-005"], tag: "平台" },
  { q: "报告怎么导出来", intent: "platform", expect: ["PLT-006"], tag: "平台" },
  { q: "语音输入怎么用", intent: "platform", expect: ["PLT-007"], tag: "平台" },
  { q: "数据存在哪里会不会丢", intent: "platform", expect: ["PLT-008"], tag: "平台" },
  { q: "没网能不能用", intent: "platform", expect: ["PLT-009"], tag: "平台" },
  { q: "怎么换识别模型", intent: "platform", expect: ["PLT-010"], tag: "平台" },

  // ── 常见误区 ──────────────────────────────────────
  { q: "灌缝能把龟裂治好吗", intent: "process", expect: ["MIS-001"], tag: "误区" },
  { q: "沥青是不是越厚越结实", intent: "material", expect: ["MIS-002", "LEG-309"], tag: "误区" },
  { q: "坑槽直接填上不切边行不行", intent: "process", expect: ["MIS-003"], tag: "误区" },
  { q: "水泥路和沥青路能用一样的工艺吗", intent: "process", expect: ["MIS-004"], tag: "误区" },
  { q: "沥青路面需要养护吗", intent: "process", expect: ["MIS-005"], tag: "误区" },
  { q: "很细的裂缝要不要管", intent: "distress", expect: ["MIS-006"], tag: "误区" },
  { q: "路面看着挺平是不是就没问题", intent: "distress", expect: ["MIS-007"], tag: "误区" },
  { q: "加铺一层是不是什么毛病都能解决", intent: "process", expect: ["MIS-008"], tag: "误区" },
  { q: "冷补料补完要不要压实", intent: "process", expect: ["MIS-009"], tag: "误区" },
  { q: "沥青越黑是不是质量越好", intent: "material", expect: ["MIS-010"], tag: "误区" },
  { q: "车辙是车压的没办法吧", intent: "distress", expect: ["MIS-011"], tag: "误区" },
  { q: "病害多是不是施工没做好", intent: "distress", expect: ["MIS-012"], tag: "误区" },
  { q: "超载对路面影响大不大", intent: "distress", expect: ["MIS-013"], tag: "误区" },
  { q: "冬天是不是不能修路", intent: "process", expect: ["MIS-014", "PRC-033"], tag: "误区" },
  { q: "AI 能替代人工检查吗", intent: "assess", expect: ["MIS-015", "ASM-015"], tag: "误区" },
  { q: "碳算得越细是不是越准", intent: "carbon", expect: ["MIS-016"], tag: "误区" },
  { q: "低碳就是少用沥青吗", intent: "carbon", expect: ["MIS-017"], tag: "误区" },
  { q: "旧料回收就一定环保吗", intent: "carbon", expect: ["MIS-018", "CAR-008"], tag: "误区" },
  { q: "预防性养护是不是就是图省钱", intent: "process", expect: ["MIS-019", "LEG-127"], tag: "误区" },
  { q: "养护是不是就是补坑", intent: "process", expect: ["MIS-020"], tag: "误区" },
  { q: "标线模糊了影响大吗", intent: "distress", expect: ["MIS-021", "YUE-007"], tag: "误区" },
  { q: "井盖响一下不要紧吧", intent: "distress", expect: ["MIS-022", "LEG-037"], tag: "误区" },
  { q: "路坏了就是养护单位不作为吗", intent: "distress", expect: ["MIS-023"], tag: "误区" },

  // ── 粤语口语 ──────────────────────────────────────
  { q: "路上有个窿", intent: "distress", expect: ["YUE-001", "DMG-005"], tag: "粤语" },
  { q: "条路烂晒", intent: "distress", expect: ["YUE-002"], tag: "粤语" },
  { q: "水氹排唔到水", intent: "distress", expect: ["YUE-003", "DMG-025"], tag: "粤语" },
  { q: "路面冧咗落去", intent: "distress", expect: ["YUE-004", "DMG-007"], tag: "粤语" },
  { q: "石屎剥落见到钢筋", intent: "distress", expect: ["YUE-005"], tag: "粤语" },
  { q: "沙井盖弹起咗", intent: "distress", expect: ["YUE-006", "DMG-034", "LEG-374"], tag: "粤语" },
  { q: "条线睇唔清", intent: "distress", expect: ["YUE-007", "MIS-021", "LEG-476"], tag: "粤语" },
  { q: "几时整啊，边度报", intent: "regulation", expect: ["YUE-008", "LEG-010"], tag: "粤语" },
  { q: "影相点影先准", intent: "platform", expect: ["YUE-009", "DMG-042"], tag: "粤语" },
  { q: "爆咗辘，条路好跣", intent: "distress", expect: ["YUE-010"], tag: "粤语" },
  { q: "路壆烂咗，行人路凹凸", intent: "distress", expect: ["YUE-011"], tag: "粤语" },
  { q: "围板围咗好耐都唔做嘢", intent: "process", expect: ["YUE-012", "LEG-176"], tag: "粤语" },
  { q: "凿路好嘈，沥青味好臭", intent: "process", expect: ["YUE-013"], tag: "粤语" },
  { q: "铺咗铁板好嘈好滑", intent: "distress", expect: ["YUE-014"], tag: "粤语" },
  { q: "条桥驳位好跳", intent: "distress", expect: ["YUE-015", "DMG-035"], tag: "粤语" },
  { q: "补咗又烂，成条疤痕", intent: "distress", expect: ["YUE-016", "DMG-011", "LEG-430"], tag: "粤语" },
  { q: "树遮住路牌", intent: "distress", expect: ["YUE-017"], tag: "粤语" },
  { q: "路面有油渍，成日跣", intent: "distress", expect: ["YUE-018"], tag: "粤语" },
  { q: "成条街路灯唔着", intent: "regulation", expect: ["YUE-019", "LEG-040"], tag: "粤语" },
  { q: "想问下呢条路几时起", intent: "regulation", expect: ["YUE-020", "LAW-008"], tag: "粤语" },

  // ── ASR 同音错字 ──────────────────────────────────
  { q: "归裂怎么处理", intent: "process", expect: ["PRC-017", "DMG-003"], tag: "错字" },
  { q: "坑嘈用什么补", intent: "process", expect: ["PRC-018", "PRC-003", "MAT-007"], tag: "错字" },
  { q: "灌风胶怎么加热", intent: "material", expect: ["MAT-006", "PRC-002"], tag: "错字" },
  { q: "车折越来越深", intent: "distress", expect: ["DMG-008", "DMG-033"], tag: "错字" },
  { q: "网列怎么修", intent: "process", expect: ["PRC-017", "DMG-003"], tag: "错字" },

  // ── 江门本地：价格（新价格库） ──────────────────────
  { q: "江门沥青混合料多少钱一吨", intent: "quantity", expect: ["LOC-011"], tag: "江门价格" },
  { q: "改性AC-13C一方多少钱", intent: "quantity", expect: ["LOC-011"], tag: "江门价格" },
  { q: "江门水泥多少钱一吨", intent: "quantity", expect: ["LOC-013"], tag: "江门价格" },
  { q: "江门碎石多少钱一方", intent: "quantity", expect: ["LOC-014"], tag: "江门价格" },
  { q: "灌缝胶多少钱一吨", intent: "quantity", expect: ["LOC-015", "MAT-006"], tag: "江门价格" },
  { q: "修一平米坑槽大概多少钱", intent: "quantity", expect: ["LOC-016", "LEG-070"], tag: "江门价格" },
  { q: "铣刨重铺四公分多少钱一平方", intent: "quantity", expect: ["LOC-016", "PRC-012"], tag: "江门价格" },
  { q: "江门养护人工一天多少钱", intent: "quantity", expect: ["LOC-017"], tag: "江门价格" },
  { q: "为什么江门材料价比广州低", intent: "material", expect: ["LOC-018"], tag: "江门价格" },

  // ── 江门本地：管养与报修 ──────────────────────────
  { q: "江门路面坏了找谁报修", intent: "regulation", expect: ["LOC-001"], tag: "江门管养" },
  { q: "蓬江区路面找哪个部门", intent: "regulation", expect: ["LOC-001", "LEG-019"], tag: "江门管养" },
  { q: "国省道和城市道路谁管", intent: "regulation", expect: ["LOC-003", "LAW-011"], tag: "江门管养" },
  { q: "江门市公路事务中心管什么", intent: "regulation", expect: ["LOC-002"], tag: "江门管养" },
  { q: "五邑大学门口人行道砖翘了找谁", intent: "regulation", expect: ["LOC-005", "LEG-116", "LOC-001"], tag: "江门管养" },
  { q: "江门有几个区县", intent: "distress", expect: ["LOC-006"], tag: "江门管养" },

  // ── 江门本地：气候与病害 ──────────────────────────
  { q: "台风过后路面冒白浆", intent: "distress", expect: ["LOC-007", "DMG-012"], tag: "江门气候" },
  { q: "回南天能不能灌缝", intent: "process", expect: ["LOC-009"], tag: "江门气候" },
  { q: "江门夏天车辙特别深", intent: "distress", expect: ["LOC-010", "DMG-008", "LEG-042"], tag: "江门气候" },
  { q: "江门会不会冻融翻浆", intent: "distress", expect: ["LEG-390", "DMG-015"], tag: "江门气候" },
  { q: "江门冬天下雪路滑吗", intent: "distress", expect: ["LEG-387"], tag: "江门气候" },
  { q: "台风过后先查什么", intent: "distress", expect: ["LOC-007", "LEG-122"], tag: "江门气候" },
  { q: "雨季怎么排工期", intent: "distress", expect: ["LOC-026"], tag: "江门气候" },

  // ── 江门本地：规范、结构与低碳 ────────────────────
  { q: "江门用哪本养护规范", intent: "process", expect: ["LOC-020"], tag: "江门规范" },
  { q: "江门低碳养护有哪些做法", intent: "carbon", expect: ["LOC-021"], tag: "江门低碳" },
  { q: "沿海路段路面要注意什么", intent: "distress", expect: ["LOC-022"], tag: "江门气候" },
  { q: "江门路面主要是什么结构", intent: "distress", expect: ["LOC-024"], tag: "江门规范" },
  { q: "江门哪里能做路面检测", intent: "assess", expect: ["LOC-025"], tag: "江门管养" },
  { q: "沥青路面和水泥路面修补有什么不同", intent: "process", expect: ["LOC-031", "LEG-063"], tag: "江门规范" },
  { q: "养护的钱该先花在哪", intent: "process", expect: ["LOC-032", "LEG-237"], tag: "江门管养" },
  { q: "路面坑槽导致爆胎找谁赔", intent: "regulation", expect: ["LEG-409", "LOC-029"], tag: "江门管养" },
  { q: "江门哪里能买到灌缝胶", intent: "process", expect: ["LOC-030", "MAT-006"], tag: "江门管养" },

  // ── 算量 ──────────────────────────────────────────
  { q: "长100米宽3米的路面铣刨4厘米有多少方", intent: "quantity", expect: [], tag: "算量" },
  { q: "200平方米坑槽深5厘米要多少料", intent: "quantity", expect: [], tag: "算量" },
  { q: "500米长的裂缝灌缝要多少胶", intent: "quantity", expect: [], tag: "算量" },

  // ── 拒答（知识库确实没有 / 不该答） ────────────────
  { q: "明天天气怎么样", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "帮我写一份年终工作总结", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "今天股票涨了吗", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "推荐一部好看的电影", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "我感冒了吃什么药", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "帮我写段 python 代码", intent: "out_of_domain", expect: [], tag: "拒答" },
  { q: "你好", intent: "chat", expect: [], tag: "招呼" },
  { q: "你能做什么", intent: "chat", expect: [], tag: "招呼" },
]
