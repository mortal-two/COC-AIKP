# COC-AIKP · 跑团助手 AI 主持与桌游造物台插件

<p>
  <a href="https://github.com/mortal-two/LAN-coc-tool"><b>🏠 主项目：跑团助手 (LAN-coc-tool)</b></a> ·
  <a href="https://github.com/mortal-two/LAN-coc-tool/releases/latest"><b>⬇ 下载跑团助手主程序</b></a> ·
  <a href="docs/ARCHITECTURE.md"><b>📐 架构与协议文档</b></a>
</p>

> **重要说明（宿主依赖）**：`COC-AIKP` 是主项目 **[跑团助手 · COC 小工具 (`LAN-coc-tool`)](https://github.com/mortal-two/LAN-coc-tool)** 的**专属扩展插件，不能独立运行**。  
> 使用前请先下载并启动主项目 [LAN-coc-tool](https://github.com/mortal-two/LAN-coc-tool)（要求版本 `>= 1.2.0`）。本插件通过 `plugin.json` 挂载到主项目内置的同步服务器（默认端口 `7788`，挂载路径 `/plugins/coc-aikp/`），与主项目共用局域网 / Radmin 网络、用户数据目录以及在线房间状态。

---

## 🔗 与主项目「跑团助手 (`LAN-coc-tool`)」的关系

- **主项目仓库**：[https://github.com/mortal-two/LAN-coc-tool](https://github.com/mortal-two/LAN-coc-tool)
- **主程序下载**：[GitHub Releases 最新版（Windows / macOS）](https://github.com/mortal-two/LAN-coc-tool/releases/latest)
- **为什么依赖主项目运行**：
  - **零额外端口与组网复用**：直接挂载在主项目内置 `7788` 同步服务器上，免开新端口、免重配防火墙；队友在主项目 `http://KP_IP:7788` 快捷进房页就能直接看到并进入本插件；
  - **实时数据互通**：可直接读取主项目当前已开播的跑团房间，一键同步在场调查员卡与公开线索，也兼容主项目导出的单卡 JSON（`__type: "coc-card"`）；
  - **统一数据托管**：本插件的桌面房间存档、知识库与 Agent 记忆库统一存放在主项目数据目录的 `plugins-data/coc-aikp/` 下（明文 API Key 绝不落盘）。

---

## ✨ 核心特性

1. **双入口模式 + 局中房主热交接**
   - **🎭 真人主持桌**：人类 KP 掌管全局视角；AI 副驾**默认关闭、永不自动弹窗、不替 KP 自动裁决**，点名时仅提供 `🔍 搜团本`、`✨ 写一段`、`🃏 造张卡` 三个极简入口，且全部需 KP 审核放行。
   - **🤖 全自动 AI DM 局**：全员（含房主）均为**物理级防剧透纯玩家视角**，房主仅保留无剧透运维（递暗条 / 一键撤销 / 推进一拍）。
   - **🔄 双向热交接**：局中可随时在「真人主持 ↔ 全自动 AI DM」之间无缝切换并立即重算视野裁剪。
2. **KP Agent 主从编排 + 每个 Agent 独立知识库与记忆库**
   - **KP Agent（总导演）** 负责控场，并按需动态创建、调度与退场子 Agent（**AI 队友 / 关键 NPC**）。
   - 每个 Agent 拥有**物理隔离的静态知识库**（`shared_rules` / `director_module` / `persona:<id>`，离线中文/英文 BM25 检索，零外接向量库）与**独立三层动态记忆库**（在场过滤 + 随桌面「撤销」同步回滚）。
   - 子 Agent 绝不继承 KP Agent 的上帝视角或团本真相。
3. **极简 KP 模型接入**
   - 一键选择 DeepSeek / Gemini / OpenAI / 通义千问 / 本地 Ollama / 自定义 → 填 1 个 API Key → `⚡ 一键测通`；未填 Key 时支持离线演示模式，开箱即可体验全流程。

---

## 🚀 安装与使用方式

1. **先安装并打开主项目**：前往 **[跑团助手 (`LAN-coc-tool`) Releases](https://github.com/mortal-two/LAN-coc-tool/releases/latest)** 下载安装并启动主程序（或参考 [主项目仓库](https://github.com/mortal-two/LAN-coc-tool) 本地启动）。
2. **在主项目中挂载本插件**：在跑团助手启动页底部点击 **「🧩 插件管理」** → 点击 **「+ 加载本地插件目录」**，选择本插件目录（包含 `plugin.json`）。
3. **启动插件桌面**：点击插件右侧的 **「打开插件 →」**，主项目会自动通过内置 `7788` 同步服务器挂载并打开 `/plugins/coc-aikp/`。
4. **邀请队友联机**：局域网 / Radmin 队友直接打开 KP 发来的邀请链接（`http://KP_IP:7788/plugins/coc-aikp/?room=XXXX`），或从主项目的 `http://KP_IP:7788` 快捷进房页底部一键进入即可。

---

## 📁 目录结构

```text
COC-AIKP/
├─ plugin.json                 # 跑团助手插件清单（声明 requiresHost: "LAN-coc-tool"）
├─ docs/ARCHITECTURE.md        # 完整架构与协议设计文档
├─ src/
│  ├─ plugin.js                # 唯一插件入口 mountPlugin(hostApi)（禁止独立执行）
│  ├─ ws-lite.js               # 零依赖 RFC 6455 WebSocket 升级工具
│  ├─ engine/                  # 骰子、牌堆、DSL 与 Guard 钳位、物理防剧透裁剪、房间状态机
│  ├─ agents/                  # 隔离知识库、三层同步回滚记忆库、OpenAI 兼容接入、KP Agent 编排器
│  ├─ presets/                 # 暴雪山庄（微型 CoC）与酒馆乱斗（通用卡牌）预设
│  └─ web/                     # 插件前端页面（启动时强制校验主项目宿主身份）
└─ tests/aikp.test.js          # 引擎、隔离、编排与宿主挂载集成测试
```

## 🧪 运行插件自检测试

```bash
npm test
```

> 详细架构与协议设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；主项目使用指南见 [LAN-coc-tool](https://github.com/mortal-two/LAN-coc-tool)。
