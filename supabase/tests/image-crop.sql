-- Run only after applying the schema. Uses a temporary table and rolls back.
-- Does not insert fixture products into the application catalog.
begin;
create temporary table wishlist_crop_test (like public.wishlist_items including all) on commit drop;
do $$
declare crop jsonb; accepted integer:=0;
begin
  insert into wishlist_crop_test(id,title,category,source_url,image_crop) values
    ('fixture-full','Fixture','Fixture','https://example.test/full',null),
    ('fixture-crop','Fixture','Fixture','https://example.test/crop','{"x":0.13,"y":0.07,"width":0.62,"height":0.88}'::jsonb);
  -- The snapshot importer uses this recordset conversion; a normalized crop
  -- must remain an object, and JSON null must become SQL NULL.
  if (select image_crop from jsonb_populate_record(null::public.wishlist_items,'{"image_crop":{"x":0,"y":0,"width":1,"height":1}}'::jsonb))
    is distinct from '{"x":0,"y":0,"width":1,"height":1}'::jsonb then
    raise exception 'Record import lost crop';
  end if;
  if (select image_crop from jsonb_populate_record(null::public.wishlist_items,'{"image_crop":null}'::jsonb)) is not null then
    raise exception 'Record import did not clear crop';
  end if;
  for crop in select value from jsonb_array_elements('[
    {}, [], "crop", null,
    {"x":"0","y":0,"width":1,"height":1},
    {"x":0,"y":0,"width":1},
    {"x":null,"y":0,"width":1,"height":1},
    {"x":-0.01,"y":0,"width":0.5,"height":1},
    {"x":0,"y":-0.01,"width":1,"height":0.5},
    {"x":0,"y":0,"width":0,"height":1},
    {"x":0,"y":0,"width":1,"height":0},
    {"x":0,"y":0,"width":1.01,"height":1},
    {"x":0,"y":0,"width":1,"height":1.01},
    {"x":0.3,"y":0,"width":0.8,"height":1},
    {"x":0,"y":0.3,"width":1,"height":0.8}
  ]'::jsonb) loop
    begin
      insert into wishlist_crop_test(id,title,category,source_url,image_crop)
        values('fixture-invalid-'||accepted::text,'Fixture','Fixture','https://example.test/invalid',crop);
      accepted:=accepted+1;
    exception when check_violation then null;
    end;
  end loop;
  if accepted<>0 then raise exception 'Crop constraint accepted % invalid values',accepted; end if;
end $$;
rollback;
