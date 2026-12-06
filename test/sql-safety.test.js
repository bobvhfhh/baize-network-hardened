import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { assertD1SqlAllowed } from "../src/lib/sql-safety.js";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO t VALUES (1, 'original')");
  db.exec('CREATE TABLE "delete" ("update" TEXT); INSERT INTO "delete" VALUES (\'original\')');
  return db;
}

function rows(db) {
  return db.prepare("SELECT * FROM t ORDER BY id").all().map((row) => ({ ...row }));
}

const quotedCommentWrites = [
  ["line-marker DELETE", "WITH x AS (SELECT '--') DELETE FROM t RETURNING id"],
  ["block-marker UPDATE", "WITH x AS (SELECT '/*') UPDATE t SET value='changed' RETURNING '*/'"],
  ["line-marker INSERT", "WITH x AS (SELECT '--') INSERT INTO t VALUES (2, 'inserted') RETURNING id"],
  ["quoted identifier marker", 'WITH "--" AS (SELECT 1) DELETE FROM t RETURNING id'],
  ["backtick identifier marker", "WITH `/*` AS (SELECT 1) UPDATE t SET value='changed' RETURNING '*/'"],
  ["bracket identifier marker", "WITH [--] AS (SELECT 1) INSERT INTO t VALUES (2, 'inserted') RETURNING id"],
  ["escaped quote marker", "WITH x AS (SELECT 'it''s --') DELETE FROM t RETURNING id"],
];

for (const [name, sql] of quotedCommentWrites) {
  test(`D1 read-only gate rejects real SQLite writes hidden by ${name}`, () => {
    const db = database();
    try {
      // The same SQL is executable when writes are explicitly enabled.
      assertD1SqlAllowed(sql, { allowMutations: true });
      db.exec("BEGIN");
      db.exec(sql);
      assert.notDeepEqual(rows(db), [{ id: 1, value: "original" }]);
      db.exec("ROLLBACK");

      let executed = false;
      assert.throws(() => {
        assertD1SqlAllowed(sql);
        executed = true;
        db.exec(sql);
      }, (error) => error.statusCode === 403);
      assert.equal(executed, false);
      assert.deepEqual(rows(db), [{ id: 1, value: "original" }]);
    } finally {
      db.close();
    }
  });
}

const readQueries = [
  "SELECT '--' AS value",
  "SELECT '/*' AS value, '*/' AS end_marker",
  "SELECT 'delete; update; insert; pragma; drop' AS value",
  "SELECT 'it''s --; /* DELETE */' AS value",
  'SELECT "update" FROM "delete"',
  "SELECT `update` FROM `delete`",
  "SELECT [update] FROM [delete]",
  'SELECT 1 AS "up""date;--/*"',
  "SELECT 1 AS `up``date;--/*`",
  "SELECT 1 AS [delete; ' \" -- /*]",
  "WITH x AS (SELECT '--' AS value) SELECT value FROM x",
  "WITH x AS (SELECT '/*' AS value), y AS (SELECT value FROM x) SELECT * FROM y",
  "/* DELETE FROM t; */ SELECT value FROM t -- UPDATE t SET value='changed'",
  "SELECT value FROM t; -- DELETE FROM t;",
  "SELECT value FROM t; /* UPDATE t SET value='changed'; */",
  "SELECT '--;'; /* DELETE FROM t; */ -- UPDATE t SET value='changed'",
  "SELECT value FROM t -- DELETE FROM t;\r UPDATE t SET value='changed'",
  "SELECT 'one\ntwo; -- /* delete' AS value",
];

for (const [index, sql] of readQueries.entries()) {
  test(`D1 read-only gate preserves SQLite quoted values and comments ${index + 1}`, () => {
    const db = database();
    try {
      assertD1SqlAllowed(sql);
      db.exec(sql);
      assert.deepEqual(rows(db), [{ id: 1, value: "original" }]);
    } finally {
      db.close();
    }
  });
}

const multipleStatements = [
  "SELECT '--'; DELETE FROM t;",
  "SELECT '/*'; UPDATE t SET value='changed'; SELECT '*/';",
  "SELECT ';'; INSERT INTO t VALUES (2, 'inserted')",
  "SELECT 1; /* real comment */ DELETE FROM t",
  "SELECT 1; SELECT 2",
  "SELECT 1;;",
];

for (const [index, sql] of multipleStatements.entries()) {
  for (const allowMutations of [false, true]) {
    test(`D1 rejects multiple real statements ${index + 1}, mutations=${allowMutations}`, () => {
      assert.throws(() => assertD1SqlAllowed(sql, { allowMutations }), (error) => error.statusCode === 400);
    });
  }
}

const incompleteSql = [
  "SELECT 'unfinished --; DELETE FROM t",
  'SELECT 1 AS "unfinished',
  "SELECT 1 AS `unfinished",
  "SELECT 1 AS [unfinished",
  "SELECT 1 /* unfinished",
  "SELECT 1; /* unfinished",
  "SELECT 1\0; DELETE FROM t",
  "SELECT '\0'",
  "",
  "-- only a comment",
  "/* only a comment */",
];

for (const [index, sql] of incompleteSql.entries()) {
  for (const allowMutations of [false, true]) {
    test(`D1 rejects incomplete or empty SQL ${index + 1}, mutations=${allowMutations}`, () => {
      assert.throws(() => assertD1SqlAllowed(sql, { allowMutations }), (error) => error.statusCode === 400);
    });
  }
}
