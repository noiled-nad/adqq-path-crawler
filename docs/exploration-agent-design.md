# 路径探索 Agent 设计

目标不是让 LLM 直接接管浏览器乱点，而是把路径探索拆成“机械可验证的爬虫内核”和“可解释的候选决策 Agent”。

## 为什么需要 Agent

纯 BFS 会遇到几个问题：

- 回点：不同位置出现相同一级导航，会反复尝试，虽然能去重，但浪费预算。
- 低价值点击：账户信息、日报提醒、托管提示、客服、帮助、空链接会挤占候选。
- 弹窗遮挡：弹窗出现后，背景元素仍在 DOM 里，但实际不可点。
- 创建流程：很多关键配置只在“新建项目/新建广告/新建创意”的中间页出现，但不能真的提交创建。
- 语义跳跃：用户 query 里的“表单组件”不一定出现在上级导航文案里，需要跨层级理解“资产 -> 组件管理 -> 营销组件”。

## 推荐架构

```text
Snapshot Collector
  -> Candidate Extractor
  -> Rule Safety Gate
  -> LLM/Heuristic Ranker
  -> BFS Executor
  -> State Deduper
  -> Path Tree Store
  -> Query Matcher
```

爬虫内核负责：

- 登录态复用
- SPA 状态回放
- 点击执行
- 状态签名
- 重复状态去重
- 输出路径树

Agent 负责：

- 判断候选 intent：navigation、tab、filter、overlay_option、create_entry、terminal_mutation
- 判断语义边 edgeType：navigate、enter_wizard、select_branch、open_picker、open_modal、expand_section、advance_step
- 判断目标节点 nodeRole：page、wizard_entry、wizard_branch、wizard_step、modal、picker、setting_panel
- 判断候选 value：高价值入口、低价值噪音、回到父级、重复一级导航
- 给候选排序，而不是直接执行点击
- 对不确定候选给出 `defer` 或 `needs_human_review`

## 节点与边的定义

不要用“URL 是否变化”决定是否建边。投放端是复杂 SPA，很多关键状态都发生在同一个 URL 下。

推荐定义：

- 节点：一次可解释的业务状态，包含 URL、标题、语义路径、页面上下文、字段目录、选项目录、可打开控件、被阻断的终态动作。
- 边：用户做了一个动作，并导致有意义的状态变化，例如进入向导、切换投放模式、打开选择器、展开高级设置。
- 节点内 metadata：当前状态下看到的字段、按钮、radio/tab/checkbox、弹窗入口、blocked actions。

因此，“推直播间 / 推商品 / 短直双开”应是“新建项目”下的同级分支节点；而“出价、项目日预算、定向人群”这类表单项应优先存在节点的 `elementCatalog.fields` 中。只有当点击某个配置项会显露新的功能上下文时，才升格为子节点。

边类型建议：

```text
navigate              普通页面/模块导航
enter_wizard          进入新建/编辑向导，例如新建项目
select_branch         切换核心业务分支，例如推直播间/推商品/短直双开
select_tab            普通 tab 切换
open_picker           打开资产/视频号/商品/转化等选择器
open_modal            打开普通弹窗
expand_section        展开更多设置/高级设置
advance_step          下一步/继续/返回等流程推进
blocked_terminal_write 提交/保存/发布/最终创建，记录但不点击
```

## 安全分层

### Level 0: 永久阻断

任何模式都不点击：

- 删除、移除、清空
- 保存、提交、确认、确定、完成
- 发布、投放、开始投放
- 支付、充值、付款、购买
- 授权、解绑、绑定
- 创建创意、创建广告、创建计划、立即创建

### Level 1: 普通安全探索

允许：

- 一级/二级导航
- tab
- 展开/收起
- 查看/详情/列表
- 非写入型工具页入口

### Level 2: dry-create 探索

只在显式开启 `--profile dry-create` 时允许：

- 新建项目
- 新建计划
- 新建广告
- 新建创意

进入创建流程后，节点标记 `inCreateFlow=true`，并限制 `maxCreateFlowDepth`。创建流程内部只允许探索页面状态变化，例如推广目标、模式切换、tab、下拉、下一步；终态写入按钮仍然被 Level 0 阻断。

## 弹窗策略

弹窗出现时，路径树应该把弹窗视为新的页面状态：

- 节点记录 `hasOverlay=true`
- 只采集弹窗内部候选
- 背景元素即使存在于 DOM，也不进入候选
- 弹窗内部无安全候选时，节点成为叶子节点
- 关闭按钮默认不作为高价值边，但可以用于恢复时的清理动作

对于小型反馈/引导/日报浮层：

- 不作为业务节点
- 自动隐藏或关闭
- 不进入路径树

## LLM 应该如何接入

建议把 LLM 用在“当前节点候选判别”上，而不是让它直接操作浏览器，也不让它背整棵历史树。

核心形式是：

```text
decision = f(current_node_summary, candidate_summary)
```

脚本继续负责：

- 历史树构建
- actionPath 回放
- URL / signature / functionKey 去重
- 安全门禁
- 点击执行
- 节点预算和队列顺序

LLM 只回答当前候选是否值得点、风险是什么、语义边是什么。这样 prompt 很短，也不会因为输出完整 JSON 数组而被截断。

当前本地实现使用 OpenAI-compatible Chat Completions：

- 默认 base URL: `https://api.deepseek.com`
- 默认模型: `deepseek-v4-flash`
- 默认开启 JSON Output: `response_format: {"type":"json_object"}`
- 默认 `thinking.type=disabled`，用于低延迟候选分类；如果供应商接口不接受该字段，可以用 `--llm-thinking omit`
- 默认最多给 LLM 前 18 个候选；如果输出截断，会缩小候选批次重试，最终失败则回退到启发式排序

参考 DeepSeek 官方文档：

- https://api-docs.deepseek.com/
- https://api-docs.deepseek.com/guides/json_mode
- https://api-docs.deepseek.com/guides/thinking_mode

输入：

```json
{
  "n": {
    "route": "ad.qq.com/atlas/.../adgroups-add?hasQuery",
    "title": "腾讯营销 - 新建项目",
    "mode": "create",
    "depth": 1,
    "overlay": "none",
    "h": ["项目", "项目设置"],
    "tabs": ["推直播间"],
    "fields": ["推广产品", "转化", "出价"],
    "opts": ["推直播间", "推商品", "短直双开"]
  },
  "c": [
    {"id": "c1", "t": "推商品", "k": "div", "a": "click", "href": "", "r0": "s", "e0": "branch", "q0": 8, "o": 0, "y": "upper"},
    {"id": "c2", "t": "提交并新建创意", "k": "button", "a": "click", "href": "", "r0": "s", "e0": "unk", "q0": 4, "o": 0, "y": "lower"}
  ]
}
```

输出：

```json
{"v":3,"items":[{"id":"c1","d":"k","q":9,"e":"branch","r":"s","p":1},{"id":"c2","d":"d","q":0,"e":"low","r":"unsafe","p":0}]}
```

短码含义：

```text
d: k|l|d = keep / later / drop
q: 0..9 候选探索价值
e: nav|wiz|branch|tab|modal|picker|perm|expand|step|filter|low|unk
r: s|dry|perm|low|unsafe
p: 1|0 是否应形成子节点
```

未返回的候选沿用脚本默认判断；不要让模型输出 `reason`、`notes`、完整 DOM、历史路径、已知 URL、完整 bodyText 或全量树。执行器仍然只执行通过安全门禁的候选。LLM 的 `r=s` 不能覆盖规则层的永久阻断。

## 查询匹配

路径树建好后，不建议直接用 query 对当前页面逐步探索。更稳的方式是：

1. 离线爬取路径树
2. 给每个节点生成短标签、关键词、同义词和功能摘要
3. query 与节点做向量召回
4. 用 LLM 对候选路径重排
5. 输出用户可读路径，例如：`资产 -> 组件管理 -> 营销组件 -> 表单组件`
