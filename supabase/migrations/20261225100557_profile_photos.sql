BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'gymtrack-profile-photos',
  'gymtrack-profile-photos',
  false,
  1048576,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
);

CREATE POLICY gymtrack_profile_photos_server_only ON storage.objects
  AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (bucket_id <> 'gymtrack-profile-photos')
  WITH CHECK (bucket_id <> 'gymtrack-profile-photos');

COMMIT;
