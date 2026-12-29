# 院管家 V2 v0.1.1 API（本地演示；非微信联调）

- Node.js 24+，SQLite 单实例；演示数据库与非演示数据库严格分离。
- 所有响应为 JSON，成功返回对应对象，失败 `{error:{code,message}}`；`Cache-Control: no-store`。
- 保护请求：`Authorization: Bearer <token>`；院落操作额外使用 `X-Yard-Id`、`X-Role: owner|manager`（显式当前身份，后台每次核权）。无角色不允许读取私人数据。
- 访客无需登录，不返回院落清单；无本院权限一律只能看到单独发布的访客介绍。扫码不签到、不授权、不改变任务或数据。
- 以下演示身份、数据、点位均为新造测试数据；生产真实微信绑定未配置、不开启演示登录。

| 方法和路径 | 返回 / 输入说明 |
|---|---|
| GET /api/health | `{ok,version,demo,wechatConfigured}` |
| GET /api/demo/identities | 仅演示 `{identities:[{id,name}]}` |
| POST /api/demo/session | 仅演示，输入 `{identityId}`；返回 `{token,identity:{id,name},identities:[],yards:[]}` |
| POST /api/wechat/session | 未启用真实微信绑定，明确 503 WECHAT_NOT_CONFIGURED |
| POST /api/logout | 撤销当前登录，返回 `{ok:true}` |
| GET /api/me | 登录但不要求院落上下文，`{identity:{id,name},yards:[]}` |
| GET /api/yards | 登录但不要求院落上下文，`{yards:[{id,name,roles:[owner,manager],code}]}`；每人仅获有效成员身份 |
| GET /api/home | `{yard:{id,name},role,risks:[],pending:[],recentResults:[],nextArrangements:[],todos:[],requestCount,message,needsAssignmentCount}` |
| GET /api/points | `{points:[{id,name,type,code,status}]}`；状态未知时明确未记录 |
| GET /api/requests | `{requests:[{id,title,description,pointId,status,createdAt,createdBy,authorization:false,desiredDate}]}` |
| POST /api/requests | owner，`{title,description,pointId?,clientRequestId,desiredDate?}`；`{request,replayed}`；请求不是授权。同一院落+创建人+提交编号同内容返回原回执，不同内容 409。 |
| GET /api/contact | `{messages:[{id,body,createdAt,createdBy}]}`；当前角色可见本院对话 |
| POST /api/contact | `{body,clientRequestId}`；`{message,replayed}`；留言不是授权、不产生工单或收费。 |
| GET /api/scan/:code | 有本院有效成员且已明确本院及角色 `{visibility:"private",yard:{id,name},point:null|{id,name,type,status}}`；合法成员上下文不符时 `{visibility:"select-context",yard:{id,name},roles:[...]}`，前端应请用户确认切换院/授权角色后重试；无本院有效成员且明确已发布 `{visibility:"public",title,summary}`；未知、停用、未发布统一 404（不泄露点位存在性）。 |

演示身份 ID：`demo-owner`、`demo-manager`、`demo-dual`、`demo-visitor`、`demo-owner-other`、`demo-owner-third`。演示院 ID 以登录返回为准，二维码随机生成并存储；不可假定固定码。
真实上线前尚需微信服务端登录凭证交换、实名认证/绑定/邀请、成员管理、消息模板、正式 HTTPS、私有附件体系、现场扫码和续约等阶段验收。

## v0.1.1 请求状态、待办与转交

请求返回保留上一版字段，追加：`yardId`、`version`（从 1 开始，变更递增）、`assignedManagerId`、`assignedManagerName`、`assignedManagerActive`、`needsAssignment`、`replyDueAt`、`scheduledDate`、`proposalDate`、`replyText`、`updatedAt`、`overdue`、`notificationState:"not-configured"`、`pendingHandoff:null|{id,fromManagerId,toManagerId,toManagerName,status}`、`allowedActions`。实际负责人从本院有效管家中确定（优先非兼任；稳定 ID 排序；排除请求创建人）。没有可用人则明确未分配、不假填回复时限。当前默认回复时限为分配后 24 小时，不是实际服务合同承诺。通知未配置，站内待办根据持久请求状态重算，未发出微信通知。每次读写重新核验会话和成员权限。所有返回 `authorization:false`；接单、日程、改期、留言不构成开工、合同、工单或费用授权。

| 方法和路径 | 返回 / 输入说明 |
|---|---|
| GET /api/requests/:id | `{request,events:[{kind,actorId,role,at,prevVersion,nextVersion,reason,fromDate,toDate}]}` |
| POST /api/requests/:id/reply | 当前责任管家，公共变更字段 + `{action:"accept"|"propose"|"decline",date?,text?}`。接受原期望日期直接排沟通日程；无期望或不同日期先提议，须业主明确同意；拒绝必填说明。已接受仅能提议不同日期，等待同意前保留原日程。 |
| POST /api/requests/:id/withdraw | 原请求业主，公共变更字段 + `{reason?}`；未接单可撤回，已接受或已排原日程不可按未接单撤回。 |
| POST /api/requests/:id/decide-reschedule | 原申请业主，公共变更字段 + `{decision:"approve"|"reject",reason?}`。同意更新唯一日程；拒绝则保留原日程，未排日期时返回等待回复。 |
| POST /api/requests/:id/handoff | 当前责任管家，公共变更字段 + `{toManagerId,reason?}`；有效同院其他管家、非请求创建者；接收前原责任人不变。 |
| POST /api/handoffs/:id/accept | 指定有效接收管家，公共变更字段；原责任转给接收人，原沟通日程（若有）保持并转责任。 |
| GET /api/managers | 当前院 manager 角色，`{managers:[{id,name}]}`，只列本院有效管家（包含当前人）。 |
| GET /api/today | Bearer + `X-Role: manager`，无需指定院；`{items:[{...request,yard:{id,name},category,nextAction}],counts:{needsReply,waitingOwner,scheduled,acceptHandoff,overdue},notificationState}`。聚合本人有效院的本人事项与待接收转交。 |

| POST /api/requests/:id/claim-assignment | 当前本院有效管家、非原请求创建者，公共变更字段；仅在原责任人失效或未分配且无仍有效待接收人、事项未结时，明确接手。保留旧日程和审计，取消失效待转交，更新责任人、重新计算回复时限。不可抢接有效原责任人。 |

`today.category="needs-assignment"`、`counts.needsAssignment` 表示无人负责或负责人资格需核对；同院有效管家非创建者可见，若 `allowedActions` 含 `claim-assignment` 可明确接手；已指定有效接收人时优先由该人接受转交。院内首页有同类待办/风险提示。

所有变更公共字段：`{clientRequestId:string,expectedVersion:number}`。成功返回 `{request,replayed:boolean}`；同键同内容返回原回执，异内容 409 IDEMPOTENCY_CONFLICT。不同提交号但旧版本返回 409 VERSION_CONFLICT（`error.currentVersion`），回查最新详情；同角色与当前院真实权限校验在任何重放之前。如果收到的成功回执版本或可执行资格已变化，系统返回 `historicalReceipt:true,currentVersion`，历史请求快照中 `allowedActions:[]`；只返回历史回执、不新写，前端须刷新当前请求，不能凭旧回执再次操作。当前角色显式切换不得代替自己接单或代其他业主确认。日程日期必须不是过去的中国业务日。

状态：`awaiting-reply -> accepted | reschedule-proposed | declined | withdrawn`。初始改期拒绝返回 `awaiting-reply`；已接受后的改期提议状态为 `reschedule-proposed`，此时 `scheduledDate` 保留旧日期（提议未获同意），拒绝回原 `accepted`。同意后 `scheduledDate` 只更新唯一日程。每个动作记录独立版本事件，改期与转交的往返不覆盖旧历史。

数据库升级 v0.1.0 -> v0.1.1：先另存冷备，使用原数据库文件和相同演示/非演示设置启动。同一事务重建 requests 结构、保留原编号/日期/内容/状态/幂等键，新增 schema_migrations 记录 1、2 和迁移检查摘要；历史等待回复项按升级时的有效管家分配，记录升级事件而非伪造原来的分配或接单；没有可用管家时明确未分配。旧版已返回的创建回执没有持久快照，升级后首次重放按原键与原内容核验并保存升级后的记录；之后按原回执重放。未知更高 schema 或 checksum 不一致拒绝启动，不会自动清库/降级。

## 版本边界

真实微信身份绑定、会话卡片、一次性订阅及消息模板、访问正式域名、平台登录和通知联调仍未配置。当前站内待办由真实本地请求记录生成，不声称微信已通知。现状/委托清单、持久现场观察、照片、访客发布/撤回管理界面、实际工单与报价/验收/结算/月报不在此版本。真实场所、实际责任人的服务响应时限须业务方核对，演示不代替现场准入。无审批或付费授权接口。
