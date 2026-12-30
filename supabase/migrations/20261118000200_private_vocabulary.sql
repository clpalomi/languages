-- Apply after private_sessions_schema.sql. material_words records lesson occurrences.
grant delete on public.language_materials to authenticated;

create table public.language_words (
  user_id uuid not null references auth.users on delete cascade,
  user_language_id uuid not null references public.user_languages on delete cascade,
  normalized_word text not null,
  source_word text not null,
  translation_text text,
  primary key (user_language_id, normalized_word)
);
alter table public.language_words enable row level security;
revoke all on public.language_words from anon, authenticated;
grant select, insert, update on public.language_words to authenticated;
create policy "Own private vocabulary" on public.language_words for all to authenticated
using (public.owned_by_current_user_with_private_session_access(user_id))
with check (public.owned_by_current_user_with_private_session_access(user_id)
  and exists (select from public.user_languages l where l.id=user_language_id and l.user_id=auth.uid()));

-- Serialize backfill with new imports.
lock table public.material_words in share row exclusive mode;
insert into public.language_words
select distinct on (m.user_language_id,w.normalized_word)
  m.user_id,m.user_language_id,w.normalized_word,w.source_word,
  coalesce(w.english_text,case when not exists (
    select from public.material_sentences s where s.material_id=m.id
      and s.source_text ~ '\s' and s.translation_text=w.translation_text
  ) then w.translation_text end) as meaning
from public.material_words w join public.language_materials m on m.id=w.material_id and m.user_id=w.user_id
order by m.user_language_id,w.normalized_word,meaning nulls last,w.created_at;

create function public.remember_language_word() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if not exists (select from public.language_materials m where m.id=new.material_id
    and m.user_id=new.user_id and m.user_language_id=new.user_language_id) then
    raise exception 'Word and lesson must belong to the same language';
  end if;
  insert into public.language_words as saved
  values(new.user_id,new.user_language_id,new.normalized_word,new.source_word,coalesce(new.english_text,new.translation_text))
  on conflict (user_language_id,normalized_word) do update
    set translation_text=coalesce(excluded.translation_text,saved.translation_text);
  return new;
end $$;
create trigger remember_language_word after insert or update on public.material_words
for each row execute function public.remember_language_word();
create table if not exists public.private_translation_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null,
  attempts integer not null,
  primary key (user_id, usage_date)
);

alter table public.private_translation_usage enable row level security;
revoke all on public.private_translation_usage from public, anon, authenticated;

create or replace function public.reserve_private_translation_attempt(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  reserved integer;
begin
  insert into public.private_translation_usage as usage (user_id, usage_date, attempts)
  values (p_user_id, (now() at time zone 'UTC')::date, 1)
  on conflict (user_id, usage_date) do update
  set attempts = usage.attempts + 1
  where usage.attempts < 100
  returning attempts into reserved;

  return 100 - reserved;
end;
$$;

revoke all on function public.reserve_private_translation_attempt(uuid) from public, anon, authenticated;
grant execute on function public.reserve_private_translation_attempt(uuid) to service_role;
