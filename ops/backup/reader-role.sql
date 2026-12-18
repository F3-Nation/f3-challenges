\prompt 'Password for backup_reader: ' password
CREATE ROLE backup_reader LOGIN PASSWORD :'password';
\ir reader-grants.sql
