# MKT-001：审核课程包与分数题契约

实现日期：2026-12-07。

本 PR 将已验收的 OpenMAIC 课程《一半的菜地，究竟占多少？》整理为可校验的服务端课程包，并实现独立的分数题评分。依赖 OM-001（PR #47）；本 PR 不开启市场应用入口，课程运行、学员适配、AI 与 KS 写入按 MKT-002～005 继续接入。

## 内容与发布边界

课程包位于 `server/course-packages/fraction-garden/1/`：

- `manifest.json`：六年级元数据、标准/补讲路径、三道任务、提示、目标映射、来源与资源摘要。
- `generated-reference.html`：真实 OpenMAIC 生成原稿。
- `reviewed-reference.html`：用户已认可的审核稿，作为后续画面与交互对照，字节未修改。
- `OPENMAIC-LICENSE.txt`：保留上游许可。

原生成 hash：`b26e796aee72f9813cc2e23de626c776a66b0748008cb653de60dc389b63ed0e`。

审核稿 hash：`d83c3c5dfd6cc50e4164fecb6b2c983ecf615e1e32de3dc115aaecc7eb666953`。

课程包内容 hash：`d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488`。

`catalogue.ts` 中的审核登记固定 course/release/version/hash；包内自称 `reviewed` 并不足以被接受。任意内容或资源变化均会与原登记不符，需要新版本与审核。当前仅登记这一版，不提供用户上传 HTML 的接口。

`inspectCoursePackage` 校验结构、资源存在、大小与摘要，拒绝路径越界和符号链接。`resolveReviewedMarketSource` 再将来源与代码内的审核登记比对。公开市场投影只包含元数据，不包含原稿 HTML、任务、答案规则、隐藏提示或作者资料。

HTML 仅在服务端目录存档，不能作为已集成播放器使用；现有 Vite 配置已拒绝静态访问 `server/**`，生产前端构建不包含这些文件。后续服务端打包需携带 `server/course-packages/`，它与 `src/`、`dist/` 并列；仅复制 `dist/` 会缺少资源。

## 三道题与服务端评分

| 任务 | 输入 | 判断 |
|---|---|---|
| check | 参照范围选项：whole/base/outside | 正确范围是 base；有效的错误答案也允许进入讲解 |
| practice | 图 A/B/C + 原始分子/分母字符串 | 根据面积格计算图形是否正确，并与 2/3 × 1/2 的值交叉相乘核对 |
| transfer | add/multiply/divide + 原始分子/分母字符串 | 正确运算为 multiply，并与 3/5 × 2/3 的值核对 |

`gradeReviewedMarketTask` 只能从已登记课程中取得任务，不接受浏览器传入的规则。`gradeFractionTask` 是内部纯函数，不能直接将 HTTP task/rule 传给它。

- 保留 `002/006`、`2/6` 等原始表达，使用整数运算判断等价；不使用浮点近似。
- 图/算式与数值分别评分；图错数值对仍整题错误。
- `0/5`、`2/1` 是有效错误，不丢弃为格式错误。
- 空值、负数、小数、分母零、超范围和伪造字段属于无效提交，返回 `recordAttempt: false`。
- 分子支持 0–999，分母支持 1–999，保持原型的输入边界。
- 评分不推断独立性、掌握状态或确切误解；这些需要会话中的实际帮助时序与后续证据。
- `advanceAllowed` 只表示该次评分的条件，MKT-002 仍须验证当前步骤和草稿版本；不能由历史答对授权修改后的草稿继续。

题目指纹不依赖课程 ID、任务名称、颜色或等价分数写法；数学变式指纹使用规范化的两个分数。换标题或重新应用不能因此生成新的独立证据。

提示序号与帮助强度独立保存。诊断题第 2、3 层直接指出参照范围，保守登记为 E；第 1 层为 P。练习和迁移的三层提示为 P，不因“第三层”自动当成直接答案。

## 与 OM / 前端的连接

`courseInputSourceSchema` 新增两种互斥来源：

- `uploaded_material`：保留原有资料 ID、版本与 hash；原私有资料服务合同不变。
- `reviewed_market_course`：courseId/releaseId/version/contentSha256，不需要虚构 materialId。

本 PR 尚未创建市场学员上下文，也没有修改私有资料快照数据库。MKT-002 再将审核来源与登录账户的唯一学员、学情冻结绑定。

新增前端 `reviewed-market-contract.ts` 严格解析六年级发布版元数据；旧四门课的合同和播放器保持兼容。新课程状态明确为 `integration_pending`，不会被旧 `start` 接口误当成已支持课程。服务端投影与前端夹具通过测试相互校验；MKT-005 接入正式市场展示。

对应知识目标为 `math-6a-u01-02`、`math-6a-u01-03`。本 PR 只固定任务目标引用，未注册完整 KS 标准或写入知识状态，目标是否覆盖及独立资格由 MKT-004 实现。

## 本地核验

在 `server/` 下运行：

```sh
pnpm market:verify
pnpm market:verify --candidate ./course-packages/fraction-garden/1
pnpm typecheck
pnpm test
pnpm build
```

默认命令核验登记课程，并输出 `approved_content_runtime_pending`；候选检查只输出 `inspected_not_approved`，不自动批准、发布或修改登记。命令不输出完整课堂内容或评分规则。

根目录运行 `npm test`、`npm run build` 检查前端兼容。专项覆盖资源篡改/缺失、伪造审核、私有字段混入、来源绑定、复合答案、等价分数、帮助强度和重复任务身份。
