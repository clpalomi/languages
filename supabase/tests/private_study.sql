-- Run against a disposable local Supabase after the baseline and migrations.
-- The test runner needs permission to create auth fixtures and change roles.
begin;
set local plpgsql.check_asserts = on;
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'learner1@example.invalid'),
  ('22222222-2222-4222-8222-222222222222', 'learner2@example.invalid');
insert into public.private_session_access (email)
values ('Learner1@example.invalid'), ('learner2@example.invalid');
insert into public.user_languages (id, user_id, language_name) values
  ('aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'Italian'),
  ('aaaaaaaa-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', 'Italian');

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","email":"learner1@example.invalid","session_id":"bbbbbbbb-1111-4111-8111-111111111111"}';
do $$
declare
  language_id uuid := 'aaaaaaaa-1111-4111-8111-111111111111';
  items jsonb := '[{"source":"Il gatto","translation":"The cat"}]';
  words jsonb := '[{"source_word":"Il","normalized_word":"il","frequency":1},{"source_word":"gatto","normalized_word":"gatto","frequency":1}]';
  material uuid;
begin
  assert public.has_private_session_access(), 'case insensitive allow-list';
  assert not has_function_privilege('authenticated','public.reserve_study_tokens(uuid, uuid, integer)','execute');
  assert not has_function_privilege('authenticated','public.settle_study_tokens(uuid, integer)','execute');
  assert not has_function_privilege('authenticated','public.study_token_totals(uuid, uuid)','execute');
  assert not has_function_privilege('authenticated','public.save_study_definitions(uuid, uuid, text, jsonb)','execute');
  assert not has_function_privilege('anon','public.import_study_material(uuid,text,text,text,jsonb,jsonb)','execute');
  assert not has_table_privilege('authenticated','public.study_token_reservations','select');
  assert not has_table_privilege('authenticated','public.study_grammar','insert');
  assert not has_table_privilege('authenticated','public.language_materials','insert');
  assert not has_table_privilege('anon','public.study_words','select');

  material := public.import_study_material(language_id,'First',null,'Il gatto | The cat',items,words);
  assert (select source_word_count = 2 from public.language_materials where id = material);
  assert (select count(*) = 2 from public.study_words where definition is null);
  assert (select translation_text = 'The cat' from public.material_sentences where material_id = material);
  update public.study_words set difficulty = 4, reviewed_at = now(), definition = 'cat' where normalized_word = 'gatto';
  update public.study_words set difficulty = 2 where normalized_word = 'gatto';
  perform public.import_study_material(language_id, 'More','English','gatto | tomcat',
    '[{"source":"gatto","translation":"tomcat"}]',
    '[{"source_word":"gatto","normalized_word":"gatto","definition":"tomcat","frequency":1}]');
  assert (select count(*) = 2 from public.study_words);
  assert (select definition = 'cat' and difficulty = 2 and reviewed_at is not null
    from public.study_words where normalized_word = 'gatto'), 'reimport lost user edits';
  begin
    update public.study_words set difficulty = 6;
    raise exception 'invalid difficulty accepted';
  exception when check_violation then null;
  end;

  begin
    perform public.import_study_material(language_id,'Oversize','English',repeat('é',24577),items,words);
    raise exception 'byte limit ignored';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.import_study_material(language_id,'Bad lines','English','Il gatto',items,words);
    raise exception 'accepted expanded lines';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.import_study_material(language_id,'Too many','English','Il gatto | The cat',items,
      '[{"source_word":"gatto","normalized_word":"gatto","frequency":1201}]');
    raise exception 'word limit ignored';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.import_study_material(language_id,'Repeated keys','English','Il gatto | The cat',items,words || words);
    raise exception 'duplicate keys accepted';
  exception when unique_violation then null;
  end;
  assert (select count(*) = 2 from public.language_materials), 'partial import persisted';

  insert into public.study_words (user_id, user_language_id, source_word, normalized_word, definition)
  values (auth.uid(), language_id, 'cane', 'cane', 'dog');
  insert into public.study_words (user_id, user_language_id, source_word, normalized_word, translation_language, definition)
  values (auth.uid(), language_id, 'cane', 'cane', 'French', 'chien');
end;
$$;

set local role service_role;
do $$
declare
  learner uuid := '11111111-1111-4111-8111-111111111111';
  session_one uuid := 'bbbbbbbb-1111-4111-8111-111111111111';
  session_two uuid := 'bbbbbbbb-2222-4222-8222-222222222222';
  reservation uuid;
  updates jsonb;
begin
  select jsonb_agg(jsonb_build_object('id', id, 'definition', 'the', 'part_of_speech', 'article')) into updates
  from public.study_words where user_id = learner and normalized_word in ('il','gatto');
  assert public.save_study_definitions(learner, 'aaaaaaaa-1111-4111-8111-111111111111','English',updates) = 1;
  assert public.save_study_definitions(learner, 'aaaaaaaa-1111-4111-8111-111111111111','English',updates) = 0;
  assert (select definition = 'cat' from public.study_words where user_id = learner and normalized_word = 'gatto');
  insert into public.study_grammar(user_id, word_id, kind, options, content_json)
    select learner, id, 'forms', '{"detail":"plural"}','{"columns":["Singular","Plural"],"rows":[["gatto","gatti"]]}'
    from public.study_words where user_id = learner and normalized_word = 'gatto';
  begin
    insert into public.study_grammar(user_id, word_id, kind, options, content_json)
      select learner, id, 'forms','{"detail":"plural"}','{}'
      from public.study_words where user_id = learner and normalized_word = 'gatto';
    raise exception 'duplicate grammar key accepted';
  exception when unique_violation then null;
  end;

  reservation := public.reserve_study_tokens(learner, session_one, 30000);
  assert reservation is not null;
  assert public.reserve_study_tokens(learner, session_one, 1) is null, 'pending calls did not count';
  perform public.settle_study_tokens(reservation, 200);
  begin
    perform public.settle_study_tokens(reservation, 0);
    raise exception 'double settlement accepted';
  exception when invalid_parameter_value then null;
  end;
  assert public.reserve_study_tokens(learner, session_one, 29800) is not null;
  assert public.reserve_study_tokens(learner, session_one, 1) is null, 'session cap exceeded';
  assert public.reserve_study_tokens(learner, session_two, 30000) is not null;
  assert public.reserve_study_tokens(learner, gen_random_uuid(), 1) is null, 'daily cap exceeded';
end;
$$;

set local role authenticated;
do $$
begin
  assert (select count(*) = 1 from public.study_grammar);
  assert public.study_token_status() = '{"used":30000,"reserved":29800,"limit":30000,"dailyUsed":60000,"dailyLimit":60000}'::jsonb;
end;
$$;

set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","email":"learner2@example.invalid","session_id":"bbbbbbbb-3333-4333-8333-333333333333"}';
do $$
begin
  assert not exists (select from public.study_words);
  assert not exists (select from public.study_grammar);
  assert public.study_token_status()->>'dailyUsed' = '0';
  begin
    perform public.import_study_material('aaaaaaaa-1111-4111-8111-111111111111', 'Wrong owner','English','Il',
      '[{"source":"Il"}]', '[{"source_word":"Il","normalized_word":"il","frequency":1}]');
    raise exception 'import allowed for another user';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.study_words(user_id, user_language_id, source_word, normalized_word)
    values (auth.uid(), 'aaaaaaaa-1111-4111-8111-111111111111','Il','il');
    raise exception 'word allowed for another language owner';
  exception when foreign_key_violation then null;
  end;
end;
$$;

reset role;
update public.private_session_access set active = false where email = 'learner1@example.invalid';
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","email":"learner1@example.invalid","session_id":"bbbbbbbb-1111-4111-8111-111111111111"}';
do $$
begin
  assert not exists (select from public.study_words);
  assert not exists (select from public.study_grammar);
  begin
    perform public.study_token_status();
    raise exception 'revoked learner saw usage';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;
