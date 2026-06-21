# Path Crawler Iteration Log

Date: 2026-06-21

This document records each crawler iteration, the observed bad case, the change made, the validation result, and the next decision. It is meant to be appended after every meaningful crawl or code change.

## Design Principles

- Build a generic operation-path graph, not an AIM+ special crawler.
- Treat URL as one signal only. Same URL with changed DOM, selected options, overlays, fields, or visible texts can be a different state.
- Store both clickable actions and non-clickable visible evidence. The target a user asks for may be a table header, field label, empty state, notice, metric, or help text.
- Never execute terminal write actions such as submit, save, publish, delete, recharge, authorize, bind, unbind, or final create.
- Separate state graph dedupe from path alias preservation. Different paths can lead to the same state, and the Computer Use agent still needs those alternative operation hints.
- Prefer module-balanced exploration over pure score ranking when evaluating broad coverage.

## How To Judge Description Text

Description text should not be decided by text length alone. A long tool card can be a valid entry, while a short hint can be non-actionable. Use three layers:

### 1. DOM / Structure Signals

Likely description/evidence:

- element class or role contains `desc`, `description`, `tip`, `hint`, `help`, `remark`, `explain`, `notice`, or `callout`
- tag is usually passive text such as `p`, `small`, `span`, `em`, or an inline text node
- no `href`, no actionable role, no `button`, no `tab`, no `menuitem`, no `onclick`, no meaningful `tabindex`
- inside a card/form group where a nearby sibling title is the actual action label
- text is a child of a larger clickable card, but the child itself is not the intended click target

Likely action:

- has `href`, route attribute, button role, tab role, menu item role, or a stable click handler
- is the card container for a feature/tool entry
- has a short title/heading sibling that names the feature
- clicking it causes navigation, selected-tab change, overlay, picker, or new visible elements

### 2. Text Signals

Likely description/evidence:

- contains explanatory verbs or phrases: `支持`, `用于`, `适用于`, `将自动`, `实时`, `帮助`, `说明`, `什么是`, `一站式`, `快速复用`
- contains a full sentence or comma-separated explanatory copy
- contains multiple branch names collapsed together, such as `推直播间 支持... 推商品 短直双开`

But there is an exception: a tool card like `评论管理助手 支持视频号动态...` may still be a valid entry if the card has a route or the whole card is clickable. In that case the action label should be normalized to the card title, and the long copy should be stored as evidence.

### 3. Runtime / Effect Signals

Likely low-value description candidate:

- clicking it produces `no_change`
- clicking it produces the same state as a nearby shorter title action
- it repeatedly becomes `duplicate_skipped`
- it has no URL, no overlay, no selected state change, and no visible element delta

Implementation direction:

- split card text into `actionLabel` and `description`.
- keep exact option labels such as `推直播间`, `推商品`, `短直双开` as branch actions.
- demote long explanatory descendants in create flows unless they have a route or are the only actionable card container.
- keep descriptions in `elementCatalog.descriptions` and `edge.effect.added.descriptions`, not as primary path edges.

## Iterations

### I0. Initial Local Setup

- Goal: clone and run the Tencent Ads path crawler locally.
- Work:
  - restored the project under `/Users/minamoto/Documents/adqq-path-crawler`.
  - created `.env` for DeepSeek API key.
  - added login-state capture with Chrome.
- Result:
  - local scripts and dependencies run.
  - auth state can be generated without printing secrets.
- Remaining:
  - direct `storageState` alone was not stable enough for the SPA.

### I1. Persistent Profile Auth

- Bad case:
  - new automated tabs could render an empty SPA shell or SSO transition page even with `adqq_auth_state.json`.
- Change:
  - added `--user-data-dir` support to login and crawl.
  - allowed persistent Chrome profile seeding from `adqq_auth_state.json`.
  - added `--no-seed-auth` once the profile is hydrated.
- Validation:
  - `outputs/adqq_profile_seeded_try1` rendered logged-in pages.
  - probe crawls no longer started from an empty root.
- Remaining:
  - page reload/navigation can still be slow; empty snapshot retry remains useful.

### I2. Visible Evidence Collection

- Bad case:
  - graph only stored clicked nodes, but user targets can be non-clickable text.
- Change:
  - added `visibleElements`, `visibleTexts`, `tableHeaders`, `descriptions`, `emptyStates`, and `metrics`.
  - propagated visible evidence into edge effects, function graph, and path index.
- Validation:
  - queries can find table headers, labels, empty states, and descriptions revealed after a click.
- Remaining:
  - visible evidence can pollute ranking if metrics/chat widgets are not down-ranked.

### I3. Same-URL State Graph

- Bad case:
  - URL does not change for many operations, such as selecting `短直双开`, `推商品`, or opening dropdowns.
- Change:
  - state signature includes URL, title, body text, clickables, selected tabs, form fields, control placeholders, option texts, and overlay hints.
  - same URL can become a new state if DOM/selection changes.
- Validation:
  - `投放状态: 请选择`, `操作状态: 所有未删除`, and AIM+ branch selections become separate child states.
- Remaining:
  - equivalent functional states can duplicate under different transient context; dedupe and alias paths must be separated.

### I4. Safe Coordinate Fallback

- Bad case:
  - dynamic UI sometimes re-locates text to a child span while the parent card intercepts pointer events.
  - full1 had 9 click failures, especially around `自定义`.
- Change:
  - coordinate fallback added for safe `filter_control`, `config_option`, `open_picker`, `select_branch`, and `expand_section`.
- Validation:
  - full2 reduced click failures from 9 to 0.
  - full3 also had 0 `click_failed` in AIM+ branches.
- Remaining:
  - generic overlay buttons such as `我知道了` still need safe coordinate fallback or force-click handling.

### I5. Full Delivery Crawl Probe

- Command family:
  - start from `https://ad.qq.com/atlas/70296195/admanage/index?tab=adgroup`
  - persistent Chrome profile
  - safe profile
  - depth 3
- Outputs:
  - `outputs/path_tree_delivery_profile_full3.json`
  - `outputs/function_graph_delivery_profile_full3.json`
  - `outputs/path_index_delivery_profile_full3.json`
- Result:
  - 61 nodes, 126 edges.
  - 60 `new_state`.
  - 62 `duplicate_skipped`.
  - 0 bad edges before manual stop at low-yield repeated candidates.
  - 2383 index documents.
- Good query checks:
  - `创意名称` -> `创意 => 创意名称`
  - `微信小店商品 选择商品` -> `使用 AIM + 智能投放 -> 请选择视频号 -> 短直双开`
  - `暂停中 账户余额不足` -> `投放状态: 请选择`
  - `指定日预算 引用已有项目` -> `使用 AIM + 智能投放 -> 更多设置`
- Bad cases:
  - 83.6% of nodes stayed inside AIM+ create flow.
  - 9 low-quality overlay nodes entered the graph.
  - long explanatory text such as `支持推广视频号直播...` still appeared as candidate actions.
- Decision:
  - full-site crawling must not be one global ranked queue.
  - add module-balanced scheduling, low-quality node quarantine, and description/action label splitting.

### I6. Assets Robustness Probe

- Command family:
  - start from `https://ad.qq.com/atlas/70296195/assets/index`
  - `--exploration-mode atlas`
  - depth 2, safe profile
- Outputs:
  - `outputs/path_tree_assets_robust_probe1.json`
  - `outputs/function_graph_assets_robust_probe1.json`
  - `outputs/path_index_assets_robust_probe1.json`
- Result:
  - 14 nodes, 18 edges.
  - 13 `new_state`.
  - 2 `duplicate_skipped`.
  - 1 `no_change`.
  - 1 `click_failed`.
  - 884 index documents.
- Covered asset entries:
  - `门店管理`
  - `应用管理`
  - `转化归因`
  - `定向模版管理`
  - `产品库`
  - `创意资产管理`
  - `门店包管理`
- Bad cases:
  - `应用管理` overlay button `我知道了` failed because a mask intercepted pointer events.
  - local asset crawl jumped through global nav to `工具`, `竞价推广`, and `品牌推广`.
  - query ranking for `创意资产管理 门店包管理 转化归因` was polluted by cross-module `创意` evidence.
- Decision:
  - add safe overlay-option fallback.
  - add module/local scope mode to suppress global navigation when evaluating a module.
  - query ranking should prefer same-module paths when an index is module-scoped.

### I7. Tools Robustness Probe

- Command family:
  - start from `https://ad.qq.com/atlas/70296195/tool/index`
  - `--exploration-mode atlas`
  - depth 2, safe profile
- Outputs:
  - `outputs/path_tree_tools_robust_probe1.json`
  - `outputs/function_graph_tools_robust_probe1.json`
  - `outputs/path_index_tools_robust_probe1.json`
- Result:
  - 9 nodes, 8 edges.
  - 8 `new_state`.
  - 0 failures.
  - 354 index documents.
- Covered tool entries:
  - `任务中心`
  - `后效建模工具`
  - `操作日志`
  - `营销单元联合预算`
  - `腾讯营销联盟流量筛选`
  - `评论管理助手`
- Bad cases:
  - depth-1 expansion jumped to global `overview/index` and `资产`.
  - path text can include noisy navigation/breadcrumb context, e.g. `账户管理 -> 组织经营管理 -> Marketing API 开发者工具 -> 操作日志`.
- Decision:
  - tool page proves the crawler is not AIM-only.
  - broad root crawling needs module queue fairness; module probes need local-scope boundary.

## Next Improvements

1. Add `--scope module|site`:
   - `site`: allow global navigation.
   - `module`: suppress or strongly down-rank `global_nav` and cross-module hrefs after root.
2. Add module-balanced scheduler:
   - root first collects module entry nodes.
   - then run round-robin per top-level module with per-module node/edge budgets.
   - prevent a rich create flow from monopolizing all attempts.
3. Add low-quality state quarantine:
   - if `clickableCount <= 3` plus overlay/validation text, record as boundary evidence but do not expand as a normal node.
4. Add description/action label splitting:
   - card title becomes path action.
   - card copy goes into descriptions/evidence.
   - long create-flow help text is not promoted to action unless it has a route or unique state effect.
5. Add safe overlay fallback:
   - allow coordinate fallback or force-click only for safe overlay close/ack controls such as `我知道了`, `关闭`, `取消`.
6. Add evaluation set:
   - run the same crawler on delivery, assets, tools, reports, and at least one non-adqq site.
   - track nodes, bad edges, duplicate rate, low-quality nodes, module coverage, and query hit quality.
