# SL-003：百炼直连验收

模型固定为 `qwen3.7-plus-2026-05-26`，北京端点 `https://dashscope.aliyuncs.com/compatible-mode/v1`，非思考、禁用搜索，严格结构化输出。资料证据由服务端编号，模型选择证据 ID 后仍进入统一原文/版本/偏移校验。默认协议为 `grounded-passages-v2`；历史 `chat-completions-v1` 和 `grounded-passages-v1` 配置仍可显式选用，重试不会自动迁移协议。使用 `BAILIAN_PROTOCOL` 显式选择历史适配，历史结果始终保留可读。

## 本地启动

私有 JSON 只含 `DASHSCOPE_API_KEY`，文件权限 0600，父目录 0700。密钥不放在项目 `.env`、数据库、前端或日志中。

```sh
node scripts/slim.mjs --bailian-secrets /absolute/private/bailian.json
```

地址为 `http://127.0.0.1:5190/`。选择“进入验收账户 A”或“进入验收账户 B”，仅使用本地合成身份和原有本地资料。生产服务启用时显式配置 `STUDYC_AI_ENABLED=true`、`STUDYC_AI_PROVIDER=bailian`、`STUDYC_AI_SECRETS_FILE`；关闭开关仍能查看历史。

## 真实 20 用例

```sh
cd server
pnpm exec tsx scripts/verify-bailian-slim.ts --run \
  --secrets /absolute/private/bailian.json \
  --report /absolute/private/result.json
```

脚本只创建临时内存数据库与合成账户；通过现有 API、生成队列、Worker、统一结果校验和逐次调用账本，执行 6 个计划（3/5/7 天 × 15/60 分钟）、8 个标准答案问答、4 个资料不足、2 个提示注入用例。没有自动修复模型或隐藏重试。每份计划均保存、重复保存去重、完成首项任务并重新读取确认。双账号隔离及业务请求/模型调用分别计数。

2026-12-01 最终协议真实结果：20/20 首次输出有效，有答案用例 14/14，6 个负例全部通过；20 次业务请求、20 次模型调用，14,281 Token，按冻结价格估算人民币 **0.045620 元**，未知调用 0。完整合成结果见 `evidence/sl-003-bailian-20.json`。

首轮 v1 曾出现 1 个语义错误：拒绝密码请求，却引用无关水循环资料。没有放宽测试；新 v2 明确拒答/资料不足必须 `insufficientEvidence=true` 且无引用，再重跑完整 20 例通过。另一次初始验收脚本把 `manualCompletedAt` 误读为布尔字段，在首份已生成计划后中断，修正后重新执行；未计入最终 20 例成绩。

## 其他验证与边界

适配器测试覆盖 401、429、超时、截断、错误结构、非法引用、取消、晚到用量及原 OpenRouter 回归。原版聊天页已用真实百炼流式回答、打开原文引用、刷新持久化；原版计划页已保存真实计划、标记完成并刷新，390px 无横向溢出。旧 OpenRouter 历史仍可查看。

这些结果验证固定合成样本与当前模型组合，不代表任意学习资料都能获得同样成功率。Letta 接入由后续 PR 单独交付；本 PR 不切换生产。
