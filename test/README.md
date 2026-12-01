# Tests

Integration tests run against a **throwaway** MySQL 8 and Redis. The helper in `test/helpers/db.mjs` refuses to
run unless the DB host is local and the DB name contains `test`.

```bash
docker run -d --name gloup-test-mysql -e MYSQL_ROOT_PASSWORD=testpw -e MYSQL_DATABASE=gloup_test \
  -p 127.0.0.1:33306:3306 mysql:8.0
docker run -d --name gloup-test-redis -p 127.0.0.1:36379:6379 redis:7-alpine
pnpm test
```

`pnpm test` loads `test/.env.test` (local ports 33306 / 36379). The schema is created from the Sequelize models
(foreign keys stripped) plus the migrations in `migrations/`, so the tests exercise the same columns production has.
