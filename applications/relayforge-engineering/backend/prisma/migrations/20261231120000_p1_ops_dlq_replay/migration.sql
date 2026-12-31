-- P1-4 ops: dead-letter queue replay permission (human-only, project admin).
-- Additive seed only; existing role grants are untouched.
INSERT INTO "permissions" ("key", "description") VALUES
    ('ack.ops.manage', 'Inspect and replay dead-lettered outbox events and deliveries (human only)')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
    ('PROJECT_ADMIN', 'ack.ops.manage')
ON CONFLICT ("role_key", "permission_key") DO NOTHING;
