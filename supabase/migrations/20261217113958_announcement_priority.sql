BEGIN;

ALTER TABLE app.announcements
  ADD COLUMN priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important'));

GRANT SELECT (priority), INSERT (priority) ON app.announcements TO gymtrack_runtime;

COMMIT;
