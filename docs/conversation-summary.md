# Tencent Ads Path Crawler Conversation Summary

Date: 2026-06-14

## Goal

Build a local crawler that can explore Tencent Ads (`ad.qq.com`) paths from a logged-in browser state and produce a reusable path tree / function graph for matching "where is this feature?" queries.

The crawler should safely discover:

- ordinary page/module navigation
- SPA state changes under the same URL
- tab/branch changes
- picker/dropdown/modal states
- create-flow configuration screens
- blocked terminal actions such as submit/save/publish/final create
- permission boundaries such as authorization entry points

It must not actually submit, save, publish, create, delete, recharge, authorize, or perform other write actions.

## Current Architecture

The current design is not a full Computer Use Agent. It is split into:

```text
Crawler core:
  login state reuse
  snapshot collection
  candidate extraction
  rule safety gate
  action replay
  click execution
  state signature / dedupe
  path tree persistence

LLM agent:
  current-node candidate classifier
  short JSON ranking output
```

The LLM only sees a compact current-node summary plus compact candidates. It does not receive or manage the full tree, known URLs, signatures, full body text, or action history.

## LLM Contract

Prompt version:

```text
candidate-ranker-v3-markov-shortcodes
```

The LLM returns sparse short-code JSON:

```json
{"v":3,"items":[{"id":"c1","d":"k","q":9,"e":"branch","r":"s","p":1}]}
```

Codes:

```text
d: k|l|d = keep / later / drop
q: 0..9 value
e: nav|wiz|branch|tab|modal|picker|perm|expand|step|filter|low|unk
r: s|dry|perm|low|unsafe
p: 1|0 promote to child node
```

This fixed prior DeepSeek JSON truncation issues caused by long schemas and too many per-candidate fields.

## Important Safety Rules

Permanent write-like actions are blocked:

- submit / save / confirm / publish / final create
- delete / remove
- pay / recharge / purchase
- authorize / bind / unbind
- launch / start delivery

`dry-create` allows entering a create flow to inspect configuration states, but still blocks terminal write actions. Examples:

- `提交并新建创意` is recorded as `blocked_terminal_write`.
- `视频号授权` is recorded as `permission_boundary`.

## What Worked

Focused validation on the AIM new project page found these nodes:

```text
推直播间
推商品
短直双开
商品聚合页
视频号直播
更多设置
请选择视频号
```

Query tests succeeded:

```text
短直双开在哪里 -> 短直双开
推商品怎么新建项目 -> 推商品
视频号授权在哪里 -> 请选择视频号
新建项目里的提交并新建创意在哪里 -> 更多设置
```

The `请选择视频号` picker records `视频号授权` as a permission boundary without clicking it.

## Overfitting Check

`https://ad.qq.com/atlas/70296195/tool/index` was used as a rough validation page. The crawler did not incorrectly apply create-flow branch logic to the tools page.

However, it exposed a general issue: global top navigation can outrank main-content tool cards. This should be handled by DOM-aware region/group classification:

```text
global_nav
side_nav
main_content
card/list item
form group
modal/picker
```

## DOM / Scrolling Fix

The initial crawler only collected elements inside the current viewport. This could miss long-page elements that are already rendered in the DOM but require scrolling to see.

The snapshot logic was changed from viewport-visible collection to rendered-DOM collection:

- `isRendered`: display/visibility/opacity/size checks
- `isInViewport`: viewport membership
- candidates now include `inViewport`
- source renamed from `visible_clickable` to `rendered_clickable`

Validation on `tool/index` root-only snapshot:

```text
old viewport logic: 13 candidates
new rendered DOM logic: 19 candidates
off-viewport candidates found: 6
```

Off-viewport tool entries included:

- 关键词推荐工具
- 搜索流量分析
- 推广实况
- 搜索投放全局配置
- 搜索投放客户端
- 品牌库存预估

This does not yet solve lazy-loaded or virtual-list content that is not in the DOM until actual scrolling.

## Current Known Defects

1. No scroll sweep yet
   - Rendered off-viewport elements are now captured.
   - Lazy-loaded / virtual-list elements still require actual scroll harvesting.

2. DOM hierarchy still needs deeper semantics
   - Candidate region/group extraction has been added for `global_nav`, `side_nav`, `main_content`, `overlay`, cards, form groups, table rows, and nav groups.
   - The crawler still needs stronger sibling-action and nearest-heading inference for noisy or deeply nested DOM.

3. Global navigation mixes into module subtrees
   - For full-site maps this is acceptable.
   - For module-scoped maps, top nav should be separated from main-content feature cards.

4. Function graph still needs stronger merge rules
   - Same branch under different transient contexts can become multiple nodes.
   - This is useful for raw tree coverage but noisy for query-facing graph output.

5. Full root crawl was started as a stress test and stopped manually
   - It found top-level modules and AIM create-flow branches.
   - It was interrupted before completion at the user's request.

## Suggested Next Steps

1. Add scroll sweep for body and inner scroll containers.
2. Strengthen sibling-action and nearest-heading/group-label inference.
3. Separate full-site global navigation map from module-local feature maps.
4. Build a post-processing merge layer for equivalent functional nodes.
5. Add an evaluation set of representative URLs and queries to track overfitting.

## 2026-06-15 Resume Progress

- Restored the repository locally from GitHub codeload because direct `git clone` repeatedly failed on the local network.
- Added DOM-aware candidate context: `region`, `groupRole`, and `groupLabel`.
- Updated heuristic ranking so main-content/card/form candidates outrank repeated global or side navigation when exploring deeper module states.
- Preserved region summaries in `elementCatalog` and `function_graph_latest.json`.
- Added compact `rg`/`gr` fields to the LLM candidate-ranker input.

## 2026-06-15 Live Crawl + Monitor Progress

- Created `.env`, installed dependencies, verified DeepSeek `deepseek-v4-flash` with `npm run test:deepseek`, and saved Chrome login state to `adqq_auth_state.json`.
- Ran live headed Chrome crawls with `dry-create + llm`, then built path graph and query index outputs.
- Confirmed query matches:
  - `短直双开在哪里` -> `使用 AIM + 智能投放 > 短直双开`
  - `推商品怎么新建项目` -> `使用 AIM + 智能投放 > 推商品`
  - `创意资产管理在哪里` -> `资产 > 创意资产管理`
- A monitoring subagent found several behavior issues:
  - Root exploration was dominated by global navigation.
  - `edges[*].action` lost `region/groupRole/groupLabel` because `inflateActionPath` did not preserve them.
  - Long descriptive feature cards were sometimes misclassified as blocked mutation actions.
  - Creation-flow branch candidates could be repeated enough to crowd out `短直双开`.
- Fixes applied:
  - Main-content AIM entry is prioritized over top navigation on the root page.
  - Create-flow nodes are explored before ordinary top-nav nodes.
  - `inflateActionPath` now preserves `inViewport`, `region`, `groupRole`, and `groupLabel`.
  - Branch coverage prioritizes core sibling branches such as `推直播间`, `推商品`, `短直双开`, `商品聚合页`, and `视频号直播`.
  - Descriptive feature/tool cards no longer become blocked actions merely because their copy contains words like `创建`, `保存`, or `授权`.
  - Explicit permission entries such as `微信生态账户授权` remain recorded as permission boundaries and are not clicked.
- Latest useful validation outputs:
  - `outputs/path_tree_adjusted_probe2.json`
  - `outputs/function_graph_adjusted_probe2.json`
  - `outputs/path_index_adjusted_probe2.json`

## 2026-06-16 Atlas Exploration Probe

- Added `--exploration-mode ranked|atlas`; `ranked` keeps the previous score-first behavior, while `atlas` uses structural UI families and round-robin coverage.
- Atlas mode treats URL as only one part of state identity. Same-URL DOM changes become separate state nodes through visible DOM, selected options, fields, overlays, and clickables.
- Atlas outputs now include:
  - `coverage_report_*.json`
  - `unexplored_frontiers_*.json`
  - `agent_hints_*.json`
- Playwright context now uses `ignoreHTTPSErrors: true` to avoid replay failures from intermittent certificate errors.
- State signature no longer includes `activeText`, reducing false splits caused by focus/active element noise.
- Create-flow atlas selection now:
  - prioritizes exact root branches first: `推直播间`, `推商品`, `短直双开`, etc.
  - prioritizes picker/expander controls after entering a branch.
  - skips long descriptive branch-card copy inside create flows, keeping those as frontier/noise rather than first-round path nodes.
- Validation URL:
  - `https://ad.qq.com/atlas/70296195/smartdelivery/adgroups-add?wechat_shop_simple=true`
- Latest atlas outputs:
  - `outputs/path_tree_atlas_probe3.json`
  - `outputs/function_graph_atlas_probe3.json`
  - `outputs/path_index_atlas_probe3.json`
  - `outputs/coverage_report_atlas_probe3.json`
  - `outputs/unexplored_frontiers_atlas_probe3.json`
  - `outputs/agent_hints_atlas_probe3.json`
- Probe 3 result:
  - 13 nodes, 16 edges.
  - Root discovered `推商品` and `短直双开` as direct same-URL state nodes.
  - Root also discovered `请选择视频号`, `请选择产品`, and `更多设置` as actionable UI states.
  - Query checks returned the expected top result for `短直双开`, `推商品 选择商品`, `请选择视频号`, and `更多设置`.

## 2026-06-20 Runtime-Guarded Deep Probe

- Added `--write-action-policy block|probe-clean`.
  - `block` keeps previous conservative behavior.
  - `probe-clean` allows soft write buttons such as `提交/保存/确定/完成` only when the page appears incomplete, and classifies the runtime result instead of expanding it as a normal state.
- Runtime write probes now use a temporary request guard:
  - telemetry/monitoring POSTs are ignored and allowed.
  - non-telemetry `POST/PUT/PATCH/DELETE` requests are blocked and recorded as `mutation_request_blocked`.
  - visible form validation messages are recorded as `validation_blocked`.
  - repeated identical validation outcomes become `stable_validation_noop`.
  - suspected success copy becomes `mutation_success_suspected`.
- Overlay close/cancel actions are now recorded as `overlay_closed_skipped` rather than enqueued as replayable child states.
- Added a fuzzy text locator fallback that chooses visible candidate elements by text and original rectangle proximity, reducing dynamic-DOM replay failures.
- Added navigation timeout controls:
  - `--initial-navigation-timeout-ms`
  - `--navigation-timeout-ms`
  - `--navigation-retries`
- Added empty snapshot retries so SPA shells with empty body/clickables are not treated as valid root or child states.
- Successful deep sample:
  - `outputs/path_tree_runtime_probe_smoke5.json`
  - `outputs/function_graph_runtime_probe_smoke5.json`
  - `outputs/path_index_runtime_probe_smoke5.json`
  - `outputs/coverage_report_runtime_probe_smoke5.json`
  - `outputs/agent_hints_runtime_probe_smoke5.json`
- Smoke 5 result:
  - 40 nodes, 74 edges.
  - 0 `click_failed`.
  - 3 `write_probe` edges: 2 `validation_blocked`, 1 `stable_validation_noop`.
  - 0 business mutation requests blocked, 0 suspected success states.
  - Deep states included `指定日预算 > 请选择转化`, `自定义 > 同主体营销单元`, and `自定义 > 同业务单元营销单元`.
- Attempted larger 100-node runs, but current site/network repeatedly timed out on initial navigation or produced empty SPA shells. The 40-node smoke remains the clean validated result for this iteration.

## 2026-06-20 Edge/Element Effect Index

- Confirmed the real Chrome target tab can be claimed through the Browser extension, but the old tab redirected to SSO after interaction; further live clicks were stopped to avoid disturbing the user page.
- Current DAG now treats an action edge as a first-class reveal relation:
  - `edge.effect.added.fields/options/clickables/blockedActions/validationMessages`
  - `edge.effect.targetSummary`
  - runtime guard validation and blocked-request metadata
- `build-path-index.mjs` now emits granular `element_effect` documents for every element revealed by an action edge.
  - Example query `微信小店商品` returns `创建流程 -> 项目设置 -> 短直双开 => 微信小店商品`.
  - Example query `转化时间区间` returns `自定义 -> 同主体营销单元 => 转化时间区间`.
  - Example query `推广产品必须选择` returns validation-message targets revealed by `提交并新建创意`.
- `query-path-index.mjs` now boosts exact `targetElement` matches, so element-level hits rank above broad state-node hits.
- Latest element-effect index:
  - `outputs/path_index_runtime_probe_smoke5_element_effect.json`
  - 340 documents: 37 BFS state docs, 59 edge-effect docs, 244 element-effect docs.

## 2026-06-20 Visible Element Inventory

- Clarified the path-crawling model:
  - clickable/action candidates drive exploration.
  - every reached node must also store non-clickable visible evidence.
  - edge effects must record elements revealed after an action, even when URL is unchanged.
- Chrome read-only inspection showed important non-clickable targets on real pages:
  - admanage list: table headers such as `营销单元名称`, `营销内容`, `状态`, `出价`, `曝光次数`, `花费`, and empty state `数据为空`.
  - local store page: description `什么是本地门店？`, table headers such as `门店所属行政区县`, `门店信息填充率`, and empty state `抱歉，暂无相关数据记录`.
- `adqq-crawl.mjs` now collects `visibleElements` separately from clickables, with generic kinds such as `heading`, `label`, `table_header`, `table_cell`, `notice`, `description`, `empty_state`, `metric`, and `text`.
- `elementCatalog` now includes:
  - `visibleElements`
  - `visibleTexts`
  - `tableHeaders`
  - `descriptions`
  - `emptyStates`
  - `metrics`
- Edge diff and graph/index builders now include these visible element groups, allowing query results like:
  - `打开详情 => 门店信息填充率`
  - `打开详情 => 抱歉，暂无相关数据记录`
- Fixed an index bug where `Array.map(cleanElementText)` passed the item index as `maxLength`, truncating target elements to one or two characters.
- Latest rebuilt compatibility outputs:
  - `outputs/function_graph_runtime_probe_smoke5_visible_effect.json`
  - `outputs/path_index_runtime_probe_smoke5_visible_effect.json`
  - 372 documents from the old smoke tree. New crawls will include visible-element effect docs once fresh snapshots are collected.

## 2026-06-20 Delivery Computer-Use Retry

- Used the Browser extension to inspect real Chrome tabs.
  - The hydrated admanage tab initially exposed top nav, delivery-type tabs, table headers, filter controls, input placeholders, and the `数据为空` empty state.
  - The AIM+ guide modal opened by `新建营销单元` was closed safely through its top-right close control.
- Rebuilt the delivery Computer Use sample:
  - `outputs/path_tree_delivery_computer_use_probe1.json`: 4 nodes, 16 edges.
  - `outputs/function_graph_delivery_computer_use_probe1.json`
  - `outputs/path_index_delivery_computer_use_probe1.json`: 26 path docs.
  - Queries for `营销单元名称`, `数据为空`, and `AIM+ 智投项目` now return reveal paths from the admanage sample.
- Rebuilt the latest validated smartdelivery smoke with visible-element indexing:
  - `outputs/function_graph_runtime_probe_smoke5_visible_retry.json`
  - `outputs/path_index_runtime_probe_smoke5_visible_retry.json`: 372 docs.
- Found an auth/rendering blocker:
  - Standalone Playwright with `--channel chrome` still reaches an empty SPA shell.
  - The real Chrome admanage tab also becomes an empty loading shell after programmatic `goto`/reload, so reliable BFS replay cannot currently depend on URL reload.
  - A complete delivery crawl needs either a freshly hydrated tab that is not reloaded, a refreshed auth flow that makes new automated pages render, or an extension-native crawler that explores in-place without URL reset.
- Updated candidate classification:
  - Filter/dropdown controls such as `操作状态: 所有未删除` and `投放状态: 请选择` are now treated as safe `filter_control` entries.
  - Metric/status text remains low-value evidence, and terminal actions such as submit/save/delete/pay remain blocked.

## 2026-06-21 Persistent Profile Auth

- Evaluated two auth/exploration options:
  - Persistent Chrome profile is the better primary path because it preserves full browser-side state and keeps the existing BFS/replay architecture usable.
  - Extension in-place crawling remains a fallback for already-hydrated tabs, but it is harder to replay and less stable for full graph expansion.
- Added `--user-data-dir` to both login and crawl:
  - `npm run login -- --channel chrome --user-data-dir outputs/adqq_chrome_profile`
  - `npm run crawl -- --channel chrome --user-data-dir outputs/adqq_chrome_profile`
- Added optional storageState seeding for persistent crawl:
  - existing `adqq_auth_state.json` cookies/localStorage can seed a fresh profile.
  - `--no-seed-auth` skips this once the profile has been hydrated.
- Probe result:
  - `outputs/adqq_profile_seeded_try1` rendered admanage successfully with the existing auth seed.
  - `outputs/path_tree_delivery_profile_probe1.json`: 9 nodes, 12 edges, 0 empty-root issue.
  - `outputs/path_index_delivery_profile_probe1.json`: 579 docs.
- Fixed safe dropdown replay:
  - filter controls now have a coordinate fallback if brittle CSS selectors cannot be replayed.
  - fallback is restricted to safe `filter_control` / `open_picker` actions.
- Dropdown probe result:
  - `outputs/path_tree_delivery_profile_probe2.json`: 8 nodes, 8 edges, 0 failures.
  - `投放状态: 请选择` and `操作状态: 所有未删除` both became same-URL child nodes.
  - `outputs/path_index_delivery_profile_probe2.json`: 432 docs.
  - Example queries:
    - `暂停中` returns `投放状态: => 暂停中`.
    - `所有未删除` returns `操作状态: => 所有未删除`.

## 2026-06-21 Delivery Element Path Graph Probe

- Ran a deeper persistent-profile crawl from admanage:
  - `outputs/path_tree_delivery_profile_deep1.json`
  - `outputs/function_graph_delivery_profile_deep1.json`
  - `outputs/path_index_delivery_profile_deep1.json`
- Result:
  - 21 nodes, 28 edges.
  - 20 `new_state`, 3 `no_change`, 1 `duplicate_skipped`, 4 `empty_snapshot_skipped`.
  - No click failures.
  - Index docs: 789.
- Covered page/element paths:
  - top-level admanage pages and tabs: `创意`, `资产`, `工具`, `智能投放`, `品牌推广`.
  - same-URL picker states: `投放状态: 请选择`, `操作状态: 所有未删除`, `创意 -> 操作状态`, `创意 -> 创建日期`.
  - AIM+ create-flow branches: `推直播间`, `推商品`, `短直双开`, `商品聚合页`, `视频号直播`, `专场放量`, `日常销售`, `智能定向`.
- Query validation:
  - `微信小店商品` returns `使用 AIM + 智能投放 -> 短直双开 => 微信小店商品`.
  - `选择商品` returns `使用 AIM + 智能投放 -> 短直双开 => 选择商品`.
  - `暂停中` returns both `投放状态: 请选择 => 暂停中` and `创意 -> 操作状态: 所有未删除 => 暂停中`.
  - `今天` returns `创意 -> 创建日期: 2026-05-23 至 2026-06-21 => 今天`.
- Fixed path-index label readability:
  - `build-path-index.mjs` no longer truncates action labels at whitespace.
  - Query output now keeps labels like `使用 AIM + 智能投放`.
- Remaining issue:
  - Some cross-top-nav replays from `创意` redirect to `sso.e.qq.com/login/hub` and become empty snapshots.
  - These are skipped safely, but coverage would improve with an SSO transient redirect wait/retry.

## 2026-06-21 Full Delivery Crawl Attempt

- Ran persistent-profile full crawl attempts after expanding coordinate fallback beyond filters:
  - `outputs/path_tree_delivery_profile_full1.json`: 24 nodes, 37 edges, 9 click failures.
  - `outputs/path_tree_delivery_profile_full2.json`: 30 nodes, 41 edges, 0 click failures, but 2 empty snapshots.
  - `outputs/path_tree_delivery_profile_full3.json`: 61 nodes, 126 edges, 0 bad edges before manual stop at low-yield repeated candidates.
- Built latest full3 artifacts:
  - `outputs/function_graph_delivery_profile_full3.json`: 61 function nodes, 126 function edges.
  - `outputs/path_index_delivery_profile_full3.json`: 2383 path/element docs.
- Full3 status distribution:
  - `new_state`: 60.
  - `duplicate_skipped`: 62.
  - `function_duplicate_skipped`: 2.
  - `known_url_skipped`: 2.
  - `click_failed` / `empty_snapshot_skipped`: 0.
- Coverage improved over full2:
  - Root-level pages now include `创意`, `品牌推广`, `报表`, `概览`, `资产`, `工具`, `智能投放`, filter dropdown states, and the AIM+ entry.
  - AIM+ create flow reached multiple depth-3 combinations such as `请选择视频号 -> 短直双开`, `更多设置 -> 指定日预算`, `智能定向 -> 自定义`, `日常销售 -> 引用已有项目`, and `专场放量 -> 请选择视频号`.
- Query validation:
  - `创意名称` returns `创意 => 创意名称`.
  - `微信小店商品 选择商品` returns paths like `使用 AIM + 智能投放 -> 请选择视频号 -> 短直双开 => 微信小店商品`.
  - `暂停中 账户余额不足` returns dropdown reveal paths under `投放状态: 请选择`.
  - `指定日预算 引用已有项目 更多设置` returns `使用 AIM + 智能投放 -> 更多设置 -> 指定日预算` and `... -> 引用已有项目`.
- Remaining problems:
  - This is still not a true all-site exhaustive crawl. 83.6% of nodes are inside the AIM+ create flow, so one rich module can monopolize the queue.
  - 9 low-quality overlay nodes were collected, usually with `clickableCount <= 3`, such as `请选择产品`, `引用已有项目`, or validation states.
  - Candidate extraction still promotes descriptive container text like `支持推广视频号直播...` into clickable actions; these should stay in evidence only.
  - Full crawl needs an automatic low-yield stop rule, low-quality node quarantine, and path-alias preservation over a deduplicated state graph.

## 2026-06-21 Robustness Probes Outside AIM+

- Created `docs/crawler-improvement-log.md` to track each iteration, bad case, change, validation, and next decision.
- Clarified description-text handling:
  - description detection should use DOM structure, text features, and runtime effect together.
  - long tool cards can still be valid entries if they have routes or card-level click behavior.
  - AIM+ explanatory descendants such as `支持推广视频号直播...` should usually stay in evidence/descriptions, not path edges.
- Ran an assets module probe with `--exploration-mode atlas`:
  - `outputs/path_tree_assets_robust_probe1.json`
  - `outputs/function_graph_assets_robust_probe1.json`
  - `outputs/path_index_assets_robust_probe1.json`
  - 14 nodes, 18 edges, 13 `new_state`, 1 `click_failed`, 884 index docs.
  - Covered `门店管理`, `应用管理`, `转化归因`, `定向模版管理`, `产品库`, `创意资产管理`, and `门店包管理`.
  - New blocker: overlay ack button `我知道了` was intercepted by a mask; needs safe overlay fallback.
- Ran a tools module probe with `--exploration-mode atlas`:
  - `outputs/path_tree_tools_robust_probe1.json`
  - `outputs/function_graph_tools_robust_probe1.json`
  - `outputs/path_index_tools_robust_probe1.json`
  - 9 nodes, 8 edges, all `new_state`, 0 failures, 354 index docs.
  - Covered `任务中心`, `后效建模工具`, `操作日志`, `营销单元联合预算`, `腾讯营销联盟流量筛选`, and `评论管理助手`.
- Conclusion:
  - The crawler is not AIM-only; atlas mode can explore assets and tools.
  - The root full crawl is still dominated by AIM+ because a single rich create flow has too many high-score states.
  - Need a module/local scope mode and module-balanced scheduler to avoid overfitting to one flow.
