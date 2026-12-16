/** Exercise the same client as the review service without a provider turn or a real account. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrivateRuntime } from "../../src/core/bridge/private";

const root = mkdtempSync(join(tmpdir(), "review-runtime-"));
const project = join(root, "sample project");
mkdirSync(project);
const runtime = createPrivateRuntime({
  home: root,
  env: {
    HOME: root, USERPROFILE: root, PATH: "/usr/bin:/bin", SystemRoot: process.env.SystemRoot,
    USER: "review", LANG: "en_US.UTF-8", T3CODE_HOME: join(root, "wrong"), T3CODE_PORT: "1",
  },
});
try {
  await Promise.all([runtime.ready(), runtime.ready()]);
  const path = join(root, "runtime", "userdata", "server-runtime.json");
  const { pid, origin } = JSON.parse(readFileSync(path, "utf8"));
  const res = await fetch(origin + "/.well-known/t3/environment");
  assert.equal((await res.json()).orchestrationProtocolVersion, 2);
  await runtime.register(project);
  await runtime.register(project);
  await runtime.close();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  console.log("Private server started, served v2, registered the checkout twice and stopped.");
} finally {
  await runtime.close();
  rmSync(root, { recursive: true, force: true });
}
