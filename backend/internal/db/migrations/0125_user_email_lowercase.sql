-- Emails are stored in lower case. A row whose lower-case email belongs to another user keeps its
-- spelling (an admin decides which account stays), so this file never fails on such a pair.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT u.id, lower(u.email) AS email FROM users u
     WHERE u.email <> lower(u.email)
       AND NOT EXISTS (SELECT 1 FROM users t WHERE t.id <> u.id AND lower(t.email) = lower(u.email))
  LOOP
    BEGIN
      UPDATE users SET email = r.email WHERE id = r.id;
    EXCEPTION WHEN unique_violation THEN
      NULL; -- the same email was added meanwhile: keep this row as it is
    END;
  END LOOP;
END $$;
