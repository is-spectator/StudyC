# PA-11 · 测量除法短练候选题

**待教研签核。** [第 1 版清单](measurement-v1.json) 仅供服务端复核。当前 `loadPaPool()` 返回 `pending`，不会分配任何题。自动化测试用独立夹具模拟签核和下架。本次不写入课堂、不排程，也不新增公开 API。

## 题库与复算

统一目标 `measurement-division-transfer`，对应装瓶课第 1 版迁移题。核对总量和每份量使用相同的计量单位，二者均为正真分数，清单所写分母的最小公倍数不超过 12。份数须为 2 至 12 的整数。运算选项固定为加、乘、除。判分、题干、难度、单位及两套选题顺序随清单一起审核。

| 题号 | 算式 | 用每份量验算 | 用途 | 数学指纹前 12 位 |
| --- | --- | --- | --- | --- |
| juice-bottles | 5/8 ÷ 1/8 | 5 瓶 × 1/8 升 = 5/8 升 | 当天首选 | `dede58dcec50` |
| flour-bags | 5/6 ÷ 1/12 | 10 袋 × 1/12 千克 = 5/6 千克 | 隔日首选 | `dc6f86e0d61e` |
| rice-bags | 3/4 ÷ 1/12 | 9 袋 × 1/12 千克 = 3/4 千克 | 隔日首个候补 | `9ae6907edfb3` |
| milk-bottles | 7/8 ÷ 1/8 | 7 瓶 × 1/8 升 = 7/8 升 | 候补 | `b285abe49f5d` |

## 四类来源如何比对

按原判分器的 `variationFingerprint` 比较完整 64 位指纹。指纹包含测量除法语义、约分后的总量和每份量。改名、换物品、换单位或把 5/6 写成 10/12 不产生新数学内容。即使题型不同，只要数学内容相同，也排除整题。

| 来源 | 映射与排除 | 验收样例 |
| --- | --- | --- |
| 原课与讲解 | 从固定版本的受审课包读取全部任务及讲解例题，包含尚未展示的步骤 | 3/4 ÷ 1/8 的诊断题和例题同为 `819b485436f9`。2/3 ÷ 1/6 和丝带题也排除 |
| 图解 | 读取固定摘要的 PA-03 预检结果，按顺序映射例题、两练、收束题，图解开关关闭时仍排除全套 | 四题依次为 `1f9c99cf0092`、`9b5fbefc8c81`、`7b1f2fe45805`、`b9a9d05533c6` |
| 动态练习 | 有定义时调用 `practiceOriginalVariationFingerprint`。旧记录只有 `practiceFingerprint` 时，对候选按旧算法计算动态指纹，再在同一算法内查找 | 10/12 升豆浆按每瓶 1/12 升分装的动态指纹 `53841c59e385` 映射到面粉题的 `dc6f86e0d61e`，首轮改选大米 |
| 短练与历史曝光 | 合并本人已见、活动预留和已发短练的数学指纹。关闭、重开或清空建议后保留历史查重 | 四题均已见时不给题。只剩一题时优先预留给隔日 |

## 签核、选题与停用

1. 用 `inspectPaPool` 验证清单。第 1 版经 `courseContentHash` 规范化后的摘要为 `7f28923b7e70bb0e52f441167c98436af97f3728b8b09775c77b80a829940d44`。这份摘要不代表已批准。
2. 取得真实教研签核后，另行评审 [服务端登记](../src/pa/pool-catalogue.ts) 的 `review`。必须登记 `version`、签核记录号 `reviewId`、`contentSha256` 及 `status=approved`。清单自身不能声明签核。任何题干、答案、优先级或版本不匹配都拒绝加载。
3. PA-12 在学员事务中校验身份、资格与授权，释放过期未展示的预留，按学员汇总跨代次的 `seen`、`practices`、`reserved`、`issued`。`pool.select(history, "followup")` 只返回隔日候选。当天也已自愿选择时用 `"both"` 先留隔日题再挑当天题。后续单独加练时，将已核对的本次隔日预留指纹作为 `{ todayAfter: fingerprint }` 传入。该指纹须在活动预留中。空结果只提供回顾。选择器不写状态，事务层负责并发互斥。
4. 将返回的完整快照持久化至 `question_snapshot`，同时保存 `id`、`version`、`targetId`、`variationFingerprint` 对应的独立列。PA-13 只接受用户的作答，使用服务端快照调用 `gradePaQuestion`。快照含标准答案，禁止下发。`recordAttempt=false` 时不写首答。
5. 撤审或替换时将该版状态改为 `retired` 并重新加载服务，停止新分配，保留旧题版与已交快照。历史判分可从原快照复现。新内容必须另发版本并重新签核。

## 本地验收

在 `server/` 下使用 Node 24，新增 11 项测试，连同原课堂、动态题、图解及规则回归共 9 文件 131 项通过。覆盖四题全部 16 种已见组合、跨算法查重、下架重放及无效提交。类型检查、构建、课包校验、预检快照均通过。构建产物也已核对待签核状态下的空结果。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test test/pa-pool.test.ts test/pa-rules.test.ts test/pa-lesson.test.ts \
  test/reviewed-division.test.ts test/reviewed-fraction-grader.test.ts test/reviewed-practice.test.ts \
  test/reviewed-market-classrooms.test.ts test/reviewed-division-classroom.test.ts test/reviewed-market-package.test.ts
pnpm build && pnpm market:verify && pnpm pa:lesson:check --snapshot
```
