# SL-002：逐次模型调用账本

业务提问仍由原 generation job 计数。`study_ai_calls` 按 attempt + stage 记录每次模型调用，聊天、计划、压缩、记忆及章节概要分别标明目的。直接请求一次一条；后续 Agent gateway 的每一轮单独预留，不能把整轮 Agent 执行当一次调用。

调用先在数据库事务中预留次数、Token 与人民币预算，再标记 sending 后外发。所有 Worker 使用同一事务锁，PostgreSQL 多连接竞争也不能同时越过限额。默认每天每用户 60 次模型调用、100,000 Token、人民币 1 元；全局 600 次、1,000,000 Token、10 元。原业务请求额度不变。显式配置为 `STUDYC_AI_{USER,GLOBAL}_DAILY_MODEL_CALLS`、`STUDYC_AI_{USER,GLOBAL}_DAILY_TOKENS`、`STUDYC_AI_{USER,GLOBAL}_DAILY_CNY_MICROS`；金额单位为百万分之一元。

百炼报告的是 Token，不是逐请求人民币发票。费用按冻结价格版本估算，明确记录 CNY；首版只准入不超过 256,000 输入 Token 的请求。冻结单价为每百万输入 2 元、输出 8 元；若实际报告意外进入更高输入档，按输入 6 元/输出 24 元估算而不低估。缓存折扣未计入，属于保守估算。旧 OpenRouter credits 独立保存，不与人民币相加。[模型价格依据](https://help.aliyun.com/zh/model-studio/model-pricing)

未知费用保留完整预留；部分用量保留已知字段但仍标 unknown。取消、租约丢失或跨日后的最终报告结算到原预算日，重复回报不再次扣费。只有明确未发送才释放预留；仅断线不能视为免费。账户删除会删除个人调用记录，全局不含身份的预算汇总保留，防止删除账户导致全局预算归零。

`GET /v1/study/model-call-usage` 为当前已认证账户提供按供应商、币种、价格版本及目的分组的 JSON 导出。拒绝查询参数和其他写入方法，沿用 no-store；关闭生成后仍可查询。此接口没有增加产品页面。

## 验证记录

2026-12-01 本地 PGlite 与独立 PostgreSQL 17.9（TLS、隔离测试 schema）验证：三调用/一业务任务、并发预留、未知与迟到结算、取消、跨日、账户删除、OpenRouter 兼容、伪造身份/模型/过期租约、真实 v22 升级及历史指纹不变。验收命令：

```sh
cd server
pnpm typecheck
pnpm test test/call-ledger.test.ts test/generation-api.test.ts test/generation-store.test.ts test/generation-worker.test.ts
# PostgreSQL 使用专用 *_test 数据库，TEST_DATABASE_URL + 绝对路径 PG_CA_FILE
```

Agent 调用 gateway 在 SL-008 接入，重复/未知外发不能自动重试。
