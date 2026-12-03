# Letta / 百炼真实兼容性探针

独立开发工具，不被前端或生产 API 导入。Node **24.22.1**、SDK **0.8.90**、Letta Code **0.34.77** 与完整 lockfile 固定。需要 git。先在此目录运行 `pnpm install --frozen-lockfile --ignore-scripts`。

```sh
node probe.mjs --run --secrets /absolute/private/bailian.json \
  --state-root /absolute/private/isolated-spike-state
```

只使用合成资料与合成偏好，最多18次模型调用，无自动提高预算。秘密 JSON 仅允许 DASHSCOPE_API_KEY、0600、非符号链接。真实密钥仅留在控制端的推理 gateway，子运行时只有随机本地令牌。所有状态在指定私有目录内；不要传入真实用户状态目录。`probe-result.json` 是脱敏结果，完整状态不能上传仓库。

探针覆盖两用户/多 Conversation、中文工具与流式事件、跨 Conversation 偏好、运行时重启、拒绝自主记忆写入、取消终态、三个实际 WebSocket 断线窗口、重连后新干净 Conversation 工具回调、干净 Agent 重建、停止后完整目录备份并恢复至原路径。已有成功探针的备份恢复可单独复核：在上述命令末尾加 `--restore-only`，只做一次恢复问答。

断线探针通过 `ws` 代理转发官方 SDK 的原始文本帧进行故障注入，不实现业务 WebSocket 客户端。仅转发追踪能证明的 before_forward 标为明确未转发；生产没有这份证明时必须保留 unknown。发现已保存 otid 的消息只能证明接收，不证明业务结果落库，也不能证明发送接口具备永久幂等。

容器基础镜像摘要已从官方 registry 核验。Dockerfile 为兼容探针准备；本轮真实模型记录在本机固定 Node 上取得，容器资源隔离由 SL-006 另做实测，不能把宿主机成功当容器验收通过。
