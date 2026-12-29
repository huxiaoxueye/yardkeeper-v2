# 院管家 V2 · 领域与数据契约

本文件是脱敏的实现建议，依据 2026-12-29 V5 产品意图编制；不附原始方案、真实院落/人员/报价及其他内部资料。以下 API 为目标契约，只有实际实现并通过测试的接口才应在对应版本 API.md 中声明可用。依赖现有 v0.1.0 Node 24 原生 HTTP、SQLite 单实例和微信原生小程序工程；每个阶段独立可验收，不承诺已上线。

## 1. 核心模型与统一约束

```mermaid
flowchart LR
  I[身份/院落成员/能力] --> Y[院落]
  Y --> Z[分区/点位]
  Y --> H[现状交接 版本]
  Y --> M[委托有效版本]
  Z --> R[业主请求/沟通]
  M --> S[服务与计划]
  S --> T[到访/逐点任务]
  Z --> O[巡查观察/临时报事]
  T --> O
  O --> B[问题/来源]
  R --> B
  B --> W[工单]
  M --> W
  W --> Q[报价版本/授权/占额]
  W --> C[完工/复核/验收]
  C --> F[实际费用/核账]
  T --> P[月报]
  B --> P
  F --> P
  Z --> V[随机扫码标签]
  V --> U[独立访客已发布介绍]
```

- 事实、委托、业主请求、派工、观察、问题、工单、费用授权、质量验收、账务是不同业务对象。扫到对象不签到，正常必须主动选择，请求/留言/已读不是授权；完成巡查不关闭问题，发送报价不派工，批准报价不支付，完工不代替验收。
- 保留 v0.1 的 `identities / yards / memberships / points / scan_codes / public_intros / sessions / requests / contact_messages`，名称仅作为兼容起点；逐版本添加迁移表 `schema_migrations(version,applied_at,checksum)`，事务内应用，未知更高版本启动失败；升级前真实冷备，不自动重置数据。不复制 V1 私库、照片或密码。新核心字段与老字段迁移应有确定映射和显式未知值；不能把过去未知变成“正常”或“已确认”。
- SQLite 启用 FK，写事务 `BEGIN IMMEDIATE`；全部院内实体带 `yard_id`，父表设置 `UNIQUE(yard_id,id)`，关联 `FOREIGN KEY(yard_id,parent_id) REFERENCES parent(yard_id,id)`。不要凭 ID 全局唯一就省略院落检查；归属由服务端查询，客户端传参不能覆盖。历史使用归档/停用及补正事件，不级联物理删除事实。日期业务时区每院明确（默认 Asia/Shanghai），时刻存 UTC ISO8601，发生日与记录日可不同。
- 每次请求验证会话、院落、显式当前角色、具体操作能力、成员有效期，对象范围和乐观版本号；同一人双重身份不自动具有两个权限集合。已有角色 `owner|manager` 保留，后续添加 `viewer|contractor`（家属默认只读、外包仅本人有效任务）；`membership_capabilities(yard_id,identity_id,role,capability,scope_id?,starts_at,expires_at,granted_by,revoked_at)` 对 `approve_quote,accept_work,manage_members,publish_public,transfer,perform_task,review_task,settle` 等独立授权；管理人提交本人报价、执行人代替约定业主验收，即使切换身份也禁止。正式多人共同审批不凭任一查看人同意放行；一期只记录经负责人核对的另行签署依据。每次撤权后立即阻止读写、签名图片访问及草稿重放。
- 所有变更指令带 `clientRequestId` 和存在时 `expectedVersion`；单一数据库事务写实体、占额/流水、审计、待办与幂等回执。建议通用 `command_receipts(yard_id,actor_id,role,command,key,canonical_body_digest,response_ref,created_at)` 唯一键应包括院落、真实身份、动作及提交号，同键同内容返回原回执，同键异内容 409；先核权再查回执，不能借重放跨角色、跨院或撤权读取。冲突返回结构化错误及在当前权限可查看的版本，客户端保留意见/草稿。审计记录操作员、角色、时间、对象和前后版本，无密码/原始令牌。
- 请求/领域事件自动生成服务端待办；通知是派生的尽力而为流程。站内待办必须先落库；未获微信一次性订阅或通知失败保留任务，不自动标已通知。统一 `todos(yard_id,id,assignee_id,kind,entity_type,entity_id,due_at,status,next_action)` 与 `notification_outbox(todo_id,kind,attempt,delivery_state)`，不推送真实敏感内容。
- API 保持现有 `Authorization: Bearer` + `X-Yard-Id` + `X-Role` 方式；对象级读取返回 404 或无信息 403，错误不得透露外院存在性；端点校验 JSON 类型、正文限额及边界。私有 responses no-store；公众只走特定投影视图，不序列化私人实体。服务端只接受清理过的可公开结构。
- 阶段表述中“人员有资格”均指实际授权有效。开发测试使用虚拟数据，不把模拟账号等同实名认证或微信绑定。

## 2. v0.1.1 · 请求跟踪与日常闭环（依赖 v0.1.0）

已有 `requests` 扩展 `version,assigned_manager_id,reply_due_at,desired_date,scheduled_date,updated_at`。另设：

| 实体 | 关键字段/关系 |
| --- | --- |
| request_events | yard_id,id,request_id,event_kind,actor_id,role,at,prev_version,next_version,reason；追加 |
| request_responses | yard_id,id,request_id,manager_id,proposal_date,text,state,created_at,version |
| request_handoffs | yard_id,id,request_id,from_manager_id,to_manager_id,created_at,status,accepted_at |
| invitations / binding_claims | yard_id,token_hash,target_role,target_contact_ref,expires_at,revoked_at,claimed_identity_id,verified_at；普通转发不是证明，真实微信绑定后才启用 |

状态机：`awaiting-reply -> accepted | reschedule-proposed | declined | withdrawn`；未接单仅创建者可撤回；改期由业主确认后才成为 `accepted`，拒绝改期回到 `awaiting-reply`；接受原要求的日期直接入日程，若未明确日期则回复明确方案并由业主确认，不以空日期冒充排期；拒绝记录解释，不删除。转交须在同院有效管家接受前保留原负责人；失败不能成为无人事项。接受仅是服务请求安排，`authorization:false`，额外收费必须另获授权。之后工单仅通过明确链接创建，不假设一条请求必然有工单。沟通留言只沟通。

建议前端展示管理人待我回复/等业主回复、业主待确认/已安排/未处理，始终有院名、责任人、期限与下一步。超期只标识超期，不跨日隐藏。扫描按本院授权与角色重新分流，不继承上一院“默认写入”；匿名只看已公开的安全投影。`GET /api/requests`、`POST /api/requests`继续兼容；新 `GET /api/requests/:id`、`POST /api/requests/:id/reply|withdraw|decide-reschedule|handoff` 与 `POST /api/handoffs/:id/accept`。用两人、同院双身份、两院、重复请求、撤回与接受竞态做集成检查；未配置微信时登录/订阅明确不可用，不回假凭证。

## 3. v0.2 · 接手、现状与委托分离、访客管理（依赖 v0.1.1）

| 实体 | 关键字段/关系 |
| --- | --- |
| zones | yard_id,id,name,sort_order,archived_at；points 添加 zone_id、short_no、baseline_state(可未知)、archived_at；短号院内唯一 |
| custodial_objects | yard_id,id,kind,neutral_code,count_or_note,custodian_id；仅约定权限私读；不存明文门禁凭据 |
| handover_versions | yard_id,id,revision,state,author,created_at,submitted_at,confirmed_by,confirmed_at；一个历史版本不可改 |
| handover_items | yard_id,id,handover_id,point_id,observation_kind,notes,photo_ref?,inspected,not_inspected_reason；既有损坏是接手事实 |
| mandates | yard_id,id,revision,state,effective_from,effective_to,manager_id,approval_policy,acceptance_policy,emergency_contact_ref,external_signed_ref |
| mandate_items | yard_id,id,mandate_id,zone_id?,point_id?,service_code,scope_description,pricing_kind(included/quoted/excluded),frequency,count_limit,unit,fee_limit_minor,owner_approval,acceptance_mode |
| public_intro_versions | yard_id,id,scope_type(yard/point),point_id?,revision,title,summary,public_assets,submitted_by,published_by,published_at,state,withdrawn_at |
| public_assets | yard_id,id,public_intro_version_id,storage_key,digest,metadata_removed,privacy_reviewed_by,reviewed_at |
| private_attachment_refs | yard_id,id,entity_type,entity_id,attachment_id；细化到 v0.3 私有照片；不得作为 public asset |
| member_change_events | yard_id,id,identity_id,role,operation,actor_id,at,reason |

交接与委托分别 `draft -> submitted -> confirmed` 或 `returned -> new revision`。现状确认不增加授权；委托确认不修改既有损坏。确认使用已校验责任人和版本快照；变更产生新版本、明确生效时间，不 retroactive。归档点位不删既有图片、问题。启用院落须两类确认均有效；草稿阶段允许储存勘察和报告风险，但未授权收费不能派工。现状异常不自动生成维修工单。

公众系统默认关闭，审批/发布另立流程：`draft -> previewed -> published -> withdrawn`；预览不改变已发布版本，新草稿对公众不可见；只有授权业主发布，并要求核对图片、元数据、私密特征；全院关闭优先于点位，重新开放显式选定范围，不隐式复活旧发布。公开素材必须独立处理与人工审核，不能引用私人照片键；访问只返回已发布标题/简介/经审核图片，陌生人不获得院落列表、点位列表、私人名称、地址、电话、行程和内部状态。撤回后源站与应用缓存停止服务旧页及配图；外部截图无法撤回，应明确告知。

建议基于原 `public_intros(code,...)` 迁移为目标对象独立版本，而非码生命周期（换码不等于重新公开）；保留旧代码禁用状态；不确认的旧条目保持关闭。API：`POST /api/yards`、`GET/POST /api/handover`、`POST /api/handover/:id/submit|confirm|return`、`GET/POST /api/mandates` 及同类确认、`GET /api/mandates/current`、`POST /api/public-intros/:id/preview|publish|withdraw`、`POST /api/public-settings`、扫码旧端点仍按对象解析。测试两院既存损坏、各自独立确认、未签认收费禁用、三身份同码、公开响应和图片白名单、撤回后直链、兼任自批、转发邀请失败。

## 4. v0.3 · 配置、标签、计划、巡查及问题（依赖 v0.2）

| 实体 | 关键字段/关系 |
| --- | --- |
| template_services / service_configs | 模板仅复制项目规则；本院配置 yard_id,id,revision,mandate_item_id,enabled,frequency,executor_id,backup_id,photo_rule,problem_options,reading_rules；不复制价格、人员、照片、真实点位/额度 |
| scan_codes + label_events | 码是不可预测随机令牌，目标和院落不可改；事件记录 print/attached/pending-check/verified/mismatch/disabled/reissued，实地回扫由负责人签认；同码在多个位置补贴可分别记录标签实例 |
| schedules / schedule_versions | yard_id,id,mandate_item_id,config_revision,frequency,timezone,start/end,assignee_id,backup_id,pause_rules,version |
| visits / task_occurrences | yard_id,id,visit_id,schedule_id,point_id,service_id,slot_key,due_at,assignee_id,snapshot_version,state; `UNIQUE(yard_id,point_id,service_id,slot_key)` 避免重复派送，单独保存源计划关联 |
| inspection_observations | yard_id,id,point_id,occurrence_id?,result,problem_option?,reading?,unit?,actor_id,observed_at?,submitted_at,backfill_reason?,supersedes_id? |
| inspection_links | yard_id,observation_id,occurrence_id,linked_by,at,source(auto/manual)；单次观察不默认结多条任务 |
| issues / issue_sources | yard_id,id,point_id,status,priority,description,assigned_id,due_at,source_id；事实来源不可丢失；重复问题可合并到 canonical issue 并保留原编号、来源与回链 |
| attachments | yard_id,id,storage_key,original_sha256,bytes,mime_type,point_id,uploaded_by,received_at,captured_at?,capture_source,preview_key,state；原件为系统实际收到的文件，不宣称手机原图或第三方实拍证明 |
| attachment_links | yard_id,attachment_id,object_type,object_id,stage(before/during/after/observation),actor_id,at；同院同点位验证并防重，不复制二进制 |
| assignment_changes | yard_id,id,entity_kind,entity_id,from_id,to_id,state,sent_at,accepted_at; 接收前原负责人仍有效 |

计划按有效委托和本院配置预览后发布；明确日期/时段与发生项，唯一 slot 键不能仅用不稳定计划 ID；同到访多个服务分列，重放和重复发布不加任务。单次改期只影响该 occurrence，保存旧时间与新时间；暂停只影响未开始的未来任务，逾期和进行中保留，恢复不补造完成记录。风雨加巡只手动逐院筛选确认；无授权或过期项目禁派。任务状态建议 `scheduled -> in-progress -> review-pending -> reviewed`；`not-inspected` 记录原因和复查时间且不算正常，延期/取消有原因和事件；巡查汇总分子为实际记录项，不由首次扫码推进。

点位现场流程：先显示位置、上次真实状态、规则和未结问题；未匹配/多候选只保存事实并等待显式选择，唯一匹配才可自动关联；正常未预选，必拍/读数按所选规则，临时报事不承受无关计划字段限制；异常用点位对应常用选项，其他补说明；紧急先避险与联系方式，无法安全拍照记录原因后复查。无法检查必须有原因和复查安排。点“位置不符”后当前上下文禁止写；换点分开保存草稿，实际服务端确认新位置后恢复。撤销误点采用可见补正事件，不悄删已回执历史；已产生后续问题的 observation 不自动撤销问题。问题 `reported -> triaged -> linked-work|monitoring -> resolved`；解决须独立确认或工单真实结案。旧问题优先展示“补进展”，允许另报。同源号码保持，重复合并不丢来源。

照片流程：`upload-draft -> attached -> reviewed/rejected`；逐张回执、同提交幂等，必须先关联身份/院落/点位/草稿后再生成事实。上传检查真实媒体类型、大小、digest，随机键私库读取实时核权；原始 bytes 与预览分开，预览/导出可附中性短号；拍摄时间未知就显示未知，上传/补录时间分开。正式微信 `wx.chooseMedia` 相机限制及压缩结果待真机核验；二维码和 source flag 不是物理在场验真。断网草稿以 account+yard+point+mode+clientRequestId 隔离；撤权清除并拒绝上传，服务端回执才显示成功。

API：`GET/POST /api/configs`、`POST /api/configs/:id/preview|publish`、`GET/POST /api/labels`、`POST /api/labels/:id/verify|mismatch|reissue`、`GET/POST /api/plans`、`POST /api/plans/:id/preview|publish|pause|resume`、`POST /api/tasks/:id/reschedule|handoff|review`、`GET /api/today`、`GET /api/points/:id`、`POST /api/observations`、`POST /api/observations/:id/link|correct`、`POST /api/attachments`、`GET /api/attachments/:id`、`GET/POST /api/issues` 及显式核实/补进展/合并。小程序码实际生成、打印回扫和现场标签属平台/现场实测，不使用本地示例字符串假装微信码。重点验收：不同院配置、暂停恢复、重复发布、换码旧码失效、错误点位不写、零/多匹配、未查复查、原文件 SHA、弱网回执丢失、撤权后缓存/重放。

## 5. v0.4 · 工单、报价审批、验收与核账（依赖 v0.2/v0.3）

| 实体 | 关键字段/关系 |
| --- | --- |
| work_orders | yard_id,id,issue_id?,request_id?,point_id,origin_number,mandate_revision?,scope_snapshot,state,assignee_id,version,created_by,deadline |
| quote_versions | yard_id,id,work_order_id,revision,previous_id?,scope,total_limit_minor,expires_at,state,initiator_id；唯一(work_order_id,revision) |
| quote_lines | yard_id,id,quote_version_id,category(labor/material/travel/outsourcing),description,amount_minor；整数货币最小单位 |
| decisions | yard_id,id,quote_version_id,decider_id,capability_ref,decision,at,comment,receipt_id；有效审批唯一且不允许本人代批 |
| authorization_reservations | yard_id,id,work_order_id,source_type(mandate/quote),source_id,source_version,authorized_scope,max_minor,reserved_minor,consumed_minor,released_minor,state |
| authorization_events | yard_id,id,reservation_id,event_type(reserve/replace/consume/release),amount_minor,actor_id,at,quote_ref; 追加有效凭证 |
| work_progress / work_completion | yard_id,id,work_order_id,phase_note,author_id,actual_scope,actual_cost_minor?,photos/staged_refs,at,version |
| quality_reviews | yard_id,id,work_order_id,completion_revision,review_kind(manager/owner),state,reviewer_id,at,reason |
| actual_expenses | yard_id,id,work_order_id,expense_key,category,amount_minor,incurred_at,evidence_ref,state；唯一(work_order_id,expense_key) |
| accounting_events / settlements | yard_id,id,work_order_id,expense_refs,actual_total_minor,reconciled_by,confirmed_by,evidence_ref,status,at；不可重复核账 |
| finance_disputes | yard_id,id,work_order_id,actor_id,reason,state,resolved_by,settlement_ref |

工单运营状态：`triage -> waiting-authorization | ready -> in-progress -> progress-paused -> completion-pending -> review-pending -> quality-confirmed -> closed`；驳回回原单 `rework`，保留完工版本。取消有原因、释放未使用额度、保留已做事实与待核账支出。先判断委托范围、次数、有效期及余额，一期不做线上支付。合同指定的复核/业主验收分别记录，套餐管家自验只写“管家复核”，不可冒充业主验收。

报价状态：`draft -> pending -> approved | rejected | withdrawn | expired | superseded`；询问进入待管家答复事项，原报价有效期不被自动延长，业主回当前版。我发起我不得审批，当前指定审批人有效期、非发起人和审批版本/状态/授权范围由服务器核验，批准与占额/派工同事务。新版替代旧版总上限而不是累加；原授权只有当前已同意范围，新增工作暂停等待确认。若旧授权 100 元、新总额上限 150 元，则差额 50 元，不是两张独立 100+150；拒绝新增只保留原有效授权，已完成实际支出不消失。使用 `CHECK(amount_minor>=0)`、整数 safe-range、唯一决策/消费键与事务，额度来源可计额度的消费+保留+释放需对账，不能负数或超有效上限。合同内含服务仍保留依据与次数/额度，有费用则记录清楚；授权上限不是实际费用、不得默认等于实支。

质量状态和费用状态分开。质量 `unreviewed/review-required/accepted/rework`，账务 `not-required/pending/disputed/reconciled/settled`；质量验收可成功但费用异议同时保留；结清须凭据、双方核对（或无费用），不能由已读/查看自动触发。超授权的实际费用可如实记录事实并标待额外批准或争议，不作为已批费用/已结清。核账后释放未使用占额，不删除历史消费与证据。关闭只在所需验收完成且账务已清或明确无费用、无待复查情况下。紧急措施仅现有授权边界内并立即联系，联系失败按约找备用；永久维修和扩大范围不能自动越权。

API：`POST /api/issues/:id/to-work-order`、`GET/POST /api/work-orders`、`POST /api/work-orders/:id/dispatch|progress|pause|complete|cancel`、`POST /api/work-orders/:id/quotes`、`GET /api/quotes/:id`、`POST /api/quotes/:id/submit|ask|reply|decide|withdraw`、`POST /api/work-orders/:id/reviews|request-rework|expenses|dispute|reconcile|settle`。每项变更显式版本/幂等，历史 quote 只读不再批准；审批回执写明院落、工作、版本、上限、审批人和时间、无扣款。测试同一人双重身份拒绝自批、非指定人员拒绝、过期旧版、重复按键、两客户端同时批准、原始实支不因改价丢失、增额不重复累计、超额不得核账、质量与费用分别异议、关闭条件、最后一笔占额回退。

## 6. v0.5 · 月报、审计、导出、备份恢复（依赖 v0.1–v0.4）

`report_versions(yard_id,id,month,revision,state,draft_created_by,as_of,published_by,published_at,prev_id,content_digest)`；`report_items(yard_id,report_id,source_type,source_id,source_revision,category,amount_minor?)`；`audit_events(yard_id,id,actor_id,role,kind,entity_id,before_version,after_version,occurred_at,reason)`。月报只来源于有据可查的巡查、问题、工单与账务，不把报价上限当实支。实支发生月按实际费用唯一编号计一次；跨月结清只标清账状态与结清日（必要时列非重复现金流口径），套餐费/额外费分列，未结问题与后续安排结转；无数据明确未记录。发布前预览，明确按授权发布给本院业主；发布版本内容不可改，纠错新版本。照片复用带权限的引用，公布月报不发布公众页面。导出含真实统计口径、状态、版本和必要匿名/脱敏字段；图片默认不含详细地址/联系人。

备份设计：维护窗口或 SQLite 一致性备份，包含数据库与原件索引、附件清单 hash；独立目录恢复，核对 schema、完整性、外键、文件 digest 与审批/费用/报告逐条一致；不覆盖现有库。按约保存期限、退出和移交处理原件/副本，删除审计记录以适用约定为边界，不毁未结账务资料。备份、恢复和脱敏导出仅明确管理权限人可用，正式库和演示库分开。接口建议 `GET /api/reports?month=YYYY-MM`、`POST /api/reports/preview`、`POST /api/reports/:id/publish`、`GET /api/reports/:id/export`、`GET /api/audit`；备份恢复优先独立维护工具避免公开 Web 管理端。重复发布/跨月结清/历史修订/私图撤权/损坏备份均有反例。

## 7. 发布准入与责任人确认

| 阶段 | 必须完成才能升下一版 | 需要业务或平台负责人签认、不得宣称完成的真实条件 |
| --- | --- | --- |
| v0.1.1 | 请求闭环、跨院/角色/重放自动化 | 微信主体/登录换取身份凭证、邀请预留联系方式核验、通知模板和正式域名 |
| v0.2 | 现状与委托独立快照、访客发布撤回反例 | 业主/负责人确认真实现状、钥匙/门禁实物、委托服务和费用/审批/验收范围、公开素材人工签认、保存和告知条款 |
| v0.3 | 模拟三身份扫码、多院计划和照片生命周期 | 微信实际小程序码制作、打印、实地贴码回扫和更换；合同频率/负责人/替补/照片及读数标准；安卓+iOS真实相机、弱网、重复提交、草稿恢复及授权返回 |
| v0.4 | 版本审批、占额、验收/费用异议、核账全路径 | 指定审批者/代办有效期、多人共同决定书面依据、紧急额度/备用联系人、服务合同和实支证据真实签认；没有在线收付款 |
| v0.5 | 月报口径与附件、实际备份恢复、可追溯 | 数据保留、移交和备份目标/恢复时限由责任人签认；真实迁移另核对用户授权与数据来源 |
| v0.6 及 30 天试点 | 完整回归、微信正式平台联调与两端实测 | 单院第 1 周，随后 3–5 院第 2–3 周，第 4 周核账月报，第 29–30 天复盘；至少 3 业主、2 管家、2 访客独立走查。目标：业主 10 秒理解院况且照片/月报两次点击内；正常网 10 次扫码报事至少 9 次 30 秒内；配置齐备后 5 分钟内调一院并预览。均是目标而非已测结果。 |

一期不含草料、马克相机依赖、在线收付款、天气自动派工、独立 App、出租经营、重大维修和代付款自动授权。不得在测试版公开真实人名、位置、联系方式、私有照片和方案。任何越权、跨院泄漏、照片错绑、重复收费、假完成或恢复失败均停止扩院；修复并重验。每版本记录精确 commit/tag、自动化测试命令与退出码、真实与模拟环境、未验证条件；无真实微信身份/实体手机/现场二维码和责任人签认的版本只称本地演示或开发候选，不称上线。未获生产部署授权不启动公网服务。
