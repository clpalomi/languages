-- Existing owner-only RLS applies. Only per-lesson rows cascade from a lesson.
grant delete on public.language_materials to authenticated;
