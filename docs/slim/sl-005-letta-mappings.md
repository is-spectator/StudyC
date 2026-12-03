# SL-005：Letta 执行映射与记忆代次

追加v25，仅在StudyC命名空间增加epoch、runtime、Conversation、job上下文、submission、event、candidate、outbox八张表。共享身份表及旧业务表不改写；没有前端管理入口，没有容器/模型密钥字段。

每用户仅一个active/resetting代次；每用户/代次仅一个runtime和有效规范Agent绑定。状态位置只保存服务端生成的UUID key，由后续管理服务解析至私有根。SDK、App Server和Node版本固定。绑定后的规范外部标识和身份不能被更新。

Conversation绑定thread、来源版本/hash摘要、epoch、runtime和上下文版本；初始化并发只产生一个有效绑定，失败轮换新版本且不抹掉旧记录。外部Conversation标识保存原始字符串，唯一约束范围为runtime，不假定UUID或跨运行时全局唯一。服务检查学习集、thread与资料归属。

job上下文冻结来源范围和由用户确认的档案版本/字段，修改档案不会改变已有任务；重置到新epoch后旧job不能重新绑定新记忆。submission按attempt唯一保存外发intent、otid、接受/未知/取消/终态、可缺失的run IDs及检查点；建立intent要求精确的有效租约、配置、输入快照、冻结job上下文及规范Conversation，重复intent不产生第二个外发身份。

事件按submission/event key去重；连接级序号按独立connection key约束，相同序号在不同连接中允许出现。记忆候选必须关联已成功提交的当前业务attempt；outbox关联真实档案历史版本、epoch及可后绑定的runtime，同一版本只投影一次，payload与身份不可变。具体确认/同步行为在SL-010实现。

## 验证范围

PGlite与独立PostgreSQL测试覆盖并发初始化、同范围/变更范围、上下文轮换、两runtime相同外部Conversation ID、规范身份不可变、跨用户/学习集/资料拒绝、旧租约/伪造快照拒绝、冻结档案、重置后旧job拒绝、事件去重与不同连接序号、未完成业务候选拒绝、账号级联删除、真正v22升级与函数漂移拒绝。

此PR不启用Letta产品流量。容器管理、工具授权、执行恢复分别在SL-006/007/008接入，不能用schema唯一性替代运行时和工具授权。

2026-12-01：PGlite与PostgreSQL的映射/历史迁移/计划回归均45项通过；增加选材切换负例后的最终映射9项另跑两引擎。类型检查通过。全量后端首轮698项中695项通过，另外3项为历史迁移测试的清理及最新版本断言过时，修正后37项对应迁移/计划回归通过；不改旧迁移校验规则。
