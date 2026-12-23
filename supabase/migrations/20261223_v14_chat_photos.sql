-- v14: foto's in de Orion-chat. Eigen, afgesloten map per gebruiker: alleen jijzelf kunt ze lezen, toevoegen en verwijderen.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-photos', 'chat-photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
create policy "Eigen chatfotos lezen" on storage.objects for select to authenticated
  using (bucket_id = 'chat-photos' and (select auth.uid())::text = (storage.foldername(name))[1]);
create policy "Eigen chatfotos toevoegen" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-photos' and (select auth.uid())::text = (storage.foldername(name))[1]);
create policy "Eigen chatfotos verwijderen" on storage.objects for delete to authenticated
  using (bucket_id = 'chat-photos' and (select auth.uid())::text = (storage.foldername(name))[1]);
