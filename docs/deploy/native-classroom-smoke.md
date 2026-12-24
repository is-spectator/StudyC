# PA-02 · 原生课堂网关验收

**本地已验证，预发布待放行。** 这份记录对应 StudyC `slim@09e6409` 上的 PA-02。仅使用独立测试账号与数据库。未修改线上网关、账号系统或课程数据。预发布仍须用实际域名、TLS、账号链路和生产构建重复检查。

## 部署边界

| 调用方向 | 配置与约束 |
| --- | --- |
| 浏览器到 StudyC | `https://study.clyna.ai`。`GET /v1/study/classroom-sessions/:uuid/native-player/launch` 只给当前拥有者返回结构化启动信息。上限 1 KiB，禁止缓存。 |
| 浏览器到原生课堂 | 同一主机的 `/studyc/classroom/:uuid`、限定静态文件和消费者 API 反代至 `127.0.0.1:3312`。只允许同源嵌入课堂页，站点其他页面仍拒绝嵌入。保留 `__Host-planplan-session` 的主机范围。 |
| 原生进程到内部网关 | `STUDYC_API_ORIGIN=http://127.0.0.1:8791`，独立回环监听，仅接受对应 Host。原生进程先查询 `GET /v1/auth/web/session`，再用 Cookie 与预期用户头访问本人会话。写操作还需 Origin 与 CSRF。 |
| 内部网关到后端 | 身份查询到 8789。仅 native-player、native-context 的 GET 和 native-exposure、native-practice 的 POST 到 8790。外网不开放这四个回源接口。 |
| StudyC 后端到原生进程 | `STUDYC_NATIVE_ORIGIN=https://study.clyna.ai`，`STUDYC_NATIVE_HEALTH_PORT=3312`。健康探针直连回环地址的 `GET /api/health`，不带用户请求头、拒绝重定向、超时 2 秒，检查 JSON 成功与状态。禁用时撤掉原生地址。 |

原生进程的 `STUDYC_WEB_ORIGIN`、`STUDYC_NATIVE_ORIGIN` 与 `ALLOWED_FRAME_ANCESTORS` 均指向同一外部 StudyC origin。只运行已安装 StudyC 身份适配器的独立消费者实例，禁用匿名和共享账号。不能将 3310 创作实例作为学生入口。模板不会安装 Next 服务，浏览器启动描述中的 nonce 只区分消息通道。

## 生成候选配置

仅生成待评审文件。保留现有站点的证书路径、续期与可信代理配置，使用全新输出目录。未启用 `--enable-native-classroom` 时保留原业务 API 选项，原生路由不回退到 SPA。

```sh
python3 deploy/render-config.py \
  --study-cert /etc/tls/study.crt --study-key /etc/tls/study.key \
  --planplan-cert /etc/tls/planplan.crt --planplan-key /etc/tls/planplan.key \
  --planplan-root /opt/planplan/current/web \
  --enable-study-api --enable-native-classroom --output /tmp/studyc-pa02-review
```

检查 `review.json` 和 `clyna-study.conf`。在隔离站点检查 Nginx 语法、实际端口可达性及证书。内部 server 块须保持回环监听，不应经外部入口或通用 API 代理访问。即便原生服务的进程探针成功，仍需核对浏览器握手和草稿往返。

## 预发布操作与本地脱敏结果

使用两名独立测试学员 A、B，A 选择《一共能装几瓶？》。观察网络时不保存 Cookie、令牌、会话标识或原生教学 HTML。

| 步骤 | 本地实测与预发布通过条件 |
| --- | --- |
| A 登录后打开市场及应用课程 | 课程详情 200，首次创建 201，重复进入复用原会话。 |
| 从我的课程进入 | 会话读取与 launch 都为 200。启动 URL 与当前会话一致，StudyC 页为 DENY，原生页为 SAMEORIGIN，祖先限定本站。 |
| 等待原生和活动就绪 | 从预期 iframe 收到 `studyc:native:ready` 与 `studyc:lesson:ready`。校验 origin、窗口、session 和 nonce。仅 iframe load 不代表可操作。 |
| 点击开始，选择每瓶量，不提交 | 选择 1/8 升，自动保存 200，刷新后仍选中，草稿版本 1、正式提交 0。鼠标改选 3/4 升，刷新后版本 2、正式提交仍为 0。 |
| 分别验证拒绝路径 | B 请求 A 的 launch 得 404，缺预期用户头得 409，错误方法 405。公网原生回源、健康检查、非法 UUID 路径、未知业务路径均为 404。 |
| 停止独立原生实例 | 市场显示不可用并可重新检查，A 启动返回 503 且有重试按钮。B 新开课返回 503，课程数仍为 0。 |
| 重启后点击重新打开 | 在同一入口恢复 A 的原题、草稿版本 2 和已选值。宿主在等待活动握手 20 秒仍未完成时提供重试。 |

本地使用 Node 24.22.1、Nginx 1.29.8、隔离的 PostgreSQL 16、仓库本地验收 API、生产构建的 StudyC 前端和固定 OpenMAIC 1.6.1 开发进程。原始模板使用临时证书通过 `nginx -t`。浏览器试验将主机与端口改为回环测试值，合并本地测试账号与业务上游，关闭测试入口 TLS，额外只在测试副本代理 Next 开发热更新。生产模板未开放开发工具。异地身份服务、真实证书、外部模型对话与录音均未纳入本地结果。

## 回归与回退

```sh
python3 -m unittest discover -s deploy/tests
node --test integrations/openmaic/lesson-bridge/bridge.test.mjs
npm ci && npm test && npm run build
cd server
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test test/native-openmaic-classrooms.test.ts test/market-entry.test.ts test/reviewed-market-classrooms.test.ts
pnpm build && pnpm market:verify
```

本地启动器仍只支持回环地址。通过本地反代演练时，在启动器上将 `STUDYC_NATIVE_ORIGIN` 设为与 `STUDYC_WEB_ORIGIN` 完全相同的本地 URL，API 服务设置实际消费者进程的健康端口。直接运行方式见 [原生运行说明](../../integrations/openmaic/README.md)。

若启动、权限、跨站嵌入或保存任一项失败，停用新入口，恢复上一版网关配置并撤下 StudyC 后端的原生地址。保留课程、提交回执与草稿，不做数据迁移或回写。恢复后用同一账号和会话重新核对。
