# 后端接口 v0.1.1

所需 Node.js 24+（自带 SQLite）。无应用 npm 依赖。

本地开发：
```sh
DEMO_MODE=1 DB_PATH=./data/demo.sqlite PORT=8080 node server.mjs
```
Windows PowerShell：
```powershell
$env:DEMO_MODE = "1"
$env:DB_PATH = "./data/demo.sqlite"
$env:PORT = "8080"
node server.mjs
```

默认仅监听回环地址 `127.0.0.1:8080`；演示模式拒绝绑定非回环地址，默认非演示，非演示不生成演示身份、不接受演示登录。两种模式必须使用独立数据库文件；不复制现场数据到公共仓库。数据目录需受宿主文件权限保护。
真实微信登录 v0.1 未配置，不是假登录。正式部署还需实现真实绑定与权限管理、HTTPS、隐私措施、私有附件存储与备份恢复，切勿将演示服务改为公网服务。
完整接口和本阶段尚未实现的工作见 [API.md](API.md)。

验证：`npm test`（真实 Node HTTP + SQLite 合成数据；测试使用隔离内存或临时数据库）。测试只验证服务端逻辑，不证明微信真机、网络或现场作业合格。

升级时必须关闭旧服务并冷备 SQLite 数据文件；在隔离副本启动新版本检查 API 和迁移表。未知 schema/迁移摘要不符即拒绝启动。申请、接单日程、改期、转交都是沟通安排，不构成费用、委托或开工授权。微信通知仍未配置，站内待办由请求状态实时汇总。
