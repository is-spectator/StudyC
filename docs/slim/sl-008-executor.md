# SL-008 多轮执行、取消与恢复

StudyC仍使用原队列、job与attempt作为唯一业务调度。新增明确的schemaVersion=3、
execution=letta、letta-scoped-passages-v1身份；旧OpenRouter与百炼直连配置保持原样，
直连适配器拒绝Letta身份，registry仅匹配显式配置。产品开关与聊天页面接线由SL-009完成，
本PR先通过独立真实链路验证，目前只启用chat_answer，计划接线按SL-011实施。

## 权限、预算与执行边界

Manager新增HMAC认证的prepare操作：先准备私有卷并把内部推理令牌交给控制端，数据库仅存其SHA256，
登记只读catalog后再启动容器。新v26表study_letta_gateway_grants不更改v25对象。
推理gateway独立持有供应商密钥，容器没有模型Key；GET仅提供固定模型目录，POST必须重新检查本轮
grant、user/set/job/attempt、精确租约、frozen input/config、epoch、runtime及Conversation。
grant绑定原租约hash，旧容器不能继承新Worker换发的租约。租约同时检查数据库真实时钟，
控制端缓存的旧时间不能复活已过期请求。SDK、CLI、模型与端点均固定。

每用户/全站首版一个实际Agent任务；未核对或停止未确认的submission独立保留占用，租约过期本身不释放。
短租约15秒、心跳5秒，续租不超过原started_at+90秒；单模型45秒、工具5秒、取消确认10秒。
每轮最多6次实际模型请求和4次工具调用，含SDK自动注册的StructuredOutput。日次数/Token/CNY预算
仍沿用账本保守配置。每次请求先预留，再标记sending，所有模型往返及附加请求均经过同一gateway。
证明尚未进入供应商传输的失败退回not_sent；已发送而无完整用量保留unknown及占用，不算零费用。

Gateway先完整接收上游有界响应，再校验工具批次、冻结schema和参数，并原子预留全部工具票据，之后才
转交SDK执行。读工具消费一次票据；重放不会再次读数据。未知工具、越界来源、伪造schema、重复事件和
超额批次不会到达执行回调。SDK serializer发出后关闭后续模型外发（maxRetries=0），避免SDK取消竞争
带来的无意义附加收费；该关闭不取消正在回传的serializer结果。客户端只收到经统一JSON/原文引用校验
的最终业务结果；reasoning、内部工具日志和原始错误不用于页面输出。

## 持久化与故障恢复

发送前保存intent、固定otid、context、原租约hash和总截止时间。SDK send返回只说明传输接受，
不能据此标记已确认；带同otid的队列记录或已观察到的模型请求才是正面证据。accepted事件、
可用run IDs、terminal候选及其hash分别保存，序列化后的规范结果先持久化，再由原GenerationStore
独立提交一次业务结果；该提交再次检查当前租约、epoch与terminal候选，不接受旧Worker迟到结果。

取消撤销grant、调用SDK abort并确认实际容器停止。不能确认则quarantined，继续保留外部占用。
原Worker重启时先恢复核对，再领新任务：只读catalog允许管理连接读取规范Conversation，按otid查找消息；
没有找到不能证明从未发送。确认停止后退休旧上下文，原任务中断，重试采用新Conversation。
模型已完成但业务未提交的候选保留为审计，失去原租约后不会偷偷写成成功；已成功提交则保持成功。
断线后的新SDK连接重新注册完整工具，旧UI历史的处理属于SL-009。

## 真实验收

- `evidence/sl-008-executor.json`：真实Docker/App Server/SDK/百炼，两轮3+3次模型请求，共11,906 Token；
  全部报告用量，冻结价格估算0.025690元。原文引用与UTF16偏移、业务保存、相同请求重放、停止后恢复相同
  Agent/Conversation全部通过。没有模拟模型替代。
- `evidence/sl-008-crash-windows.json`：五个独立真实进程在指定窗口被SIGKILL后，重开持久数据库及容器状态。
  外发前、发送回执不明、确认后、terminal持久化而业务未提交、业务已提交但回复丢失，全部通过。
  每个窗口恢复前后的模型调用数完全一致；确认后中断的调用保留unknown和正预算。
- `evidence/sl-008-cancellation.json`：真实模型传输过程中显式取消，1,589ms内确认实际容器停止，
  submission=stopped、job=cancelled、没有结果；未知用量仍保留预算。
- v26全后端52文件、747项通过；随后新增/收紧的执行、映射、工具与gateway检查在PGlite和真实TLS
  PostgreSQL各45项通过，包含数据库时钟过期校验；最终事件相关18项两引擎通过。
  HMAC管理4项、API客户端5项通过，TypeScript与构建通过。

## 复现

沿用SL-006固定镜像与私有密钥文件，先build backend。固定Node24.22.1运行：

```sh
node services/letta-runtime-manager/verify-executor.mjs sha256:IMAGE_ID --bailian-secrets /absolute/private/bailian.json
node services/letta-runtime-manager/verify-executor.mjs sha256:IMAGE_ID --bailian-secrets /absolute/private/bailian.json --cancel
node services/letta-runtime-manager/fault-acceptance.mjs sha256:IMAGE_ID /absolute/private/bailian.json
```

使用本机18981端口与新合成账号/私有数据库，每场景有独立marker；恢复工具只接受自身标记的
`.local/letta-executor-qa-*`目录，不能指向真实用户数据。供应商Key不会写入数据库、容器、报告或仓库。
故障验收保留私有目录供核对；不清理其他Docker资源，也不部署生产。
