// Pull and start times of two worker images, taken in turns.
// usage: node measure.mjs <before ref> <after ref> <remote before ref>
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const [before, after, remote] = process.argv.slice(2);
const images = { before, after };
const PULLS = 7;
const WARM = 15;
const COLD = 8;
const PORT = 3999;

const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const quiet = (...args) => {
  try {
    execFileSync("docker", args, { stdio: "ignore" });
  } catch {}
};
// A pull that finds layers left over is not a pull of a node without the image.
function pull(ref) {
  const at = process.hrtime.bigint();
  const log = docker("pull", ref);
  const ms = since(at);
  const kept = log.match(/Already exists/g)?.length ?? 0;
  const fetched = log.match(/Pull complete/g)?.length ?? 0;
  if (kept > 2 || fetched < 20) throw new Error(`${ref}: ${fetched} layers fetched, ${kept} left over`);
  return ms;
}
const since = (start) => Number(process.hrtime.bigint() - start) / 1e6;

let arrived;
const server = createServer((request, response) => {
  arrived?.(request.url);
  request.resume();
  response.writeHead(503, { "content-type": "application/json" });
  response.end("{}");
});
await new Promise((resolve) => server.listen(PORT, "0.0.0.0", resolve));

const gateway = docker("network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}");
const env = {
  WORKER_BOOTSTRAP_NONCE: "measure",
  WORKER_EXECUTION_GENERATION: "1",
  WORKER_EXECUTION_ID: "00000000-0000-4000-8000-000000000001",
  WORKER_GATEWAY_URL: `http://${gateway}:${PORT}`,
  WORKER_EGRESS_CREDENTIAL_URL: `http://${gateway}:${PORT}`,
  HOME: "/home/bun",
  WORKER_WORKSPACE_DIR: "/workspace",
  WORKER_WORKSPACE_MOUNT_DIR: "/workspace",
  S3_BUCKET: "measure",
  AWS_REGION: "us-east-1",
  WORKER_OBJECT_PREFIX: "sessions/measure/",
  WORKER_MAX_TURN_SEC: "3600",
  WORKER_PROVIDER_MAX_RETRIES: "2",
  WORKER_STOP_GRACE_SEC: "5",
};
const flags = [
  "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
  "--memory", "2g", "--cpus", "2", "--pids-limit", "512", "--user", "1000:1000",
  "--tmpfs", "/tmp:rw,nosuid,nodev,size=268435456,uid=1000,gid=1000",
  "--tmpfs", "/home/bun:rw,nosuid,nodev,size=268435456,uid=1000,gid=1000",
  ...Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
];

// From `docker create` to the worker's first request to the gateway.
async function start(image) {
  const volume = `measure-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const first = new Promise((resolve, reject) => {
    arrived = resolve;
    setTimeout(() => reject(new Error("no request in 60 s")), 60_000).unref();
  });
  const at = process.hrtime.bigint();
  const id = docker("create", "--mount", `type=volume,src=${volume},dst=/workspace`, ...flags, image);
  docker("start", id);
  try {
    const url = await first;
    const ms = since(at);
    if (url !== start.url) console.log(`first request: ${url}`);
    start.url = url;
    return ms;
  } catch (error) {
    console.log(docker("logs", id));
    throw error;
  } finally {
    arrived = undefined;
    quiet("rm", "-f", id);
    quiet("volume", "rm", volume);
  }
}

const rows = {};
const add = (what, which, ms) => ((rows[what] ??= {})[which] ??= []).push(ms);

for (let i = 0; i < PULLS; i++) {
  for (const which of i % 2 ? ["after", "before"] : ["before", "after"]) {
    quiet("rmi", "-f", before, after, remote);
    add("not on the node: pull (local registry)", which, pull(images[which]));
    add("not on the node: first start after the pull", which, await start(images[which]));
  }
}
for (let i = 0; i < 3; i++) {
  quiet("rmi", "-f", before, after, remote);
  add("pull from ghcr.io (over the network)", "before", pull(remote));
}
docker("pull", "-q", before);
docker("pull", "-q", after);
await start(before);
await start(after);
for (const [what, times, prepare] of [
  ["on the node: start, page cache warm", WARM, () => {}],
  ["on the node: start, page cache dropped", COLD, () =>
    execFileSync("sudo", ["sh", "-c", "sync; echo 3 >/proc/sys/vm/drop_caches"])],
]) {
  for (let i = 0; i < times; i++) {
    for (const which of i % 2 ? ["after", "before"] : ["before", "after"]) {
      prepare();
      add(what, which, await start(images[which]));
    }
  }
}
server.close();

const stats = (values) => {
  const v = [...values].sort((a, b) => a - b);
  const at = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))];
  const median = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { median, text: `${(median / 1000).toFixed(2)} s (min ${(v[0] / 1000).toFixed(2)}, max ${(v.at(-1) / 1000).toFixed(2)}, IQR ${((at(0.75) - at(0.25)) / 1000).toFixed(2)}, n ${v.length})` };
};
let out = `\n### ${process.arch}\n\n| | before | after | difference of medians |\n| --- | --- | --- | --- |\n`;
for (const [what, both] of Object.entries(rows)) {
  const b = stats(both.before);
  const a = both.after === undefined ? undefined : stats(both.after);
  out += `| ${what} | ${b.text} | ${a?.text ?? "-"} | ${a ? `${((a.median - b.median) / 1000).toFixed(2)} s` : "-"} |\n`;
}
console.log(out);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
process.exit(0);
