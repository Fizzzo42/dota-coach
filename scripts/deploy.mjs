// Generates the Cloudflare API script that (re)deploys the Worker. Run `node scripts/deploy.mjs [--first]`,
// then pass the produced file to the Cloudflare MCP `execute` tool (code: "$file:<path>").
// --first: also creates the Turnstile widget and sets all secrets (ADMIN_SECRET read from ADMIN_SECRET.txt).
// The --first output contains the admin secret, so it is written to /tmp and must be deleted after use.
import fs from "fs";
import crypto from "crypto";
const first = process.argv.includes("--first");
const cfg = JSON.parse(fs.readFileSync("deploy/config.json", "utf8"));
const code = fs.readFileSync("dist/worker.js", "utf8");
let admin = null;
if (first) {
  if (!fs.existsSync("ADMIN_SECRET.txt")) fs.writeFileSync("ADMIN_SECRET.txt", crypto.randomBytes(32).toString("base64url") + "\n", { mode: 0o600 });
  admin = fs.readFileSync("ADMIN_SECRET.txt", "utf8").trim();
}
const js = `async () => {
  const A = \`/accounts/\${accountId}\`, NAME = ${JSON.stringify(cfg.name)}, out = {};
  const CODE = ${JSON.stringify(code)};
  let sitekey = ${JSON.stringify(cfg.turnstile_sitekey || "")}, tsSecret = null;
  ${first ? `
  try {
    const w = await cloudflare.request({ method: "POST", path: A + "/challenges/widgets", body: { name: "dota-coach", domains: [${JSON.stringify(cfg.host)}], mode: "managed", bot_fight_mode: false, region: "world" } });
    sitekey = w.result.sitekey; tsSecret = w.result.secret; out.turnstile = "created";
  } catch (e) { out.turnstile = "failed: " + String(e.message || e).slice(0, 300); }` : ""}
  const upload = async (withRL) => {
    const bindings = [
      { type: "d1", name: "DB", id: ${JSON.stringify(cfg.d1_id)} },
      { type: "ai", name: "AI" },
      ...(sitekey ? [{ type: "plain_text", name: "TURNSTILE_SITEKEY", text: sitekey }] : []),
      ...(withRL ? [
        { type: "ratelimit", name: "RL", namespace_id: "1001", simple: { limit: 60, period: 60 } },
        { type: "ratelimit", name: "RL_HEAVY", namespace_id: "1002", simple: { limit: 10, period: 60 } } ] : []) ];
    const meta = { main_module: "worker.js", compatibility_date: "2026-10-24", bindings, keep_bindings: ["secret_text"], observability: { enabled: true } };
    const b = "F" + Date.now();
    const body = ["--" + b, 'Content-Disposition: form-data; name="metadata"', "Content-Type: application/json", "", JSON.stringify(meta),
      "--" + b, 'Content-Disposition: form-data; name="worker.js"; filename="worker.js"', "Content-Type: application/javascript+module", "", CODE, "--" + b + "--"].join("\\r\\n");
    return cloudflare.request({ method: "PUT", path: A + "/workers/scripts/" + NAME, body, contentType: "multipart/form-data; boundary=" + b, rawBody: true });
  };
  try { await upload(true); out.ratelimit = true; } catch (e) { out.ratelimit = "failed: " + String(e.message || e).slice(0, 300); await upload(false); }
  out.uploaded = true;
  const secret = (name, text) => cloudflare.request({ method: "PUT", path: A + "/workers/scripts/" + NAME + "/secrets", body: { name, text, type: "secret_text" } });
  ${first ? `
  const rnd = () => { const a = new Uint8Array(32); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/[+/=]/g, ""); };
  await secret("SESSION_KEY", rnd());
  await secret("ADMIN_SECRET", ${JSON.stringify(admin)});
  if (tsSecret) await secret("TURNSTILE_SECRET", tsSecret);
  out.secrets = "set";` : ""}
  await cloudflare.request({ method: "POST", path: A + "/workers/scripts/" + NAME + "/subdomain", body: { enabled: true, previews_enabled: false } });
  await cloudflare.request({ method: "PUT", path: A + "/workers/scripts/" + NAME + "/schedules", body: [{ cron: "17 * * * *" }] });
  out.sitekey = sitekey;
  return out;
}`;
const file = first ? "/tmp/dota-coach-first-deploy.js" : "deploy/step_worker.js";
fs.writeFileSync(file, js, { mode: 0o600 });
console.log("wrote", file, js.length, "bytes");
