BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.customers
  ADD COLUMN member_number bigint GENERATED ALWAYS AS IDENTITY,
  ADD CONSTRAINT customers_member_number_key UNIQUE (member_number);

COMMIT;
