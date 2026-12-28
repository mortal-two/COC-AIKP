# COC-AIKP 架构与协议设计文档（v0.1）

> 项目名称：**COC-AIKP（轻量化在线桌游 / 跑团造物台 · AI 裁判插件）**  
> 生态定位：**[LAN-coc-tool（跑团助手）](https://github.com/mortal-two/LAN-coc-tool)** 的**专属插件（不可独立运行）**，通过 `plugin.json` 挂载到跑团助手的内置同步服务器与插件宿主上运行。

---

## 目录

1. [设计目标与核心原则](#1-设计目标与核心原则)
2. [产品形态：双入口 + 按需点名副驾 + 房主热交接](#2-产品形态双入口--按需点名副驾--房主热交接)
3. [总体系统架构与目录规划](#3-总体系统架构与目录规划)
4. [权威数据模型与视角隔离协议](#4-权威数据模型与视角隔离协议)
5. [4 大桌面原语与声明式规则 DSL](#5-4-大桌面原语与声明式规则-dsl)
6. [统一提案管线（Proposal Pipeline）与热交接状态机](#6-统一提案管线proposal-pipeline与热交接状态机)
7. [Multi-Agent 引擎设计与 Tool Calling 协议](#7-multi-agent-引擎设计与-tool-calling-协议)
8. [独立知识库（KB）与独立记忆库（Memory）架构](#8-独立知识库kb与独立记忆库memory架构)
9. [KP 端极简 AI 接入与操控界面设计](#9-kp-端极简-ai-接入与操控界面设计)
10. [实时联机 WebSocket 通信协议](#10-实时联机-websocket-通信协议)
11. [与「跑团助手（LAN-coc-tool）」的扩展桥接协议](#11-与跑团助手lan-coc-tool的扩展桥接协议)
12. [安全、数值防崩与成本控制](#12-安全数值防崩与成本控制)
13. [分阶段实施计划与 MVP 验收标准](#13-分阶段实施计划与-mvp-验收标准)

---

## 1. 设计目标与核心原则

### 1.1 我们要解决什么问题
`LAN-coc-tool` 已经把重度 CoC 7e 局域网跑团的 KP/PL/OB 流程打磨得非常完整。`COC-AIKP` 作为它的扩展，面向**更轻量化、更通用、更具即兴造物与 AI 交互乐趣**的场景：
- 浏览器打开链接即玩，支持 **经典桌游、自制卡牌游戏、轻量跑团**；
- 解决“**朋友聚会没人想当苦力 DM**”和“**真人 KP 备团/即兴写描写/临场造道具卡壳**”两大痛点；
- 将 **确定性桌游规则引擎**、**实时多人视角隔离** 与 **Multi-Agent 编排** 结合，**依托 `LAN-coc-tool` 宿主服务器与网络生态运行（不可脱离宿主独立启动）**。

### 1.2 五条不可动摇的工程原则
1. **确定性优先（零幻觉结算）**：所有真随机掷骰、洗牌抽牌、血量/理智/费用增减、私有手牌与暗牌可见性，**100% 由服务端确定性代码执行**；任何 AI Agent 只能提交结构化 Tool Call，绝不允许仅靠自然语言口胡改状态。
2. **绝不打扰真人主持（Pull-Only Copilot）**：真人主持桌中，AI 副驾默认静默，**绝不每句自动弹窗**；只在真人 DM 主动点名时响应，且 **AI 不越权教 KP 怎么判规则**——只负责快速搜出团本/规则条文、代写描写、起草道具/事件卡，最终裁决权完全归 KP。
3. **物理级视角隔离**：每个客户端（含全自动局中的房主）和每个独立人格 Agent（NPC / AI 队友），都只能从服务端拿到经过**视角过滤器（View Redactor）**裁剪后的状态，防止剧透与穿帮。
4. **低延迟单回合编排**：前台回合只等待 **1 次**流式 LLM 响应（常规桌游操作 0 次 LLM 调用）；记忆整理与暗牌池备卡全部放到**后台异步 Agent** 执行。
5. **BYOK 与零锁定**：所有模型调用兼容 OpenAI Chat Completions / Tool Calling 标准协议（支持 DeepSeek、Gemini、Claude、通义、OpenAI、本地 Ollama），按 Agent 角色自由路由模型档位。

---

## 2. 产品形态：双入口 + 按需点名副驾 + 房主热交接

### 2.1 两大独立开局入口

```text
首页 / 大厅
├── 入口 A：🎭 真人主持桌（桌面游乐场 / 造物台）
│   ├── 房主身份：HOST_DM（拥有上帝视角、手动操作全部原语、编辑规则包）
│   ├── 玩家身份：PLAYER / SPECTATOR
│   └── AI 副驾（默认关闭 / 顶部开关可启停，纯点名触发）：
│       ├── 🔍 搜规则 / 搜团本（检索已导入规则书或团本原文段落，裁决由 KP 自定）
│       ├── ✨ 帮我写一段（按当前局势起草环境描写 / 事件过渡 / NPC 台词，填入输入框供修改）
│       └── 🃏 帮我造一张卡（按一句话描述生成规范的事件卡 / 道具卡草案，修改后一键拍上桌）
│
└── 入口 B：🤖 全自动 AI DM 局（纯玩家开黑）
    ├── 房主身份：PLAYER + ROOM_ADMIN（只拿纯玩家视角！绝不剧透自己！）
    ├── 玩家身份：PLAYER / SPECTATOR / 可选 1~2 名 AI 队友 Agent
    ├── AI 导演：自动控场、发起检定、翻出事件卡、授予新道具、驱动 NPC Agent
    └── 房主无剧透运维栏：
        ├── ⏸ 暂停 / 继续 AI 主持
        ├── ↩ 回退到上一版本快照（纠偏 AI 跑偏）
        └── 📝 递导演暗条（给 AI 发送高层节奏指示，如“加快进度，下一幕引出真凶”，不暴露真相）
```

### 2.2 房主热交接（Hot Handoff）
在**同一房间、同一份权威状态**下，支持双向无缝切换：
- **真人主持桌 → 全自动 AI DM 局**：真人 DM 想中途下场当玩家或临时离席，点「🔄 移交给 AI DM 主持」→ 房主角色切换为 `PLAYER + ROOM_ADMIN`，界面立即切换为受限玩家视角（隐藏上帝面板与暗牌池），系统自动补发一次当前公开/本人手牌视图，AI 导演无缝接管后续节奏。
- **全自动 AI DM 局 → 真人主持桌**：房主点击「🔄 接管为真人主持」（二次确认提示“接管后将看到隐藏真相与暗牌池”）→ 房主角色切换为 `HOST_DM`，解锁上帝视角、暗牌池与手动结算面板，AI 退居点名式副驾。

---

## 3. 总体系统架构与目录规划

### 3.1 分层架构图

```mermaid
flowchart TB
  subgraph Client["前端桌面（Web / 嵌入跑团助手）"]
    Lobby["双入口大厅（真人桌 / AI DM 局）"]
    Canvas["桌面 Canvas 引擎（底图网格 / 棋子 / 迷雾 / 桌面卡牌 / 动画）"]
    HandUI["私有手牌栏 + 骰子器 + 叙事流"]
    CopilotUI["点名式副驾抽屉（搜团本 / 写一段 / 造一张卡 / 待审草案）"]
    AikpUI["造物台编辑器（规则包 / 卡牌模板 / 效果积木）"]
  end

  subgraph Server["权威房间服务端（Node.js + TypeScript + WebSocket）"]
    WS["WebSocket 网关 + Session Token 鉴权"]
    RoomMgr["房间与热交接状态机（HUMAN_HOST <-> AI_AUTONOMOUS）"]
    Engine["确定性规则内核（骰子 / 牌堆 / 效果积木解释器 / 事务快照回滚）"]
    Redactor["视角隔离过滤器（按 viewerId + role 裁剪状态与日志）"]
    RAG["独立知识库引擎（Shared / Director / Persona 分域 BM25 检索）"]
    MemStore["独立记忆库（Per-Agent 短期/结构化/长期三层记忆 + 随 rev 回滚）"]
  end

  subgraph Agents["Multi-Agent 主从编排层（KP Agent 统一调度）"]
    Orch["状态机路由 Orchestrator"]
    Director["KP Agent / 导演主 Agent（全知视角 · 创建并调用子 Agent）"]
    Personas["子 Agent 池：AI 队友 / 关键 NPC（由 KP Agent 动态创建与唤醒 · 受限隔离视野）"]
    Guard["数值与 Schema 校验护栏"]
    AsyncBG["后台异步 Agents（长局记忆压缩 + 暗牌池预备造物）"]
  end

  subgraph Bridge["主项目桥接层"]
    CocTool["LAN-coc-tool（7788 端口 / 团本、卡面与音效复用）"]
  end

  Client <-->|"WS Action / Patch / Stream"| WS
  WS <--> RoomMgr
  RoomMgr <--> Engine
  Engine <--> Redactor
  RoomMgr <--> Orch
  Orch <--> Director & Guard & AsyncBG
  Director -->|"spawn / invoke / retire"| Personas
  Personas -->|"受限动作回报"| Guard
  Director & Personas & CopilotUI --> RAG
  Director & Personas & AsyncBG <--> MemStore
  RoomMgr <--> Bridge
```

### 3.2 推荐项目目录规划（`C:\Users\24732\Desktop\coc\COC-AIKP`）

```text
COC-AIKP/
├── README.md
├── docs/
│   └── ARCHITECTURE.md              # 本设计文档
├── package.json                     # Monorepo（pnpm / npm workspaces）
├── packages/
│   ├── protocol/                    # 前后端共享的 TypeScript 类型、JSON Schema 与校验器
│   │   ├── state.ts                 # RoomState / Board / Deck / Card / Actor / Log
│   │   ├── dsl.ts                   # EffectOp 声明式效果积木与数值预算定义
│   │   ├── ws.ts                    # WebSocket 双向消息协议
│   │   └── tools.ts                 # Agent Tool Calling Schema
│   ├── engine/                      # 纯函数确定性规则引擎（零 IO，前后端与单测通用）
│   │   ├── dice.ts                  # 骰子与 7e/通用检定结算（可复用 LAN-coc-tool rules.js）
│   │   ├── deck.ts                  # 密码学洗牌、发牌、翻面、弃牌回收
│   │   ├── dsl-runner.ts            # 效果积木解释器与预算校验
│   │   ├── redactor.ts              # 物理级视角隔离（Player / Host / Persona Agent）
│   │   └── history.ts               # 不可变事务日志与任意版本回滚
│   ├── agents/                      # Multi-Agent 编排与模型适配
│   │   ├── llm-client.ts            # OpenAI 兼容流式客户端 + 分角色模型路由
│   │   ├── orchestrator.ts          # 回合状态机路由（防多 Agent 串行阻塞）
│   │   ├── director.ts              # 导演 DM Agent & 点名式副驾（写一段 / 造一张卡）
│   │   ├── persona.ts               # 独立人格 Agent（NPC / AI 队友）
│   │   ├── archivist.ts             # 异步记忆压缩 Agent（维护各 Agent 独立记忆库）
│   │   ├── prep-cards.ts            # 异步暗牌池预备造物 Agent
│   │   ├── knowledge-store.ts       # 分域静态知识库（Shared Rules / Director Module / Persona KB）
│   │   └── memory-store.ts          # 独立动态记忆库（三层记忆 + 按 rev 版本快照回滚）
│   ├── server/                      # 权威房间服务器（Node + ws + HTTP 桥接）
│   │   ├── index.ts                 # 启动入口（支持独立运行与被 LAN-coc-tool 拉起）
│   │   ├── room-store.ts            # 房间生命周期、持久化与热交接管理
│   │   └── coc-bridge.ts            # 与 LAN-coc-tool (7788) 的双向导入/推送桥接
│   └── web/                         # Vite + TypeScript + Canvas 前端（可静态托管或打入跑团助手）
│       ├── lobby/                   # 双入口开房大厅 & 邀请链接加入
│       ├── table/                   # 无限桌面 Canvas（地图/棋子/迷雾/桌牌）+ 私有手牌 + 叙事流
│       ├── copilot/                 # 点名式 AI 副驾抽屉 & 待审提案审核卡片
│       └── studio/                   # 规则包 & 卡牌/道具可视化造物台
└── presets/                         # 内置开箱即用规则包（.aikp.json）
    ├── coc-lite-mystery/            # 样板 1：20 分钟轻量 CoC 悬疑密室短团
    └── tavern-card-brawl/           # 样板 2：轻量通用卡牌桌游（验证非跑团泛化能力）
```

---

## 4. 权威数据模型与视角隔离协议

### 4.1 权威房间状态（`RoomState`）
所有状态只存在于服务端内存中，并按版本号（`rev`）递增持久化。数据严格划分 **三级可见域**：
- **Public（公开域）**：全桌所有人可见（公开底图、已翻开桌牌、已公开角色名与可见状态、公共日志）。
- **PrivateByPlayer（玩家私有域）**：仅特定 `playerId`（以及 `HOST_DM` / 导演 Agent）可见（手牌区、私密线索、小纸条）。
- **HostSecret（幕后机密域）**：仅 `HOST_DM` 与 `Director Agent` 可见；**全自动 AI DM 模式下，连人类房主也绝对收不到此域**（世界真相、隐藏 NPC 属性、未翻开暗牌池、未公开密室图层、AI 记忆图谱）。

```ts
export type ControlMode = "HUMAN_HOST" | "AI_AUTONOMOUS";
export type SeatRole = "HOST_DM" | "PLAYER" | "SPECTATOR" | "AI_ALLY";

export interface RoomState {
  roomId: string;
  rev: number;                       // 单调递增版本号，每次确定性变更 +1，用于快照回滚
  controlMode: ControlMode;
  copilotEnabled: boolean;           // 仅 HUMAN_HOST 下有效；即使开启也绝不自动弹窗，只开放点名按钮
  rulePackId: string;                // 当前加载的规则包/游戏包 ID
  turn: {
    round: number;
    activeSeatId: string | null;
    phase: "FREE" | "TURN_BASED" | "WAITING_CHECK" | "AI_THINKING";
    pendingCheck?: PendingCheck;     // AI 或 DM 发起的待掷检定弹窗
  };
  seats: Record<string, Seat>;       // 在座成员（人类 + AI 队友）
  board: BoardState;                 // 地图底图、网格、棋子、迷雾、密室图层
  zones: Record<string, CardZone>;   // 牌库 / 公共桌面 / 弃牌堆 / 各玩家私有手牌区
  cards: Record<string, CardEntity>; // 全部卡牌与道具实例
  actors: Record<string, Actor>;     // 调查员 / 玩家角色 / NPC（含私有属性与秘密）
  log: LogEntry[];                   // 带可见性标签（public / to:[seatId] / hostOnly）的事件流
  proposals: Proposal[];             // 待审提案队列（仅 HOST_DM 可见）
  secret: HostSecretState;           // 幕后真相、NPC 隐藏动机、记忆摘要、预备暗牌池
}
```

### 4.2 视角过滤器规则（`redactStateFor(state, viewer)`）
| 观察者类型 | `board` | `zones / cards` | `actors` | `secret` | `proposals` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`HOST_DM`（真人主持）** | 全部（含半透明迷雾、隐藏标记、未开密室） | 全部牌面 | 全部（含 NPC 机密与 HP） | 全部可见 | 全部可见 |
| **`PLAYER` / 全自动局房主** | 仅已公开标记与已开密室；黑幕遮挡迷雾区 | 仅公开区正面牌 + **本人手牌区**；他人手牌与暗牌只返回**牌背数量** | 仅已公开角色与公开数值 | **彻底剔除 (`undefined`)** | **彻底剔除** |
| **`SPECTATOR`（观察者）** | 同 `PLAYER` | 仅公开区正面牌（无任何私有手牌） | 同 `PLAYER` | **彻底剔除** | **彻底剔除** |
| **`Persona Agent`（NPC / AI 队友）** | 仅自身所在场景可见元素 | 仅公开区 + **该 Agent 自身手牌** | 仅自己已遇见过且公开的角色 | **彻底剔除**（仅注入该角色自己的 `personaSecret` 与亲历事件） | **彻底剔除** |

---

## 5. 4 大桌面原语与声明式规则 DSL

### 5.1 4 大通用桌面原语
1. **Board（棋盘与网格画布）**：
   - 支持 **自由比例底图**（导入本地 PNG / JPG / WebP 图片）与可选 **方格 / 六角网格**叠加；
   - 归一化坐标 `x, y ∈ [0, 1]`（电脑宽屏与手机竖屏天然对齐）；
   - 原生支持 `Token`（角色/NPC/物件/子地点）、`FogOfWar`（矩形/画笔擦除）、`SecretOverlay`（密室图层一键显隐）与 `Ping`（聚光灯波纹）。
2. **Card & Zone（卡牌、道具与牌堆）**：
   - `ZoneType`: `"DECK"`（牌库，仅显示张数） | `"HAND"`（绑定 `ownerSeatId`，仅本人可见正面） | `"TABLE"`（桌面自由坐标放置，可逐张翻转正反面 `faceUp`） | `"DISCARD"`（弃牌堆）；
   - `CardKind`: `"PLAYING"`（通用桌游牌） | `"EVENT"`（突发事件卡） | `"ITEM"`（道具/装备卡） | `"CLUE"`（线索/情报卡） | `"STATUS"`（状态/疯狂症状卡）。
3. **Dice & Check（骰子与检定器）**：
   - 通用表达式引擎（`1d100`, `3d6+2`, `2d20kh1` 等）+ CoC 7e 百分骰判级（支持 1~2 奖惩骰、房规/7e 标准切换、燃运）；
   - 支持 **检定请求弹窗（`PendingCheck`）**：DM 或 AI 发起检定后，对应玩家屏幕上直接弹出一键掷骰按钮，点击后由服务端真随机出目并结算。
4. **Actor & Counter（角色与数值条）**：
   - 通用键值属性表 `stats: Record<string, { cur: number; max?: number; visible: "public" | "owner" | "host" }>`；
   - CoC 团可放 `hp / mp / san / luck`，卡牌桌游可放 `hp / energy / gold / score`，零硬编码。

### 5.2 声明式效果积木 DSL（普通人可造、AI 也可安全生成）
为了既实现“自制桌游/即兴造道具”又避免任意代码注入风险，所有卡牌和道具效果均用 **白名单原子操作数组（`EffectOp[]`）** 描述：

```ts
export type EffectOp =
  | { op: "modify_stat"; target: "self" | "selected" | "all_players" | string; stat: string; delta: number | string }
  | { op: "roll_check"; target: "self" | "selected" | string; skill: string; difficulty?: "regular" | "hard" | "extreme"; onSuccess?: EffectOp[]; onFail?: EffectOp[] }
  | { op: "draw_card"; deckZoneId: string; toZoneId: string; count: number }
  | { op: "move_card"; cardId: string; toZoneId: string; faceUp?: boolean }
  | { op: "spawn_card"; template: CardDraft; toZoneId: string }
  | { op: "add_status"; target: string; status: string; durationRounds?: number }
  | { op: "reveal_fog"; shape: "circle" | "rect"; x: number; y: number; r?: number; w?: number; h?: number }
  | { op: "reveal_overlay"; overlayId: string }
  | { op: "play_sfx"; soundId: string }
  | { op: "log"; text: string; visibility?: "public" | "hostOnly" };
```

#### 规则包文件格式（`*.aikp.json`）
一套完整桌游或跑团模组就是一个可导入/分享的 JSON 包：
```json
{
  "schemaVersion": "1.0",
  "id": "coc-lite-snow-lodge",
  "name": "暴雪山庄 · 20 分钟微型克苏鲁",
  "genre": "trpg",
  "diceSystem": "coc7e",
  "statSchema": [
    { "key": "hp", "label": "体力", "default": 11, "max": 11, "visible": "public" },
    { "key": "san", "label": "理智", "default": 60, "max": 99, "visible": "public" }
  ],
  "budgetLimits": {
    "maxSingleDamage": 6,
    "maxSingleSanLoss": 8,
    "maxCardsPerTurn": 2,
    "maxAiGeneratedItemPower": 3
  },
  "decks": [],
  "boards": [],
  "personas": [],
  "knowledgeDocs": []
}
```

---

## 6. 统一提案管线（Proposal Pipeline）与热交接状态机

### 6.1 统一提案对象（`Proposal`）
无论是真人点名副驾，还是全自动 AI DM 控场，AI 的所有输出都先封装为统一的 `Proposal`：

```ts
export interface Proposal {
  id: string;
  source: "COPILOT" | "AI_DM" | "PERSONA_AGENT";
  createdAt: number;
  baseRev: number;                   // 生成时基于的房间版本号（用于过期检测）
  narrative?: string;                // 可编辑的旁白/台词正文
  actions: EngineAction[];           // 对应的确定性引擎操作列表（每项可单独勾选/编辑参数）
  validation: {
    ok: boolean;
    warnings: string[];              // 如“单次伤害超过规则包上限，已自动钳位至 6”
  };
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED";
}
```

- **在 `HUMAN_HOST` 模式（AI 副驾）**：
  - 房主手动点击 `✨ 帮我写一段` 或 `🃏 帮我造一张卡` → 生成 `Proposal(status="PENDING")` → 仅推送给 `HOST_DM` 屏幕审核。
  - `HOST_DM` 可修改 `narrative`、改卡片属性或取消勾选某条 `action` → 点 **「✓ 放行」** 才交给确定性引擎执行并广播；点 **「✕ 丢弃」** 直接作废。
- **在 `AI_AUTONOMOUS` 模式（全自动 AI DM）**：
  - 导演 Agent 生成 `Proposal` → 经过 `Guard` 校验并钳位数值预算 → 自动执行并产生新的 `rev` 事务快照 → 流式广播给全桌。
  - 若房主点击 **「↩ 撤销上一回合」**，服务端直接回滚至 `rev - 1` 的完整快照并通知全桌。

### 6.2 房主热交接状态机

```mermaid
stateDiagram-v2
  [*] --> HUMAN_HOST: 入口 A 开房（真人主持桌）
  [*] --> AI_AUTONOMOUS: 入口 B 开房（全自动 AI DM 局）

  HUMAN_HOST --> AI_AUTONOMOUS: 房主触发「移交给 AI DM」\n1) 撤销未决待审提案\n2) 房主降级为 PLAYER+ROOM_ADMIN\n3) 异步同步当前局面给记忆 Agent\n4) 重新下发裁剪后的玩家视角快照

  AI_AUTONOMOUS --> HUMAN_HOST: 房主触发「接管为真人主持」\n1) 中止正在流式生成的 AI 回合\n2) 房主升级为 HOST_DM\n3) 下发完整上帝视角 + 暗牌池快照\n4) AI 退回默认静默的点名副驾
```

---

## 7. Multi-Agent 主从编排设计与 Tool Calling 协议

本系统采用 **主从式编排（KP Agent → Sub-Agents）**：**KP Agent（导演主 Agent）是房间内唯一的顶层总控大脑**；所有 **AI 队友** 与 **关键 NPC** 子 Agent 均由 **KP Agent 统一创建、注入设定、按时机唤醒调用并归档**，而不是多个平级 Agent 无序抢话。

### 7.1 四类 Agent 的严格职责与调用边界

| Agent | 生命周期与触发方式 | 视野边界 | 允许调用的工具 |
| :--- | :--- | :--- | :--- |
| **KP Agent（导演主 Agent）** | 房间常驻顶层主 Agent：① `AI_AUTONOMOUS` 下自动控场；② `HUMAN_HOST` 下仅由真人 KP 点名唤醒 | 全知视野（`RoomState` + `kb:director_module` + `memory/director` + 暗牌池） | `narrate`, `request_check`, `spawn_card`, `deal_from_prep_pool`, `modify_stat`, `move_token`, `reveal_fog`, `reveal_overlay`, `play_sfx`, `search_knowledge`, **`spawn_persona_agent`**, **`invoke_persona_agent`**, **`retire_persona_agent`** |
| **子 Agent（AI 队友 / 关键 NPC）** | **完全由 KP Agent 动态创建与调用**：KP Agent 决定何时生成 AI 队友凑桌或让关键 NPC 入场、何时唤醒它行动、何时让它退场 | **物理级隔离沙箱**：调用时**绝不继承** KP Agent 的全知上下文，只能读 `kb:persona:<agentId>` + `memory/<agentId>` + 裁剪后的自身可见桌面与手牌 | `speak`, `play_card`, `request_self_roll`, `move_self_token`（结果回报给确定性引擎与 KP Agent，绝不能改他人数值或窥探暗牌） |
| **Guard（确定性护栏）** | 每次 `Proposal` 或子 Agent 动作落地前自动执行 | `Proposal` + `RulePack.budgetLimits` | 无（纯同步校验：检查 DSL 白名单、钳位数值上限、防止非法目标 ID） |
| **Async Background Agents（记忆官 + 预备造物师）** | 回合结束后的后台异步队列（**绝不阻塞前台回合**） | 近期日志 + 各 Agent 在场记录 + 规则包原语库 | `update_memory_summary`（分别更新 `director` 与各子 Agent 的独立记忆库）、`enqueue_prep_card`（往暗牌池预放 2~3 张候选卡） |

### 7.2 KP Agent 调度子 Agent 的完整闭环（隔离防穿帮）

```mermaid
sequenceDiagram
  participant PL as 真人玩家 / 真人 KP
  participant KP as KP Agent（全知主控）
  participant RT as 隔离运行时（Redactor + 独立 KB/Memory）
  participant Sub as 子 Agent（AI 队友 / NPC）
  participant Eng as 确定性规则引擎

  KP->>RT: 1. spawn_persona_agent(人设, 私有知识, 初始属性/手牌)
  RT->>Eng: 落账新席位/角色，创建 kb:persona:<id> 与 memory/<id>.json
  PL->>Eng: 2. 玩家发言 / 出牌 / 审讯 / 轮到 AI 队友回合
  Eng->>KP: 通知当前局势
  KP->>RT: 3. invoke_persona_agent(agentId, 触发情境)
  Note over RT,Sub: 强制上下文隔离：仅注入该子 Agent 自己的 KB + 亲历记忆 + 玩家裁剪视图
  RT->>Sub: 唤醒子 Agent 决策（流式输出）
  Sub-->>RT: 返回台词 + 受限动作（出牌 / 掷骰 / 移动自己）
  RT->>Eng: Guard 校验并确定性执行，同步广播全桌
  Eng-->>KP: 回传子 Agent 执行结果，由 KP Agent 决定收尾或下一轮推进
```

- **真人主持桌同样受益**：真人 KP 可点名让 KP Agent 帮自己 `spawn_persona_agent`（作为待审草案，点 ✓ 放行即生成 AI 队友/NPC），后续想让该 AI 队友行动时只需点一下他的席位/头像，即由 KP Agent 调度该子 Agent 出手。

### 7.3 核心 Tool Calling Schema 示例
```json
[
  {
    "name": "spawn_persona_agent",
    "description": "创建一个由 KP Agent 托管的 AI 队友或关键 NPC 子 Agent，并为其初始化独立知识库、独立记忆库与桌面角色/手牌",
    "parameters": {
      "type": "object",
      "properties": {
        "agentId": { "type": "string" },
        "roleType": { "type": "string", "enum": ["AI_ALLY", "KEY_NPC"] },
        "name": { "type": "string", "maxLength": 32 },
        "personaPrompt": { "type": "string", "description": "性格、口癖、行为准则" },
        "privateKnowledge": { "type": "array", "items": { "type": "string" }, "description": "写入 kb:persona:<agentId> 的专属背景与秘密" },
        "initialStats": { "type": "object" },
        "dealInitialHand": { "type": "integer", "minimum": 0, "maximum": 10 }
      },
      "required": ["agentId", "roleType", "name", "personaPrompt"]
    }
  },
  {
    "name": "invoke_persona_agent",
    "description": "在严格隔离的受限视野下唤醒指定 AI 队友或 NPC 子 Agent 发言、出牌或行动",
    "parameters": {
      "type": "object",
      "properties": {
        "agentId": { "type": "string" },
        "situation": { "type": "string", "description": "仅包含该角色在场可见的情境触发提示（严禁泄露幕后真相）" },
        "allowedActions": { "type": "array", "items": { "type": "string", "enum": ["speak", "play_card", "request_self_roll", "move_self_token"] } }
      },
      "required": ["agentId", "situation"]
    }
  },
  {
    "name": "retire_persona_agent",
    "description": "将已离场/退出的 AI 队友或 NPC 子 Agent 休眠归档（保留其记忆库以便后续重返）",
    "parameters": {
      "type": "object",
      "properties": {
        "agentId": { "type": "string" },
        "reason": { "type": "string" }
      },
      "required": ["agentId"]
    }
  },
  {
    "name": "search_knowledge",
    "description": "在当前团本原文与规则书中检索相关条目、房间描述、NPC 设定或规则条款",
    "parameters": {
      "type": "object",
      "properties": {
        "query": { "type": "string", "description": "检索关键词或问题" },
        "scope": { "type": "string", "enum": ["all", "module", "rules"] },
        "topK": { "type": "integer", "minimum": 1, "maximum": 8 }
      },
      "required": ["query"]
    }
  },
  {
    "name": "request_check",
    "description": "向指定玩家发起一次掷骰/技能检定弹窗（由程序真随机结算）",
    "parameters": {
      "type": "object",
      "properties": {
        "seatId": { "type": "string" },
        "skill": { "type": "string" },
        "difficulty": { "type": "string", "enum": ["regular", "hard", "extreme"] },
        "reason": { "type": "string" }
      },
      "required": ["seatId", "skill", "reason"]
    }
  },
  {
    "name": "spawn_card",
    "description": "即兴生成一张事件卡、道具卡或线索卡并放到指定区域（需符合规则包数值预算）",
    "parameters": {
      "type": "object",
      "properties": {
        "kind": { "type": "string", "enum": ["EVENT", "ITEM", "CLUE", "STATUS"] },
        "title": { "type": "string", "maxLength": 40 },
        "description": { "type": "string", "maxLength": 240 },
        "toZoneId": { "type": "string" },
        "faceUp": { "type": "boolean" },
        "effects": { "type": "array", "items": { "type": "object" } }
      },
      "required": ["kind", "title", "description", "toZoneId"]
    }
  }
]
```

### 7.4 分模型路由配置（BYOK）
用户可在房间设置中配置 **1 个主模型（强）+ 1 个快模型（轻/省）**（或全用同一接口）：
- `fastModel`：记忆压缩、暗牌池预备造物、路人 NPC、卡牌 JSON 结构化补全；
- `directorModel`：全自动 AI DM 控场叙事、关键核心 NPC 对话、点名式氛围描写。

---

## 8. 独立知识库（KB）与独立记忆库（Memory）架构

为了避免 Agent 越跑越失忆、越跑越慢、或者 NPC 穿帮说出“自己根本没见过的事”，本系统将 **静态知识库（Knowledge Base，只读事实）** 与 **动态记忆库（Memory Store，局内演进）** 彻底拆离，并按 **Agent 身份物理分域**：

### 8.1 分域静态知识库（`KnowledgeBase`，只读检索）
不同来源的文档按权限域独立建索引，每次检索只扫描该 Agent 有权访问的域：

| 知识域 | 存放内容 | 可访问对象 |
| :--- | :--- | :--- |
| **`kb:shared_rules`** | 规则书条款、桌游说明书、允许生成的卡牌/道具效果原语说明 | `HOST_DM`、导演 DM Agent、AI 队友 Agent |
| **`kb:director_module`** | 完整团本原文、幕后真相、密室机关、全部 NPC 秘密档案 | **仅 `HOST_DM` 与导演 DM Agent**（绝不对玩家与 NPC 暴露） |
| **`kb:persona:<agentId>`** | 单个 NPC / AI 队友的专属背景资料、秘密动机、口癖示例与专属知情范围 | **仅该 `agentId` 本身与 `HOST_DM`** |

- **零外部向量库依赖，开箱即用**：支持直接拖入 `.txt` / `.md` / `.docx` / `.pdf`，按标题自动切分为 `300~600 字` Chunk 并保留章节面包屑（如 `第二章 > 书房 > 密室机关`），采用 **中英文分词 + BM25 词频打分**（毫秒级、完全离线、0 Token 消耗）；
- **检索即证据**：KP 点 `🔍 搜团本` 或 Agent 调 `search_knowledge` 时，直接返回命中的原文切片与章节出处，不凭空编造设定，也绝不替 KP 越权做规则裁决。

### 8.2 独立动态记忆库（`MemoryStore`，按 Agent 隔离）
每个 Agent（1 个 `director` + 每个独立的 `persona:<agentId>`）都拥有自己专属的记忆文件（落盘在 `data/rooms/<roomId>/memory/<agentId>.json`），采用 **三层压缩结构**，既省 Token 又稳记细节：

```ts
export interface AgentMemory {
  agentId: "director" | string;         // "director" 或独立人格 ID
  rev: number;                          // 同步到的房间版本号（用于随撤销同步回滚）
  workingWindow: MemoryEvent[];         // L1 短期工作记忆：最近 8~12 条该 Agent 亲历的事件原文
  structuredFacts: {                    // L2 结构化实体记忆（按需精准注入 Prompt，极低 Token）
    knownLocations: Record<string, string>;   // 已知地点及现状
    knownClues: Record<string, string>;       // 已掌握线索
    relationships: Record<string, {           // 对各玩家/角色的印象、信任度与态度
      attitude: string;
      trust: number;                          // -5 ~ +5
      notes: string;
    }>;
    openThreads: string[];                    // 仅 director：尚未收束的伏笔与悬念
    personalGoals?: string[];                 // 仅 persona：该 NPC/队友当前的秘密目标与进展
  };
  episodicSummaries: Array<{            // L3 长期情节纪要：每 12~15 轮异步压缩成 1 段 150 字摘要
    fromRev: number;
    toRev: number;
    summary: string;
  }>;
}
```

### 8.3 两条关键工程保障
1. **在场过滤写入（防 NPC 穿帮）**：当房间产生新事件时，只有当时处于同一场景或直接参与该对话的 `Persona Agent` 才会把事件写入自己的 `workingWindow`；不在场的 NPC 记忆库里根本没有这条记录，彻底根除“千里眼穿帮”。
2. **随房间 `rev` 同步回滚（防时间线错乱）**：每次 `AgentMemory` 更新都会记录快照锚点；当房主执行 **「↩ 撤销上一回合」** 回退到 `targetRev` 时，服务端同步将所有 Agent 的记忆库裁剪/恢复到 `<= targetRev` 的状态，避免“桌面回退了但 AI 还记得刚才撤销的剧情”。
3. **KP 可视化审阅与微调**：在 `HUMAN_HOST` 模式下，KP 随时可以点开「记忆库」查看各 Agent 当前记住了哪些事实与好感度，发现偏差直接改一行字即可纠偏。

---

## 9. KP 端极简 AI 接入与操控界面设计

为确保 KP 上手零门槛、跑团零干扰，AI 相关界面严格遵守 **「3 步接入、日常只露 3 键、进阶全折叠」** 的设计原则：

### 9.1 首次接入：1 分钟极简配置弹窗（点顶栏 `✨ AI` 打开）

```text
┌──────────────────────────────────────────────────────────┐
│ ✨ AI 接入设置                                     [ ✕ ] │
├──────────────────────────────────────────────────────────┤
│ 1. 选择模型服务（点一下自动填地址与推荐模型）              │
│  [ DeepSeek ] [ Gemini ] [ 通义千问 ] [ 本地 Ollama ] [自定义] │
│                                                          │
│ 2. 填入你的 API Key（仅存本机，绝不发给玩家）              │
│  [ sk-************************************ ] [ ⚡ 一键测通 ] │
│  状态：● 已连通 · deepseek-chat · 延迟 380ms              │
│                                                          │
│ ▸ 进阶选项（默认折叠：单独指定快模型 / 自定义 Base URL）    │
├──────────────────────────────────────────────────────────┤
│ 3. 喂入知识库（可选：把规则书或团本拖进来即可秒搜）         │
│  ┌────────────────────────────────────────────────────┐  │
│  │  📚 拖入 .txt / .md / .docx / .pdf 文件，或点此选择 │  │
│  └────────────────────────────────────────────────────┘  │
│  • 守密人规则速查.md   [共享规则]  42 片段          [删除] │
│  • 暴雪山庄模组.docx   [仅导演可见] 68 片段         [删除] │
│                                                          │
│                          [ 取消 ]   [ 保存并启用 AI 副驾 ] │
└──────────────────────────────────────────────────────────┘
```

### 9.2 跑团中：极简常驻条（绝不占屏、绝不自动弹）
- **未开启 AI 副驾时**：顶栏只显示一枚低调的 **`✨ AI：关`** 按钮，桌面 100% 清爽，与纯手动桌游/跑团台无异。
- **开启 AI 副驾后**：在 KP 操作区右侧仅露出 **3 个点名按钮 + 1 个设置图标**：
  - **`🔍 搜团本`** → 弹出极简搜索框，输关键词 1 秒列出原文命中片段与章节，KP 自己看原文裁决；
  - **`✨ 写一段`** → 点一下（可选填一句提示如“推开地下室铁门”），流式生成氛围描写填入输入框，KP 改两字直接发；
  - **`🃏 造张卡`** → 输入一句话（如“给调查员一把只能用一次的旧怀表”），右侧滑出 1 张可编辑卡牌草案，KP 改完数值点 **`✓ 放行上桌`** 或 **`✕ 丢弃`**；
  - **`⚙`** → 打开 AI 设置 / 知识库管理 / 记忆库查看 / **「🔄 移交给全自动 AI DM」** 热交接入口。

### 9.3 手机/小屏友好
所有副驾交互均收在单个滑出抽屉内，避免多弹窗叠层；待审草案卡片底部永远只保留醒目的 **`✓ 放行`** 和 **`✕ 丢弃`** 两个主操作。

---

## 10. 实时联机 WebSocket 通信协议

所有客户端通过 `ws://<host>:<port>/ws?room=<roomId>&token=<sessionToken>` 接入，JSON 帧结构统一如下：

### 10.1 客户端 → 服务端（`ClientMessage`）
| `type` | 权限 | 说明 |
| :--- | :--- | :--- |
| `action` | `HOST_DM` / `PLAYER`（受权限校验） | 确定性桌面动作（拖棋子、出牌、翻牌、掷骰、提交检定、发发言/密语） |
| `copilot_summon` | 仅 `HOST_DM` | 点名触发副驾：`{ task: "search" \| "write" \| "create_card", prompt, contextRef? }` |
| `proposal_decide` | 仅 `HOST_DM` | 审核待审提案：`{ proposalId, decision: "approve" \| "reject", editedNarrative?, editedActions? }` |
| `handoff_mode` | `HOST_DM` / `ROOM_ADMIN` | 触发房主热交接：`{ targetMode: "HUMAN_HOST" \| "AI_AUTONOMOUS" }` |
| `director_note` | 仅 `ROOM_ADMIN`（AI 局） | 给全自动 AI DM 递高层节奏暗条：`{ text }` |
| `undo_rev` | `HOST_DM` / `ROOM_ADMIN` | 回退到指定版本快照：`{ targetRev }` |
| `talk_to_persona` | `PLAYER` / `HOST_DM` | 指定与某独立人格 NPC / AI 队友对话 |

### 10.2 服务端 → 客户端（`ServerMessage`）
| `type` | 说明 |
| :--- | :--- |
| `state_full` | 首次进房、断线重连或**热交接切换视角**时下发完整裁剪后状态 |
| `state_patch` | 每次 `rev` 递增下发轻量增量变更（JSON Patch / 局部实体更新）+ 最新 `rev` |
| `stream_start / delta / end` | 导演 Agent 或人格 Agent 的流式打字机文本片段（仅发给有权看见该消息的席位） |
| `proposal_created / updated` | 仅发给 `HOST_DM` 的副驾待审草案推送 |
| `search_result` | 仅发给 `HOST_DM` 的团本/规则书原文命中切片 |
| `ping_effect` | 瞬态桌面聚光灯波纹 / 音效触发信号 |

---

## 11. 与「跑团助手（LAN-coc-tool）」的宿主-插件挂载协议

`COC-AIKP` 是严格依赖宿主的插件，**不提供独立服务器启动入口**，必须通过 `LAN-coc-tool` 的通用插件宿主（`plugin-host.js`）加载：

### 11.1 插件清单（`plugin.json`）与宿主校验
- `plugin.json` 必须声明 `"requiresHost": "LAN-coc-tool"` 与 `"entry": "src/plugin.js"`；
- `src/plugin.js` 仅导出 `mountPlugin(hostApi)`，入口处强校验 `hostApi.hostId === 'LAN-coc-tool'`；若直接执行或缺失宿主上下文，直接报错拒绝启动；
- 前端页面加载时同样强校验 `/plugins/coc-aikp/api/info` 返回的宿主标识，禁止 `file://` 或无宿主独立打开。

### 11.2 共用宿主能力（零额外端口、实时共享状态）
- **共用 7788 端口与局域网 / Radmin 网络**：宿主将本插件挂载在 `/plugins/coc-aikp/*` 与 WebSocket `/plugins/coc-aikp/ws`，队友连上 KP 的 `http://IP:7788` 后即可从快捷进房页直达插件桌面；
- **共用 `%APPDATA%\跑团助手\plugins-data\coc-aikp\`**：所有桌面房间存档、知识库与 Agent 记忆库统一收归宿主用户数据目录（明文 API Key 绝不落盘）；
- **宿主房间直连同步**：通过 `hostApi.getHostRooms()` 与 `hostApi.getHostRoomSnapshot(roomName)`，一键将跑团助手当前已开播房间里的调查员卡与公开线索同步到 `COC-AIKP` 桌面（同时保留单卡 `__type: "coc-card"` JSON 导入）。

---

## 12. 安全、数值防崩与成本控制

1. **防作弊与隐私硬隔离**：所有手牌、暗牌与 `secret` 字段永不下发给无权客户端；WebSocket 鉴权复用房间密码 + 随机 `Session Token`。
2. **防 AI 数值崩坏**：
   - `Guard` 校验每张 AI 生成卡片的 `effects`：必须在 `EffectOp` 白名单内，单次伤害/扣 SAN/费用自动按 `RulePack.budgetLimits` 钳位并标出 `warnings`；
   - 禁止 AI 在单回合生成超过上限的卡牌数或擅自删除玩家角色。
3. **API Key 安全**：BYOK 模式下，房主的 API Key 仅存放在本机或仅随房间内存会话驻留，绝不广播给其他玩家，也不写入导出文件与战报。
4. **并发与防抖**：每个房间维护单线程串行队列处理 `Action` 与 AI 调度，避免双玩家同时抽牌/出牌引发竞态冲突；同一房间同一时刻只允许 1 个前台流式生成任务（可随时中止）。

---

## 13. 分阶段实施计划与 MVP 验收标准

| 阶段 | 核心交付 | 验收标准（拉朋友实测标准） |
| :--- | :--- | :--- |
| **Phase 1：联机桌面与双入口骨架** | `packages/protocol` + `packages/engine` + `packages/server` + `packages/web` 基础版；支持双入口开房、WebSocket 同步、4 大桌面原语（底图棋子、卡牌/私有手牌、骰子、数值条）与**房主热交接** | 2~3 人用电脑+手机浏览器通过链接进房，能同时拖棋子、发私有手牌（互相看不见对方手牌）、掷骰扣血，房主能中途切换真人/AI 模式且视角正确切换 |
| **Phase 2：造物台 + 团本原文检索** | 声明式效果积木解释器 + 制卡/规则包编辑台 + `.aikp.json` 导入导出 + 本地 BM25 规则/团本检索引擎 + 2 套内置样板包 | 导入一份 CoC 模组 `.txt/.docx`，点 `🔍 搜团本` 1 秒内命中对应房间段落；能自定义一张带扣血/抽牌效果的卡牌并在联机桌打出自动结算 |
| **Phase 3：Multi-Agent 闭环** | OpenAI 兼容 BYOK 接入 + 3 个点名式副驾按钮 + 全自动 AI DM Tool Calling + 1 个可插拔 AI 队友/NPC Agent + 后台异步记忆与暗牌池备卡 + 一键回滚 | 真人桌点名造卡→改数值→放行上桌；全自动局 3 人（或 2 人 + 1 AI 队友）完整跑完一局 20 分钟微型 CoC 密室，AI 全程不乱改数值、长局不失忆、房主不被剧透 |
| **Phase 4：跑团助手生态打通** | 导入 `LAN-coc-tool` 角色卡/团本、复用音效板与战报导出、支持嵌入 `LAN-coc-tool` 桌面端一键启动 | 可直接把 `LAN-coc-tool` 里的角色卡导入 `COC-AIKP` 开 AI 局，并一键导出精美 HTML 战报 |
