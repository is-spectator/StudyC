# PA-01 · 装瓶课的判定规则

`pa.bottles.v1` 只处理已审核的 `fraction-bottles-v1`。本次提供服务端只读投影、纯判定函数和测试样例。没有新增 HTTP 路由、数据库迁移、外部调用、入组记录或复习任务。

## 后续服务如何调用

```ts
const facts = await classroom.paEvidence(authenticatedUserId, sessionId);
const decision = facts && decidePaClassroom(facts);
```

- 从已认证的账号读取。独立读取复用原课堂事务锁。已持有课堂锁的业务直接调用 `classroom.paEvidenceInTransaction(q, authenticatedUserId, sessionId)`，例如在正常完成事件落库后、保存回执前。不得打开第二个事务。
- 沿用课堂的身份与快照校验。非本人、已失效账号和旧运行时仍沿用原有错误处理。其他受审课程、版本不符、事件缺失或答题证据不一致时，投影返回 `null`，调用方保留原有课堂体验，不能推断首答或发起推荐。
- [脱敏样例](../../server/test/fixtures/pa-bottles-v1.json) 由真实课堂服务在隔离测试库中产生，固定替换身份、会话、作答标识与完成时间。样例先自行算错，再由成人告知答案后订正，第二次记 E。样例没有图解播放记录。
- `paEvidenceSchema` 和 `paDecisionSchema` 严格约束内部结构。前端不得上传证据，也不直接接收内部投影。首答以原题 `answer_submitted` 的事件顺序为准。结合对应作答记录复算判分并核对指纹、次数和帮助等级。草稿、动态练习及其提交都不能代替原题。

## 课堂中的决策

按下表从上到下匹配。未正常结束时，`needsReview` 和 `pilotCandidate` 均为否。建议针对最近有效的原题提交，`evidenceId` 对应那次作答。只有草稿时依据为空，修改草稿不会被判为一次新失败。

| 状态或最近提交 | 动作 | 原因码 |
| --- | --- | --- |
| 主动提前结束，包括在回顾页点击提前结束 | view_report | child_finished |
| 暂停 | resume | paused |
| 正在迁移题的动态练习中 | resume | practice_active |
| 原生提示待确认显示 | resume | pending_help |
| 尚未进入迁移题或正在回顾，尚未正常结课 | resume | in_progress |
| 迁移题没有有效提交 | resume | no_submission |
| 列式错误，数值任意 | unit_strip | representation_incorrect |
| 列式正确、数值错误 | offer_lesson | value_incorrect |
| 两项均正确，但此后又修改了草稿 | resume | draft_changed |
| 两项均正确，仍是已提交的版本 | continue | transfer_correct |

## 正常结束后的决策

只有回顾页执行 `next`，且结束原因为 `reached_report`、迁移题有有效首答、最近提交两项均正确时才使用此表。此时 `evidenceId` 指向首答。后续订正、提示、重做保持独立记录，均不更改首答。

| 迁移题首次有效提交 | 动作 | 原因码 | 可建议复核 | 试点候选 |
| --- | --- | --- | --- | --- |
| 任一项错误，含帮助未知 | review_candidate | first_incorrect | 是 | 是 |
| 答对，P 数学提示或 E 讲解、告知答案 | review_candidate | assisted_correct | 是 | 是 |
| 答对，帮助未知 | review_candidate | help_unknown | 是 | 否 |
| 答对，I 独立或仅协助读题 | view_report | independent_correct | 否 | 否 |

`needsReview` 只表示课堂事实支持建议复核。`pilotCandidate` 只判断课堂证据是否符合试点条件。真正预留任务或纳入统计仍需后续服务核对有效授权、代次、首次正常结课、时间窗和未见题预留。任何判定都不修改知识地图。

## 开关和验证

`paFeatures(env)` 分别读取 `PA_TODAY`、`PA_LESSON`、`PA_FOLLOWUP`、`PA_HOME_TEST`。仅字符串 `true` 开启对应能力，缺省全部关闭。调用方按能力决定是否展示或执行，开关不影响事实判定，单独开启也不会在本次变更中创建生产入口。

在 `server` 目录运行以下命令。测试使用合成账号和隔离数据库，无需模型或配音。

```sh
pnpm test test/pa-rules.test.ts test/reviewed-division-classroom.test.ts
pnpm typecheck
pnpm build
pnpm market:verify
```
