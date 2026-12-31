import type { DefectSeverity, DefectStatus, DefectVerdict } from './types';

/**
 * Console-side mirrors of the Engineering Pack domain constants
 * (`@relayforge/engineering-domain`). The server stays the source of truth:
 * these only drive labels, suggested transitions and message payload shapes.
 */

export const DEFECT_STATUS_LABELS: Record<DefectStatus, string> = {
  SUSPECTED: '疑似问题',
  EVIDENCE_COLLECTION: '收集证据',
  INVESTIGATING: '调查中',
  NEED_MORE_EVIDENCE: '待补充证据',
  CONFIRMED: '已确认缺陷',
  NOT_A_DEFECT: '非缺陷',
  DUPLICATE: '重复问题',
};

export const DEFECT_STATUS_ORDER: DefectStatus[] = [
  'SUSPECTED',
  'EVIDENCE_COLLECTION',
  'INVESTIGATING',
  'NEED_MORE_EVIDENCE',
  'CONFIRMED',
  'NOT_A_DEFECT',
  'DUPLICATE',
];

export const DEFECT_SEVERITIES: DefectSeverity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export const DEFECT_SEVERITY_LABELS: Record<DefectSeverity, string> = {
  LOW: '低',
  MEDIUM: '中',
  HIGH: '高',
  CRITICAL: '严重',
};

export const DEFECT_VERDICTS: DefectVerdict[] = [
  'CONFIRMED',
  'NOT_A_DEFECT',
  'DUPLICATE',
  'NEED_MORE_EVIDENCE',
];

export const DEFECT_VERDICT_LABELS: Record<DefectVerdict, string> = {
  CONFIRMED: '确认缺陷',
  NOT_A_DEFECT: '不是缺陷',
  DUPLICATE: '重复问题',
  NEED_MORE_EVIDENCE: '需要更多证据',
};

/** Mirrors `DEFECT_STATUS_TRANSITIONS` for the plain status endpoint. */
export const DEFECT_NEXT_STATUSES: Record<DefectStatus, DefectStatus[]> = {
  SUSPECTED: ['EVIDENCE_COLLECTION'],
  EVIDENCE_COLLECTION: ['INVESTIGATING'],
  INVESTIGATING: ['NEED_MORE_EVIDENCE'],
  NEED_MORE_EVIDENCE: ['EVIDENCE_COLLECTION', 'INVESTIGATING'],
  CONFIRMED: [],
  NOT_A_DEFECT: [],
  DUPLICATE: [],
};

export const DEFECT_CLASSIFIABLE_STATUSES: DefectStatus[] = ['INVESTIGATING', 'NEED_MORE_EVIDENCE'];

export function nextDefectStatuses(status: DefectStatus): DefectStatus[] {
  return DEFECT_NEXT_STATUSES[status] ?? [];
}

export function canClassifyDefect(status: DefectStatus): boolean {
  return DEFECT_CLASSIFIABLE_STATUSES.includes(status);
}

export function isTerminalDefectStatus(status: DefectStatus): boolean {
  return nextDefectStatuses(status).length === 0 && !canClassifyDefect(status);
}

export const DEFECT_SCHEMA_NAMES = {
  SUSPECTED: 'relayforge.engineering.defect.suspected',
  EVIDENCE_REQUEST: 'relayforge.engineering.defect.evidence.request',
  EVIDENCE_SUBMITTED: 'relayforge.engineering.defect.evidence.submitted',
  CHALLENGE: 'relayforge.engineering.defect.challenge',
  CLARIFICATION: 'relayforge.engineering.defect.clarification',
  VERDICT_PROPOSED: 'relayforge.engineering.defect.verdict.proposed',
} as const;

export const DEFECT_SCHEMA_LABELS: Record<string, string> = {
  [DEFECT_SCHEMA_NAMES.SUSPECTED]: '疑似缺陷通告',
  [DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST]: '证据请求',
  [DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED]: '证据提交',
  [DEFECT_SCHEMA_NAMES.CHALLENGE]: '质疑',
  [DEFECT_SCHEMA_NAMES.CLARIFICATION]: '澄清',
  [DEFECT_SCHEMA_NAMES.VERDICT_PROPOSED]: '结论提议',
};

export const REQUESTABLE_EVIDENCE: { key: string; label: string }[] = [
  { key: 'application_log', label: '应用日志' },
  { key: 'environment_info', label: '环境信息' },
  { key: 'reproduction_steps', label: '复现步骤' },
  { key: 'screenshot', label: '截图/录屏' },
  { key: 'release_build_stack_trace', label: '发布包堆栈' },
];

export const EVIDENCE_STATUS_LABELS: Record<string, string> = {
  PENDING_UPLOAD: '待上传',
  AVAILABLE: '可用',
  REJECTED: '已拒绝',
  DELETED: '已删除',
};

export const DECISION_STATUS_LABELS: Record<string, string> = {
  PENDING: '待决',
  APPROVED: '已通过',
  REJECTED: '已拒绝',
  EXPIRED: '已过期',
  CANCELLED: '已取消',
};

export const DECISION_TYPE_DEFAULTS = {
  MERGE_AUTHORIZATION: 'relayforge.engineering.merge-authorization',
} as const;
