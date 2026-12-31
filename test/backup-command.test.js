import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const readme = fs.readFileSync(new URL("../SECURITY.md", import.meta.url), "utf8");
const command = readme.split("\n").find((l) => l.startsWith("t=$(mktemp"));

// Runs SECURITY.md's backup line with a stub in place of docker.
function backup(t, stub) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-backup-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, "docker"), `#!/bin/sh\n${stub}\n`, { mode: 0o755 });
  const file = path.join(home, "own-vouchers.backup.json");
  fs.writeFileSync(file, "last good", { mode: 0o600 });
  const { status } = spawnSync("bash", ["-c", command], { env: { HOME: home, PATH: `${home}:${process.env.PATH}` } });
  return { status, file, left: fs.readdirSync(home).sort() };
}

test("a failed backup exits non-zero and keeps the last good one", (t) => {
  const { status, file, left } = backup(t, "printf partial; exit 1");
  assert.equal(status, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "last good");
  assert.deepEqual(left, ["docker", "own-vouchers.backup.json"]);
});

test("a backup replaces the last one, readable by its owner only", (t) => {
  const { status, file, left } = backup(t, "printf new");
  assert.equal(status, 0);
  assert.equal(fs.readFileSync(file, "utf8"), "new");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(left, ["docker", "own-vouchers.backup.json"]);
});
