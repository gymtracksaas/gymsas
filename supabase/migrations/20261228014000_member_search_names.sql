BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.search_words(value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN pg_catalog.btrim(
    pg_catalog.regexp_replace(
      pg_catalog.lower(
        pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(
          pg_catalog.translate(
            pg_catalog.regexp_replace(
              pg_catalog.normalize(value, 'NFD'),
              '[\u0300-\u036F\u064B-\u0652\u0670\u0640\u0027\u2018\u2019\u02BC\u0060\u00B4\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]',
              '',
              'g'
            ),
            'ŒÆẞØøŁłĐđ',
            'œæßoolldd'
          ),
          'œ', 'oe'), 'æ', 'ae'), 'ß', 'ss')
      ),
      '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\u002D\u002E\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]+',
      ' ',
      'g'
    ),
    ' '
  );
END;
$$;

CREATE FUNCTION private.search_key(words text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
DECLARE
  form text;
BEGIN
  form := pg_catalog.regexp_replace(
    words, '([^\u0020-\u0040\u005B-\u0060\u007B-\u007E])\1+', '\1', 'g'
  );
  form := pg_catalog.regexp_replace(form, '(^| )(mohamad|mouhamed|mouhamad|muhamad|muhamed)(?= |$)', '\1mohamed', 'g');
  form := pg_catalog.regexp_replace(form, '(^| )(yousouf|youcef|yusef|yusuf|yousif)(?= |$)', '\1yousef', 'g');
  form := pg_catalog.regexp_replace(form, '(^| )(yasin|yacine)(?= |$)', '\1yasine', 'g');
  form := pg_catalog.regexp_replace(form, '(^| )(houseine|housein|husain|housine|hosein|houcine|housaine)(?= |$)', '\1husein', 'g');
  form := pg_catalog.regexp_replace(form, '(^| )(zaineb|zaynab|zainab|zeineb|zeinab)(?= |$)', '\1zineb', 'g');
  form := pg_catalog.regexp_replace(form, '(^| )(abd ?el ?rahmane?|abder? ?rahmane?)(?= |$)', '\1abderahmane', 'g');
  form := pg_catalog.regexp_replace(form, '(^| )(sofiane|soufian|sofian|soufyane)(?= |$)', '\1soufiane', 'g');
  form := pg_catalog.regexp_replace(form, '\m(el|al|ben|bent|ait) ', '\1', 'g');
  form := pg_catalog.regexp_replace(form, '([^\u0020-\u0040\u005B-\u0060\u007B-\u007E])\1+', '\1', 'g');
  RETURN pg_catalog.replace(form, ' ', '');
END;
$$;

CREATE FUNCTION private.member_search_words(first_name text, last_name text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN E'\n' || private.search_words(first_name || ' ' || last_name)
    || E'\n' || private.search_words(last_name || ' ' || first_name)
    || E'\n';
END;
$$;

CREATE FUNCTION private.member_search_key(first_name text, last_name text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN E'\n' || private.search_key(private.search_words(first_name || ' ' || last_name))
    || E'\n' || private.search_key(private.search_words(last_name || ' ' || first_name))
    || E'\n';
END;
$$;

REVOKE ALL ON FUNCTION
  private.search_words(text),
  private.search_key(text),
  private.member_search_words(text, text),
  private.member_search_key(text, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT EXECUTE ON FUNCTION
  private.search_words(text),
  private.search_key(text),
  private.member_search_words(text, text),
  private.member_search_key(text, text)
  TO gymtrack_runtime;

ALTER TABLE app.customers
  ADD COLUMN search_words text
    GENERATED ALWAYS AS (private.member_search_words(first_name, last_name)) STORED,
  ADD COLUMN search_key text
    GENERATED ALWAYS AS (private.member_search_key(first_name, last_name)) STORED;

COMMIT;
