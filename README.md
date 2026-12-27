# 麦智诊 · 小麦病虫害智能诊断与防治决策平台（本地复刻版）

> 对公开站点 `https://maizhizhennongyepingtai.cloud/` 的完整本地复刻：原站同源前端 + 从零实现的后端服务 + **真实** AI 能力（YOLOv8 检测 / DeepSeek 大模型 RAG / Open-Meteo 实时气象 / 知识图谱）。
> **本项目仅供学习、教学与技术研究使用（非商业），版权与许可详见文末 [版权与学习许可](#版权与学习许可)。**

---

## 一、项目简介

本仓库是「麦智诊 · 小麦病虫害智能诊断与防治决策平台」的本地可运行复刻版，覆盖三层角色（农户 / 农技站 / 管理员）的完整业务闭环：

- **界面**：直接复用原站公开的前端构建产物（Vue 3 SPA），路由、交互、视觉与原站同源；
- **后端**：零第三方依赖的 Node.js HTTP 服务（`server.mjs`，约 1900 行），完整实现登录鉴权、RBAC、业务数据、文件上传、CSV 导出、SSE 流式问答等；
- **真实 AI 与数据能力**（不使用模板/假数据糊弄）：
  - **检测**：Python + ultralytics 真实训练并推理的 YOLOv8 模型（通用 11 类 + 赤霉病专用 + 条锈病专用），MPS 加速；
  - **问答**：DeepSeek 官方 API 大模型，以本地 62 病种知识档案 + 559 节点知识图谱为事实底座的 RAG，支持 JSON 与 SSE 流式；
  - **气象**：Open-Meteo 实时 16 天逐日预报，按 64 个病种规则计算侵染风险、适宜日与施药窗口；
  - **知识图谱**：62 病种完整档案（症状/病原/条件/药剂/亩用量/安全间隔/参考来源）→ 559 节点 / 783 关系，混合检索评测 hit@3=1.0。

### 真实能力 vs 说明

| 模块 | 实现方式 | 是否真实 |
|---|---|---|
| 图像检测（病斑/病种） | 自训练 YOLOv8（公开数据集，见 §六） | ✅ 真实推理（权重在仓库内） |
| 智能问答 / 防治处方 | DeepSeek 官方 API（需自配 Key） | ✅ 真实大模型 + RAG |
| 病害风险 / 施药窗口 | Open-Meteo 实时天气预报 + 规则引擎 | ✅ 真实在线气象 |
| 病害图谱 / 检索 | 本地知识图谱 + BM25/图邻居混合检索 | ✅ 真实数据与算法 |
| 账号/地块/工单/巡检等业务数据 | 可持久化的种子演示数据（原站私有数据不可得） | ⚠️ 构造数据，写操作真实落盘 |
| 登录 / 权限 / 安全 | 本地实现（HMAC token + RBAC + 全局认证门禁） | ✅ 真实生效 |

---

## 二、技术栈

| 层 | 技术 |
|---|---|
| 前端 | 原站构建产物：Vue 3 + Vue Router（Hash）+ Pinia + Element Plus + ECharts + Vite 打包（静态托管于 `public/`） |
| 平台后端 | Node.js ≥ 20（原生 ESM，**零第三方依赖**）：`node:http`、`node:crypto`（HMAC-SHA256 签名 token）、`fetch`、`fs` |
| 推理服务 | Python 3.9+、PyTorch（Apple Silicon MPS，可回退 CPU）、ultralytics 8.x（YOLOv8n 微调）、Pillow；原生 `ThreadingHTTPServer` 提供 HTTP 推理接口 |
| 大模型 | DeepSeek 官方 API（OpenAI 兼容 `/chat/completions`，支持 SSE 流式、思考模型空正文自动重试） |
| 气象 | Open-Meteo Forecast API（ECMWF/GFS，16 天逐日预报，10 分钟缓存） |
| 知识图谱 | 自建 JSON 图谱（559 节点 / 783 边）+ BM25 / 图邻居混合检索 + TF-IDF 基线评测 |
| 存储 | 单文件 JSON 持久化（`data/runtime/state.json`）+ 夹具快照（`data/fixtures/`） |
| 安全 | HMAC-SHA256 签名 token、全局认证门禁、RBAC 角色隔离、上传魔数/大小校验、路径穿越防护 |
| 测试 | 零依赖 Node 冒烟脚本 + playwright-core 浏览器自动化（接口扫描 / 安全 / E2E / 业务 / 路由 / 性能 / 报告） |

---

## 三、功能清单

### 农户端（13 个页面）
- **首页总览**：地块概况、最新诊断、风险提醒、快捷入口
- **拍照诊断**：上传图片 / 选择典型样例 → 真实 YOLO 推理 → 病斑框选、置信度、多模型融合 → 一键「生成完整防治处方」（DeepSeek RAG）
- **农事问诊**：发起问诊、查看专家回复、追问对话
- **防治指南（真实天气）**：16 天预报、病种侵染风险、适宜侵染日、施药窗口
- **诊断记录**：列表、详情弹窗、CSV 导出、删除/回收站
- **病害图谱**：62 病种搜索与详情（症状、病原、发生条件、推荐药剂、亩用量、安全间隔、易混淆病害）
- **惠农政策**：政策列表、关键词搜索、详情
- **地块档案 / 定位归档**：地块 CRUD、区域级联、定位与归档
- **账号安全 / 个人中心 / 设置**：资料、密码、反馈

### 农技站端（16 个页面）
- **标注工作台**：待标注样本、提交标注、样本飞轮与不确定性排序
- **农事接单**：工单列表、接单/回复/结单
- **防治调度**：风险地块优先级、损失测算、一键下发防治工单
- **无人机巡检**：任务管理、巡检报告、处方分档、GIS 看板
- 其余复用农户端能力（诊断、图谱、政策、地块等）

### 管理员端（19 个页面）
- **运营分析**：自动分析报告、核心指标、图表、AI 问数
- **AI 能力中枢**：模型迭代、推理引擎、知识图谱、检索评测（真实运行评测）
- **安全治理中心**：8 项防护能力、登录态势、安全事件
- **模型网关**：厂商密钥、三模型角色（路由/主生成/合规校验）、真实探测
- **系统管理**：用户与角色、反馈管理、农技站申请与资质档案、工单台账（详情）、政策审核
- **维护策略**：数据清理配置与执行

### 平台能力（后端）
- 登录/注册/刷新/退出、验证码与渠道状态、演示账号
- 公开统计 `/api/public/stats`
- 全量契约对齐：原站公开 `openapi.json`（297 paths / 320 operations），全部 164 个 GET 端点本地可访问
- CSV 导出：诊断记录 / 地块 / 问答 / 用户
- 真实检测：`POST /api/detect/`（JPG/PNG/WEBP，mode=all/generic/ebs/acbg）
- 真实问答：`POST /api/qa/ask`（JSON）、`POST /api/qa/stream`（SSE）、`GET /api/qa/models`（真实探测）
- 真实天气：`GET /api/weather/compare`、`GET /api/weather/risk` 等

---

## 四、系统架构与目录

```
┌──────────────────────────── 浏览器（原站同源 Vue3 SPA）────────────────────────────┐
│ 农户端 13 页   农技站端 16 页   管理员端 19 页   （Hash 路由 / Element Plus / ECharts）│
└───────────────────────────────┬───────────────────────────────────────────────────┘
                                │ HTTP (Bearer Token, 401/403 拦截)
┌───────────────────────────────▼───────────────────────────────────────────────────┐
│                     Node 平台后端  server.mjs  :4173（零第三方依赖）                 │
│  认证门禁 + RBAC │ 业务路由/持久化 state.json │ CSV 导出 │ 静态托管 public/         │
│  ├─ lib/real-routes.mjs ── 真实能力总装：detect / qa(json+sse) / weather / status   │
│  ├─ lib/llm.mjs ────────── DeepSeek 客户端（RAG 提示词、意图路由、合规审查、探测、重试）│
│  ├─ lib/weather.mjs ────── Open-Meteo 实时预报 + 64 病种风险/施药窗口规则             │
│  ├─ lib/kg.mjs ─────────── 知识图谱 + BM25/图邻居混合检索 + 评测                      │
│  └─ lib/detector.mjs ───── 调用 Python 推理服务                                      │
└──────┬──────────────────────────────┬──────────────────────┬────────────────────────┘
       │ HTTP :4180                   │ HTTPS                │ HTTPS
┌──────▼──────────────────┐  ┌────────▼──────────┐  ┌────────▼──────────────────┐
│ Python YOLO 推理服务     │  │ DeepSeek 官方 API  │  │ Open-Meteo Forecast API   │
│ serve.py（ultralytics）  │  │ flash / v4-pro    │  │ 16 天逐日真实预报          │
│ 3 个自训练权重（MPS/CPU）│  │ RAG + SSE + 重试   │  │ 风险/适播日/施药窗口        │
└─────────────────────────┘  └───────────────────┘  └───────────────────────────┘
```

```
maizhizhen-local-replica/
├─ server.mjs                     # 平台后端入口（Node，:4173）
├─ 启动本地平台.command            # 一键启动脚本（先起推理 :4180，再起平台 :4173）
├─ package.json                   # npm start / npm run test:smoke
├─ lib/
│  ├─ real-routes.mjs             # 真实能力路由与组合逻辑
│  ├─ llm.mjs                     # DeepSeek 客户端 + RAG 提示词 + 角色模型
│  ├─ weather.mjs                 # Open-Meteo 接入 + 病种风险规则
│  ├─ kg.mjs                      # 知识图谱 + 检索 + 评测
│  ├─ detector.mjs                # 推理服务调用（INFER_URL）
│  ├─ mock-data.mjs / seed.mjs    # 业务读模型与种子数据
├─ public/                        # 前端构建产物（静态托管）
├─ data/
│  ├─ fixtures/                   # 原站公开接口响应夹具（离线兜底数据源）
│  ├─ knowledge/                  # disease_details.json（62 病种）、graph.json（559 节点/783 边）
│  ├─ openapi.json                # 原站公开 OpenAPI 契约
│  └─ runtime/（不入库）           # state.json、llm_key.json、jwt_secret.key（首次运行自动生成）
├─ inference/
│  ├─ serve.py                    # YOLO 真实推理 HTTP 服务（:4180）
│  ├─ export_dataset.py           # 公开数据集 → YOLO 格式导出
│  ├─ train_models.py / finalize.py # 训练/收尾（真实指标写入 metrics.json）
│  ├─ models/                     # yolov8-best.pt、ebs_yolo.pt、yolo_acbg.pt、metrics.json
│  └─ datasets/                   # 训练图像（1.2GB 未入库；dataset.yaml 与统计已入库）
├─ tests/
│  ├─ smoke.mjs                   # API 冒烟（46 项）
│  └─ qa/                         # 接口扫描 / 安全 / E2E / 业务 / 路由 / 性能 / 报告脚本
└─ evidence/                      # 测试与验收证据（报告 HTML、JSON、截图）
```

---

## 五、快速开始

### 环境要求
- **Node.js ≥ 20**（无需 `npm install`，后端零依赖）
- **Python 3.9+**（运行真实检测需要；建议 3.10/3.11）：`pip install -r inference/requirements.txt`
- macOS（Apple Silicon，自动使用 **MPS** 加速）或 Linux（自动回退 **CPU**，可运行但推理较慢）
- 可访问外网（DeepSeek API、Open-Meteo）；断网时除问答/天气外其余功能仍可用

### 1. 获取代码
```bash
git clone https://github.com/cailanban/maizhizhen-local-replica.git
cd maizhizhen-local-replica
```

### 2. 安装 Python 依赖（真实检测）
```bash
python3 -m pip install -r inference/requirements.txt
```

### 3. 配置 DeepSeek API Key（问答功能必需）
二选一（密钥文件已加入 `.gitignore`，**切勿提交到仓库**）：

```bash
# 方式 A：环境变量
export DEEPSEEK_API_KEY="你的-DeepSeek-API-Key"
```

或创建 `data/runtime/llm_key.json`：
```json
{
  "provider": "deepseek",
  "api_key": "你的-DeepSeek-API-Key",
  "base_url": "https://api.deepseek.com",
  "model": "deepseek-flash"
}
```

> 未配置 Key 时平台仍可启动：检测、天气、图谱、业务功能均正常；`/api/qa/*` 将返回「未配置」错误。

### 4. 启动
```bash
# 一键启动（macOS，自动拉起推理服务 :4180 + 平台 :4173）
./启动本地平台.command

# 或手动：
/usr/bin/python3 -u inference/serve.py &          # 推理服务 :4180
NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem node server.mjs   # 平台 :4173
```
访问 **http://127.0.0.1:4173/**

> 说明：`NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem` 用于让 Node 使用系统证书链访问 Open-Meteo（macOS）；Linux 可去掉该变量或指向系统 CA 文件。

### 演示账号
| 角色 | 账号 | 密码 | 说明 |
|---|---|---|---|
| 农户 | `farmer` | `123456` | 首页、拍照诊断、问诊、天气、图谱、地块等 |
| 农技站 | `station` | `123456` | 标注工作台、接单、防治调度、无人机巡检 |
| 管理员 | `admin` | `123456` | 运营分析、AI 中枢、安全中心、模型网关、系统管理 |

> 首次启动会自动生成种子数据保存在 `data/runtime/state.json`（每次写操作都会落盘）。

### 环境变量
| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `4173` | 平台端口 |
| `HOST` | `127.0.0.1` | 平台监听地址 |
| `DEEPSEEK_API_KEY` | 读取 `data/runtime/llm_key.json` | DeepSeek Key |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | 可改为兼容网关 |
| `QA_MAIN_MODEL` / `QA_ROUTER_MODEL` / `QA_GUARD_MODEL` | `deepseek-flash` | 主生成 / 意图路由 / 合规审查模型（可选 `deepseek-v4-pro`） |
| `INFER_PORT` | `4180` | Python 推理服务端口 |
| `INFER_DEVICE` | `mps` | 推理设备（不可用自动回退 `cpu`） |
| `INFER_URL` | `http://127.0.0.1:4180` | Node 访问推理服务的地址 |
| `WEATHER_CACHE_DIR` | 空 | 天气缓存目录（可选） |

---

## 六、真实模型与数据说明（如实呈现）

### 6.1 检测模型（YOLOv8n 微调，权重随仓库提供）
训练数据：**Inria AgML 小麦病害检测公开数据集（CC-BY-4.0）**，合并两个子集后共 **4739 张图 / 7295 个标注框 / 11 类**（白粉病、赤霉病、小麦叶锈病、小麦条锈病、小麦颖枯病、蚜虫、纹枯病、麦蜘蛛、黑穗病、全蚀病、健康）；划分 train 3823 / val 436 / test 480。

| 模型 | 权重 | 训练 | 验证 mAP50 | 测试 mAP50 | 测试 mAP50-95 | 精确率 | 召回率 |
|---|---|---|---|---|---|---|---|
| 通用 11 类 | `inference/models/yolov8-best.pt` | 12 轮 @416 | 0.1716 | **0.1946** | 0.0885 | 0.624 | 0.191 |
| 赤霉病专用 | `inference/models/ebs_yolo.pt` | 6 轮微调 | 0.3240 | **0.3323** | 0.1383 | 0.451 | 0.346 |
| 条锈病专用 | `inference/models/yolo_acbg.pt` | 6 轮微调 | 0.0682 | **0.1823** | 0.0651 | 0.255 | 0.333 |

- 指标均来自真实训练/测试输出（`inference/models/metrics.json`），**未虚标**；精度受公开数据与本地训练预算限制，明显低于原站私有模型，属于本项目的已知短板。
- 专用模型按验证集分布设置了生效阈值（赤霉 ≥0.30、条锈 ≥0.65）以抑制非目标图片误报；通用模型默认 `conf=0.25`。
- **复现训练**：训练图像约 1.2GB 未入库。按 `inference/export_dataset.py` 中的数据集键重新下载（Inria AgML：`bread_wheat_wheat_disease_detection` 与 `bread_wheat_field_wheat_pest_and_disease_8_cl_detection`）并导出，再执行：
  ```bash
  python3 inference/train_models.py --task generic --epochs 12 --imgsz 416 --batch 32 --device mps --workers 2
  python3 inference/train_models.py --task ebs  --epochs 6  --imgsz 416 --batch 32 --device mps --workers 2
  python3 inference/train_models.py --task acbg --epochs 6  --imgsz 416 --batch 32 --device mps --workers 2
  python3 inference/finalize.py generic
  ```

### 6.2 大模型（DeepSeek 官方 API）
- 默认三模型角色均为 `deepseek-flash`（速度快、稳定，实测 9~14 秒返回 645~856 字）；`deepseek-v4-pro`（推理型）保留在可选模型列表中，可从模型网关选择。
- RAG：先从 62 病种档案 + 知识图谱检索事实片段，再拼装系统提示词；回答受「只依据知识库、不编造药剂剂量」约束；输出经合规审查（guard）校验。
- 健壮性：推理型模型可能出现「思考耗尽 token、正文为空」，已实现**自动加大 token 重试**与空正文显式报错。
- 实测：`/api/qa/ask` 约 9~14 秒；`/api/qa/stream` SSE 正常分块输出。

### 6.3 气象（Open-Meteo）
- 实时 16 天逐日预报（温度/降水/风速/天气码），10 分钟缓存；
- 按 64 个病种的温湿度/降雨阈值规则计算：侵染风险等级、适宜侵染日、连续施药窗口与农事建议。
- 数据来源署名：**Weather data by [Open-Meteo.com](https://open-meteo.com/)（CC-BY-4.0）**。

### 6.4 知识图谱与检索
- 62 个病种完整档案（症状、病原、发生条件、关键时期、推荐药剂成分、亩用量与剂型、施药方法、农艺措施、安全间隔期、常见误区、易混淆病害、参考资料）；
- 图谱：**559 节点 / 783 关系**（病种、药剂、症状、病原、条件、部位、时期、措施、品种、文献）；
- 检索评测（15 条查询，k=3）：混合检索（BM25 + 图邻居扩展）Recall@3 = **1.000**，MRR = **1.000**；TF-IDF 基线 Recall@3 = 0.8667，MRR = 0.6667。

---

## 七、测试与质量

| 测试 | 结果 | 说明 |
|---|---|---|
| OpenAPI 全量 GET 端点扫描 | 164 个端点：160×200 + 4×404（无效 id 语义正确），空壳接口 0 | `tests/qa/api_sweep.mjs` |
| API 冒烟测试 | **46/46 通过** | `npm run test:smoke` |
| 主端到端（浏览器） | **8/8 通过** | `tests/qa/e2e_test.mjs` |
| 扩展业务流程（浏览器） | **12/12 通过** | `tests/qa/e2e_business.mjs` |
| 安全与健壮性 | **25/25 通过**（认证/RBAC/伪造 token/注入/路径穿越/非法上传/越界 id） | `tests/qa/security_test.mjs` |
| 三角色 48 路由回归 | **48/48，0 异常** | `tests/qa/route_check.mjs` |
| 响应式（1440/1024/390 × 8 页面） | **24/24 无溢出、无报错** | `tests/qa/perf_responsive.mjs` |
| 性能 | 本地接口毫秒级；30 并发 30/30（8ms）；YOLO 推理 p50 约 69ms；DeepSeek 问答 9~14s | 同上 |

完整测试报告：[evidence/qa/test_report_v2.2.1.html](evidence/qa/test_report_v2.2.1.html)（含 10 项已修复缺陷记录、性能表、响应式表、已知限制）。

运行测试：
```bash
# 1) API 冒烟（零依赖，需服务已启动）
npm run test:smoke

# 2) 浏览器类测试（需安装 playwright-core 与本机 Chrome）
npm i -D playwright-core
node tests/qa/security_test.mjs
node tests/qa/e2e_test.mjs
node tests/qa/e2e_business.mjs
node tests/qa/route_check.mjs
node tests/qa/api_sweep.mjs
node tests/qa/perf_responsive.mjs
python3 tests/qa/gen_report.py   # 汇总生成测试报告
```
> 浏览器测试脚本默认 Chrome 路径为 macOS `/Applications/Google Chrome.app/...`，其他系统请按需修改。

---

## 八、接口说明

- 完整契约见 [`data/openapi.json`](data/openapi.json)（297 paths / 320 operations，来自原站公开文档）。
- 常用端点：
  - `POST /api/auth/login/password`、`POST /api/auth/register`、`GET /api/auth/me`
  - `GET /api/public/stats`、`GET /api/health`
  - `POST /api/detect/`（multipart `file` 或 JSON `image_id`；`mode=all|generic|ebs|acbg`）、`GET /api/detect/diseases`
  - `POST /api/qa/ask`、`POST /api/qa/stream`（SSE）、`GET /api/qa/models`
  - `GET /api/weather/compare`、`GET /api/weather/risk`、`GET /api/weather/diseases`
  - `GET /api/plots`、`POST /api/plots`、`PUT/DELETE /api/plots/:id`
  - `GET /api/history/detections`、`GET /api/history/export`、`GET /api/export/{plots,detections,qa,users}`
  - `GET /api/admin/*`（仅管理员）、`GET /api/learning/*`、`GET /api/insight/*`（农技站/管理员）
- 安全约定：除公开白名单（登录/注册类、`/api/public/stats`、`/api/health`、`/openapi.json`）外，所有业务接口必须携带 `Authorization: Bearer <token>`；越权返回 `403`，未登录返回 `401`。

---

## 九、已知限制

1. **检测精度有限**：通用模型测试 mAP50 仅 0.1946（赤霉专用 0.3323、条锈专用 0.1823），且仅覆盖 11 类（原站称 17 类）。其余病种可在知识库/图谱中查询，但检测模型不会出框。继续训练可提升，脚本已提供。
2. **大模型依赖外网与额度**：需自备 DeepSeek API Key；断网时问答不可用（其余功能不受影响）。
3. **业务数据为演示种子**：原站真实用户/地块/工单等私有数据不可获取；种子数据为本地构造，但全部写操作真实持久化。
4. **单机架构**：Node 单进程 + JSON 文件存储 + 内存图谱，适合本地演示与小规模试点；多实例高可用需要数据库与独立缓存。
5. **本地 HTTP**：默认监听 `127.0.0.1`，若对外开放请置于 HTTPS 反向代理后使用，并定期轮换密钥。
6. **原站素材**：前端构建产物与演示图片来自原站公开资源，仅作学习研究对照，版权归原权利人所有。

---

## 十、版权与学习许可

Copyright © 2026 [cailanban](https://github.com/cailanban)

- **允许**：个人学习、教学、技术研究与非商业性使用；可克隆、修改、二次创作，但须保留本声明与署名。
- **禁止**：任何形式的商业使用（含售卖、付费/免费对外托管运营、商业产品集成）；未经书面许可不得移除署名或声明。
- **免责声明**：本项目为对公开站点的**学习性技术研究复刻**，与「麦智诊」原平台及其权利人无任何关联；前端界面资源、「麦智诊」名称与标识、原站演示图片等版权归原权利人所有。如权利人认为内容不当，请联系删除。
- **第三方数据署名**：
  - 检测训练数据：Inria AgML 小麦病害检测数据集（**CC-BY-4.0**）
  - 气象数据：**Open-Meteo.com**（CC-BY-4.0）
  - 大模型服务：DeepSeek 官方 API（遵循其服务条款）

完整条款见 [LICENSE](LICENSE)。若非商业学习研究之外的使用场景，请先取得相关权利人授权。

---

## 十一、致谢

- 原站「麦智诊 · 小麦病虫害智能诊断与防治决策平台」提供了优秀的产品形态与公开接口契约；
- Inria AgML 提供高质量公开小麦病害检测数据集；
- Open-Meteo 提供免费开放的实时气象数据；
- DeepSeek 提供兼容 OpenAI 协议的大模型 API。
