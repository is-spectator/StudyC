# PA-08 · 图解补讲的审核、切换与回退

仅用于装瓶课第 1 版迁移题选对除法但数值错误时的自愿补讲。PA-03 的教案经过离线校验，署名、公开分发许可、配音预算和正式试播尚未签发。仓库内 [初始登记](../../server/supplements/registry.json) 为空。`current: null` 表示隐藏补讲，没有课件时原课堂照常使用。

## 工作目录

发布机运行编译器需要 Node 24。离线登记和验证已在 Node 22.22.1、23.11.0 和 24.22.1 上复验。固定来源为 [图解数学 1.2.3](https://github.com/is-spectator/tujie-math/tree/ccb424d538bc52dc4e18525c9d6036f7b2fd0e7d)，使用可信的只读检出目录。`ROOT` 必须位于两个站点的公共目录之外，不可包含软链接。只授权发布进程写入，Nginx 只读。不要把审核索引、候选目录和历史文件复制到 `dist` 或课程包。每个部署环境独立初始化一次。已存在的目录不能重新初始化。

```sh
cd server
pnpm install --frozen-lockfile
export ROOT=/opt/clyna-study/pa-lessons
export COMPILER=/opt/compilers/tujie-math-1.2.3
pnpm pa:lesson:check --compiler "$COMPILER"
# 由发布机注入 STUDYC_PA_RELEASE_AUTHORIZED=true 授予写入权限
pnpm pa:lesson:release init --root "$ROOT"
pnpm pa:lesson:release verify --root "$ROOT"
```

这些环境开关防止误用。发布权限依赖部署机的文件权限和作业授权。审核和发布使用独立的人工操作记录，不允许学员输入路径、审核人或调用此工具。`.release-lock` 串行化写入，发布进程异常退出时先确认没有其他写入者，检查临时目录和原清单后清理遗留锁。

## 生成候选

仅在完成署名、授权和预算核准后，由发布机额外注入 `STUDYC_PA_TTS_AUTHORIZED=true`，并在受控环境执行一次 `prepare`。普通 CI 禁用该操作。选择 `sponsored` 将脱敏旁白送往图解数学共享服务，由其使用百炼额度。选择 `direct` 将脱敏旁白直接发送给百炼，使用授权环境注入的 `DASHSCOPE_API_KEY`，会消耗该账号的额度。禁止将凭据写入命令、教案、日志或仓库。只有固定教案会进入该流程。

```sh
pnpm pa:lesson:release prepare --root "$ROOT" --compiler "$COMPILER" --version 1 --mode sponsored
```

- 先复跑 PA-03 的提交、八个输入摘要、CLI 和四题复算。额外锁定播放器模板。随后在同一渠道执行 `--check` 和 `--out`，输入相同，仅允许向新建目录写入一个 HTML。
- 对照 1 题就绪、0 待复核、12 段、去重 8 句和 168 字。direct 须匹配 `qwen-audio-3.1-tts-plus`、`longanfengyue_v3.1`。两个渠道都必须返回完整内嵌录音。任何非零退出、部分文件或报告差异都不改变当前版。失败不自动重试，以免重复计费。
- 独立核验导出外壳、教学 JSON、两段 JS 的 CSP 摘要、12 条 WAV 的 PCM 格式和每段实际时长。`durationMs` 为 12 段原速录音的时长之和，不含做题和暂停。数学指纹按例题、两练、收束题排序，与 `fractionTaskFingerprints` 对照。课件独立限 64 MiB，不调整原课包 2 MB 限额。
- `pending_review` 仅创建 `ROOT/<sha256>/index.html` 和 `candidate.json`。通过隔离预览检查署名、实际语音、题目、窄屏和本地两练。必须用本次摘要和真实审核人标识。没有通过试播时不运行下一步。

## 签核与切换

```sh
pnpm pa:lesson:release approve --root "$ROOT" --sha256 "$SHA" --reviewer "$REVIEWER"
pnpm pa:lesson:release activate --root "$ROOT" --sha256 "$SHA"
pnpm pa:lesson:release verify --root "$ROOT"
```

审核通过只增加版本记录，激活时重新读文件校验后才原子切换登记指针。禁止重复版本、覆盖摘要或重新启用已撤审文件。接入 PA-02 时先合入其网关改动并完成预发布复验。按 [现有部署流程](../../deploy/README.md) 向 `deploy/render-config.py` 追加 `--pa-lessons-root "$ROOT"`。保留原业务开关及证书参数。将 `deploy/pa_lessons.py` 随渲染和激活脚本一同交付。

**修改登记不会热更新 Nginx。** 每次切换都需重新生成候选、核对 `review.json` 与 `nginx -t`、按部署流程重载并验证 HTTPS 字节。只有当前审核版的 `/pa-lessons/<sha256>/index.html` 接受 GET、HEAD，禁止额外参数。其余路径返回 404。该响应允许本站嵌入，在隔离环境执行两段已核验 JS，禁止联网和表单外发。宿主页保持 DENY。后续 PA-10 使用 `sandbox="allow-scripts allow-forms"`，不授予同源访问。

## 回退与撤审

先撤下映射。运行 `disable`，重新渲染并重载，检查先前地址返回 404。再对保留的已审摘要执行 `activate`，重验、渲染和重载。下架有问题的版本用 `revoke`。没有可用旧版就保持关闭。禁止删改历史记录。可在文件损坏时关闭或撤审。紧急情况下直接移除 `--pa-lessons-root` 并重载，保持该前缀全部拒绝。

```sh
pnpm pa:lesson:release disable --root "$ROOT"
# 完成关闭映射和重载后
pnpm pa:lesson:release revoke --root "$ROOT" --sha256 "$BAD_SHA"
pnpm pa:lesson:release activate --root "$ROOT" --sha256 "$OLD_SHA"
pnpm pa:lesson:release verify --root "$ROOT"
# 重新生成配置并重载，核对当前和历史地址
```

## 本地验收记录

- `server` 下运行 `pnpm test test/pa-release.test.ts test/pa-lesson.test.ts`，12 项通过。仓库根目录运行 `python3 -m unittest discover -s deploy/tests`，33 项通过。普通测试全部离线，结构夹具不具备真实模板和内容摘要。
- 独立在回环 HTTPS、Nginx、Chrome 中使用固定编译器和真实播放器。配音服务由离线测试替身提供项目内已有示例录音。未发送旁白，不将示例当作本课录音。测试版及临时证书不进入仓库。
- 宽度 1200、390、320 像素均能播放、暂停、恢复、提交 3 和 8，显示 2/2。框内无法读取宿主页，跨站嵌入、外发请求、额外参数、未选版本及错误方法均被拒。测试只包含隔离宿主页，完整课堂返回流程属于 PA-10。
- 两份测试夹具分别登记到隔离目录。逐次实际加载网关后，两个地址的状态依次为 `200/404 → 404/200 → 404/404 → 200/404`。撤审第二版后重新激活被拒。以上不构成真实音频签发、正式部署或 #55 的预发布放行。
