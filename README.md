# 腾讯广告路径树探索脚本

这个项目用于从一个已登录的腾讯广告投放端 URL 出发，基于可点击元素做安全 BFS 探索，输出“页面状态节点 + 点击边”的路径树 JSON。

## 1. 安装依赖

```bash
npm install
npm run install:browsers
```

如果本机已经安装 Chrome，也可以在运行命令时加 `-- --channel chrome`，减少 Playwright 下载浏览器的需要。

## 2. 扫码登录并保存登录态

```bash
npm run login -- --url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup"
```

脚本会打开一个可见浏览器窗口。扫码登录并确认进入投放端后，回到终端按 Enter，登录态会保存到 `adqq_auth_state.json`。

如果 `storageState` 登录态打开页面后总是空壳，优先使用持久 Chrome profile：

```bash
npm run login -- \
  --url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome \
  --user-data-dir outputs/adqq_chrome_profile
```

后续爬取时传入同一个 profile：

```bash
npm run crawl -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome \
  --user-data-dir outputs/adqq_chrome_profile
```

持久 profile 会保留比 `adqq_auth_state.json` 更完整的浏览器侧状态，包括 IndexedDB、sessionStorage、Service Worker 缓存等；`adqq_auth_state.json` 仍会被保存，方便排查和兼容旧流程。

## 3. 执行 BFS 探索

```bash
npm run crawl -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --max-depth 2 \
  --max-attempts-per-node 18 \
  --max-new-states-per-node 6 \
  --max-total-nodes 80
```

输出文件默认写入：

- `outputs/path_tree_<timestamp>.json`
- `outputs/path_tree_latest.json`

## 4. 使用 LLM Agent 排序候选

DeepSeek API 不要写进代码，也不要贴到聊天里。复制 `.env.example` 为 `.env`，然后填入：

```bash
DEEPSEEK_API_KEY=<your-deepseek-api-key>
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-v4-flash
```

开启 Agent：

```bash
npm run crawl -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome \
  --profile safe \
  --agent llm \
  --llm-model deepseek-v4-flash \
  --max-depth 4 \
  --max-attempts-per-node 24 \
  --max-new-states-per-node 8 \
  --max-total-nodes 300
```

Agent 只参与候选排序和降噪，不能覆盖规则安全门禁。保存、提交、发布、投放、付款、删除、最终创建等动作仍然会在规则层被阻断。

## 4.1 通过飞书叫你手机确认

适合在爬取遇到扫码、手机确认、人工选择时，让 Codex 通过飞书自定义机器人发一条手机通知。

在 `.env` 中配置：

```bash
FEISHU_BOT_WEBHOOK=https://open.feishu.cn/open-apis/bot/v2/hook/...
FEISHU_BOT_SECRET=
```

如果自定义机器人开启了签名校验，填入 `FEISHU_BOT_SECRET`。发送测试通知：

```bash
npm run notify:feishu -- \
  --title "Codex 需要你手机确认" \
  --message "请打开腾讯广告/飞书，在手机上完成当前确认，然后回到 Codex 继续。" \
  --level warning
```

带链接：

```bash
npm run notify:feishu -- \
  --title "需要打开页面" \
  --message "请在手机上查看并确认。" \
  --url "https://ad.qq.com/" \
  --level info
```

安全建议：先只做“通知/叫人”，不要让飞书直接执行本机命令。若要做飞书反向控制，应单独实现一个本地 bridge，并且只允许白名单动作，例如 `pause`、`resume`、`send-notification`、`approve-readonly-step`，不要开放任意 shell 或文件读写。

当前 Agent 是“当前节点动作判别器”，不是 Computer Use Agent。脚本负责历史树、回放、去重、状态签名和安全执行；LLM 每次只看当前节点的精简摘要和当前候选列表，输出短码 JSON：

```json
{"v":3,"items":[{"id":"c1","d":"k","q":9,"e":"branch","r":"s","p":1}]}
```

`d` 表示 keep/later/drop，`q` 是 0-9 优先级，`e` 是语义边类型，`r` 是风险码，`p` 表示是否应形成子节点。未返回的候选走脚本默认判断，这样可以避免长 JSON 被截断。

## 4.1 构建层级功能路径图

推荐先用 `dry-create + llm` 跑一轮。这个模式会允许进入“新建项目/新建广告/新建创意”这类配置向导，但会继续阻断提交、保存、发布、最终创建等终态动作：

```bash
npm run crawl -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome \
  --profile dry-create \
  --agent llm \
  --agent-env-file .env \
  --llm-model deepseek-v4-flash \
  --max-depth 5 \
  --max-create-flow-depth 3 \
  --max-attempts-per-node 32 \
  --max-new-states-per-node 8 \
  --max-total-nodes 300
```

如果 DeepSeek 接口不接受 `thinking` 字段，可以加：

```bash
--llm-thinking omit
```

可以先跑一次不访问腾讯广告网页的 agent smoke test，确认 `.env` 和 LLM JSON 输出正常：

```bash
npm run test:agent
```

如果仍然提示找不到 `DEEPSEEK_API_KEY`，请确认文件路径是：

```text
/Users/flovv/Documents/Playground/.env
```

爬取完成后，把原始点击树转成更适合 query 匹配的功能图：

```bash
npm run build:graph -- \
  --input outputs/path_tree_latest.json \
  --out outputs/function_graph_latest.json
```

`function_graph_latest.json` 会把一次状态跳转后的页面内容放进节点内，包括：

- `semanticPath`: 语义路径，例如 `AIM智能投放 > 项目 > 新建项目 > 推直播间`
- `elementCatalog.fields`: 当前节点内看到的字段/表单项
- `elementCatalog.options`: 当前节点内看到的 tab、radio、checkbox 等选项
- `elementCatalog.openableControls`: 可打开的选择器/弹窗入口
- `blockedActions`: 被安全门禁阻断的终态动作，例如 `提交并新建创意`
- `edges.edgeType`: `navigate`、`enter_wizard`、`select_branch`、`open_picker`、`expand_section` 等语义边类型

然后再构建 query 检索索引：

```bash
npm run build:index -- \
  --input outputs/path_tree_latest.json \
  --out outputs/path_index_latest.json
```

## 5. 构建路径索引并测试 query 匹配

爬取完成后，把路径树转成 query 可检索的路径文档库：

```bash
npm run build:index -- --input outputs/path_tree_latest.json --out outputs/path_index_latest.json
```

本地做一次关键词召回 smoke test：

```bash
npm run query:index -- --query "如何进入表单组件管理入口" --top-k 10
```

## 6. 不依赖 LLM 的全功能路径攻关流程

点击 BFS 不应该是唯一来源。更推荐三段式：

### 静态路径发现

只读抓取 network/storage/bundle 里的菜单、路由、权限缓存痕迹：

```bash
npm run capture:static -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome
```

输出：

- `outputs/static_paths_latest.json`

### 强规则 safe 爬取

结合可见内部 href/route 候选，并对安全内部链接优先使用 `goto`：

```bash
npm run crawl -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome \
  --profile safe \
  --agent off \
  --href-discovery visible \
  --prefer-href-goto \
  --max-depth 4 \
  --max-attempts-per-node 32 \
  --max-new-states-per-node 10 \
  --max-total-nodes 300
```

### 创建流程 dry-run

专门补“只有进入新建流程后才出现”的功能选项：

```bash
npm run crawl -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome \
  --profile dry-create \
  --agent off \
  --href-discovery visible \
  --max-depth 6 \
  --max-create-flow-depth 3 \
  --max-attempts-per-node 36 \
  --max-new-states-per-node 10 \
  --max-total-nodes 500
```

### 合并索引

把 BFS 路径和静态路径合成 query path index：

```bash
npm run build:index -- \
  --input outputs/path_tree_latest.json \
  --static-input outputs/static_paths_latest.json \
  --out outputs/path_index_latest.json
```

看覆盖报告：

```bash
npm run analyze:tree -- --input outputs/path_tree_latest.json --top 30
```

## 关键设计

- 节点表示页面状态，包含 URL、标题、结构化状态、可点击元素列表和状态签名。
- 边表示一次点击动作，重复状态会标记为 `duplicate_skipped`，不会连回旧节点形成环。
- SPA 状态恢复使用 `actionPath` 回放：每次探索子节点前都从根 URL 重新进入，然后按路径点击恢复到目标状态。
- 节点预算拆分为 `max-attempts-per-node` 和 `max-new-states-per-node`，避免重复状态耗尽有价值入口的发现额度。
- 实际点击队列会按动作语义去重；节点 metadata 仍保留完整候选列表，避免重复 DOM 命中挤掉 `短直双开`、`更多设置`、`请选择视频号` 这类入口。
- 检测到弹窗/浮层时，只探索浮层内部的安全候选；没有安全候选则作为叶子节点。
- 默认过滤删除、保存、提交、充值、发布、授权等可能产生写入或危险行为的按钮；`dry-create` 只允许进入新建流程查看配置，不允许最终创建。
- 候选会带上 `intent/risk/decisionReason`，方便后续接入 LLM 或规则 Agent 做点击优先级与风险判断。

## 常用参数

```text
--auth adqq_auth_state.json          登录态文件
--out outputs/path_tree.json         指定输出文件
--headed                            以可见浏览器运行，便于观察
--channel chrome                    使用本机 Chrome
--max-depth 2                       最大 BFS 深度
--max-attempts-per-node 18          每个节点最多尝试多少候选点击
--max-new-states-per-node 6         每个节点最多发现多少个新状态
--max-total-nodes 80                全局最多节点数
--same-host ad.qq.com               只探索指定 host，可传多次
--profile safe                      安全探索，默认禁止新建/创建/添加等入口
--profile dry-create                允许进入新建流程查看选项，但阻断保存/提交/发布/最终创建
--max-create-flow-depth 3           dry-create 模式下创建流程内部最多继续探索几跳
--agent off|llm                     是否启用 LLM 候选排序 Agent
--agent-env-file .env               本地环境变量文件
--llm-base-url https://api.deepseek.com
--llm-model deepseek-v4-flash
--llm-api-key-env DEEPSEEK_API_KEY
--llm-thinking disabled|enabled|omit
--agent-cache outputs/agent_cache.json
--href-discovery off|visible|all      是否把内部 href/route 属性作为静态路由候选
--prefer-href-goto                    对安全内部链接优先用 goto 而不是鼠标点击
```

## 探索 profile

### safe

默认模式。适合全站长期爬取，禁止点击任何可能写入或改变业务状态的候选，包括新建、创建、添加、保存、提交、发布、投放、充值、授权等。

### dry-create

用于补足“功能只在新建流程里出现”的路径，例如新建项目后才能看到推广目标、短直双开、推商品、推直播间等选项。

这个模式只允许从普通页面进入创建流程；一旦进入流程，脚本会：

- 标记节点 `inCreateFlow=true`
- 限制创建流程内部最大深度
- 继续阻断保存、提交、发布、确认、创建创意、创建广告、开始投放等终态动作
- 继续允许 tab、单选项、下拉/展开、下一步等非终态页面变化

示例：

```bash
npm run crawl -- \
  --start-url "https://ad.qq.com/atlas/70296195/overview/index?type=smart_delivery_display&tab=adgroup" \
  --channel chrome \
  --profile dry-create \
  --agent llm \
  --max-depth 5 \
  --max-create-flow-depth 3 \
  --max-attempts-per-node 24 \
  --max-new-states-per-node 8 \
  --max-total-nodes 300
```
