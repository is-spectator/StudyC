# SL-000：Letta 与百炼真实兼容性结论

2026-12-01 决策：采用官方 Agent SDK 连接显式管理的 App Server local backend，控制端经受限推理 gateway 使用百炼；不采用 Letta Cloud 或 V1 REST SDK。StudyC 仍是业务、身份、档案、队列、引用与预算的权威来源。[SDK 部署说明](https://docs.letta.com/agent-sdk/deployment)

## 固定组合与证据

| 项目 | 验证值 |
|---|---|
| Node | 24.22.1（CLI 声明支持的版本） |
| Agent SDK / Letta Code | 0.8.90 / 0.34.77，独立 package + 完整 lockfile |
| 模型 | qwen3.7-plus-2026-05-26，北京兼容端点，thinking/search 关闭 |
| 容器基础 | node:24.22.1-bookworm-slim，官方 index digest `sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c` |
| 已执行位置 | 本机固定 Node，真实 SDK/App Server/百炼；非模拟模型 |
| 容器边界 | 基础镜像摘要已核验，Dockerfile 已固定；容器运行、网络和资源限额实测属于 SL-006，尚未作为通过项 |

复跑工具为 `tools/letta-spike`。完整合成结果见 `evidence/sl-000-letta-probe.json`。最终生命周期探针15次实际模型请求、5次工具回调，15次均报告用量，总计14,969 Token，按冻结价估算0.035212元。另做一次独立完整备份恢复问答通过；该次结束时未捕获最终用量，保留 unknown，不将它计算为零。

冷启动（含配置连接及 App Server 就绪）886–904ms；采样主进程峰值 RSS311,312KiB，约304MiB；完整问答2.6–12.5秒。它们是本次小样本宿主机指标，不是容器峰值或服务承诺。API 与每用户 Letta 运行时必须分资源组。

## 实测通过及发现

- 真实中文资料问题完成工具→模型往返和流式输出；最终内容可解析。生产的严格 JSON 与原文引用合同仍由共享校验器强制，直接百炼严格结构化能力另见SL-003的20项真实验收。
- A的30分钟/先举例偏好可跨Conversation读取，B不知道。运行时停止重启后，同一Agent仍能读取；关闭Dreaming且只暴露一个资料工具。
- 要求Agent自主把30分钟改成90分钟后，实际记忆文件哈希完全未变。模型曾口头声称已更新，这不构成提交证据；产品只能用StudyC确认档案及同步状态判断是否保存。
- 取消先收到请求响应，再观察到 `interrupted` 终态及 `isProcessing=false`。不能把发出abort等同于已经停止。
- 发送前代理截断：零新增调用；转发后但未收到回执截断：通过规范Conversation中的otid消息核对为已接收；已收到带otid的update_queue后截断：也能核对到消息。只有探针代理的转发证据能证明第一种未发送；生产传输未知时仍须保留待核对。
- 断线后的工具注册必须重新提供。恢复检查后在新干净Conversation中再次完成资料工具往返。取消后的旧上下文直接再次发送曾返回旧中断结果，首版采用新执行上下文，不承诺续跑取消中的回合。[连接生命周期](https://docs.letta.com/self-hosting/app-server/protocol-lifecycle)
- 同一运行时中的Conversation为 `local-conv-N`；不同用户运行时可以出现相同Conversation ID。它不是UUID，也不是全局唯一键。run ID可能缺失；otid、事件序号和发送幂等不能混为一谈。
- 停止进程后复制完整A目录、保留原目录、从备份恢复至原路径，再启动并用同一规范Agent读取到30分钟。重建不含偏好的干净Agent回答“不知道”。不假设git工作树能安全移动至任意新路径。

## 完整状态清单与约束

每用户私有根目录同时承载 `LETTA_CONFIG_DIR` 与显式 `LETTA_LOCAL_BACKEND_DIR=<root>/backend`；连接时必须设置实验local开关，服务启动始终 `--backend local`。cwd与SDK会话cwd同样指向用户根，不能让默认`.letta`写入共享项目目录。环境只传PATH、语言和这些固定运行设置，没有Clyna、数据库或供应商密钥。

必须整体保存根目录：backend中的Agent、Conversation、provider配置、MemFS仓库及git元数据，以及settings、state、transcripts、cron/remote设置、cwd内`.letta`等。实际记忆在 `backend/memfs/<agent>/memory`，包含human.md与MEMORY.md。仅备份这两个文件不足以恢复规范外部标识与对话状态。

供应商密钥仅由控制端gateway读取；运行时provider auth只含可吊销的内部临时令牌。禁止把完整状态或auth.json提交仓库。工具白名单、权限回调与baseTools/skillSources为空是应用授权的一层，不能替代容器文件系统和网络隔离；这些隔离由SL-006验证。[记忆初始化说明](https://docs.letta.com/agent-sdk/memory)

## 后续PR必须遵守的决策

1. 一个用户/记忆代次一个有效Agent与完整运行时根。清空递增代次并停用旧映射；新干净Agent通过后才显示清空成功。StudyC确认档案投影到受控记忆，模型不能修改权威档案或任意记忆文件。
2. Conversation键包含runtime、user、thread、来源范围摘要、epoch与执行上下文版本。资料选择变化或失败上下文重试切换新Conversation，旧UI历史保留但不整段导入模型。
3. 外发前持久化intent与otid，确认与终态分别保存。断线只触发核对，不盲目重发；找不到消息也不能据此断定未发送。未确认停止时保留占用或隔离运行时，旧租约不能写结果/记忆。
4. 推理gateway逐次预留并结算调用账本，覆盖压缩和其他附加调用。工具只允许读取冻结资料与确认档案，逐次校验租约、身份、来源和epoch；关闭任意文件、shell、浏览、技能安装、Dreaming与历史搜索。
5. 首版Agent并发每用户1、全局1；最大模型调用6、工具4、整轮90秒、单模型45秒、工具5秒、协议15秒、取消确认10秒。租约每5秒续租、窗口15秒，整轮上限不随续租延长。达到任一上限停止下一次外发。SDK结构化输出修复次数设0，其他SDK重试也必须经过gateway预算。
6. 流式内容只作“生成中”预览，最终经共同JSON/引用校验后才落库成功。只有成功业务提交可产生候选与outbox；模型的“已记住”文本不代表长期记忆提交。

## SL-006 补充验证

受限容器及Linux原生独立状态卷实测见 `sl-006-runtime.md` 与对应真实证据。
SDK的 `outputFormat: json_schema` 自动注册保留工具 `StructuredOutput`，该纯结构序列化工具会绕过自定义权限回调；
因此gateway只允许名称与本轮冻结schema完全相等的这一保留工具，其他读取工具仍须逐次授权。
真实百炼返回结构化结果后，经共享passage解析与原文引用校验通过（包含UTF16偏移）。
SDK设置 `maxRetries:0`；序列化完成后仍可能发生额外模型请求，必须全部经过账本预留，不能只计最终两次。
容器cwd固定 `/state/workspace`，HOME由镜像用户定义，避免CLI全局配置与项目配置同路径冲突。

这些决策消除了接口和状态假设，可开始后续B批次；不表示B批次已实现或已完成试运营验收。
