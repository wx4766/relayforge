#!/usr/bin/env python3
"""Pilot-D Triage Agent — Python 3.11 stdlib runtime.

Outbound-only Agent Connector: authenticates with its own Agent credential,
polls the durable inbox, acknowledges/processes each entry, triages synthetic
defect directives from a human reporter, uploads evidence artifacts through
the presigned S3 flow, and hands work off to the development Agent.

Runtime identity: `python-stdlib` (heterogeneous Agent #1 of 3).
"""
import base64
import hashlib
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

BASE_URL = os.environ.get("PILOT_BASE_URL", "https://127.0.0.1:5443/api/v1").rstrip("/")
CA_FILE = os.environ.get("PILOT_CA_FILE", "deploy/certs/fullchain.pem")
CREDENTIAL_ID = os.environ["PILOT_CREDENTIAL_ID"]
AGENT_SECRET = os.environ["PILOT_AGENT_SECRET"]
POLL_INTERVAL = float(os.environ.get("PILOT_POLL_INTERVAL_MS", "250")) / 1000.0

SSL_CONTEXT = ssl.create_default_context(cafile=CA_FILE)
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="
)


def log(message, **fields):
    record = {"at": datetime.now(timezone.utc).isoformat(), "agent": "pilot-test-agent", "message": message}
    record.update(fields)
    print(json.dumps(record, ensure_ascii=False), flush=True)


class ApiFailure(RuntimeError):
    def __init__(self, method, path, status, body):
        super().__init__(f"{method} {path} -> HTTP {status}: {body}")
        self.status = status
        self.body = body


def api(method, path, body=None, token=None, idempotency_key=None, expect=None):
    url = f"{BASE_URL}{path}"
    data = None
    headers = {"accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["content-type"] = "application/json"
    if token:
        headers["authorization"] = f"Bearer {token}"
    if idempotency_key:
        headers["idempotency-key"] = idempotency_key
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, context=SSL_CONTEXT, timeout=30) as response:
            status = response.status
            raw = response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        status = error.code
        raw = error.read().decode("utf-8", "replace")
        if expect and status in expect:
            return json.loads(raw) if raw else None
        raise ApiFailure(method, path, status, raw[:1000]) from None
    if expect and status not in expect:
        raise ApiFailure(method, path, status, raw[:1000])
    if not raw:
        return None
    return json.loads(raw)


def put_bytes(url, data, headers):
    request = urllib.request.Request(url, data=data, headers=headers, method="PUT")
    with urllib.request.urlopen(request, timeout=30) as response:
        if response.status not in (200, 201, 204):
            raise RuntimeError(f"presigned PUT failed with HTTP {response.status}")


class TriageAgent:
    def __init__(self):
        self.token = None
        self.expires_at = 0.0
        self.seen = set()

    def authenticate(self):
        payload = api(
            "POST",
            "/agent/auth",
            {"credentialId": CREDENTIAL_ID, "secret": AGENT_SECRET},
            expect=[200, 201],
        )
        self.token = payload["accessToken"]
        self.expires_at = time.time() + 300
        log("authenticated", principalId=payload["principal"]["id"])

    def ensure_token(self):
        if not self.token or time.time() >= self.expires_at:
            self.authenticate()

    def heartbeat(self):
        self.ensure_token()
        try:
            api("POST", "/agents/me/heartbeat", {}, token=self.token, expect=[200])
        except ApiFailure as error:
            if error.status == 401:
                self.authenticate()
                api("POST", "/agents/me/heartbeat", {}, token=self.token, expect=[200])
            else:
                raise

    def upload_artifact(self, project_id, name, artifact_type, content_type, data, idempotency_key):
        ticket = api(
            "POST",
            f"/projects/{project_id}/artifacts",
            {
                "name": name,
                "artifactType": artifact_type,
                "contentType": content_type,
                "sizeBytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            },
            token=self.token,
            idempotency_key=idempotency_key,
            expect=[201],
        )
        upload = ticket["upload"]
        headers = dict(upload.get("headers") or {})
        headers["content-type"] = content_type
        put_bytes(upload["url"], data, headers)
        return api(
            "POST",
            f"/projects/{project_id}/artifacts/{ticket['artifact']['id']}/finalize",
            token=self.token,
            expect=[200],
        )

    def handle_case_directive(self, entry, message, directive):
        project_id = message["projectId"]
        conversation_id = message["conversationId"]
        case_key = directive["case"]
        mode = directive["mode"]
        bug = directive["bug"]
        title = directive["title"]
        severity = directive["severity"]
        need_evidence = directive.get("need_evidence") == "1"

        log("triaging directive", case=case_key, mode=mode, bug=bug)
        created = api(
            "POST",
            f"/projects/{project_id}/defect-cases",
            {
                "title": title,
                "description": (
                    f"[PILOT {case_key}] Synthetic defect discovered by pilot-test-agent "
                    f"(mode={mode}, bug={bug}). Reproduce using the attached log and screenshot; "
                    f"triage evidence is attached before handoff."
                ),
                "severity": severity,
            },
            token=self.token,
            idempotency_key=f"pilot-case-{case_key}",
            expect=[200, 201],
        )
        case_id = created["id"]
        work_item_id = created.get("workItemId")
        api(
            "POST",
            f"/projects/{project_id}/defect-cases/{case_id}/status",
            {"status": "EVIDENCE_COLLECTION", "note": "triage agent started evidence collection"},
            token=self.token,
            expect=[200],
        )

        stamp = datetime.now(timezone.utc).isoformat()
        log_bytes = (
            "\n".join(
                [
                    f"RelayForge pilot synthetic evidence log",
                    f"case={case_key} bug={bug} mode={mode}",
                    f"capturedAt={stamp}",
                    "ERROR request failed while executing checkout flow",
                    f"fixtureTrace: {bug}",
                    "note: synthetic data generated by pilot-test-agent; no production data",
                ]
            )
            + "\n"
        ).encode("utf-8")
        log_artifact = self.upload_artifact(
            project_id,
            f"pilot-{case_key}-application.log",
            "relayforge.engineering.log",
            "text/plain",
            log_bytes,
            f"pilot-{case_key}-log",
        )
        png_bytes = TINY_PNG + f"pilot-{case_key}".encode("utf-8")
        screenshot_artifact = self.upload_artifact(
            project_id,
            f"pilot-{case_key}-screenshot.png",
            "relayforge.engineering.screenshot",
            "image/png",
            png_bytes,
            f"pilot-{case_key}-screenshot",
        )
        api(
            "POST",
            f"/projects/{project_id}/defect-cases/{case_id}/evidence",
            {
                "artifactIds": [log_artifact["id"], screenshot_artifact["id"]],
                "note": f"triage evidence for {case_key}: application log + screenshot",
            },
            token=self.token,
            expect=[200, 201],
        )
        api(
            "POST",
            f"/projects/{project_id}/defect-cases/{case_id}/status",
            {"status": "INVESTIGATING", "note": "evidence attached; handed off for analysis"},
            token=self.token,
            expect=[200],
        )

        # Structured reply on the reporter's directive thread.
        api(
            "POST",
            f"/projects/{project_id}/messages/{message['id']}/replies",
            {
                "intent": "NOTIFY",
                "schema": "relayforge.engineering.defect.suspected",
                "schemaVersion": "1.0",
                "payload": {"title": title, "description": created.get("description") or title, "severity": severity},
                "artifactRefs": [log_artifact["id"], screenshot_artifact["id"]],
                "correlationId": case_id,
            },
            token=self.token,
            idempotency_key=f"pilot-{case_key}-suspected-reply",
            expect=[201],
        )
        api(
            "POST",
            f"/projects/{project_id}/conversations/{conversation_id}/messages",
            {
                "intent": "NOTIFY",
                "schema": "relayforge.engineering.defect.evidence.submitted",
                "schemaVersion": "1.0",
                "payload": {
                    "defectCaseId": case_id,
                    "summary": f"Initial triage evidence uploaded ({case_key}): log + screenshot",
                },
                "artifactRefs": [log_artifact["id"], screenshot_artifact["id"]],
                "correlationId": case_id,
            },
            token=self.token,
            idempotency_key=f"pilot-{case_key}-evidence-submitted",
            expect=[201],
        )
        api(
            "POST",
            f"/projects/{project_id}/conversations/{conversation_id}/messages",
            {
                "intent": "HANDOFF",
                "payload": {
                    "text": (
                        f"HANDOFF case={case_key} defect={case_id} work_item={work_item_id} "
                        f"bug={bug} mode={mode} need-evidence={1 if need_evidence else 0}"
                    )
                },
                "correlationId": case_id,
                "causationId": message["id"],
            },
            token=self.token,
            idempotency_key=f"pilot-{case_key}-handoff",
            expect=[201],
        )
        log("handoff sent", case=case_key, defectCaseId=case_id, workItemId=work_item_id)

    def handle_evidence_request(self, entry, message):
        payload = message.get("payload") or {}
        project_id = message["projectId"]
        conversation_id = message["conversationId"]
        defect_case_id = payload.get("defectCaseId")
        if not defect_case_id:
            return
        requested = payload.get("requestedEvidence") or ["additional evidence"]
        case_detail = api(
            "GET", f"/projects/{project_id}/defect-cases/{defect_case_id}", token=self.token, expect=[200]
        )
        case_key = (case_detail.get("title") or "case").replace(" ", "-")[:40]
        content = (
            "\n".join(
                [
                    "RelayForge pilot requested evidence (synthetic)",
                    f"defectCaseId={defect_case_id}",
                    f"requestedEvidence={', '.join(str(x) for x in requested)}",
                    f"reason={payload.get('reason', '')}",
                    f"generatedAt={datetime.now(timezone.utc).isoformat()}",
                    "trace: checkout request reached handler; invalid cart state observed before order lookup",
                ]
            )
            + "\n"
        ).encode("utf-8")
        artifact = self.upload_artifact(
            project_id,
            f"requested-evidence-{str(defect_case_id)[:8]}.log",
            "relayforge.engineering.log",
            "text/plain",
            content,
            f"requested-evidence-{entry['id']}",
        )
        api(
            "POST",
            f"/projects/{project_id}/defect-cases/{defect_case_id}/evidence",
            {
                "artifactIds": [artifact["id"]],
                "note": f"requested evidence: {', '.join(str(x) for x in requested)}",
            },
            token=self.token,
            expect=[200, 201],
        )
        status = case_detail.get("status")
        if status == "NEED_MORE_EVIDENCE":
            api(
                "POST",
                f"/projects/{project_id}/defect-cases/{defect_case_id}/status",
                {"status": "EVIDENCE_COLLECTION", "note": "requested evidence received"},
                token=self.token,
                expect=[200],
            )
            api(
                "POST",
                f"/projects/{project_id}/defect-cases/{defect_case_id}/status",
                {"status": "INVESTIGATING", "note": "supplementary evidence attached; resumed analysis"},
                token=self.token,
                expect=[200],
            )
        api(
            "POST",
            f"/projects/{project_id}/messages/{message['id']}/replies",
            {
                "intent": "RESPONSE",
                "schema": "relayforge.engineering.defect.evidence.submitted",
                "schemaVersion": "1.0",
                "payload": {
                    "defectCaseId": defect_case_id,
                    "summary": f"Uploaded requested evidence: {', '.join(str(x) for x in requested)}",
                },
                "artifactRefs": [artifact["id"]],
                "correlationId": defect_case_id,
            },
            token=self.token,
            idempotency_key=f"requested-evidence-reply-{entry['id']}",
            expect=[201],
        )
        log("evidence request answered", defectCaseId=defect_case_id, artifactId=artifact["id"], caseKey=case_key)

    def handle_entry(self, entry):
        message = entry.get("message") or {}
        schema = message.get("schema")
        intent = message.get("intent")
        payload = message.get("payload") or {}
        if schema == "relayforge.engineering.defect.evidence.request":
            self.handle_evidence_request(entry, message)
            return
        text = payload.get("text") if isinstance(payload, dict) else None
        if intent == "REQUEST" and isinstance(text, str) and text.startswith("PILOT-CASE "):
            match = re.match(
                r'PILOT-CASE\s+(\S+)\s+mode=([A-Z_\-]+)\s+bug=([a-z0-9\-]+)\s+title="([^"]+)"\s+severity=([A-Z]+)(?:\s+need_evidence=(\d))?',
                text,
            )
            if not match:
                log("unparseable directive", text=text)
                return
            directive = {
                "case": match.group(1),
                "mode": match.group(2),
                "bug": match.group(3),
                "title": match.group(4),
                "severity": match.group(5),
                "need_evidence": match.group(6),
            }
            self.handle_case_directive(entry, message, directive)
            return
        # Announcements, acknowledgements and other traffic: no triage action.

    def run(self):
        self.authenticate()
        try:
            api(
                "PATCH",
                "/agents/me/registration",
                {
                    "heartbeatIntervalSeconds": 5,
                    "capabilities": [
                        {"key": "defect-triage", "description": "Creates DefectCases and gathers evidence"},
                        {"key": "evidence-collection", "description": "Answers evidence.request messages"},
                    ],
                },
                token=self.token,
                expect=[200],
            )
        except ApiFailure as error:
            log("registration update skipped", error=str(error)[:200])
        log("polling", baseUrl=BASE_URL, intervalMs=int(POLL_INTERVAL * 1000))
        while True:
            try:
                self.heartbeat()
                page = api(
                    "GET",
                    "/agents/me/inbox?status=PENDING&limit=50",
                    token=self.token,
                    expect=[200],
                )
                for entry in page.get("items") or []:
                    try:
                        api("POST", f"/agents/me/inbox/{entry['id']}/acknowledge", token=self.token, expect=[200])
                        self.handle_entry(entry)
                        api("POST", f"/agents/me/inbox/{entry['id']}/process", token=self.token, expect=[200])
                    except ApiFailure as error:
                        log("entry handling failed", entryId=entry["id"], error=str(error)[:500])
                    except Exception as error:  # noqa: BLE001 - keep the connector alive
                        log("entry handling crashed", entryId=entry["id"], error=repr(error))
            except ApiFailure as error:
                if error.status == 401:
                    self.authenticate()
                else:
                    log("poll failed", error=str(error)[:300])
            except Exception as error:  # noqa: BLE001
                log("poll crashed", error=repr(error))
            time.sleep(POLL_INTERVAL)


if __name__ == "__main__":
    try:
        TriageAgent().run()
    except KeyboardInterrupt:
        sys.exit(0)
