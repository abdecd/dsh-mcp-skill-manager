# dsh-mcp-skill-manager

DeepSeek Harness (DSH) Web 插件：在输入框右侧（模型选择器左侧）添加管理入口，直观展示并即时开关当前会话的项目级与全局级 MCP 和 Skills，支持点击卡片直接在操作系统文件管理器中打开对应目录。

---

## ✨ 功能特性

- 🎯 **聊天框无缝集成**：挂载于聊天输入框右侧工具栏（`conversation.input.right`），紧邻模型选择器，随用随开。
- ⚡ **即时生效的开关控制**：
  - **Skills 开关**：开启时位于 `skills` 目录，关闭时即时移入同级 `skills-disable` 目录，避开 DSH 检索规则，无需重启即刻启停。
  - **MCP 开关**：
    - **项目级 MCP**：自动探测当前项目中的 `.agents/mcp.json`、`.dsh/mcp.json` 或根目录 `mcp.json`。仅在所属项目的会话作用域挂载；普通模式的工具列表和 PTC 的 Code Mode 绑定目录都不会看到其他项目的 MCP。关闭时写入 `disabled: true` 并卸载本项目会话的连接。
    - **全局与 Profile 级 MCP**：支持用户级通用配置 `~/.agents/mcp.json` 与 DSH 补丁 `~/.dsh/cordis.patch.yml`，修改时即时落盘与切换 `disabled: true` 属性。
- 📂 **点击直接打开对应文件夹**：
  - 点击列表中的任意 Skill，直接唤起系统默认文件管理器（macOS Finder / Windows 资源管理器 / Linux 文件管理器）打开该技能目录或所在文件夹。
  - 点击任意 MCP 项，直接在文件管理器中打开其配置文件所在目录（项目级打开当前项目目录，全局级打开 `~/.dsh`）。
  - 开关按钮带有防冒泡机制，切换状态不会误触打开文件夹。
- 🔍 **分类与关键词检索**：支持按关键字即时过滤，可切换全部、Skills、MCP 和内置工具四个标签。
- 📐 **与官方交互一致的 Popover 气泡**：贴合输入框自动计算弹出位置（上浮/下沉），无遮罩阻塞，支持点击外部区域或按下 `Esc` 键自动收起。
- 层次清晰：严格优先展示**当前项目（Project）**资源，再展示**全局（Global）**资源。

## 扩展管理与工具模式

> DSH 0.3.0-rc.1：支持 Native 和 PTC 预设的混合模式。插件使用宿主的工具执行和审批流程，通过内部 `selectBaseRoot` 读取继承的工具注册表。如果宿主不提供该接口，或预设使用自定义注册表，则保留宿主原有行为，不接管模式。

点击输入框右侧的 **扩展管理**。和 `game-hub` 一样，「全部」汇总 Skills 和 MCP，「内置工具」单独列出当前会话注册的 DSH 工具。标签括号显示「已激活数/总数」，搜索时只统计匹配的条目。项目、Profile 和全局资源通过行内标签区分。

Skills 行保留启停开关，点击名称可以打开目录。MCP 服务与内置工具行在开关左侧提供三个模式按钮。选中的按钮高亮，鼠标悬停可查看名称。MCP 的设置应用于该服务的全部工具。

| 按钮 | 模型如何调用 |
| --- | --- |
| ⚡ 直接调用 | 从下一次模型请求开始，直接看到并调用工具。 |
| ◷ 按需加载 | 上下文中的 `<available-deferred-tools>` 列出当前步骤可加载的工具名。模型可调用 `tool_search` 按名称加载或按关键词搜索，命中的工具从下一步起可直接调用。 |
| `</>` Code Mode | 运行时上下文只注入当前步骤的 `<available-codemode-tools>` 名字目录，列出全部可用的 Code Mode 绑定名（含内置工具和 MCP，不含辅助函数 `mcp_catalog`），不再向提示词注入 SDK/schema 声明。模型在 `run_code` 中仅通过 `tools` 调用绑定：可用 `mcp_catalog` 按名称查看输入输出，或按关键词搜索（内置与 MCP 绑定都可查）。 |

普通预设默认直接调用，PTC 预设默认通过脚本调用。在两种会话里都可以混合使用三种模式。`skill`、`tool_search` 和 `run_code` 本身是直接入口；图片和视频读取工具支持直接调用或按需加载。为已启用的内置工具或 MCP 服务选择按需加载或 Code Mode 时，会自动开启对应的 `tool_search` 或 `run_code`。关闭工具后会保留所选模式，再次启用时也会开启所需入口。在普通模式下显式开启 `run_code`，也可以使用脚本做纯计算。

MCP 模式保存在服务原配置的 `exposure` 字段中，取值为 `direct`、`deferred` 或 `codemode`。内置工具设置保存在会话项目的 `.agents/tools.json`，按工具名记录 `exposure` 和 `disabled`。同项目的活跃会话同步更新，重新打开会话也会读取设置。例如：

```json
{
  "tools": {
    "read": { "exposure": "direct" },
    "web_fetch": { "exposure": "codemode" },
    "write": { "disabled": true }
  }
}
```

在 `run_code` 里可按名称或描述搜索，也可以传入完整工具名查看输入和输出结构。`mcp_catalog` 同时检索内置工具和 MCP 的 Code Mode 绑定；目录每页最多 16 项，使用 `nextOffset` 翻页。`run_code` 的工具描述会说明：只能通过 `tools` 调用绑定、动态名称（如带连字符的 MCP 工具）使用方括号、用 `inspect` 查看选中的结果。

```ts
const { tools: matches } = await tools["mcp_catalog"]({ query: "weather" })
if (matches.length) inspect(await tools["mcp_catalog"]({ name: matches[0].name }))
inspect(await tools["demo-tool"]({ key: "value" }))
```

在插件的 Web Profile 配置中设置 `codeMode: false` 会停用扩展的模式管理，交回 DSH 预设处理工具调用。

## 🛠️ 项目级 MCP 配置规范

支持通用 Agents 规范与 DSH 规范，优先推荐在项目根目录创建 `.agents/mcp.json`（同时也兼容 `.dsh/mcp.json` 或根目录 `mcp.json`）：

```json
{
  "mcpServers": {
    "project-db-tools": {
      "command": "node",
      "args": ["./scripts/db-mcp.js"]
    },
    "project-script": {
      "command": "./bin/my-tool",
      "disabled": true
    }
  }
}
```

- **未激活时不挂载**：带有 `"disabled": true` 的服务在会话中不会拉起子进程，也不会将其工具暴露给模型上下文。
- **会话级连接**：在项目根目录打开会话时才挂载；只打开管理面板不会启动 MCP。同一项目有多个活跃会话时，各会话各有一条连接。只对可信项目启用 MCP，`stdio` 会执行项目配置指定的本地命令。
- **UI 即时启停**：在 Web 界面点击开关即可即刻热重载，并自动回写持久化到 `mcp.json`。
- **开箱即用**：与 Cursor、Roo Code、Claude Code 等生态的项目级配置格式保持一致。

## 📦 安装指南

### 方式一：从 GitHub / npm 直接安装

如果无需修改源码，可以直接使用 DSH CLI 一键安装：

```bash
# 从 GitHub 仓库安装
dsh plugin --profile web add github:abdecd/dsh-mcp-skill-manager
```

重启 DSH Web 即可生效：

```bash
dsh web
```

---

### 方式二：本地克隆与开发安装（推荐）

如果你克隆了本仓库，直接在项目根目录下即可通过 `dsh plugin` 一键链接安装：

```bash
# 1. 克隆本仓库
git clone https://github.com/<your-username>/dsh-mcp-skill-manager.git
cd dsh-mcp-skill-manager

# 2. 安装依赖并编译构建
pnpm install
pnpm run build

# 3. 链接安装至 DSH Web Profile（推荐使用 link:. 保持本地热更新）
dsh plugin --profile web add link:.
```

安装后启动或重启 DSH 服务即可：

```bash
dsh web
```

---

## 🛠️ 目录与管理规范

### 1. Skills 目录扫描规则

插件会自动扫描以下位置的 Skills：

- **项目级（Project Scope）**：
  - `<项目根目录>/.dsh/skills` 与 `<项目根目录>/.dsh/skills-disable`
  - `<项目根目录>/.agents/skills` 与 `<项目根目录>/.agents/skills-disable`
- **全局级（Global Scope）**：
  - `~/.dsh/skills` 与 `~/.dsh/skills-disable`
  - `~/.agents/skills` 与 `~/.agents/skills-disable`

> 💡 **启停逻辑**：停用某技能时，该技能目录或 `.md` 单文件会被平移到对应的 `skills-disable` 目录中；开启时移回 `skills`。
>
> 此面板只管理上述磁盘目录，不是模型实际收到的完整 Skill 目录。DSH Web 自带的 `office`、`office-docx`、`office-pptx`、`office-xlsx`，以及其他插件或预设提供的 Skill 不在此面板内。旧会话也可能保留先前的目录提示；排查当前实际可用列表时，请用同一项目的新会话对照。

如果不想让 Web 注入自带的 Office Skills，可在 `~/.dsh/profiles/web/cordis.patch.yml` 加入下面的顶层条目，重启 Web 后用新会话验证：

```yaml
- id: skill-office
  disabled: true
```

### 2. MCP 配置规则

- **活跃 Profile MCP**：自动感知宿主 `profileContext`，优先读取并修改活跃 Profile 的 `cordis.patch.yml`（如 `~/.dsh/profiles/web/cordis.patch.yml`）。
- **全局 MCP**：读取并修改全局 `~/.dsh/cordis.patch.yml`。
- 启用时移除 MCP 配置项中的 `disabled: true` 字段；停用时使用 AST 精确写入 `disabled: true`，严格保留未知字段与注释。
- 服务端派生严格的白名单路径保护，严禁任意路径写入。

---

## 🔍 兼容性与静态验证说明

- **项目 MCP 运行时验证**：DeepSeek Harness `0.2.2-rc.5`，使用原生 Agent 作用域挂载；已验证普通模式工具声明与 PTC Code Mode 绑定目录隔离。
- **开发验证**：`pnpm run build`、`pnpm run typecheck`、`pnpm test`。

---

## 💻 本地开发与测试

```bash
# 启动构建产物生成
pnpm run build

# 运行自动化测试
pnpm test

# 代码类型检查
pnpm run typecheck
```

---

## 📄 开源许可

[MIT](./LICENSE)
