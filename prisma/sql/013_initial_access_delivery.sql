-- Dedicated initial-access outbox. Reference-only queue, no recovery/invitation reuse.
BEGIN;
GRANT CREATE ON SCHEMA app_api TO wc_initial_access_owner;
SET LOCAL ROLE wc_initial_access_owner;
CREATE FUNCTION app_api.initial_recipient(uid uuid,sid uuid,cid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE code text; email text; present boolean;
BEGIN
 IF NOT app_api._context_ok('initial_recipient',uid,sid,cid) THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
 code:=app_api._platform_precheck(uid,sid);
 IF code<>'OK' THEN RETURN jsonb_build_object('code',code); END IF;
 PERFORM id FROM app_private.company WHERE id=cid FOR SHARE; present:=FOUND;
 code:=app_api._platform_authorize(uid,sid);
 IF code<>'OK' THEN RETURN jsonb_build_object('code',code); END IF;
 IF NOT present THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
 SELECT email_normalized INTO email FROM app_private.initial_access_subject WHERE company_id=cid;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
 RETURN jsonb_build_object('code','OK','value',email);
END $$;
CREATE FUNCTION app_api.initial_pending() RETURNS SETOF uuid
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT id FROM app_private.initial_access_emission
 WHERE app_api._context_ok('initial_pending',NULL,NULL,NULL) AND
   (((encrypted_payload IS NOT NULL OR password_hash IS NOT NULL OR change_hash IS NOT NULL) AND expires_at<=clock_timestamp())
     OR (state IN ('PENDING','RETRY_PENDING') AND available_at<=clock_timestamp())
     OR (state='PROCESSING' AND lease_expires_at<=clock_timestamp()))
 ORDER BY available_at,id LIMIT 20
$$;
CREATE FUNCTION app_api.initial_claim(eid uuid,lid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid uuid; c app_private.company%ROWTYPE; e app_private.initial_access_emission%ROWTYPE;
BEGIN
 IF NOT app_api._context_ok('initial_claim',NULL,NULL,NULL) THEN RAISE EXCEPTION 'context'; END IF;
 IF lid IS NULL THEN RAISE EXCEPTION 'lease'; END IF;
 SELECT company_id INTO cid FROM app_private.initial_access_emission WHERE id=eid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO c FROM app_private.company WHERE id=cid FOR SHARE;
 SELECT * INTO e FROM app_private.initial_access_emission WHERE id=eid FOR UPDATE;
 IF e.expires_at<=clock_timestamp() THEN
   UPDATE app_private.initial_access_emission SET state='EXPIRED',encrypted_payload=NULL,password_hash=NULL,change_hash=NULL,change_expires_at=NULL,
     lease_id=NULL,lease_expires_at=NULL WHERE id=eid;
   RETURN NULL;
 END IF;
 IF e.invalidated_at IS NOT NULL OR e.completed_at IS NOT NULL OR e.credential_consumed_at IS NOT NULL
   OR c.status<>'PENDING_ACTIVATION' OR c.activated_at IS NOT NULL THEN
   UPDATE app_private.initial_access_emission SET state='CANCELLED',encrypted_payload=NULL,lease_id=NULL,lease_expires_at=NULL WHERE id=eid;
   RETURN NULL;
 END IF;
 IF e.delivery_attempts>=8 THEN
   UPDATE app_private.initial_access_emission SET state='FAILED',encrypted_payload=NULL,lease_id=NULL,lease_expires_at=NULL WHERE id=eid AND state='PROCESSING';
   RETURN NULL;
 END IF;
 IF e.encrypted_payload IS NULL OR NOT ((e.state IN ('PENDING','RETRY_PENDING') AND e.available_at<=clock_timestamp())
   OR (e.state='PROCESSING' AND e.lease_expires_at<=clock_timestamp())) THEN RETURN NULL; END IF;
 UPDATE app_private.initial_access_emission SET state='PROCESSING',delivery_attempts=delivery_attempts+1,
   lease_id=lid,lease_expires_at=clock_timestamp()+interval '2 minutes' WHERE id=eid;
 RETURN jsonb_build_object('payload',encode(e.encrypted_payload,'hex'),'nonce',encode(e.nonce,'hex'),'tag',encode(e.auth_tag,'hex'));
END $$;
CREATE FUNCTION app_api.initial_finish(eid uuid,lid uuid,accepted boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid uuid; c app_private.company%ROWTYPE;
BEGIN
 IF NOT app_api._context_ok('initial_finish',NULL,NULL,NULL) THEN RAISE EXCEPTION 'context'; END IF;
 IF accepted IS NULL THEN RAISE EXCEPTION 'result'; END IF;
 SELECT company_id INTO cid FROM app_private.initial_access_emission WHERE id=eid;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO c FROM app_private.company WHERE id=cid FOR SHARE;
 UPDATE app_private.initial_access_emission SET
   state=CASE WHEN expires_at<=clock_timestamp() THEN 'EXPIRED'::app_private.outbox_state
     WHEN c.status<>'PENDING_ACTIVATION' OR c.activated_at IS NOT NULL THEN 'CANCELLED'::app_private.outbox_state
     WHEN accepted THEN 'SMTP_ACCEPTED'::app_private.outbox_state
     WHEN delivery_attempts>=8 THEN 'FAILED'::app_private.outbox_state ELSE 'RETRY_PENDING'::app_private.outbox_state END,
   encrypted_payload=CASE WHEN accepted OR expires_at<=clock_timestamp() OR delivery_attempts>=8
     OR c.status<>'PENDING_ACTIVATION' OR c.activated_at IS NOT NULL THEN NULL ELSE encrypted_payload END,
   available_at=clock_timestamp()+(10*power(2,delivery_attempts-1)*(0.5+random()))*interval '1 second',
   lease_id=NULL,lease_expires_at=NULL
 WHERE id=eid AND lease_id=lid AND state='PROCESSING' AND lease_expires_at>clock_timestamp()
   AND invalidated_at IS NULL AND completed_at IS NULL AND credential_consumed_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION app_api.initial_pending(),app_api.initial_claim(uuid,uuid),app_api.initial_finish(uuid,uuid,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_api.initial_recipient(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_api.initial_recipient(uuid,uuid,uuid) TO wc_platform;
GRANT EXECUTE ON FUNCTION app_api.initial_pending(),app_api.initial_claim(uuid,uuid),app_api.initial_finish(uuid,uuid,boolean) TO wc_delivery;
RESET ROLE;
REVOKE CREATE ON SCHEMA app_api FROM wc_initial_access_owner;
COMMIT;
