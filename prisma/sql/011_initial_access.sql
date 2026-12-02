-- DERCAS22: incremental, reviewable. Never apply to DEV without backup/rehearsal.
-- No dependency on retired SQL007. Existing identities and passwords are unchanged.
BEGIN;
CREATE ROLE wc_initial_access_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER DEFAULT PRIVILEGES FOR ROLE wc_initial_access_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
GRANT USAGE ON SCHEMA app_private,app_api TO wc_initial_access_owner;
GRANT CREATE ON SCHEMA app_api TO wc_initial_access_owner;
SET LOCAL ROLE wc_data_owner;
-- Fail closed on incompatible historical data; do not remove or reassign it.
CREATE UNIQUE INDEX membership_single_company_key ON app_private.membership(user_id);
CREATE TABLE app_private.initial_access_subject (
  company_id uuid PRIMARY KEY REFERENCES app_private.company(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  email_normalized varchar(254) NOT NULL UNIQUE,
  completed_user_id uuid UNIQUE REFERENCES app_private.app_user(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CHECK (email_normalized COLLATE "C" ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+$')
);
CREATE TABLE app_private.initial_access_emission (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES app_private.initial_access_subject(company_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  password_hash text,
  issued_at timestamptz(3) NOT NULL,
  expires_at timestamptz(3) NOT NULL,
  credential_consumed_at timestamptz(3),
  change_hash bytea,
  change_expires_at timestamptz(3),
  invalidated_at timestamptz(3),
  completed_at timestamptz(3),
  encrypted_payload bytea,
  nonce bytea NOT NULL UNIQUE CHECK (octet_length(nonce)=12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag)=16),
  state app_private.outbox_state NOT NULL DEFAULT 'PENDING',
  delivery_attempts integer NOT NULL DEFAULT 0 CHECK (delivery_attempts BETWEEN 0 AND 8),
  available_at timestamptz(3) NOT NULL,
  lease_id uuid,
  lease_expires_at timestamptz(3),
  CHECK (isfinite(issued_at) AND expires_at=issued_at+interval '24 hours'),
  CHECK (password_hash IS NULL OR starts_with(password_hash,'$argon2id$v=19$')),
  CHECK (change_hash IS NULL OR octet_length(change_hash)=32),
  CHECK ((change_hash IS NULL)=(change_expires_at IS NULL)),
  CHECK (change_hash IS NULL OR (credential_consumed_at IS NOT NULL AND isfinite(change_expires_at)
    AND change_expires_at<=expires_at AND change_expires_at<=credential_consumed_at+interval '15 minutes')),
  CHECK ((lease_id IS NULL)=(lease_expires_at IS NULL)),
  CHECK (state<>'PROCESSING' OR lease_id IS NOT NULL),
  CHECK (encrypted_payload IS NULL OR octet_length(encrypted_payload) BETWEEN 1 AND 4096),
  CHECK (encrypted_payload IS NOT NULL OR state IN ('SMTP_ACCEPTED','CANCELLED','EXPIRED','FAILED'))
);
CREATE UNIQUE INDEX initial_access_current_key ON app_private.initial_access_emission(company_id)
  WHERE invalidated_at IS NULL AND completed_at IS NULL;
CREATE INDEX initial_access_quota_idx ON app_private.initial_access_emission(company_id,issued_at,id);
CREATE INDEX initial_access_delivery_idx ON app_private.initial_access_emission(state,available_at,id);
ALTER TABLE app_private.initial_access_subject ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.initial_access_subject FORCE ROW LEVEL SECURITY;
ALTER TABLE app_private.initial_access_emission ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.initial_access_emission FORCE ROW LEVEL SECURITY;
CREATE POLICY initial_subject_internal ON app_private.initial_access_subject TO wc_initial_access_owner USING (true) WITH CHECK (true);
CREATE POLICY initial_emission_internal ON app_private.initial_access_emission TO wc_initial_access_owner USING (true) WITH CHECK (true);
REVOKE ALL ON app_private.initial_access_subject,app_private.initial_access_emission FROM PUBLIC,wc_identity,wc_tenant,wc_platform,wc_delivery;
GRANT SELECT,INSERT,UPDATE ON app_private.initial_access_subject,app_private.initial_access_emission TO wc_initial_access_owner;
RESET ROLE;
GRANT SELECT ON app_private.company,app_private.app_user,app_private.membership TO wc_initial_access_owner;
GRANT UPDATE (status,activated_at,updated_at) ON app_private.company TO wc_initial_access_owner;
GRANT INSERT ON app_private.app_user,app_private.membership TO wc_initial_access_owner;
GRANT SELECT (id,user_id,absolute_expires_at,revoked_at) ON app_private.app_session TO wc_initial_access_owner;
GRANT UPDATE (id) ON app_private.app_session TO wc_initial_access_owner;
GRANT SELECT (user_id),UPDATE (user_id) ON app_private.platform_admin TO wc_initial_access_owner;
CREATE POLICY initial_company_read ON app_private.company FOR SELECT TO wc_initial_access_owner USING (true);
CREATE POLICY initial_company_activate ON app_private.company FOR UPDATE TO wc_initial_access_owner USING (true) WITH CHECK (true);
CREATE POLICY initial_user_read ON app_private.app_user FOR SELECT TO wc_initial_access_owner USING (true);
CREATE POLICY initial_user_create ON app_private.app_user FOR INSERT TO wc_initial_access_owner WITH CHECK (true);
CREATE POLICY initial_membership_read ON app_private.membership FOR SELECT TO wc_initial_access_owner USING (true);
CREATE POLICY initial_membership_create ON app_private.membership FOR INSERT TO wc_initial_access_owner WITH CHECK (true);
CREATE POLICY initial_session_read ON app_private.app_session FOR SELECT TO wc_initial_access_owner USING (true);
CREATE POLICY initial_session_lock ON app_private.app_session FOR UPDATE TO wc_initial_access_owner USING (true) WITH CHECK (false);
CREATE POLICY initial_admin_read ON app_private.platform_admin FOR SELECT TO wc_initial_access_owner USING (true);
CREATE POLICY initial_admin_lock ON app_private.platform_admin FOR UPDATE TO wc_initial_access_owner USING (true) WITH CHECK (false);
GRANT EXECUTE ON FUNCTION app_api._context_ok(text,uuid,uuid,uuid),app_api._utc(timestamptz),
  app_api._platform_precheck(uuid,uuid),app_api._platform_authorize(uuid,uuid) TO wc_initial_access_owner;
SET LOCAL ROLE wc_initial_access_owner;
-- Shared serialization with prepare/complete prevents an unrelated account claiming a reservation.
CREATE FUNCTION app_api._initial_email_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('initial-email:'||NEW.email_normalized,0));
  IF EXISTS(SELECT 1 FROM app_private.initial_access_subject s WHERE s.email_normalized=NEW.email_normalized
    AND s.completed_user_id IS DISTINCT FROM NEW.id) THEN RAISE EXCEPTION 'reserved email' USING ERRCODE='23505'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_api._initial_email_guard() FROM PUBLIC;
RESET ROLE;
CREATE TRIGGER initial_email_guard BEFORE INSERT OR UPDATE OF email_normalized ON app_private.app_user
  FOR EACH ROW EXECUTE FUNCTION app_api._initial_email_guard();
REVOKE CREATE ON SCHEMA app_api FROM wc_initial_access_owner;
COMMIT;
