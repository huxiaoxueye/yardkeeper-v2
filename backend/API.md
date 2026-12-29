# 院管家 V2 v0.3.0 API（本地演示；非微信联调）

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
| GET /api/points | `{yardId,points:[{id,yardId,name,type,code,status,zoneId,shortNo}]}`；状态未知时明确未记录 |
| GET /api/requests | `{requests:[{id,title,description,pointId,status,createdAt,createdBy,authorization:false,desiredDate}]}` |
| POST /api/requests | owner，`{title,description,pointId?,clientRequestId,desiredDate?,scanCode?}`；`{request,replayed}`；请求不是授权。同一院落+创建人+提交编号同内容返回原回执，不同内容 409。 |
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

## v0.2.0 接手建院、现状和委托、访客介绍

本阶段各院仍单独授权；v0.1.1 请求与沟通安排完整保留，不能视为现场派工、费用授权。新写操作带 `clientRequestId`，同键同内容返回旧回执 200（`replayed:true`），不同内容 409；新写 201。每次重新校权，现状和委托以不可变版本 ID 决定。所有院内返回会带 `yardId`，版本/点位/分区对象也带 `yardId`；公开访客响应仍只返回公开文字投影，无院落 ID 或私人档案。

| 方法、路径 | 入参及响应 |
|---|---|
| GET /api/onboarding/demo-owners | 仅 demo、Bearer + 当前 manager 角色有至少一院有效资格；`{owners:[{id,name}]}` 合成已有有效 owner 列表，排除本人 |
| GET /api/onboarding/eligible-owners | 仅 demo、当前院 manager；`{yardId,owners:[{id,name}]}` 当前院有效合成 owner，排除本人 |
| POST /api/onboarding | 仅 demo、有任意有效院管家；`{name,ownerId,clientRequestId}` -> `{yard:{id,name},yardId,onboarding,replayed}`；只选合法另一合成业主，不建立真实绑定 |
| POST /api/onboarding/start | 仅 demo、已有院有效 manager；`{ownerId,clientRequestId}`，须本院有效其他 owner；同上 |
| GET /api/onboarding | `{yardId,onboarding:{yardId,managerId,ownerId,status,canActivate,authorizationEffective,pending,activatedAt}}`，未开始接手 managerId/null、ownerId/null |
| POST /api/onboarding/activate | 指定 manager，`{clientRequestId}` -> `{yardId,onboarding,wechatCodeConfigured:false,replayed}`；两类当前确认都有效才生成内部随机引用（不是微信码） |
| GET /api/zones | `{yardId,zones:[{id,yardId,name,sortOrder}],points:[{id,yardId,name,type,status,zoneId,shortNo}]}` |
| POST /api/zones | 草稿指定 manager，`{name,clientRequestId}` -> `{yardId,zone,replayed}` |
| POST /api/points | 草稿指定 manager，`{zoneId,name,type,shortNo,clientRequestId}` -> `{yardId,point:{id,yardId,name,type,zoneId,shortNo,status:"not-recorded",code:null},replayed}` |
| GET /api/handover | `{yardId,versions:[{id,yardId,revision,state,authorId,createdAt,submittedAt,confirmedBy,confirmedAt,reason,items:[{pointId,kind,note}]}]}` |
| POST /api/handover | 指定 manager 草稿，`{items:[{pointId,kind,note}],clientRequestId}`，kind 含 normal/existing-damage/not-inspected，后两种必填原因 |
| POST /api/handover/:id/submit 或 /confirm 或 /return | `{clientRequestId,reason?}`；退回必填原因，指定 manager 提交、指定 owner 确认/退回；`{yardId,version,onboarding,replayed}` |
| GET /api/mandates | `{yardId,versions:[...现状版本公共字段+effectiveFrom/effectiveTo/items]}` |
| POST /api/mandates | `{effectiveFrom:"YYYY-MM-DD",effectiveTo:"YYYY-MM-DD",items:[{pointId,serviceCode,scopeDescription,pricingKind:"included"|"quoted"|"excluded",frequency,feeLimitMinor,acceptanceMode:"owner"|"manager"}],clientRequestId}`，整数分，excluded 金额0，非 excluded 需填写频次 |
| POST /api/mandates/:id/submit 或 /confirm 或 /return | 与现状同类入参与返回，独立确认，不从现状推导授权 |
| GET /api/public-intros | `{yardId,versions:[{id,yardId,pointId,revision,state,title,summary,authorId,createdAt,previewedBy,publishedBy,publishedAt,withdrawnAt}],publicEnabled}` |
| POST /api/public-intros | owner/manager 拟稿，`{pointId:null或点位ID,title,summary,clientRequestId}` -> `{yardId,version,replayed}`，纯文本；不接受私图或自动复制私人字段 |
| POST /api/public-intros/:id/preview | `{clientRequestId}` -> `{yardId,version,replayed}`；预览不会改变已发布内容 |
| POST /api/public-intros/:id/publish | 当前有效 owner，`{clientRequestId,privacyConfirmed:true}`；本人预览最新版、全院公开开启、有有效内部码，受限安防点位禁止 |
| POST /api/public-intros/:id/withdraw | 当前有效 owner，`{clientRequestId}` -> `{yardId,version,replayed}`，源站立即停止返回该介绍 |
| POST /api/public-settings | 当前有效 owner，`{enabled:boolean,clientRequestId}` -> `{yardId,publicEnabled,replayed}`，关闭撤回全部发布版本；重启不复活旧版本 |

接手院状态：draft/ready/active/inactive（曾激活但授权有效期、责任人或条件失效；保留 activatedAt，禁止当成草稿修改）。现状与委托分别 draft/submitted/confirmed/returned/superseded；提交、确认、激活均要求当前点位覆盖，版本/作者/院落/有效资格核验。旧待确认版不可自动替换，同人切换身份不可代确认。已确认的现状不证明委托授权，也不自动生成问题、任务或工单。已激活后接手资料及委托变更暂不能直接改旧版本；后续独立变更工作流完成。

访客介绍 draft/previewed/published/withdrawn，来源独立。普通院默认不公开；全院关闭优先于点位。已发布版本需授权业主逐项预览+确认，访客/匿名/外院只读公开文字不见私有点位名、照片、列表、联系方式、位置和管理状态。受限点位名称类型过滤与明显联系方式过滤仅为辅助，正式运行还需人工隐私审查；当前不支持公开图片，不会引用私人图片。撤回后 source 无缓存响应，不宣称能收回第三方截图或已保存图片。

schema_migrations 版本 3 与 onboarding 子迁移检查摘要同事务写入；保留旧 v0.1.1 请求/事件/日程/回执/码/身份/留言原行。仅明确合成 demo 已发布快照迁移；未记录的实际数据不推断为交接或委托已确认，非 demo 旧公开状态默认关闭。旧版本拒绝新版 DB，回退必须恢复独立冷备。需按实际发布版本核对 schema_migrations 1,2,3 与外键检查。

## v0.3.0 配置、标签与计划（0.3a）

本版本只形成管理规则、随机内部定位码、预览确认后的计划发生项，不实施现场观察、不产生假签到、完工、验收、收费或工单。须有效现状/委托确认和启用；只有套餐内 included 事项可排频次，另报价、未授权、excluded 不派工。频次明确 daily/weekly/monthly/once 或对应明确中文（日/周/月/一次），未知约定先人工核对。上海业务时区：YYYY-MM-DD、HH:mm，当前和历史时段不创建新的计划。

所有规划接口均返回顶层 yardId，config/preview/label/plan/occurrence 私有对象也返回 yardId。所有写均须有效本院 manager、带 clientRequestId，重复同键同内容只返原回执 200，不同内容409；新写201。预览和实际发布再次核对权限、期限、负责人和冲突。

| 方法、路径 | 请求和返回 |
|---|---|
| GET /api/configs | {configs:[{id,pointId,serviceCode,mandateVersionId,revision,enabled,frequency,photoRule,problemOptions,readingRule,assigneeId,backupId}],eligibleServices,managers,authorizationEffective}；manager |
| GET /api/config-templates | {templates:[{id,label,photoRule,problemOptions,readingRule}]}；仅规则模板 |
| POST /api/configs | {pointId,serviceCode,frequency?,photoRule?,problemOptions?,readingRule?:(label,unit),assigneeId,backupId?,enabled,templateId?,clientRequestId} -> {config,replayed}；photoRule none/required-on-abnormal/always，未结任务禁止覆盖旧配置 |
| GET /api/labels | {labels:[{id,code,pointId,shortNo,state,active,previousId,verifiedAt,verifiedBy,reason,wechatCodeConfigured:false,physicalVerification:false}],wechatCodeConfigured:false,printConfigured:false,physicalVerification:false}；仅 manager，无读取副作用 |
| POST /api/labels/:id/verify | {scannedCode,clientRequestId} -> {label,replayed}；仅 demo 码值核对，非实际贴码验收 |
| POST /api/labels/:id/mismatch 或 disable | {reason,clientRequestId} -> {label,replayed}；旧码停用，保留历史 |
| POST /api/labels/:id/reissue | {reason,clientRequestId} -> {label,previousLabel,replayed}；旧码停用、新随机20字符，待核对 |
| POST /api/plans/preview | {configId,dates:['YYYY-MM-DD'],time:'HH:mm',assigneeId?,backupId?,clientRequestId} -> {preview:{id,configId,occurrences,counts,conflicts,assigneeId,backupId},replayed}；明确1–100日期 |
| POST /api/plans/:id/publish | {clientRequestId} -> {plan,occurrences,counts,replayed}；再次校权、检查周期和重复，重复不增加任务 |
| GET /api/plans | {plans,occurrences}，计划 draft/published/paused，读取 owner/manager |
| GET /api/tasks | {occurrences:[{id,planId,configId,pointId,serviceCode,originSlot,slot,date,time,assigneeId,backupId,state,version}]}；当前阶段只写 scheduled/paused |
| GET /api/plans/:id/pause-preview 或 resume-preview | {plan,affected,counts,previewToken}；只包含可变更的未来未开始发生项 |
| POST /api/plans/:id/pause 或 resume | {reason,previewToken,clientRequestId} -> {plan,occurrences,counts,replayed}；预览 token 变化须重新核对；逾期/历史不补造、不删除 |
| POST /api/tasks/:id/reschedule | {date,time,expectedVersion,reason,clientRequestId} -> {occurrence,replayed}；版本检查、保留原始时段，检查授权周期重复 |

扫码来源的业主安排请求必须在正文带原 `scanCode`；服务器在事务内核对院、点位（总码对应无点位）、码值和当前停用/位置不符状态。失效码新写返回 409 SCAN_CONTEXT_INVALID，不能自动换为手工绕过。同键同内容且仍有当前院/角色权限只返回已保存历史回执，不创建新请求，即使旧码后来停用；变更码或内容同键冲突。明确手工选点可以不传 scanCode，旧未带码的真实历史提交兼容。

规划 schema4 与校验摘要独立迁移，保留 schema1–3 的院、人员、请求、码、现状、委托和公开介绍；无真实新任务由迁移自动生成。先使用冷备隔离升级，未知更高 schema 拒绝启动，旧版不可直接打开新版库。

## 版本边界

真实微信身份绑定、真实小程序码、会话卡片、订阅及消息模板、正式域名仍未配置。站内待办为真实本地请求状态而非送达微信通知。当前接手现状仍仅文字结构化记录，真实签认、钥匙/门禁实物交接、照片原件和现场验收后续；已支持本地配置及未来计划管理，但暂不支持现场巡查事实、问题工单、报价、验收、实际付款或结算月报。授权状态用于后续业务检查，不可代替次数、有效期、额度、额外收费审批和派工事务。公开访客状态只验证源站不缓存，微信实机、缓存与分享卡需真实平台验证。所有演示都使用合成身份/合成院落，不代替业务责任人签认，也不部署到公网。
