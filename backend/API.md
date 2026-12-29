# 院管家 V2 v0.1.0 API（本地演示；非微信联调）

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
| GET /api/home | `{yard:{id,name},role,risks:[],pending:[],recentResults:[],nextArrangements:[],todos:[],requestCount,message}` |
| GET /api/points | `{points:[{id,name,type,code,status}]}`；状态未知时明确未记录 |
| GET /api/requests | `{requests:[{id,title,description,pointId,status,createdAt,createdBy,authorization:false,desiredDate}]}` |
| POST /api/requests | owner，`{title,description,pointId?,clientRequestId,desiredDate?}`；`{request,replayed}`；请求不是授权。同一院落+创建人+提交编号同内容返回原回执，不同内容 409。 |
| GET /api/contact | `{messages:[{id,body,createdAt,createdBy}]}`；当前角色可见本院对话 |
| POST /api/contact | `{body,clientRequestId}`；`{message,replayed}`；留言不是授权、不产生工单或收费。 |
| GET /api/scan/:code | 有本院有效成员且已明确本院及角色 `{visibility:"private",yard:{id,name},point:null|{id,name,type,status}}`；合法成员上下文不符时 `{visibility:"select-context",yard:{id,name},roles:[...]}`，前端应请用户确认切换院/授权角色后重试；无本院有效成员且明确已发布 `{visibility:"public",title,summary}`；未知、停用、未发布统一 404（不泄露点位存在性）。 |

演示身份 ID：`demo-owner`、`demo-manager`、`demo-dual`、`demo-visitor`、`demo-owner-other`、`demo-owner-third`。演示院 ID 以登录返回为准，二维码随机生成并存储；不可假定固定码。
真实上线前尚需微信服务端登录凭证交换、实名认证/绑定/邀请、成员管理、消息模板、正式 HTTPS、私有附件体系、现场扫码和续约等阶段验收。

## 版本边界

此版本仅是基础账号/院落上下文/扫码隔离/请求与留言的真实接口闭环（接收请求并返回回执、管家可在当前院待办查到），不是完整业务闭环。v0.1.0 尚无请求负责人和预计回复时间、撤回、接单日程、改期的业主确认、跨院聚合「今日」或真实微信通知失败补偿；紧随版本再增加。访客公开/撤回的服务端隔离已支持读取规则，但业主预览发布、撤回入口和操作留痕尚未实现；当前公开数据为明确的合成演示。真实现场巡查、照片、委托授权、报价、验收、结算与月报未实现。不要用演示数据结论替代实地验收。没有审批或付费授权接口。
