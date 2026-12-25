-- Apply after private_sessions_schema.sql. Keep the original lessons and words
-- as a record of each import. One study word can occur in many lessons.
-- The prior quota migration can stay in place for older Edge Function versions.

-- Supabase projects can install citext in either public or extensions.
-- Avoid resolving the citext type in a SECURITY DEFINER search path.
create or replace function public.has_private_session_access()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.private_session_access a
    where a.active and lower(a.email::text) = lower(nullif(auth.jwt() ->> 'email', ''))
  );
$$;

create unique index if not exists user_languages_id_owner_idx
  on public.user_languages(id, user_id);

create table public.study_words (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  user_language_id uuid not null,
  source_word text not null check (length(btrim(source_word)) > 0 and length(source_word) <= 128),
  normalized_word text not null check (length(btrim(normalized_word)) > 0 and length(normalized_word) <= 128),
  translation_language text not null default 'English'
    check (length(btrim(translation_language)) > 0 and length(translation_language) <= 64),
  definition text check (length(btrim(definition)) > 0 and length(definition) <= 500),
  part_of_speech text check (length(part_of_speech) <= 64),
  difficulty smallint check (difficulty between 1 and 5),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (user_language_id, user_id) references public.user_languages(id, user_id) on delete cascade,
  unique (user_id, user_language_id, translation_language, normalized_word),
  unique (id, user_id)
);

create table public.study_grammar (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  word_id uuid not null,
  kind text not null check (length(kind) between 1 and 64),
  options jsonb not null default '{}' check (jsonb_typeof(options) = 'object' and octet_length(options::text) <= 2048),
  content_json jsonb not null check (jsonb_typeof(content_json) = 'object' and octet_length(content_json::text) <= 65536),
  created_at timestamptz not null default now(),
  foreign key (word_id, user_id) references public.study_words(id, user_id) on delete cascade,
  unique (word_id, kind, options)
);

alter table public.study_words enable row level security;
alter table public.study_grammar enable row level security;
revoke all on public.study_words, public.study_grammar from public, anon, authenticated;
grant select, insert, delete on public.study_words to authenticated;
grant update (definition, part_of_speech, difficulty, reviewed_at) on public.study_words to authenticated;
grant select on public.study_grammar to authenticated;
grant select, insert, update on public.study_grammar to service_role;

create policy "Approved learners manage their own vocabulary"
on public.study_words for all to authenticated
using (public.owned_by_current_user_with_private_session_access(user_id))
with check (public.owned_by_current_user_with_private_session_access(user_id));

create policy "Approved learners read their own grammar"
on public.study_grammar for select to authenticated
using (public.owned_by_current_user_with_private_session_access(user_id));

-- Old imports attached whole sentence translations to each component word.
-- Trust only standalone, translated source lines. Keep the newest available
-- definition for each language pair and leave uncertain meanings unset.
with standalone as (
  select distinct on (s.material_id, lower(btrim(s.source_text)))
    s.user_id, s.material_id, lower(btrim(s.source_text)) as word,
    btrim(coalesce(nullif(s.translation_text, ''), s.english_text)) as definition
  from public.material_sentences s
  where length(btrim(s.source_text)) between 1 and 128
    and btrim(s.source_text) !~ '[[:space:]]'
    and length(btrim(coalesce(nullif(s.translation_text, ''), s.english_text))) between 1 and 500
  order by s.material_id, lower(btrim(s.source_text)), s.position desc
), candidates as (
  select m.user_id, m.user_language_id, coalesce(nullif(btrim(m.translation_language), ''), 'English') as target,
    w.source_word, w.normalized_word, s.definition, left(w.part_of_speech, 64) as part_of_speech, w.created_at
  from public.material_words w
  join public.language_materials m on m.id = w.material_id and m.user_id = w.user_id
  join public.user_languages l on l.id = m.user_language_id and l.user_id = m.user_id
  left join standalone s on s.material_id = m.id and s.user_id = m.user_id and s.word = lower(w.source_word)
  where length(w.source_word) <= 128 and btrim(w.source_word) <> ''
    and length(w.normalized_word) <= 128 and btrim(w.normalized_word) <> ''
    and length(btrim(m.translation_language)) <= 64
)
insert into public.study_words
  (user_id, user_language_id, translation_language, source_word, normalized_word, definition, part_of_speech, created_at)
select distinct on (user_id, user_language_id, target, normalized_word)
  user_id, user_language_id, target, source_word, normalized_word, definition, part_of_speech, created_at
from candidates
order by user_id, user_language_id, target, normalized_word, (definition is not null) desc, created_at desc;

-- Imported rows and generated content are written only by the bounded import
-- function or the authenticated Edge Function. Existing SELECT policies apply.
revoke all on public.language_materials, public.material_sentences, public.material_words,
  public.generated_study_sessions from public, anon, authenticated;
grant select on public.language_materials, public.material_sentences, public.material_words,
  public.generated_study_sessions to authenticated;
grant select, insert on public.generated_study_sessions to service_role;

create or replace function public.import_study_material(
  p_language_id uuid, p_title text, p_translation_language text,
  p_text text, p_items jsonb, p_words jsonb
) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  learner uuid := auth.uid();
  target text := coalesce(nullif(btrim(p_translation_language), ''), 'English');
  material uuid;
  word_count bigint;
begin
  if learner is null or not public.has_private_session_access() or not exists (
    select 1 from public.user_languages where id = p_language_id and user_id = learner
  ) then
    raise exception 'Select one of your own languages.' using errcode = '42501';
  end if;

  if length(p_title) > 150 or length(target) > 64 or nullif(btrim(p_text), '') is null
    or octet_length(p_text) > 49152
    or jsonb_typeof(p_items) is distinct from 'array' or jsonb_typeof(p_words) is distinct from 'array'
    or jsonb_array_length(p_items) not between 1 and 1200 or jsonb_array_length(p_words) not between 1 and 1200
    or octet_length(p_items::text) > 262144 or octet_length(p_words::text) > 1048576 then
    raise exception 'Use a shorter lesson with up to 48 KiB of text and 1,200 words.' using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_items) item
    where jsonb_typeof(item->'source') is distinct from 'string' or btrim(item->>'source') = ''
      or jsonb_typeof(item->'translation') not in ('string', 'null')
  ) then
    raise exception 'Each line must contain source text.' using errcode = '22023';
  end if;
  if (select sum(octet_length(item->>'source') + coalesce(octet_length(item->>'translation'), 0))
      from jsonb_array_elements(p_items) item) > octet_length(p_text) then
    raise exception 'The submitted lines exceed the size of the lesson.' using errcode = '22023';
  end if;

  select sum(w.frequency) into word_count
  from jsonb_to_recordset(p_words) w(frequency integer, source_word text, definition text)
  having bool_and(coalesce(w.frequency, 0) > 0)
    and sum(octet_length(w.source_word) + coalesce(octet_length(w.definition), 0)) <= octet_length(p_text);
  if word_count is null or word_count > 1200 then
    raise exception 'Use between 1 and 1,200 words.' using errcode = '22023';
  end if;

  insert into public.language_materials
    (user_id, user_language_id, title, translation_language, source_text, source_word_count)
  values (learner, p_language_id, coalesce(nullif(btrim(p_title), ''), 'Private lesson'), target, p_text, word_count)
  returning id into material;

  insert into public.material_sentences (user_id, material_id, position, source_text, translation_text)
  select learner, material, i - 1, item->>'source', nullif(btrim(item->>'translation'), '')
  from jsonb_array_elements(p_items) with ordinality lines(item, i);

  insert into public.material_words
    (user_id, user_language_id, material_id, source_word, normalized_word, translation_text, frequency)
  select learner, p_language_id, material, w.source_word, w.normalized_word,
    nullif(btrim(w.definition), ''), w.frequency
  from jsonb_to_recordset(p_words) w(source_word text, normalized_word text, definition text, frequency integer);

  insert into public.study_words as saved
    (user_id, user_language_id, translation_language, source_word, normalized_word, definition)
  select learner, p_language_id, target, w.source_word, w.normalized_word, w.translation_text
  from public.material_words w where w.material_id = material
  on conflict (user_id, user_language_id, translation_language, normalized_word) do update
    set definition = excluded.definition
    where saved.definition is null and excluded.definition is not null;

  return material;
end;
$$;

revoke all on function public.import_study_material(uuid, text, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.import_study_material(uuid, text, text, text, jsonb, jsonb) to authenticated;

-- Fill missing definitions without overwriting edits made during generation.
create or replace function public.save_study_definitions(
  p_user_id uuid, p_language_id uuid, p_translation_language text, p_words jsonb
) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  filled integer;
begin
  if jsonb_typeof(p_words) is distinct from 'array' or jsonb_array_length(p_words) not between 1 and 20 then
    raise exception 'Supply up to 20 definitions.' using errcode = '22023';
  end if;
  update public.study_words w
    set definition = btrim(d.definition), part_of_speech = coalesce(w.part_of_speech, nullif(btrim(d.part_of_speech), ''))
  from jsonb_to_recordset(p_words) d(id uuid, definition text, part_of_speech text)
  where w.id = d.id and w.user_id = p_user_id and w.user_language_id = p_language_id
    and w.translation_language = p_translation_language and w.definition is null and d.definition is not null;
  get diagnostics filled = row_count;
  return filled;
end;
$$;
revoke all on function public.save_study_definitions(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_study_definitions(uuid, uuid, text, jsonb) to service_role;

-- One row per paid call. Pending and ambiguous calls keep their full
-- reservation. A known usage total replaces the reservation exactly once.
create table public.study_token_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  usage_date date not null default (now() at time zone 'UTC')::date,
  reserved_tokens integer not null check (reserved_tokens > 0),
  actual_tokens integer check (actual_tokens >= 0),
  created_at timestamptz not null default now()
);
create index study_tokens_account_date_idx on public.study_token_reservations (user_id, usage_date);
alter table public.study_token_reservations enable row level security;
revoke all on public.study_token_reservations from public, anon, authenticated;

-- Both display and enforcement use these same limits. Only the two
-- SECURITY DEFINER wrappers below can call this internal helper.
create or replace function public.study_token_totals(p_user_id uuid, p_session_id uuid)
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'used', coalesce(sum(coalesce(actual_tokens, reserved_tokens)) filter (where session_id = p_session_id), 0),
    'reserved', coalesce(sum(reserved_tokens) filter (where session_id = p_session_id and actual_tokens is null), 0),
    'limit', 30000,
    'dailyUsed', coalesce(sum(coalesce(actual_tokens, reserved_tokens)), 0),
    'dailyLimit', 60000
  )
  from public.study_token_reservations
  where user_id = p_user_id and usage_date = (now() at time zone 'UTC')::date;
$$;
revoke all on function public.study_token_totals(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.study_token_status()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  session_id uuid := (auth.jwt() ->> 'session_id')::uuid;
begin
  if auth.uid() is null or session_id is null or not public.has_private_session_access() then
    raise exception 'Private study session required.' using errcode = '42501';
  end if;
  return public.study_token_totals(auth.uid(), session_id);
end;
$$;
revoke all on function public.study_token_status() from public, anon;
grant execute on function public.study_token_status() to authenticated;

create or replace function public.reserve_study_tokens(p_user_id uuid, p_session_id uuid, p_tokens integer)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  totals jsonb;
  reservation uuid;
begin
  if p_user_id is null or p_session_id is null or coalesce(p_tokens, 0) <= 0 then
    raise exception 'Invalid study token reservation.' using errcode = '22023';
  end if;
  -- Serialize both limits across simultaneous tabs and logins for one user.
  perform pg_advisory_xact_lock(hashtextextended('study_tokens:' || p_user_id::text, 0));
  totals := public.study_token_totals(p_user_id, p_session_id);
  if (totals->>'used')::bigint + p_tokens > (totals->>'limit')::bigint
    or (totals->>'dailyUsed')::bigint + p_tokens > (totals->>'dailyLimit')::bigint then
    return null;
  end if;

  insert into public.study_token_reservations (user_id, session_id, reserved_tokens)
  values (p_user_id, p_session_id, p_tokens) returning id into reservation;
  return reservation;
end;
$$;
revoke all on function public.reserve_study_tokens(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.reserve_study_tokens(uuid, uuid, integer) to service_role;

create or replace function public.settle_study_tokens(p_reservation_id uuid, p_tokens integer)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.study_token_reservations
    set actual_tokens = p_tokens
    where id = p_reservation_id and actual_tokens is null and p_tokens is not null;
  if not found then
    raise exception 'Missing or settled study token reservation.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.settle_study_tokens(uuid, integer) from public, anon, authenticated;
grant execute on function public.settle_study_tokens(uuid, integer) to service_role;
