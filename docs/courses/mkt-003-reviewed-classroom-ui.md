# MKT-003：OpenMAIC 原生课堂接入 StudyC

日期：2026-12-07。依赖 MKT-002 / PR #49，目标为 StudyC slim 的市场课程接入序列。

## 交付与边界

StudyC 的 `/platform/classroom/:sessionId` 现在承载真正的 OpenMAIC 原生课堂。运行入口保留上游 `ClassroomSurface → Stage → PlaybackChromeRoot`，使用原生画布、播放控制、场景渲染、聊天及白板组件。StudyC 宿主负责登录、唯一学员卡、草稿、提交、服务端判分和学习记录；原先重画课堂的 React 页面已经移除。

课程仍是 OpenMAIC 生成、经 Codex 修订审核的《一半的菜地，究竟占多少？》。它只有 **1 个原生 interactive scene**；开场、诊断、讲解、练习、迁移、回顾是该 scene 内的 **6 个 StudyC 学习步骤**，不能当成 6 个 OpenMAIC 页面。市场卡片、应用课程、我的课程和首页续学入口一并接通；分数知识状态闭环仍留给 MKT-004。

| 部分 | 本次接入 |
|---|---|
| 原生播放器 | 固定 OpenMAIC 1.6.1、commit `0ec55e460d43a5d01d46735962ba140c31c108e2`；完整 Next 应用的课堂运行组件 |
| 课程画面 | 校验审核 HTML 的 SHA-256 后，保留其 HTML/CSS/SVG 与交互渲染，注入受控 StudyC 消息桥 |
| 教学状态 | 仍由 MKT-002 会话确定当前步骤、标准/补充路径、原始答案、反馈和已展示帮助 |
| AI | 使用 OpenMAIC 原生 Pi 课堂 Agent 和流式聊天；当前服务端模型配置为 `studyc-qwen:qwen3.7-plus`，classroom 继承 llm slot |
| 数据 | StudyC 保留答题与证据；原生课堂文档及其已保存的运行记录使用独立 OpenMAIC PostgreSQL 库，并按 StudyC 账户隔离 |

源码入口、MIT 许可、上游版本、补丁与新增文件均纳入 `integrations/openmaic/`。准备脚本从固定提交生成 `.local/openmaic-native`，再应用 `patches/` 和 `overlay/`，不要求复制作者机器上的运行状态。开发依赖缓存是可选加速方式，独立安装使用上游固定 pnpm 版本。具体过程见 [原生运行环境说明](../../integrations/openmaic/README.md)。

## 课程与状态桥

原审核 HTML 保留为不可变对照资产。适配器在运行前移除本地判分、隐藏提示表、原本地总结和直接修改进度的事件处理，接回服务端命令与回执。原生模板仍含课程展示结构；它不作为 AI 的全文输入，也不拥有判分权。不能据此声称浏览器只下载了当前题的所有源码。

- 原生交互页处于不含 `allow-same-origin` 的 sandbox。它只向当前 native 宿主发有限消息；两层宿主校验实际窗口、来源、会话和通道标识。协议中的 `nonce` 是按会话 ID 确定性生成的 SHA-256 通道标识，不是随机秘密或认证凭据；账户认证与服务端 owner 校验仍是权限依据。
- 每次输入先保留账户隔离的本机草稿，停止输入 700ms 后保存；提交、求助、暂停、结束和 AI 提问前先同步草稿。服务器确认前不显示已保存或本地判对。
- 原请求 ID、版本与回执继续使用 MKT-002 的幂等机制。丢失响应可查询原操作或原样重试；多页面冲突保留本机输入，等待选择同步方式。
- 正确答案编辑后必须重新提交，包括改动后又改回原文。服务端保存原始分子分母；图形与数值、算式与数值仍须同时正确。
- 三层审核提示保留原课的帮助窗口。模型帮助和审核提示分别标记来源，模型帮助不消耗三层提示的序号。
- 作答提供轻量的“这次有人帮忙吗”选择，默认“不清楚”。只有明确提供的成人帮助信息进入提交，不把默认未知自动当成独立作答；选路仍由服务端结合真实作答与帮助记录决定。
- 同一 StudyC 会话使用固定原生 stage ID。重复打开复用原生文档；适配器更新时替换审核 scene，保留数据库里已经存在的运行记录及白板字段。这不代表白板绘制跨刷新持久化已通过验收。

原生对话支持“难一点／简单一点／回到原题”的受控换题工具。AI 根据当前学情和对话提出新的情境、分数参数及分步支持，服务端校验后编译独立加练活动，题干、图形、输入和判分同步更新；原题的草稿与作答仍保留。模型不能自行提交 HTML 或评分规则，变式的帮助与证据单独保存。详见 [动态练习与验收记录](mkt-003-dynamic-practice.md)。

数学讲解沿用已审核标准/补充路径。年龄、阅读支持进入 AI 的最小上下文；本次没有新增按性格实时改写整堂课的能力，也不宣称原生 HTML 已实现所有 `presentation.density` 展示变体。

## 原生 Agent 与身份边界

这节课的聊天已切换到 OpenMAIC 原生 Pi，**不走原 `ClassroomAiService` / Letta 队列**。StudyC 原有课堂及其他功能继续使用既有服务。原生对话由 OpenMAIC 保存，StudyC 保存帮助曝光及答题证据，二者职责不同。

模型请求先由服务端读取当前账户的课堂事实，再替换浏览器传入的课程快照、角色和模型覆盖值。Agent 获得当前题、首次与后续提交、已确认帮助、保存草稿及最小阅读支持；服务端权威学情单独标注，不当成普通 HTML 的静态描述。完整学员卡、后续题、私有判分规则和未展示提示不进入这份上下文。

首个可见模型输出发出前先保存 E 级帮助记录；展示后再确认 ACK。记录明确是首段摘录或白板展示记录，不伪造完整讲解文本。服务端不接受模型作出的判分、推进步骤或掌握决定；提示词要求模型不擅自宣布掌握，但不能保证生成文本绝不误说。步骤变化会停止当前流。未成功展示的帮助不冒充已经看到，提交后的帮助不倒改此前证据。

原生服务每次验证 StudyC 当前 cookie 身份，关闭匿名和共享单用户模式。课程文档、运行记录和资源读取都按 owner 限制，消费者入口不开放编辑、发布或生成课程。开发环境使用单独的 `studyc_openmaic_native` 数据库和独立加密密钥，作者试课服务及数据库不受影响。

## 本地启动

先准备固定上游源码与依赖：

```sh
node scripts/setup-openmaic-native.mjs
```

终端一启动 StudyC，网页为 `http://127.0.0.1:5203`，API 为 `18803`：

```sh
STUDYC_NATIVE_ORIGIN=http://127.0.0.1:3312 \
STUDYC_LOCAL_PORT=18803 STUDYC_LOCAL_WEB_PORT=5203 \
STUDYC_LOCAL_PROFILE=course-market-qa \
npm run slim -- --letta-config /absolute/private/slim-letta-runtime.json
```

这里的 Letta 配置供 StudyC 原有功能使用；仅验收这节原生课堂时可以省略 `--letta-config` 参数。原生课堂模型使用下一个服务的 OpenMAIC 配置。

终端二启动原生课堂，默认端口 `3312`：

```sh
STUDYC_API_ORIGIN=http://127.0.0.1:18803 \
STUDYC_WEB_ORIGIN=http://127.0.0.1:5203 \
node scripts/openmaic-native.mjs \
  --env-file /absolute/private/openmaic.env \
  --config /absolute/private/openmaic.yml \
  --bailian-secrets /absolute/private/bailian.json
```

环境文件提供现有本机 PostgreSQL 连接；启动器在该实例中创建独立原生数据库。模型 YAML 及密钥从私有文件读取，不放入浏览器或版本库。原作者试课端口 3310、旧样课端口 3311 均无需停止。生产环境的同认证域或网关配置尚不属于本次本地交付。

StudyC 首页提供“进入验收账户 A / B”，也可用 `learner-a@studyc.local`、`learner-b@studyc.local`，密码均为 `local-acceptance`。仅用于回环验收服务。登录后从 `/platform/market` 选择分数课并应用，即可进入正式课堂；`/platform/courses` 以及首页“孩子的课程”展示已有课堂，继续使用原进度。统一使用 `127.0.0.1`，避免与 `localhost` 的会话混用。市场入口的协议及验收见 [市场与课程入口补齐](mkt-003-market-entry.md)。

## 验证与限制

已通过：前端 379 项、相关后端 60 项、原生边界 8 项，以及前后端类型检查和构建。原生 `/api/health` 返回 200，未登录受保护课堂返回 401。前端构建仍有既有主包体积提示。最终前后端检查日志位于 `/tmp/studyc-native-qa/final-frontend-tests.log`、`final-backend-tests.log`、`final-frontend-build.log`、`final-backend-typecheck.log` 和 `final-backend-build.log`。

真实浏览器已通过原生课堂挂载与开场、错误诊断 → 补充讲解 → 练习选错图形、提示已签发后刷新并只确认一次 ACK、输入后立即刷新、暂停/恢复、练习订正、迁移题、回顾、完成后刷新及返回课程。完整结果为 3 道题、4 次作答、2 次已确认帮助；首次错误与帮助历史保留，显式选择无人帮助也不会抹掉既有帮助。检查使用真实 StudyC API、原生服务和保存记录，记录在 `/tmp/studyc-native-qa/flow-result.json` 与 `finish-result.json`。

真实原生 Pi 对话验证：先提交图 B、2/6，再把分母改为 13 而不提交。Agent 正确说出“图 B、分母 13、修改后未提交”，没有直接给答案。模型帮助签发并确认仅一条，刷新后展开原生 Q&A 仍可读到同一对话。记录在 `/tmp/studyc-native-qa/ai-result.json`。上述完整流程未出现页面异常或失败请求。

HTTP 边界另行通过：未登录返回 401；跨账户原生课堂、文档与阶段元数据返回 404；消费者改课入口返回 403；A/B 账户的模型配置均不返回明文服务密钥或会话凭据。补充检查记录在 `/tmp/studyc-native-qa/ownership.json`。

390×844 窄屏已实际加载，课堂/聊天切换、原生输入框与白板打开正常，无横向溢出或浏览器错误，记录在 `/tmp/studyc-native-qa/mobile-result.json`。原生横版课件缩放后偏小，当前建议用桌面验收。手机上完整作答、实际模型收发和播放操作尚未逐项验收。

本轮没有浏览器重测无历史学员的首次独立标准路径、丢失响应恢复或多标签冲突；对应底层逻辑沿用既有测试。没有把此前重绘页面的浏览器结果当作本次原生集成验收。

原生播放器保留浏览器语音播放和白板工具能力；真实 TTS 服务未配置，语音实际播放、白板实际绘制及隐藏面板时的曝光确认尚待浏览器证据，白板跨刷新恢复不作完成承诺。原生串流教学仍需抽查，自动检查通过不代表每次 AI 回答均适教。

MKT-004 尚未实现分数证据适配、知识重算和完整家长简报；完成课堂不会直接点亮知识地图。原计划 MKT-005 中的市场选课、应用和续学入口已纳入本次补齐；这不代表市场后续运营能力全部完成。本轮没有公网部署或真实家庭学习效果结论。
