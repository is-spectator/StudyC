# Letta 接入交付状态

目标：完成 SL-000～015 的全部 PR，逐项完成本地验收。生产部署不在本次工作范围。

| PR | 当前状态 | 远端 PR / 已有证据 | 尚待完成 |
|---|---|---|---|
| SL-000 | 已提交，待合并 | [#25](https://github.com/is-spectator/StudyC/pull/25)，SDK0.8.90/CLI0.34.77/Node24.22.1：中文工具、双用户、跨会话/重启记忆、取消、三断线窗口、受控重建与完整备份恢复通过 | 容器运行隔离由006验收 |
| SL-001 | 已提交，待合并 | [#21](https://github.com/is-spectator/StudyC/pull/21)，版本化适配与统一引用校验，98项测试 | 由后续008增加Letta执行版本 |
| SL-002 | 已提交，待合并 | [#22](https://github.com/is-spectator/StudyC/pull/22)，PGlite50、PG41及最终PG20、部署25项通过 | 由008接入每轮gateway计量 |
| SL-003 | 已提交，待合并 | [#23](https://github.com/is-spectator/StudyC/pull/23)，真实20/20，14,281Token；配置/适配器76项通过 | 后续整体验收重复检查 |
| SL-004 | 已提交，待合并 | [#24](https://github.com/is-spectator/StudyC/pull/24)，档案PG7、PGlite27（含账本HTTP）、桌面/390px/冲突/双账号通过 | 由010/011接入确认记忆与计划 |
| SL-005 | 已提交，待合并 | [#26](https://github.com/is-spectator/StudyC/pull/26)，v25映射/冻结档案/外发意图/事件去重/候选/outbox；PGlite与PG45项回归，最终映射9项两引擎通过；v25全后端707项通过 | 由008接入执行 |
| SL-006 | 已提交，待合并 | [#27](https://github.com/is-spectator/StudyC/pull/27)，独立Linux数据卷、无能力非root、防火墙、HMAC管理、真实百炼JSON/引用与双用户隔离、5次独立冷启动、OOM/磁盘/停止验证通过 | 由008接入逐轮gateway |
| SL-007 | 已提交，待合并 | [#28](https://github.com/is-spectator/StudyC/pull/28)，只读冻结passages/档案工具；逐次身份/范围/租约/epoch校验，重复与累计限额；PGlite和PG各26项通过 | 由008消费gateway票据 |
| SL-008 | 已提交，待合并 | [#29](https://github.com/is-spectator/StudyC/pull/29)， v26逐轮账本/票据/短租约/已确认停止；真实两轮、5个SIGKILL窗口、1.6秒取消通过；全后端747项及最终PG/PGlite45项通过 | 已接入009 |
| SL-009 | 已提交，待合并 | [#30](https://github.com/is-spectator/StudyC/pull/30)， v27一次接管、冻结档案/协议v2；全后端759、PG20、前端178、部署25；真实双账户聊天/引用/取消重试/资料切换/PNG OCR/计划进度/65秒SSE通过 | — |
| SL-010 | 已提交，待合并 | [#31](https://github.com/is-spectator/StudyC/pull/31)， v28确认候选/受控副本/outbox/独立fsync清空journal；全后端768、PG53及最终30、前端178；真实双账户/重启/清空/旧重试隔离与原生卷6项通过 | — |
| SL-011 | 已提交，待合并 | [#32](https://github.com/is-spectator/StudyC/pull/32)， 档案默认/本次覆盖/v2冻结/清空失效；全后端779、PG45及最终39、前端178；真实15/30分钟两份计划、引用/幂等/完成进度/390px通过，保留2次TLS失败及未知用量 | — |
| SL-012 | 已提交，待合并 | [#33](https://github.com/is-spectator/StudyC/pull/33)， v29不可变版本UTF16分片/队列/原始页/生命周期；全后端789、PG43、PGlite38；真实PG CLI与本地36,045字符双版本后台42片段/版本，模型调用0 | — |
| SL-013 | 已提交，待合并 | [#34](https://github.com/is-spectator/StudyC/pull/34)， v2片段快照/Letta v3/原文引用；全后端818、前端178、PG56；固定20题召回通过，真实尾部/切换资料/资料不足3轮与390px通过 | — |
| SL-014 | 已提交，待合并 | [#35](https://github.com/is-spectator/StudyC/pull/35)， v30章节样本/缓存/逐子调用账本；全后端827、前端178、最终PG37；真实三长文9章及9章缓存复用、后部引用、390px通过 | — |
| SL-015 | 已提交，待合并 | [分支](https://github.com/is-spectator/StudyC/tree/codex/sl-015-operations)， v31聚合指标/暂停与兼容回退/完整备份恢复；真实78表+3原生卷、清空不复活、10轮OCR/Agent、PG39及部署25通过 | — |

PR 按依赖堆叠提交（001→002→003→004），每个 PR 只包含自己的增量。全部业务代码归 StudyC。完整验收标准见 `letta-pr-plan.md`；此表只记录状态，不替代验收标准。
