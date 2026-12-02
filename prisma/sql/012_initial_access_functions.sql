-- Dedicated gateways, no table privileges granted to runtime. Requires 011; not SQL007.
BEGIN;
GRANT CREATE ON SCHEMA app_api TO wc_initial_access_owner;
SET LOCAL ROLE wc_initial_access_owner;
CREATE FUNCTION app_api.initial_prepare(uid uuid,sid uuid,cid uuid,eid uuid,email text,phc text,payload text,iv text,tag text,resend boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE code text; c app_private.company%ROWTYPE; s app_private.initial_access_subject%ROWTYPE;
  issued timestamptz(3); last_issued timestamptz(3); emissions integer; present boolean;
BEGIN
  IF NOT app_api._context_ok('initial_prepare',uid,sid,cid) THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
  code:=app_api._platform_precheck(uid,sid);
  IF code<>'OK' THEN RETURN jsonb_build_object('code',code); END IF;
  SELECT * INTO c FROM app_private.company WHERE id=cid FOR UPDATE; present:=FOUND;
  code:=app_api._platform_authorize(uid,sid);
  IF code<>'OK' THEN RETURN jsonb_build_object('code',code); END IF;
  IF NOT present THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  IF c.status<>'PENDING_ACTIVATION' OR c.activated_at IS NOT NULL THEN RETURN jsonb_build_object('code','INITIAL_COMPANY_STATE'); END IF;
  IF email IS NULL OR phc IS NULL OR NOT starts_with(phc,'$argon2id$v=19$') OR eid IS NULL OR resend IS NULL
    OR payload IS NULL OR length(payload)>8192 OR payload COLLATE "C"!~'^(?:[0-9a-f]{2})+$'
    OR iv IS NULL OR iv COLLATE "C"!~'^[0-9a-f]{24}$' OR tag IS NULL OR tag COLLATE "C"!~'^[0-9a-f]{32}$' THEN RAISE EXCEPTION 'format'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('initial-email:'||email,0));
  SELECT * INTO s FROM app_private.initial_access_subject WHERE company_id=cid FOR UPDATE;
  IF FOUND THEN
    IF s.completed_user_id IS NOT NULL OR s.email_normalized<>email OR NOT resend THEN RETURN jsonb_build_object('code','INITIAL_ACCESS_EXISTS'); END IF;
  ELSIF resend THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  IF EXISTS(SELECT 1 FROM app_private.app_user WHERE email_normalized=email)
    OR EXISTS(SELECT 1 FROM app_private.initial_access_subject WHERE email_normalized=email AND company_id<>cid)
    THEN RETURN jsonb_build_object('code','ACCESS_EMAIL_ALREADY_USED'); END IF;
  issued:=clock_timestamp();
  SELECT max(issued_at),count(*) FILTER(WHERE issued_at>issued-interval '1 hour') INTO last_issued,emissions
    FROM app_private.initial_access_emission WHERE company_id=cid;
  IF last_issued>issued-interval '60 seconds' OR emissions>=3 THEN
    RETURN jsonb_build_object('code','RATE_LIMITED','retryAfter',greatest(1,ceil(extract(epoch FROM
      CASE WHEN last_issued>issued-interval '60 seconds' THEN last_issued+interval '60 seconds'-issued
      ELSE (SELECT min(issued_at)+interval '1 hour'-issued FROM app_private.initial_access_emission WHERE company_id=cid AND issued_at>issued-interval '1 hour') END))));
  END IF;
  IF s.company_id IS NULL THEN INSERT INTO app_private.initial_access_subject(company_id,email_normalized) VALUES(cid,email); END IF;
  UPDATE app_private.initial_access_emission SET invalidated_at=issued,password_hash=NULL,change_hash=NULL,change_expires_at=NULL,
    encrypted_payload=NULL,state='CANCELLED',lease_id=NULL,lease_expires_at=NULL
    WHERE company_id=cid AND invalidated_at IS NULL AND completed_at IS NULL;
  INSERT INTO app_private.initial_access_emission(id,company_id,password_hash,issued_at,expires_at,encrypted_payload,nonce,auth_tag,available_at)
    VALUES(eid,cid,phc,issued,issued+interval '24 hours',decode(payload,'hex'),decode(iv,'hex'),decode(tag,'hex'),issued);
  RETURN jsonb_build_object('code','OK','value',jsonb_build_object('accessId',eid,'expiresAt',app_api._utc(issued+interval '24 hours')));
END $$;

CREATE FUNCTION app_api.initial_credential(email text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF NOT app_api._context_ok('initial_credential',NULL,NULL,NULL) THEN RAISE EXCEPTION 'context'; END IF;
  SELECT jsonb_build_object('accessId',e.id,'passwordHash',e.password_hash) INTO v
    FROM app_private.initial_access_subject s JOIN app_private.initial_access_emission e USING(company_id)
    JOIN app_private.company c ON c.id=s.company_id
    WHERE s.email_normalized=email AND s.completed_user_id IS NULL AND e.invalidated_at IS NULL AND e.completed_at IS NULL
    AND e.credential_consumed_at IS NULL AND e.expires_at>clock_timestamp() AND c.status='PENDING_ACTIVATION' AND c.activated_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM app_private.app_user WHERE email_normalized=email);
  RETURN jsonb_build_object('code','OK','value',v);
END $$;

CREATE FUNCTION app_api.initial_consume(email text,eid uuid,expected_phc text,grant_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid uuid; c app_private.company%ROWTYPE; e app_private.initial_access_emission%ROWTYPE; checked timestamptz(3); grant_expires timestamptz(3);
BEGIN
  IF NOT app_api._context_ok('initial_consume',NULL,NULL,NULL) THEN RAISE EXCEPTION 'context'; END IF;
  IF grant_hash IS NULL OR grant_hash COLLATE "C"!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'format'; END IF;
  SELECT company_id INTO cid FROM app_private.initial_access_subject WHERE email_normalized=email;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','INVALID_INITIAL_ACCESS'); END IF;
  SELECT * INTO c FROM app_private.company WHERE id=cid FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('initial-email:'||email,0));
  SELECT * INTO e FROM app_private.initial_access_emission WHERE id=eid AND company_id=cid FOR UPDATE;
  IF NOT FOUND OR e.invalidated_at IS NOT NULL OR e.completed_at IS NOT NULL OR e.credential_consumed_at IS NOT NULL
    OR e.password_hash IS DISTINCT FROM expected_phc OR expected_phc IS NULL OR e.expires_at<=clock_timestamp()
    OR c.status<>'PENDING_ACTIVATION' OR c.activated_at IS NOT NULL
    OR EXISTS(SELECT 1 FROM app_private.app_user WHERE email_normalized=email)
    THEN RETURN jsonb_build_object('code','INVALID_INITIAL_ACCESS'); END IF;
  checked:=clock_timestamp(); grant_expires:=least(e.expires_at,checked+interval '15 minutes');
  IF checked>=grant_expires THEN RETURN jsonb_build_object('code','INVALID_INITIAL_ACCESS'); END IF;
  UPDATE app_private.initial_access_emission SET credential_consumed_at=checked,password_hash=NULL,
    change_hash=decode(grant_hash,'hex'),change_expires_at=grant_expires,encrypted_payload=NULL,state='CANCELLED',lease_id=NULL,lease_expires_at=NULL WHERE id=eid;
  RETURN jsonb_build_object('code','OK','value',jsonb_build_object('expiresAt',app_api._utc(grant_expires)));
END $$;

CREATE FUNCTION app_api.initial_complete(email text,grant_hash text,phc text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid uuid; c app_private.company%ROWTYPE; e app_private.initial_access_emission%ROWTYPE; changed timestamptz(3); uid uuid;
BEGIN
  IF NOT app_api._context_ok('initial_complete',NULL,NULL,NULL) THEN RAISE EXCEPTION 'context'; END IF;
  IF grant_hash IS NULL OR grant_hash COLLATE "C"!~'^[0-9a-f]{64}$' OR phc IS NULL OR NOT starts_with(phc,'$argon2id$v=19$') THEN RAISE EXCEPTION 'format'; END IF;
  SELECT company_id INTO cid FROM app_private.initial_access_subject WHERE email_normalized=email;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','INVALID_INITIAL_ACCESS'); END IF;
  SELECT * INTO c FROM app_private.company WHERE id=cid FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('initial-email:'||email,0));
  SELECT * INTO e FROM app_private.initial_access_emission WHERE company_id=cid AND invalidated_at IS NULL AND completed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR e.change_hash IS DISTINCT FROM decode(grant_hash,'hex') OR e.change_expires_at<=clock_timestamp()
    OR e.change_expires_at IS NULL OR e.expires_at<=clock_timestamp() OR c.status<>'PENDING_ACTIVATION' OR c.activated_at IS NOT NULL
    OR EXISTS(SELECT 1 FROM app_private.app_user WHERE email_normalized=email)
    THEN RETURN jsonb_build_object('code','INVALID_INITIAL_ACCESS'); END IF;
  BEGIN
    changed:=clock_timestamp(); uid:=gen_random_uuid();
    UPDATE app_private.initial_access_subject SET completed_user_id=uid WHERE company_id=cid;
    INSERT INTO app_private.app_user(id,email_normalized,password_hash) VALUES(uid,email,phc);
    INSERT INTO app_private.membership(id,user_id,company_id,role) VALUES(gen_random_uuid(),uid,cid,'COMPANY_ADMIN');
    UPDATE app_private.company SET status='ACTIVE',activated_at=changed,updated_at=changed WHERE id=cid;
    UPDATE app_private.initial_access_emission SET completed_at=changed,change_hash=NULL,change_expires_at=NULL,
      password_hash=NULL,encrypted_payload=NULL,state='CANCELLED',lease_id=NULL,lease_expires_at=NULL WHERE id=e.id;
    IF clock_timestamp()>=e.change_expires_at OR clock_timestamp()>=e.expires_at THEN RAISE EXCEPTION USING ERRCODE='WCI01',MESSAGE='initial access expired'; END IF;
  EXCEPTION WHEN SQLSTATE 'WCI01' THEN RETURN jsonb_build_object('code','INVALID_INITIAL_ACCESS');
  END;
  RETURN jsonb_build_object('code','OK');
END $$;
REVOKE ALL ON FUNCTION app_api.initial_prepare(uuid,uuid,uuid,uuid,text,text,text,text,text,boolean),
  app_api.initial_credential(text),app_api.initial_consume(text,uuid,text,text),app_api.initial_complete(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_api.initial_prepare(uuid,uuid,uuid,uuid,text,text,text,text,text,boolean) TO wc_platform;
GRANT EXECUTE ON FUNCTION app_api.initial_credential(text),app_api.initial_consume(text,uuid,text,text),app_api.initial_complete(text,text,text) TO wc_identity;
RESET ROLE;
REVOKE CREATE ON SCHEMA app_api FROM wc_initial_access_owner;
COMMIT;
