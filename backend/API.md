# 院管家 V2 v0.6.5 API（本地演示；非微信联调）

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
| GET /api/handover | 返回 yardId、capabilities、allowedActions、managers、versions，见下文 v0.5.3 |
| POST /api/handover | 指定 manager 草稿，`{items:[{pointId,kind,note}],custodyDeclaration,custodyReason,custody,clientRequestId}`，kind 含 normal/existing-damage/not-inspected，后两种必填原因 |
| POST /api/handover/:id/submit 或 /confirm 或 /return | `{clientRequestId,expectedContentRevision,reason?}`；退回必填原因，指定 manager 提交、指定 owner 确认/退回；`{yardId,version,onboarding,replayed}` |
| GET /api/mandates | `{yardId,frequencyReviews,versions:[...现状版本公共字段+effectiveFrom/effectiveTo/items]}` |
| POST /api/mandates | `{effectiveFrom:"YYYY-MM-DD",effectiveTo:"YYYY-MM-DD",items:[{pointId,serviceCode,scopeDescription,pricingKind:"included"|"quoted"|"excluded",frequency,feeLimitMinor,acceptanceMode:"owner"|"manager"}],clientRequestId}`，整数分，excluded 金额0，非 excluded 需填写频次 |
| POST /api/mandates/:id/submit 或 /confirm 或 /return | 提交及确认传 clientRequestId，存档条件见下文。退回传 clientRequestId 和 reason，委托独立确认 |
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

## v0.3.1 现场观察、问题及私有照片（0.3b）

扫码只帮助定位，不证明实际人在现场、不签到、不自动完成。当前有效 manager 在明确当前院和点位下形成草稿，来源 scan 必须保存原活动二维码，manual 必须明确手工选点。错码、位置不符、已停码新写拒绝；不能把原扫码草稿改为 manual。上传、提交、补进展均重新核权并核对草稿归属和活动扫码状态。无任务可临时报事，不意味着获授权开工。

| 方法、路径 | 请求/返回 |
|---|---|
| GET /api/points/:id?scanCode= | {yardId,point,configs,candidates,latestObservation,issues,tasks,canObserve}；扫码参数有值须仍对应真实当前点码 |
| POST /api/observation-drafts | {pointId,source:"scan"或"manual",scanCode?,clientRequestId} -> {yardId,draft,replayed}；scan 必须原码，manual 不传码 |
| GET /api/observation-drafts/:id | 原本人当前角色和院落可读本草稿 {yardId,draft} |
| POST /api/attachments | {pointId,draftId,clientRequestId,mimeType,sha256,base64,capturedAt?,captureSource:"camera"或"album"或"unknown",backfillReason?} -> {yardId,receipt,replayed}；逐张真实收到文件且 SHA 核对，尚非业务提交 |
| GET /api/attachments/:id | {yardId,attachment}；metadata、previewStatus:"not-generated"、可复核能力；私有草稿仅作者，已关联照片须再次核权 |
| GET /api/attachments/:id/original | 验 SHA 和长度后返回私有二进制，Cache-Control:private,no-store；不返回内部存储键或永久分享地址 |
| GET /api/attachments/:id/preview | 已关联观察照片可按需派生，默认 404 PREVIEW_NOT_GENERATED，详见 v0.6.5 |
| POST /api/attachments/:id/review | 有效接手责任管家，{decision:"reviewed"或"rejected",reason?,clientRequestId} -> {yardId,receipt,replayed}；拒绝须理由，保留原件历史，照片复核不代表任务复核 |
| POST /api/observations | {pointId,draftId,clientRequestId,result,serviceCode?,problemOption?,note?,reading?,readingUnit?,observedAt?,backfillReason?,attachmentIds:[],safeReason?,recheckDate?,issueId?} -> {yardId,observation,issue,replayed} |
| GET /api/observations?pointId= 或 /:id | {yardId,observations} 或 {yardId,observation}，原事实保留，非公开 |
| POST /api/observations/:id/link | 原人，{taskId,expectedVersion,reason?,clientRequestId} -> {yardId,observation,replayed}；仅原候选且当前有效同院同点本人任务，跨日/时间未知理由必填 |
| POST /api/observations/:id/correct | 原提交者或有效接手责任管家，{reason,expectedVersion,clientRequestId} -> {yardId,observation,replayed}；标补正、解除当前派生关系、保留原事实/链接/理由，问题不自动关闭 |
| GET /api/issues?pointId= 或 /:id | {yardId,issues} 或 {yardId,issue}，来源、进展、附件引用；不向访客公开 |
| POST /api/issues/:id/progress | 当前有效管家，{draftId,text,attachmentIds:[],expectedVersion,clientRequestId} -> {yardId,issue,replayed}；文字也要同一点位当前本人草稿，新增事实，不自动解决或关工单 |
| POST /api/tasks/:id/review | 当前有效接手责任管家，{expectedVersion,decision:"review"或"return",reason?,clientRequestId} -> {yardId,occurrence,replayed}；只有真实有效关联的 review-pending 可复核，退回必填原因并进入 in-progress 待补，原观察历史与问题保留 |

观察 result: normal/attention/abnormal/urgent/site-treated/not-inspected，必须明确选择，默认不正常。配置 always、异常相关记录需要真实收到并关联的照片；确有危险的 urgent 可先避险，记录原因和复查日期，不作为已检查或完成。未检查必须原因和复查日期；site-treated 必须描述实际措施，不自动标记问题解决。配置读数单位和问题选项严格核对，未知时间明确 observedAt:null。observedAt 由客户端据实申报，须合法 UTC ISO 时间、不晚于提交时刻；跨业务日补录说明原因，观察时间/提交时刻/业务日彼此分开。复查日期是事实留存与待核对事项，不声称自动派发新任务。

单个实际候选（本人同点服务、有效授权、同当日实际观察日且非跨日补录）才自动关联；0 个、多候选、跨日、时间未知均先保存事实，不改变计划状态。taskId 当前关联为空或真实发生项；matching: auto-linked/needs-selection/no-match/manually-linked，补正状态 corrected，原关联解除不再当作有效完成。关联进入 review-pending 或 not-inspected，不是 reviewed；后者需复查。只有明确有权管家复核实际有效观察才进入 reviewed，不等于费用审批、业主验收或工单完结。问题来源独立，新增同点问题可关联现有问题、记录来源，关注/异常/紧急不自动降级；补进展不会自动关闭原问题。当前未实现工单处置关联与问题正式结案流程。

所有领域回执同键同内容可重放，新写与历史严格分开：已停止码后旧成功提交可回原历史 receipt，绝不新增；失效扫码草稿不能继续新写。历史回执标 historicalReceipt:true，旧能力会清掉；照片历史重放 canWrite:false，需按现状态刷新/重新核对。照片逐张有上传接收回执，业务提交和关联在同一 SQLite BEGIN IMMEDIATE 内成功才实际保存。图像 SHA/长度校验受限单张 8 MiB，HTTP base64 JSON 上限12 MiB（其他正常数据仍16 KiB），每院/全库默认限额1/4 GiB；默认验证非交错8-bit有限PNG类型，保留接收原件字节，不表示手机原始文件、不证明拍摄地点。JPEG 仅管理员已配置 Python/Pillow 并显式 YK_ENABLE_JPEG=1 支持；缺环境返回503，不自动安装。HEIC/WebP 等暂不支持，预览尚未生成，不用原图冒充缩略图。私图片不得作为公开介绍素材。

主页及点位实际投影仅显示已有观察和未结问题，状态未知不作正常；当前没有现场事实时明确无记录，非全院正常。schema5 观测、问题、私图表与版本摘要同迁移事务，保留前4版本源数据，不回写既有计划/扫码/请求；旧版拒绝新 schema，回退使用独立备份。真实实物钥匙/保管物、水电交接签认、交接项照片关联仍需另行实现，当前现状表仅文字事实；真实微信绑定、实体码、平台相机/弱网/隐私和现场验收未联调。私有照片容量、异地恢复、正式高并发 JPEG 有界资源措施尚未现场测试。

## v0.4.0 真实来源工单、授权、报价、验收与核账

所有工单均由既有同院/同点真实未结问题产生，原 source number 保留。同一问题仅能转一工单；已补正原观察不能充作当前事实或开工证据，须有有效未补正观察或真实同点已提交的后续进展，新证据与历史源照片分开核验。历史保留但不自动关闭问题。当前有效委托与指定业主/管家是授权边界，零工作单或 triage 不代表已经取得授权。被撤权/非实际负责者/指定审批人不符、错误院上下文、错误证据立即拒绝；同人兼任不得代批报价或结算。

读模型：

- GET /api/work-orders -> {yardId,orders,allowedActions,eligibleIssues,managers}；eligibleIssues 含真实 contractScopes: [{code,description,pricingKind,frequency,feeLimitMinor,acceptanceMode}]。
- GET /api/work-orders/:id -> {yardId,order,allowedActions,quotes,expenses,completions,questions,disputes,reconciliations,evidenceOptions,grants,issue,evidenceKinds}；实际每项允许动作由服务端计算，非当前授权不展示可执行。issue.evidenceRefs 当前真实有效来源，historicalEvidenceRefs 留作核权限历史查阅，不作开工证明。
- GET /api/work-orders/:id/quotes/:quoteId -> 当前院实际报价版本，yardId,orderId,id,revision,authorId,approverId,scope,lines,totalMinor,oldLimitMinor,newTotalMinor,changeMinor,expiresAt,state,reason,decidable。oldLimitMinor/changeMinor 只取实际创建报价回执，不能由上一草稿推断；证据缺失返回 null。
- order: {id,yardId,pointId,issueId,originNumber,responsibleId,scope,state,quality,finance,version,updatedAt,startedAt,authorization,actualMinor,unapprovedMinor,expenseCount}。authorization 为 null 或真实 sourceType/sourceId/sourceVersion/scope/limitMinor/reservedMinor/consumedMinor/releasedMinor。
- GET /api/home 的 pending 新增当前确有权限决定的 kind:"work-order"，含 orderId/decisionType:"quote"或"quality"或"settlement"/version，报价金额/期限/quoteId，质量 completionRevision/canApprove，核账 reconciliationId/amountMinor；点击详情核对。过期、历史、非指定/本人代批事项不作为可执行待决定。最多20条工单决定提示，非全量未结事项。

任何写都需当前 session、明确院落及角色，带 clientRequestId；除创建外均 expectedVersion，旧版本不写、同键同内容只原回执、不同内容冲突。错误返回400/403/404/409/503等；工作单成功回执 {yardId,receipt:{order,...},replayed}。历史成功回执与当前状态分离，客户端必须重新GET详情；已经变化的重放会标 historicalReceipt:true,currentVersion，不据旧回执再次审批。

首次工单创建：POST /api/issues/:issueId/to-work-order {clientRequestId,responsibleId,scope:[{code,description}]}。scope 明确对应实际原范围，并在后续每次授权/开始时校验。下列相对 /api/work-orders/:id 路径均使用 POST，常规提交字段略：

| 动作 | 附加字段 |
|---|---|
| /dispatch-contract | grantId,limitMinor,scope |
| /quotes | scope,lines:[{category,description,amountMinor}],expiresAt,reason |
| /quotes/:quoteId/submit | revision |
| /quotes/:quoteId/decide | revision,decision:"approved"或"rejected",reason? |
| /quotes/:quoteId/ask | question |
| /quotes/:quoteId/reply | questionId,answer |
| /quotes/:quoteId/withdraw 或 expire | reason |
| /start | scope |
| /expenses | expenseKey,category,scopeCode,amountMinor,evidenceRef,incurredAt |
| /complete | scope,summary,evidenceRefs:[],noFee:boolean |
| /review | completionRevision,decision:"accepted"或"rework",reason? |
| /dispute | reason |
| /reconcile | actualTotalMinor,evidenceRef,resolutionRef? |
| /settle | reconciliationId |
| /close | 无额外字段 |
| /cancel | reason |

套餐内权限只能从已明确确认有效同点 included 委托的真实总次数（频次文字完整匹配“共N次”）及金额上限解析，未知频次/每日每周等不推算总次数；稳定 grantId 不因换版重置额度，合成或文本不是实际用户签认。授权、占额、派工状态、幂等与审计同事务。套餐内与额外报价为互斥授权来源，不自动混合增项或转换；不管理项（excluded）不允许报价自动绕过。非 excluded 真实有效点位新发现额外范围可明确拟为待报价事项，由指定业主另行审批，创建/查看/询问均不授权或扣款。

金额是整数分，成本类别 labor/material/travel/outsourcing，逐项求和，拒浮点/负数/上限溢出。报价必须当前版本、未超期、指定有效且非发起人业主；拒绝增项保留旧授权，新增项执行暂停。18000原总上限改为23000是新总上限，不叠加；实际21000已批准实支仅计一次，未用2000经双方核账后释放。新授权不会追认旧时点未批准、越额或未报价类别实支；事实如实保留，禁止无独立解决依据结清。查看、询问、完工、质量验收、核账、付款各自独立。质量状态与费用状态分开；有异议留记录并暂停结清，核账需真实证据与另一指定人确认。close 要求所需质量通过、账务 settled或确认无费、剩余额度0。完全免费且真实约定经理复核可 manager 复核，不冒称业主。没有在线支付/扣款，本系统记录的费用和核对依据不自动证明对外已付款。

工单私有照片/凭据仍采用实际接收私有 BLOB 和 SHA。以下只允许当前有效真实工单责任人及适当状态：

| 工单证据路径 | 请求/返回 |
|---|---|
| POST /api/work-orders/:id/evidence/drafts | {kind,title,clientRequestId,expectedVersion}，kind before/progress/after/completion/expense/reconciliation/dispute-resolution，仅 detail.evidenceKinds 真实可选；{yardId,draft,replayed} |
| POST /api/work-orders/:id/evidence-upload/:draftId | {clientRequestId,mimeType,sha256,base64,capturedAt?,captureSource,backfillReason?}；{yardId,receipt,replayed}；旧成功同键同字节在已失效草稿只可历史查看，不允许新上传 |
| POST /api/work-orders/:id/evidence-finalize/:draftId | {clientRequestId,attachmentId,expectedVersion}；同交易校验归属、实际图片、关联用途、草稿、工单版本、审计；{yardId,receipt:{order,attachmentId,kind,submittedAt},replayed} |
| GET /api/work-orders/:id/evidence-drafts/:draftId | 本人草稿、真实 canWrite、当前有效草稿实际附件 |
| POST /api/work-orders/:id/evidence-abandon/:draftId | {clientRequestId,expectedVersion}；明确放弃未提交草稿，原件保留并依后续政策管理，不自动物理删除 |
| GET /api/work-orders/:id/evidence/:attachmentId/meta | {yardId,orderId,attachment}，具体工单和证据实时核权 |
| GET /api/work-orders/:id/evidence/:attachmentId/original | 原件二进制私有/no-store、实际类型和长度、SHA校验；不同院/订单即使同点位也不能读，通用观察附件入口不授予工单私图访问 |

开展前要有当前真实源问题照片或本工单真实 before 证据；危险先避险记录，不为满足照片要求冒险。完工照片须明确用途且真实收到时间不早于开始，返工后须新证据；质量/结算确认再次核字节，损坏或被退回的证据不当真实有效凭证。图片仅为提交人实际提供的指定用途文件，不自动证明实地、付款或发票真实性。未经许可无公众链接；JPEG 仅相同可信本机适配显式启用，预览仍未生成。

schema6 迁移留前1–5 checksum 和旧数据，工单 source/证据数据库约束防同点跨单错绑；旧版本拒绝打开新版库。真正历史库迁移需冷备隔离复验，不自动覆盖原数据。本批尚不支持复杂混合授权、不同合同续期配额重置、未批费用追认/历史账务补正、工单负责人改派/真实多人审批、问题单正式单独关闭。真实微信、现场照片和实物交接、实际合同/应急额度/证据签认仍需正式核验和线下管理。

## v0.5.0 私有月报与一致性备份

报告来源为当前院真实观察、任务、问题、工单、实支及确认结清，按上海业务月份取数；当前结项、未结状态是预览时刻快照而非历史月末推测。仅当前本院指定有效接手 manager 可预览、发布和查审计；当前有效本院 owner 仅可读已发布版本，普通同院 manager、访客、外院和撤权均不能越权访问整院费用报告。指定 owner 失效禁止新发布。发布不代表同意报价、验收、结算或付款，不自动向微信发送。

| 方法、路径 | 请求与响应 |
|---|---|
| GET /api/reports?month=YYYY-MM | {yardId,reports:[{id,yardId,month,revision,state,asOf,publishedAt,contentDigest}]}，可省略月份，仅实际开始月；owner只看已发布 |
| POST /api/reports/preview | {month,clientRequestId} -> {yardId,report,currentReport,replayed}，report 含完整 content；新预览只取代旧草稿，不覆盖历史发布 |
| POST /api/reports/:id/publish | {expectedDigest,confirm:true,clientRequestId} -> {yardId,report,currentReport,replayed}；原预览人有效，digest与当前事实及状态重新匹配才发布 |
| GET /api/reports/:id | {yardId,report}；已发布历史仍只读 |
| GET /api/reports/:id/source/:ref | {yardId,source}，报告快照中的64位十六进制来源引用；核对快照一致性，不是公开地址 |
| GET /api/reports/:id/audit | {yardId,events:[{kind,actorId,role,at}]}；仅指定责任管家 |
| GET /api/reports/:id/export?format=json | 已发布脱敏 JSON（无真实院/对象编号、私图或自由文本） |
| GET /api/reports/:id/export?format=csv | 已发布 CSV 中性文件名/no-store，含版本 contentDigest，不含原件、私有 ID、自由文本、联系人或原凭据；不是不可再识别承诺 |

同一院/身份/角色/命令/提交号仅一次写入。旧回执的 report 为原历史快照，currentReport 是实时状态头；即使原草稿重放成功但已 superseded，也不能再次发布。发布须实际重新生成当前快照比较 digest，预览后发生了事实或状态变化须重新预览。原已发布版本不覆盖。

content.counts 区分真实观察、正常、其他状态、无法检查、实际时间未知、跨日补录、已补正历史；未记录不能当正常，已现场处理不自动算问题解决。计划按业务月与当前发生项时段统计，reviewed 缺有效实际观察关系列异常而不当完成，未记录、待复核、无法检查、暂停取消及逾期分别列明。问题/工单未结状态按预览时点明确表达。

content.money 全为整数分：actualMinor、includedActualMinor、extraActualMinor、unknownScopeActualMinor、unapprovedActualMinor、authorizedActualMinor、expenseCount、settlementCount、settlementConfirmedMinor、priorMonthExpenseSettlementMinor、expenseWithPendingFinanceMinor。真实实支以(院,工单,expense_key)唯一、按 incurred_at 的上海月份计一次，180元报价、230元新上限或锁定额度不计为实支；实际150+30+30=210元，次月确认结清210只单列以前月结清，绝不重复计当月支出。未授权实支仍如实列示；结清编号与实际金额无法对账则拒生成报告，不能当作付款凭据。

来源 ref 绑定报告院落、来源类型、源编号与子项；source.type 为 observation/task/issue/work-order/expense/settlement，entityId 对 expense/settlement 为真实工单ID，entryId 为明细键/结清编号。photos:{available,rejected,missing} 保存授权来源引用，元数据存在不证明原件当前仍完整可读。观察/问题照片走 GET /api/attachments/:id 与 /original；工单/实支/结清照片必须走 GET /api/work-orders/:entityId/evidence/:attachmentId/meta 与 /original，按原路径实时核权及原件SHA检查，禁止自动退回错误通用入口或复制为公共素材。历史已补正事实和照片按历史身份展示，不证明当前有效观测。

schema7 与前1..6迁移checksum独立保留，真实旧库冷备/隔离升级继续使用原数据，不回写历史；不支持自动降级，旧版打开新库拒绝。

### 本地专用备份工具（不开放 HTTP）

Node24：

- node backup.mjs create SOURCE_DB NEW_DIR：一致性 SQLite 快照，包含实际接收的原始 BLOB；只写全新目录，生成 manifestSha256（由责任人可信另存）、databaseSha256、表数和附件数。
- node backup.mjs verify BACKUP_DIR TRUSTED_MANIFEST_SHA：核对可信摘要、整库哈希/长度、逐表 schema/类型化行摘要、所有附件实际字节SHA、外键与完整性。
- node backup.mjs restore BACKUP_DIR NEW_RESTORE_DIR TRUSTED_MANIFEST_SHA：先验后新目录恢复，拷贝后复核，写 RESTORE-VERIFIED.json；拒绝覆盖现有目录或正在使用的库。恢复后须以对应版本真实启动再核对应用流程。
- 完整库备份含私人原件、身份和历史业务，不是脱敏导出。应使用受限私有位置，不传入公开Git仓库；可信摘要不是数字签名。保留期限、异地恢复、现场容量/恢复时间均需责任人签认。测试为合成库本地恢复，不表示真实灾备或正式上线完成。

## 版本边界

真实微信身份绑定、真实小程序码、会话卡片、订阅及消息模板、正式域名仍未配置。站内待办为真实本地请求状态而非送达微信通知。当前接手现状仍仅文字结构化记录，真实签认、钥匙/门禁实物交接、交接项照片关联和现场验收后续；已支持本地配置、未来计划、现场观察与问题记录、私图、明确实际观察复核，并支持独立工单、报价、授权、证据、质量与双方核账；并支持私有月报发布、脱敏导出与独立备份恢复工具；仍不支持正式问题单自动结案及在线付款。授权状态用于后续业务检查，不可代替次数、有效期、额度、额外收费审批和派工事务。公开访客状态只验证源站不缓存，微信实机、缓存与分享卡需真实平台验证。所有演示都使用合成身份/合成院落，不代替业务责任人签认，也不部署到公网。

## v0.5.1 管家跨院现场待办与问题回查（只读）
- GET /api/today 原有请求 items/counts 原样保留。fieldTasks 为有效管家本人 assignee 或 backup 的真实任务发生项，包含 id、yardId、yard:{id,name}、pointId、pointName、serviceCode、originSlot、slot、state、version、assignmentRole、qualification、category、nextAction、overdue、allowedActions。中国业务日当天和此前未结项，以及未来的暂停、未检及待复核状态保留；未来正常排程不计入今日。无需 X-Yard-Id。
- fieldTaskCounts 分开统计 needsExecution、needsReview、notInspected、paused、qualificationReview、backupSupport、overdue；暂停不计执行或逾期。委托失效、配置无效或主要负责人失效时须核对；替补不因展示而自动接管。历史任务不删除，不新增执行/审批权限。
- 当前院问题详情及首页风险里的 orderId 和 workOrder:{id,status,version} 只有拥有该工单现行读取资格才有值，否则均为 null；工单状态和问题状态各自独立，关单不关闭问题。无数据库结构变动，仍 schema 7。

## v0.5.2 明确问题结案（独立事件、schema 8）
- 工单关闭不会自动关闭问题。当前有效指定管家通过问题详情返回的 `allowedActions` 中 `resolve` 发起独立核实；该提示仅表示存在可进入核对的已关闭工单，并非最终批准。需读取当前问题与真实工单版本，明确检查原因及确认。
- POST /api/issues/:id/resolve JSON {orderId,expectedIssueVersion,expectedOrderVersion,reason,confirm:true,clientRequestId}，以本院 manager 角色提交；成功201，签署者仍具资格的相同编号及相同内容重放200，不重复结案；版本、已结案、工单未闭/取消、证据不完整等409，资格不足403。
- GET /api/issues/:id/resolution 返回 {yardId,resolution}，其中 resolution:{id,yardId,issueId,orderId,pointId,actorId,issueVersion,orderVersion,reason,confirmedAt,sourceDigest,status:'resolved'}。当前没有结案或无现行工单读取资格时404；同院其他有权读问题者可见 resolved 状态，但不可由此取得无权读的工单编号。POST回执同字段另含 replayed。
- 必须有同院同点真实异常来源、同源已关闭工单、完工质量认可、费用已结清或明确无费、未清授权额度为0、无未结费用争议、同院归属实际原件完整性校验。明确确认并不证明现场真实性、正式签字或付款完成。
- 问题原始行及证据保留；独立事件使 GET 问题（含工单详情）显示 resolved，已结案不再计当前风险及新生成月报未结；旧已发布月报和原始观察不回写。已结案禁补进展/附加新异常、不可直接撤销结案或补正结案来源；发现新问题另报。无工单风险接受、取消工单结案、已结案更正/重开需另行明确业务规则，均未实现。无新增收费、在线支付或实际签字。
- 数据库迁移 schema8 保留前1至7迁移和原数据。旧版本拒绝打开新库。备份仍使用全库一致性校验。真实旧tag迁移、原件和旧月报保持独立验收。

## v0.5.3 保管物交接（schema 9）

指定管家和业主按本院权限读取。业主不可见未提交草稿。GET 返回 `capabilities:{custodyVersion:1,evidenceVersion:0}` 和 `managers:[{id,name,yardId}]`。列表顶层可用 create，单版本按当前状态提供 submit、confirm、return。每次写入重新核权。

- 新建必须传 custodyDeclaration、custodyReason 和 custody。listed 必须有 1 至 100 项，none 表示实际核对无对象，unverified 必须写整体未核原因。后两种传空清单，无说明传空字符串。
- 行包含 `{pointId,kind,reference,unit,status,amount,reason,custodianId}`。编号如 KEY-1，同点位同类不得重复。key、access-card、remote 对应把、张、个，最多六位非负整数。water-meter、electric-meter 对应 m³、kWh，整数最多九位、小数最多三位。verified 用十进制字符串，零也须明填。unverified 传 null 和非空原因。责任人须为本院有效管家，读取返回当时 custodianName 快照。
- 版本增加以上声明、清单、contentRevision 和空 evidence。新版本内容不可改，提交、确认和退回须传该版 expectedContentRevision（当前为 1）。资格失效只可退回修正或另建草稿。历史未登记为 null、内容版本 0，兼容旧状态请求。交接 revision 和内容版本分别表示交接批次和批次内内容，退回需另建新批次。

## v0.5.4 委托频次

GET /api/mandates 的 versions 原样保留。并列返回 frequencyReviews，每版包含 yardId、versionId 和与版本清单同序的 items。每项返回 pointId、serviceCode、pricingKind、frequency、planningEligible、cadence、countLimit、archiveOnly、reason。这是当前规则对原文的解释，不表示当时已勾选、已生效或尚有可用余额。无次数资格时 countLimit 为 null。once 只允许单次计划。

套餐内若存在 archiveOnly 项，管家提交和业主确认分别要求布尔值 `archiveUnrecognized:true`，否则返回 409。仅适用于本版无法执行的项目，双方也可选择重新登记或退回。退回无需勾选。系统不从勾选推算日期、合同次数或批准金额。请求仍使用原版本路径和幂等摘要。未增加独立签字或存档凭证，已确认版本不回填。

详见[规则与验收范围](../docs/releases/v0.5.4.md)。

## 私有交接照片（schema 10，覆盖上文早期版本照片限制）

- GET /api/handover 返回 evidenceVersion 1。指定接手管家建草稿时可在 POST /api/handover 增加 photos 数组。无照片则省略。每张明确提供 pointId、mimeType、sha256、base64、captureSource（camera 或 unknown）。每点至多一张，每版最多八张，原始接收字节合计不超过 8 MiB，请求上限 12 MiB。默认验证 PNG；JPEG 仅在显式开启既有 Pillow 验证器时可用。页面相机可能压缩，系统仅保留实际接收的字节，无法由此证明拍摄地点、时间或实物交接。
- 同一事务建立版本、清点、接收原件、绑定点位与提交人。不得提交已有附件 ID。更正须另建版本，不继承照片。版本 evidence 按点位编号排序，每项含 id、yardId、handoverId、pointId、uploadedBy、sha256、bytes、mimeType、receivedAt。保管物责任人仍由对应 custody 行记录，拍照提交人不自动承担实物保管责任。
- 有照片时，提交、确认、退回须同时传 expectedContentRevision 和按读回顺序排列的 expectedEvidenceIds。照片缺失、摘要错误、版本或列表不符均停止。无照片旧版保留空数组。提交编号重试返回原回执，当前状态以重新查询为准。
- GET /api/handover/:id/evidence/:attachmentId/original 在当前院和角色下重核指定身份、状态、唯一关联与字节摘要，响应 private, no-store。业主无权读取草稿及被覆盖的草稿。未提供公开入口、公开预览、跨业务复用、生产微信身份及现场签认。未完成真机相机、弱网、进程终止及临时文件清理验证。

## 委托台账（v0.6.2）

首页 GET /api/home 的 mandateSummary 仅向当前院落指定且仍具相应角色的业主或管理方提供，其他人得到 null。下列接口沿用当前登录身份、角色和选院，未获授权时拒绝读取。

- GET /api/mandate-lifecycle 返回当前摘要、授权判断、上海日期、距期限结束的自然日差与委托版本历史。未确认或日期未知时不推定有效期。
- GET /api/mandate-lifecycle/impact 可传单个 date（YYYY-MM-DD，默认上海今天，不接受过去日期）。额外返回 impact，其中包含排程、未结请求和问题、工单原始费用、交接记录、指定成员、标签和已发布报告版数。标签仅管理方可见。金额字段 Minor 以分计。

核对日仅用于区分未来安排，不模拟未来权限。页面应在重新进入或切院后重新读取。

## v0.6.3 委托意向

沿用选院和身份头。GET /api/mandate-intents 返回 yardId、actor、role、today、base 和 intents。仅本院指定且仍有对应角色的双方可查。没有有效基准时 base 为空，历史仅查阅。对方只看到已提交修订。GET 不写阅核记录。

POST 同一路径，JSON。所有命令必须携带 action、clientRequestId、baseDigest（GET 返回的 base.digest）。除 create 外另传 id、version、revision、digest，后两项取自当前修订。基准或版本过期返回 409。重试须保持原键与内容，服务端先复核当前权限和依据。回执表示当时操作结果，当前状态重新 GET。

- create、revise 携带 proposal。kind 为 change、renew 或 terminate，同一意向不可换类。effectiveDate 为拟生效日，按上海日历填写 YYYY-MM-DD，reason 是理由。
- 变更和续约的 endDate 为拟结束日。items 按原项目顺序逐项提供 pointId、serviceCode、scope、frequency、amountMinor。金额为非负安全整数分，未知明确传 null。handback 和 unresolved 传 null。
- 终止以拟生效日为拟停服边界，endDate 传 null，items 为空数组。handback 和 unresolved 必须明确写拟交还安排和未结事项，未知须写明待核实。
- 发起人 submit、另一人 review 均须显式传 acknowledged 为 true。对方 return 传 reason，发起人 revise 后须重新提交阅核。withdraw 撤回未完成意向，close 关闭双方已阅意向。均不执行变更或授权。

schema 11 新增意向主表、不可变修订和操作回执表。先停服并备份，在独立目录恢复后再升级。旧程序不能打开升级库。回退只能使用另存的升级前备份，备份之后的意向变更不会在旧库出现。

## v0.6.4 本院巡查进度

GET /api/inspection-progress 复用登录身份、院落及角色头。只接受可选单个 date 参数（YYYY-MM-DD），默认上海今天。无效日期、多值或额外参数返回 400，写方法返回 405。读取使用同一 SQLite 快照，无写入。

- items 按 current_slot 的日期筛选，以任务发生项 id 为准。业主及指定管家查看本院任务，其他管家仅列本人负责或替补的发生项。state 是原状态，status 是清单展示状态。overdue 表示未完成项已过排期日。qualificationCheck 提醒复核执行资格。
- observation 只取本院同点位当前有效关联的 active 观察。纠正记录和退回解除的关联不能计入复核。无可靠关联的待复核或已复核项按待核显示。counts.byStatus 为各状态数量，reviewedNormal 仅计有实际观察时间、正常且已复核的发生项。异常已复核仍保留异常结果。
- unlinked 按观察业务日单列未关联的临时、候选待核及已解除关联记录。非指定管家只见本人未关联记录。既有候选编号只能提示待核，不自动关联。未知实际时间保留 null。
- canOpen 仅提示可打开既有点位单项。重新读取后核对编号、点位、版本和资格。打开不签到、不创建草稿、不确认任务，既有点位操作继续独立校验权限。

接口不提供跨点到访会话、自动完成或批量复核。

已复核任务保留原始 state=reviewed。进度按当时配置和当前有效关联检查照片。必需照片缺失，或关联原件被退回、不可读、长度或摘要不符时，status=evidence-check，canOpen=false，不计入 reviewedNormal。只返回核对状态，不返回照片编号或原件。无需附图且未附图的正常记录仍按原规则统计。

## v0.6.5 私有照片预览

- GET /api/attachments/:id/preview 仅限已关联观察照片，沿用原件读权。可读的退回历史仍保持原质量状态。
- GET /api/work-orders/:id/evidence/:attachmentId/preview 使用本工单原件关系及权限检查，含可读的来源证据。工单专用照片不可从通用预览入口读取。未关联草稿及交接图片不提供预览。
- 成功返回 image/jpeg、Cache-Control private, no-store、X-Preview-Kind derived、X-Preview-SHA256 及 X-Source-SHA256。请求仍须本人登录、选院及角色头。没有公开地址、存储键或可复用访问令牌。
- 授权原件经长度和 SHA-256 校验后派生。返回前再核原件、状态及权限。默认不生成，404 PREVIEW_NOT_GENERATED。缺少有效解码器、超时或未开启 JPEG 支持时返回 503 PREVIEW_UNAVAILABLE，解码或限额失败返回 422 PREVIEW_INVALID。损坏原件沿用原件完整性错误。以上失败均不下发原图。
- 原件元数据 previewStatus 仍表示没有持久预览。schema 11 和 preview_key 约束保持。备份只需原库，恢复后按相同环境重新生成。

本地启用与限制见 [v0.6.5](../docs/releases/v0.6.5.md)。

## v0.6.6 指定星期

[新草稿选择、同版摘要与既有签认边界](../docs/releases/v0.6.6.md)。仅明确选择且双方确认的新版本可在原授权有效时按指定星期排期。

## v0.6.7 单项任务交接

GET /api/plans 对原负责人及其指定替补的发生项提供 handoff，含 from、to、state、last、actions 和可能的 blocked。仅提交 actions 内动作。POST /api/tasks/:id/handoff 接收 action（offer、accept、reject、cancel）、expectedVersion（任务整数版本）、reason 和 clientRequestId。接收人固定取原计划，无客户端指定人员字段。每步事务递增任务版本，返回 occurrence 和 action。旧版本及过期回执冲突时重新读取当前院计划。仅 accept 改变该条执行责任。详细约束见[单项任务交接](../docs/releases/v0.6.7.md)。
