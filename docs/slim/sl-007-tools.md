# SL-007 本轮资料与冻结档案工具

内部 `LettaToolGateway` 只提供 `study_material` 和 `study_profile`。
模型参数分别是选中sourceId数组和空对象；身份、学习集、job、attempt、租约、runtime、
Conversation和epoch全部由控制端闭包固定，参数中出现路径、URL、userId或额外字段会被拒绝。
本PR不开放HTTP工具路由，也不提供写计划、改档案或任意文件/网络工具。

每次调用在同一授权事务内检查：活动身份/可见学习集、当前running job与attempt、未过期精确租约、
完全一致的provider/input snapshot、active epoch、ready runtime/Conversation、running或accepted
提交记录、被冻结的thread/source摘要和仍存在的选中资料。更新过资料仍读job内的旧正文与版本，
物理移除或回收学习集即撤销。工具只返回冻结passage标签和原文，标注为不可信资料；不返回源文件路径、
控制端ID/令牌、供应商或数据库秘密。档案来自排队时版本，与后续编辑隔离。

限额为每submission累计4次工具调用、单结果64 KiB、累计128 KiB、单次5秒；资料本身仍限5份、
32 KiB正文。达到上限返回固定错误且不返回部分数据。数据库事件唯一键跨控制端去重，拒绝重复回调；
并发读同一累计预算会串行检查。审计仅存工具名、参数/结果hash与结果字节数，不复制正文或个人档案。
取消/超时不放出迟到结果；内部错误只返回安全枚举。后续SL-008同时约束SDK保留的StructuredOutput调用。

验收：17个新增集成测试，连同9个mapping回归共26项，在PGlite和真实TLS PostgreSQL各自通过。
包含未选/跨课程/跨用户、旧正文/旧档案、取消、租约替换/过期、epoch撤销、runtime隔离、未知提交、
退休Conversation、账号删除、资料删除、学习集回收、伪造claim、重复事件、跨实例并发预算、
资料注入无写副作用、取消/超时和秘密错误隔离。TypeScript通过。SDK实际接线与逐轮模型账本属于SL-008。
