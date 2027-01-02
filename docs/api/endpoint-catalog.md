# 端点治理目录

> 由 `scripts/generate-endpoint-catalog.mjs` 从 `packages/ack-api/openapi/openapi.yaml` 生成，请勿手工编辑。

每个操作在 OpenAPI 上携带 `x-ack-*` 治理元数据（主体、权限、项目/组织范围、幂等要求、审计事件、是否允许 Agent 调用）。

## 约定

- ** Actor **：`public`（无需令牌）、`human`（仅人类）、`agent`（仅 Agent）、`any`（已认证的人或 Agent，仍受角色权限和成员关系约束）。
- ** Permission **：服务端 `PolicyService` 校验的权限码；`null` 表示自服务或公开端点，由成员关系/身份约束控制。
- ** Scope **：资源作用域；`project` 表示所有查询均绑定 `projectId`，`organization` 表示共享组织/组织内作用域，`self` 表示仅当前主体，`deployment` 表示部署级只读元数据。
- ** Idempotency **：`read-only`（GET）、`natural`（PUT/DELETE 或重复调用安全，天然幂等）、`none`（当前无幂等键语义）、`idempotency-key`（支持 `Idempotency-Key` 请求头）。
- ** Audit **：成功或条件路径写入的审计动作；所有受保护端点在鉴权失败时还会写 `auth.token.rejected`，授权拒绝写 `authz.denied`。
- ** Agent callable **：是否允许 Agent 主体调用（`human` 专属操作返回 403 `HUMAN_REQUIRED`）。

## 端点清单

### 认证

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| POST | `/api/v1/agent/auth` | `agentAuth` | agent | yes | — | public | none | `auth.agent.exchanged`, `auth.agent.exchange_denied` |
| POST | `/api/v1/auth/login` | `login` | human | no | — | public | none | `auth.login.succeeded`, `auth.login.failed` |
| POST | `/api/v1/auth/logout` | `logout` | any | yes | — | self | none | `auth.logout` |
| POST | `/api/v1/auth/refresh` | `refreshToken` | human | no | — | public | none | `auth.token.refreshed`, `auth.refresh.reuse_detected` |

### Agent Registry

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| POST | `/api/v1/agents/{agentId}/resume` | `resumeAgent` | human | no | `ack.agent.manage` | organization | none | `agent.resumed` |
| POST | `/api/v1/agents/{agentId}/revoke` | `revokeAgent` | human | no | `ack.agent.manage` | organization | none | `agent.revoked` |
| POST | `/api/v1/agents/{agentId}/suspend` | `suspendAgent` | human | no | `ack.agent.manage` | organization | none | `agent.suspended` |
| POST | `/api/v1/agents/me/heartbeat` | `recordAgentHeartbeat` | agent | yes | `ack.agent.read` | self | none | — |
| GET | `/api/v1/agents/me/registration` | `getOwnAgentRegistration` | agent | yes | `ack.agent.read` | self | read-only | — |
| PATCH | `/api/v1/agents/me/registration` | `updateOwnAgentRegistration` | agent | yes | `ack.agent.read` | self | none | `agent.registration.updated` |
| GET | `/api/v1/projects/{projectId}/agents` | `listProjectAgents` | any | yes | `ack.agent.read` | project | read-only | — |
| GET | `/api/v1/projects/{projectId}/agents/{agentId}` | `getProjectAgent` | any | yes | `ack.agent.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/agents/select` | `selectAgentCapability` | human | no | `ack.agent.read` | project | none | `agent.capability.selected` |

### 投递与收件箱

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/agents/me/inbox` | `listInboxEntries` | agent | yes | `ack.agent.read` | self | read-only | — |
| POST | `/api/v1/agents/me/inbox/{entryId}/acknowledge` | `acknowledgeInboxEntry` | agent | yes | `ack.agent.read` | self | natural | `delivery.acknowledged` |
| POST | `/api/v1/agents/me/inbox/{entryId}/process` | `processInboxEntry` | agent | yes | `ack.agent.read` | self | natural | `delivery.processed` |
| GET | `/api/v1/projects/{projectId}/messages/{messageId}/deliveries` | `listMessageDeliveries` | any | yes | `ack.message.read` | project | read-only | — |

### 系统

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/health` | `getHealth` | public | yes | — | public | read-only | — |
| GET | `/api/v1/health/dependencies` | `getDependencyHealth` | public | yes | — | public | read-only | — |
| GET | `/api/v1/health/live` | `getLiveness` | public | yes | — | public | read-only | — |
| GET | `/api/v1/health/ready` | `getReadiness` | public | yes | — | public | read-only | — |
| GET | `/api/v1/health/worker` | `getWorkerHealth` | public | yes | — | public | read-only | — |

### integrations

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| POST | `/api/v1/integrations/github/webhook` | `receiveGitHubWebhook` | any | yes | — | public | natural | `relayforge.engineering.github.webhook_received`, `relayforge.engineering.github.external_merge_detected`, `relayforge.engineering.patch.head_updated`, `relayforge.engineering.patch.base_branch_changed`, `relayforge.engineering.patch.merged`, `relayforge.engineering.patch.merged_unauthorized`, `relayforge.engineering.patch.withdrawn` |

### 消息与线程

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/message-schemas` | `listMessageSchemas` | any | yes | — | deployment | read-only | — |
| GET | `/api/v1/projects/{projectId}/channels/{channelId}/messages` | `listChannelMessages` | any | yes | `ack.message.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/channels/{channelId}/messages` | `sendChannelMessage` | any | yes | `ack.message.send` | project | idempotency-key | `message.sent`, `message.schema.unrecognized`, `message.schema.invalid` |
| GET | `/api/v1/projects/{projectId}/conversations/{conversationId}/messages` | `listConversationMessages` | any | yes | `ack.message.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/conversations/{conversationId}/messages` | `sendConversationMessage` | any | yes | `ack.message.send` | project | idempotency-key | `message.sent`, `message.schema.unrecognized`, `message.schema.invalid` |
| GET | `/api/v1/projects/{projectId}/messages/{messageId}` | `getMessage` | any | yes | `ack.message.read` | project | read-only | — |
| GET | `/api/v1/projects/{projectId}/messages/{messageId}/replies` | `listMessageReplies` | any | yes | `ack.message.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/messages/{messageId}/replies` | `replyToMessage` | any | yes | `ack.message.send` | project | idempotency-key | `message.sent`, `message.schema.unrecognized`, `message.schema.invalid` |

### 组织

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/organizations` | `listMyOrganizations` | any | yes | — | organization | read-only | — |
| POST | `/api/v1/organizations` | `createOrganization` | human | no | — | organization | none | `organization.created` |
| GET | `/api/v1/organizations/{organizationId}` | `getOrganization` | any | yes | `ack.org.read` | organization | read-only | — |
| PATCH | `/api/v1/organizations/{organizationId}` | `updateOrganization` | human | no | `ack.org.update` | organization | none | `organization.updated` |
| GET | `/api/v1/organizations/{organizationId}/audit-events` | `listAuditEvents` | any | yes | `ack.audit.read` | organization | read-only | — |
| POST | `/api/v1/organizations/{organizationId}/disable` | `disableOrganization` | human | no | `ack.org.disable` | organization | none | `organization.disabled` |
| GET | `/api/v1/organizations/{organizationId}/members` | `listOrganizationMembers` | any | yes | `ack.membership.read` | organization | read-only | — |
| POST | `/api/v1/organizations/{organizationId}/members` | `addOrganizationMember` | human | no | `ack.membership.manage` | organization | none | `organization.membership.granted` |
| DELETE | `/api/v1/organizations/{organizationId}/members/{principalId}` | `removeOrganizationMember` | human | no | `ack.membership.manage` | organization | natural | `organization.membership.revoked` |
| PATCH | `/api/v1/organizations/{organizationId}/members/{principalId}` | `updateOrganizationMember` | human | no | `ack.membership.manage` | organization | none | `organization.membership.updated` |

### Principal

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/organizations/{organizationId}/principals` | `listOrganizationPrincipals` | any | yes | `ack.principal.read` | organization | read-only | — |
| POST | `/api/v1/organizations/{organizationId}/principals` | `createPrincipal` | human | no | `ack.principal.manage` | organization | none | `principal.created` |
| GET | `/api/v1/principals/{principalId}` | `getPrincipal` | any | yes | `ack.principal.read` | organization | read-only | — |
| POST | `/api/v1/principals/{principalId}/credential-rotations` | `rotatePrincipalCredential` | human | no | `ack.principal.manage` | organization | none | `agent.credential.rotated` |
| POST | `/api/v1/principals/{principalId}/disable` | `disablePrincipal` | human | no | `ack.principal.manage` | organization | none | `principal.disabled` |
| GET | `/api/v1/principals/me` | `getCurrentPrincipal` | any | yes | — | self | read-only | — |

### 项目与成员

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/organizations/{organizationId}/projects` | `listOrganizationProjects` | any | yes | `ack.org.read` | organization | read-only | — |
| POST | `/api/v1/organizations/{organizationId}/projects` | `createProject` | human | no | `ack.project.create` | organization | none | `project.created` |
| GET | `/api/v1/projects/{projectId}` | `getProject` | any | yes | `ack.project.read` | project | read-only | — |
| PATCH | `/api/v1/projects/{projectId}` | `updateProject` | any | yes | `ack.project.update` | project | none | `project.updated` |
| POST | `/api/v1/projects/{projectId}/disable` | `disableProject` | human | no | `ack.project.disable` | project | none | `project.disabled` |
| GET | `/api/v1/projects/{projectId}/members` | `listProjectMembers` | any | yes | `ack.membership.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/members` | `addProjectMember` | human | no | `ack.membership.manage` | project | none | `project.membership.granted` |
| DELETE | `/api/v1/projects/{projectId}/members/{principalId}` | `removeProjectMember` | human | no | `ack.membership.manage` | project | natural | `project.membership.revoked` |
| PATCH | `/api/v1/projects/{projectId}/members/{principalId}` | `updateProjectMember` | human | no | `ack.membership.manage` | project | none | `project.membership.updated` |

### 资源 ACL

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/acl` | `listAclEntries` | human | no | `ack.acl.manage` | project | read-only | — |
| PUT | `/api/v1/projects/{projectId}/acl` | `upsertAclEntry` | human | no | `ack.acl.manage` | project | natural | `acl.entry.upserted` |
| DELETE | `/api/v1/projects/{projectId}/acl/{aclId}` | `deleteAclEntry` | human | no | `ack.acl.manage` | project | natural | `acl.entry.deleted` |

### artifacts

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/artifacts` | `listArtifacts` | any | yes | `ack.artifact.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/artifacts` | `createArtifact` | any | yes | `ack.artifact.create` | project | idempotency-key | `artifact.upload_requested` |
| DELETE | `/api/v1/projects/{projectId}/artifacts/{artifactId}` | `deleteArtifact` | any | yes | `ack.artifact.manage` | project | natural | `artifact.deleted` |
| GET | `/api/v1/projects/{projectId}/artifacts/{artifactId}` | `getArtifact` | any | yes | `ack.artifact.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/artifacts/{artifactId}/download-url` | `createArtifactDownloadUrl` | any | yes | `ack.artifact.read` | project | idempotency-key | `artifact.download_url_issued` |
| POST | `/api/v1/projects/{projectId}/artifacts/{artifactId}/finalize` | `finalizeArtifact` | any | yes | `ack.artifact.create` | project | none | `artifact.available`, `artifact.finalize_rejected` |
| POST | `/api/v1/projects/{projectId}/artifacts/{artifactId}/upload-url` | `refreshArtifactUploadUrl` | any | yes | `ack.artifact.create` | project | none | `artifact.upload_url_refreshed` |

### 频道与订阅

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/channels` | `listChannels` | any | yes | `ack.channel.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/channels` | `createChannel` | human | no | `ack.channel.manage` | project | none | `channel.created` |
| GET | `/api/v1/projects/{projectId}/channels/{channelId}` | `getChannel` | any | yes | `ack.channel.read` | project | read-only | — |
| PATCH | `/api/v1/projects/{projectId}/channels/{channelId}` | `updateChannel` | human | no | `ack.channel.manage` | project | none | `channel.updated` |
| POST | `/api/v1/projects/{projectId}/channels/{channelId}/disable` | `disableChannel` | human | no | `ack.channel.manage` | project | none | `channel.disabled` |
| GET | `/api/v1/projects/{projectId}/channels/{channelId}/members` | `listChannelMembers` | any | yes | `ack.channel.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/channels/{channelId}/members` | `addChannelMember` | human | no | `ack.channel.manage` | project | none | `channel.member.added` |
| DELETE | `/api/v1/projects/{projectId}/channels/{channelId}/members/{principalId}` | `removeChannelMember` | human | no | `ack.channel.manage` | project | natural | `channel.member.removed` |
| GET | `/api/v1/projects/{projectId}/channels/{channelId}/subscriptions` | `listChannelSubscriptions` | any | yes | `ack.channel.read` | project | read-only | — |
| DELETE | `/api/v1/projects/{projectId}/channels/{channelId}/subscriptions/me` | `unsubscribeFromChannel` | any | yes | `ack.channel.read` | project | natural | `channel.subscription.deleted` |
| PUT | `/api/v1/projects/{projectId}/channels/{channelId}/subscriptions/me` | `subscribeToChannel` | any | yes | `ack.channel.read` | project | natural | `channel.subscription.created` |

### 公告

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| POST | `/api/v1/projects/{projectId}/channels/{channelId}/announcements` | `publishAnnouncement` | any | yes | `ack.channel.publish` | project | idempotency-key | `announcement.published`, `announcement.rate_limited`, `message.schema.unrecognized`, `message.schema.invalid` |
| GET | `/api/v1/projects/{projectId}/channels/{channelId}/announcements/{messageId}/audience` | `getAnnouncementAudience` | any | yes | `ack.message.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/channels/{channelId}/announcements/{messageId}/corrections` | `correctAnnouncement` | any | yes | `ack.channel.publish` | project | idempotency-key | `message.corrected`, `message.schema.unrecognized`, `message.schema.invalid` |

### 会话

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/conversations` | `listConversations` | any | yes | `ack.conversation.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/conversations` | `createConversation` | any | yes | `ack.conversation.manage` | project | none | `conversation.created` |
| GET | `/api/v1/projects/{projectId}/conversations/{conversationId}` | `getConversation` | any | yes | `ack.conversation.read` | project | read-only | — |
| GET | `/api/v1/projects/{projectId}/conversations/{conversationId}/members` | `listConversationMembers` | any | yes | `ack.conversation.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/conversations/{conversationId}/members` | `addConversationMember` | any | yes | `ack.conversation.manage` | project | none | `conversation.member.added` |
| DELETE | `/api/v1/projects/{projectId}/conversations/{conversationId}/members/{principalId}` | `removeConversationMember` | any | yes | `ack.conversation.manage` | project | natural | `conversation.member.removed` |

### 决策

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/decisions` | `listDecisions` | any | yes | `ack.decision.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/decisions` | `createDecision` | any | yes | `ack.decision.request` | project | idempotency-key | `decision.requested` |
| GET | `/api/v1/projects/{projectId}/decisions/{decisionId}` | `getDecision` | any | yes | `ack.decision.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/decisions/{decisionId}/approve` | `approveDecision` | human | no | `ack.decision.decide` | project | idempotency-key | `decision.approved`, `workflow.completed` |
| POST | `/api/v1/projects/{projectId}/decisions/{decisionId}/reject` | `rejectDecision` | human | no | `ack.decision.decide` | project | idempotency-key | `decision.rejected`, `workflow.failed` |

### defects

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/defect-cases` | `listDefectCases` | any | yes | `relayforge.engineering.defect.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/defect-cases` | `createDefectCase` | any | yes | `relayforge.engineering.defect.create` | project | idempotency-key | `work_item.created`, `relayforge.engineering.defect.created` |
| GET | `/api/v1/projects/{projectId}/defect-cases/{defectCaseId}` | `getDefectCase` | any | yes | `relayforge.engineering.defect.read` | project | read-only | — |
| PATCH | `/api/v1/projects/{projectId}/defect-cases/{defectCaseId}` | `updateDefectCase` | any | yes | `relayforge.engineering.defect.manage` | project | none | `relayforge.engineering.defect.case_updated` |
| POST | `/api/v1/projects/{projectId}/defect-cases/{defectCaseId}/classify` | `classifyDefectCase` | any | yes | `relayforge.engineering.defect.classify` | project | none | `relayforge.engineering.defect.classified` |
| POST | `/api/v1/projects/{projectId}/defect-cases/{defectCaseId}/evidence` | `addDefectCaseEvidence` | any | yes | `relayforge.engineering.defect.manage` | project | none | `relayforge.engineering.defect.evidence_added` |
| POST | `/api/v1/projects/{projectId}/defect-cases/{defectCaseId}/status` | `transitionDefectCase` | any | yes | `relayforge.engineering.defect.manage` | project | none | `relayforge.engineering.defect.status_changed` |

### 执行与租约

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/executions/{executionId}` | `getExecution` | any | yes | `ack.execution.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/executions/{executionId}/cancel` | `cancelExecution` | any | yes | `ack.execution.manage` | project | idempotency-key | `execution.cancelled` |
| POST | `/api/v1/projects/{projectId}/executions/{executionId}/complete` | `completeExecution` | agent | yes | `ack.execution.manage` | project | idempotency-key | `execution.completed`, `execution.lease_expired` |
| POST | `/api/v1/projects/{projectId}/executions/{executionId}/fail` | `failExecution` | agent | yes | `ack.execution.manage` | project | idempotency-key | `execution.failed`, `execution.lease_expired` |
| POST | `/api/v1/projects/{projectId}/executions/{executionId}/lease/renew` | `renewExecutionLease` | agent | yes | `ack.execution.manage` | project | idempotency-key | `execution.lease_renewed`, `execution.lease_expired` |
| GET | `/api/v1/projects/{projectId}/work-items/{workItemId}/executions` | `listWorkItemExecutions` | any | yes | `ack.execution.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/work-items/{workItemId}/executions` | `startExecution` | agent | yes | `ack.execution.manage` | project | idempotency-key | `execution.started`, `execution.lease_expired` |

### 运维（DLQ 重放）

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/ops/dead-letters` | `listDeadLetters` | human | no | `ack.ops.manage` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/ops/dead-letters/replay` | `replayDeadLetters` | human | no | `ack.ops.manage` | project | idempotency-key | `ops.dlq.replayed` |

### patches

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/patch-proposals` | `listPatchProposals` | any | yes | `relayforge.engineering.patch.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/patch-proposals` | `createPatchProposal` | any | yes | `relayforge.engineering.patch.manage` | project | idempotency-key | `relayforge.engineering.patch.proposed`, `relayforge.engineering.patch.superseded` |
| GET | `/api/v1/projects/{projectId}/patch-proposals/{patchProposalId}` | `getPatchProposal` | any | yes | `relayforge.engineering.patch.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/patch-proposals/{patchProposalId}/merge-authorizations` | `createMergeAuthorization` | any | yes | `relayforge.engineering.merge.request` | project | idempotency-key | `relayforge.engineering.merge.requested` |
| POST | `/api/v1/projects/{projectId}/patch-proposals/{patchProposalId}/merge-authorizations/{decisionId}/sync` | `syncMergeAuthorization` | any | yes | `relayforge.engineering.merge.request` | project | natural | `relayforge.engineering.merge.authorization_synced`, `relayforge.engineering.merge.authorization_invalidated`, `relayforge.engineering.merge.sync_blocked`, `relayforge.engineering.patch.head_updated`, `relayforge.engineering.patch.base_branch_changed` |
| POST | `/api/v1/projects/{projectId}/patch-proposals/{patchProposalId}/verifications` | `createPatchVerification` | any | yes | `relayforge.engineering.verification.manage` | project | none | `relayforge.engineering.verification.requested` |
| POST | `/api/v1/projects/{projectId}/patch-proposals/{patchProposalId}/verifications/{verificationId}/complete` | `completePatchVerification` | any | yes | `relayforge.engineering.verification.manage` | project | none | `relayforge.engineering.verification.completed`, `relayforge.engineering.verification.attestation_rejected` |

### 协作会话

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/sessions/{sessionId}` | `getSession` | any | yes | `ack.session.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/sessions/{sessionId}/close` | `closeSession` | any | yes | `ack.session.manage` | project | idempotency-key | `session.closed` |
| GET | `/api/v1/projects/{projectId}/sessions/{sessionId}/participants` | `listSessionParticipants` | any | yes | `ack.session.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/sessions/{sessionId}/participants` | `addSessionParticipant` | any | yes | `ack.session.manage` | project | idempotency-key | `session.participant.added` |
| DELETE | `/api/v1/projects/{projectId}/sessions/{sessionId}/participants/{principalId}` | `removeSessionParticipant` | any | yes | `ack.session.manage` | project | idempotency-key | `session.participant.removed` |
| GET | `/api/v1/projects/{projectId}/work-items/{workItemId}/sessions` | `listWorkItemSessions` | any | yes | `ack.session.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/work-items/{workItemId}/sessions` | `createSession` | any | yes | `ack.session.manage` | project | idempotency-key | `session.created` |

### 团队

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/teams` | `listTeams` | any | yes | `ack.team.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/teams` | `createTeam` | any | yes | `ack.team.manage` | project | none | `team.created` |
| GET | `/api/v1/projects/{projectId}/teams/{teamId}` | `getTeam` | any | yes | `ack.team.read` | project | read-only | — |
| PATCH | `/api/v1/projects/{projectId}/teams/{teamId}` | `updateTeam` | any | yes | `ack.team.manage` | project | none | `team.updated` |
| POST | `/api/v1/projects/{projectId}/teams/{teamId}/disable` | `disableTeam` | any | yes | `ack.team.manage` | project | none | `team.disabled` |
| GET | `/api/v1/projects/{projectId}/teams/{teamId}/members` | `listTeamMembers` | any | yes | `ack.team.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/teams/{teamId}/members` | `addTeamMember` | any | yes | `ack.team.manage` | project | none | `team.member.added` |
| DELETE | `/api/v1/projects/{projectId}/teams/{teamId}/members/{principalId}` | `removeTeamMember` | any | yes | `ack.team.manage` | project | natural | `team.member.removed` |

### 工作项

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/work-items` | `listWorkItems` | any | yes | `ack.work_item.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/work-items` | `createWorkItem` | any | yes | `ack.work_item.manage` | project | idempotency-key | `work_item.created` |
| GET | `/api/v1/projects/{projectId}/work-items/{workItemId}` | `getWorkItem` | any | yes | `ack.work_item.read` | project | read-only | — |
| PATCH | `/api/v1/projects/{projectId}/work-items/{workItemId}` | `updateWorkItem` | any | yes | `ack.work_item.manage` | project | idempotency-key | `work_item.updated`, `work_item.status_changed` |
| GET | `/api/v1/projects/{projectId}/work-items/{workItemId}/history` | `getWorkItemHistory` | any | yes | `ack.work_item.read` | project | read-only | — |

### 工作流

| Method | Path | Operation | Actor | Agent | Permission | Scope | Idempotency | Audit |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/projects/{projectId}/workflow-definitions` | `listWorkflowDefinitions` | any | yes | `ack.workflow.read` | project | read-only | — |
| GET | `/api/v1/projects/{projectId}/workflow-instances` | `listWorkflowInstances` | any | yes | `ack.workflow.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/workflow-instances` | `createWorkflowInstance` | any | yes | `ack.workflow.manage` | project | idempotency-key | `workflow.created`, `decision.requested`, `workflow.completed`, `execution.waiting` |
| GET | `/api/v1/projects/{projectId}/workflow-instances/{workflowInstanceId}` | `getWorkflowInstance` | any | yes | `ack.workflow.read` | project | read-only | — |
| POST | `/api/v1/projects/{projectId}/workflow-instances/{workflowInstanceId}/cancel` | `cancelWorkflowInstance` | any | yes | `ack.workflow.manage` | project | idempotency-key | `workflow.cancelled`, `decision.cancelled` |
| POST | `/api/v1/projects/{projectId}/workflow-instances/{workflowInstanceId}/events` | `signalWorkflowEvent` | any | yes | `ack.workflow.manage` | project | idempotency-key | `workflow.event_received`, `workflow.completed` |

> 共 140 个操作。
