# Slim 本地恢复工具

从仓库根目录执行。要求Python3、Node24.22.1、已安装的server依赖和可访问固定镜像的Docker。工具只支持带 `local-only.json` 合成标记的本地PGlite数据；不会接受生产数据库连接。所有目标必须为绝对、非软链接路径。备份和状态目录需0700、JSON/归档需0600。

## 备份

先停止本地API/Worker/管理器，等待正常关机确认。不要在运行中的PGlite目录上复制文件。命令会检查API端口、管理器锁、自有运行时及DB活动attempt/外部运行，检查失败不会给出有效manifest。

```sh
python3 tools/slim-ops/backup.py backup \
  --data-root /ABS/PRIVATE/slim \
  --runtime-config /ABS/PRIVATE/runtime-config.json \
  --journal /ABS/PRIVATE/memory-reset-journal \
  --target /ABS/PRIVATE/backups/backup-UNIQUE \
  --api-port 5190
python3 tools/slim-ops/backup.py verify --backup /ABS/PRIVATE/backups/backup-UNIQUE
```

`runtime-config.json`沿用管理器配置，包括data-root下的stateRoot、不可变image ID、非root uid/gid和端口。备份复制DB、文件和完整宿主状态，并逐一导出准确归属标签的整个native卷；不会读取供应商密钥或输出能力令牌。完整卷包括backend agents/conversations、MemFS/git、auth/settings、transcripts、workspace/cache，不能用human.md代替。manifest记录文件hash、schema/SDK/App/Node版本及全部卷；源文件或journal在备份期间变化会失败。备份含私有能力状态，不应入Git或公开下载目录。

## 隔离恢复

最新journal必须独立保存，不能只拿旧备份自带的清空记录恢复。目标目录和 `restore-<8～16位hex>` 命名空间必须全新；已有目录或卷会被拒绝，不覆盖原环境。

```sh
python3 tools/slim-ops/backup.py restore \
  --backup /ABS/PRIVATE/backups/backup-UNIQUE \
  --target /ABS/PRIVATE/recovery-UNIQUE \
  --latest-journal /ABS/PRIVATE/memory-reset-journal \
  --namespace restore-0123abcd
```

还原工具验证全部文件hash和native归档，导入全新本地卷，再用tar compare核对完整恢复内容。恢复卷与容器有独立namespace和归属标签，网络也独立。两份journal按用户/代次和请求ID合并去重；记录冲突、缺尾行、非私有权限或checksum错误会拒绝继续。还原结果是**离线、未接流量**状态。

实际演练脚本针对已记录的A/B合成场景：备份B=15分钟/epoch2，备份后清空到3。只做管理面SDK调用，不允许供应商传输，验证所有表hash、原会话ID、清空记录、材料/进度/费用及原runtime退役：

```sh
server/node_modules/.bin/tsx server/scripts/verify-recovery.ts \
  --restore /ABS/PRIVATE/recovery-UNIQUE \
  --backup /ABS/PRIVATE/backups/backup-UNIQUE \
  --output /ABS/PRIVATE/recovery-evidence.json
```

此验收脚本不是任意生产数据的一键恢复器，也不应指向原目录。正常恢复服务必须在接入流量前使用当前兼容二进制重放合并journal、核对外部运行与原授权；不能调用旧模型自动重发。生产PostgreSQL备份需要另接一致性dump并重跑真实恢复，不能直接复用PGlite目录工具。

## 核对与指标

服务停止后，以下脚本输出行数/hash、账本状态和聚合指标，不输出资料/问答正文。`ops-snapshot`还会拒绝活跃attempt或未核对外部运行；`slim-report`允许列出这些状态供排查。使用独立JSON输出文件，报表不是公开API。

```sh
server/node_modules/.bin/tsx server/scripts/ops-snapshot.ts \
  --data-root /ABS/PRIVATE/slim --output /ABS/PRIVATE/receipt-UNIQUE.json
server/node_modules/.bin/tsx server/scripts/slim-report.ts \
  --data-root /ABS/PRIVATE/slim --since 2026-12-01T00:00:00Z \
  --output /ABS/PRIVATE/report.json
```

CNY按冻结价格估算，供应商用量已报告、未知保留和OpenRouter credits分别展示。未知不是0。当前数据是合成测试样本，不代表商业转化或学习效果。

## 保留与检查

```sh
python3 tools/slim-ops/retention.py \
  --runtime-config /ABS/PRIVATE/runtime-config.json \
  --backup-root /ABS/PRIVATE/backups \
  --journal /ABS/PRIVATE/memory-reset-journal --api-port 5190
```

默认dry-run。只有显式 `--apply` 才删除：需静默服务、准确退役标记/目录、Docker归属标签匹配；至少保留退役卷7天和备份30天，始终保留最新备份，独立journal从不删除。工具不停止外部进程或清理其他Docker卷。

生产启用前需要单独安装每日备份及超过24小时没有成功备份的告警，本PR没有创建定时任务。本地验证命令：

```sh
python3 -m unittest discover -s tools/slim-ops -p 'test_*.py'
```

运维开关、关停和回退步骤及已观察资源数据见仓库 `docs/slim/sl-015-operations.md`。本机VPN曾将百炼解析到不可达的合成IP，当前私有 `.local/start-letta.sh` 为该主机加载仅作用于百炼域名的临时解析适配，保持HTTPS域名/SNI/证书验证；没有改系统DNS或将该环境补丁写入产品。
