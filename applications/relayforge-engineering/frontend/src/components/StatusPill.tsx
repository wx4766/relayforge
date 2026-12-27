import type { DecisionStatus, DefectSeverity, DefectStatus, DefectVerdict } from '../lib/types';
import {
  DECISION_STATUS_LABELS,
  DEFECT_SEVERITY_LABELS,
  DEFECT_STATUS_LABELS,
  DEFECT_VERDICT_LABELS,
  EVIDENCE_STATUS_LABELS,
} from '../lib/transitions';

export function DefectStatusPill({ status }: { status: DefectStatus }) {
  return (
    <span className={`pill pill--defect pill--defect-${status.toLowerCase()}`}>
      {DEFECT_STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function SeverityPill({ severity }: { severity: DefectSeverity | null }) {
  if (!severity) return <span className="muted">—</span>;
  return (
    <span className={`pill pill--severity pill--severity-${severity.toLowerCase()}`}>
      {DEFECT_SEVERITY_LABELS[severity] ?? severity}
    </span>
  );
}

export function VerdictPill({ verdict }: { verdict: DefectVerdict }) {
  return (
    <span className={`pill pill--verdict pill--verdict-${verdict.toLowerCase()}`}>
      {DEFECT_VERDICT_LABELS[verdict] ?? verdict}
    </span>
  );
}

export function DecisionStatusPill({ status }: { status: DecisionStatus }) {
  return (
    <span className={`pill pill--decision pill--decision-${status.toLowerCase()}`}>
      {DECISION_STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function EvidenceStatusPill({ status }: { status: string }) {
  return (
    <span className={`pill pill--evidence pill--evidence-${status.toLowerCase()}`}>
      {EVIDENCE_STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function OutcomePill({ outcome }: { outcome: 'SUCCESS' | 'DENIED' | 'FAILURE' }) {
  const label = outcome === 'SUCCESS' ? '成功' : outcome === 'DENIED' ? '拒绝' : '失败';
  return (
    <span className={`pill pill--outcome pill--outcome-${outcome.toLowerCase()}`}>{label}</span>
  );
}
