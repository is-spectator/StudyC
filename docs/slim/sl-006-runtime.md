# SL-006 用户运行时与隔离验收

2026-12-01，本机真实 Docker + SDK/App Server 验证通过；Letta 产品功能开关仍关闭。
启动/停止及配置步骤见 `services/letta-runtime-manager/README.md`。

## 结果

`evidence/sl-006-runtime.json` 保留了真实百炼验收：11项通过，双用户并发初始化去重、
独立卷/网络/资源组、App Server 认证、只读工具与严格 JSON 原文引用、无 capabilities、
主机/供应商秘密和跨用户访问阻断、任意出口阻断、相同 Agent/Conversation/偏好重启恢复、
伪造 owner 拒绝、OOM 清理、磁盘软上限、五次独立冷启动、单例与退出确认。
四次模型调用共3,461 Token（输入3,317、输出144）；按冻结价格估算0.007786元。
完整测试71.432秒；初次A/B就绪4.198/3.402秒，五次全新冷启动4.708–4.945秒，
独立容器 cgroup 峰值267,243,520 bytes（约254.9 MiB）。这些是本机小样本，非生产容量承诺。

默认每容器768 MiB内存/同量swap、0.75 CPU、96 PID、256 FD、只读根、32 MiB noexec tmpfs；
磁盘64 MiB为1秒采样的软限制，不能保证写入瞬间不超过阈值。超过后停止并拒绝重启。
运行时使用单独 Docker cgroup；示例 manager unit 为独立128 MiB组，不挤占现有API的512 MiB组。
运行时最多2个在线容器供双用户验证；后续Agent实际任务并发仍按每用户1/全站1执行。

## 边界

仅独立 manager 拥有 Docker 权限。API与worker通过双向HMAC、短时窗、单次nonce的loopback
管理协议请求服务端生成的UUID映射，不能传路径、镜像或命令；响应也验签且限16 KiB。
模型容器不含Docker socket/共享DB/Clyna/供应商密钥，仅持有自己可吊销的内部令牌。
可信初始化器设置每命名空间IPv4/IPv6默认拒绝防火墙，随后exec替换成非root、全部能力清零、
NoNewPrivs进程；只出站到固定推理gateway，App Server仅在主机127.0.0.1发布并要求能力认证。
SDK会话禁用baseTools、技能、Dreaming，未授权工具由后续逐次租约检查进一步约束。

冷启动、OOM、健康/协议不符返回安全错误；无无限重启。Docker不可用/超时不被当作容器已停止。
API控制端读取供应商Key，未复制到状态卷；容器状态里只有内部推理令牌。管理token不返回浏览器。

## 原生数据卷决策

macOS共享绑定目录复测曾间歇出现App Server状态锁ENOENT；尚不能证明底层根因。
因此完整 `/state` 改用每运行时独立Linux原生Docker local卷，保留主机私有映射/令牌，
并以五次全新卷冷启动和完整模型往返验证。新layout marker明确拒绝非空旧布局，不能偷偷混用。
状态清单包括backend Agent/Conversation/MemFS/git、settings/auth/state/transcripts和workspace。
保留原规范ID和相同容器内路径 `/state`。清理只删自己的容器/网络，不删状态卷。

SL-008接入真正逐次计量推理gateway和队列；SL-015负责完整备份恢复、清空代次日志重放与生产部署前检查。
