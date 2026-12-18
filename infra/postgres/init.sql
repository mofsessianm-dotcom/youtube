-- Runs once, when the postgres volume is first created.
-- The test suites use their own database so they never touch development data.
CREATE DATABASE tbbe_test OWNER tbbe;
