-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- GROWTH-LOOP part 2 (docs/launch/implementation/GROWTH_LOOP_CONTRACT.md; Owner 2026-12-23..26 in MASTER_PLAN 2.1): how goals, plan slots,
-- works, publications, platform posts, review decisions and lessons hang together. UNFINISHED: nothing in the app calls it yet.
-- New tables, because no existing one can hold these relations (contract section 1): opc_plans is one generated text without goals or stable
-- slots, social_posts.work_item_id only reaches works of the same account, social_review_experiments goes away with its review run.
--
-- Rules kept here, not in the caller:
--   * the actor comes from the session only; brand, work, connection, post, slot and publication must all belong to that actor and brand;
--   * one writer per user at a time (the profile row, as publish_monitor_actor does); order: profile, brand, project, post, publication;
--   * every write has a request id: same content = first result, other content = refused; every decision names the version it was made on;
--   * a goal version is never changed, and weeks that are over keep their number in the next version;
--   * a platform post is matched only by the publish job's id or by exactly the same link, never by title or time;
--   * a deleted work takes its publications and numbers with it; its lessons stay; a later refresh or reconnect does not bring its posts back;
--   * publish_monitor_link_post keeps its own ownership check unchanged; a trigger only adds that it cannot contradict a publication.
--
-- Compatibility: additive. Old code never reads the new tables or the two new social_posts columns (NULL / false by default); the triggers do
-- nothing for rows without a publication. publish_monitor_erasure_scrub and _remaining only
-- cover more tables.
-- Repeatability: IF NOT EXISTS / CREATE OR REPLACE / DROP TRIGGER IF EXISTS; applying it twice changes nothing.
-- Recovery: DROP the six growth_* triggers to detach the feature; the tables can stay unread. Every row also
-- cascades from opc_businesses.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE IF NOT EXISTS public.growth_stages(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL, business_id uuid NOT NULL,
 number integer NOT NULL CHECK(number BETWEEN 1 AND 100),
 starts_on date NOT NULL,
 time_zone text NOT NULL CHECK(time_zone ~ '^[A-Za-z0-9_+/-]{1,64}$'),
 revision integer NOT NULL DEFAULT 1, plan_revision integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 UNIQUE(business_id,number), UNIQUE(id,business_id)
);
CREATE TABLE IF NOT EXISTS public.growth_goals(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL, business_id uuid NOT NULL, stage_id uuid NOT NULL,
 platform text NOT NULL CHECK(platform IN ('instagram','tiktok','youtube','x')),
 version integer NOT NULL CHECK(version>0),
 weeks integer[] NOT NULL CHECK(cardinality(weeks)=4 AND array_position(weeks,NULL) IS NULL AND 0<=ALL(weeks)),
 source text NOT NULL CHECK(source IN ('suggested','own_history','user','revision')),
 -- Checked when written; no foreign key, so a removed positioning version never blocks its deletion.
 positioning_version_id uuid,
 confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 FOREIGN KEY(stage_id,business_id) REFERENCES public.growth_stages(id,business_id) ON DELETE CASCADE,
 UNIQUE(stage_id,platform,version)
);
CREATE TABLE IF NOT EXISTS public.growth_plan_slots(
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL, business_id uuid NOT NULL, stage_id uuid NOT NULL,
 platforms text[] NOT NULL CHECK(cardinality(platforms) BETWEEN 1 AND 4 AND platforms<@ARRAY['instagram','tiktok','youtube','x']),
 planned_on date NOT NULL,
 direction text CHECK(char_length(direction) BETWEEN 1 AND 80), title text CHECK(char_length(title) BETWEEN 1 AND 200),
 state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','taken','skipped','removed')),
 work_item_id uuid UNIQUE REFERENCES public.opc_items(work_item_id) ON DELETE SET NULL,
 revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 FOREIGN KEY(stage_id,business_id) REFERENCES public.growth_stages(id,business_id) ON DELETE CASCADE,
 CHECK(work_item_id IS NULL OR state='taken')
);
CREATE INDEX IF NOT EXISTS growth_plan_slots_stage ON public.growth_plan_slots(stage_id,planned_on);

ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS provider_publish_id text
 CHECK(provider_publish_id ~ '^[A-Za-z0-9_-]{1,128}$');
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS work_erased boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.growth_publications(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL, business_id uuid NOT NULL,
 work_item_id uuid NOT NULL REFERENCES public.opc_items(work_item_id) ON DELETE CASCADE,
 platform text NOT NULL CHECK(platform IN ('instagram','tiktok','youtube','x')),
 connection_id uuid REFERENCES public.social_connections(id) ON DELETE SET NULL,
 job_id uuid REFERENCES public.social_publish_jobs(id) ON DELETE SET NULL,
 post_id uuid UNIQUE REFERENCES public.social_posts(id) ON DELETE SET NULL,
 content_version_id uuid,
 source text NOT NULL CHECK(source IN ('job','manual')),
 simulated boolean NOT NULL DEFAULT false,
 state text NOT NULL CHECK(state IN ('pending','unknown','published','failed','cancelled')),
 published_at timestamptz, url text CHECK(url ~ '^https://' AND char_length(url)<=2048),
 -- False once the user took a post off: it is not put back automatically.
 auto_match boolean NOT NULL DEFAULT true, post_reason text CHECK(char_length(post_reason)<=200),
 revision integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 UNIQUE(job_id,platform), CHECK(state<>'published' OR published_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS growth_publications_business ON public.growth_publications(business_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS growth_publications_work ON public.growth_publications(work_item_id);
CREATE INDEX IF NOT EXISTS growth_publications_open ON public.growth_publications(actor_id) WHERE post_id IS NULL AND auto_match;

CREATE TABLE IF NOT EXISTS public.growth_lessons(
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL, business_id uuid NOT NULL,
 platform text CHECK(platform IN ('instagram','tiktok','youtube','x')),
 statement text NOT NULL CHECK(char_length(statement) BETWEEN 1 AND 300),
 origin text NOT NULL CHECK(origin IN ('review','user')), choice text NOT NULL DEFAULT 'auto' CHECK(choice IN ('auto','on','off')),
 better integer NOT NULL DEFAULT 0, same integer NOT NULL DEFAULT 0, worse integer NOT NULL DEFAULT 0,
 source_deleted boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS growth_lessons_business ON public.growth_lessons(business_id,updated_at DESC);

CREATE TABLE IF NOT EXISTS public.growth_tries(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL, business_id uuid NOT NULL,
 platform text NOT NULL CHECK(platform IN ('instagram','tiktok','youtube','x')),
 publication_id uuid REFERENCES public.growth_publications(id) ON DELETE SET NULL,
 variable text NOT NULL CHECK(variable IN ('opening','title','cover','ending','length','topic','format','time','direction','other')),
 change text NOT NULL CHECK(char_length(change) BETWEEN 1 AND 300), metric text NOT NULL CHECK(char_length(metric) BETWEEN 1 AND 40),
 basis jsonb NOT NULL CHECK(jsonb_typeof(basis)='object' AND octet_length(basis::text)<=8000),
 state text NOT NULL CHECK(state IN ('accepted','rejected','withdrawn','settled')),
 target_slot_id uuid REFERENCES public.growth_plan_slots(id) ON DELETE SET NULL,
 target_work_item_id uuid REFERENCES public.opc_items(work_item_id) ON DELETE SET NULL,
 lesson_id uuid REFERENCES public.growth_lessons(id) ON DELETE SET NULL,
 outcome text CHECK(outcome IN ('better','same','worse','insufficient')), carried_out boolean,
 result_publication_id uuid REFERENCES public.growth_publications(id) ON DELETE SET NULL,
 source_deleted boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1,
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 CHECK((state='settled')=(outcome IS NOT NULL)), CHECK(coalesce(outcome,'insufficient')='insufficient' OR carried_out)
);
CREATE INDEX IF NOT EXISTS growth_tries_business ON public.growth_tries(business_id,decided_at DESC);
-- One change at a time on the next step, and one open decision per change of the same publication.
CREATE UNIQUE INDEX IF NOT EXISTS growth_tries_slot ON public.growth_tries(target_slot_id) WHERE state='accepted';
CREATE UNIQUE INDEX IF NOT EXISTS growth_tries_work ON public.growth_tries(target_work_item_id) WHERE state='accepted';
CREATE UNIQUE INDEX IF NOT EXISTS growth_tries_source ON public.growth_tries(publication_id,variable) WHERE state='accepted';

-- Request ids of the last 30 days, with the ids and versions the write answered (never any text).
CREATE TABLE IF NOT EXISTS public.growth_requests(
 actor_id uuid NOT NULL, request_id uuid NOT NULL, business_id uuid NOT NULL,
 command text NOT NULL, input_hash text NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_id,request_id),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE
);
-- What identified the platform posts of a deleted work, as a one-way hash: enough to recognise them again, nothing to read.
CREATE TABLE IF NOT EXISTS public.growth_erased_posts(
 actor_id uuid NOT NULL, business_id uuid NOT NULL, mark text NOT NULL CHECK(mark ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(actor_id,mark),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['growth_stages','growth_goals','growth_plan_slots','growth_publications','growth_lessons','growth_tries',
  'growth_requests','growth_erased_posts'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',t);
 END LOOP;
END $$;

-- ---------------------------------------------------------------- helpers (not callable from outside)
CREATE OR REPLACE FUNCTION public.growth_refuse(code text) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 RAISE EXCEPTION '%',code USING ERRCODE=CASE WHEN code='GROWTH_NOT_FOUND' THEN 'P0002'
  WHEN code IN ('GROWTH_INPUT_INVALID','GROWTH_GOAL_INVALID','GROWTH_REASON_REQUIRED','GROWTH_TEXT_NAMES_WORK') THEN '22023' ELSE 'PT409' END;
END $$;

-- Opens one write: the account is open and locked, the brand is this user's. Returns the first result of a repeated request, else NULL.
CREATE OR REPLACE FUNCTION public.growth_begin(a uuid,p jsonb,p_command text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r growth_requests;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p->>'requestId' IS NULL OR p->>'businessId' IS NULL OR octet_length(p::text)>200000 THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM publish_monitor_actor(a);
 SELECT * INTO r FROM growth_requests WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 IF r.actor_id IS NOT NULL THEN
  IF r.command<>p_command OR r.input_hash<>encode(sha256(convert_to(p::text,'utf8')),'hex') THEN
   PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
  RETURN r.result;
 END IF;
 PERFORM 1 FROM opc_businesses WHERE id=(p->>'businessId')::uuid AND actor_id=a AND archived_at IS NULL FOR SHARE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION public.growth_done(a uuid,p jsonb,p_command text,p_result jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 DELETE FROM growth_requests WHERE actor_id=a AND created_at<clock_timestamp()-interval '30 days';
 INSERT INTO growth_requests(actor_id,request_id,business_id,command,input_hash,result)
 VALUES(a,(p->>'requestId')::uuid,(p->>'businessId')::uuid,p_command,encode(sha256(convert_to(p::text,'utf8')),'hex'),p_result);
 RETURN p_result;
END $$;

-- The work belongs to this user and to an account of this brand, and is not deleted.
CREATE OR REPLACE FUNCTION public.growth_work(a uuid,b uuid,w uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ap artifact_projects;
BEGIN
 SELECT p.* INTO ap FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.actor_id=a AND ac.business_id=b
  JOIN artifact_projects p ON p.id=i.work_item_id AND p.actor_id=a WHERE i.work_item_id=w FOR SHARE OF p;
 IF ap.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF ap.content_deleted_at IS NOT NULL OR ap.erased_at IS NOT NULL THEN PERFORM growth_refuse('GROWTH_WORK_DELETED'); END IF;
 RETURN ap.id;
END $$;

CREATE OR REPLACE FUNCTION public.growth_mark(a uuid,p_kind text,p_platform text,p_ref text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 SELECT encode(sha256(convert_to(concat_ws('|',a::text,p_kind,CASE WHEN p_kind='post' THEN p_platform END,p_ref),'utf8')),'hex')
$$;
CREATE OR REPLACE FUNCTION public.growth_post_marked(a uuid,p_platform text,p_post text,p_publish text,p_url text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM growth_erased_posts WHERE actor_id=a AND mark IN (growth_mark(a,'post',p_platform,p_post),
  growth_mark(a,'publish',NULL,p_publish),growth_mark(a,'url',NULL,p_url)))
$$;
-- Remembers one identity of a deleted work's post and takes the rows that carry it out of the numbers.
CREATE OR REPLACE FUNCTION public.growth_erase_ref(a uuid,b uuid,p_kind text,p_platform text,p_ref text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_ref IS NULL OR b IS NULL THEN RETURN; END IF;
 INSERT INTO growth_erased_posts(actor_id,business_id,mark) VALUES(a,b,growth_mark(a,p_kind,p_platform,p_ref)) ON CONFLICT DO NOTHING;
 UPDATE social_posts s SET work_erased=true FROM social_connections c
 WHERE s.actor_id=a AND NOT s.work_erased AND c.id=s.connection_id AND CASE p_kind WHEN 'publish' THEN s.provider_publish_id=p_ref
  WHEN 'url' THEN s.post_url=p_ref ELSE s.platform_post_id=p_ref AND c.platform=p_platform END;
END $$;

-- Puts the one platform post that provably is this publication on it: the publish job's id, else exactly the same link. Two candidates that
-- cannot be told apart, or a post already used, mean no automatic match.
CREATE OR REPLACE FUNCTION public.growth_match(p_publication uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g growth_publications; publish_id text; found_ids uuid[]; s social_posts;
BEGIN
 SELECT * INTO g FROM growth_publications WHERE id=p_publication;
 IF g.id IS NULL OR g.post_id IS NOT NULL OR NOT g.auto_match OR g.state NOT IN ('published','unknown') THEN RETURN; END IF;
 SELECT provider_post_id INTO publish_id FROM social_publish_jobs WHERE id=g.job_id;
 WITH mine AS (
  SELECT p.id,p.provider_publish_id=publish_id AS by_id,p.source='manual' AS typed FROM social_posts p JOIN social_connections c ON c.id=p.connection_id
  WHERE p.actor_id=g.actor_id AND c.business_id=g.business_id AND c.role='own' AND c.platform=g.platform AND NOT p.work_erased
   AND (c.id=g.connection_id OR NOT EXISTS(SELECT 1 FROM social_connections o WHERE o.id=g.connection_id AND o.status<>'deleting'))
   AND (p.work_item_id IS NULL OR p.work_item_id=g.work_item_id) AND (p.provider_publish_id=publish_id OR p.post_url=g.url)
   AND NOT EXISTS(SELECT 1 FROM growth_publications x WHERE x.post_id=p.id)
 ), ranked AS (SELECT id,rank() OVER (ORDER BY coalesce(by_id,false) DESC,typed) AS r FROM mine)
 SELECT array_agg(id) INTO found_ids FROM ranked WHERE r=1;
 IF cardinality(found_ids) IS DISTINCT FROM 1 THEN RETURN; END IF;
 -- The post is taken before the publication, as in the refresh; a post being deleted right now is simply not matched.
 SELECT * INTO s FROM social_posts WHERE id=found_ids[1] FOR KEY SHARE SKIP LOCKED;
 IF s.id IS NULL THEN RETURN; END IF;
 UPDATE growth_publications SET post_id=s.id,connection_id=s.connection_id,state='published',url=coalesce(url,CASE WHEN s.post_url ~ '^https://'
  THEN s.post_url END),
  published_at=coalesce(published_at,s.posted_at,clock_timestamp()),revision=revision+1,updated_at=clock_timestamp()
 WHERE id=g.id AND post_id IS NULL AND auto_match AND NOT EXISTS(SELECT 1 FROM growth_publications x WHERE x.post_id=s.id);
END $$;

-- The job's own receipts, target by target. A state only moves forward: a late failure never takes a success back.
CREATE OR REPLACE FUNCTION public.growth_sync_job(j social_publish_jobs) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g growth_publications; receipt jsonb; incoming text; ranks jsonb:='{"pending":0,"unknown":1,"cancelled":2,"failed":2,"published":3}';
BEGIN
 FOR g IN SELECT * FROM growth_publications WHERE job_id=j.id ORDER BY id LOOP
  SELECT j.results->(t->>'connectionId') INTO receipt FROM jsonb_array_elements(j.targets) t WHERE t->>'platform'=g.platform;
  incoming:=coalesce(receipt->>'status',CASE j.state WHEN 'released' THEN 'cancelled' WHEN 'failed' THEN 'failed'
   WHEN 'unknown' THEN 'unknown' WHEN 'completed' THEN 'unknown' ELSE 'pending' END);
  IF (ranks->>incoming)::int<=(ranks->>g.state)::int THEN incoming:=g.state; END IF;
  UPDATE growth_publications SET state=incoming,url=coalesce(url,receipt->>'url'),simulated=coalesce(j.provider_post_id LIKE 'sim\_%',false),
   published_at=CASE WHEN incoming='published' THEN coalesce(published_at,j.scheduled_at,j.dispatched_at,clock_timestamp()) END,
   revision=revision+1,updated_at=clock_timestamp()
  WHERE id=g.id AND (state,url,simulated) IS DISTINCT FROM (incoming,coalesce(url,receipt->>'url'),coalesce(j.provider_post_id LIKE 'sim\_%',false));
  PERFORM growth_match(g.id);
 END LOOP;
END $$;

-- ---------------------------------------------------------------- triggers
CREATE OR REPLACE FUNCTION public.growth_job_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r record;
BEGIN
 -- A receipt that arrives after its work was deleted is remembered as deleted, so the refresh that follows does not count the post.
 IF NEW.work_item_id IS NOT NULL AND EXISTS(SELECT 1 FROM artifact_projects WHERE id=NEW.work_item_id AND content_deleted_at IS NOT NULL) THEN
  PERFORM growth_erase_ref(NEW.actor_id,NEW.business_id,'publish',NULL,NEW.provider_post_id);
  FOR r IN SELECT value->>'url' AS url FROM jsonb_each(NEW.results) LOOP
   PERFORM growth_erase_ref(NEW.actor_id,NEW.business_id,'url',NULL,r.url);
  END LOOP;
 ELSE PERFORM growth_sync_job(NEW); END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS growth_job_changed ON public.social_publish_jobs;
CREATE TRIGGER growth_job_changed AFTER UPDATE ON public.social_publish_jobs FOR EACH ROW
 WHEN (OLD.state IS DISTINCT FROM NEW.state OR OLD.results IS DISTINCT FROM NEW.results OR OLD.provider_post_id IS DISTINCT FROM NEW.provider_post_id)
 EXECUTE FUNCTION public.growth_job_changed();

CREATE OR REPLACE FUNCTION public.growth_post_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT NEW.work_erased THEN
  NEW.work_erased:=growth_post_marked(NEW.actor_id,(SELECT platform FROM social_connections WHERE id=NEW.connection_id),
   NEW.platform_post_id,NEW.provider_publish_id,NEW.post_url);
 END IF;
 IF NEW.work_item_id IS NOT NULL AND EXISTS(SELECT 1 FROM growth_publications WHERE post_id=NEW.id AND work_item_id<>NEW.work_item_id) THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_WORK_ITEM_MISMATCH' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS growth_post_new ON public.social_posts;
CREATE TRIGGER growth_post_new BEFORE INSERT ON public.social_posts FOR EACH ROW EXECUTE FUNCTION public.growth_post_guard();
DROP TRIGGER IF EXISTS growth_post_guard ON public.social_posts;
CREATE TRIGGER growth_post_guard BEFORE UPDATE ON public.social_posts FOR EACH ROW
 WHEN (OLD.work_item_id IS DISTINCT FROM NEW.work_item_id OR OLD.provider_publish_id IS DISTINCT FROM NEW.provider_publish_id
  OR OLD.post_url IS DISTINCT FROM NEW.post_url) EXECUTE FUNCTION public.growth_post_guard();

CREATE OR REPLACE FUNCTION public.growth_post_match() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r record;
BEGIN
 IF NEW.work_erased OR (NEW.provider_publish_id IS NULL AND NEW.post_url IS NULL) THEN RETURN NULL; END IF;
 FOR r IN SELECT g.id FROM growth_publications g LEFT JOIN social_publish_jobs j ON j.id=g.job_id
  WHERE g.actor_id=NEW.actor_id AND g.post_id IS NULL AND g.auto_match AND g.state IN ('published','unknown')
   AND (j.provider_post_id=NEW.provider_publish_id OR g.url=NEW.post_url) ORDER BY g.id LOOP
  PERFORM growth_match(r.id);
 END LOOP;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS growth_post_match_new ON public.social_posts;
CREATE TRIGGER growth_post_match_new AFTER INSERT ON public.social_posts FOR EACH ROW EXECUTE FUNCTION public.growth_post_match();
DROP TRIGGER IF EXISTS growth_post_match ON public.social_posts;
CREATE TRIGGER growth_post_match AFTER UPDATE ON public.social_posts FOR EACH ROW
 WHEN (OLD.provider_publish_id IS DISTINCT FROM NEW.provider_publish_id OR OLD.post_url IS DISTINCT FROM NEW.post_url)
 EXECUTE FUNCTION public.growth_post_match();

-- Owner 2026-12-23: a deleted work and its numbers go, what was learned stays. Runs inside whatever deletes the content.
CREATE OR REPLACE FUNCTION public.growth_work_deleted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid; r record; pubs uuid[];
BEGIN
 SELECT ac.business_id INTO b FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id WHERE i.work_item_id=NEW.id;
 IF b IS NULL THEN RETURN NULL; END IF;
 FOR r IN SELECT s.platform_post_id,s.post_url,s.provider_publish_id,c.platform FROM social_posts s JOIN social_connections c ON c.id=s.connection_id
  WHERE s.actor_id=NEW.actor_id AND (s.work_item_id=NEW.id OR s.id IN (SELECT post_id FROM growth_publications WHERE work_item_id=NEW.id)) LOOP
  PERFORM growth_erase_ref(NEW.actor_id,b,'post',r.platform,r.platform_post_id);
  PERFORM growth_erase_ref(NEW.actor_id,b,'publish',NULL,r.provider_publish_id);
  PERFORM growth_erase_ref(NEW.actor_id,b,'url',NULL,r.post_url);
 END LOOP;
 FOR r IN SELECT provider_post_id AS ref,'publish' AS kind FROM social_publish_jobs WHERE actor_id=NEW.actor_id AND work_item_id=NEW.id
  UNION SELECT e.value->>'url','url' FROM social_publish_jobs j,jsonb_each(j.results) e WHERE j.actor_id=NEW.actor_id AND j.work_item_id=NEW.id
  UNION SELECT url,'url' FROM growth_publications WHERE work_item_id=NEW.id LOOP
  PERFORM growth_erase_ref(NEW.actor_id,b,r.kind,NULL,r.ref);
 END LOOP;
 pubs:=ARRAY(SELECT id FROM growth_publications WHERE work_item_id=NEW.id ORDER BY id FOR UPDATE);
 UPDATE growth_lessons SET source_deleted=true,revision=revision+1,updated_at=clock_timestamp()
  WHERE id IN (SELECT lesson_id FROM growth_tries WHERE publication_id=ANY(pubs)) AND NOT source_deleted;
 UPDATE growth_tries SET source_deleted=true,basis='{}',revision=revision+1,updated_at=clock_timestamp() WHERE publication_id=ANY(pubs);
 -- The next step itself is gone: the change was never tried there and can be planned again.
 UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp()
  WHERE state='accepted' AND (target_work_item_id=NEW.id OR target_slot_id IN (SELECT id FROM growth_plan_slots WHERE work_item_id=NEW.id));
 UPDATE growth_tries SET target_work_item_id=NULL WHERE target_work_item_id=NEW.id;
 UPDATE growth_plan_slots SET state='removed',work_item_id=NULL,title=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE work_item_id=NEW.id;
 DELETE FROM growth_publications WHERE id=ANY(pubs);
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS growth_work_deleted ON public.artifact_projects;
CREATE TRIGGER growth_work_deleted AFTER UPDATE OF content_deleted_at ON public.artifact_projects FOR EACH ROW
 WHEN (OLD.content_deleted_at IS NULL AND NEW.content_deleted_at IS NOT NULL) EXECUTE FUNCTION public.growth_work_deleted();

-- ---------------------------------------------------------------- commands: (actor, input of the contract) -> ids and versions
CREATE OR REPLACE FUNCTION public.growth_accept_goals(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,'accept_goals'); b uuid:=(p->>'businessId')::uuid; st jsonb:=p->'stage'; s growth_stages; today date;
 starts date:=(st->>'startsOn')::date; tz text:=st->>'timeZone'; open_week integer; g jsonb; old growth_goals; w integer[]; positioning uuid; made jsonb:='[]';
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF starts IS NULL OR tz IS NULL OR jsonb_typeof(p->'goals') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'goals') NOT BETWEEN 1 AND 4 THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 BEGIN today:=(clock_timestamp() AT TIME ZONE tz)::date;
 EXCEPTION WHEN invalid_parameter_value THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END;
 SELECT * INTO s FROM growth_stages WHERE business_id=b AND number=(st->>'number')::int FOR UPDATE;
 IF coalesce(s.revision,0) IS DISTINCT FROM (st->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF s.id IS NULL OR (s.starts_on,s.time_zone) IS DISTINCT FROM (starts,tz) THEN
  -- A stage is set up from today on; once its first day has come its days are fixed, because finished weeks are counted from them.
  IF s.id IS NOT NULL AND (clock_timestamp() AT TIME ZONE s.time_zone)::date>=s.starts_on THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
  IF starts NOT BETWEEN today-1 AND today+60 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF s.id IS NULL AND (st->>'number')::int<>(SELECT coalesce(max(number),0)+1 FROM growth_stages WHERE business_id=b) THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF EXISTS(SELECT 1 FROM growth_stages o WHERE o.business_id=b AND o.id IS DISTINCT FROM s.id AND
    CASE WHEN o.number<(st->>'number')::int THEN o.starts_on+28>starts ELSE starts+28>o.starts_on END)
   OR EXISTS(SELECT 1 FROM growth_plan_slots WHERE stage_id=s.id AND state<>'removed' AND planned_on NOT BETWEEN starts AND starts+27) THEN
   PERFORM growth_refuse('GROWTH_STAGE_OVERLAP'); END IF;
 END IF;
 open_week:=CASE WHEN today<starts THEN 1 ELSE LEAST(5,(today-starts)/7+1) END;
 IF open_week>4 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
 IF s.id IS NULL THEN
  INSERT INTO growth_stages(actor_id,business_id,number,starts_on,time_zone) VALUES(a,b,(st->>'number')::int,starts,tz) RETURNING * INTO s;
 ELSE
  UPDATE growth_stages SET starts_on=starts,time_zone=tz,revision=revision+1,updated_at=clock_timestamp() WHERE id=s.id RETURNING * INTO s;
 END IF;
 FOR g IN SELECT * FROM jsonb_array_elements(p->'goals') LOOP
  SELECT * INTO old FROM growth_goals WHERE stage_id=s.id AND platform=g->>'platform' ORDER BY version DESC LIMIT 1;
  IF coalesce(old.version,0) IS DISTINCT FROM (g->>'expectedVersion')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  w:=ARRAY(SELECT x::integer FROM jsonb_array_elements_text(g->'weeks') WITH ORDINALITY t(x,n) ORDER BY n);
  IF cardinality(w)<>4 OR 0>ANY(w) OR (old.id IS NULL AND 0=ALL(w)) THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
  FOR i IN 1..open_week-1 LOOP
   IF w[i]<>coalesce(old.weeks[i],0) THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
  END LOOP;
  positioning:=(g->>'positioningVersionId')::uuid;
  IF positioning IS NOT NULL AND NOT EXISTS(SELECT 1 FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id AND ap.actor_id=a
    WHERE v.id=positioning AND (EXISTS(SELECT 1 FROM opc_businesses o WHERE o.id=b AND o.current_source_version_id=v.id)
     OR EXISTS(SELECT 1 FROM opc_drafts d JOIN opc_draft_businesses db ON db.draft_id=d.draft_id WHERE d.project_id=v.project_id AND db.business_id=b))) THEN
   PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  INSERT INTO growth_goals(actor_id,business_id,stage_id,platform,version,weeks,source,positioning_version_id)
  VALUES(a,b,s.id,g->>'platform',coalesce(old.version,0)+1,w,g->>'source',positioning) RETURNING * INTO old;
  made:=made||jsonb_build_object('id',old.id,'platform',old.platform,'version',old.version);
 END LOOP;
 RETURN growth_done(a,p,'accept_goals',jsonb_build_object('stageId',s.id,'revision',s.revision,'goals',made));
END $$;

CREATE OR REPLACE FUNCTION public.growth_save_slots(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,'save_slots'); b uuid:=(p->>'businessId')::uuid; s growth_stages; x jsonb; f jsonb; sl growth_plan_slots; plats text[];
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 SELECT * INTO s FROM growth_stages WHERE id=(p->>'stageId')::uuid AND business_id=b FOR UPDATE;
 IF s.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF s.plan_revision IS DISTINCT FROM (p->>'expectedPlanRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF (clock_timestamp() AT TIME ZONE s.time_zone)::date>=s.starts_on+28 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
 IF jsonb_typeof(p->'changes') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'changes') NOT BETWEEN 1 AND 100 THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 FOR x IN SELECT * FROM jsonb_array_elements(p->'changes') LOOP
  f:=x->'slot';plats:=ARRAY(SELECT jsonb_array_elements_text(f->'platforms') ORDER BY 1);
  SELECT * INTO sl FROM growth_plan_slots WHERE id=(x->>'slotId')::uuid;
  IF x->>'op' IN ('add','edit') AND ((f->>'plannedOn')::date BETWEEN s.starts_on AND s.starts_on+27) IS NOT TRUE THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF x->>'op'='add' THEN
   IF sl.id IS NOT NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   INSERT INTO growth_plan_slots(id,actor_id,business_id,stage_id,platforms,planned_on,direction,title)
   VALUES((x->>'slotId')::uuid,a,b,s.id,plats,(f->>'plannedOn')::date,f->>'direction',f->>'title');
   CONTINUE;
  END IF;
  IF sl.id IS NULL OR sl.stage_id<>s.id THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  -- A slot with a work can still move to another day; everything else about it is the work's now.
  IF sl.state='taken' AND (x->>'op'<>'edit' OR (plats,f->>'direction',f->>'title') IS DISTINCT FROM (sl.platforms,sl.direction,sl.title)) THEN
   PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
  IF (CASE x->>'op' WHEN 'edit' THEN sl.state NOT IN ('open','taken') WHEN 'skip' THEN sl.state<>'open'
    WHEN 'reopen' THEN sl.state<>'skipped' ELSE true END) THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF x->>'op'='edit' THEN
   UPDATE growth_plan_slots SET platforms=plats,planned_on=(f->>'plannedOn')::date,direction=f->>'direction',title=f->>'title',
    revision=revision+1,updated_at=clock_timestamp() WHERE id=sl.id;
   -- An open step that no longer goes to that platform cannot test its change either. In a taken one the change belongs to the work,
   -- which may go to more platforms than were planned; moving it to another day leaves the change alone.
   UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp()
    WHERE sl.state='open' AND target_slot_id=sl.id AND state='accepted' AND platform<>ALL(plats);
  ELSE
   UPDATE growth_plan_slots SET state=CASE x->>'op' WHEN 'skip' THEN 'skipped' ELSE 'open' END,revision=revision+1,updated_at=clock_timestamp() WHERE id=sl.id;
   -- A skipped step tries nothing: the accepted change is free for another one.
   UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp() WHERE target_slot_id=sl.id AND state='accepted';
  END IF;
 END LOOP;
 IF (SELECT count(*) FROM growth_plan_slots WHERE stage_id=s.id)>200 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 UPDATE growth_stages SET plan_revision=plan_revision+1,updated_at=clock_timestamp() WHERE id=s.id RETURNING * INTO s;
 RETURN growth_done(a,p,'save_slots',jsonb_build_object('stageId',s.id,'planRevision',s.plan_revision));
END $$;

CREATE OR REPLACE FUNCTION public.growth_take_slot(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,'take_slot'); b uuid:=(p->>'businessId')::uuid; sl growth_plan_slots; w uuid;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 w:=growth_work(a,b,(p->>'workItemId')::uuid);
 SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b FOR UPDATE;
 IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF sl.state='taken' AND sl.work_item_id=w THEN NULL;
 ELSE
  IF sl.state='taken' THEN PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
  IF sl.state<>'open' OR sl.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF EXISTS(SELECT 1 FROM growth_plan_slots WHERE work_item_id=w) THEN PERFORM growth_refuse('GROWTH_WORK_PLANNED'); END IF;
  IF EXISTS(SELECT 1 FROM growth_tries WHERE target_slot_id=sl.id AND state='accepted')
   AND EXISTS(SELECT 1 FROM growth_tries WHERE target_work_item_id=w AND state='accepted') THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
  -- The same rule as when advice is accepted: the reviewed work itself, or one already out there, cannot be the next step.
  IF EXISTS(SELECT 1 FROM growth_tries t JOIN growth_publications g ON g.work_item_id=w AND g.platform=t.platform AND g.state IN ('published','unknown')
    WHERE t.target_slot_id=sl.id AND t.state='accepted') THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  UPDATE growth_plan_slots SET state='taken',work_item_id=w,revision=revision+1,updated_at=clock_timestamp() WHERE id=sl.id RETURNING * INTO sl;
  -- The change planned for this step goes with the work that takes it, and the other way round.
  UPDATE growth_tries SET target_work_item_id=w,target_slot_id=sl.id,revision=revision+1,updated_at=clock_timestamp()
   WHERE state='accepted' AND (target_slot_id=sl.id OR target_work_item_id=w);
 END IF;
 RETURN growth_done(a,p,'take_slot',jsonb_build_object('slotId',sl.id,'revision',sl.revision,'workItemId',w));
END $$;

CREATE OR REPLACE FUNCTION public.growth_record_publication(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,'record_publication'); b uuid:=(p->>'businessId')::uuid; j social_publish_jobs; c social_connections; w uuid;
 content uuid:=(p->>'contentVersionId')::uuid; at timestamptz:=(p->>'publishedAt')::timestamptz; ids uuid[]; one uuid;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF p->>'source'='job' THEN
  SELECT * INTO j FROM social_publish_jobs WHERE id=(p->>'jobId')::uuid AND actor_id=a AND business_id=b;
  IF j.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  -- A job that sent something other than a work has no place in the loop.
  IF j.work_item_id IS NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  w:=growth_work(a,b,j.work_item_id);
 ELSIF p->>'source'='manual' THEN w:=growth_work(a,b,(p->>'workItemId')::uuid);
 ELSE PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF content IS NOT NULL AND NOT EXISTS(SELECT 1 FROM opc_content_versions WHERE id=content AND actor_id=a AND work_item_id=w AND erased_at IS NULL) THEN
  PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF j.id IS NOT NULL THEN
  SELECT * INTO j FROM social_publish_jobs WHERE id=j.id FOR UPDATE;
  INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,connection_id,job_id,content_version_id,source,state)
  SELECT a,b,w,t->>'platform',(SELECT id FROM social_connections WHERE id=(t->>'connectionId')::uuid),j.id,content,'job','pending'
  FROM jsonb_array_elements(j.targets) t WHERE t->>'platform' IN ('instagram','tiktok','youtube','x')
  ON CONFLICT(job_id,platform) DO UPDATE SET content_version_id=coalesce(growth_publications.content_version_id,EXCLUDED.content_version_id);
  PERFORM growth_sync_job(j);
  ids:=ARRAY(SELECT id FROM growth_publications WHERE job_id=j.id ORDER BY platform);
  IF cardinality(ids)=0 THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 ELSE
  SELECT * INTO c FROM social_connections WHERE id=(p->>'connectionId')::uuid AND actor_id=a AND business_id=b AND role='own'
   AND status IN ('connected','reauth_required','quarantined') FOR SHARE;
  IF c.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF c.platform NOT IN ('instagram','tiktok','youtube','x') THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
  IF at IS NULL OR at>clock_timestamp()+interval '5 minutes' OR at<'2005-01-01' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- The same link, or without one the same moment, is the same publication however often it is said.
  SELECT id INTO one FROM growth_publications WHERE work_item_id=w AND platform=c.platform
   AND CASE WHEN p->>'url' IS NULL THEN published_at=at ELSE url=p->>'url' END ORDER BY created_at LIMIT 1;
  IF one IS NULL THEN
   IF p->>'url' IS NOT NULL AND growth_post_marked(a,c.platform,NULL,NULL,p->>'url') THEN PERFORM growth_refuse('GROWTH_POST_DELETED'); END IF;
   IF EXISTS(SELECT 1 FROM growth_publications WHERE business_id=b AND platform=c.platform AND url=p->>'url')
    THEN PERFORM growth_refuse('GROWTH_POST_TAKEN'); END IF;
   INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,connection_id,content_version_id,source,state,published_at,url)
   VALUES(a,b,w,c.platform,c.id,content,'manual','published',at,p->>'url') RETURNING id INTO one;
   PERFORM growth_match(one);
  END IF;
  ids:=ARRAY[one];
 END IF;
 RETURN growth_done(a,p,'record_publication',jsonb_build_object('publications',(SELECT jsonb_agg(jsonb_build_object('id',id,'platform',platform,
  'revision',revision,'state',state) ORDER BY platform) FROM growth_publications WHERE id=ANY(ids))));
END $$;

CREATE OR REPLACE FUNCTION public.growth_attach_post(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,'attach_post'); b uuid:=(p->>'businessId')::uuid; g growth_publications; s social_posts; c social_connections;
 other uuid; why text:=nullif(btrim(p->>'reason'),'');
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF p->>'postId' IS NOT NULL THEN
  SELECT * INTO s FROM social_posts WHERE id=(p->>'postId')::uuid AND actor_id=a FOR UPDATE;
  SELECT * INTO c FROM social_connections WHERE id=s.connection_id AND actor_id=a AND business_id=b AND role='own';
 END IF;
 SELECT * INTO g FROM growth_publications WHERE id=(p->>'publicationId')::uuid AND business_id=b FOR UPDATE;
 IF g.id IS NULL OR (p->>'postId' IS NOT NULL AND (s.id IS NULL OR c.id IS NULL)) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF g.post_id IS NOT NULL AND g.post_id IS DISTINCT FROM s.id AND why IS NULL THEN PERFORM growth_refuse('GROWTH_REASON_REQUIRED'); END IF;
 IF s.id IS NULL THEN
  UPDATE growth_publications SET post_id=NULL,auto_match=false,post_reason=why,revision=revision+1,updated_at=clock_timestamp()
  WHERE id=g.id RETURNING * INTO g;
 ELSIF g.post_id IS DISTINCT FROM s.id THEN
  IF s.work_erased THEN PERFORM growth_refuse('GROWTH_POST_DELETED'); END IF;
  -- The same connected account; a new connection of the same platform only when the old one is gone.
  IF c.platform<>g.platform OR (c.id<>g.connection_id AND EXISTS(SELECT 1 FROM social_connections WHERE id=g.connection_id AND status<>'deleting')) THEN
   PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
  IF g.state NOT IN ('published','unknown') THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
  SELECT id INTO other FROM growth_publications WHERE post_id=s.id FOR UPDATE;
  IF (other IS NOT NULL OR s.work_item_id<>g.work_item_id) AND why IS NULL THEN PERFORM growth_refuse('GROWTH_POST_TAKEN'); END IF;
  UPDATE growth_publications SET post_id=NULL,auto_match=false,post_reason=why,revision=revision+1,updated_at=clock_timestamp() WHERE id=other;
  IF s.work_item_id<>g.work_item_id THEN UPDATE social_posts SET work_item_id=NULL,updated_at=clock_timestamp() WHERE id=s.id; END IF;
  UPDATE growth_publications SET post_id=s.id,connection_id=c.id,state='published',published_at=coalesce(published_at,s.posted_at,clock_timestamp()),
   post_reason=why,revision=revision+1,updated_at=clock_timestamp() WHERE id=g.id RETURNING * INTO g;
 END IF;
 RETURN growth_done(a,p,'attach_post',jsonb_build_object('publicationId',g.id,'revision',g.revision,'postId',g.post_id,'movedFrom',other));
END $$;

CREATE OR REPLACE FUNCTION public.growth_decide_review(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,'decide_review'); b uuid:=(p->>'businessId')::uuid; g growth_publications; sl growth_plan_slots; w uuid; l uuid;
 accepted boolean:=p->>'decision'='accepted'; said text; t growth_tries; target uuid:=(p#>>'{target,id}')::uuid;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF accepted IS NULL OR accepted<>(target IS NOT NULL) OR (NOT accepted AND p->>'lessonId' IS NOT NULL)
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT * INTO g FROM growth_publications WHERE id=(p->>'publicationId')::uuid AND business_id=b FOR UPDATE;
 IF g.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.state<>'published' THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
 -- The advice outlives the work, so it must not carry the work's title.
 IF EXISTS(SELECT 1 FROM (SELECT title FROM opc_item_edits WHERE work_item_id=g.work_item_id UNION SELECT work_title FROM artifact_projects
  WHERE id=g.work_item_id
   UNION SELECT title FROM growth_plan_slots WHERE work_item_id=g.work_item_id) x WHERE char_length(title)>=4 AND position(title IN p->>'change')>0) THEN
  PERFORM growth_refuse('GROWTH_TEXT_NAMES_WORK'); END IF;
 IF accepted THEN
  IF p#>>'{target,kind}'='slot' THEN
   SELECT * INTO sl FROM growth_plan_slots WHERE id=target AND business_id=b FOR UPDATE;
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state NOT IN ('open','taken') THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF g.platform<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
   w:=sl.work_item_id;
  ELSE
   w:=growth_work(a,b,target);
   SELECT * INTO sl FROM growth_plan_slots WHERE work_item_id=w FOR UPDATE;
  END IF;
  IF w=g.work_item_id THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- Advice can only be carried out by something that is not out yet.
  IF EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND platform=g.platform AND state IN ('published','unknown'))
   THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  IF EXISTS(SELECT 1 FROM growth_tries WHERE state='accepted' AND (target_slot_id=sl.id OR target_work_item_id=w
    OR (publication_id=g.id AND variable=p->>'variable'))) THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
  l:=(p->>'lessonId')::uuid;
  IF l IS NULL THEN
   INSERT INTO growth_lessons(id,actor_id,business_id,platform,statement,origin) VALUES(gen_random_uuid(),a,b,g.platform,p->>'change',
    'review') RETURNING id INTO l;
  ELSE
   SELECT statement INTO said FROM growth_lessons WHERE id=l AND business_id=b AND (platform IS NULL OR platform=g.platform);
   IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   -- A lesson is only tested again by the very same change; anything else is another lesson.
   IF said IS DISTINCT FROM p->>'change' OR EXISTS(SELECT 1 FROM growth_tries WHERE lesson_id=l AND variable IS DISTINCT FROM p->>'variable') THEN
    PERFORM growth_refuse('GROWTH_LESSON_DIFFERS'); END IF;
  END IF;
 END IF;
 INSERT INTO growth_tries(actor_id,business_id,platform,publication_id,variable,change,metric,basis,state,target_slot_id,target_work_item_id,lesson_id)
 VALUES(a,b,g.platform,g.id,p->>'variable',p->>'change',p->>'metric',p->'basis',p->>'decision',sl.id,w,l) RETURNING * INTO t;
 RETURN growth_done(a,p,'decide_review',jsonb_build_object('tryId',t.id,'revision',t.revision,'lessonId',l,'targetSlotId',sl.id,'targetWorkItemId',w));
END $$;

CREATE OR REPLACE FUNCTION public.growth_settle_try(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,
 'settle_try'); b uuid:=(p->>'businessId')::uuid; t growth_tries; g growth_publications; r jsonb:=p->'result'; o text:=p#>>'{result,outcome}';
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 SELECT * INTO t FROM growth_tries WHERE id=(p->>'tryId')::uuid AND business_id=b FOR UPDATE;
 IF t.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF t.state<>'accepted' THEN PERFORM growth_refuse('GROWTH_TRY_CLOSED'); END IF;
 IF t.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF r->>'kind'='withdrawn' THEN
  UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
 ELSE
  IF r->>'kind' IS DISTINCT FROM 'settled' OR o IS NULL OR (r->>'carriedOut')::boolean IS NULL OR (o<>'insufficient' AND NOT (r->>'carriedOut')::boolean) THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF r->>'publicationId' IS NOT NULL THEN
   SELECT * INTO g FROM growth_publications WHERE id=(r->>'publicationId')::uuid AND business_id=b FOR UPDATE;
   IF g.id IS NULL OR g.work_item_id IS DISTINCT FROM t.target_work_item_id THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF g.platform<>t.platform THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
  END IF;
  -- Better, same or worse needs the next work's own numbers on the same platform; without them the only honest result is "insufficient".
  -- A pretend publish proves nothing, whatever numbers it carries.
  IF o<>'insufficient' AND (g.id IS NULL OR g.simulated OR g.state<>'published' OR NOT EXISTS(SELECT 1 FROM social_metric_snapshots m WHERE m.post_id=g.post_id
    AND m.metrics ? CASE WHEN g.platform='x' THEN 'impressions' ELSE 'views' END)) THEN PERFORM growth_refuse('GROWTH_NO_DATA'); END IF;
  -- One real publication is one sample, however many decisions name it.
  IF o<>'insufficient' AND EXISTS(SELECT 1 FROM growth_tries WHERE result_publication_id=g.id AND state='settled' AND outcome<>'insufficient')
   THEN PERFORM growth_refuse('GROWTH_RESULT_COUNTED'); END IF;
  UPDATE growth_tries SET state='settled',outcome=o,carried_out=(r->>'carriedOut')::boolean,result_publication_id=g.id,revision=revision+1,
   updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
  UPDATE growth_lessons SET better=better+(o='better')::int,same=same+(o='same')::int,worse=worse+(o='worse')::int,revision=revision+1,
   updated_at=clock_timestamp() WHERE id=t.lesson_id AND o<>'insufficient';
 END IF;
 RETURN growth_done(a,p,'settle_try',jsonb_build_object('tryId',t.id,'revision',t.revision,'state',t.state,'lessonId',t.lesson_id));
END $$;

CREATE OR REPLACE FUNCTION public.growth_save_lesson(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,
 'save_lesson'); b uuid:=(p->>'businessId')::uuid; x jsonb:=p->'change'; k uuid:=(p#>>'{change,lessonId}')::uuid; l growth_lessons;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 SELECT * INTO l FROM growth_lessons WHERE id=k FOR UPDATE;
 IF x->>'op'='add' THEN
  IF k IS NULL OR l.id IS NOT NULL OR (SELECT count(*) FROM growth_lessons WHERE business_id=b)>=200 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  INSERT INTO growth_lessons(id,actor_id,business_id,platform,statement,origin,choice) VALUES(k,a,b,x->>'platform',x->>'statement','user',
   'on') RETURNING * INTO l;
 ELSE
  IF l.id IS NULL OR l.business_id<>b THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF l.revision IS DISTINCT FROM (x->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  -- What was tested is this very sentence: another sentence starts its own count as another lesson.
  IF x->>'op'='edit' AND l.statement IS DISTINCT FROM x->>'statement' AND (l.better+l.same+l.worse>0
    OR EXISTS(SELECT 1 FROM growth_tries WHERE lesson_id=k AND state IN ('accepted','settled'))) THEN PERFORM growth_refuse('GROWTH_LESSON_TESTED'); END IF;
  IF x->>'op'='edit' THEN UPDATE growth_lessons SET statement=x->>'statement',revision=revision+1,updated_at=clock_timestamp() WHERE id=k RETURNING * INTO l;
  ELSIF x->>'op'='choose' THEN UPDATE growth_lessons SET choice=x->>'choice',revision=revision+1,updated_at=clock_timestamp() WHERE id=k RETURNING * INTO l;
  ELSIF x->>'op'='remove' THEN DELETE FROM growth_lessons WHERE id=k;
  ELSE PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 END IF;
 RETURN growth_done(a,p,'save_lesson',jsonb_build_object('lessonId',k,'revision',l.revision));
END $$;

-- ---------------------------------------------------------------- reads
CREATE OR REPLACE FUNCTION public.growth_publication_view(g growth_publications) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('id',g.id,'revision',g.revision,'workItemId',g.work_item_id,'platform',g.platform,
  'connectionId',(SELECT id FROM social_connections WHERE id=g.connection_id AND status<>'deleting'),'jobId',g.job_id,'source',g.source,
  'simulated',g.simulated,'contentVersionId',g.content_version_id,'state',g.state,'publishedAt',g.published_at,'url',g.url,'postId',g.post_id)
$$;

CREATE OR REPLACE FUNCTION public.growth_publications_page(a uuid,b uuid,p_cursor uuid,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE at timestamptz; rows jsonb; n integer; last uuid;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT 1 FROM opc_businesses WHERE id=b AND actor_id=a)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF p_cursor IS NOT NULL THEN
  SELECT created_at INTO at FROM growth_publications WHERE id=p_cursor AND business_id=b;
  IF at IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 SELECT coalesce(jsonb_agg(growth_publication_view(x) ORDER BY x.created_at DESC,x.id DESC),'[]'),count(*),(array_agg(x.id ORDER BY x.created_at,x.id))[1]
 INTO rows,n,last FROM (SELECT * FROM growth_publications g WHERE g.business_id=b AND (p_cursor IS NULL OR (g.created_at,g.id)<(at,p_cursor))
  ORDER BY g.created_at DESC,g.id DESC LIMIT p_limit) x;
 RETURN jsonb_build_object('rows',rows,'nextCursor',CASE WHEN n=p_limit THEN last END);
END $$;

-- Everything the pages and the coach need, read at one moment (contract section 2). It writes nothing and takes no locks.
CREATE OR REPLACE FUNCTION public.growth_summary(a uuid,b uuid,p_from date DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s growth_stages; tz text; today date; since date; days jsonb; undated jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT 1 FROM opc_businesses WHERE id=b AND actor_id=a)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- The stage of today; else the next one; else the last one.
 SELECT x.* INTO s FROM (SELECT g.*,(now() AT TIME ZONE g.time_zone)::date AS t FROM growth_stages g WHERE g.business_id=b) x
 ORDER BY CASE WHEN x.t BETWEEN x.starts_on AND x.starts_on+27 THEN 0 WHEN x.t<x.starts_on THEN 1 ELSE 2 END,
  CASE WHEN x.t<x.starts_on THEN x.number ELSE -x.number END LIMIT 1;
 tz:=coalesce(s.time_zone,'UTC');today:=(now() AT TIME ZONE tz)::date;
 since:=GREATEST(coalesce(p_from,LEAST(s.starts_on,date_trunc('month',today)::date),date_trunc('month',today)::date),today-400);
 WITH own AS (
  SELECT DISTINCT ON (c.platform,p.platform_post_id) c.platform,coalesce(p.post_url,p.platform_post_id) AS link,(p.posted_at AT TIME ZONE tz)::date AS on_day,
   (SELECT m.metrics->>CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END FROM social_metric_snapshots m WHERE m.post_id=p.id
     AND m.metrics ? CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END ORDER BY m.captured_on DESC LIMIT 1)::numeric AS value,p.source
  FROM social_connections c JOIN social_posts p ON p.connection_id=c.id
  WHERE c.business_id=b AND c.actor_id=a AND c.role='own' AND c.platform IN ('instagram','tiktok','youtube','x') AND NOT p.work_erased
   AND (p.posted_at IS NULL OR p.posted_at>=(since-1)::timestamp AT TIME ZONE 'UTC')
   -- A pretend publish of a test site is never an actual.
   AND NOT EXISTS(SELECT 1 FROM growth_publications g WHERE g.post_id=p.id AND g.simulated)
  ORDER BY c.platform,p.platform_post_id,p.source='manual',p.updated_at DESC
 ), posts AS (SELECT DISTINCT ON (platform,link) * FROM own ORDER BY platform,link,source='manual',value DESC NULLS LAST)
 SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'metric',CASE WHEN platform='x' THEN 'impressions' ELSE 'views' END,'on',on_day,
    'posts',n,'unread',unread,'value',total) ORDER BY on_day,platform),'[]')
   FROM (SELECT platform,on_day,count(*) AS n,count(*) FILTER (WHERE value IS NULL) AS unread,sum(value) AS total FROM posts
    WHERE on_day>=since GROUP BY platform,on_day) d),
  (SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'posts',n) ORDER BY platform),'[]')
   FROM (SELECT platform,count(*) AS n FROM posts WHERE on_day IS NULL GROUP BY platform) u)
 INTO days,undated;
 RETURN jsonb_build_object('contractVersion',1,'businessId',b,'asOf',now(),'today',today,
  'stage',CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id',s.id,'number',s.number,'startsOn',s.starts_on,'timeZone',s.time_zone,
   'revision',s.revision,'planRevision',s.plan_revision) END,
  'goals',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'platform',g.platform,'version',g.version,'weeks',to_jsonb(g.weeks),'source',g.source,
    'positioningVersionId',g.positioning_version_id,'confirmedAt',g.confirmed_at) ORDER BY g.platform),'[]')
   FROM (SELECT DISTINCT ON (platform) * FROM growth_goals WHERE stage_id=s.id ORDER BY platform,version DESC) g),
  'slots',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platforms',to_jsonb(l.platforms),'plannedOn',l.planned_on,
    'direction',l.direction,'title',l.title,'state',l.state,'workItemId',l.work_item_id) ORDER BY l.planned_on,l.id),'[]')
   FROM growth_plan_slots l WHERE l.stage_id=s.id),
  'days',days,'daysFrom',since,'undated',undated,
  'connections',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'platform',c.platform,'status',c.status,'lastSuccessAt',c.last_success_at,
    -- The last day that was over when the account was read to its end. None while older posts are still being read page by page.
    'readThrough',CASE WHEN c.refresh_cursor IS NULL THEN (c.last_success_at AT TIME ZONE tz)::date-1 END)
    ORDER BY c.platform,c.id),'[]') FROM social_connections c WHERE c.business_id=b AND c.actor_id=a AND c.role='own' AND c.status<>'deleting'
    AND c.platform IN ('instagram','tiktok','youtube','x')),
  'publications',(SELECT coalesce(jsonb_agg(growth_publication_view(x) ORDER BY x.created_at DESC,x.id DESC),'[]')
   FROM (SELECT * FROM growth_publications g WHERE g.business_id=b ORDER BY g.created_at DESC,g.id DESC LIMIT 200) x),
  -- Sent (or perhaps sent) without numbers yet: over all publications, not only the newest ones above. "on" is null while nobody can confirm it.
  'waiting',(SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'on',on_day,'publications',n) ORDER BY platform,on_day),'[]')
   FROM (SELECT platform,CASE WHEN state='published' THEN (published_at AT TIME ZONE tz)::date END AS on_day,count(*) AS n FROM growth_publications
    WHERE business_id=b AND NOT simulated AND post_id IS NULL AND (state='unknown' OR (state='published' AND published_at>=since::timestamp AT TIME ZONE tz))
    GROUP BY 1,2) w),
  'tries',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'revision',t.revision,'platform',t.platform,'variable',t.variable,'change',t.change,
    'metric',t.metric,'state',t.state,'sourceDeleted',t.source_deleted,'publicationId',t.publication_id,'targetSlotId',t.target_slot_id,
    'targetWorkItemId',t.target_work_item_id,'lessonId',t.lesson_id,'outcome',t.outcome,'decidedAt',t.decided_at) ORDER BY t.decided_at DESC,t.id),'[]')
   FROM (SELECT * FROM growth_tries WHERE business_id=b ORDER BY state='accepted' DESC,decided_at DESC,id LIMIT 100) t),
  'lessons',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platform',l.platform,'statement',l.statement,'origin',l.origin,
    'choice',l.choice,'better',l.better,'same',l.same,'worse',l.worse,'sourceDeleted',l.source_deleted) ORDER BY l.updated_at DESC,l.id),'[]')
   FROM (SELECT * FROM growth_lessons WHERE business_id=b ORDER BY updated_at DESC,id LIMIT 200) l));
END $$;

-- Account erasure removes these rows first and does not finish while one is left.
CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_scrub(a uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n integer; total integer:=0; t text;
BEGIN
 PERFORM account_erasure_assert_closed(a);
 -- GROWTH-LOOP: goals, plans, lessons and what links them hold no money and no provider state, so they go at once instead of
 -- waiting for the brand row.
 FOREACH t IN ARRAY ARRAY['growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
  'growth_requests','growth_erased_posts'] LOOP
  EXECUTE format('DELETE FROM public.%I WHERE actor_id=$1',t) USING a;
  GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 END LOOP;
 -- Posts and snapshots go first through the prune loop; detach retained rows from the brand now. Deletion is a new
 -- cleanup episode (as in publish_monitor_disconnect): it must not inherit an exhausted takeover-disconnect retry count.
 UPDATE social_connections SET status='deleting',business_id=NULL,account_project_id=NULL,display_hint=NULL,
  profile_ref=NULL,consent_read=false,consent_auto_track=false,consent_publish=false,refresh_id=NULL,
  refresh_cursor=NULL,lease_owner=NULL,lease_expires_at=NULL,deletion_attempts=0,deletion_error=NULL,
  updated_at=clock_timestamp()
 WHERE actor_id=a AND provider_account_id IS NOT NULL AND status<>'deleting';
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_publish_jobs SET business_id=NULL,work_item_id=NULL,caption_preview=NULL,updated_at=clock_timestamp()
 WHERE actor_id=a AND state IN ('claimed','dispatching','scheduled','unknown')
  AND (business_id IS NOT NULL OR work_item_id IS NOT NULL OR caption_preview IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_connect_requests SET business_id=NULL,target_account_project_id=NULL
 WHERE actor_id=a AND (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
   OR created_at>clock_timestamp()-interval '30 days')
  AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 RETURN total;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_remaining(a uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT (SELECT count(*) FROM social_monitor_settings WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_runs WHERE actor_id=a)
 +(SELECT count(*) FROM social_metric_snapshots WHERE actor_id=a)
 +(SELECT count(*) FROM social_posts WHERE actor_id=a)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NULL)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NOT NULL
   AND (status<>'deleting' OR business_id IS NOT NULL))
 +(SELECT count(*) FROM social_publish_jobs WHERE actor_id=a
   AND (state NOT IN ('claimed','dispatching','scheduled','unknown') OR business_id IS NOT NULL OR caption_preview IS NOT NULL))
 +(SELECT count(*) FROM social_connect_requests WHERE actor_id=a
   AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL
    OR NOT (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
     OR created_at>clock_timestamp()-interval '30 days')))
 -- 0457: removed with their posts, review runs and brands (ON DELETE CASCADE); counted so erasure waits for them.
 +(SELECT count(*) FROM social_post_facts WHERE actor_id=a)
 +(SELECT count(*) FROM social_post_diagnostics WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_experiments WHERE actor_id=a)
 +(SELECT count(*) FROM social_coach_profiles WHERE actor_id=a)
 -- GROWTH-LOOP: removed by publish_monitor_erasure_scrub.
 +(SELECT count(*) FROM growth_stages WHERE actor_id=a)+(SELECT count(*) FROM growth_goals WHERE actor_id=a)
 +(SELECT count(*) FROM growth_plan_slots WHERE actor_id=a)+(SELECT count(*) FROM growth_publications WHERE actor_id=a)
 +(SELECT count(*) FROM growth_tries WHERE actor_id=a)+(SELECT count(*) FROM growth_lessons WHERE actor_id=a)
 +(SELECT count(*) FROM growth_requests WHERE actor_id=a)+(SELECT count(*) FROM growth_erased_posts WHERE actor_id=a)
$$;

DO $$ DECLARE f regprocedure; BEGIN
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'growth\_%' LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.growth_accept_goals(uuid,jsonb),public.growth_save_slots(uuid,jsonb),public.growth_take_slot(uuid,jsonb),
 public.growth_record_publication(uuid,jsonb),public.growth_attach_post(uuid,jsonb),public.growth_decide_review(uuid,jsonb),
 public.growth_settle_try(uuid,jsonb),public.growth_save_lesson(uuid,jsonb),public.growth_summary(uuid,uuid,date),
 public.growth_publications_page(uuid,uuid,uuid,integer) TO service_role;
COMMIT;
