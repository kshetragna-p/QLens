-- Runs once, as the superuser, when the postgres_data volume is empty.
-- QLens will execute SQL typed by a user, so the server must not connect as a superuser.

\getenv app_user QLENS_APP_USER
\getenv app_password QLENS_APP_PASSWORD

-- :"x" quotes a value as an identifier and :'x' quotes it as a string literal.
CREATE ROLE :"app_user"
  LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

GRANT CONNECT ON DATABASE :"DBNAME" TO :"app_user";
