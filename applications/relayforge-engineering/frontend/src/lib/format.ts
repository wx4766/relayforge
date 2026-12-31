/** Display helpers shared by the console pages (pure, unit-testable). */

export function shortId(id: string | null | undefined, length = 8): string {
  if (!id) return '—';
  return id.length <= length ? id : id.slice(0, length);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local-time `YYYY-MM-DD HH:mm` (deterministic for a given machine timezone). */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'organization.created': '创建组织',
  'project.created': '创建项目',
  'principal.created': '创建主体',
  'project.membership.granted': '授予项目成员权限',
  'project.member.granted': '授予项目成员权限',
  'delivery.processed': '投递消息',
  'delivery.acknowledged': '确认消息投递',
  'work_item.created': '创建关联工作项',
  'work_item.updated': '更新工作项',
  'work_item.status_changed': '工作项状态变更',
  'relayforge.engineering.defect.created': '创建疑似缺陷',
  'relayforge.engineering.defect.case_updated': '更新缺陷信息',
  'relayforge.engineering.defect.status_changed': '缺陷状态变更',
  'relayforge.engineering.defect.evidence_added': '挂载证据',
  'relayforge.engineering.defect.classified': '记录定性结论',
  'artifact.upload_requested': '申请上传证据',
  'artifact.available': '证据可用',
  'artifact.finalize_rejected': '证据校验未通过',
  'artifact.download_url_issued': '签发证据下载链接',
  'artifact.deleted': '删除证据',
  'message.sent': '发送消息',
  'message.schema.invalid': '消息 Schema 校验失败',
  'message.schema.unrecognized': '未识别消息 Schema',
  'decision.requested': '发起审批请求',
  'decision.approved': '审批通过',
  'decision.rejected': '审批拒绝',
  'decision.expired': '审批过期',
  'decision.cancelled': '审批取消',
  'conversation.created': '创建协作会话',
  'auth.login.succeeded': '登录成功',
  'auth.login.failed': '登录失败',
  'auth.agent.exchanged': 'Agent 凭证交换',
  'auth.agent.exchange_denied': 'Agent 凭证交换被拒绝',
};

export function humanizeAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

export function summarizeMetadata(metadata: unknown): string {
  if (metadata === null || metadata === undefined) return '';
  if (typeof metadata === 'string') return metadata;
  if (typeof metadata !== 'object') return String(metadata);
  const entries = Object.entries(metadata as Record<string, unknown>).filter(
    ([, value]) => value !== null && value !== undefined && value !== '',
  );
  if (entries.length === 0) return '';
  const text = entries
    .map(([key, value]) => {
      const rendered = typeof value === 'object' ? JSON.stringify(value) : String(value);
      return `${key}: ${rendered.length > 60 ? `${rendered.slice(0, 60)}…` : rendered}`;
    })
    .join(' · ');
  return text.length > 180 ? `${text.slice(0, 180)}…` : text;
}

export function summarizePayload(payload: Record<string, unknown> | null | undefined): string {
  if (!payload) return '';
  if (typeof payload.text === 'string') return payload.text;
  if (typeof payload.summary === 'string') return payload.summary;
  if (typeof payload.reason === 'string') return payload.reason;
  if (typeof payload.rationale === 'string') return payload.rationale;
  const text = JSON.stringify(payload);
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}
