# SL-004：用户确认的学习档案

在原 StudyC 账户菜单中增加“学习档案”弹窗，只提供目标、每天可用时间、讲解语言与讲解方式。沿用五组原版页面与已有原生对话框，不增加档案中心。打开、编辑、读取档案不会调用模型。

StudyC 保存当前版本与不可修改的历史版本。未填写时返回 version=0、source=null、confirmed=false；保存后来源只能是 user、confirmed=true。首版没有模型写入接口，也不会把 AI 推测当作用户已确认。字段严格校验，拒绝额外身份、来源或确认字段。

`GET/PATCH /v1/study/learning-profile` 沿用 Clyna 会话、预期账户、Origin、CSRF、写入限流及 no-store。只允许当前账户，无 userId 参数。PATCH 要求 expectedVersion；两个窗口用同一版本保存时只有一个成功，另一个返回409并显示重新读取入口，保留原输入，不自动重放。删除账户级联删除全部档案记录。

数据库迁移为 v24，仅追加两张 StudyC 表及历史不可变约束。旧迁移 checksum/fingerprint 不变；重复迁移幂等，约束漂移会拒绝启动。

## 已执行验收

2026-12-01：PGlite 与独立 PostgreSQL17.9 的 7 个档案测试通过，覆盖刷新读取、并发冲突、账号隔离、未登录/CSRF/Origin/授权字段拒绝、长度/类型、历史不可变、删除、真正 v22 升级及漂移；25 项部署路由检查通过。

隔离 Chromium 实际操作：A 编辑并保存、刷新读取；两个窗口冲突并重新读取；B 无法看到 A 档案；390px 下编辑、保存和 Escape 关闭，无页面异常或横向溢出。显式 aria-label 保证已填内容不会改变文本域和选择框的可访问名称。截图本地保存在 `/tmp/studyc-slim-qa/profile-desktop.png` 与 `profile-mobile.png`。

档案影响模型与计划的行为由 SL-010/011 接入。此 PR 只交付由用户掌控的档案存储与编辑。
