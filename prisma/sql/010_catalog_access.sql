-- RF-07/RNF-01/02/03. Incremento revisable sobre009; no aplicar a DEV sin autorización.
-- Requiere000–006/008 +009. No ejecutar007, no aprovisionar LOGIN ni tocar datos existentes.
BEGIN;
SET LOCAL ROLE wc_data_owner;
-- Código exacto incluso si la base tiene otra collation predeterminada.
ALTER TABLE app_private.product ALTER COLUMN code TYPE varchar(64) COLLATE "C";
ALTER TABLE app_private.category ADD CONSTRAINT category_text_check CHECK (
  char_length(btrim(name)) BETWEEN 1 AND 150 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
  ADD CONSTRAINT category_dates_check CHECK (isfinite(created_at) AND isfinite(updated_at) AND updated_at>=created_at);
ALTER TABLE app_private.product ADD CONSTRAINT product_text_check CHECK (
  char_length(btrim(name)) BETWEEN 1 AND 150 AND name=btrim(name) AND name !~ '[[:cntrl:]]'
  AND char_length(btrim(code)) BETWEEN 1 AND 64 AND code=btrim(code) AND code !~ '[[:cntrl:]]'
  AND (description IS NULL OR (char_length(btrim(description)) BETWEEN 1 AND 2000
    AND description=btrim(description) AND description !~ '[[:cntrl:]]'))),
  ADD CONSTRAINT product_price_check CHECK (price>=0 AND price<10000000000 AND price<>'NaN'::numeric),
  ADD CONSTRAINT product_dates_check CHECK (isfinite(created_at) AND isfinite(updated_at) AND updated_at>=created_at);
CREATE FUNCTION app_private.guard_catalog_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='catalog identity is immutable';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_private.guard_catalog_identity() FROM PUBLIC;
CREATE TRIGGER category_guard_identity BEFORE UPDATE ON app_private.category FOR EACH ROW EXECUTE FUNCTION app_private.guard_catalog_identity();
CREATE TRIGGER product_guard_identity BEFORE UPDATE ON app_private.product FOR EACH ROW EXECUTE FUNCTION app_private.guard_catalog_identity();
CREATE TRIGGER category_touch_updated_at BEFORE UPDATE ON app_private.category FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
CREATE TRIGGER product_touch_updated_at BEFORE UPDATE ON app_private.product FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
ALTER TABLE app_private.category ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.category FORCE ROW LEVEL SECURITY;
ALTER TABLE app_private.product ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.product FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.category,app_private.product FROM PUBLIC,wc_identity,wc_tenant,wc_platform,wc_delivery;
CREATE POLICY deny_runtime_all ON app_private.category AS RESTRICTIVE FOR ALL TO wc_identity,wc_tenant,wc_platform,wc_delivery USING(false) WITH CHECK(false);
CREATE POLICY deny_runtime_all ON app_private.product AS RESTRICTIVE FOR ALL TO wc_identity,wc_tenant,wc_platform,wc_delivery USING(false) WITH CHECK(false);
RESET ROLE;
GRANT SELECT,INSERT ON app_private.category,app_private.product TO wc_tenant_owner;
GRANT UPDATE(name) ON app_private.category TO wc_tenant_owner;
GRANT UPDATE(name,code,category_id,price,description,is_active) ON app_private.product TO wc_tenant_owner;
GRANT CREATE ON SCHEMA app_api TO wc_tenant_owner;
SET LOCAL ROLE wc_tenant_owner;

-- RLS valida contexto transaccional y autorización actual, además del gateway.
CREATE FUNCTION app_api._catalog_access(cid uuid, writing boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE uid uuid; sid uuid; op text;
BEGIN
  uid:=nullif(current_setting('wc.user_id',true),'')::uuid;
  sid:=nullif(current_setting('wc.session_id',true),'')::uuid;
  op:=current_setting('wc.operation',true);
  IF uid IS NULL OR sid IS NULL OR cid IS NULL OR op IS NULL OR op NOT IN
    ('catalog_products','catalog_categories','catalog_category_create','catalog_category_patch',
      'catalog_product_read','catalog_product_create','catalog_product_patch','catalog_product_deactivate')
    OR NOT app_api._context_ok(op,uid,sid,cid) THEN RETURN false; END IF;
  IF writing AND op NOT IN ('catalog_category_create','catalog_category_patch','catalog_product_create','catalog_product_patch','catalog_product_deactivate') THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM app_private.company c JOIN app_private.membership m ON m.company_id=c.id
    JOIN app_private.app_session s ON s.user_id=m.user_id WHERE c.id=cid AND c.status='ACTIVE'
      AND m.user_id=uid AND s.id=sid AND s.revoked_at IS NULL AND s.absolute_expires_at>statement_timestamp()
      AND (NOT writing OR m.role='COMPANY_ADMIN'));
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;

-- Locks Company -> Session -> Membership: suspensión/revocación/cambio de rol
-- espera la operación en curso; llamadas posteriores ven el estado confirmado.
CREATE FUNCTION app_api._catalog_authorize(uid uuid,sid uuid,cid uuid,writing boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; s record; m record; present boolean; op text;
BEGIN
  op:=current_setting('wc.operation',true);
  IF op IS NULL OR op NOT IN ('catalog_products','catalog_categories','catalog_category_create','catalog_category_patch',
    'catalog_product_read','catalog_product_create','catalog_product_patch','catalog_product_deactivate')
    OR NOT app_api._context_ok(op,uid,sid,cid) THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
  SELECT id,status INTO c FROM app_private.company WHERE id=cid FOR SHARE; present:=FOUND;
  SELECT id,user_id,revoked_at,absolute_expires_at INTO s FROM app_private.app_session WHERE id=sid FOR SHARE;
  IF NOT FOUND OR s.user_id IS DISTINCT FROM uid THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
  IF s.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('code','SESSION_REVOKED'); END IF;
  IF s.absolute_expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('code','SESSION_EXPIRED'); END IF;
  IF NOT present THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  SELECT id,role INTO m FROM app_private.membership WHERE user_id=uid AND company_id=cid FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  IF writing AND m.role<>'COMPANY_ADMIN' THEN RETURN jsonb_build_object('code','FORBIDDEN'); END IF;
  IF c.status='SUSPENDED' THEN RETURN jsonb_build_object('code','COMPANY_SUSPENDED'); END IF;
  IF c.status='PENDING_ACTIVATION' THEN RETURN jsonb_build_object('code','COMPANY_PENDING_ACTIVATION'); END IF;
  RETURN jsonb_build_object('code','OK','value',jsonb_build_object('role',m.role));
END $$;
CREATE FUNCTION app_api.catalog_authorize(uid uuid,sid uuid,cid uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT app_api._catalog_authorize(uid,sid,cid,false)
$$;
CREATE FUNCTION app_api._category_full(c app_private.category) RETURNS jsonb
LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('id',c.id,'companyId',c.company_id,'name',c.name,'createdAt',app_api._utc(c.created_at),'updatedAt',app_api._utc(c.updated_at))
$$;
CREATE FUNCTION app_api._product_full(p app_private.product) RETURNS jsonb
LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('id',p.id,'companyId',p.company_id,'name',p.name,'code',p.code,'categoryId',p.category_id,
    'price',p.price::text,'description',p.description,'isActive',p.is_active,'createdAt',app_api._utc(p.created_at),'updatedAt',app_api._utc(p.updated_at))
$$;
CREATE FUNCTION app_api.catalog_products(uid uuid,sid uuid,cid uuid,search text,filter_category uuid,filter text,after_created timestamptz,after_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE auth jsonb; page jsonb;
BEGIN
  IF NOT app_api._context_ok('catalog_products',uid,sid,cid) THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
  auth:=app_api._catalog_authorize(uid,sid,cid,false); IF auth->>'code'<>'OK' THEN RETURN auth; END IF;
  IF filter IS NULL OR filter NOT IN ('active','inactive','all') OR (search IS NOT NULL AND (char_length(search) NOT BETWEEN 1 AND 150 OR search~'[[:cntrl:]]'))
    OR (after_created IS NULL)<>(after_id IS NULL) THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
  IF filter_category IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.category WHERE id=filter_category AND company_id=cid) THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  WITH selected AS MATERIALIZED (
    SELECT p.* FROM app_private.product p WHERE p.company_id=cid
      AND (filter_category IS NULL OR p.category_id=filter_category)
      AND (filter='all' OR p.is_active=(filter='active'))
      AND (search IS NULL OR strpos(lower(p.name),lower(search))>0 OR strpos(lower(p.code),lower(search))>0)
      AND (after_id IS NULL OR (p.created_at,p.id)>(after_created,after_id)) ORDER BY p.created_at,p.id LIMIT 21
  ), page_rows AS (SELECT * FROM selected ORDER BY created_at,id LIMIT 20),
  last_row AS (SELECT created_at,id FROM page_rows ORDER BY created_at DESC,id DESC LIMIT 1)
  SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(app_api._product_full(p) ORDER BY p.created_at,p.id) FROM page_rows p),'[]'::jsonb),
    'hasMore',(SELECT count(*)>20 FROM selected),
    'lastPosition',(SELECT jsonb_build_object('createdAt',app_api._utc(l.created_at),'id',l.id) FROM last_row l)) INTO page;
  RETURN jsonb_build_object('code','OK','value',page);
END $$;
CREATE FUNCTION app_api.catalog_categories(uid uuid,sid uuid,cid uuid,after_created timestamptz,after_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE auth jsonb; page jsonb;
BEGIN
  IF NOT app_api._context_ok('catalog_categories',uid,sid,cid) THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
  auth:=app_api._catalog_authorize(uid,sid,cid,false); IF auth->>'code'<>'OK' THEN RETURN auth; END IF;
  IF (after_created IS NULL)<>(after_id IS NULL) THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
  WITH selected AS MATERIALIZED (
    SELECT c.* FROM app_private.category c WHERE c.company_id=cid AND (after_id IS NULL OR (c.created_at,c.id)>(after_created,after_id)) ORDER BY c.created_at,c.id LIMIT 21
  ), page_rows AS (SELECT * FROM selected ORDER BY created_at,id LIMIT 20),
  last_row AS (SELECT created_at,id FROM page_rows ORDER BY created_at DESC,id DESC LIMIT 1)
  SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(app_api._category_full(c) ORDER BY c.created_at,c.id) FROM page_rows c),'[]'::jsonb),
    'hasMore',(SELECT count(*)>20 FROM selected),
    'lastPosition',(SELECT jsonb_build_object('createdAt',app_api._utc(l.created_at),'id',l.id) FROM last_row l)) INTO page;
  RETURN jsonb_build_object('code','OK','value',page);
END $$;
-- Validación de tipos antes de ->> / numeric: no aceptar coerción ni redondeo.
CREATE FUNCTION app_api._catalog_data_ok(data jsonb,kind text,patch boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k text; allowed text[]; required text[];
BEGIN
  IF data IS NULL OR jsonb_typeof(data)<>'object' OR data='{}'::jsonb THEN RETURN false; END IF;
  allowed:=CASE WHEN kind='category' THEN ARRAY['name'] ELSE ARRAY['name','code','categoryId','price','description'] END;
  required:=CASE WHEN kind='category' THEN ARRAY['name'] ELSE ARRAY['name','code','categoryId','price'] END;
  IF NOT patch AND NOT data ?& required THEN RETURN false; END IF;
  FOR k IN SELECT jsonb_object_keys(data) LOOP
    IF NOT k=ANY(allowed) THEN RETURN false; END IF;
    IF k='description' AND data->k='null'::jsonb THEN CONTINUE; END IF;
    IF jsonb_typeof(data->k)<>'string' THEN RETURN false; END IF;
    IF k IN ('name','code','description') AND (char_length(btrim(data->>k))<1 OR data->>k<>btrim(data->>k) OR data->>k~'[[:cntrl:]]') THEN RETURN false; END IF;
    IF k='name' AND char_length(data->>k)>150 OR k='code' AND char_length(data->>k)>64 OR k='description' AND char_length(data->>k)>2000 THEN RETURN false; END IF;
    IF k='categoryId' AND (data->>k COLLATE "C") !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
    IF k='price' AND (data->>k COLLATE "C") !~ '^(0|[1-9][0-9]{0,9})\.[0-9]{2}$' THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;
CREATE FUNCTION app_api.catalog_category(uid uuid,sid uuid,cid uuid,rid uuid,action text,data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE auth jsonb; c app_private.category%ROWTYPE;
BEGIN
  IF action IS NULL OR action NOT IN ('create','patch') THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
  IF NOT app_api._context_ok('catalog_category_'||action,uid,sid,cid) THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
  auth:=app_api._catalog_authorize(uid,sid,cid,true); IF auth->>'code'<>'OK' THEN RETURN auth; END IF;
  IF NOT app_api._catalog_data_ok(data,'category',false) THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
  IF action='create' THEN
    INSERT INTO app_private.category(id,company_id,name) VALUES(rid,cid,data->>'name') RETURNING * INTO c;
  ELSE
    UPDATE app_private.category SET name=data->>'name' WHERE id=rid AND company_id=cid RETURNING * INTO c;
    IF NOT FOUND THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  END IF;
  RETURN jsonb_build_object('code','OK','value',app_api._category_full(c));
END $$;
CREATE FUNCTION app_api.catalog_product(uid uuid,sid uuid,cid uuid,rid uuid,action text,data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE auth jsonb; p app_private.product%ROWTYPE; target_category uuid; violated_constraint text;
BEGIN
  IF action IS NULL OR action NOT IN ('read','create','patch','deactivate') THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
  IF NOT app_api._context_ok('catalog_product_'||action,uid,sid,cid) THEN RETURN jsonb_build_object('code','UNAUTHENTICATED'); END IF;
  auth:=app_api._catalog_authorize(uid,sid,cid,action<>'read'); IF auth->>'code'<>'OK' THEN RETURN auth; END IF;
  IF action<>'create' THEN
    IF action='read' THEN SELECT * INTO p FROM app_private.product WHERE id=rid AND company_id=cid;
    ELSE SELECT * INTO p FROM app_private.product WHERE id=rid AND company_id=cid FOR UPDATE; END IF;
    IF NOT FOUND THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  END IF;
  IF action IN ('create','patch') THEN
    IF NOT app_api._catalog_data_ok(data,'product',action='patch') THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
    target_category:=CASE WHEN data ? 'categoryId' THEN (data->>'categoryId')::uuid ELSE p.category_id END;
    IF NOT EXISTS(SELECT 1 FROM app_private.category WHERE id=target_category AND company_id=cid) THEN RETURN jsonb_build_object('code','RESOURCE_NOT_FOUND'); END IF;
  ELSIF data IS NOT NULL THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
  IF action='create' THEN
    INSERT INTO app_private.product(id,company_id,name,code,category_id,price,description)
      VALUES(rid,cid,data->>'name',data->>'code',target_category,(data->>'price')::numeric,data->>'description') RETURNING * INTO p;
  ELSIF action='patch' THEN
    UPDATE app_private.product SET name=CASE WHEN data ? 'name' THEN data->>'name' ELSE name END,
      code=CASE WHEN data ? 'code' THEN data->>'code' ELSE code END,category_id=target_category,
      price=CASE WHEN data ? 'price' THEN (data->>'price')::numeric ELSE price END,
      description=CASE WHEN data ? 'description' THEN data->>'description' ELSE description END
      WHERE id=rid AND company_id=cid RETURNING * INTO p;
  ELSIF action='deactivate' AND p.is_active THEN
    UPDATE app_private.product SET is_active=false WHERE id=rid AND company_id=cid RETURNING * INTO p;
  END IF;
  RETURN jsonb_build_object('code','OK','value',app_api._product_full(p));
EXCEPTION WHEN unique_violation THEN
  GET STACKED DIAGNOSTICS violated_constraint=CONSTRAINT_NAME;
  IF violated_constraint='product_company_id_code_key' THEN RETURN jsonb_build_object('code','PRODUCT_CODE_ALREADY_EXISTS'); END IF;
  RAISE;
END $$;
GRANT EXECUTE ON FUNCTION app_api.catalog_authorize(uuid,uuid,uuid),
  app_api.catalog_products(uuid,uuid,uuid,text,uuid,text,timestamptz,uuid),
  app_api.catalog_categories(uuid,uuid,uuid,timestamptz,uuid),
  app_api.catalog_category(uuid,uuid,uuid,uuid,text,jsonb),app_api.catalog_product(uuid,uuid,uuid,uuid,text,jsonb) TO wc_tenant;
-- PUBLIC ya revocado por defaults del owner en004. Helpers invoker solo internos.
RESET ROLE;
SET LOCAL ROLE wc_data_owner;
CREATE POLICY catalog_read ON app_private.category FOR SELECT TO wc_tenant_owner USING(app_api._catalog_access(company_id,false));
CREATE POLICY catalog_insert ON app_private.category FOR INSERT TO wc_tenant_owner WITH CHECK(app_api._catalog_access(company_id,true));
CREATE POLICY catalog_update ON app_private.category FOR UPDATE TO wc_tenant_owner USING(app_api._catalog_access(company_id,true)) WITH CHECK(app_api._catalog_access(company_id,true));
CREATE POLICY catalog_read ON app_private.product FOR SELECT TO wc_tenant_owner USING(app_api._catalog_access(company_id,false));
CREATE POLICY catalog_insert ON app_private.product FOR INSERT TO wc_tenant_owner WITH CHECK(app_api._catalog_access(company_id,true));
CREATE POLICY catalog_update ON app_private.product FOR UPDATE TO wc_tenant_owner USING(app_api._catalog_access(company_id,true)) WITH CHECK(app_api._catalog_access(company_id,true));
RESET ROLE;
REVOKE CREATE ON SCHEMA app_api FROM wc_tenant_owner;
COMMIT;
