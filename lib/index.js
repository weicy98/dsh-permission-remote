// src/index.ts
import { createHash as createHash8 } from "node:crypto";
import { existsSync as existsSync4, realpathSync as realpathSync4 } from "node:fs";
import { mkdir as mkdir7, rm as rm7 } from "node:fs/promises";
import { isAbsolute as isAbsolute5, join as joinPath2, posix as posix13, resolve as resolveLocalPath, sep as sep2 } from "node:path";
import { credentialKey } from "@deepseek-ai/dsh-credentials";
import { FsError as FsError4 } from "@deepseek-ai/dsh-fs";
import { resolveDshHome as resolveDshHome5 } from "@deepseek-ai/dsh-home-paths";
import { ESCALATION_TARGETS } from "@deepseek-ai/dsh-sandbox";
import { ToolArgsError, parameterSchemaSpecToJsonSchema, validateArgs } from "@deepseek-ai/dsh-tools";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

// src/rg-fetch.ts
import { createHash, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
var DEFAULT_REGISTRY = "https://registry.npmjs.org";
var RG_ENTRY = "bin/rg";
function rgPackageName(platform) {
  return `@vscode/ripgrep-${platform}`;
}
function rgPlatformOf(os2, arch) {
  if (os2 !== "linux" && os2 !== "darwin") return null;
  if (arch !== "x64" && arch !== "arm64") return null;
  return `${os2 === "darwin" ? "darwin" : "linux"}-${arch}`;
}
function registryBase(registry) {
  const trimmed = registry.trim().replace(/\/+$/, "");
  if (trimmed.length === 0) return DEFAULT_REGISTRY;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    throw new Error(`download source must be an http(s) URL: ${registry.trim()}`);
  }
  return `https://${trimmed}`;
}
function tarballUrl(registry, platform, version) {
  const name2 = rgPackageName(platform);
  const base = registryBase(registry);
  const leaf = name2.slice(name2.indexOf("/") + 1);
  return `${base}/${name2}/-/${leaf}-${version}.tgz`;
}
function metadataUrl(registry, platform) {
  return `${registryBase(registry)}/${rgPackageName(platform)}`;
}
function publishedVersion(document) {
  if (typeof document !== "object" || document === null) return "";
  const record = document;
  const latest = record["dist-tags"]?.latest;
  if (typeof latest === "string" && latest.length > 0) return latest;
  const keys = Object.keys(record.versions ?? {});
  return keys.sort(compareVersions).at(-1) ?? "";
}
function compareVersions(left, right) {
  const split = (value) => value.split(/[.+-]/).map((part) => /^\d+$/.test(part) ? Number(part) : part);
  const a = split(left);
  const b = split(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index];
    const y = b[index];
    if (x === void 0) return -1;
    if (y === void 0) return 1;
    if (typeof x === "number" && typeof y === "number") {
      if (x !== y) return x - y;
    } else if (typeof x === "number") {
      return 1;
    } else if (typeof y === "number") {
      return -1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}
function publishedDist(document, version) {
  if (typeof document !== "object" || document === null) return null;
  const versions = document.versions;
  if (typeof versions !== "object" || versions === null) return null;
  const row = versions[version];
  if (typeof row !== "object" || row === null) return null;
  const dist = row.dist;
  if (typeof dist !== "object" || dist === null) return null;
  const record = dist;
  return {
    tarball: typeof record.tarball === "string" ? record.tarball : "",
    integrity: typeof record.integrity === "string" ? record.integrity : "",
    shasum: typeof record.shasum === "string" ? record.shasum : ""
  };
}
function tarEntries(archive) {
  const entries = [];
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    const name2 = header.toString("utf8", 0, 100).replace(/\0.*$/s, "");
    if (name2.length === 0) break;
    const sizeField = header.toString("utf8", 124, 136).replace(/\0.*$/s, "").trim();
    const size = sizeField.length === 0 ? 0 : Number.parseInt(sizeField, 8);
    if (!Number.isFinite(size) || size < 0) break;
    const dataStart = offset + 512;
    if (dataStart + size > archive.length) break;
    entries.push({ name: name2, data: archive.subarray(dataStart, dataStart + size) });
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}
function binaryFromTarball(gzipped) {
  let archive;
  try {
    archive = gunzipSync(gzipped);
  } catch {
    return null;
  }
  for (const entry of tarEntries(archive)) {
    const name2 = entry.name.replace(/^\.\//, "");
    if (name2 === `package/${RG_ENTRY}`) return entry.data;
  }
  return null;
}
var META_TIMEOUT_MS = 1e4;
var TARBALL_TIMEOUT_MS = 6e4;
var TARBALL_CAP = 32 * 1024 * 1024;
var BINARY_MAGIC = {
  "linux-x64": [Buffer.from([127, 69, 76, 70])],
  "linux-arm64": [Buffer.from([127, 69, 76, 70])],
  "darwin-x64": [
    Buffer.from([254, 237, 250, 206]),
    Buffer.from([206, 250, 237, 254]),
    Buffer.from([202, 254, 186, 190]),
    Buffer.from([190, 186, 254, 202])
  ],
  "darwin-arm64": [
    Buffer.from([207, 250, 237, 254]),
    Buffer.from([254, 237, 250, 207]),
    Buffer.from([202, 254, 186, 190]),
    Buffer.from([190, 186, 254, 202])
  ]
};
function binaryMatchesPlatform(binary, platform) {
  return BINARY_MAGIC[platform].some((magic) => binary.length >= magic.length && binary.subarray(0, magic.length).equals(magic));
}
function verifyTarball(tarball, dist) {
  const matches = (algorithm, expected) => {
    const actual = createHash(algorithm).update(tarball).digest();
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
  const sri = /^(sha256|sha384|sha512)-([A-Za-z0-9+/=]+)$/.exec(dist.integrity.trim());
  if (sri !== null) {
    const algorithm = sri[1];
    if (!matches(algorithm, Buffer.from(sri[2], "base64"))) {
      throw new Error(`tarball ${dist.tarball} does not match its published ${algorithm} integrity`);
    }
    return;
  }
  if (dist.shasum.trim().length > 0) {
    if (!matches("sha1", Buffer.from(dist.shasum.trim(), "hex"))) {
      throw new Error(`tarball ${dist.tarball} does not match its published sha1 shasum`);
    }
  }
}
async function readCapped(response, cap, url) {
  const declared = Number(response.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > cap) {
    throw new Error(`${url} announced ${declared} bytes, over the ${cap}-byte limit`);
  }
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === void 0) continue;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => void 0);
      throw new Error(`${url} returned more than the ${cap}-byte limit`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
function networkError(error, url, timeoutMs) {
  const name2 = error?.name;
  if (name2 === "TimeoutError" || name2 === "AbortError") return new Error(`${url} did not answer within ${timeoutMs / 1e3}s`);
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${url} failed: ${message}`);
}
async function fetchRgBinary(options) {
  const doFetch = options.fetchImpl ?? fetch;
  const metaUrl = metadataUrl(options.registry, options.platform);
  const metaResponse = await doFetch(metaUrl, {
    headers: { accept: "application/json", "user-agent": "dsh-permission-remote" },
    signal: AbortSignal.timeout(META_TIMEOUT_MS)
  }).catch((error) => {
    throw networkError(error, metaUrl, META_TIMEOUT_MS);
  });
  if (!metaResponse.ok) throw new Error(`registry ${metaUrl} answered ${metaResponse.status}`);
  const document = await metaResponse.json();
  const version = publishedVersion(document);
  if (version.length === 0) throw new Error(`registry ${metaUrl} listed no version`);
  const dist = publishedDist(document, version);
  const url = dist !== null && dist.tarball.length > 0 ? dist.tarball : tarballUrl(options.registry, options.platform, version);
  const response = await doFetch(url, { signal: AbortSignal.timeout(TARBALL_TIMEOUT_MS) }).catch((error) => {
    throw networkError(error, url, TARBALL_TIMEOUT_MS);
  });
  if (!response.ok) throw new Error(`tarball ${url} answered ${response.status}`);
  const tarball = await readCapped(response, TARBALL_CAP, url);
  if (dist !== null) verifyTarball(tarball, { ...dist, tarball: url });
  const binary = binaryFromTarball(tarball);
  if (binary === null || binary.length === 0) throw new Error(`tarball ${url} carried no ${RG_ENTRY}`);
  if (!binaryMatchesPlatform(binary, options.platform)) {
    throw new Error(`tarball ${url} carried a binary that is not built for ${options.platform}`);
  }
  return { version, binary };
}

// src/mount-manager.ts
import { createHash as createHash2 } from "node:crypto";
import { mkdtemp, mkdir, readdir as readdir2, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as join2 } from "node:path";
import { spawn } from "node:child_process";

// src/router.ts
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { posix } from "node:path";
function defaultRemoteRoot(env = process.env) {
  if (env.DSH_SSH_REMOTE_ROOT) return path.resolve(String(env.DSH_SSH_REMOTE_ROOT));
  const home = env.DSH_HOME ? String(env.DSH_HOME) : path.join(os.homedir(), ".dsh");
  return path.join(home, "remote");
}
var remoteRootOverride = null;
var supersededRoots = [];
function setRemoteRootOverride(root) {
  const text2 = root === null ? "" : String(root).trim();
  remoteRootOverride = text2.length === 0 ? null : path.resolve(text2);
  invalidateCanonicalRoots();
}
function addSupersededRoot(root) {
  const text2 = String(root ?? "").trim();
  if (text2.length === 0) return;
  const resolved = path.resolve(text2);
  if (resolved === remoteRoot()) return;
  if (!supersededRoots.includes(resolved)) {
    supersededRoots.push(resolved);
    invalidateCanonicalRoots();
  }
}
function clearSupersededRoots() {
  supersededRoots.length = 0;
  invalidateCanonicalRoots();
}
function routingRoots(env = process.env) {
  const roots = [remoteRoot(env)];
  for (const root of supersededRoots) {
    if (!roots.includes(root)) roots.push(root);
  }
  return roots;
}
function pathSpellings(target) {
  const out = [target];
  try {
    const real = realpathSync(target);
    if (real !== target) out.push(real);
  } catch {
  }
  return out;
}
function canonicalRoutingRoots(env = process.env) {
  const roots = [];
  for (const root of routingRoots(env)) {
    for (const spelling of pathSpellings(root)) {
      if (!roots.includes(spelling)) roots.push(spelling);
    }
  }
  return roots;
}
var routingRootsEpoch = 0;
var canonicalCache;
function invalidateCanonicalRoots() {
  routingRootsEpoch += 1;
  canonicalCache = void 0;
}
function canonicalRoutingRootsCached(env = process.env) {
  const key = `${routingRootsEpoch}\0${env.DSH_SSH_REMOTE_ROOT ?? ""}\0${env.DSH_HOME ?? ""}\0${env.HOME ?? ""}`;
  if (canonicalCache !== void 0 && canonicalCache.key === key) return canonicalCache.roots;
  const roots = canonicalRoutingRoots(env);
  canonicalCache = { key, roots };
  return roots;
}
function remoteRoot(env = process.env) {
  if (remoteRootOverride !== null) return remoteRootOverride;
  return defaultRemoteRoot(env);
}
function expandRemoteRoot(input, env = process.env) {
  const text2 = String(input ?? "").trim();
  if (text2.length === 0) return null;
  const home = env.HOME && String(env.HOME).length > 0 ? String(env.HOME) : os.homedir();
  let expanded = text2;
  if (text2 === "~") expanded = home;
  else if (text2.startsWith("~/")) expanded = path.join(home, text2.slice(2));
  if (!path.isAbsolute(expanded)) return null;
  return path.resolve(expanded);
}
function isValidHostId(hostId) {
  return /^[a-z][a-z0-9-]*$/.test(hostId);
}
function encodeRemotePath(remotePath) {
  return Buffer.from(remotePath, "utf8").toString("base64url");
}
function decodeRemotePath(encoded) {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  let text2;
  try {
    text2 = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (encodeRemotePath(text2) !== encoded) return null;
  return text2;
}
function mapRemoteToLocal(hostId, remotePath, env = process.env) {
  if (!isValidHostId(hostId)) return null;
  if (!posix.isAbsolute(remotePath)) return null;
  return path.join(remoteRoot(env), hostId, encodeRemotePath(remotePath));
}
var PRESENT_CACHE_DIR = ".deliverables";
function presentCacheRoot(env = process.env) {
  return path.join(remoteRoot(env), PRESENT_CACHE_DIR);
}
function presentCacheRoots(env = process.env) {
  return canonicalRoutingRootsCached(env).map((root) => path.join(root, PRESENT_CACHE_DIR));
}
function isPresentCachePath(absolute, env = process.env) {
  if (typeof absolute !== "string" || absolute.length === 0) return false;
  if (!path.isAbsolute(absolute)) return false;
  const target = path.resolve(absolute);
  for (const root of presentCacheRoots(env)) {
    const rel = path.relative(path.resolve(root), target);
    if (rel === "") return true;
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
    return true;
  }
  return false;
}
function routeUnderRoot(root, cwd) {
  if (!cwd) return { kind: "local" };
  const rel = path.relative(root, cwd);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return { kind: "local" };
  const segments = rel.split(path.sep).filter((segment) => segment.length > 0);
  if (segments.length < 2) return { kind: "local" };
  const hostId = segments[0];
  const encoded = segments[1];
  if (!isValidHostId(hostId)) return { kind: "local" };
  const remotePath = decodeRemotePath(encoded);
  if (remotePath === null || !remotePath.startsWith("/")) return { kind: "local" };
  const extra = segments.slice(2);
  const remoteCwd = extra.length === 0 ? remotePath : posix.join(remotePath, ...extra);
  return { kind: "remote", hostId, remoteCwd, placeholderCwd: cwd };
}
function routeByCwd(cwd, env = process.env) {
  if (!cwd) return { kind: "local" };
  const roots = canonicalRoutingRootsCached(env);
  for (const spelling of pathSpellings(cwd)) {
    for (const root of roots) {
      const route = routeUnderRoot(root, spelling);
      if (route.kind === "remote") {
        return spelling === cwd ? route : { ...route, placeholderCwd: cwd };
      }
    }
  }
  return { kind: "local" };
}
function isRemotePlaceholderPath(absolute, env = process.env) {
  if (typeof absolute !== "string" || absolute.length === 0) return false;
  if (!path.isAbsolute(absolute)) return false;
  return routeByCwd(absolute, env).kind === "remote";
}
function workspaceBinding(cwd, env = process.env) {
  if (!cwd) return null;
  for (const spelling of pathSpellings(cwd)) {
    for (const root of canonicalRoutingRoots(env)) {
      const rel = path.relative(root, spelling);
      if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) continue;
      const segments = rel.split(path.sep).filter((segment) => segment.length > 0);
      if (segments.length < 2) continue;
      const hostId = segments[0];
      if (!isValidHostId(hostId)) continue;
      const remotePath = decodeRemotePath(segments[1]);
      if (remotePath === null || !remotePath.startsWith("/")) continue;
      const normalized = normalizeRemoteDirectory(remotePath);
      if (normalized === null) continue;
      return { hostId, remotePath: normalized };
    }
  }
  return null;
}
function resolveRemotePath(requestedPath, remoteCwd, placeholderCwd) {
  if (!posix.isAbsolute(requestedPath)) {
    const rel2 = path.relative(placeholderCwd, requestedPath);
    if (rel2 !== "" && !rel2.startsWith("..") && !path.isAbsolute(rel2)) {
      return posix.join(remoteCwd, rel2.split(path.sep).join("/"));
    }
    return posix.normalize(posix.resolve(remoteCwd, requestedPath));
  }
  const rel = posix.relative(placeholderCwd, requestedPath);
  if (rel !== "" && !rel.startsWith("..") && !posix.isAbsolute(rel)) {
    return posix.join(remoteCwd, rel);
  }
  return posix.normalize(requestedPath);
}
function normalizeRemoteDirectory(remotePath) {
  const text2 = remotePath.trim();
  if (!posix.isAbsolute(text2)) return null;
  return posix.normalize(text2).replace(/\/+$/, "") || "/";
}
function listingPath(requested, home) {
  const text2 = requested.trim();
  if (text2.length === 0) return "/";
  if (text2 === "~") return home;
  if (text2.startsWith("~/")) return posix.join(home, text2.slice(2)).replace(/\/+$/, "") || "/";
  return text2;
}
function childDirectoryPath(parent, rawName) {
  const name2 = rawName.trim();
  if (name2.length === 0) return { error: "empty" };
  if (name2 === "." || name2 === "..") return { error: "dot" };
  if (name2.includes("/") || name2.includes("\0")) return { error: "separator" };
  const root = parent.length === 0 ? "/" : parent;
  return { path: root === "/" ? `/${name2}` : `${root.replace(/\/$/, "")}/${name2}` };
}
function toPlaceholderPath(remotePath, hostId, env = process.env) {
  const normalized = posix.normalize(remotePath);
  const local = mapRemoteToLocal(hostId, normalized, env);
  if (local === null) return normalized;
  return local;
}
function toModelPath(remotePath, route, env = process.env) {
  const normalized = posix.normalize(remotePath);
  const rel = posix.relative(route.remoteCwd, normalized);
  if (rel === "") return route.placeholderCwd;
  if (rel !== "" && !rel.startsWith("..") && !posix.isAbsolute(rel)) {
    return path.join(route.placeholderCwd, ...rel.split("/"));
  }
  return toPlaceholderPath(normalized, route.hostId, env);
}

// src/ssh-pool.ts
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix as posix2 } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { PassThrough } from "node:stream";

// src/ssh2-client.ts
import ssh2 from "ssh2";
var Client = ssh2.Client;

// src/pool-claim.ts
function claimPending(map, key, create) {
  const existing = map.get(key);
  if (existing !== void 0) return existing;
  const pending = create().catch((error) => {
    if (map.get(key) === pending) map.delete(key);
    throw error;
  });
  map.set(key, pending);
  return pending;
}

// src/shell-quote.ts
function shQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
function shJoin(argv) {
  return argv.map(shQuote).join(" ");
}

// src/ssh-pool.ts
var OUTPUT_CAP = 1024 * 1024;
var FORWARD_OPEN_TIMEOUT_MS = 1e4;
var CHANNEL_OPEN_TIMEOUT_MS = 1e4;
var channelOpenWindowMs = CHANNEL_OPEN_TIMEOUT_MS;
var DEFAULT_SLOT_WAIT_TIMEOUT_MS = 6e4;
var slotWaitBackstopMs = DEFAULT_SLOT_WAIT_TIMEOUT_MS;
function abortError() {
  const error = new Error("SSH operation aborted");
  error.name = "AbortError";
  return error;
}
function takeChannelText(decoder, chunk) {
  return decoder.write(chunk);
}
function truncationMarker(noted) {
  if (noted.current) return "";
  noted.current = true;
  return "\n[output truncated]";
}
function settleThen(work, cleanup) {
  const run = () => {
    try {
      cleanup();
    } catch {
    }
  };
  void work.then(run, run);
}
var CLEANUP_SETTLE_TIMEOUT_MS = 5e3;
var COOPERATIVE_SETTLE_MS = 250;
function settleWithin(work, timeoutMs = CLEANUP_SETTLE_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    work.then(() => true, () => true),
    new Promise((resolve3) => {
      timer = setTimeout(() => resolve3(false), timeoutMs);
    })
  ]).finally(() => {
    if (timer !== void 0) clearTimeout(timer);
  });
}
async function settleConfirmed(work, timeoutMs) {
  let timer;
  return Promise.race([
    work.then((value) => value !== false, () => false),
    new Promise((resolve3) => {
      timer = setTimeout(() => resolve3(false), timeoutMs);
    })
  ]).finally(() => {
    if (timer !== void 0) clearTimeout(timer);
  });
}
function detachOnAbort(work, signal) {
  if (signal === void 0) return work;
  if (signal.aborted) {
    work.catch(() => void 0);
    return Promise.reject(abortError());
  }
  return new Promise((resolve3, reject) => {
    let settled = false;
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = () => {
      work.catch(() => void 0);
      finish(() => reject(abortError()));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    work.then(
      (value) => finish(() => resolve3(value)),
      (error) => finish(() => reject(error))
    );
  });
}
function openWatchdog(callback) {
  const started = Date.now();
  const timer = setTimeout(() => {
    callback(Date.now() - started);
  }, channelOpenWindowMs);
  timer.unref?.();
  return {
    settle: () => clearTimeout(timer)
  };
}
function remainingBudget(deadline, fallbackMs) {
  if (deadline === void 0) return fallbackMs;
  return Math.max(1, deadline - Date.now());
}
var SFTP_REQUEST_TIMEOUT_MS = 1e4;
var sftpRequestWindowMs = SFTP_REQUEST_TIMEOUT_MS;
function boundedSftpRequest(work, stage, timeoutMs = sftpRequestWindowMs) {
  if (!(timeoutMs > 0)) {
    work.catch(() => void 0);
    return work;
  }
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new SshFailure(
        `the SFTP request did not answer within ${timeoutMs} ms; the connection may be dead`,
        stage
      ));
    }, Math.min(timeoutMs, 2 ** 31 - 1));
    timer.unref?.();
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== void 0) clearTimeout(timer);
    work.catch(() => void 0);
  });
}
function hostLabel(host) {
  const name2 = host.name.trim();
  return name2.length > 0 ? name2 : host.host;
}
var SSH_KEEPALIVE_INTERVAL_MS = 1e4;
var SSH_KEEPALIVE_COUNT_MAX = 2;
var KEEPALIVE_DETECTION_MS = SSH_KEEPALIVE_INTERVAL_MS * (SSH_KEEPALIVE_COUNT_MAX + 1);
function sshConnectOptions(host) {
  return {
    host: host.host,
    port: host.port,
    username: host.username,
    readyTimeout: 2e4,
    keepaliveInterval: SSH_KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: SSH_KEEPALIVE_COUNT_MAX,
    hostHash: "sha256"
  };
}
var SFTP_STATUS = {
  OK: 0,
  EOF: 1,
  NO_SUCH_FILE: 2,
  PERMISSION_DENIED: 3,
  FAILURE: 4,
  BAD_MESSAGE: 5,
  NO_CONNECTION: 6,
  CONNECTION_LOST: 7,
  OP_UNSUPPORTED: 8
};
var SshFailure = class extends Error {
  constructor(message, stage, status, limitExceeded, connectionDead) {
    super(message);
    this.stage = stage;
    this.status = status;
    this.limitExceeded = limitExceeded;
    this.connectionDead = connectionDead;
    this.name = "SshFailure";
  }
};
function sftpStatusOf(error) {
  if (typeof error !== "object" || error === null) return void 0;
  const code = error.code;
  return typeof code === "number" ? code : void 0;
}
function failureOf(error, stage) {
  return new SshFailure(error.message, stage, sftpStatusOf(error));
}
function sftpFailureStatus(error) {
  if (error instanceof SshFailure && typeof error.status === "number") return error.status;
  return sftpStatusOf(error);
}
function isSftpMissing(error) {
  const status = sftpFailureStatus(error);
  if (status === SFTP_STATUS.NO_SUCH_FILE) return true;
  if (status !== void 0 && status !== SFTP_STATUS.FAILURE) return false;
  return error instanceof Error && /no such file|cannot find|not found|does not exist/i.test(error.message);
}
function isByteLimitExceeded(error) {
  return error instanceof SshFailure && error.limitExceeded === true;
}
function isSftpPermissionDenied(error) {
  const status = sftpFailureStatus(error);
  if (status === SFTP_STATUS.PERMISSION_DENIED) return true;
  if (status !== void 0 && status !== SFTP_STATUS.FAILURE) return false;
  return error instanceof Error && /permission denied/i.test(error.message);
}
function isRetryableOpenFailure(error) {
  if (!(error instanceof SshFailure) || error.stage !== "exec") return false;
  if (error.connectionDead === true) return true;
  return /no response from server|not connected|connection lost/i.test(error.message);
}
function replayFailure(first, retry) {
  const firstText = first instanceof Error ? first.message : String(first);
  const retryText = retry instanceof Error ? retry.message : String(retry);
  return new SshFailure(
    `the SSH connection was judged dead (${firstText}); reconnecting and replaying also failed (${retryText})`,
    "connect",
    void 0,
    void 0,
    true
  );
}
var FINGERPRINT_PREFIX = "SHA256:";
function formatFingerprint(hashedKey) {
  const digest = typeof hashedKey === "string" ? Buffer.from(hashedKey, "hex") : hashedKey;
  return `${FINGERPRINT_PREFIX}${digest.toString("base64").replace(/=+$/, "")}`;
}
function legacyFingerprint(hashedKey) {
  const hex = typeof hashedKey === "string" ? hashedKey : hashedKey.toString("hex");
  return `${FINGERPRINT_PREFIX}${hex}`;
}
function fingerprintMatches(stored, hashedKey) {
  const value = stored.trim();
  if (value.length === 0) return false;
  return value === formatFingerprint(hashedKey) || value === legacyFingerprint(hashedKey);
}
function expandTildePath(input) {
  const text2 = input.trim();
  if (text2 === "~") return homedir();
  if (text2.startsWith("~/") || text2.startsWith("~\\")) return join(homedir(), text2.slice(2));
  return input;
}
var SshPool = class {
  constructor(maxConnections) {
    this.maxConnections = maxConnections;
  }
  live = /* @__PURE__ */ new Map();
  openings = /* @__PURE__ */ new Map();
  waiters = [];
  forwards = /* @__PURE__ */ new Set();
  active = 0;
  disposed = false;
  async dispose() {
    this.disposed = true;
    for (const channel of this.forwards) {
      try {
        channel.destroy();
      } catch {
      }
    }
    this.forwards.clear();
    const pending = [...this.live.values()];
    this.live.clear();
    this.openings.clear();
    const queued = this.waiters.splice(0);
    for (const next of queued) next();
    for (const item of pending) {
      try {
        const live = await item;
        live.markDead();
        await closeLive(live);
      } catch {
      }
    }
  }
  /**
   * Re-arm a disposed pool for the next phase of a test/harness.
   *
   * `dispose()` deliberately leaves the pool permanently disposed; tests that
   * reuse one pool across phases must opt back in explicitly instead of making
   * production unload reversible by default.
   */
  resetForTest() {
    this.disposed = false;
    this.active = 0;
    this.waiters.length = 0;
    this.live.clear();
    this.openings.clear();
  }
  invalidate(hostId) {
    void this.dropSession(hostId);
  }
  /**
   * Close one cached session and wait until its connection slot is free.
   *
   * `reserve` blocks once `maxConnections` is reached, so a retry that opens a
   * new session before the old one releases would wait on itself forever.
   */
  async dropSession(hostId) {
    const current = this.live.get(hostId);
    this.live.delete(hostId);
    if (current === void 0) return;
    try {
      const live = await current;
      live.markDead();
      await closeLive(live);
    } catch {
    }
  }
  /** Whether a session (or an in-flight opening) is cached for this host id. */
  hasSession(hostId) {
    return this.live.has(hostId);
  }
  /**
   * Connection slots not currently reserved.
   *
   * A slot is held from `reserve()` until the connection's `close`/`end`, so
   * an operation that needs two *new* connections must check this before it
   * takes the first one: the first connection cannot close while the operation
   * is streaming, and the second `reserve()` would queue forever.
   */
  freeSlots() {
    if (!Number.isFinite(this.maxConnections)) return 0;
    return Math.max(0, this.maxConnections - this.active);
  }
  /**
   * Open one PTY channel on the host's pooled connection. The connection stays
   * up when the shell exits; `dispose` and `invalidate` close it.
   */
  async openPty(host, secret, request) {
    if (request.signal?.aborted) throw new SshFailure("pty allocation aborted", "pty");
    const live = await this.acquire(host, secret, true, request.signal);
    if (request.signal?.aborted) throw new SshFailure("pty allocation aborted", "pty");
    const channel = await execPty(live.client, request, () => {
      live.markDead();
      void closeLive(live);
    }, request.signal);
    if (request.signal?.aborted) {
      try {
        channel.close();
      } catch {
      }
      throw new SshFailure("pty allocation aborted", "pty");
    }
    return {
      channel,
      onTransportClosed(listener) {
        const onError = (error) => listener(error instanceof Error ? error : new SshFailure(String(error), "pty"));
        const onClose = () => listener(new SshFailure("SSH connection closed", "pty"));
        live.client.on("error", onError);
        live.client.on("close", onClose);
        return () => {
          live.client.off("error", onError);
          live.client.off("close", onClose);
        };
      }
    };
  }
  async exec(host, secret, command, timeoutMs, signal, stdin, onOutput) {
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : void 0;
    const commandHandle = await this.open(host, secret, command, timeoutMs, signal, stdin, onOutput, deadline);
    try {
      return await commandHandle.done;
    } catch (error) {
      if (signal?.aborted === true || !isRetryableOpenFailure(error)) throw error;
      if (deadline !== void 0 && Date.now() >= deadline) throw error;
      await this.dropSession(host.id);
      if (deadline !== void 0 && Date.now() >= deadline) throw error;
      try {
        const retried = await this.open(host, secret, command, timeoutMs, signal, stdin, onOutput, deadline);
        return await retried.done;
      } catch (retryError) {
        throw replayFailure(error, retryError);
      }
    }
  }
  /**
   * `timeoutMs` of 0 waits until the command exits, the signal aborts, or
   * `close` kills its channel.
   *
   * `deadline` is an absolute epoch-millisecond budget shared with the caller's
   * other stages (`exec`'s replay). Every stage below draws from it: the queue
   * wait, ssh2's handshake, the channel-open watchdog and the command timer.
   * Without it each stage restarted a full `timeoutMs`, so the parts summed to
   * more than the caller asked for.
   */
  async open(host, secret, command, timeoutMs, signal, stdin, onOutput, deadline) {
    const live = await this.acquire(host, secret, true, signal, timeoutMs, deadline);
    const commandTimeoutMs = remainingBudget(deadline, timeoutMs);
    const commandHandle = openChannel(
      live.client,
      command,
      commandTimeoutMs,
      stdin,
      onOutput,
      () => {
        live.markDead();
        void closeLive(live);
      }
    );
    if (signal !== void 0) {
      const abort = () => commandHandle.close();
      if (signal.aborted) commandHandle.close();
      else signal.addEventListener("abort", abort, { once: true });
      settleThen(commandHandle.done, () => signal.removeEventListener("abort", abort));
    }
    return commandHandle;
  }
  /**
   * Open one raw exec channel with live stdout/stderr streams. This is the
   * transport used by the PTC shim; unlike {@link open}, it does not buffer
   * output and it keeps the child descriptor open for the control channel.
   */
  async openPtcExec(host, secret, command, signal) {
    const live = await this.acquire(host, secret, true, signal);
    if (signal?.aborted === true) throw abortError();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const queued = [];
    let ending = false;
    let stream;
    let settled = false;
    let resolveDone = () => void 0;
    let rejectDone = () => void 0;
    let closeTimer;
    const done = new Promise((resolve3, reject) => {
      resolveDone = resolve3;
      rejectDone = reject;
    });
    const finish = (code, signalValue) => {
      if (settled) return;
      settled = true;
      if (closeTimer !== void 0) {
        clearTimeout(closeTimer);
        closeTimer = void 0;
      }
      stdout.end();
      stderr.end();
      resolveDone({
        ...exitFields("exit", code, signalValue),
        stdout: "",
        stderr: "",
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false
      });
    };
    const close = () => {
      if (settled) return;
      if (stream === void 0) {
        finish(null, "KILL");
        return;
      }
      try {
        stream.signal?.("KILL", () => void 0);
      } catch {
      }
      try {
        stream.close();
      } catch {
      }
      if (closeTimer === void 0) {
        closeTimer = setTimeout(() => finish(null, "KILL"), 1e3);
      }
    };
    try {
      const watchdog = openWatchdog((waitedMs) => {
        if (settled || stream !== void 0) return;
        settled = true;
        if (closeTimer !== void 0) clearTimeout(closeTimer);
        stdout.end();
        stderr.end();
        live.markDead();
        void closeLive(live);
        rejectDone(new SshFailure(
          `the SSH connection did not answer the channel-open request within ${waitedMs} ms; the link is probably dead`,
          "exec",
          void 0,
          void 0,
          true
        ));
      });
      live.client.exec(command, (error, opened) => {
        watchdog.settle();
        if (error) {
          if (!settled) {
            settled = true;
            stdout.end();
            stderr.end();
            rejectDone(new SshFailure(error.message, "exec"));
          }
          return;
        }
        stream = opened;
        if (settled) {
          try {
            stream.close();
          } catch {
          }
          return;
        }
        stream.on("data", (chunk) => {
          if (!settled) stdout.write(chunk);
        });
        stream.stderr.on("data", (chunk) => {
          if (!settled) stderr.write(chunk);
        });
        stream.on("close", (code, signalValue) => finish(code, signalValue));
        for (const chunk of queued) stream.write(chunk);
        queued.length = 0;
        if (ending) stream.end();
        if (signal?.aborted === true) close();
      });
    } catch (error) {
      if (!settled) {
        settled = true;
        stdout.end();
        stderr.end();
        rejectDone(error instanceof Error ? error : new SshFailure(String(error), "exec"));
      }
    }
    if (signal !== void 0) {
      const abort = () => close();
      signal.addEventListener("abort", abort, { once: true });
      settleThen(done, () => signal.removeEventListener("abort", abort));
    }
    return {
      stdout,
      stderr,
      done,
      write: (data) => {
        if (settled) return;
        if (stream === void 0) {
          queued.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
          return;
        }
        try {
          stream.write(data);
        } catch {
        }
      },
      end: () => {
        if (settled) return;
        ending = true;
        if (stream === void 0) return;
        try {
          stream.end();
        } catch {
        }
      },
      close
    };
  }
  /**
   * One long-lived exec whose stdin is a series of probe lines. The caller
   * owns the lifetime. This is the model terminal's foreground probe: a new
   * `exec` per poll would spend a session slot every 50ms.
   */
  async openEval(host, secret, command, signal) {
    const opened = await this.openPtcExec(host, secret, command, signal);
    opened.stderr.on("error", () => void 0);
    opened.stderr.resume();
    void opened.done.catch(() => void 0);
    return {
      stdout: opened.stdout,
      write: (data) => opened.write(data),
      close: () => opened.close()
    };
  }
  /** Open one direct-streamlocal channel for the PTC control socket. */
  async forwardOutStreamLocal(host, secret, socketPath, signal) {
    const live = await this.acquire(host, secret, true, signal);
    if (signal?.aborted === true) throw abortError();
    const client = live.client;
    return await new Promise((resolve3, reject) => {
      let settled = false;
      let timer;
      const onAbort = () => finish(abortError());
      const finish = (error, channel) => {
        if (settled) {
          channel?.destroy();
          return;
        }
        settled = true;
        if (timer !== void 0) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error !== void 0) {
          channel?.destroy();
          reject(error);
          return;
        }
        this.forwards.add(channel);
        channel.once("close", () => this.forwards.delete(channel));
        resolve3(channel);
      };
      timer = setTimeout(() => finish(new SshFailure("streamlocal forward timed out", "forward-streamlocal")), FORWARD_OPEN_TIMEOUT_MS);
      if (signal !== void 0) {
        if (signal.aborted) {
          finish(abortError());
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        client.openssh_forwardOutStreamLocal(socketPath, (error, channel) => {
          if (error !== void 0 || channel === void 0) {
            finish(new SshFailure(error?.message ?? "streamlocal forward returned no channel", "forward-streamlocal"));
            return;
          }
          if (signal?.aborted === true) {
            finish(abortError(), channel);
            return;
          }
          finish(void 0, channel);
        });
      } catch (error) {
        finish(error instanceof Error ? error : new SshFailure(String(error), "forward-streamlocal"));
      }
    });
  }
  /** Open one direct-tcpip channel for the PTC control socket fallback. */
  async forwardOutTcp(host, secret, hostname, port, signal) {
    const live = await this.acquire(host, secret, true, signal);
    if (signal?.aborted === true) throw abortError();
    const client = live.client;
    return await new Promise((resolve3, reject) => {
      let settled = false;
      let timer;
      const onAbort = () => finish(abortError());
      const finish = (error, channel) => {
        if (settled) {
          channel?.destroy();
          return;
        }
        settled = true;
        if (timer !== void 0) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error !== void 0) {
          channel?.destroy();
          reject(error);
          return;
        }
        this.forwards.add(channel);
        channel.once("close", () => this.forwards.delete(channel));
        resolve3(channel);
      };
      timer = setTimeout(() => finish(new SshFailure("tcp forward timed out", "forward-tcp")), FORWARD_OPEN_TIMEOUT_MS);
      if (signal !== void 0) {
        if (signal.aborted) {
          finish(abortError());
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        client.forwardOut("127.0.0.1", 0, hostname, port, (error, channel) => {
          if (error !== void 0 || channel === void 0) {
            finish(new SshFailure(error?.message ?? "tcp forward returned no channel", "forward-tcp"));
            return;
          }
          if (signal?.aborted === true) {
            finish(abortError(), channel);
            return;
          }
          finish(void 0, channel);
        });
      } catch (error) {
        finish(error instanceof Error ? error : new SshFailure(String(error), "forward-tcp"));
      }
    });
  }
  /** Connect far enough to read the host key. Does not persist trust. */
  async offerFingerprint(host, secret) {
    const stored = host.fingerprint.trim();
    let offered = "";
    let live;
    try {
      live = await connect(host, secret, (key) => {
        offered = formatFingerprint(key);
        return fingerprintMatches(stored, key);
      });
      const banner = await openChannel(live, "echo ok", 15e3).done;
      return { fingerprint: stored, trusted: true, banner: banner.stdout.trim() };
    } catch (error) {
      if (offered.length > 0 && offered !== stored) {
        return { fingerprint: offered, trusted: false, banner: "" };
      }
      throw error;
    } finally {
      live?.end();
    }
  }
  async sftpRead(host, secret, remotePath, maxBytes, signal) {
    if (signal?.aborted) throw new SshFailure("sftp read aborted", "sftp-read");
    const session = await this.sftp(host, secret, signal);
    if (maxBytes !== void 0) {
      const size = await boundedSftpRequest(statSize(session, remotePath), "sftp-read");
      if (size > maxBytes) throw new SshFailure(`file is ${size} bytes, over the ${maxBytes} byte limit`, "sftp-read", void 0, true);
      return readAllCapped(session, remotePath, maxBytes, signal);
    }
    if (signal !== void 0) return readAllCapped(session, remotePath, Number.MAX_SAFE_INTEGER, signal);
    return boundedSftpRequest(readAll(session, remotePath), "sftp-read");
  }
  /**
   * Open a transfer-scoped SFTP channel on the host's shared SSH connection.
   *
   * Unlike {@link sftp}, the channel is not cached and is not shared with any
   * other caller. Closing it on failure therefore cannot disturb a concurrent
   * `ssh_read`, file tree listing, or PTC file operation.
   */
  async openSftpLease(host, secret, signal) {
    const live = await this.acquire(host, secret, true, signal);
    if (signal?.aborted === true) throw abortError();
    const session = await openSftp(live.client, void 0, () => {
      live.markDead();
      void closeLive(live);
    }, signal);
    let closing;
    let settled = false;
    return {
      api: session.api,
      settled: () => settled,
      close: () => {
        closing ??= (async () => {
          session.end();
          settled = await settleWithin(session.closed, CLEANUP_SETTLE_TIMEOUT_MS);
        })();
        return closing;
      }
    };
  }
  /**
   * Stream one local file to an existing remote path.
   *
   * `maxBytes` of `0` means the operator chose no ceiling: the copy still
   * moves one chunk at a time, and a full disk fails the write instead of
   * growing the process without bound.
   */
  async sftpSendLocal(host, secret, localPath, remotePath, options = {}) {
    const session = await this.sftp(host, secret, options.signal);
    return streamLocalToSftp(session, localPath, remotePath, options.maxBytes ?? 0, options.signal);
  }
  /** {@link sftpSendLocal} on a transfer lease, so a failure cannot touch other SFTP work. */
  async sftpSendLocalOn(lease, localPath, remotePath, options = {}) {
    return streamLocalToSftp(lease.api, localPath, remotePath, options.maxBytes ?? 0, options.signal);
  }
  /**
   * Stream a chunk source onto an existing remote path.
   *
   * The source is read lazily, so a caller can hand over another host's SFTP
   * chunks without buffering the file. `maxBytes` of `0` still writes one
   * bounded window at a time.
   */
  async sftpSendChunks(host, secret, remotePath, source, options = {}) {
    const session = await this.sftp(host, secret, options.signal);
    return streamChunksToSftp(session, remotePath, source, options);
  }
  /** {@link sftpSendChunks} on a transfer lease. */
  async sftpSendChunksOn(lease, remotePath, source, options = {}) {
    return streamChunksToSftp(lease.api, remotePath, source, options);
  }
  async sftpWrite(host, secret, remotePath, body) {
    const session = await this.sftp(host, secret);
    await boundedSftpRequest(writeAll(session, remotePath, body), "sftp-write");
  }
  async sftpRename(host, secret, fromPath, toPath) {
    const session = await this.sftp(host, secret);
    await boundedSftpRequest(renameRemote(session, fromPath, toPath), "sftp-rename");
  }
  async sftpRealpath(host, secret, remotePath) {
    const session = await this.sftp(host, secret);
    return boundedSftpRequest(realpathOf(session, remotePath), "sftp-realpath");
  }
  async sftpStat(host, secret, remotePath) {
    const session = await this.sftp(host, secret);
    return boundedSftpRequest(statInfo(session, remotePath), "sftp-stat");
  }
  async sftpList(host, secret, remotePath) {
    const session = await this.sftp(host, secret);
    const rows = await boundedSftpRequest(readdir(session, remotePath), "sftp-list");
    return rows.filter((row) => row.filename.length > 0 && row.filename !== "." && row.filename !== ".." && !row.filename.includes("/") && !row.filename.includes("\\") && attrsFrom(row.attrs, row.longname).type === "directory").map((row) => ({
      name: row.filename,
      path: remotePath === "/" ? `/${row.filename}` : `${remotePath.replace(/\/$/, "")}/${row.filename}`
    })).sort((a, b) => a.name.localeCompare(b.name));
  }
  /**
   * Create one directory. `recursive` is off by default on purpose: a picker
   * creates a child of a directory it just listed, so a missing parent means
   * the listing went stale and creating a deep tree would hide that.
   */
  async sftpMkdir(host, secret, remotePath) {
    const session = await this.sftp(host, secret);
    await boundedSftpRequest(makeDirectory(session, remotePath), "sftp-mkdir");
  }
  async sftp(host, secret, signal) {
    const live = await this.acquire(host, secret, true, signal);
    if (live.sftp === void 0) {
      let opening;
      opening = openSftp(
        live.client,
        () => {
          if (live.sftp === opening) live.sftp = void 0;
        },
        // A dead link is not a protocol fault: the whole connection is gone, so
        // dropping only the SFTP channel would leave the next call to wait on
        // the same dead socket again.
        () => {
          if (live.sftp === opening) live.sftp = void 0;
          live.markDead();
          void closeLive(live);
        },
        signal
      ).catch((error) => {
        if (live.sftp === opening) live.sftp = void 0;
        throw error;
      });
      live.sftp = opening;
    }
    const session = await live.sftp;
    return session.api;
  }
  async sftpUpload(host, secret, localPath, remotePath) {
    const body = await readFile(localPath);
    const dir = remotePath.slice(0, remotePath.lastIndexOf("/"));
    if (dir.length > 0) {
      await this.exec(host, secret, `mkdir -p ${shJoin([dir])} && chmod 700 ${shJoin([dir])}`, 2e4);
    }
    await this.sftpWrite(host, secret, remotePath, body);
    await this.exec(host, secret, `chmod 755 ${shJoin([remotePath])}`, 15e3);
  }
  /**
   * Place a data file. The parent directory is private. The file itself keeps
   * the remote umask: `sftpUpload` marks a binary executable, and a document
   * must not become one.
   */
  async sftpPutFile(host, secret, localPath, remotePath, allowedRoot, limits) {
    const dir = remotePath.slice(0, remotePath.lastIndexOf("/"));
    const signal = limits?.signal;
    if (dir.length > 0) {
      await this.exec(host, secret, `mkdir -p ${shJoin([dir])} && chmod 700 ${shJoin([dir])}`, 2e4, signal);
      if (signal?.aborted === true) throw abortError();
      if (allowedRoot !== void 0) {
        const realDir = await this.sftpRealpath(host, secret, dir);
        if (!remotePathWithin(allowedRoot, realDir)) {
          throw new Error(`upload directory ${dir} escapes ${allowedRoot}`);
        }
      }
    }
    const previous = await this.sftpAttrs(host, secret, remotePath, false).catch(() => void 0);
    const temporary = `${remotePath}.tmp-${process.pid}-${randomUUID()}`;
    const lease = await this.openSftpLease(host, secret, signal);
    const publish2 = (async () => {
      await streamLocalToSftp(lease.api, localPath, temporary, limits?.maxBytes ?? 0, signal);
      try {
        await renameRemote(lease.api, temporary, remotePath);
      } catch {
        const moved = await this.exec(host, secret, `mv -f ${shJoin([temporary, remotePath])}`, 2e4, signal);
        if (moved.code !== 0) throw new Error(moved.stderr || "remote upload rename failed");
      }
      if (previous?.mode !== void 0) {
        const mode = (previous.mode & 4095).toString(8);
        await this.exec(host, secret, `chmod ${mode} ${shJoin([remotePath])}`, 15e3).catch(() => void 0);
      }
    })();
    try {
      await finishOrCleanup(publish2, signal, async () => {
        await this.exec(host, secret, `rm -f ${shJoin([temporary])}`, 15e3).catch(() => void 0);
      }, async () => {
        await lease.close();
        return lease.settled?.() !== false;
      });
    } catch (error) {
      const failure2 = signal?.aborted === true ? abortError() : error;
      if (lease.settled?.() === false && failure2 instanceof Error) {
        try {
          failure2.message = `${failure2.message}; the SFTP channel did not confirm its close, so a temporary file may remain: ${temporary}`;
        } catch {
        }
      }
      throw failure2;
    } finally {
      void lease.close();
    }
  }
  /**
   * Write one private file from memory.
   *
   * The parent directory is `0700`. The file is written beside the target,
   * `chmod 600`'d, then renamed over it. `sftpPutFile` cannot do this: it
   * reads a local path, keeps the remote umask for a new file, and restores
   * the previous mode of an existing one. A rename that refuses an existing
   * target falls back to `mv -f`, which keeps the temporary file's mode.
   */
  async publishPrivateFile(host, secret, remotePath, body) {
    const dir = remotePath.slice(0, remotePath.lastIndexOf("/"));
    if (dir.length > 0) {
      await this.exec(host, secret, `mkdir -p ${shJoin([dir])} && chmod 700 ${shJoin([dir])}`, 2e4);
    }
    const temporary = `${remotePath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await this.sftpWrite(host, secret, temporary, body);
      await this.exec(host, secret, `chmod 600 ${shJoin([temporary])}`, 15e3);
      try {
        await this.sftpRename(host, secret, temporary, remotePath);
      } catch {
        const moved = await this.exec(host, secret, `mv -f ${shJoin([temporary, remotePath])}`, 2e4);
        if (moved.code !== 0) throw new Error(moved.stderr || "remote publish rename failed");
      }
    } catch (error) {
      await this.exec(host, secret, `rm -f ${shJoin([temporary])}`, 15e3).catch(() => void 0);
      throw error;
    }
  }
  async sftpAttrs(host, secret, remotePath, follow, signal) {
    const session = await this.sftp(host, secret, signal);
    const info = await attrsOf(session, remotePath, follow);
    if (info === void 0 || info.mode !== void 0 || info.type !== "other") return info;
    return { ...info, type: await this.classifyRemoteType(host, secret, remotePath, follow) };
  }
  async classifyRemoteType(host, secret, remotePath, follow) {
    const path5 = shJoin([remotePath]);
    const command = follow ? `if [ -d ${path5} ]; then echo directory; elif [ -f ${path5} ]; then echo file; else echo other; fi` : `if [ -L ${path5} ]; then echo symlink; elif [ -d ${path5} ]; then echo directory; elif [ -f ${path5} ]; then echo file; else echo other; fi`;
    try {
      const result = await this.exec(host, secret, command, 15e3);
      const kind = result.stdout.trim();
      if (result.code === 0 && (kind === "file" || kind === "directory" || kind === "symlink" || kind === "other")) return kind;
    } catch {
    }
    return "other";
  }
  /** The symlink target. A non-link rejects; the caller decides which errors mean that. */
  async sftpReadLink(host, secret, remotePath) {
    const session = await this.sftp(host, secret);
    return boundedSftpRequest(readLinkOf(session, remotePath), "sftp-readlink");
  }
  /**
   * Whether `remotePath` can be opened as a directory. The names are not read:
   * a mode-less `stat` only needs the open to succeed.
   */
  async sftpProbeDir(host, secret, remotePath) {
    const session = await this.sftp(host, secret);
    await boundedSftpRequest(probeOpenDir(session, remotePath), "sftp-list");
  }
  /** Files and directories. The settings picker uses {@link sftpList}, which drops files. */
  async sftpReadDir(host, secret, remotePath) {
    const session = await this.sftp(host, secret);
    const rows = await boundedSftpRequest(readdir(session, remotePath), "sftp-list");
    const entries = [];
    for (const row of rows) {
      if (row.filename === "." || row.filename === ".." || row.filename.includes("/") || row.filename.includes("\\")) continue;
      const attrs = attrsFrom(row.attrs, row.longname);
      entries.push({ name: row.filename, type: attrs.type, size: attrs.size, mtime: attrs.mtime });
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    return entries;
  }
  /** One byte window. A short reply is read again until the window is full or a read returns nothing. */
  async sftpReadAt(host, secret, remotePath, offset, length) {
    const session = await this.sftp(host, secret);
    return boundedSftpRequest(readOpenRange(session, remotePath, offset, length), "sftp-read");
  }
  /** Chunks from one open handle. Stopping the generator closes the handle. */
  async *sftpReadChunks(host, secret, remotePath, signal) {
    if (signal?.aborted) throw new SshFailure("sftp read aborted", "sftp-read");
    const session = await this.sftp(host, secret, signal);
    yield* readOpenChunks(session, remotePath, signal);
  }
  /** {@link sftpReadChunks} on a transfer lease. */
  async *sftpReadChunksOn(lease, remotePath, signal) {
    if (signal?.aborted) throw new SshFailure("sftp read aborted", "sftp-read");
    yield* readOpenChunks(lease.api, remotePath, signal);
  }
  /**
   * One caller's view of the host's connection.
   *
   * The connection itself is shared: `claimPending` hands every concurrent
   * caller the same opening. A caller's `signal` therefore may not cancel it —
   * that would reject every other caller waiting on the same host, and a
   * transfer's deadline would surface as a failure of an unrelated read or
   * terminal. Cancellation detaches this caller only. When the last waiting
   * caller detaches before the connection is up, the opening is aborted so no
   * unused connection is created and no slot is held for it.
   */
  acquire(host, secret, requireTrust, signal, queueWaitMs, deadline) {
    if (this.disposed) return Promise.reject(new SshFailure("SSH pool is disposed", "connect"));
    let state = this.openings.get(host.id);
    if (state !== void 0 && state.controller.signal.aborted) {
      state = void 0;
      this.live.delete(host.id);
    }
    if (state === void 0) {
      state = { waiters: 0, settled: false, controller: new AbortController(), reserved: false };
      this.openings.set(host.id, state);
    }
    const joined = state;
    joined.waiters += 1;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      joined.waiters -= 1;
      if (joined.waiters > 0) return;
      if (!joined.controller.signal.aborted) joined.controller.abort();
      this.forgetOpening(host.id, joined);
    };
    const opening = claimPending(this.live, host.id, () => this.openLive(host, secret, requireTrust, joined));
    void opening.then(
      () => {
        joined.settled = true;
        this.forgetOpening(host.id, joined);
      },
      () => {
        joined.settled = true;
        this.forgetOpening(host.id, joined);
      }
    );
    const shared = detachOnAbort(opening, signal).finally(leave);
    return this.boundQueueWait(shared, joined, host, queueWaitMs, leave, deadline);
  }
  /**
   * Stop waiting for a usable connection once this caller's budget elapses.
   *
   * The bound covers the whole wait, not only the queue: a slot taken on a dead
   * network still has to complete a handshake, and ssh2's own `readyTimeout` is
   * a fixed 20 s that knows nothing about the tool call. Bounding only the queue
   * left a 3 s command returning after 30 s.
   *
   * The queue has no other deadline: a slot returns only when its connection
   * closes, and a pooled connection outlives every command, so a caller behind a
   * full pool would wait until the plugin unloads. That is the hang the model saw
   * as "the remote takes forever to connect". A caller that set no deadline of
   * its own is bounded by {@link slotWaitBackstopMs}.
   *
   * Only this caller detaches. The shared opening keeps its queue position for
   * the other callers on the host, and when the last one leaves the opening is
   * cancelled and the slot released instead of dialing for nobody
   * (`openLive` re-checks the waiter count and aborts its own connect).
   */
  boundQueueWait(work, state, host, limit, leave, deadline) {
    const fallback = limit !== void 0 && limit > 0 ? limit : slotWaitBackstopMs;
    if (!(fallback > 0)) return work;
    const bound = deadline === void 0 ? fallback : remainingBudget(deadline, fallback);
    return new Promise((resolve3, reject) => {
      let settled = false;
      const finish = (settle) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        settle();
      };
      const timer = setTimeout(() => {
        if (settled) return;
        work.catch(() => void 0);
        leave();
        finish(() => reject(state.reserved ? new SshFailure(
          `the SSH connection to ${hostLabel(host)} did not become ready within ${bound} ms`,
          "connect"
        ) : new SshFailure(
          `no free SSH connection slot for ${hostLabel(host)} within ${bound} ms: ${this.maxConnections} connection${this.maxConnections === 1 ? "" : "s"} are held by this host or other hosts and a slot returns only when its connection closes. Close a sidebar terminal, or raise maxConnections in the plugin config`,
          "slots"
        )));
      }, Math.min(bound, 2 ** 31 - 1));
      timer.unref?.();
      work.then(
        (value) => finish(() => resolve3(value)),
        (error) => finish(() => reject(error))
      );
    });
  }
  forgetOpening(hostId, state) {
    if (state.settled && state.waiters <= 0 && this.openings.get(hostId) === state) this.openings.delete(hostId);
  }
  /**
   * Establish the connection every caller for this host shares.
   *
   * It never receives a caller's signal. It checks the shared waiter count after
   * reserving a slot and after connecting, so an opening whose last caller gave
   * up releases the slot instead of caching a connection nobody asked for.
   */
  openLive(host, secret, requireTrust, state) {
    return (async () => {
      await this.reserve();
      state.reserved = true;
      if (this.disposed) {
        this.release();
        throw new SshFailure("SSH pool is disposed", "connect");
      }
      if (state.waiters <= 0) {
        this.release();
        throw abortError();
      }
      try {
        const client = await connect(host, secret, (key) => {
          if (!requireTrust) return true;
          return fingerprintMatches(host.fingerprint, key);
        }, state.controller.signal);
        if (state.waiters <= 0) {
          client.end();
          throw abortError();
        }
        if (this.disposed) {
          client.end();
          throw new SshFailure("SSH pool is disposed", "connect");
        }
        const live = {
          client,
          hostId: host.id,
          markDead: () => drop()
        };
        let released = false;
        const drop = () => {
          if (released) return;
          released = true;
          const current = this.live.get(host.id);
          void current?.then((value) => {
            if (value === live) this.live.delete(host.id);
          }).catch(() => void 0);
          void live.sftp?.then((session) => session.end()).catch(() => void 0);
          this.release();
        };
        client.on("close", drop);
        client.on("end", drop);
        return live;
      } catch (error) {
        this.release();
        throw error;
      }
    })();
  }
  /**
   * Take one connection slot, waiting for a free one.
   *
   * This is part of the host's shared opening, so it takes no caller signal:
   * cancelling it would reject the opening that every concurrent caller on the
   * same host is waiting on. A caller whose deadline fires while it is queued
   * detaches; if it was the last one, `openLive` cancels the opening and
   * releases the slot before connecting.
   */
  reserve() {
    if (this.disposed) return Promise.reject(new SshFailure("SSH pool is disposed", "connect"));
    if (this.active < this.maxConnections) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve3) => {
      const grant = () => {
        this.active += 1;
        resolve3();
      };
      this.waiters.push(grant);
    });
  }
  release() {
    this.active -= 1;
    const next = this.waiters.shift();
    if (next !== void 0) next();
  }
};
function connect(host, secret, accept, signal) {
  return new Promise((resolve3, reject) => {
    const client = new Client();
    let settled = false;
    const detach = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    const fail2 = (error) => {
      detach();
      client.end();
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new SshFailure(String(error), "connect"));
    };
    const onAbort = () => {
      fail2(abortError());
    };
    if (signal?.aborted === true) {
      fail2(abortError());
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    client.once("ready", () => {
      detach();
      if (settled) {
        client.end();
        return;
      }
      settled = true;
      client.setNoDelay(true);
      resolve3(client);
    });
    client.once("error", fail2);
    client.on("error", () => void 0);
    const options = {
      ...sshConnectOptions(host),
      hostVerifier: (key) => accept(key)
    };
    if (host.auth === "password") {
      if (!secret.password) {
        fail2(new SshFailure("password is not stored for this host", "auth"));
        return;
      }
      options.password = secret.password;
    } else if (host.privateKeyPath.trim().length > 0) {
      void readFile(expandTildePath(host.privateKeyPath)).then((key) => {
        options.privateKey = key;
        if (secret.passphrase) options.passphrase = secret.passphrase;
        if (settled) return;
        client.connect(options);
      }).catch(fail2);
      return;
    }
    if (settled) return;
    client.connect(options);
  });
}
function exitFields(cause, code, signal) {
  if (cause !== "exit") return { code: null, signal: "KILL" };
  return { code: code ?? null, signal: signal ?? null };
}
var SESSION_TABLE_FULL = /channel open failure:\s*open failed/i;
function channelLimitMessage(error) {
  if (!(error instanceof Error) || !SESSION_TABLE_FULL.test(error.message)) return void 0;
  return new SshFailure(
    "this host refused another SSH session. File transfer and remote commands share this connection, so closing a sidebar terminal may not free a slot. Close one of those, or raise MaxSessions in the remote sshd_config.",
    "pty"
  );
}
function execPty(client, request, onDeadLink, signal) {
  return new Promise((resolve3, reject) => {
    let settled = false;
    let watchdog;
    const detach = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    const settle = () => {
      if (settled) return false;
      settled = true;
      watchdog?.settle();
      detach();
      return true;
    };
    const onAbort = () => {
      if (!settle()) return;
      reject(new SshFailure("pty allocation aborted", "pty"));
    };
    if (signal?.aborted === true) {
      reject(new SshFailure("pty allocation aborted", "pty"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    watchdog = openWatchdog((waitedMs) => {
      if (!settle()) return;
      onDeadLink?.();
      reject(new SshFailure(
        `the SSH connection did not answer the PTY channel request within ${waitedMs} ms; the link is probably dead`,
        "pty",
        void 0,
        void 0,
        true
      ));
    });
    client.exec(request.command, {
      pty: { term: request.term, cols: request.cols, rows: request.rows }
    }, (error, stream) => {
      if (!settle()) {
        try {
          ;
          stream?.close();
        } catch {
        }
        return;
      }
      if (error) {
        reject(channelLimitMessage(error) ?? new SshFailure(error.message, "pty"));
        return;
      }
      resolve3(stream);
    });
  });
}
function openChannel(client, command, timeoutMs, stdin, onOutput, onDeadLink) {
  let settled = false;
  let cause = "exit";
  let stream;
  let resolveDone = () => void 0;
  let rejectDone = () => void 0;
  const done = new Promise((resolve3, reject) => {
    resolveDone = resolve3;
    rejectDone = reject;
  });
  const stdout = [];
  const stderr = [];
  let stdoutTruncated = false;
  let stderrTruncated = false;
  const decoders = {
    stdout: new StringDecoder("utf8"),
    stderr: new StringDecoder("utf8")
  };
  const decoderEnded = { stdout: false, stderr: false };
  const truncationNoted = { current: false };
  const emit = (which, text2) => {
    if (text2.length === 0 || onOutput === void 0) return;
    try {
      onOutput({ stream: which, text: text2 });
    } catch {
    }
  };
  const flushDecoder = (which) => {
    if (decoderEnded[which]) return;
    decoderEnded[which] = true;
    emit(which, decoders[which].end());
  };
  const markTruncation = (which) => {
    flushDecoder(which);
    emit(which, truncationMarker(truncationNoted));
  };
  const finish = (code, signal) => {
    if (settled) return;
    settled = true;
    watchdog.settle();
    flushDecoder("stdout");
    flushDecoder("stderr");
    clearTimeout(timer);
    clearTimeout(fallback);
    resolveDone({
      ...exitFields(cause, code, signal),
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
      timedOut: cause === "timeout",
      stdoutTruncated,
      stderrTruncated
    });
  };
  let fallback;
  const stop = (next) => {
    if (settled || cause !== "exit") return;
    cause = next;
    if (stream === void 0) {
      finish(null, null);
      return;
    }
    try {
      stream.signal?.("KILL", () => void 0);
    } catch {
    }
    try {
      stream.close();
    } catch {
    }
    fallback = setTimeout(() => finish(null, "KILL"), 2e3);
  };
  const timer = timeoutMs > 0 ? setTimeout(() => stop("timeout"), Math.min(timeoutMs, 2 ** 31 - 1)) : void 0;
  const watchdog = openWatchdog((waitedMs) => {
    if (settled || stream !== void 0) return;
    settled = true;
    cause = "timeout";
    clearTimeout(timer);
    clearTimeout(fallback);
    flushDecoder("stdout");
    flushDecoder("stderr");
    onDeadLink?.();
    rejectDone(new SshFailure(
      `the SSH connection did not answer the channel-open request within ${waitedMs} ms; the link is probably dead`,
      "exec",
      void 0,
      void 0,
      true
    ));
  });
  try {
    client.exec(command, (error, opened) => {
      if (error) {
        watchdog.settle();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          rejectDone(new SshFailure(error.message, "exec"));
        }
        return;
      }
      watchdog.settle();
      if (settled) {
        try {
          ;
          opened.close();
        } catch {
        }
        return;
      }
      stream = opened;
      const push = (target, chunk, which) => {
        const used = target.reduce((sum, part) => sum + part.length, 0);
        const room = OUTPUT_CAP - used;
        if (room <= 0) {
          if (which === "stdout") stdoutTruncated = true;
          else stderrTruncated = true;
          markTruncation(which);
          stop("truncate");
          return;
        }
        const kept = Buffer.from(chunk.subarray(0, Math.min(chunk.length, room)));
        target.push(kept);
        emit(which, takeChannelText(decoders[which], kept));
        if (kept.length < chunk.length) {
          if (which === "stdout") stdoutTruncated = true;
          else stderrTruncated = true;
          markTruncation(which);
          stop("truncate");
        }
      };
      stream.on("data", (chunk) => push(stdout, chunk, "stdout"));
      stream.stderr.on("data", (chunk) => push(stderr, chunk, "stderr"));
      stream.on("close", (code, signal) => finish(code, signal));
      if (stdin !== void 0 && cause === "exit") {
        stream.write(typeof stdin === "string" ? Buffer.from(stdin) : stdin);
        stream.end();
      }
      if (cause !== "exit") {
        try {
          stream.signal?.("KILL", () => void 0);
        } catch {
        }
        try {
          stream.close();
        } catch {
        }
      }
    });
  } catch (error) {
    watchdog.settle();
    settled = true;
    clearTimeout(timer);
    clearTimeout(fallback);
    rejectDone(error instanceof Error ? new SshFailure(error.message, "exec") : new SshFailure(String(error), "exec"));
  }
  return { done, close: () => stop("cancel") };
}
function openSftp(client, onFatal, onDeadLink, signal) {
  return new Promise((resolve3, reject) => {
    let settled = false;
    const watchdog = openWatchdog((waitedMs) => {
      if (settled) return;
      settled = true;
      detach();
      onDeadLink?.();
      reject(new SshFailure(
        `the SSH connection did not answer the SFTP channel request within ${waitedMs} ms; the link is probably dead`,
        "sftp",
        void 0,
        void 0,
        true
      ));
    });
    const onAbort = () => {
      if (settled) return;
      settled = true;
      watchdog.settle();
      detach();
      reject(new SshFailure("sftp channel open aborted", "sftp"));
    };
    const detach = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    if (signal?.aborted === true) {
      watchdog.settle();
      reject(new SshFailure("sftp channel open aborted", "sftp"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    client.sftp((error, sftp) => {
      watchdog.settle();
      detach();
      if (settled) {
        try {
          ;
          sftp?.end?.();
        } catch {
        }
        return;
      }
      settled = true;
      if (error) {
        reject(new SshFailure(error.message, "sftp"));
        return;
      }
      const api = sftp;
      api.on("error", () => {
        onFatal?.();
      });
      let resolveClosed = () => void 0;
      const closed = new Promise((resolve4) => {
        resolveClosed = resolve4;
      });
      api.on("end", resolveClosed);
      api.on("close", resolveClosed);
      resolve3({
        api,
        closed,
        end: () => {
          try {
            api.end();
          } catch {
          }
        }
      });
    });
  });
}
async function closeLive(live) {
  try {
    const session = await live.sftp;
    session?.end();
  } catch {
  }
  try {
    live.client.end();
  } catch {
  }
}
function statInfo(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.stat(remotePath, (error, stats) => {
      if (error) reject(failureOf(error, "sftp-stat"));
      else resolve3({
        isDirectory: stats.isDirectory(),
        size: stats.size,
        mode: typeof stats.mode === "number" ? stats.mode : void 0,
        // Do not turn an absent permission field into `'other'`: callers must
        // know that the server did not answer the type question.
        type: typeof stats.mode === "number" ? listingType(stats) : void 0
      });
    });
  });
}
function statSize(sftp, remotePath) {
  return statInfo(sftp, remotePath).then((info) => info.size);
}
function readAll(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.readFile(remotePath, (error, data) => {
      if (error) reject(failureOf(error, "sftp-read"));
      else resolve3(data);
    });
  });
}
async function readAllCapped(sftp, remotePath, maxBytes, signal) {
  let total = 0;
  const parts = [];
  for await (const chunk of readOpenChunks(sftp, remotePath, signal)) {
    total += chunk.length;
    if (total > maxBytes) throw new SshFailure(`file is over the ${maxBytes} byte limit`, "sftp-read", void 0, true);
    parts.push(chunk);
  }
  return parts.length === 0 ? Buffer.alloc(0) : Buffer.concat(parts, total);
}
function writeAll(sftp, remotePath, body) {
  return new Promise((resolve3, reject) => {
    sftp.writeFile(remotePath, body, (error) => {
      if (error) reject(failureOf(error, "sftp-write"));
      else resolve3();
    });
  });
}
function makeDirectory(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.mkdir(remotePath, (error) => {
      if (error) reject(failureOf(error, "sftp-mkdir"));
      else resolve3();
    });
  });
}
function realpathOf(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.realpath(remotePath, (error, resolved) => {
      if (error) reject(failureOf(error, "sftp-realpath"));
      else resolve3(resolved);
    });
  });
}
async function probeOpenDir(sftp, remotePath) {
  const handle = await new Promise((resolve3, reject) => {
    sftp.opendir(remotePath, (error, opened) => {
      if (error || opened === void 0) reject(error === void 0 ? new SshFailure("sftp opendir failed", "sftp-list") : failureOf(error, "sftp-list"));
      else resolve3(opened);
    });
  });
  await new Promise((resolve3) => {
    sftp.close(handle, () => resolve3());
  });
}
function readdir(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.readdir(remotePath, (error, list) => {
      if (error) reject(failureOf(error, "sftp-list"));
      else resolve3(list);
    });
  });
}
var READ_CHUNK = 64 * 1024;
var READ_BUDGET = 1024 * 1024;
var MAX_INFLIGHT_READS = 16;
function readChunkBytes(sftp) {
  const packet = sftp._maxReadLen;
  if (typeof packet !== "number" || !Number.isSafeInteger(packet) || packet <= READ_CHUNK) return READ_CHUNK;
  return Math.min(packet, 256 * 1024);
}
var LONGNAME_KIND = /^([dlbcps-])[r-][w-][xsStT-]/;
function listingType(stats, longname) {
  const link = typeof stats.isSymbolicLink === "function" && stats.isSymbolicLink();
  const file = typeof stats.isFile === "function" && stats.isFile();
  const fromMode = link ? "symlink" : stats.isDirectory() ? "directory" : file ? "file" : "other";
  if (typeof stats.mode === "number") return fromMode;
  const mark = LONGNAME_KIND.exec(longname ?? "")?.[1];
  if (mark === "d") return "directory";
  if (mark === "l") return "symlink";
  if (mark === "-") return "file";
  return fromMode;
}
function attrsFrom(stats, longname) {
  return {
    type: listingType(stats, longname),
    size: stats.size,
    mtime: typeof stats.mtime === "number" ? stats.mtime : 0,
    ...typeof stats.mode === "number" ? { mode: stats.mode } : {}
  };
}
function readLinkOf(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.readlink(remotePath, (error, target) => {
      if (error) reject(failureOf(error, "sftp-readlink"));
      else if (target === void 0) reject(new SshFailure("Response missing link info", "sftp-readlink"));
      else resolve3(target);
    });
  });
}
function remotePathWithin(root, candidate) {
  const rel = posix2.relative(posix2.normalize(root), posix2.normalize(candidate));
  return rel === "" || !rel.startsWith("..") && !posix2.isAbsolute(rel);
}
async function renameRemote(sftp, fromPath, toPath) {
  const call = (method) => new Promise((resolve3, reject) => {
    const done = (error) => {
      if (error) reject(failureOf(error, "sftp-rename"));
      else resolve3();
    };
    if (method === "ext" && sftp.ext_openssh_rename !== void 0) sftp.ext_openssh_rename(fromPath, toPath, done);
    else sftp.rename(fromPath, toPath, done);
  });
  if (sftp.ext_openssh_rename === void 0) {
    await call("standard");
    return;
  }
  try {
    await call("ext");
  } catch {
    await call("standard");
  }
}
async function attrsOf(sftp, remotePath, follow) {
  let stats;
  try {
    stats = await new Promise((resolve3, reject) => {
      const finish = (error, value) => {
        if (error) reject(error);
        else if (value === void 0) reject(new SshFailure("stat returned no attributes", follow ? "sftp-stat" : "sftp-lstat"));
        else resolve3(value);
      };
      if (follow) sftp.stat(remotePath, finish);
      else sftp.lstat(remotePath, finish);
    });
  } catch (error) {
    if (isSftpMissing(error)) return void 0;
    throw failureOf(error instanceof Error ? error : new Error(String(error)), follow ? "sftp-stat" : "sftp-lstat");
  }
  const info = attrsFrom(stats);
  if (info.mode !== void 0 || info.type !== "other") return info;
  if (!follow) {
    try {
      await readLinkOf(sftp, remotePath);
      return { ...info, type: "symlink" };
    } catch (error) {
      if (isSftpMissing(error) || isSftpPermissionDenied(error)) return info;
    }
  }
  try {
    await probeOpenDir(sftp, remotePath);
    return { ...info, type: "directory" };
  } catch (error) {
    if (isSftpMissing(error) || isSftpPermissionDenied(error)) return info;
    return info;
  }
}
function openRead(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.open(remotePath, "r", (error, handle) => {
      if (error || handle === void 0) reject(error === void 0 ? new SshFailure("sftp open failed", "sftp-read") : failureOf(error, "sftp-read"));
      else resolve3(handle);
    });
  });
}
function readAt(sftp, handle, position, length) {
  const buf = Buffer.alloc(length);
  return new Promise((resolve3, reject) => {
    sftp.read(handle, buf, 0, length, position, (error, bytesRead) => {
      if (error) reject(failureOf(error, "sftp-read"));
      else resolve3(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    });
  });
}
function closeHandle(sftp, handle) {
  return new Promise((resolve3) => {
    sftp.close(handle, () => resolve3());
  });
}
async function readOpenRange(sftp, remotePath, offset, length) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) {
    throw new SshFailure("read range is not a non-negative safe integer", "sftp-read");
  }
  if (length === 0) return Buffer.alloc(0);
  const handle = await openRead(sftp, remotePath);
  try {
    const parts = [];
    let got = 0;
    while (got < length) {
      const chunk = await readAt(sftp, handle, offset + got, length - got);
      if (chunk.length === 0) break;
      parts.push(chunk);
      got += chunk.length;
    }
    if (parts.length === 0) return Buffer.alloc(0);
    const only = parts[0];
    if (parts.length === 1 && only !== void 0) return only;
    return Buffer.concat(parts, got);
  } finally {
    await closeHandle(sftp, handle);
  }
}
var WRITE_CHUNK = READ_CHUNK;
var WRITE_BUDGET = 1024 * 1024;
var MAX_INFLIGHT_WRITES = 32;
function writeChunkBytes(sftp) {
  const packet = sftp._maxWriteLen;
  if (typeof packet !== "number" || !Number.isSafeInteger(packet) || packet < 8 * 1024) return WRITE_CHUNK;
  return Math.min(packet, 256 * 1024);
}
function openWrite(sftp, remotePath) {
  return new Promise((resolve3, reject) => {
    sftp.open(remotePath, "w", (error, handle) => {
      if (error || handle === void 0) reject(error === void 0 ? new SshFailure("sftp open failed", "sftp-write") : failureOf(error, "sftp-write"));
      else resolve3(handle);
    });
  });
}
function writeAt(sftp, handle, data, position) {
  return new Promise((resolve3, reject) => {
    const step = (offset) => {
      const length = data.length - offset;
      sftp.write(handle, data, offset, length, position + offset, (error, endOffset) => {
        if (error) {
          reject(failureOf(error, "sftp-write"));
          return;
        }
        if (typeof endOffset !== "number") {
          resolve3();
          return;
        }
        if (endOffset <= offset) {
          reject(new SshFailure("sftp write made no progress", "sftp-write"));
          return;
        }
        if (endOffset >= offset + length) resolve3();
        else step(endOffset);
      });
    };
    step(0);
  });
}
async function finishOrCleanup(work, signal, cleanup, beforeCleanup) {
  try {
    return await raceAbort(work, signal);
  } catch (error) {
    const deadline = Date.now() + CLEANUP_SETTLE_TIMEOUT_MS;
    const remaining = () => Math.max(250, deadline - Date.now());
    await settleWithin(work, COOPERATIVE_SETTLE_MS);
    if (beforeCleanup !== void 0) {
      const confirmed = await settleConfirmed(Promise.resolve().then(beforeCleanup), remaining());
      if (!confirmed) throw error;
    }
    await settleWithin(cleanup(), remaining());
    throw error;
  }
}
function raceAbort(work, signal) {
  if (signal === void 0) return work;
  if (signal.aborted) {
    work.catch(() => void 0);
    return Promise.reject(abortError());
  }
  return new Promise((resolve3, reject) => {
    let settled = false;
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = () => {
      work.catch(() => void 0);
      finish(() => reject(abortError()));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    work.then(
      (value) => finish(() => resolve3(value)),
      (error) => finish(() => reject(error))
    );
  });
}
async function streamChunksToSftp(sftp, remotePath, source, options = {}) {
  const maxBytes = options.maxBytes ?? 0;
  const signal = options.signal;
  const label = options.overflowLabel ?? "local file";
  if (signal?.aborted) throw abortError();
  const inflight = [];
  let inflightBytes = 0;
  let failure2;
  const track = (job, bytes) => {
    inflightBytes += bytes;
    const tracked = job.then(() => void 0, (error) => {
      if (failure2 === void 0) failure2 = error;
    }).finally(() => {
      inflightBytes -= bytes;
      const index = inflight.indexOf(tracked);
      if (index >= 0) inflight.splice(index, 1);
    });
    inflight.push(tracked);
  };
  const drainFailure = async () => {
    const pending = inflight.splice(0);
    await settleWithin(Promise.all(pending));
    throw failure2;
  };
  const consume = async (all, nextBytes = 0) => {
    if (failure2 !== void 0) await drainFailure();
    while (inflight.length > 0 && (all || inflight.length >= MAX_INFLIGHT_WRITES || inflightBytes + nextBytes > WRITE_BUDGET)) {
      await Promise.race(inflight);
      if (failure2 !== void 0) await drainFailure();
      if (!all && inflight.length < MAX_INFLIGHT_WRITES && inflightBytes + nextBytes <= WRITE_BUDGET) return;
    }
    if (failure2 !== void 0) await drainFailure();
  };
  const iterator = source[Symbol.asyncIterator]();
  let remote;
  let finished = false;
  let position = 0;
  try {
    const opening = openWrite(sftp, remotePath);
    try {
      remote = await raceAbort(opening, signal);
    } catch (error) {
      if (signal?.aborted === true) {
        await settleWithin(opening.then((value) => closeHandle(sftp, value)), COOPERATIVE_SETTLE_MS);
      }
      throw error;
    }
    while (true) {
      if (failure2 !== void 0) await drainFailure();
      if (signal?.aborted) {
        await settleWithin(Promise.all(inflight.splice(0)));
        throw abortError();
      }
      const step = await raceAbort(iterator.next(), signal);
      if (step.done === true) {
        finished = true;
        break;
      }
      const data = step.value;
      if (data.length === 0) {
        if (failure2 !== void 0) await drainFailure();
        continue;
      }
      await consume(false, data.length);
      position += data.length;
      if (maxBytes > 0 && position > maxBytes) {
        await consume(true);
        throw new SshFailure(`${label} is over the ${maxBytes} byte transfer ceiling`, "sftp-write", void 0, true);
      }
      track(raceAbort(writeAt(sftp, remote, data, position - data.length), signal), data.length);
    }
    await consume(true);
    return position;
  } finally {
    if (remote !== void 0) await settleWithin(raceAbort(closeHandle(sftp, remote), signal), COOPERATIVE_SETTLE_MS);
    if (!finished && typeof iterator.return === "function") {
      await settleWithin(raceAbort(Promise.resolve().then(() => iterator.return()), signal), COOPERATIVE_SETTLE_MS);
    }
  }
}
async function* localChunks(local, chunkBytes, signal) {
  const chunk = Buffer.alloc(chunkBytes);
  while (true) {
    if (signal?.aborted) throw abortError();
    const { bytesRead } = await local.read(chunk, 0, chunk.length, null);
    if (bytesRead === 0) return;
    yield Buffer.from(chunk.subarray(0, bytesRead));
  }
}
async function streamLocalToSftp(sftp, localPath, remotePath, maxBytes, signal) {
  if (signal?.aborted) throw abortError();
  const noFollow = process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW;
  const nonBlock = fsConstants.O_NONBLOCK ?? 0;
  const local = await open(localPath, fsConstants.O_RDONLY | nonBlock | noFollow);
  try {
    const info = await local.stat();
    if (!info.isFile()) throw new Error(`local path is not a regular file: ${localPath}`);
    if (signal?.aborted) throw abortError();
    return await streamChunksToSftp(sftp, remotePath, localChunks(local, writeChunkBytes(sftp), signal), { maxBytes, signal });
  } finally {
    await settleWithin(raceAbort(local.close().catch(() => void 0), signal));
  }
}
async function* readOpenChunks(sftp, remotePath, signal) {
  const bound = (work, stage) => boundedSftpRequest(work, stage);
  const opening = bound(openRead(sftp, remotePath), "sftp-read");
  let handle;
  try {
    handle = await raceAbort(opening, signal);
  } catch (error) {
    if (signal?.aborted === true) {
      await settleWithin(opening.then((value) => closeHandle(sftp, value)), COOPERATIVE_SETTLE_MS);
    }
    throw error;
  }
  const chunkBytes = readChunkBytes(sftp);
  const window = Math.max(1, Math.min(MAX_INFLIGHT_READS, Math.floor(READ_BUDGET / chunkBytes)));
  const queued = [];
  let issueAt = 0;
  let position = 0;
  const track = (work) => {
    work.catch(() => void 0);
    return work;
  };
  const issue = () => {
    queued.push(track(raceAbort(bound(readAt(sftp, handle, issueAt, chunkBytes), "sftp-read"), signal)));
    issueAt += chunkBytes;
  };
  const refill = () => {
    while (queued.length < window) issue();
  };
  try {
    refill();
    while (true) {
      if (signal?.aborted) throw new SshFailure("sftp read aborted", "sftp-read");
      const chunk = await queued.shift();
      if (chunk.length === 0) return;
      position += chunk.length;
      if (chunk.length < chunkBytes) {
        for (const dropped of queued.splice(0)) dropped.catch(() => void 0);
        issueAt = position;
      }
      yield chunk;
      refill();
    }
  } finally {
    for (const dropped of queued.splice(0)) dropped.catch(() => void 0);
    await settleWithin(bound(closeHandle(sftp, handle), "sftp-read"));
  }
}

// src/mount-manager.ts
var RETRY_COOLDOWN_MS = 3e4;
var MOUNT_TIMEOUT_MS = 6e4;
var MOUNT_DIR_CACHE_SECONDS_FALLBACK = 3;
var MOUNT_GAVE_UP = "automatic remount gave up";
function keyOf(hostId, remotePath) {
  return `${hostId}\0${remotePath}`;
}
function defaultStateDir() {
  return join2(remoteRoot(), ".mount");
}
function createMountManager(deps) {
  const records = /* @__PURE__ */ new Map();
  const flights = /* @__PURE__ */ new Map();
  const listeners = /* @__PURE__ */ new Set();
  const rootOf = deps.remoteRootOf ?? (() => remoteRoot());
  const dirOf = deps.stateDir ?? defaultStateDir;
  const now = deps.now ?? Date.now;
  const emit = (record) => {
    for (const listener of listeners) {
      try {
        listener(record);
      } catch {
      }
    }
  };
  const publish2 = (record) => {
    records.set(keyOf(record.hostId, record.remotePath), record);
    emit(record);
  };
  const transition = (record, attempts, lastFailureAt) => {
    const previous = stateOf(record.hostId, record.remotePath);
    publish2({
      ...record,
      attempts: attempts ?? previous?.attempts ?? 0,
      lastFailureAt: lastFailureAt ?? previous?.lastFailureAt ?? 0
    });
  };
  const stateOf = (hostId, remotePath) => records.get(keyOf(hostId, remotePath));
  const localPathFor = (hostId, remotePath) => mapRemoteToLocal(hostId, remotePath, { ...process.env, DSH_SSH_REMOTE_ROOT: rootOf() });
  return {
    list() {
      return [...records.values()];
    },
    coversPath(absolute) {
      if (absolute.length === 0) return false;
      for (const record of records.values()) {
        if (record.state !== "mounted") continue;
        const root = record.localPath;
        if (absolute === root) return true;
        if (absolute.startsWith(root.endsWith("/") ? root : `${root}/`)) return true;
      }
      return false;
    },
    ensure(hostId, remotePath, signal) {
      const key = keyOf(hostId, remotePath);
      const running = flights.get(key);
      if (running !== void 0) return running;
      const recent = stateOf(hostId, remotePath);
      const cooldown = deps.retryCooldownMs ?? RETRY_COOLDOWN_MS;
      if (recent !== void 0 && recent.state === "failed" && recent.lastFailureAt > 0 && now() - recent.lastFailureAt < cooldown) {
        return Promise.resolve("failed");
      }
      const flight = (async () => {
        try {
          return await mountOnce(hostId, remotePath, signal);
        } finally {
          flights.delete(key);
        }
      })();
      flights.set(key, flight);
      return flight;
    },
    async release(hostId, remotePath) {
      await releaseOne(hostId, remotePath);
    },
    async releaseHost(hostId) {
      const rows = [...records.values()].filter((record) => record.hostId === hostId);
      await Promise.all(rows.map(async (record) => await releaseOne(hostId, record.remotePath)));
      for (const [key, record] of records) {
        if (record.hostId === hostId) records.delete(key);
      }
    },
    async releaseAll() {
      const rows = [...records.values()];
      await Promise.all(rows.map(async (record) => await releaseOne(record.hostId, record.remotePath)));
    },
    async reconcile(signal) {
      const limit = deps.maxRecoveryAttempts ?? 3;
      const probe = deps.isMounted ?? isMountpoint;
      let recovered = 0;
      let reaped = 0;
      let failed = 0;
      const rows = [...records.values()].filter((record) => record.state === "mounted" || record.state === "failed");
      for (const record of rows) {
        if (signal?.aborted === true) break;
        if (record.state === "mounted" && await probe(record.localPath)) {
          if (record.attempts !== 0) transition({ ...record, state: "mounted", reason: "" }, 0);
          continue;
        }
        if (record.state === "failed" && record.attempts >= limit) {
          if (!record.reason.startsWith(MOUNT_GAVE_UP)) {
            const reason = `${MOUNT_GAVE_UP} after ${record.attempts} attempts; ${record.reason}`;
            transition({ ...record, state: "failed", reason }, record.attempts);
          }
          continue;
        }
        if (record.localPath.length > 0) {
          await (deps.unmount ?? unmountPath)(record.localPath).catch(() => void 0);
          reaped += 1;
        }
        const attempt = record.attempts + 1;
        transition({ ...record, state: "failed", reason: record.reason }, attempt);
        const outcome = await mountOnce(record.hostId, record.remotePath, signal).catch(() => "failed");
        if (outcome === "mounted") {
          recovered += 1;
        } else {
          failed += 1;
          const current = stateOf(record.hostId, record.remotePath);
          if (current !== void 0) transition({ ...current, state: "failed" }, attempt);
        }
      }
      return { recovered, reaped, failed };
    },
    invalidateHost(hostId) {
      for (const [key, record] of records) {
        if (record.hostId === hostId) records.delete(key);
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
  async function mountOnce(hostId, remotePath, signal) {
    const localPath = localPathFor(hostId, remotePath);
    if (localPath === null) return fail2(hostId, remotePath, "", "the remote path cannot be mapped to a local placeholder");
    const wantedReadOnly = deps.readOnlyFor?.(hostId, remotePath) === true;
    const mounted = deps.isMounted ?? isMountpoint;
    if (await mounted(localPath)) {
      const current = records.get(keyOf(hostId, remotePath));
      if (current === void 0) {
        await (deps.unmount ?? unmountPath)(localPath).catch(() => void 0);
      } else if (current.readOnly === wantedReadOnly) {
        transition({ hostId, remotePath, localPath, state: "mounted", reason: "", readOnly: wantedReadOnly }, 0);
        return "mounted";
      } else {
        await (deps.unmount ?? unmountPath)(localPath).catch(() => void 0);
      }
    }
    const host = deps.hostOf(hostId);
    if (host === void 0) return fail2(hostId, remotePath, localPath, `no configured host ${hostId}`);
    const binary = deps.rclonePath();
    if (binary === void 0) return fail2(hostId, remotePath, localPath, "rclone is not installed; install it from Settings \u2192 SSH hosts");
    try {
      await mkdir(localPath, { recursive: true });
      if (deps.clearPluginStage !== void 0) {
        const removed = await deps.clearPluginStage(localPath).catch(() => 0);
        if (removed > 0) {
          deps.logger?.info?.(`[@dsh-permission-remote] cleared ${removed} staged delivery copy(ies) from ${localPath} so it can be mounted`);
        }
      }
      const entries = await readdir2(localPath);
      if (entries.length > 0) {
        return fail2(hostId, remotePath, localPath, `${localPath} is not empty (${entries.length} entr${entries.length === 1 ? "y" : "ies"}); rclone will not mount over it`);
      }
    } catch (error) {
      return fail2(hostId, remotePath, localPath, `cannot prepare the mountpoint: ${describe(error)}`);
    }
    transition({ hostId, remotePath, localPath, state: "mounting", reason: "", readOnly: wantedReadOnly });
    let configPath;
    let written;
    try {
      const pinned = await pinnedHostKeys(host, deps.scanKeys);
      if (pinned.length === 0) {
        return fail2(hostId, remotePath, localPath, `the host key for ${host.host} does not match the fingerprint stored in Settings; refusing to mount over an unverified host`);
      }
      const secret = await deps.secretOf(host);
      written = await writeRcloneConfig(host, pinned, secret, (value) => obscureWithRclone(binary, value));
      configPath = written.path;
      const logFile = join2(dirOf(), `rclone-${hostId}-${now()}.log`);
      await mkdir(dirOf(), { recursive: true });
      const argv = buildMountArgv(host, remotePath, localPath, configPath, logFile, deps.dirCacheSecondsOf?.() ?? MOUNT_DIR_CACHE_SECONDS_FALLBACK, wantedReadOnly);
      const runner = deps.spawnMount ?? spawnMountProcess;
      const result = await runner(binary, argv, logFile, signal);
      if (result.code !== 0) {
        return fail2(hostId, remotePath, localPath, `rclone mount exited ${String(result.code)}: ${result.stderr.slice(0, 400)}`);
      }
      if (!await mounted(localPath)) {
        return fail2(hostId, remotePath, localPath, "rclone reported success but the path is not a mountpoint");
      }
      transition({ hostId, remotePath, localPath, state: "mounted", reason: "", readOnly: wantedReadOnly }, 0, 0);
      deps.logger?.info?.(`[@dsh-permission-remote] mounted ${host.host}:${remotePath} on ${localPath}`);
      return "mounted";
    } catch (error) {
      return fail2(hostId, remotePath, localPath, describe(error));
    } finally {
      if (written !== void 0) {
        await rm(written.dir, { recursive: true, force: true }).catch(() => void 0);
      } else if (configPath !== void 0) {
        await rm(configPath, { force: true }).catch(() => void 0);
      }
    }
  }
  function fail2(hostId, remotePath, localPath, reason) {
    deps.logger?.warn(`[@dsh-permission-remote] mount skipped${localPath.length > 0 ? ` for ${localPath}` : ""}: ${reason}`);
    transition({ hostId, remotePath, localPath, state: "failed", reason, readOnly: false }, void 0, now());
    return "failed";
  }
  async function releaseOne(hostId, remotePath) {
    const key = keyOf(hostId, remotePath);
    const record = records.get(key);
    if (record === void 0) return;
    const localPath = record.localPath;
    const mounted = deps.isMounted ?? isMountpoint;
    try {
      if (await mounted(localPath)) await (deps.unmount ?? unmountPath)(localPath);
    } catch {
    }
    records.delete(key);
    emit({ hostId, remotePath, localPath, state: "absent", reason: "", readOnly: false, attempts: 0, lastFailureAt: 0 });
  }
}
function buildMountArgv(host, remotePath, localPath, configPath, logFile, dirCacheSeconds = MOUNT_DIR_CACHE_SECONDS_FALLBACK, readOnly = false) {
  const cache = Math.max(2, Math.floor(dirCacheSeconds));
  return [
    "--config",
    configPath,
    "mount",
    // `<name>:` selects the config section; the path after it is remote-absolute.
    `${host.id}:${remotePath}`,
    localPath,
    "--daemon",
    // Without this, `--daemon` can exit before the filesystem is live and the
    // caller would report a mount that is not there yet.
    "--daemon-wait",
    "20s",
    // MEASURED, not assumed: `writes` is wrong here even though it reads like
    // "cache writes only". Under `writes`, when another process changes a file
    // on the host, rclone keeps the stale size and the content read fails with
    // `unexpected EOF` → `Input/output error`, permanently until remount. Under
    // `full` the same change is served coherently: the old bytes until the
    // metadata expires, then the new bytes. A broken read is worse than a
    // slightly stale one, so `full` is the correct mode for a workspace backing
    // a Git panel or a file tree.
    "--vfs-cache-mode",
    "full",
    // Bound what `full` may hold on disk. SFTP files are fetched in chunks, so
    // this is the ceiling for the whole mount, not one file.
    "--vfs-cache-max-size",
    "4G",
    "--dir-cache-time",
    `${cache}s`,
    // SFTP has no change notification, so polling is a no-op here: rclone would
    // accept the flag and log nothing, leaving the impression that listings
    // refresh themselves. They don't — the cache simply expires. Polling is
    // therefore left off, and `dir-cache-time` is the documented bound.
    "--poll-interval",
    "0",
    "--log-file",
    logFile,
    // SFTP cannot watch a directory, but polling keeps long-lived listings live.
    "--sftp-idle-timeout",
    "5m",
    // Bound the TCP/SSH handshake itself, so an unreachable host fails inside
    // the deadline above instead of reaching it.
    "--contimeout",
    "20s",
    // A read-only session must not get a writable local view of the remote.
    ...readOnly ? ["--read-only"] : []
  ];
}
async function writeRcloneConfig(host, pinned, secret, obscure) {
  const dir = await mkdtemp(join2(tmpdir(), "dsh-mount-"));
  const path5 = join2(dir, `${host.id}.conf`);
  const lines = [
    `[${host.id}]`,
    "type = sftp",
    `host = ${host.host}`,
    `port = ${host.port}`,
    `user = ${host.username}`,
    "shell_type = unix",
    `host_keys = ${pinned}`
  ];
  const password = secret.password;
  if (typeof password === "string" && password.length > 0) {
    if (obscure === void 0) {
      await rm(dir, { recursive: true, force: true }).catch(() => void 0);
      throw new Error(`host ${host.id}: refusing to write a plaintext password into an rclone config`);
    }
    lines.push(`pass = ${await obscure(password)}`);
  } else if (host.auth === "key" && host.privateKeyPath.length > 0) {
    lines.push(`key_file = ${host.privateKeyPath}`);
  } else if (typeof secret.passphrase === "string" && secret.passphrase.length > 0) {
    await rm(dir, { recursive: true, force: true }).catch(() => void 0);
    throw new Error(`host ${host.id} authenticates with a private key; set privateKeyPath so rclone can read it`);
  }
  await writeFile(path5, `${lines.join("\n")}
`, { mode: 384 });
  return { path: path5, dir };
}
async function pinnedHostKeys(host, scan) {
  const stored = host.fingerprint.trim();
  if (stored.length === 0) return "";
  const scanKeys = scan ?? scanHostKeys;
  let keys;
  try {
    keys = await scanKeys(host.host, host.port);
  } catch {
    return "";
  }
  const pinned = [];
  for (const line of keys.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const [algorithm, blob] = [parts[1] ?? "", parts[2] ?? ""];
    if (algorithm.length === 0 || blob.length === 0) continue;
    const digest = fingerprintOfBlob(blob);
    if (digest === null) continue;
    if (!fingerprintMatches(stored, digest)) continue;
    pinned.push(`${algorithm} ${blob}`);
  }
  return pinned.join(",");
}
function fingerprintOfBlob(blob) {
  let raw;
  try {
    raw = Buffer.from(blob, "base64");
  } catch {
    return null;
  }
  if (raw.length === 0 || raw.toString("base64").replace(/=+$/, "") !== blob.replace(/=+$/, "")) return null;
  return createHash2("sha256").update(raw).digest();
}
async function obscureWithRclone(binary, password) {
  const { spawn: spawnChild } = await import("node:child_process");
  return await new Promise((resolve3, reject) => {
    const child = spawnChild(binary, ["obscure", "-"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("rclone obscure timed out"));
    }, 15e3);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const value = out.trim();
      if (code !== 0 || value.length === 0) {
        reject(new Error(`rclone obscure exited ${String(code)}${err.length > 0 ? `: ${err.trim().slice(0, 200)}` : ""}`));
        return;
      }
      resolve3(value);
    });
    child.stdin.on("error", () => void 0);
    child.stdin.end(password);
  });
}
var KEYSCAN_TTL_MS = 5 * 6e4;
var keyscanCache = /* @__PURE__ */ new Map();
async function scanHostKeysCached(host, port, scanner, now = Date.now) {
  const key = `${host}\0${port}`;
  const at = now();
  const cached = keyscanCache.get(key);
  if (cached !== void 0 && at - cached.at < KEYSCAN_TTL_MS) return cached.keys;
  const keys = await scanner(host, port);
  if (keys.trim().length > 0) keyscanCache.set(key, { at, keys });
  return keys;
}
async function scanHostKeys(host, port, now = Date.now) {
  return await scanHostKeysCached(host, port, runKeyscan, now);
}
async function runKeyscan(host, port) {
  const { execFile } = await import("node:child_process");
  return await new Promise((resolve3, reject) => {
    execFile("ssh-keyscan", ["-p", String(port), "-T", "5", host], { timeout: 15e3 }, (error, stdout) => {
      if (error !== null) reject(error);
      else resolve3(String(stdout));
    });
  });
}
async function isMountpoint(path5) {
  const { execFile } = await import("node:child_process");
  return await new Promise((resolve3) => {
    execFile("mountpoint", ["-q", path5], { timeout: 5e3 }, (error) => resolve3(error === null));
  });
}
async function unmountPath(path5, run) {
  const { execFile } = await import("node:child_process");
  const invoke = run ?? (async (argv) => await new Promise((resolve3) => {
    execFile(argv[0], argv.slice(1), { timeout: 2e4 }, (error) => {
      resolve3(error === null ? 0 : typeof error.code === "number" ? error.code : 1);
    });
  }));
  for (const candidate of [["fusermount3", "-u", path5], ["fusermount", "-u", path5], ["umount", path5]]) {
    const code = await invoke(candidate).catch(() => 1);
    if (code === 0) return;
  }
  throw new Error(`could not unmount ${path5}`);
}
async function spawnMountProcess(binary, argv, logFile, signal, timeoutMs = MOUNT_TIMEOUT_MS) {
  const { open: open6 } = await import("node:fs/promises");
  const handle = await open6(logFile, "w");
  try {
    return await new Promise((resolve3, reject) => {
      const child = spawn(binary, [...argv], {
        stdio: ["ignore", handle.fd, handle.fd],
        detached: true,
        windowsHide: true,
        signal
      });
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
        }
        reject(new Error(`rclone mount did not settle within ${timeoutMs} ms`));
      }, timeoutMs);
      const settle = () => {
        clearTimeout(timer);
      };
      child.on("error", (error) => {
        settle();
        reject(error);
      });
      child.on("exit", (code) => {
        settle();
        resolve3({ code, stderr: "" });
      });
    });
  } finally {
    await handle.close().catch(() => void 0);
  }
}
function describe(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

// src/rclone-fetch.ts
import { createHash as createHash3, timingSafeEqual as timingSafeEqual2 } from "node:crypto";
import { mkdtemp as mkdtemp2, readFile as readFile2, rm as rm2, stat, writeFile as writeFile2 } from "node:fs/promises";
import { tmpdir as tmpdir2 } from "node:os";
import { isAbsolute, join as join3, posix as posix3 } from "node:path";
import { inflateRawSync } from "node:zlib";
import { dshCachePath, resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import { writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
var RCLONE_DOWNLOAD_HOST = "https://downloads.rclone.org";
function isDownloadHostUrl(url) {
  try {
    const parsed = new URL(url);
    const expected = new URL(RCLONE_DOWNLOAD_HOST);
    return parsed.protocol === expected.protocol && parsed.host === expected.host;
  } catch {
    return false;
  }
}
var RCLONE_MIN_VERSION = "1.60.0";
var ARCHIVE_CAP = 128 * 1024 * 1024;
var CHECKSUM_CAP = 1024 * 1024;
var LOCAL_BINARY_CAP = 256 * 1024 * 1024;
var CHECKSUM_TIMEOUT_MS = 2e4;
var ARCHIVE_TIMEOUT_MS = 6e5;
function rclonePlatformOf(platform, arch) {
  if (platform !== "linux" && platform !== "darwin") return null;
  if (arch !== "x64" && arch !== "arm64") return null;
  const os2 = platform === "darwin" ? "darwin" : "linux";
  const cpu = arch === "x64" ? "amd64" : "arm64";
  return `${os2}-${cpu}`;
}
function rcloneChecksumUrl(version) {
  return `${RCLONE_DOWNLOAD_HOST}/${version}/SHA256SUMS`;
}
function rcloneVersionedArchiveUrl(platform, version) {
  return `${RCLONE_DOWNLOAD_HOST}/${version}/rclone-${version}-${platform}.zip`;
}
function rcloneVersionFromDocument(document) {
  const match = /\bv(\d+\.\d+\.\d+)\b/.exec(document.trim());
  return match === null ? null : `v${match[1]}`;
}
function rcloneCachePath(platform, env = process.env) {
  const home = resolveDshHome(void 0, env);
  return dshCachePath({ dshHome: home }, "rclone", platform, "rclone");
}
async function cacheRcloneBinary(platform, binary, env = process.env) {
  const target = rcloneCachePath(platform, env);
  await writeFileAtomic(target, binary, { mode: 493, dirMode: 448 });
  return target;
}
function readZip(archive) {
  const entries = [];
  for (let cursor = 0; cursor + 30 <= archive.length; ) {
    if (archive.readUInt32LE(cursor) !== 67324752) break;
    const flags = archive.readUInt16LE(cursor + 6);
    const method = archive.readUInt16LE(cursor + 8);
    const compressed = archive.readUInt32LE(cursor + 18);
    const nameLength = archive.readUInt16LE(cursor + 26);
    const extraLength = archive.readUInt16LE(cursor + 28);
    const nameStart = cursor + 30;
    const dataStart = nameStart + nameLength + extraLength;
    if (dataStart > archive.length) break;
    const name2 = archive.toString("utf8", nameStart, nameStart + nameLength);
    if ((flags & 8) !== 0 && compressed === 0) break;
    const dataEnd = dataStart + compressed;
    if (dataEnd > archive.length) break;
    const raw = archive.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) {
      try {
        data = inflateRawSync(raw);
      } catch {
        break;
      }
    } else break;
    entries.push({ name: name2.replace(/^\.\//, ""), data });
    cursor = dataEnd;
    if ((flags & 8) !== 0) {
      if (cursor + 4 <= archive.length && archive.readUInt32LE(cursor) === 134695760) cursor += 16;
      else cursor += 12;
    }
  }
  return entries;
}
function binaryFromArchive(archive) {
  let folded = null;
  for (const entry of readZip(archive)) {
    if (entry.name.endsWith("/") || entry.name.length === 0) continue;
    if (posix3.basename(entry.name) !== "rclone") continue;
    if (entry.data.length === 0) continue;
    const parts = entry.name.split("/").filter((part) => part.length > 0);
    if (parts.length === 2 && /^rclone-v\d/.test(parts[0])) return entry.data;
    if (folded === null) folded = entry.data;
  }
  return folded;
}
var EXECUTABLE_MAGIC = {
  linux: [Buffer.from([127, 69, 76, 70])],
  darwin: [
    Buffer.from([254, 237, 250, 206]),
    Buffer.from([206, 250, 237, 254]),
    Buffer.from([202, 254, 186, 190]),
    Buffer.from([190, 186, 254, 202]),
    Buffer.from([207, 250, 237, 254])
  ]
};
function binaryMatchesPlatform2(binary, platform) {
  const family = platform.startsWith("darwin") ? "darwin" : "linux";
  return EXECUTABLE_MAGIC[family].some((magic) => binary.length >= magic.length && binary.subarray(0, magic.length).equals(magic));
}
function checksumForArchive(document, fileName) {
  for (const line of document.split("\n")) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 2) continue;
    const [digest, name2] = [tokens[0] ?? "", tokens[1] ?? ""];
    if (name2.replace(/^\*/, "") !== fileName) continue;
    if (!/^[0-9a-f]{64}$/i.test(digest)) return null;
    return digest.toLowerCase();
  }
  return null;
}
function verifyArchive(archive, expectedHex) {
  if (!/^[0-9a-f]{64}$/i.test(expectedHex)) {
    throw new Error(`rclone archive digest is not a sha256 hex string: ${JSON.stringify(expectedHex.slice(0, 80))}`);
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = createHash3("sha256").update(archive).digest();
  if (actual.length !== expected.length || !timingSafeEqual2(actual, expected)) {
    throw new Error(`rclone archive does not match its published sha256 (${expectedHex}); refusing to install it`);
  }
}
function compareRcloneVersion(left, right) {
  const split = (value) => {
    const text2 = value.replace(/^v/i, "").trim();
    const dash = text2.indexOf("-");
    const head = dash === -1 ? text2 : text2.slice(0, dash);
    const pre = dash === -1 ? "" : text2.slice(dash + 1);
    return { release: head.split(".").map((part) => /^\d+$/.test(part) ? Number(part) : part), pre };
  };
  const a = split(left);
  const b = split(right);
  const length = Math.max(a.release.length, b.release.length);
  for (let index = 0; index < length; index += 1) {
    const x = a.release[index];
    const y = b.release[index];
    if (x === void 0 && y === void 0) break;
    if (x === void 0) return (typeof y === "number" ? y === 0 : false) ? 0 : -1;
    if (y === void 0) return (typeof x === "number" ? x === 0 : false) ? 0 : 1;
    if (typeof x === "number" && typeof y === "number") {
      if (x !== y) return x < y ? -1 : 1;
    } else if (typeof x === "number") {
      return 1;
    } else if (typeof y === "number") {
      return -1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  return a.pre === b.pre ? 0 : a.pre < b.pre ? -1 : 1;
}
function rcloneVersionSupported(version) {
  const trimmed = version.trim();
  if (trimmed.length === 0) return false;
  return compareRcloneVersion(trimmed, RCLONE_MIN_VERSION) >= 0;
}
async function fetchBounded(url, cap, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: "follow" });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    const landed = response.url;
    if (typeof landed === "string" && landed.length > 0 && !isDownloadHostUrl(landed)) {
      throw new Error(`${url} redirected off ${RCLONE_DOWNLOAD_HOST} to ${landed}; refusing`);
    }
    return await readCapped(response, cap, url);
  } catch (error) {
    if (error instanceof Error && /-(byte limit)|announced|returned more/.test(error.message)) throw error;
    const name2 = error?.name;
    if (name2 === "AbortError" || name2 === "TimeoutError") {
      throw new Error(`${url} did not answer within ${Math.round(timeoutMs / 1e3)} s`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
async function fetchRcloneBinary(options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const platform = options.platform ?? rclonePlatformOf(process.platform, process.arch);
  if (platform === null) {
    throw new Error(`no rclone release build for ${process.platform}/${process.arch}; install rclone with your package manager so it is on PATH`);
  }
  const versionDocument = await fetchBounded(`${RCLONE_DOWNLOAD_HOST}/version.txt`, CHECKSUM_CAP, CHECKSUM_TIMEOUT_MS, fetchImpl);
  const version = rcloneVersionFromDocument(versionDocument.toString("utf8"));
  if (version === null) {
    throw new Error(`${RCLONE_DOWNLOAD_HOST}/version.txt did not name a release; install rclone with your package manager instead`);
  }
  const checksumDocument = await fetchBounded(rcloneChecksumUrl(version), CHECKSUM_CAP, CHECKSUM_TIMEOUT_MS, fetchImpl);
  const archiveUrl = rcloneVersionedArchiveUrl(platform, version);
  const archiveName = posix3.basename(archiveUrl);
  const expected = checksumForArchive(checksumDocument.toString("utf8"), archiveName);
  if (expected === null) {
    throw new Error(`${rcloneChecksumUrl(version)} carries no sha256 for ${archiveName}; refusing to install an unverified binary (install rclone with your package manager instead)`);
  }
  const archive = await fetchBounded(archiveUrl, ARCHIVE_CAP, ARCHIVE_TIMEOUT_MS, fetchImpl);
  verifyArchive(archive, expected);
  const binary = binaryFromArchive(archive);
  if (binary === null) throw new Error(`the ${platform} rclone archive contains no rclone executable`);
  if (!binaryMatchesPlatform2(binary, platform)) {
    throw new Error(`the ${platform} rclone archive does not hold a ${platform} executable`);
  }
  const path5 = await cacheRcloneBinary(platform, binary, env);
  return { platform, path: path5, verified: true };
}
async function installRcloneFromFile(sourcePath, options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? rclonePlatformOf(process.platform, process.arch);
  if (platform === null) {
    throw new Error(`no rclone release build for ${process.platform}/${process.arch}; install rclone with your package manager so it is on PATH`);
  }
  const resolved = String(sourcePath ?? "").trim();
  if (resolved.length === 0) throw new Error("a path to an rclone executable is required");
  if (!isAbsolute(resolved)) throw new Error(`the path must be absolute: ${resolved}`);
  try {
    const info = await stat(resolved);
    if (!info.isFile()) throw new Error(`${resolved} is not a regular file`);
    if (info.size > LOCAL_BINARY_CAP) {
      throw new Error(`${resolved} is ${info.size} bytes, over the ${LOCAL_BINARY_CAP}-byte limit for an rclone executable`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("byte limit")) throw error;
    if (error instanceof Error && error.message.includes("not a regular file")) throw error;
    throw new Error(`cannot read ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let binary;
  try {
    binary = await readFile2(resolved);
  } catch (error) {
    throw new Error(`cannot read ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (binary.length === 0) throw new Error(`${resolved} is empty`);
  if (!binaryMatchesPlatform2(binary, platform)) {
    throw new Error(`${resolved} does not look like a ${platform} executable; check that you picked the right file for this machine`);
  }
  await assertRunsAsRclone(binary, platform, options.probe);
  const path5 = await cacheRcloneBinary(platform, binary, env);
  return { path: path5, platform, verified: false };
}
async function assertRunsAsRclone(binary, platform, probe) {
  const dir = await mkdtemp2(join3(tmpdir2(), "dsh-rclone-probe-"));
  const candidate = join3(dir, "rclone");
  try {
    await writeFile2(candidate, binary, { mode: 493 });
    const output = probe === void 0 ? await runVersion(candidate) : await probe(candidate);
    const first = output.trim().split("\n", 1)[0] ?? "";
    const banner = /^rclone\s+v?(\d[\d.\w-]*)/i.exec(first);
    if (banner === null) {
      throw new Error(`the file does not run as rclone: \`rclone version\` printed ${JSON.stringify(first.slice(0, 80))}`);
    }
    const version = banner[1] ?? "";
    if (!rcloneVersionSupported(version)) {
      throw new Error(`rclone ${version} is older than the ${RCLONE_MIN_VERSION} this plugin needs`);
    }
  } finally {
    await rm2(dir, { recursive: true, force: true }).catch(() => void 0);
  }
}
async function runVersion(binary) {
  const { execFile } = await import("node:child_process");
  return await new Promise((resolve3) => {
    execFile(binary, ["version"], { timeout: 15e3 }, (error, stdout) => {
      resolve3(error !== null ? "" : String(stdout).split("\n", 1)[0] ?? "");
    });
  });
}

// src/config.ts
import Schema from "@deepseek-ai/schemastery";
import { createVolatile, isVolatile, updateVolatile } from "@deepseek-ai/cosmokit";
var MOUNT_DIR_CACHE_SECONDS_DEFAULT = 3;
var MOUNT_DIR_CACHE_SECONDS_MAX = 300;
var TRANSFER_MAX_BYTES_DEFAULT = 1024 * 1024 * 1024;
var TRANSFER_TIMEOUT_MS_DEFAULT = 0;
var TRANSFER_TIMEOUT_MS_MAX = 2 ** 31 - 1;
var OpsPolicy = Schema.union([
  Schema.const("ask").required(),
  Schema.const("trust").required(),
  Schema.const("deny").required()
]).default("ask");
var Host = Schema.object({
  id: Schema.string().required(),
  name: Schema.string().default(""),
  host: Schema.string().required(),
  port: Schema.natural().min(1).max(65535).default(22),
  username: Schema.string().required(),
  /** `key` reads a local private-key path. `password` reads ctx.credentials. */
  auth: Schema.union([
    Schema.const("key").required(),
    Schema.const("password").required()
  ]).default("key"),
  /** Local path of the private key. The key bytes are never copied into config. */
  privateKeyPath: Schema.string().default(""),
  /** SHA-256 host key accepted by the operator. Empty until the first trust. */
  fingerprint: Schema.string().default(""),
  opsPolicy: OpsPolicy,
  /**
   * When true, workspace bash loads Bash login scripts and bashrc before the
   * command and discards their output. Off keeps the sshd session environment.
   */
  loginEnv: Schema.boolean().default(false),
  /**
   * Whether this host's workspaces are mounted onto their local placeholders.
   *
   * Three states, not two:
   * - `inherit` (default) follows the global `mountEnabled` switch, so an
   *   existing install keeps behaving exactly as before this field existed;
   * - `on` mounts even when the global switch is off;
   * - `off` never mounts, which is what an operator wants for a flaky or
   *   metered host while keeping the feature on elsewhere.
   */
  mount: Schema.union([
    Schema.const("inherit").required(),
    Schema.const("on").required(),
    Schema.const("off").required()
  ]).default("inherit")
});
var DeletedHost = Schema.object({
  host: Host,
  deletedAt: Schema.string().default("")
});
var Config = Schema.object({
  // Settings only lists and writes fields marked volatile. Without this, the
  // host row is dropped from describe() and every save is a silent no-op.
  hosts: Schema.array(Host).default([]).volatile(),
  /**
   * Hosts removed from the settings list. Their workspaces stay registered, so
   * the settings page keeps showing them under "deleted hosts" and can restore
   * the host or unregister a single workspace.
   */
  deletedHosts: Schema.array(DeletedHost).default([]).volatile(),
  maxConnections: Schema.natural().min(1).max(32).default(4),
  /**
   * DSH's sidebar has no slot on a workspace row, so the owning server is
   * written into the workspace title. Off keeps the titles untouched.
   */
  tagWorkspaceTitles: Schema.boolean().default(true).volatile(),
  /**
   * npm registry used when fetching a ripgrep binary for a remote platform this
   * machine does not have installed. Empty means the default npmjs registry.
   * A mirror is usually needed where npmjs.org is slow or blocked.
   */
  rgRegistry: Schema.string().default("").volatile(),
  /**
   * Local directory the remote-workspace placeholder tree lives under. Empty
   * keeps the built-in default (`<DSH_HOME>/remote`, or `DSH_SSH_REMOTE_ROOT`).
   * The Settings action changes it and migrates the old tree there.
   */
  remoteRoot: Schema.string().default("").volatile(),
  /**
   * Mount each remote workspace onto its local placeholder with rclone+FUSE.
   *
   * Off by default: the mount is a real local directory, so every consumer the
   * plugin does not patch (the left file list, `@` completion, third-party
   * plugins that call `node:fs`) sees the remote tree instead of an empty
   * placeholder. It also makes the placeholder writable from this machine
   * without going through the remote sandbox, which is why it is opt-in.
   */
  mountEnabled: Schema.boolean().default(false).volatile(),
  /**
   * How long rclone may serve a directory listing from its own cache, in
   * seconds.
   *
   * MEASURED: this is exactly the delay before a file created elsewhere on the
   * host shows up in a local listing (3 s → 3022 ms), and nothing else — the cost
   * of a listing is the same at 1 s and at 60 s. There is no early invalidation:
   * the plugin's own writes go over SFTP, not through the mount, and SFTP has no
   * change notification, so the cache can only expire.
   */
  mountDirCacheSeconds: Schema.natural().min(1).max(300).default(3).volatile(),
  /**
   * Mount read-only while the session's file policy is `read-only`, so the
   * mount cannot become a local write channel around the remote sandbox.
   */
  mountReadOnlyWhenSandboxed: Schema.boolean().default(true).volatile(),
  /**
   * Byte ceiling for one chat upload, `ssh_upload`, `ssh_download`, or `ssh_copy`.
   * `0` means no byte ceiling. Ops transfers above the ceiling ask for a
   * one-time approval instead of failing outright. The copy is still bound by
   * {@link transferTimeoutMs} when that is positive. Volatile so the settings
   * page can write it; a non-volatile field would be read once at load and
   * every save would be a silent no-op.
   */
  transferMaxBytes: Schema.natural().default(TRANSFER_MAX_BYTES_DEFAULT).volatile(),
  /**
   * Abort deadline for one chat upload, `ssh_upload`, or `ssh_download`, in
   * milliseconds. `0` (the default) means no deadline. Ops tools surface it
   * as `TimeoutError`. A chat upload logs the same deadline and lets the turn
   * continue. A hung SFTP request itself cannot be cancelled mid-flight.
   */
  transferTimeoutMs: Schema.natural().default(TRANSFER_TIMEOUT_MS_DEFAULT).max(TRANSFER_TIMEOUT_MS_MAX).volatile()
});
function hostMountEnabled(policy, globalEnabled) {
  switch (policy) {
    case "on":
      return true;
    case "off":
      return false;
    default:
      return globalEnabled;
  }
}
function normalizeOpsPolicy(value) {
  return value === "trust" || value === "deny" ? value : "ask";
}
function normalizeLoginEnv(value) {
  return value === true;
}
function connectionKeyChanged(previous, next) {
  return previous.host !== next.host || previous.port !== next.port || previous.username !== next.username || previous.auth !== next.auth || previous.privateKeyPath !== next.privateKeyPath;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isHostRef(value) {
  return isVolatile(value);
}
function asHostArray(value) {
  if (!Array.isArray(value)) throw new Error("SSH host list is not an array");
  return value;
}
function copyHostRows(value) {
  if (value === void 0 || value === null) return void 0;
  return asHostArray(value).map((item) => ({ ...item }));
}
function copyDeletedRows(value) {
  if (value === void 0 || value === null) return void 0;
  if (!Array.isArray(value)) throw new Error("deleted SSH host list is not an array");
  return value.map((row) => ({ host: { ...row.host }, deletedAt: row.deletedAt ?? "" }));
}
function commitHosts(ref, hosts) {
  updateVolatile(ref, createVolatile(hosts.map((host) => ({ ...host }))));
}
function commitDeleted(ref, rows) {
  updateVolatile(ref, createVolatile(rows.map((row) => ({ host: { ...row.host }, deletedAt: row.deletedAt }))));
}
function readConfig(raw) {
  const record = isRecord(raw) ? raw : {};
  const hostRef = refOf(record.hosts);
  const deletedRef = refOf(record.deletedHosts);
  const tagRef = refOf(record.tagWorkspaceTitles);
  const tagDefault = record.tagWorkspaceTitles !== false;
  const registryRef = refOf(record.rgRegistry);
  const registryDefault = typeof record.rgRegistry === "string" ? record.rgRegistry : "";
  const rootRef = refOf(record.remoteRoot);
  const rootDefault = typeof record.remoteRoot === "string" ? record.remoteRoot : "";
  const bytesRef = refOf(record.transferMaxBytes);
  const bytesDefault = typeof record.transferMaxBytes === "number" ? record.transferMaxBytes : TRANSFER_MAX_BYTES_DEFAULT;
  const mountEnabledRef = refOf(record.mountEnabled);
  const mountEnabledDefault = record.mountEnabled === true;
  const mountCacheRef = refOf(record.mountDirCacheSeconds);
  const mountCacheDefault = typeof record.mountDirCacheSeconds === "number" ? record.mountDirCacheSeconds : MOUNT_DIR_CACHE_SECONDS_DEFAULT;
  const mountReadOnlyRef = refOf(record.mountReadOnlyWhenSandboxed);
  const mountReadOnlyDefault = record.mountReadOnlyWhenSandboxed !== false;
  const timeoutRef = refOf(record.transferTimeoutMs);
  const timeoutDefault = typeof record.transferTimeoutMs === "number" ? record.transferTimeoutMs : TRANSFER_TIMEOUT_MS_DEFAULT;
  const parsed = Config({
    ...record,
    hosts: copyHostRows(hostRef !== void 0 ? hostRef.get() : record.hosts),
    deletedHosts: copyDeletedRows(deletedRef !== void 0 ? deletedRef.get() : record.deletedHosts),
    // A volatile reference cannot be validated; resolve it to a value first.
    tagWorkspaceTitles: tagRef !== void 0 ? tagRef.get() !== false : tagDefault,
    rgRegistry: registryRef !== void 0 ? String(registryRef.get() ?? "") : registryDefault,
    remoteRoot: rootRef !== void 0 ? String(rootRef.get() ?? "") : rootDefault,
    transferMaxBytes: bytesRef !== void 0 ? Number(bytesRef.get() ?? 0) : bytesDefault,
    transferTimeoutMs: timeoutRef !== void 0 ? Number(timeoutRef.get() ?? 0) : timeoutDefault,
    mountEnabled: mountEnabledRef !== void 0 ? mountEnabledRef.get() === true : mountEnabledDefault,
    mountDirCacheSeconds: mountCacheRef !== void 0 ? Number(mountCacheRef.get() ?? mountCacheDefault) : mountCacheDefault,
    mountReadOnlyWhenSandboxed: mountReadOnlyRef !== void 0 ? mountReadOnlyRef.get() !== false : mountReadOnlyDefault
  });
  const maxConnections = parsed.maxConnections ?? 4;
  const tag = tagRef === void 0 ? () => tagDefault : () => tagRef.get() !== false;
  const registry = () => String(registryRef === void 0 ? registryDefault : registryRef.get() ?? "").trim();
  const root = () => String(rootRef === void 0 ? rootDefault : rootRef.get() ?? "").trim();
  const transferMaxBytes = () => normalizeTransferLimit(
    bytesRef === void 0 ? bytesDefault : bytesRef.get(),
    TRANSFER_MAX_BYTES_DEFAULT
  );
  const transferTimeoutMs = () => Math.min(
    TRANSFER_TIMEOUT_MS_MAX,
    normalizeTransferLimit(timeoutRef === void 0 ? timeoutDefault : timeoutRef.get(), TRANSFER_TIMEOUT_MS_DEFAULT)
  );
  const mountEnabled = () => mountEnabledRef === void 0 ? mountEnabledDefault : mountEnabledRef.get() === true;
  const mountDirCacheSeconds = () => normalizeMountCacheSeconds(
    mountCacheRef === void 0 ? mountCacheDefault : mountCacheRef.get(),
    MOUNT_DIR_CACHE_SECONDS_DEFAULT
  );
  const mountReadOnlyWhenSandboxed = () => mountReadOnlyRef === void 0 ? mountReadOnlyDefault : mountReadOnlyRef.get() !== false;
  const ref = hostRef ?? parsed.hosts;
  const deletedRowRef = deletedRef ?? refOf(parsed.deletedHosts);
  const deletedRows = copyDeletedRows(deletedRowRef !== void 0 ? deletedRowRef.get() : record.deletedHosts) ?? [];
  if (isHostRef(ref)) {
    return viewConfig(ref, maxConnections, tag, registry, root, rootRef, deletedRowRef, deletedRows, transferMaxBytes, transferTimeoutMs, {
      mountEnabled,
      mountDirCacheSeconds,
      mountReadOnlyWhenSandboxed
    });
  }
  return {
    hosts: asHostArray(ref),
    deletedHosts: deletedRows,
    maxConnections,
    tagWorkspaceTitles: tagDefault,
    rgRegistry: registry(),
    remoteRoot: root(),
    transferMaxBytes: transferMaxBytes(),
    transferTimeoutMs: transferTimeoutMs(),
    mountEnabled: mountEnabled(),
    mountDirCacheSeconds: mountDirCacheSeconds(),
    mountReadOnlyWhenSandboxed: mountReadOnlyWhenSandboxed()
  };
}
function normalizeMountCacheSeconds(value, fallback = MOUNT_DIR_CACHE_SECONDS_DEFAULT) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return fallback;
  return Math.min(MOUNT_DIR_CACHE_SECONDS_MAX, Math.floor(value));
}
function normalizeTransferLimit(value, fallback = 0) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}
function refOf(value) {
  return isVolatile(value) ? value : void 0;
}
function viewConfig(ref, maxConnections, tagWorkspaceTitles, rgRegistry, remoteRoot2, rootRef, deletedRef, deletedRows, transferMaxBytes, transferTimeoutMs, mount) {
  return {
    get hosts() {
      return asHostArray(ref.get()).map((host) => ({ ...host }));
    },
    set hosts(value) {
      commitHosts(ref, value);
    },
    get deletedHosts() {
      return deletedRef === void 0 ? deletedRows : copyDeletedRows(deletedRef.get()) ?? [];
    },
    set deletedHosts(value) {
      if (deletedRef === void 0) throw new Error("the deleted SSH host list is not writable in this config");
      commitDeleted(deletedRef, value);
    },
    maxConnections,
    get tagWorkspaceTitles() {
      return tagWorkspaceTitles();
    },
    get rgRegistry() {
      return rgRegistry();
    },
    get remoteRoot() {
      return remoteRoot2();
    },
    get transferMaxBytes() {
      return transferMaxBytes();
    },
    get transferTimeoutMs() {
      return transferTimeoutMs();
    },
    get mountEnabled() {
      return mount.mountEnabled();
    },
    get mountDirCacheSeconds() {
      return mount.mountDirCacheSeconds();
    },
    get mountReadOnlyWhenSandboxed() {
      return mount.mountReadOnlyWhenSandboxed();
    },
    set remoteRoot(value) {
      if (rootRef === void 0) throw new Error("the remote root setting is not writable in this config");
      updateVolatile(rootRef, createVolatile(String(value ?? "")));
    }
  };
}
function normalizeHostRow(raw) {
  if (!isRecord(raw)) throw new Error("each imported host must be an object");
  const text2 = (value) => typeof value === "string" ? value : "";
  const id = text2(raw.id).trim();
  if (!isValidHostId(id)) throw new Error(`imported host has an invalid id: ${JSON.stringify(raw.id)}`);
  const host = text2(raw.host).trim();
  if (host.length === 0) throw new Error(`imported host ${id} is missing its address`);
  const username = text2(raw.username).trim();
  if (username.length === 0) throw new Error(`imported host ${id} is missing its username`);
  const port = raw.port === void 0 ? 22 : raw.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`imported host ${id} has an invalid port: ${JSON.stringify(raw.port)}`);
  }
  if (raw.auth !== void 0 && raw.auth !== "key" && raw.auth !== "password") {
    throw new Error(`imported host ${id} has an unknown auth mode: ${JSON.stringify(raw.auth)}`);
  }
  if (raw.opsPolicy !== void 0 && raw.opsPolicy !== "ask" && raw.opsPolicy !== "trust" && raw.opsPolicy !== "deny") {
    throw new Error(`imported host ${id} has an unknown ops policy: ${JSON.stringify(raw.opsPolicy)}`);
  }
  if (raw.mount !== void 0 && raw.mount !== "inherit" && raw.mount !== "on" && raw.mount !== "off") {
    throw new Error(`imported host ${id} has an unknown mount policy: ${JSON.stringify(raw.mount)}`);
  }
  const parsed = Host({
    ...raw,
    id,
    host,
    username,
    port,
    privateKeyPath: text2(raw.privateKeyPath).trim(),
    fingerprint: text2(raw.fingerprint).trim()
  });
  return {
    id: parsed.id,
    name: text2(parsed.name).trim(),
    host: parsed.host,
    port: parsed.port,
    username: parsed.username,
    auth: parsed.auth,
    privateKeyPath: parsed.privateKeyPath,
    fingerprint: parsed.fingerprint,
    opsPolicy: parsed.opsPolicy,
    loginEnv: parsed.loginEnv,
    // Rebuilt from the declared fields only, like every other column here: a
    // foreign file must not smuggle extra keys into the config.
    mount: parsed.mount
  };
}
function exportHostConfig(hosts, deletedHosts) {
  return {
    version: 1,
    exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
    hosts: hosts.map((host) => ({ ...host })),
    deletedHosts: deletedHosts.map((row) => ({ host: { ...row.host }, deletedAt: row.deletedAt ?? "" }))
  };
}
var HOST_PATCH_FIELDS = ["name", "host", "port", "username", "auth", "privateKeyPath", "fingerprint", "opsPolicy", "loginEnv", "mount"];
function presentHostFields(raw) {
  if (!isRecord(raw)) return /* @__PURE__ */ new Set();
  return new Set(HOST_PATCH_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(raw, field)));
}
function overlayHost(current, incoming, present) {
  const next = { ...current };
  if (present.has("name")) next.name = incoming.name;
  if (present.has("host")) next.host = incoming.host;
  if (present.has("port")) next.port = incoming.port;
  if (present.has("username")) next.username = incoming.username;
  if (present.has("auth")) next.auth = incoming.auth;
  if (present.has("privateKeyPath")) next.privateKeyPath = incoming.privateKeyPath;
  if (present.has("fingerprint")) next.fingerprint = incoming.fingerprint;
  if (present.has("opsPolicy")) next.opsPolicy = incoming.opsPolicy;
  if (present.has("loginEnv")) next.loginEnv = incoming.loginEnv;
  if (present.has("host") && incoming.host !== current.host && !present.has("fingerprint")) next.fingerprint = "";
  return next;
}
function parseHostImport(payload) {
  let hostsRaw;
  let deletedRaw;
  if (Array.isArray(payload)) hostsRaw = payload;
  else if (isRecord(payload)) {
    hostsRaw = payload.hosts;
    deletedRaw = payload.deletedHosts;
  } else {
    throw new Error("imported file is not a host configuration export");
  }
  if (!Array.isArray(hostsRaw)) throw new Error('imported file has no "hosts" array');
  const hosts = [];
  const present = [];
  for (const raw of hostsRaw) {
    hosts.push(normalizeHostRow(raw));
    present.push(presentHostFields(raw));
  }
  const seen = /* @__PURE__ */ new Set();
  for (const host of hosts) {
    if (seen.has(host.id)) throw new Error(`imported file lists host ${host.id} more than once`);
    seen.add(host.id);
  }
  const deletedHosts = [];
  if (Array.isArray(deletedRaw)) {
    for (const row of deletedRaw) {
      if (!isRecord(row)) continue;
      const host = normalizeHostRow(row.host);
      if (seen.has(host.id)) continue;
      seen.add(host.id);
      deletedHosts.push({ host, deletedAt: typeof row.deletedAt === "string" ? row.deletedAt : "" });
    }
  }
  return { hosts, deletedHosts, present };
}
function mergeImportedHosts(current, currentDeleted, incoming, mode) {
  const importedIds = new Set(incoming.hosts.map((host) => host.id));
  const known = /* @__PURE__ */ new Map();
  for (const host of current) known.set(host.id, host);
  for (const row of currentDeleted) if (!known.has(row.host.id)) known.set(row.host.id, row.host);
  const placed = incoming.hosts.map((host, index) => {
    const previous = known.get(host.id);
    const fields = incoming.present[index] ?? /* @__PURE__ */ new Set();
    return previous === void 0 ? { ...host } : overlayHost(previous, host, fields);
  });
  let hosts;
  let added = 0;
  let updated = 0;
  let removed = 0;
  let dropped = [];
  if (mode === "replace") {
    const currentIds = new Set(current.map((host) => host.id));
    hosts = placed;
    added = incoming.hosts.filter((host) => !currentIds.has(host.id)).length;
    updated = incoming.hosts.length - added;
    const droppedHosts = current.filter((host) => !importedIds.has(host.id));
    removed = droppedHosts.length;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    dropped = droppedHosts.map((host) => ({ host: { ...host }, deletedAt: now }));
  } else {
    hosts = current.map((host) => ({ ...host }));
    const byId = new Map(hosts.map((host) => [host.id, host]));
    for (let index = 0; index < placed.length; index += 1) {
      const next = placed[index];
      if (byId.has(next.id)) {
        byId.set(next.id, next);
        updated += 1;
      } else {
        byId.set(next.id, next);
        added += 1;
      }
    }
    hosts = [...byId.values()];
  }
  const baseDeleted = mode === "replace" ? [...dropped, ...incoming.deletedHosts] : currentDeleted;
  const seenDeleted = /* @__PURE__ */ new Set();
  const deletedHosts = baseDeleted.filter((row) => !importedIds.has(row.host.id)).filter((row) => {
    if (seenDeleted.has(row.host.id)) return false;
    seenDeleted.add(row.host.id);
    return true;
  }).map((row) => ({ host: { ...row.host }, deletedAt: row.deletedAt ?? "" }));
  return { hosts, deletedHosts, added, updated, removed };
}

// src/login-env.ts
var LOGIN_ENV_CAPTURE_MS = 1e4;
function loginEnvCaptureCommand() {
  const capture = [
    "set +e",
    "__dsh_hit_sys=0",
    "__dsh_hit_rc=0",
    "__dsh_canon() {",
    '  local f="${1-}"',
    '  [ -n "$f" ] || return 1',
    '  if [ "$f" = "~/.bashrc" ]; then f="$HOME/.bashrc"; fi',
    '  case "$f" in',
    "    *bashrc|*bash.bashrc) ;;",
    "    *) return 1 ;;",
    "  esac",
    '  case "$f" in',
    '    "$HOME/.bashrc"|/etc/bash.bashrc)',
    '      printf %s "$f"',
    "      return 0",
    "      ;;",
    "  esac",
    '  local dir="${f%/*}" abs',
    '  [ "$dir" = "$f" ] && dir="."',
    '  abs=$(CDPATH= cd -- "$dir" 2>/dev/null && pwd) || return 1',
    '  printf %s "$abs/${f##*/}"',
    "}",
    "__dsh_once() {",
    "  local f",
    '  f=$(__dsh_canon "${1-}") || return 0',
    '  if [ "$f" = "$HOME/.bashrc" ]; then',
    '    if [ "$__dsh_hit_rc" -eq 1 ]; then return 1; fi',
    "    __dsh_hit_rc=1",
    "    return 0",
    "  fi",
    '  if [ "$f" = /etc/bash.bashrc ]; then',
    '    if [ "$__dsh_hit_sys" -eq 1 ]; then return 1; fi',
    "    __dsh_hit_sys=1",
    "    return 0",
    "  fi",
    "  return 0",
    "}",
    'function source { if __dsh_once "${1-}"; then builtin source "$@"; else return 0; fi; }',
    'function . { if __dsh_once "${1-}"; then builtin . "$@"; else return 0; fi; }',
    "if [ -r /etc/profile ]; then . /etc/profile >/dev/null 2>&1; fi",
    'if [ -r "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile" >/dev/null 2>&1',
    'elif [ -r "$HOME/.bash_login" ]; then . "$HOME/.bash_login" >/dev/null 2>&1',
    'elif [ -r "$HOME/.profile" ]; then . "$HOME/.profile" >/dev/null 2>&1',
    "fi",
    "if [ -r /etc/bash.bashrc ]; then . /etc/bash.bashrc >/dev/null 2>&1; fi",
    'if [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc" >/dev/null 2>&1; fi',
    "unset -f source . __dsh_once __dsh_canon",
    "unset __dsh_hit_sys __dsh_hit_rc PWD OLDPWD SHLVL _",
    "export -p"
  ].join("\n");
  return `bash --noprofile --norc -ic ${shQuote(capture)} 2>/dev/null || true`;
}
function loginEnvApply(envFile, command, workdir) {
  return [
    `. ${shQuote(envFile)} || true`,
    `cd ${shQuote(workdir)} || exit $?`,
    command
  ].join("\n");
}
var SESSION_STATE = /* @__PURE__ */ new Set(["PWD", "OLDPWD", "SHLVL", "_"]);
function loginEnvSnapshot(result) {
  if (result.timedOut || result.stdoutTruncated) return "";
  const text2 = result.stdout.replace(/^\n+/, "").replace(/\n+$/, "");
  if (!text2.startsWith("declare ") && !text2.startsWith("export ")) return "";
  const kept = stripSessionState(text2);
  return kept.length > 0 ? `${kept}
` : "";
}
function parseDeclaration(lines, index) {
  const line = lines[index] ?? "";
  const match = /^(?:declare\s+-x|export)\s+([A-Za-z_][A-Za-z0-9_]*)(.*)$/.exec(line);
  if (match === null) return null;
  const name2 = match[1];
  const rest = match[2] ?? "";
  if (rest.length === 0) return { name: name2, block: line, next: index + 1 };
  if (!rest.startsWith("=")) return null;
  const value = rest.slice(1);
  if (value.length === 0) return { name: name2, block: line, next: index + 1 };
  let block = line;
  let current = value;
  let end = index;
  for (; ; ) {
    const scanned = scanQuotedValue(current);
    if (scanned === "invalid") return null;
    if (scanned === "unclosed") {
      end += 1;
      if (end >= lines.length) return null;
      current += `
${lines[end] ?? ""}`;
      block += `
${lines[end] ?? ""}`;
      continue;
    }
    if (scanned.rest.trim().length > 0) return null;
    return { name: name2, block, next: end + 1 };
  }
}
function scanQuotedValue(value) {
  const first = value[0];
  if (first === '"' || first === "'") return scanQuote(value, first, first);
  if (first === "$" && value[1] === "'") return scanQuote(value, "$", "'");
  if (/^[A-Za-z0-9_./:+=,-]*$/.test(value)) return { rest: "" };
  return "invalid";
}
function scanQuote(value, opener, closer) {
  let index = opener === "$" ? 2 : 1;
  while (index < value.length) {
    const char = value[index] ?? "";
    if (char === "\\" && closer !== "'") {
      index += 2;
      continue;
    }
    if (char === closer) return { rest: value.slice(index + 1) };
    if (closer === '"' && (char === "`" || char === "$" && value[index + 1] === "(")) return "invalid";
    if (closer === '"' && char === "$" && value[index + 1] !== "{") {
      return "invalid";
    }
    index += 1;
  }
  return "unclosed";
}
function stripSessionState(text2) {
  const lines = text2.split("\n");
  const kept = [];
  let index = 0;
  while (index < lines.length) {
    const declaration = parseDeclaration(lines, index);
    if (declaration === null) return "";
    if (!SESSION_STATE.has(declaration.name)) kept.push(declaration.block);
    index = declaration.next;
  }
  return kept.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
}
var LoginEnvCache = class {
  constructor(load) {
    this.load = load;
  }
  ready = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Map();
  get(hostId, signal) {
    const cached = this.ready.get(hostId);
    if (cached !== void 0) return Promise.resolve(cached);
    const inflight = this.pending.get(hostId);
    if (inflight !== void 0) return inflight;
    const pending = this.load(hostId, signal).then((result) => {
      const snapshot = loginEnvSnapshot(result);
      if (this.pending.get(hostId) === pending) this.ready.set(hostId, snapshot);
      return snapshot;
    }).finally(() => {
      if (this.pending.get(hostId) === pending) this.pending.delete(hostId);
    });
    this.pending.set(hostId, pending);
    return pending;
  }
  forget(hostId) {
    this.ready.delete(hostId);
    this.pending.delete(hostId);
  }
};

// src/execute.ts
import { existsSync as existsSync2 } from "node:fs";
import { createHash as createHash7 } from "node:crypto";
import { mkdir as mkdir3, rmdir, rm as rm4 } from "node:fs/promises";
import { createRequire as createRequire3 } from "node:module";
import { dirname as dirname2, join as join6, posix as posix8 } from "node:path";
import { writeFileAtomic as writeFileAtomic2 } from "@deepseek-ai/dsh-atomic-write";
import { FsError as FsError2 } from "@deepseek-ai/dsh-fs";
import { dshCachePath as dshCachePath2, resolveDshHome as resolveDshHome2 } from "@deepseek-ai/dsh-home-paths";
import {
  SandboxUnavailableError as SandboxUnavailableError2,
  WIDER_MODES,
  approveEscalation,
  validateEscalationArgs
} from "@deepseek-ai/dsh-sandbox";

// src/install-commands.ts
var BUBBLEWRAP_INSTALLS = [
  {
    id: "debian",
    title: "Debian/Ubuntu",
    auto: "sudo -n apt-get update; sudo -n apt-get install -y bubblewrap",
    manual: "sudo apt-get update; sudo apt-get install -y bubblewrap"
  },
  {
    id: "fedora",
    title: "Fedora/RHEL",
    auto: "sudo -n dnf install -y bubblewrap",
    manual: "sudo dnf install -y bubblewrap"
  },
  {
    id: "arch",
    title: "Arch",
    auto: "sudo -n pacman -S --noconfirm bubblewrap",
    manual: "sudo pacman -S bubblewrap"
  },
  {
    id: "alpine",
    title: "Alpine",
    auto: "sudo -n apk add bubblewrap",
    manual: "sudo apk add bubblewrap"
  }
];
var DEBIAN = /* @__PURE__ */ new Set(["debian", "ubuntu", "linuxmint", "pop", "raspbian"]);
var FEDORA = /* @__PURE__ */ new Set(["fedora", "rhel", "centos", "rocky", "almalinux", "ol"]);
var ARCH = /* @__PURE__ */ new Set(["arch", "manjaro", "endeavouros"]);
var ALPINE = /* @__PURE__ */ new Set(["alpine"]);
function parseOsRelease(text2) {
  const fields = /* @__PURE__ */ new Map();
  for (const line of text2.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq);
    let value = trimmed.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    fields.set(key, value);
  }
  const id = (fields.get("ID") ?? "").toLowerCase();
  const idLike = (fields.get("ID_LIKE") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return { id, idLike };
}
function distroInstallFor(release) {
  const names = [release.id, ...release.idLike];
  for (const name2 of names) {
    if (DEBIAN.has(name2)) return BUBBLEWRAP_INSTALLS[0];
    if (FEDORA.has(name2)) return BUBBLEWRAP_INSTALLS[1];
    if (ARCH.has(name2)) return BUBBLEWRAP_INSTALLS[2];
    if (ALPINE.has(name2)) return BUBBLEWRAP_INSTALLS[3];
  }
  return null;
}

// src/remote-write.ts
import { createHash as createHash6, randomBytes as randomBytes2 } from "node:crypto";
import { posix as posix6 } from "node:path";
import { FsError } from "@deepseek-ai/dsh-fs";
import { SandboxUnavailableError } from "@deepseek-ai/dsh-sandbox";

// src/contain.ts
import { posix as posix4 } from "node:path";
function composeCreatedPath(ancestorReal, missingNames) {
  const suffix = missingNames.filter((name2) => name2.length > 0 && name2 !== "." && name2 !== "..");
  if (suffix.length === 0) return posix4.normalize(ancestorReal);
  return posix4.normalize(posix4.join(ancestorReal, ...suffix));
}

// src/profile-contract.ts
import { createHash as createHash5 } from "node:crypto";
import { readFileSync as readFileSync2 } from "node:fs";
import { createRequire as createRequire2 } from "node:module";
import { join as join5 } from "node:path";

// src/upstream-worker.ts
import { createHash as createHash4, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync as realpathSync2, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir as homedir2 } from "node:os";
import { dirname, isAbsolute as isAbsolute2, join as join4, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// src/probe.ts
import { posix as posix5 } from "node:path";
function probeOutcome(exitCode, timedOut, stderr = "") {
  if (timedOut) return { available: false, reason: "timeout" };
  if (exitCode === 0) return { available: true, reason: "ok" };
  if (exitCode === null || exitCode === 127 || /not found|command not found/i.test(stderr)) {
    return { available: false, reason: "missing" };
  }
  return { available: false, reason: "rejected" };
}
var PTC_MIN_NODE_MAJOR = 22;
var PTC_MIN_NODE_MODULE_HOOKS_MINOR = 15;
var PTC_MIN_NODE_MODULE_HOOKS_MINOR_NEXT = 5;
var NODE_LOOKUP_BEGIN = "__DSH_NODE_BEGIN__";
var NODE_LOOKUP_END = "__DSH_NODE_END__";
function nodeProbeCommand() {
  const inner = [
    "command -v node",
    "__dsh_rc=$?",
    'if [ "$__dsh_rc" -eq 0 ]; then node -p process.versions.node; fi',
    "exit $__dsh_rc"
  ].join("; ");
  return [
    `printf '%s\\n' '${NODE_LOOKUP_BEGIN}'`,
    "__dsh_ok=0",
    "if command -v node >/dev/null 2>&1; then",
    "  __dsh_ver=$(node -p process.versions.node 2>/dev/null)",
    "  __dsh_rc=$?",
    '  if [ "$__dsh_rc" -eq 0 ]; then',
    "    command -v node",
    `    printf '%s\\n' "$__dsh_ver"`,
    '    case "$__dsh_ver" in',
    "      2[2-9].*|3[0-9].*|4[0-9].*) __dsh_ok=1 ;;",
    "    esac",
    "  fi",
    "fi",
    'if [ "$__dsh_ok" -eq 0 ] && command -v bash >/dev/null 2>&1; then',
    `  bash -ic ${shQuote(inner)} 2>/dev/null`,
    "fi",
    `printf '%s\\n' '${NODE_LOOKUP_END}'`,
    "exit 0"
  ].join("\n");
}
function parseNodeProbe(stdout) {
  const lines = outputBlock(stdout, NODE_LOOKUP_BEGIN, NODE_LOOKUP_END).map((line) => line.trim()).filter((line) => line.length > 0);
  const versionIndex = lines.findLastIndex((line) => /^\d+\.\d+\.\d+/.test(line));
  if (versionIndex < 1) return null;
  const version = lines[versionIndex] ?? "";
  const [majorText = "", minorText = ""] = version.split(".");
  const major = Number(majorText);
  const minor = Number(minorText);
  const nodePath = lines.slice(0, versionIndex).reverse().find((line) => posix5.isAbsolute(line) && !/\s/.test(line));
  if (nodePath === void 0 || !Number.isInteger(major) || !Number.isInteger(minor)) return null;
  return { path: nodePath, version, major, minor };
}
var FACT_BEGIN = "__DSH_FACTS_BEGIN__";
var FACT_END = "__DSH_FACTS_END__";
function hostFactsCommand() {
  const line = (body) => `( ${body} ) || printf '\\n'`;
  return [
    `printf '%s\\n' '${FACT_BEGIN}'`,
    "uname -s",
    "uname -m",
    line("cd /tmp && pwd -P"),
    line('cd "${TMPDIR:-/tmp}" && pwd -P'),
    `printf '%s\\n' "$HOME"`,
    `printf '%s\\n' '${FACT_END}'`
  ].join("; ");
}
function parseHostFacts(stdout) {
  const [osLine = "", archLine = "", tmpLine = "", userTmpLine = "", homeLine = ""] = factBody(stdout);
  const tmp = absoluteOr(tmpLine.trim(), "/tmp");
  const userTmp = absoluteOr(userTmpLine.trim(), tmp);
  const home = absoluteOr(homeLine.trim(), "");
  return {
    os: remoteOsOf(osLine),
    arch: remoteArchOf(archLine),
    tmp,
    userTmp,
    home
  };
}
function factBody(stdout) {
  return outputBlock(stdout, FACT_BEGIN, FACT_END, 5);
}
function outputBlock(stdout, begin2, end, legacyCount) {
  const lines = stdout.split(/\r?\n/);
  const start = lines.indexOf(begin2);
  if (start === -1) return legacyCount === void 0 ? lines : lines.slice(0, legacyCount);
  const stop = lines.indexOf(end, start + 1);
  return lines.slice(start + 1, stop === -1 ? void 0 : stop);
}
var RG_LOOKUP_BEGIN = "__DSH_RG_BEGIN__";
var RG_LOOKUP_END = "__DSH_RG_END__";
function systemRipgrepCommand() {
  return [
    `printf '%s\\n' '${RG_LOOKUP_BEGIN}'`,
    "command -v rg",
    "status=$?",
    `printf '%s\\n' '${RG_LOOKUP_END}'`,
    "exit $status"
  ].join("; ");
}
function systemRipgrepPath(stdout) {
  const lines = outputBlock(stdout, RG_LOOKUP_BEGIN, RG_LOOKUP_END);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? "").trim();
    if (posix5.isAbsolute(line) && !/\s/.test(line)) return line;
  }
  return "";
}
function absoluteOr(value, fallback) {
  return posix5.isAbsolute(value) ? value : fallback;
}
function remoteOsOf(uname) {
  const name2 = uname.trim().toLowerCase();
  if (name2 === "linux") return "linux";
  if (name2 === "darwin") return "darwin";
  return "other";
}
function remoteArchOf(machine) {
  const name2 = machine.trim().toLowerCase();
  if (name2 === "x86_64" || name2 === "amd64") return "x64";
  if (name2 === "aarch64" || name2 === "arm64") return "arm64";
  return "other";
}
function ripgrepPackage(os2, arch) {
  const platform = rgPlatformOf(os2, arch);
  return platform === null ? null : rgPackageName(platform);
}

// src/upstream-worker.ts
var PTC_ADAPTER_VERSION = "2";
var PTC_MIN_REMOTE_NODE_MAJOR = PTC_MIN_NODE_MAJOR;
var PTC_CONTROL_ENV = "DSH_SUBPROCESS_CONTROL";
var WORKER_FILE = "process.mjs";
var SHIM_FILE = "ptc-shim.mjs";
function packageManifestPath() {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join4(here, "..", "vendor", "upstream", "ptc-worker.manifest.json"),
    join4(here, "vendor", "upstream", "ptc-worker.manifest.json")
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}
function overlayManifestPath(env = process.env) {
  const home = env.DSH_HOME?.trim() || join4(homedir2(), ".dsh");
  return join4(home, "permission-remote", "upstream-ptc.manifest.json");
}
function normalizeEntry(value) {
  if (typeof value !== "object" || value === null) return void 0;
  const entry = value;
  if (typeof entry.dshVersion !== "string" || typeof entry.ptcRuntimeNodeVersion !== "string" || typeof entry.dshSubprocessVersion !== "string" || typeof entry.processSha256 !== "string" || typeof entry.indexSha256 !== "string" || typeof entry.controlSha256 !== "string" || typeof entry.minimumNodeMajor !== "number" || typeof entry.probes !== "object" || entry.probes === null) return void 0;
  const probes = entry.probes;
  if (typeof probes.entry !== "boolean" || typeof probes.importsOnlyNode !== "boolean" || typeof probes.bootstrapArgsMapsHostPath !== "boolean" || typeof probes.spawnControlPipe !== "boolean") return void 0;
  return {
    dshVersion: entry.dshVersion,
    ptcRuntimeNodeVersion: entry.ptcRuntimeNodeVersion,
    dshSubprocessVersion: entry.dshSubprocessVersion,
    processSha256: entry.processSha256,
    indexSha256: entry.indexSha256,
    controlSha256: entry.controlSha256,
    controlFd: typeof entry.controlFd === "number" ? entry.controlFd : void 0,
    controlEnv: typeof entry.controlEnv === "string" ? entry.controlEnv : void 0,
    minimumNodeMajor: entry.minimumNodeMajor,
    // A missing floor is an unrecorded legacy entry, not proof of rc.1: an
    // rc.2 overlay written before this field existed must keep working. The
    // upload-time check derives the real floor from the worker bytes.
    minimumNodeMinor: typeof entry.minimumNodeMinor === "number" ? entry.minimumNodeMinor : void 0,
    probes: {
      entry: probes.entry,
      importsOnlyNode: probes.importsOnlyNode,
      bootstrapArgsMapsHostPath: probes.bootstrapArgsMapsHostPath,
      spawnControlPipe: probes.spawnControlPipe
    }
  };
}
function readEntries(path5) {
  try {
    const raw = JSON.parse(readFileSync(path5, "utf8"));
    if (!Array.isArray(raw.verified)) return [];
    return raw.verified.map(normalizeEntry).filter((entry) => entry !== void 0);
  } catch {
    return [];
  }
}
function manifestKey(entry) {
  return `${entry.processSha256}\0${entry.indexSha256}\0${entry.controlSha256}\0${String(entry.controlFd)}\0${entry.controlEnv ?? ""}\0${entry.minimumNodeMajor}\0${entry.minimumNodeMinor ?? "*"}`;
}
function readWorkerManifest() {
  const merged = /* @__PURE__ */ new Map();
  for (const entry of [...readEntries(packageManifestPath()), ...readEntries(overlayManifestPath())]) {
    merged.set(manifestKey(entry), entry);
  }
  return { contractVersion: 1, verified: [...merged.values()] };
}
function isPackageRoot(path5) {
  try {
    const value = JSON.parse(readFileSync(join4(path5, "package.json"), "utf8"));
    return value.name === "@deepseek-ai/dsh";
  } catch {
    return false;
  }
}
function candidateDshRoots(env) {
  const roots = [];
  const explicit = env.DSH_INSTALL_ROOT?.trim();
  if (explicit !== void 0 && explicit.length > 0) {
    roots.push(resolve(explicit), resolve(explicit, "node_modules", "@deepseek-ai", "dsh"));
  }
  const starts = /* @__PURE__ */ new Set();
  const argv1 = process.argv[1];
  if (argv1 !== void 0) {
    try {
      starts.add(dirname(realpathSync2(argv1)));
    } catch {
      starts.add(dirname(resolve(argv1)));
    }
  }
  starts.add(dirname(process.execPath));
  for (const start of starts) {
    let cursor = start;
    for (let index = 0; index < 8; index += 1) {
      roots.push(join4(cursor, "node_modules", "@deepseek-ai", "dsh"));
      roots.push(join4(cursor, "@deepseek-ai", "dsh"));
      roots.push(join4(cursor, "..", "lib", "node_modules", "@deepseek-ai", "dsh"));
      roots.push(cursor);
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  return [...new Set(roots)];
}
function resolvePackageJson(specifier, fromDir, allowedRoot) {
  try {
    const require3 = createRequire(join4(fromDir, "__dsh_resolve__.js"));
    const resolved = require3.resolve(specifier, { paths: [fromDir] });
    const rel = relative(resolve(allowedRoot), resolve(resolved));
    if (rel !== "" && (rel.startsWith("..") || isAbsolute2(rel))) return void 0;
    return resolved;
  } catch {
    return void 0;
  }
}
function locateDshRoot(env = process.env) {
  const explicit = env.DSH_INSTALL_ROOT?.trim();
  const candidates = explicit !== void 0 && explicit.length > 0 ? [resolve(explicit), resolve(explicit, "node_modules", "@deepseek-ai", "dsh")] : candidateDshRoots(env);
  for (const candidate of candidates) {
    if (!isPackageRoot(candidate)) continue;
    try {
      const version = JSON.parse(readFileSync(join4(candidate, "package.json"), "utf8")).version;
      return { root: candidate, version: typeof version === "string" ? version : "unknown" };
    } catch {
    }
  }
  throw new Error(
    `cannot locate the installed @deepseek-ai/dsh package; set DSH_INSTALL_ROOT to the DSH package root. Tried: ${candidateDshRoots(env).join(", ") || "(none)"}`
  );
}
function locateRuntimePackage(dshRoot) {
  const direct = join4(dshRoot, "node_modules", "@deepseek-ai", "dsh-ptc-runtime-node", "package.json");
  if (existsSync(direct)) return direct;
  const resolved = resolvePackageJson("@deepseek-ai/dsh-ptc-runtime-node/package.json", dshRoot, dirname(dshRoot));
  if (resolved !== void 0) return resolved;
  throw new Error(
    `the installed DSH at ${dshRoot} does not contain @deepseek-ai/dsh-ptc-runtime-node; remote run_code requires that package. Install a DSH build with Node PTC support.`
  );
}
function locateSubprocessPackage(dshRoot) {
  const direct = join4(dshRoot, "node_modules", "@deepseek-ai", "dsh-subprocess", "package.json");
  if (existsSync(direct)) return direct;
  const resolved = resolvePackageJson("@deepseek-ai/dsh-subprocess/package.json", dshRoot, dirname(dshRoot));
  if (resolved !== void 0) return resolved;
  throw new Error(`cannot locate @deepseek-ai/dsh-subprocess under ${dshRoot}; the PTC control-channel contract cannot be verified`);
}
function versionOf(packageJsonPath) {
  try {
    const value = JSON.parse(readFileSync(packageJsonPath, "utf8"));
    return typeof value.version === "string" ? value.version : "unknown";
  } catch {
    return "unknown";
  }
}
function hash(bytes) {
  return createHash4("sha256").update(bytes).digest("hex");
}
function locateUpstreamWorker(env = process.env, options = {}) {
  const { root: dshRoot, version: dshVersion } = locateDshRoot(env);
  const runtimePackageJson = locateRuntimePackage(dshRoot);
  const subprocessPackageJson = locateSubprocessPackage(dshRoot);
  const packageRoot = dirname(runtimePackageJson);
  const read = (name2) => readFileSync(join4(packageRoot, name2));
  const processSource = read("lib/process.js");
  const indexSource = read("lib/index.js");
  const controlSource = readFileSync(join4(dirname(subprocessPackageJson), "lib", "control.js"));
  const worker = {
    dshVersion,
    runtimeVersion: versionOf(runtimePackageJson),
    dshSubprocessVersion: versionOf(subprocessPackageJson),
    packageRoot,
    processPath: join4(packageRoot, "lib", "process.js"),
    processSource,
    indexSource,
    controlSource,
    processHash: hash(processSource),
    indexHash: hash(indexSource),
    controlHash: hash(controlSource),
    minimumNodeMinor: moduleHooksRequired(processSource.toString("utf8")) ? PTC_MIN_NODE_MODULE_HOOKS_MINOR : 0
  };
  const probes = probeContract(worker);
  if (probes.failures.length > 0) {
    throw new Error(`the installed PTC worker does not match the expected contract: ${probes.failures.join("; ")}. See docs/upstream-ptc-worker.md`);
  }
  if (options.allowUnverified !== true) {
    const manifest = readWorkerManifest();
    const expected = manifest.verified.find((entry) => entry.processSha256 === worker.processHash && entry.indexSha256 === worker.indexHash && entry.controlSha256 === worker.controlHash && entry.controlFd === probes.controlFd && entry.controlEnv === probes.controlEnv && entry.minimumNodeMajor === PTC_MIN_REMOTE_NODE_MAJOR && (entry.minimumNodeMinor === void 0 || entry.minimumNodeMinor === worker.minimumNodeMinor));
    if (expected === void 0) {
      throw new Error(
        `the installed PTC worker (DSH ${worker.dshVersion}, runtime ${worker.runtimeVersion}) is not in the PTC worker manifest. On an installed host run \`npm run adapt:upstream\` (writes $DSH_HOME/permission-remote/upstream-ptc.manifest.json and applies to the next remote call). In a source checkout run \`npm run upgrade:ptc -- --write\` after the offline and live suites pass.`
      );
    }
  }
  return worker;
}
function probeContract(worker) {
  const processText = worker.processSource.toString("utf8");
  const indexText = worker.indexSource.toString("utf8");
  const controlText = worker.controlSource.toString("utf8");
  const entry = /runNodeMain\s*\(\s*openInheritedControlChannel\s*\(\s*\)\s*,\s*Number\s*\(\s*process\.argv\[2\]\s*\)\s*,\s*process\s*\)/u.test(processText);
  const importLines = processText.split(/\r?\n/u).filter((line) => /^\s*import\s/u.test(line));
  const importsOnlyNode = importLines.length > 0 && importLines.every((line) => /from\s+['"]node:/u.test(line));
  const requiresModuleHooks = moduleHooksRequired(processText);
  const requiresVmModules = /vm\.(?:SourceTextModule|SyntheticModule)\b/u.test(processText);
  const controlFdMatch = /fd\s*:\s*7/u.exec(processText) ?? /SUBPROCESS_CONTROL_FD\s*=\s*7/u.exec(controlText);
  const controlEnvMatch = /SUBPROCESS_CONTROL_ENV\s*=\s*['"]([^'"]+)['"]/u.exec(processText) ?? /SUBPROCESS_CONTROL_ENV\s*=\s*['"]([^'"]+)['"]/u.exec(controlText);
  const controlEnv = controlEnvMatch?.[1];
  const bootstrapArgsMapsHostPath = /processPathFromHostPath\s*\(/u.test(indexText) && /process\.js/u.test(indexText);
  const spawnControlPipe = /control\s*:\s*['"]pipe['"]/u.test(indexText);
  const bootstrapBlock = functionBlock(indexText, "bootstrapArgs");
  const nodeScriptVmModules = bootstrapBlock !== void 0 && bootstrapBlock.includes("--experimental-vm-modules");
  const minimumNodeMinor = requiresModuleHooks ? PTC_MIN_NODE_MODULE_HOOKS_MINOR : 0;
  const failures = [];
  if (!entry) failures.push("process.js entry line changed");
  if (!importsOnlyNode) failures.push("process.js imports a non-Node module");
  if (controlFdMatch === null) failures.push("fd 7 control descriptor not found");
  if (controlEnv === void 0) failures.push("DSH_SUBPROCESS_CONTROL marker not found");
  else if (controlEnv !== PTC_CONTROL_ENV) failures.push(`control environment marker changed to ${controlEnv}; the shim expects ${PTC_CONTROL_ENV}`);
  if (!bootstrapArgsMapsHostPath) failures.push("bootstrapArgs no longer maps process.js through fs.processPathFromHostPath");
  if (!spawnControlPipe) failures.push("subprocess.spawn no longer requests a control pipe");
  if (requiresVmModules && !nodeScriptVmModules) failures.push("bootstrapArgs no longer passes --experimental-vm-modules for the vm-modules worker");
  return {
    entry,
    importsOnlyNode,
    controlFd: controlFdMatch === null ? void 0 : 7,
    controlEnv,
    bootstrapArgsMapsHostPath,
    spawnControlPipe,
    requiresModuleHooks,
    requiresVmModules,
    nodeScriptVmModules,
    minimumNodeMinor,
    failures
  };
}
function functionBlock(source, name2) {
  const start = new RegExp(`function\\s+${name2}\\s*\\(`, "u").exec(source);
  if (start === null) return void 0;
  const bodyStart = source.indexOf("{", start.index);
  if (bodyStart < 0) return void 0;
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start.index, index + 1);
    }
  }
  return void 0;
}
function moduleHooksRequired(processText) {
  const imported = processText.split(/\r?\n/u).filter((line) => /^\s*import\s/u.test(line)).some((line) => /\bregisterHooks\b/u.test(line) && /from\s+['"]node:module['"]/u.test(line));
  return imported || /module\.registerHooks\s*\(/u.test(processText);
}
function ptcShimSource() {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join4(here, SHIM_FILE), join4(here, "..", "src", SHIM_FILE), join4(here, "src", SHIM_FILE)]) {
    try {
      return readFileSync(candidate, "utf8");
    } catch {
    }
  }
  throw new Error("src/ptc-shim.mjs is missing from the plugin package");
}
var uploadCache = /* @__PURE__ */ new Map();
function clearWorkerCache() {
  uploadCache.clear();
}
function abortError2(signal) {
  const error = new Error("PTC worker upload aborted");
  error.name = "AbortError";
  if (signal?.reason !== void 0) error.cause = signal.reason;
  return error;
}
function assertNotAborted(signal) {
  if (signal?.aborted === true) throw abortError2(signal);
}
async function remoteSha256(pool, host, secret, remotePath) {
  const result = await pool.exec(host, secret, `(sha256sum ${shJoin([remotePath])} || shasum -a 256 ${shJoin([remotePath])}) 2>/dev/null || true`, 1e4);
  return result.stdout.trim().split(/\s+/u)[0] ?? "";
}
async function uploadFile(pool, host, secret, remotePath, body, expectedHash, signal) {
  assertNotAborted(signal);
  if (await remoteSha256(pool, host, secret, remotePath) === expectedHash) return;
  const temporary = `${remotePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await pool.sftpWrite(host, secret, temporary, body);
    if (await remoteSha256(pool, host, secret, temporary) !== expectedHash) {
      throw new Error(`uploaded ${remotePath} did not match its local hash`);
    }
    await pool.exec(host, secret, `chmod 600 ${shJoin([temporary])}`, 15e3);
    await pool.sftpRename(host, secret, temporary, remotePath);
  } catch (error) {
    await pool.exec(host, secret, `rm -f ${shJoin([temporary])}`, 1e4).catch(() => void 0);
    throw error;
  }
}
var WorkerNodeFloorError = class extends Error {
  code = "WORKER_NODE_FLOOR";
  constructor(message) {
    super(message);
    this.name = "WorkerNodeFloorError";
  }
};
function nodeSupportsWorker(node, minimumNodeMinor) {
  if (node.major < PTC_MIN_NODE_MAJOR) return false;
  if (minimumNodeMinor === 0) return true;
  const minor = node.minor ?? 0;
  if (node.major === PTC_MIN_NODE_MAJOR) return minor >= minimumNodeMinor;
  if (node.major === 23) return minor >= PTC_MIN_NODE_MODULE_HOOKS_MINOR_NEXT;
  return true;
}
async function ensureWorker(pool, host, secret, home, signal, options = {}) {
  if (!home.startsWith("/")) throw new Error("the remote did not report an absolute home, so the PTC worker cannot be placed there");
  const worker = locateUpstreamWorker(process.env, options);
  if (options.remoteNode !== void 0 && !nodeSupportsWorker(options.remoteNode, worker.minimumNodeMinor)) {
    const required = worker.minimumNodeMinor > 0 ? `22.${worker.minimumNodeMinor} or newer (or Node.js 23.5 or newer)` : `${PTC_MIN_NODE_MAJOR} or newer`;
    throw new WorkerNodeFloorError(`the installed DSH PTC worker requires Node.js ${required} on ${host.host}; found ${options.remoteNode.version}. Upgrade Node on the remote host and re-probe with Test connection in Settings \u2192 SSH hosts`);
  }
  const shimSource = ptcShimSource();
  const digest = createHash4("sha256").update(worker.processSource).update(shimSource).update(PTC_ADAPTER_VERSION).digest("hex");
  const cacheKey = `${host.id}\0${host.host}\0${String(host.port)}\0${home}\0${digest}`;
  const cached = uploadCache.get(cacheKey);
  if (cached !== void 0) return cached;
  const pending = (async () => {
    const directory = `${home.replace(/\/+$/u, "")}/.dsh-permission-remote/ptc/${digest}`;
    await pool.exec(host, secret, `mkdir -p ${shJoin([directory])} && chmod 700 ${shJoin([directory])}`, 2e4);
    const workerRemotePath = `${directory}/${WORKER_FILE}`;
    const shimRemotePath = `${directory}/${SHIM_FILE}`;
    await uploadFile(pool, host, secret, workerRemotePath, worker.processSource, worker.processHash, signal);
    await uploadFile(pool, host, secret, shimRemotePath, Buffer.from(shimSource, "utf8"), hash(Buffer.from(shimSource, "utf8")), signal);
    const localPaths = /* @__PURE__ */ new Set([resolve(worker.processPath)]);
    try {
      localPaths.add(resolve(realpathSync2(worker.processPath)));
    } catch {
    }
    return {
      workerLocalPaths: [...localPaths],
      workerRemotePath,
      shimRemotePath,
      digest
    };
  })();
  uploadCache.set(cacheKey, pending);
  pending.catch(() => {
    if (uploadCache.get(cacheKey) === pending) uploadCache.delete(cacheKey);
  });
  return pending;
}

// src/profile-contract.ts
var PROFILE_REGION_START = "//#region lib/types/profiles.js";
var PROFILE_REGION_END = "//#endregion";
function sha256(text2) {
  return createHash5("sha256").update(text2).digest("hex");
}
function locateSources(env) {
  const { root } = locateDshRoot(env);
  const require3 = createRequire2(join5(root, "__dsh_profile__.js"));
  let sandboxLocalPath;
  let sandboxPath;
  try {
    sandboxLocalPath = require3.resolve("@deepseek-ai/dsh-sandbox-local", { paths: [root] });
    sandboxPath = require3.resolve("@deepseek-ai/dsh-sandbox", { paths: [root] });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`the installed DSH at ${root} does not provide @deepseek-ai/dsh-sandbox-local (${detail})`);
  }
  return {
    sandboxLocalPath,
    sandboxPath,
    sandboxLocalSource: readFileSync2(sandboxLocalPath, "utf8"),
    sandboxSource: readFileSync2(sandboxPath, "utf8")
  };
}
function extractProfileRegion(source) {
  const start = source.indexOf(PROFILE_REGION_START);
  if (start < 0) return void 0;
  const end = source.indexOf(PROFILE_REGION_END, start + PROFILE_REGION_START.length);
  if (end < 0) return void 0;
  return source.slice(start, end + PROFILE_REGION_END.length);
}
function extractFunction(source, name2) {
  const match = new RegExp(`function\\s+${name2}\\s*\\(`).exec(source);
  if (match === null) return void 0;
  const open6 = source.indexOf("{", match.index + match[0].length);
  if (open6 < 0) return void 0;
  const end = scanBlockEnd(source, open6);
  if (end === void 0) return void 0;
  return source.slice(match.index, end + 1);
}
function scanBlockEnd(source, open6) {
  let index = open6;
  let depth = 0;
  let state = "code";
  const templateDepth = [];
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (state === "line") {
      if (char === "\n") state = "code";
      index += 1;
      continue;
    }
    if (state === "block") {
      if (char === "*" && next === "/") {
        state = "code";
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    if (state === "single" || state === "double") {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (state === "single" && char === "'" || state === "double" && char === '"') state = "code";
      index += 1;
      continue;
    }
    if (state === "template") {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === "`") {
        state = "code";
        index += 1;
        continue;
      }
      if (char === "$" && next === "{") {
        templateDepth.push(depth);
        state = "code";
        depth += 1;
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      state = "line";
      index += 2;
      continue;
    }
    if (char === "/" && next === "*") {
      state = "block";
      index += 2;
      continue;
    }
    if (char === "'") {
      state = "single";
      index += 1;
      continue;
    }
    if (char === '"') {
      state = "double";
      index += 1;
      continue;
    }
    if (char === "`") {
      state = "template";
      index += 1;
      continue;
    }
    if (char === "{") {
      depth += 1;
      index += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
      const pending = templateDepth[templateDepth.length - 1];
      if (pending !== void 0 && depth === pending) {
        templateDepth.pop();
        state = "template";
      }
      index += 1;
      continue;
    }
    index += 1;
  }
  return void 0;
}
function quotedAt(source, value, from = 0) {
  const double = source.indexOf(`"${value}"`, from);
  const single = source.indexOf(`'${value}'`, from);
  if (double < 0) return single;
  if (single < 0) return double;
  return Math.min(double, single);
}
function bwrapBaseIntact(source) {
  const flags = ["--ro-bind", "--dev", "--unshare-pid", "--proc", "--die-with-parent"];
  let cursor = 0;
  for (const flag of flags) {
    const at = quotedAt(source, flag, cursor);
    if (at < 0) return false;
    cursor = at + flag.length;
  }
  return true;
}
function bwrapPrivateTmp(source) {
  const mode = source.indexOf("workspace-write");
  const tmpfs = quotedAt(source, "--tmpfs");
  const tmp = tmpfs < 0 ? -1 : quotedAt(source, "/tmp", tmpfs);
  if (mode < 0 || tmpfs < mode || tmp < tmpfs) return false;
  return quotedAt(source.slice(0, mode), "--tmpfs") < 0;
}
function callsHelper(source, name2) {
  return new RegExp(`(?<![\\w$])${name2}\\s*\\(`, "u").test(source);
}
function bwrapUsesWorkspaceRoots(source) {
  return callsHelper(source, "workspaceWritableRoots") && !callsHelper(source, "writableRoots");
}
function seatbeltSkeleton(seatbelt, sbpl) {
  return quotedAt(seatbelt, "(version 1)") >= 0 && quotedAt(seatbelt, "(allow default)") >= 0 && quotedAt(seatbelt, "(deny file-write*)") >= 0 && seatbelt.includes("sbplString(") && seatbelt.includes("/dev/null") && seatbelt.includes("(subpath") && sbpl.includes("replaceAll");
}
function seatbeltUsesWritableRoots(source) {
  return callsHelper(source, "writableRoots") && !callsHelper(source, "workspaceWritableRoots");
}
function workspaceRootsMeanWorkspace(source) {
  return source.includes('policy.mode !== "workspace-write"') && source.includes("canonicalPath(policy.workspaceRoot)") && source.includes("additionalWritableRoots") && !source.includes("tmpdir") && quotedAt(source, "/tmp") < 0;
}
function writableRootsMeanTemp(source) {
  return source.includes("workspaceWritableRoots(policy)") && source.includes('canonicalPath("/tmp")') && /canonicalPath\(\s*tmpdir\(\)\s*\)/u.test(source);
}
var CONTRACT_WORKSPACE = "/srv/contract-workspace";
var CONTRACT_EXTRA = "/srv/contract-extra";
var CONTRACT_TEMP = '/private/contract"\\tmp';
var SENTINEL_USER_TMP = "/sentinel/user-tmp";
var ACCEPTED_BWRAP_READ_ONLY = [
  "--ro-bind",
  "/",
  "/",
  "--dev",
  "/dev",
  "--unshare-pid",
  "--proc",
  "/proc",
  "--die-with-parent"
];
var ACCEPTED_BWRAP_WORKSPACE_WRITE = [
  ...ACCEPTED_BWRAP_READ_ONLY,
  "--tmpfs",
  "/tmp",
  "--bind",
  CONTRACT_WORKSPACE,
  CONTRACT_WORKSPACE,
  "--bind",
  CONTRACT_EXTRA,
  CONTRACT_EXTRA
];
var ACCEPTED_SEATBELT_READ_ONLY = [
  "-p",
  '(version 1) (allow default) (deny file-write*) (allow file-write* (literal "/dev/null"))'
];
var ACCEPTED_SEATBELT_WORKSPACE_WRITE = [
  "-p",
  '(version 1) (allow default) (deny file-write*) (allow file-write* (literal "/dev/null")) (allow file-write* (subpath "/srv/contract-workspace") (subpath "/private/contract\\"\\\\tmp"))'
];
function sameArgv(got, expected) {
  return got.length === expected.length && got.every((item, index) => item === expected[index]);
}
function acceptedRootHelpers(sandboxSource) {
  const workspaceRoots = extractFunction(sandboxSource, "workspaceWritableRoots");
  const writable = extractFunction(sandboxSource, "writableRoots");
  if (workspaceRoots === void 0 || writable === void 0) {
    throw new Error("root helpers disappeared after a green shape probe");
  }
  const factory = new Function(
    "canonicalPath",
    "additionalRoot",
    "tmpdir",
    `${workspaceRoots}
${writable}
return { workspaceWritableRoots, writableRoots };`
  );
  const api = factory(
    (path5) => `canon:${path5}`,
    (path5) => `extra:${path5}`,
    () => SENTINEL_USER_TMP
  );
  if (typeof api.workspaceWritableRoots !== "function" || typeof api.writableRoots !== "function") {
    throw new Error("the sandbox bundle did not define workspaceWritableRoots and writableRoots");
  }
  const readOnly = {
    mode: "read-only",
    workspaceRoot: CONTRACT_WORKSPACE,
    additionalWritableRoots: [CONTRACT_EXTRA]
  };
  const workspace = {
    mode: "workspace-write",
    workspaceRoot: CONTRACT_WORKSPACE,
    additionalWritableRoots: [CONTRACT_EXTRA]
  };
  const workspaceWrite = [`canon:${CONTRACT_WORKSPACE}`, `extra:${CONTRACT_EXTRA}`];
  const writableWrite = [...workspaceWrite, "canon:/tmp", `canon:${SENTINEL_USER_TMP}`];
  const checks = [
    ["workspaceWritableRoots read-only", stringArray(api.workspaceWritableRoots(readOnly), "workspaceWritableRoots"), []],
    ["workspaceWritableRoots workspace-write", stringArray(api.workspaceWritableRoots(workspace), "workspaceWritableRoots"), workspaceWrite],
    ["writableRoots read-only", stringArray(api.writableRoots(readOnly), "writableRoots"), []],
    ["writableRoots workspace-write", stringArray(api.writableRoots(workspace), "writableRoots"), writableWrite]
  ];
  const mismatches = checks.flatMap(([label, got, expected]) => sameArgv(got, expected) ? [] : [`${label} returned ${JSON.stringify(got)}`]);
  if (mismatches.length === 0) return [];
  const failures = [];
  failures.push(`sandbox root helpers did not return the accepted directories: ${mismatches.join("; ")}`);
  return failures;
}
function acceptedProfileArgv(profiles) {
  const readOnly = {
    mode: "read-only",
    workspaceRoot: CONTRACT_WORKSPACE,
    remoteWritableRoots: [CONTRACT_WORKSPACE, CONTRACT_TEMP]
  };
  const workspace = {
    mode: "workspace-write",
    workspaceRoot: CONTRACT_WORKSPACE,
    additionalWritableRoots: [CONTRACT_EXTRA],
    remoteWritableRoots: [CONTRACT_WORKSPACE, CONTRACT_TEMP]
  };
  const checks = [
    ["bwrap read-only", profiles.bwrap(readOnly), ACCEPTED_BWRAP_READ_ONLY],
    ["bwrap workspace-write", profiles.bwrap(workspace), ACCEPTED_BWRAP_WORKSPACE_WRITE],
    ["seatbelt read-only", profiles.seatbelt(readOnly), ACCEPTED_SEATBELT_READ_ONLY],
    ["seatbelt workspace-write", profiles.seatbelt(workspace), ACCEPTED_SEATBELT_WORKSPACE_WRITE]
  ];
  const mismatches = checks.flatMap(([label, got, expected]) => sameArgv(got, expected) ? [] : [`${label} returned ${JSON.stringify(got)}`]);
  if (mismatches.length === 0) return [];
  const failures = [];
  failures.push(`sandbox profile argv does not match the accepted contract: ${mismatches.join("; ")}`);
  return failures;
}
function probeSandboxProfileSources(sandboxLocalSource, sandboxSource) {
  const failures = [];
  const region = extractProfileRegion(sandboxLocalSource);
  if (region === void 0) {
    failures.push("sandbox profile region markers changed");
  } else {
    const bwrap = extractFunction(region, "bwrapProfileArgs");
    const seatbelt = extractFunction(region, "seatbeltProfileArgs");
    const sbpl = extractFunction(region, "sbplString");
    if (bwrap === void 0) {
      failures.push("bwrapProfileArgs function not found");
    } else {
      if (!bwrapBaseIntact(bwrap)) failures.push("bwrap base flags changed");
      if (!bwrapPrivateTmp(bwrap)) failures.push("bwrap workspace-write no longer mounts a private /tmp");
      if (!bwrapUsesWorkspaceRoots(bwrap)) failures.push("bwrap workspace binds no longer come from workspaceWritableRoots");
    }
    if (seatbelt === void 0 || sbpl === void 0 || !seatbeltSkeleton(seatbelt, sbpl)) {
      failures.push("seatbelt profile skeleton changed");
    } else if (!seatbeltUsesWritableRoots(seatbelt)) {
      failures.push("seatbelt grants no longer come from writableRoots");
    }
  }
  const workspaceRoots = extractFunction(sandboxSource, "workspaceWritableRoots");
  const writable = extractFunction(sandboxSource, "writableRoots");
  if (workspaceRoots === void 0 || !workspaceRootsMeanWorkspace(workspaceRoots)) {
    failures.push("workspaceWritableRoots no longer means the workspace plus explicit extra directories");
  }
  if (writable === void 0 || !writableRootsMeanTemp(writable)) {
    failures.push("writableRoots no longer adds the host temp directories on top of the workspace");
  }
  if (failures.length === 0 && region !== void 0) {
    try {
      failures.push(...acceptedRootHelpers(sandboxSource));
      if (failures.length === 0) failures.push(...acceptedProfileArgv(compileProfiles(region)));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`sandbox profile constructors did not evaluate: ${message}`);
    }
  }
  return {
    failures,
    profileSha256: region === void 0 ? "" : sha256(region),
    rootsSha256: sha256(`${workspaceRoots ?? ""}
${writable ?? ""}`)
  };
}
function remoteWorkspaceRoots(policy) {
  if (policy.mode !== "workspace-write") return [];
  const extra = policy.additionalWritableRoots ?? [];
  return [...new Set([policy.workspaceRoot, ...extra].filter((root) => root.length > 0))];
}
function remoteWritableRoots(policy) {
  if (policy.mode !== "workspace-write") return [];
  return policy.remoteWritableRoots ?? [];
}
function stringArray(value, name2) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${name2} did not return a string array`);
  }
  return value;
}
function compileProfiles(region) {
  const factory = new Function(
    "workspaceWritableRoots",
    "writableRoots",
    "grantArgs",
    `${region}
return { bwrapProfileArgs, seatbeltProfileArgs };`
  );
  const api = factory(
    remoteWorkspaceRoots,
    remoteWritableRoots,
    () => {
      throw new Error("remote confinement does not call the official landlock profile");
    }
  );
  const bwrap = api.bwrapProfileArgs;
  const seatbelt = api.seatbeltProfileArgs;
  if (typeof bwrap !== "function" || typeof seatbelt !== "function") {
    throw new Error("the profile region did not define bwrapProfileArgs and seatbeltProfileArgs");
  }
  return {
    bwrap: (policy) => stringArray(bwrap(policy), "bwrapProfileArgs"),
    seatbelt: (policy) => stringArray(seatbelt(policy), "seatbeltProfileArgs")
  };
}
function failUnevaluated(message) {
  const failures = [];
  failures.push(`sandbox profile constructors did not evaluate: ${message}`);
  throw new Error(failures[0]);
}
function loadSandboxProfiles(env = process.env) {
  const located = locateSources(env);
  const probe = probeSandboxProfileSources(located.sandboxLocalSource, located.sandboxSource);
  if (probe.failures.length > 0) {
    throw new Error(
      `the installed sandbox profile does not match the expected contract: ${probe.failures.join("; ")}. See docs/upstream-reuse-playbook.md`
    );
  }
  const region = extractProfileRegion(located.sandboxLocalSource);
  if (region === void 0) failUnevaluated("the profile region disappeared after a green probe");
  try {
    const profiles = compileProfiles(region);
    const drifted = acceptedProfileArgv(profiles);
    if (drifted.length > 0) {
      throw new Error(
        `the installed sandbox profile does not match the expected contract: ${drifted.join("; ")}. See docs/upstream-reuse-playbook.md`
      );
    }
    return profiles;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("does not match the expected contract")) throw error;
    failUnevaluated(message);
  }
}

// src/profile.ts
function bwrapProfileArgs(mode, workspaceRoot) {
  if (mode === "danger-full-access") return null;
  return loadSandboxProfiles().bwrap({ mode, workspaceRoot });
}
function bwrapFileProfileArgs(mode, roots) {
  if (mode === "danger-full-access") return null;
  const args = [...loadSandboxProfiles().bwrap({ mode: "read-only", workspaceRoot: roots.workspaceRoot })];
  if (mode === "workspace-write") {
    const binds = fileWritableRoots(mode, roots).slice().sort((left, right) => left.length - right.length || left.localeCompare(right));
    for (const root of binds) args.push("--bind", root, root);
  }
  return args;
}
function seatbeltBashCommand(mode, writable, workdir, command) {
  const profile = seatbeltProfileArgs(mode, writable) ?? [];
  return `cd ${shJoin([workdir])} && ${shJoin(["sandbox-exec", ...profile, "--", "bash", "-c", command])}`;
}
function bwrapProbeArgv() {
  return ["bwrap", ...bwrapProfileArgs("read-only", "/"), "--", "true"];
}
function seatbeltProfileArgs(mode, roots) {
  if (mode === "danger-full-access") return null;
  return loadSandboxProfiles().seatbelt({
    mode,
    workspaceRoot: roots.find((root) => root.length > 0) ?? "",
    remoteWritableRoots: roots
  });
}
function seatbeltProbeArgv() {
  return ["sandbox-exec", ...seatbeltProfileArgs("read-only", []), "--", "true"];
}
function fileWritableRoots(mode, roots) {
  if (mode !== "workspace-write") return [];
  return [...new Set([roots.workspaceRoot, roots.tmp, roots.userTmp].filter((root) => root.length > 0))];
}
function pathInsideRoot(target, root) {
  const normalizedTarget = target.length > 1 && target.endsWith("/") ? target.slice(0, -1) : target;
  const normalizedRoot = root.length > 1 && root.endsWith("/") ? root.slice(0, -1) : root;
  if (normalizedRoot === "/") return normalizedTarget.startsWith("/");
  if (normalizedTarget === normalizedRoot) return true;
  return normalizedTarget.startsWith(`${normalizedRoot}/`);
}
function fileWriteAllowed(mode, target, roots) {
  if (mode === "danger-full-access") return true;
  if (mode === "read-only") return false;
  return fileWritableRoots(mode, roots).some((root) => pathInsideRoot(target, root));
}
function sandboxDenied(exitCode, stderr) {
  if (exitCode === 0 || exitCode === null) return false;
  return /read-only file system|operation not permitted/i.test(stderr);
}
function atomicWriteScript(directory, tmp, target, mode, options = {}) {
  const quotedTarget = shJoin([target]);
  const quotedTmp = shJoin([tmp]);
  const bits = mode === void 0 ? void 0 : mode & 4095;
  const chmod3 = bits === void 0 ? "" : ` && chmod ${bits.toString(8)} ${quotedTarget}`;
  const rename4 = options.noClobber === true ? `mv -n ${quotedTmp} ${quotedTarget} || true; if [ -e ${quotedTmp} ]; then if [ -e ${quotedTarget} ] || [ -L ${quotedTarget} ]; then echo 'remote target already exists' >&2; fi; false; fi` : `mv -f ${quotedTmp} ${quotedTarget}`;
  const write = `if test -d ${quotedTarget}; then echo 'remote path is a directory' >&2; false; else cat > ${quotedTmp} && ${rename4}${chmod3}; fi`;
  const cleanup = `{ status=$?; rm -f ${quotedTmp}; exit $status; }`;
  return `mkdir -p ${shJoin([directory])} && ${write} || ${cleanup}`;
}

// src/remote-write.ts
async function resolveCreatedPath(pool, host, secret, lexicalPath2) {
  let cursor = posix6.normalize(lexicalPath2);
  const missing = [];
  while (true) {
    try {
      const real = await pool.sftpRealpath(host, secret, cursor);
      return composeCreatedPath(real, missing);
    } catch (error) {
      if (!isSftpMissing(error)) {
        throw error;
      }
      if (cursor === "/") return composeCreatedPath("/", missing);
      missing.unshift(posix6.basename(cursor));
      const parent = posix6.dirname(cursor);
      if (parent === cursor) return composeCreatedPath(cursor, missing);
      cursor = parent;
    }
  }
}
function remoteVersionToken(version) {
  return `v1|${version.base}|${version.strong ?? ""}|${version.hash ?? ""}|${version.generation ?? ""}`;
}
function parseRemoteVersion(value) {
  const parts = String(value).split("|");
  if (parts.length !== 5 || parts[0] !== "v1") return void 0;
  const base = parts[1] ?? "";
  if (base.length === 0) return void 0;
  const generation = parts[4] === "" ? void 0 : Number(parts[4]);
  return {
    base,
    ...parts[2] === "" ? {} : { strong: parts[2] },
    ...parts[3] === "" ? {} : { hash: parts[3] },
    ...generation !== void 0 && Number.isSafeInteger(generation) ? { generation } : {}
  };
}
var VERSION_HASH_MAX_BYTES = 32 * 1024 * 1024;
function versionStatCommand(quotedPath) {
  return `stat -c '%d:%i:%s:%y' -- ${quotedPath} 2>/dev/null || stat -f '%d:%i:%z:%Fm' ${quotedPath} 2>/dev/null`;
}
async function remoteVersionEvidence(pool, host, secret, remotePath, signal, options = {}) {
  if (typeof pool.exec === "function") {
    const command = versionStatCommand(shJoin([remotePath]));
    try {
      const result = await pool.exec(host, secret, command, 1e4, signal);
      if (result.code === 0) {
        const line = result.stdout.trim().split("\n")[0]?.trim() ?? "";
        if (line.length > 0 && /\d+\.\d+/.test(line)) return { strong: line };
      }
    } catch (error) {
      if (signal?.aborted === true) throw error;
    }
  }
  if (options.hash !== true) return {};
  const limit = options.maxHashBytes ?? VERSION_HASH_MAX_BYTES;
  const digest = createHash6("sha256");
  if (options.content !== void 0) {
    if (options.content.length > limit) return {};
    return { hash: digest.update(options.content).digest("hex") };
  }
  let total = 0;
  try {
    for await (const chunk of pool.sftpReadChunks(host, secret, remotePath, signal)) {
      if (signal?.aborted === true) throw new Error("aborted");
      total += chunk.length;
      if (total > limit) return {};
      digest.update(chunk);
    }
    return { hash: digest.digest("hex") };
  } catch (error) {
    if (signal?.aborted === true) throw error;
    return {};
  }
}
async function remoteRoots(status, workspace, pool, host, secret, strict = false) {
  let workspaceRoot = posix6.normalize(workspace);
  try {
    workspaceRoot = await pool.sftpRealpath(host, secret, workspace);
  } catch (error) {
    if (strict && !isSftpMissing(error)) throw error;
  }
  return { workspaceRoot, tmp: status.roots.tmp, userTmp: status.roots.userTmp };
}
function fileCommand(status, mode, roots, script) {
  if (status.sandboxTool === "bwrap") {
    const profile = bwrapFileProfileArgs(mode, roots) ?? [];
    return shJoin(["bwrap", ...profile, "--chdir", roots.workspaceRoot, "--", "bash", "-c", script]);
  }
  const writable = mode === "workspace-write" ? fileWritableRoots(mode, roots) : [];
  return seatbeltBashCommand(mode, writable, roots.workspaceRoot, script);
}
function writeGuardScript(target, intent) {
  if (intent === void 0) return "";
  const quoted = shJoin([target]);
  if (intent.kind === "createIfAbsent") {
    return `if [ -e ${quoted} ] || [ -L ${quoted} ]; then echo 'remote target already exists' >&2; exit 23; fi`;
  }
  const version = parseRemoteVersion(intent.version);
  if (version?.strong !== void 0) {
    const expected = shJoin([version.strong]);
    return `actual=$(${versionStatCommand(quoted)} || true); if [ "$actual" != ${expected} ]; then echo 'remote file version changed' >&2; exit 24; fi`;
  }
  if (version?.hash !== void 0) {
    const expected = shJoin([version.hash]);
    return `actual=$( (sha256sum ${quoted} 2>/dev/null || shasum -a 256 ${quoted} 2>/dev/null) | awk '{print $1}' ); if [ "$actual" != ${expected} ]; then echo 'remote file version changed' >&2; exit 24; fi`;
  }
  return `echo 'remote write requires strong or hash version evidence' >&2; exit 25`;
}
function lockScript(target, lockRoot) {
  const digest = createHash6("sha256").update(target).digest("hex").slice(0, 32);
  const lock = posix6.join(lockRoot, `.dsh-permission-remote-${digest}.lock`);
  const lockQuoted = shJoin([lock]);
  const lockDirQuoted = shJoin([`${lock}.d`]);
  return `if command -v flock >/dev/null 2>&1; then exec 9>${lockQuoted}; flock -x 9; else count=0; while ! mkdir ${lockDirQuoted} 2>/dev/null; do count=$((count + 1)); if [ "$count" -gt 200 ]; then echo 'remote write lock timeout' >&2; exit 75; fi; sleep 0.05; done; trap 'rmdir ${lockDirQuoted} 2>/dev/null || true' EXIT; fi`;
}
function mapRemoteCommitFailure(result, mode, action) {
  const stderr = result.stderr.trim();
  if (sandboxDenied(result.code, result.stderr)) {
    throw new FsError(`[sandbox: ${mode}] remote ${action} denied: ${stderr || "sandbox denied"}`, "FS_SANDBOX_DENIED");
  }
  if (result.code === 23 || /remote target already exists/i.test(stderr)) {
    throw new FsError(stderr || "remote target already exists", "FS_NOT_OBSERVED");
  }
  if (result.code === 24 || /remote file version changed/i.test(stderr)) {
    throw new FsError(stderr || "remote file version changed", "FS_STALE_VERSION");
  }
  if (result.code === 25 || /requires strong or hash version evidence/i.test(stderr)) {
    throw new FsError(stderr || `remote ${action} requires strong or hash version evidence`, "FS_IO_ERROR");
  }
  if (result.code === 26 || /disappeared or is not a regular file/i.test(stderr)) {
    throw new FsError(stderr || "remote delete target disappeared", "FS_IO_ERROR");
  }
  if (result.code === 27 || /is a directory/i.test(stderr)) {
    throw new FsError(stderr || "remote delete target is a directory", "FS_NOT_REGULAR_FILE");
  }
  if (result.code === 75 || /remote write lock timeout|lock timeout/i.test(stderr)) {
    const detail = stderr.trim() || `exit ${result.code ?? "unknown"}`;
    throw new FsError(`remote ${action} lock timed out; retry the ${action} (${detail})`, "FS_IO_ERROR");
  }
  if (/permission denied/i.test(stderr)) {
    throw new FsError(stderr || `remote ${action} permission denied`, "FS_PERMISSION_DENIED");
  }
  throw new Error(stderr || `remote ${action} failed`);
}
async function commitRemoteText(pool, host, secret, status, mode, roots, target, content, signal, fileMode, intent) {
  if (signal?.aborted === true) throw new FsError("aborted", "FS_ABORTED");
  if (mode !== "danger-full-access" && !status.sandbox.available) {
    throw new SandboxUnavailableError(mode, "remote sandbox probe failed");
  }
  const directory = posix6.dirname(target);
  const temp = posix6.join(directory, `.dsh-permission-remote-${randomBytes2(8).toString("hex")}`);
  const atomic = atomicWriteScript(directory, temp, target, fileMode, { noClobber: intent?.kind === "createIfAbsent" });
  const lockRoot = status.roots.userTmp || status.roots.tmp || directory;
  const script = `set -e
mkdir -p ${shJoin([directory])}
${lockScript(target, lockRoot)}
${writeGuardScript(target, intent)}
${atomic}`;
  const wrapped = mode === "danger-full-access" ? script : fileCommand(status, mode, roots, script);
  const result = await pool.exec(host, secret, wrapped, 2e4, signal, content);
  if (result.code !== 0) mapRemoteCommitFailure(result, mode, "write");
}
async function commitRemoteDelete(pool, host, secret, status, mode, roots, target, signal, expected) {
  if (signal?.aborted === true) throw new FsError("aborted", "FS_ABORTED");
  if (mode !== "danger-full-access" && !status.sandbox.available) {
    throw new SandboxUnavailableError(mode, "remote sandbox probe failed");
  }
  const quoted = shJoin([target]);
  const intent = expected === void 0 ? void 0 : { kind: "replaceIfVersion", version: expected.version };
  const lockRoot = status.roots.userTmp || status.roots.tmp || posix6.dirname(target);
  const script = [
    "set -e",
    lockScript(target, lockRoot),
    writeGuardScript(target, intent),
    `if [ -d ${quoted} ]; then echo 'remote delete target is a directory' >&2; exit 27; fi`,
    `if [ -L ${quoted} ] || [ ! -f ${quoted} ]; then echo 'remote delete target disappeared or is not a regular file' >&2; exit 26; fi`,
    `rm -- ${quoted}`
  ].filter((line) => line.length > 0).join("\n");
  const wrapped = mode === "danger-full-access" ? script : fileCommand(status, mode, roots, script);
  const result = await pool.exec(host, secret, wrapped, 2e4, signal);
  if (result.code !== 0) mapRemoteCommitFailure(result, mode, "delete");
}

// src/workspaces.ts
import { posix as posix7 } from "node:path";
function hostTag(host) {
  const name2 = host.name.trim();
  return name2.length > 0 ? name2 : host.host;
}
function titlePrefix(host) {
  return `${hostTag(host)} \xB7 `;
}
function taggedTitle(host, title) {
  const prefix = titlePrefix(host);
  const current = title.trim();
  if (current.startsWith(prefix)) return title;
  if (current.length === 0) return hostTag(host);
  return `${prefix}${current}`;
}
function stripKnownPrefix(title, hosts) {
  const current = title.trim();
  for (const host of hosts) {
    const prefix = titlePrefix(host);
    if (current.startsWith(prefix) && current.length > prefix.length) return current.slice(prefix.length);
  }
  return title;
}
function retaggedTitle(host, previousTag, title) {
  const previousPrefix = `${previousTag} \xB7 `;
  const current = title.trim();
  if (!current.startsWith(previousPrefix)) return title;
  return `${titlePrefix(host)}${current.slice(previousPrefix.length)}`;
}
function autoTaggedTitle(host, remotePath, title) {
  const current = title.trim();
  if (current.length === 0) return taggedTitle(host, title);
  const base = posix7.basename(remotePath.replace(/\/+$/, "")) || remotePath;
  if (current === base) return taggedTitle(host, title);
  return title;
}
function candidateRoots(env) {
  return canonicalRoutingRoots(env);
}
function workspaceRoute(workspacePath, env = process.env) {
  for (const root of candidateRoots(env)) {
    const route = routeUnderRoot(root, workspacePath);
    if (route.kind === "remote") return { hostId: route.hostId, remotePath: route.remoteCwd };
  }
  return null;
}
function remotePathInside(root, remoteCwd) {
  const rel = posix7.relative(root, remoteCwd);
  const leaves = rel === ".." || rel.startsWith("../") || posix7.isAbsolute(rel);
  return rel === "" || !leaves;
}
function remoteWorkspaces(workspaces, env = process.env) {
  const items = [];
  for (const workspace of workspaces) {
    const route = workspaceRoute(workspace.path, env);
    if (route === null) continue;
    items.push({
      hostId: route.hostId,
      workspaceId: String(workspace.id),
      title: workspace.title,
      remotePath: route.remotePath,
      placeholderPath: workspace.path,
      sessions: workspace.sessionIds.length,
      createdAt: workspace.createdAt
    });
  }
  return items;
}
function createdWorkspaceTitle(host, requested, enabled) {
  return enabled ? taggedTitle(host, requested) : requested;
}
function requestedHostTitle(host, title, known) {
  return taggedTitle(host, stripKnownPrefix(title, known));
}
async function tagRemoteWorkspaces(hosts, workspaces, options = {}, env = process.env) {
  const byId = new Map(hosts.map((host) => [host.id, host]));
  const known = options.knownHosts ?? hosts;
  const onlyHost = textOrUndefined(options.hostId);
  const onlyWorkspace = textOrUndefined(options.workspaceId);
  const previousTag = textOrUndefined(options.previousTag);
  let changed = 0;
  for (const workspace of workspaces) {
    if (onlyWorkspace !== void 0 && String(workspace.id) !== onlyWorkspace) continue;
    const route = workspaceRoute(workspace.path, env);
    if (route === null) continue;
    if (onlyHost !== void 0 && route.hostId !== onlyHost) continue;
    const host = byId.get(route.hostId);
    if (host === void 0) continue;
    const explicit = onlyWorkspace !== void 0 || onlyHost !== void 0 && previousTag === void 0;
    const next = previousTag !== void 0 ? retaggedTitle(host, previousTag, workspace.title) : explicit ? requestedHostTitle(host, workspace.title, known) : autoTaggedTitle(host, route.remotePath, workspace.title);
    if (next === workspace.title) continue;
    await workspace.setTitle(next);
    changed += 1;
  }
  return changed;
}
function textOrUndefined(value) {
  return typeof value === "string" && value.trim().length > 0 ? value : void 0;
}

// src/present-cache.ts
import { randomBytes as randomBytes3 } from "node:crypto";
import { chmod, mkdir as mkdir2, lstat, open as open2, readdir as readdir3, realpath, rename, rm as rm3 } from "node:fs/promises";
import path2 from "node:path";
var HARD_MAX_BYTES = 256 * 1024 * 1024;
var SNAPSHOT_TTL_MS = 30 * 24 * 60 * 60 * 1e3;
var CACHE_BUDGET_BYTES = 1024 * 1024 * 1024;
var TEMP_TTL_MS = 60 * 60 * 1e3;
var HASH_DIR = /^[0-9a-f]{64}$/u;
var TEMP_DIR = ".tmp";
var DIR_MODE = 448;
var FILE_MODE = 384;
function sanitizeSnapshotName(remoteBasename, hash2) {
  const prefix = (hash2 ?? "").slice(0, 8);
  const fallback = prefix.length > 0 ? `file-${prefix}` : "file";
  const raw = String(remoteBasename ?? "");
  const base = raw.split(/[/\\]/u).pop() ?? "";
  if (base.length === 0 || base === "." || base === "..") return fallback;
  const trimmed = base.replace(/[. ]+$/u, "");
  if (trimmed.length === 0) return fallback;
  if (RESERVED.test(trimmed) || UNSAFE.test(trimmed)) {
    const cleaned = trimmed.replace(/[<>:"|?*\u0000-\u001f\u007f]/gu, "_").replace(/[. ]+$/u, "");
    if (cleaned.length === 0) return fallback;
    return prefixName(prefix, cleaned);
  }
  if (trimmed.length > MAX_NAME) return shorten(trimmed, prefix);
  return trimmed;
}
var RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
var UNSAFE = /[<>:"|?*\u0000-\u001f\u007f]/u;
var MAX_NAME = 120;
function prefixName(prefix, value) {
  return prefix.length === 0 ? `file-${value}` : `${prefix}-${value}`;
}
function shorten(value, prefix) {
  const ext = path2.extname(value).slice(0, 16);
  const stem = value.slice(0, Math.max(1, MAX_NAME - ext.length - 12));
  return prefixName(prefix, `${stem}${ext}`);
}
async function hashDirectories(root) {
  let names;
  try {
    names = await readdir3(root);
  } catch {
    return [];
  }
  const found = [];
  for (const name2 of names) {
    if (!HASH_DIR.test(name2)) continue;
    const full = path2.join(root, name2);
    try {
      const info = await lstat(full);
      if (!info.isDirectory()) continue;
      found.push({ path: full, at: info.mtimeMs });
    } catch {
    }
  }
  return found;
}
function createPresentCache(root, options) {
  const ttl = options?.ttlMs ?? SNAPSHOT_TTL_MS;
  const tempDir = path2.join(root, TEMP_DIR);
  return {
    root,
    async createTemp() {
      await mkdir2(tempDir, { recursive: true, mode: DIR_MODE });
      const temp = path2.join(tempDir, `${process.pid}-${randomBytes3(9).toString("hex")}.part`);
      const handle = await open2(temp, "wx", FILE_MODE);
      return { handle, temp };
    },
    targetFor(hash2, name2) {
      return path2.join(root, hash2, sanitizeSnapshotName(name2, hash2));
    },
    async publish(pending) {
      const existing = await existingBytes(pending.target);
      if (existing !== void 0) {
        if (existing === pending.bytes && await sameContent(pending.target, pending.temp)) {
          await rm3(pending.temp, { force: true });
          return { path: pending.target, hash: pending.hash, bytes: pending.bytes, reused: true };
        }
        await rm3(pending.temp, { force: true });
        throw new Error(
          `delivery snapshot ${pending.target} already holds different content (${existing} bytes), not the ${pending.bytes} just read; refusing to replace a file a card may open`
        );
      }
      await mkdir2(path2.dirname(pending.target), { recursive: true, mode: DIR_MODE });
      try {
        await rename(pending.temp, pending.target);
      } catch (error) {
        const raced = await existingBytes(pending.target);
        const identical = raced === pending.bytes && await sameContent(pending.target, pending.temp);
        await rm3(pending.temp, { force: true });
        if (identical) {
          return { path: pending.target, hash: pending.hash, bytes: pending.bytes, reused: true };
        }
        throw error;
      }
      return { path: pending.target, hash: pending.hash, bytes: pending.bytes, reused: false };
    },
    async discard(temp) {
      await rm3(temp, { force: true });
    },
    async prune(now = Date.now()) {
      let removed = 0;
      for (const scanRoot of options?.roots ?? [root]) {
        for (const entry of await hashDirectories(scanRoot)) {
          if (now - entry.at < ttl) continue;
          try {
            await rm3(entry.path, { recursive: true, force: true });
          } catch {
            continue;
          }
          removed += 1;
        }
        await dropStaleTemps(path2.join(scanRoot, TEMP_DIR), now, TEMP_TTL_MS);
      }
      await enforceBudget(options?.roots ?? [root], options?.budgetBytes ?? CACHE_BUDGET_BYTES);
      return { removed };
    }
  };
}
async function enforceBudget(roots, budget) {
  if (budget <= 0) return;
  const found = [];
  let total = 0;
  for (const root of roots) {
    for (const entry of await hashDirectories(root)) {
      const bytes = await directoryBytes(entry.path);
      total += bytes;
      found.push({ ...entry, bytes });
    }
  }
  if (total <= budget) return;
  found.sort((left, right) => left.at - right.at);
  for (const entry of found) {
    if (total <= budget) return;
    try {
      await rm3(entry.path, { recursive: true, force: true });
      total -= entry.bytes;
    } catch {
      const left = await directoryBytes(entry.path).catch(() => entry.bytes);
      total -= Math.max(0, entry.bytes - left);
      if (left > budget) return;
    }
  }
}
async function directoryBytes(dir) {
  let names;
  try {
    names = await readdir3(dir);
  } catch {
    return 0;
  }
  let total = 0;
  for (const name2 of names) {
    try {
      const info = await lstat(path2.join(dir, name2));
      if (info.isFile()) total += info.size;
    } catch {
    }
  }
  return total;
}
async function sameContent(left, right) {
  let a;
  let b;
  try {
    a = await open2(left, "r");
    b = await open2(right, "r");
    const size = 1024 * 1024;
    const leftBuf = Buffer.allocUnsafe(size);
    const rightBuf = Buffer.allocUnsafe(size);
    for (; ; ) {
      const [first, second] = await Promise.all([
        a.read(leftBuf, 0, size, null),
        b.read(rightBuf, 0, size, null)
      ]);
      if (first.bytesRead !== second.bytesRead) return false;
      if (first.bytesRead === 0) return true;
      if (!leftBuf.subarray(0, first.bytesRead).equals(rightBuf.subarray(0, second.bytesRead))) return false;
    }
  } catch {
    return false;
  } finally {
    await a?.close().catch(() => void 0);
    await b?.close().catch(() => void 0);
  }
}
async function existingBytes(target) {
  try {
    const info = await lstat(target);
    return info.isFile() ? info.size : void 0;
  } catch {
    return void 0;
  }
}
async function dropStaleTemps(tempDir, now, ttl) {
  let names;
  try {
    names = await readdir3(tempDir);
  } catch {
    return;
  }
  for (const name2 of names) {
    const full = path2.join(tempDir, name2);
    try {
      const info = await lstat(full);
      if (!info.isFile() || now - info.mtimeMs < ttl) continue;
      await rm3(full, { force: true });
    } catch {
    }
  }
}
async function openPresentCache(env = process.env) {
  const lexical = presentCacheRoot(env);
  try {
    await mkdir2(path2.join(lexical, TEMP_DIR), { recursive: true, mode: DIR_MODE });
    await chmod(lexical, DIR_MODE).catch(() => void 0);
    const root = await realpath(lexical);
    const roots = presentCacheRoots(env);
    return createPresentCache(root, { roots: roots.includes(lexical) ? roots : [...roots, lexical] });
  } catch {
    return void 0;
  }
}

// src/execute.ts
var require2 = createRequire3(import.meta.url);
var READ_CAP = 1024 * 1024;
async function remoteFacts(pool, host, secret) {
  const uname = await pool.exec(host, secret, hostFactsCommand(), 2e4);
  return parseHostFacts(uname.stdout);
}
async function probeHost(pool, host, secret, resolveBinary = (pkg, platform) => resolveRgBinary(pkg, platform)) {
  const uname = await pool.exec(host, secret, hostFactsCommand(), 2e4);
  const facts = parseHostFacts(uname.stdout);
  const { os: os2, arch } = facts;
  const tmp = await existingRemotePath(pool, host, secret, facts.tmp);
  const userTmp = await existingRemotePath(pool, host, secret, facts.userTmp);
  const home = facts.home;
  const roots = { workspaceRoot: "/", tmp, userTmp };
  let sandbox = { available: false, reason: "missing" };
  let sandboxTool = "none";
  if (os2 === "linux") {
    sandboxTool = "bwrap";
    const probe = await pool.exec(host, secret, shJoin(bwrapProbeArgv()), 2e4);
    sandbox = probeOutcome(probe.timedOut ? null : probe.code, probe.timedOut, probe.stderr);
  } else if (os2 === "darwin") {
    sandboxTool = "sandbox-exec";
    const probe = await pool.exec(host, secret, shJoin(seatbeltProbeArgv()), 2e4);
    sandbox = probeOutcome(probe.timedOut ? null : probe.code, probe.timedOut, probe.stderr);
  }
  const rgRemote = home.length > 0 ? `${home}/.dsh-permission-remote/rg` : "";
  const system = await pool.exec(host, secret, systemRipgrepCommand(), 1e4);
  let ripgrep = "missing";
  let ripgrepPath = "";
  const systemPath = systemRipgrepPath(system.stdout);
  if (!system.timedOut && system.code === 0 && systemPath.length > 0) {
    ripgrep = "system";
    ripgrepPath = systemPath;
  } else if (rgRemote.length > 0) {
    const pkg = ripgrepPackage(os2, arch);
    const local = pkg === null ? null : resolveBinary(pkg, rgPlatformOf(os2, arch) ?? void 0);
    if (local !== null) {
      try {
        await pool.sftpUpload(host, secret, local, rgRemote);
        const check = await pool.exec(host, secret, `${shJoin([rgRemote])} --version`, 15e3);
        if (!check.timedOut && check.code === 0) {
          ripgrep = "uploaded";
          ripgrepPath = rgRemote;
        } else {
          ripgrep = "upload-failed";
        }
      } catch {
        ripgrep = "upload-failed";
      }
    } else {
      try {
        const check = await pool.exec(host, secret, `${shJoin([rgRemote])} --version`, 15e3);
        if (!check.timedOut && check.code === 0) {
          ripgrep = "uploaded";
          ripgrepPath = rgRemote;
        }
      } catch {
      }
    }
  }
  let install = null;
  if (os2 === "linux") {
    const release = await pool.exec(host, secret, "cat /etc/os-release", 1e4);
    install = distroInstallFor(parseOsRelease(release.stdout));
  }
  const node = await probeNode(pool, host, secret);
  return { os: os2, sandbox, sandboxTool, ripgrep, ripgrepPath, roots, home, node, install };
}
async function probeNode(pool, host, secret) {
  const probed = await pool.exec(host, secret, nodeProbeCommand(), 1e4);
  if (probed.timedOut || probed.code !== 0) return { available: false, reason: "missing" };
  const parsed = parseNodeProbe(probed.stdout);
  if (parsed === null) return { available: false, reason: "missing" };
  if (parsed.major < PTC_MIN_NODE_MAJOR) return { available: false, reason: "old", version: parsed.version };
  return { available: true, path: parsed.path, version: parsed.version, major: parsed.major, minor: parsed.minor };
}
async function installBubblewrap(pool, host, secret, status) {
  if (status.install === null) {
    throw new Error("this remote has no supported package manager; use the manual command for your distro");
  }
  return pool.exec(host, secret, status.install.auto, 18e4);
}
function resolveRgBinary(pkg, platform, env = process.env) {
  try {
    return require2.resolve(`${pkg}/bin/rg`);
  } catch {
    if (platform === void 0) return null;
    for (const candidate of rgCachePaths(platform, env)) {
      if (existsSync2(candidate)) return candidate;
    }
    return null;
  }
}
function rgCachePaths(platform, env = process.env) {
  const home = resolveDshHome2(void 0, env);
  return [
    dshCachePath2({ dshHome: home }, "ripgrep", platform, "rg"),
    join6(home, "remote", "ripgrep", platform, "rg")
  ];
}
function rgCachePath(platform, env = process.env) {
  return rgCachePaths(platform, env)[0];
}
async function cacheRgBinary(platform, binary, env = process.env) {
  const target = rgCachePath(platform, env);
  await writeFileAtomic2(target, binary, { mode: 493, dirMode: 448 });
  return target;
}
async function effectiveMode(host, exec, args, toolName, subject, detail) {
  return host.resolveMode(exec, args.sandbox_permissions, args.justification, toolName, subject, detail);
}
var SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"];
function buildResolveMode(ctx) {
  return async (exec, requested, justification, toolName, subject, detail) => {
    const session = exec.agent?.session;
    const standing = ctx.sandboxPolicy.resolve(session === void 0 ? {} : { session }).mode;
    validateEscalationArgs(requested, justification);
    if (requested === void 0 || justification === void 0) return standing;
    if (!SANDBOX_MODES.includes(requested)) {
      throw new Error(`sandbox_permissions "${requested}" is not a sandbox mode`);
    }
    if (requested === standing) return standing;
    if (!(WIDER_MODES[standing] ?? []).includes(requested)) return standing;
    const approved = await approveEscalation({
      requestedMode: requested,
      justification,
      effectiveMode: standing,
      subject
    }, {
      approver: presentOpsDetail(ctx.get("approval"), detail),
      agent: exec.agent,
      callId: exec.callId ?? "",
      toolName,
      signal: exec.signal
    });
    return approved;
  };
}
function presentOpsDetail(approver, detail) {
  if (approver === void 0 || detail === void 0) return approver;
  const en = detail.en.trim();
  const zh = detail.zh.trim();
  if (en.length === 0 && zh.length === 0) return approver;
  return {
    request: (req) => approver.request({
      ...req,
      displayReason: {
        en: appendLine(req.displayReason?.en ?? req.reason, en),
        zh: appendLine(req.displayReason?.zh ?? req.displayReason?.en ?? req.reason, zh.length > 0 ? zh : en)
      }
    })
  };
}
function appendLine(base, line) {
  return line.length === 0 ? base : `${base}
${line}`;
}
function rootsFor(status, workspace, pool, host, secret) {
  return remoteRoots(status, workspace, pool, host, secret);
}
function sandboxWorkspaceRoot(route, exec) {
  const opened = workspaceBinding(exec.agent?.session?.header?.cwd);
  if (opened !== null && opened.hostId === route.hostId) return opened.remotePath;
  return route.remoteCwd;
}
function sandboxRoots(hostApi, route, exec, status, host, secret) {
  return rootsFor(status, sandboxWorkspaceRoot(route, exec), hostApi.pool, host, secret);
}
async function existingRemotePath(pool, host, secret, remotePath) {
  if (remotePath.trim().length === 0) return "";
  try {
    return await pool.sftpRealpath(host, secret, remotePath);
  } catch (error) {
    if (isSftpMissing(error)) return "";
    return posix8.normalize(remotePath);
  }
}
async function runBash(hostApi, route, args, exec) {
  const host = requireHost(hostApi, route.hostId);
  const secret = await hostApi.secretOf(host);
  const status = await hostApi.statusOf(host);
  const mode = await effectiveMode(hostApi, exec, args, "bash", "command");
  const command = String(args.command ?? "");
  const timeoutMs = typeof args.timeoutMs === "number" && args.timeoutMs > 0 ? args.timeoutMs : 6e4;
  const workdir = typeof args.workdir === "string" ? resolveRemotePath(args.workdir, route.remoteCwd, route.placeholderCwd) : route.remoteCwd;
  const cwd = toModelPath(workdir, route);
  if (args.run_in_background === true) {
    return startBackground(hostApi, host, secret, status, route, command, workdir, cwd, mode, exec);
  }
  if (mode !== "danger-full-access" && !status.sandbox.available) {
    throw new SandboxUnavailableError2(mode, "remote sandbox probe failed");
  }
  throwIfAborted(exec.signal);
  const roots = await sandboxRoots(hostApi, route, exec, status, host, secret);
  const argv = commandArgv(status, mode, roots, workdir, command, await bashEnvFile(hostApi, host, exec.signal));
  let result;
  try {
    result = await hostApi.pool.exec(host, secret, argv, timeoutMs, exec.signal);
  } finally {
    hostApi.forgetHostAttrs?.(route.hostId);
  }
  const denied = mode !== "danger-full-access" && sandboxDenied(result.code, result.stderr);
  return {
    kind: "foreground",
    cwd,
    exitCode: result.timedOut ? null : result.code,
    signal: result.signal,
    timedOut: result.timedOut,
    aborted: exec.signal?.aborted === true,
    timeoutMs,
    stdout: { text: capturedText(result.stdout, result.stdoutTruncated), truncated: result.stdoutTruncated },
    stderr: { text: capturedText(result.stderr, result.stderrTruncated), truncated: result.stderrTruncated },
    ...mode === "danger-full-access" && !status.sandbox.available ? { sandbox: { mode, denied: false, enforcement: "partial" } } : { sandbox: { mode, denied, enforcement: status.sandbox.available ? "full" : "partial" } }
  };
}
async function bashEnvFile(hostApi, host, signal) {
  if (host.loginEnv !== true || hostApi.loginEnvFileOf === void 0) return "";
  return hostApi.loginEnvFileOf(host, signal);
}
function commandArgv(status, mode, roots, workdir, command, envFile) {
  const body = envFile.length > 0 ? loginEnvApply(envFile, command, workdir) : command;
  const inner = ["bash", "-c", body];
  if (mode === "danger-full-access" || !status.sandbox.available) {
    return `cd ${shJoin([workdir])} && ${shJoin(inner)}`;
  }
  if (status.sandboxTool === "bwrap") {
    const profile = bwrapProfileArgs(mode, roots.workspaceRoot) ?? [];
    return shJoin(["bwrap", ...profile, "--chdir", workdir, "--", ...inner]);
  }
  const writable = mode === "workspace-write" ? fileWritableRoots(mode, roots) : [];
  return seatbeltBashCommand(mode, writable, workdir, body);
}
function finishBackground(result, note, append) {
  if (note.length > 0) append(note);
  return {
    status: result.timedOut || result.signal === "KILL" ? "killed" : "completed",
    detail: result.timedOut ? "timed out" : result.signal === "KILL" ? "cancelled" : `exit code: ${result.code ?? "null"}`
  };
}
async function startBackground(hostApi, host, secret, status, route, command, workdir, cwd, mode, exec) {
  const jobs = hostApi.jobs;
  if (jobs === void 0 || typeof jobs.start !== "function") {
    throw new Error("background jobs unavailable: load the jobs service");
  }
  if (mode !== "danger-full-access" && !status.sandbox.available) {
    throw new SandboxUnavailableError2(mode, "remote sandbox probe failed");
  }
  const roots = await sandboxRoots(hostApi, route, exec, status, host, secret);
  const argv = commandArgv(status, mode, roots, workdir, command, await bashEnvFile(hostApi, host, exec.signal));
  const reaped = status.sandbox.available && status.sandboxTool === "bwrap" && mode !== "danger-full-access";
  const note = reaped ? "" : "\n[dsh-permission-remote] stopping this job closes its SSH channel; descendant processes may survive when no sandbox runner is wrapping the command";
  const id = jobs.start({
    kind: "bash",
    label: command,
    owner: exec.agent?.session?.id,
    toolCall: exec.callId === void 0 ? void 0 : {
      callId: exec.callId,
      rootCallId: exec.rootCallId ?? exec.callId
    },
    run: (job) => {
      let opened;
      let cancelled = false;
      const done = hostApi.pool.open(host, secret, argv, 0, exec.signal, void 0, (chunk) => {
        job.append(chunk.text, { channel: chunk.stream });
      }).then((commandHandle) => {
        opened = commandHandle;
        if (cancelled || exec.signal?.aborted === true) commandHandle.close();
        return commandHandle.done;
      }).then((result) => finishBackground(result, note, (text2) => job.append(text2))).catch((error) => ({
        status: "failed",
        detail: error instanceof Error ? error.message : String(error)
      })).then((outcome) => {
        hostApi.forgetHostAttrs?.(route.hostId);
        return outcome;
      });
      return {
        cancel: () => {
          cancelled = true;
          opened?.close();
        },
        done
      };
    }
  });
  return { kind: "background", jobId: id, cwd };
}
var stagedPlaceholders = /* @__PURE__ */ new Set();
var stagedEpoch = 0;
async function removeStagedCopies(paths) {
  await Promise.all(paths.map(async (target) => {
    try {
      await rm4(target, { force: true });
    } catch {
    }
  }));
}
async function clearStagedUnder(localPath) {
  const prefix = localPath.endsWith("/") ? localPath : `${localPath}/`;
  const mine = [...stagedPlaceholders].filter((target) => target.startsWith(prefix));
  if (mine.length === 0) return 0;
  for (const target of mine) stagedPlaceholders.delete(target);
  await removeStagedCopies(mine);
  const dirs = /* @__PURE__ */ new Set();
  for (const target of mine) {
    let dir = dirname2(target);
    while (dir.startsWith(prefix) && dir !== localPath && !dirs.has(dir)) {
      dirs.add(dir);
      dir = dirname2(dir);
    }
  }
  for (const dir of [...dirs].sort((left, right) => right.length - left.length)) {
    await rmdir(dir).catch(() => void 0);
  }
  return mine.length;
}
async function clearStagedPresentFiles(only) {
  if (only !== void 0) {
    const paths = only.filter((target) => stagedPlaceholders.delete(target));
    await removeStagedCopies(paths);
    return;
  }
  stagedEpoch += 1;
  while (stagedPlaceholders.size > 0) {
    const paths = [...stagedPlaceholders];
    for (const target of paths) stagedPlaceholders.delete(target);
    await removeStagedCopies(paths);
  }
}
async function stagePresentFiles(hostApi, route, files, exec, options) {
  throwIfAborted(exec?.signal);
  const host = requireHost(hostApi, route.hostId);
  const secret = await hostApi.secretOf(host);
  const cache = options?.cache;
  const ceiling = presentCeiling(options?.maxBytes ?? 0);
  const pending = [];
  const staged = /* @__PURE__ */ new Map();
  const mounted = options?.mounted === true;
  const seen = /* @__PURE__ */ new Set();
  const fallback = [];
  const ticket = stagedEpoch;
  const created = [];
  try {
    for (const file of files) {
      const requested = String(file.path ?? "").trim();
      if (requested.length === 0) throw new FsError2("Cannot present a file: the path is empty", "FS_NOT_FOUND");
      const remotePath = resolveRemotePath(requested, route.remoteCwd, route.placeholderCwd);
      if (seen.has(remotePath)) continue;
      seen.add(remotePath);
      const canReference = mounted && remotePathInside(route.remoteCwd, remotePath);
      if (canReference) {
        const info2 = await presentRemoteInfo(hostApi, host, secret, remotePath, requested, exec);
        if (info2.size > ceiling.limit) throw presentTooLarge(requested, info2.size, ceiling);
        staged.set(remotePath, {
          // A reference, not a copy: the path is the remote file as seen
          // through the mount, and there are no local bytes to hash.
          path: toModelPath(remotePath, route),
          bytes: info2.size,
          hash: void 0,
          reused: false,
          // Nothing was written: this path is the remote file through the
          // mount, so a rollback must never `rm` it.
          wroteCopy: false,
          remotePath
        });
        continue;
      }
      const info = await presentRemoteInfo(hostApi, host, secret, remotePath, requested, exec);
      if (info.size > ceiling.limit) throw presentTooLarge(requested, info.size, ceiling);
      if (cache === void 0) {
        const buffered = await readRemoteFile(hostApi, host, secret, remotePath, requested, ceiling, exec);
        fallback.push(buffered);
        continue;
      }
      const snapshot = await stageIntoCache(cache, hostApi, host, secret, remotePath, requested, info.size, ceiling, exec);
      pending.push(snapshot);
    }
    for (const item of fallback) {
      staged.set(item.remotePath, await writePlaceholder(route, item, ticket, exec));
    }
    for (const item of pending) {
      const ref = await cache.publish(item);
      if (!ref.reused) created.push(ref.path);
      staged.set(item.remotePath, {
        path: ref.path,
        bytes: ref.bytes,
        hash: ref.hash,
        reused: ref.reused,
        // A snapshot is this batch's own copy; a reused one belongs to an
        // earlier delivery and `reused` already keeps it.
        wroteCopy: true,
        remotePath: item.remotePath
      });
    }
  } catch (error) {
    await Promise.all(pending.map((item) => cache.discard(item.temp).catch(() => void 0)));
    await Promise.all(created.map(async (path5) => {
      await rm4(path5, { force: true }).catch(() => void 0);
    }));
    await Promise.all([...staged.values()].filter((entry) => entry.reused !== true && entry.wroteCopy).map(async (entry) => {
      await rm4(entry.path, { force: true }).catch(() => void 0);
    }));
    throw error;
  }
  return files.map((file) => {
    const remotePath = resolveRemotePath(String(file.path ?? "").trim(), route.remoteCwd, route.placeholderCwd);
    const entry = staged.get(remotePath);
    if (entry === void 0) throw new FsError2("Cannot present a file: the path is empty", "FS_NOT_FOUND");
    return entry;
  });
}
function presentCeiling(configured) {
  if (configured === TRANSFER_MAX_BYTES_DEFAULT) return { limit: HARD_MAX_BYTES, source: "default" };
  if (configured > 0 && configured <= HARD_MAX_BYTES) return { limit: configured, source: "setting" };
  if (configured <= 0) return { limit: HARD_MAX_BYTES, source: "no-limit" };
  return { limit: HARD_MAX_BYTES, source: "raised" };
}
function presentTooLarge(requested, size, ceiling) {
  const where = ceiling.source === "setting" ? `${ceiling.limit} byte delivery limit` : ceiling.source === "no-limit" ? `${ceiling.limit} byte snapshot limit (the transfer setting asks for no limit)` : ceiling.source === "default" ? `${ceiling.limit} byte snapshot limit` : `${ceiling.limit} byte snapshot limit (the transfer setting asks for more, which a delivery does not allow)`;
  return new FsError2(`Cannot present ${requested}: the remote file is ${size} bytes, over the ${where}`, "FS_TOO_LARGE");
}
async function presentRemoteInfo(hostApi, host, secret, remotePath, requested, exec) {
  let info;
  try {
    if (typeof hostApi.pool.sftpAttrs === "function") {
      const attrs = await withSignal(hostApi.pool.sftpAttrs(host, secret, remotePath, false), exec?.signal);
      if (attrs === void 0) throw new FsError2(`no file at the remote path ${remotePath}`, "FS_NOT_FOUND");
      info = { isDirectory: attrs.type === "directory", size: attrs.size, type: attrs.type };
    } else {
      info = await withSignal(hostApi.pool.sftpStat(host, secret, remotePath), exec?.signal);
    }
  } catch (error) {
    if (exec?.signal?.aborted === true) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (isSftpMissing(error)) throw new FsError2(`Cannot present ${requested}: no file at the remote path ${remotePath}`, "FS_NOT_FOUND");
    if (error instanceof FsError2) throw error;
    throw new Error(`Cannot present ${requested}: the remote host could not stat ${remotePath}: ${message}`);
  }
  if (info.isDirectory) {
    throw new FsError2(`Cannot present ${requested}: the remote path ${remotePath} is a directory, not a file`, "FS_NOT_REGULAR_FILE");
  }
  if (info.type !== void 0 && info.type !== "file") {
    throw new FsError2(`Cannot present ${requested}: the remote path ${remotePath} is not a regular file`, "FS_NOT_REGULAR_FILE");
  }
  return info;
}
async function stageIntoCache(cache, hostApi, host, secret, remotePath, requested, expected, ceiling, exec) {
  const limit = ceiling.limit;
  const { handle, temp } = await cache.createTemp();
  const hash2 = createHash7("sha256");
  let bytes = 0;
  try {
    const chunks = remoteChunks(hostApi, host, secret, remotePath, limit, exec?.signal);
    for await (const chunk of chunks) {
      throwIfAborted(exec?.signal);
      bytes += chunk.length;
      if (bytes > limit) throw presentTooLarge(requested, bytes, ceiling);
      hash2.update(chunk);
      await handle.write(chunk);
    }
  } catch (error) {
    await handle.close().catch(() => void 0);
    await cache.discard(temp);
    if (exec?.signal?.aborted === true) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/over the .*byte limit/i.test(message)) throw presentTooLarge(requested, bytes, ceiling);
    throw error;
  }
  await handle.close();
  if (bytes !== expected) {
    await cache.discard(temp);
    throw new Error(`Cannot present ${requested}: the remote file changed while it was being read (${expected} bytes reported, ${bytes} read)`);
  }
  const digest = hash2.digest("hex");
  return {
    temp,
    target: cache.targetFor(digest, posix8.basename(remotePath)),
    hash: digest,
    bytes,
    remotePath
  };
}
async function* remoteChunks(hostApi, host, secret, remotePath, limit, signal) {
  if (typeof hostApi.pool.sftpReadChunks === "function") {
    for await (const chunk of hostApi.pool.sftpReadChunks(host, secret, remotePath, signal)) yield chunk;
    return;
  }
  const data = await withSignal(hostApi.pool.sftpRead(host, secret, remotePath, limit, signal), signal);
  if (data.length > 0) yield data;
}
async function readRemoteFile(hostApi, host, secret, remotePath, requested, ceiling, exec) {
  const limit = ceiling.limit;
  try {
    const data = await withSignal(hostApi.pool.sftpRead(host, secret, remotePath, limit, exec?.signal), exec?.signal);
    return { remotePath, requested, data };
  } catch (error) {
    if (exec?.signal?.aborted === true) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/over the .*byte limit/i.test(message)) throw presentTooLarge(requested, limit, ceiling);
    throw error;
  }
}
async function writePlaceholder(route, item, ticket, exec) {
  const placeholder = toModelPath(item.remotePath, route);
  await withSignal(writeFileAtomic2(placeholder, item.data, { mode: 384, dirMode: 448 }), exec?.signal);
  if (ticket !== stagedEpoch) {
    await rm4(placeholder, { force: true });
    throw new Error(`Cannot present ${item.requested}: the plugin is unloading`);
  }
  stagedPlaceholders.add(placeholder);
  return {
    path: placeholder,
    bytes: item.data.length,
    hash: createHash7("sha256").update(item.data).digest("hex"),
    reused: false,
    // This batch wrote the placeholder copy, so it may remove it again.
    wroteCopy: true,
    remotePath: item.remotePath
  };
}
async function runWorkingDirectory(hostApi, route, args, exec, setDirectory, allow) {
  if (args.cd === void 0 || args.cd === "") return { cwd: route.placeholderCwd, remote: route.remoteCwd };
  const requested = resolveRemotePath(String(args.cd), route.remoteCwd, route.placeholderCwd);
  const host = requireHost(hostApi, route.hostId);
  const secret = await hostApi.secretOf(host);
  let remote;
  try {
    remote = await hostApi.pool.sftpRealpath(host, secret, requested);
  } catch {
    throw new Error(`directory does not exist on the remote host: ${requested}`);
  }
  const local = mapRemoteToLocal(route.hostId, remote);
  if (local === null) throw new Error("remote directory cannot be mapped to a workspace path");
  allow?.(remote, local);
  await mkdir3(local, { recursive: true });
  if (exec.agent === void 0) throw new Error("working_directory requires an agent Session");
  const cwd = await setDirectory(local);
  return { cwd, remote };
}
function throwIfAborted(signal) {
  if (signal?.aborted === true) throw abortError3();
}
function abortError3() {
  const error = new Error("tool call aborted");
  error.name = "AbortError";
  return error;
}
function withSignal(work, signal) {
  throwIfAborted(signal);
  if (signal === void 0) return work;
  return new Promise((resolve3, reject) => {
    const fail2 = () => reject(abortError3());
    signal.addEventListener("abort", fail2, { once: true });
    const detach = () => signal.removeEventListener("abort", fail2);
    work.then(resolve3, reject).then(detach, detach);
  });
}
function capturedText(text2, truncated) {
  if (!truncated) return text2;
  return `${text2}
[output truncated]`;
}
function requireHost(hostApi, hostId) {
  const host = hostApi.hostOf(hostId);
  if (host === void 0) throw new Error(`SSH host ${hostId} is not configured`);
  return host;
}

// src/ops.ts
import { randomBytes as randomBytes4 } from "node:crypto";
import { lstat as lstat2, open as open3, rename as rename2, rm as rm5, stat as stat2 } from "node:fs/promises";
import { dirname as dirnameLocal, isAbsolute as isAbsolute3, posix as posix9, win32 } from "node:path";
import { sandboxDenialMarker } from "@deepseek-ai/dsh-sandbox";
var READ_CAP2 = 1024 * 1024;
var TRANSFER_CONTROL_TIMEOUT_MS = 3e4;
var HOME_BEGIN = "__DSH_OPS_HOME_BEGIN__";
var HOME_END = "__DSH_OPS_HOME_END__";
var NO_TRANSFER_LIMITS = { maxBytes: 0, timeoutMs: 0 };
function resolveOpsHost(hosts, selector) {
  const query = selector.trim();
  if (query.length === 0) throw new Error("ssh host is required; call ssh_hosts for the configured hosts");
  const byId = hosts.find((item) => item.id === query);
  if (byId !== void 0) return byId;
  const byName = hosts.filter((item) => item.name.trim().length > 0 && item.name.trim().toLowerCase() === query.toLowerCase());
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw new Error(`SSH host name "${query}" is ambiguous; use one of: ${byName.map((item) => item.id).join(", ")}`);
  const byAddress = hosts.filter((item) => item.host === query);
  if (byAddress.length === 1) return byAddress[0];
  if (byAddress.length > 1) throw new Error(`SSH address "${query}" matches several hosts; use one of: ${byAddress.map((item) => item.id).join(", ")}`);
  throw new Error(`unknown SSH host "${query}"; call ssh_hosts for the configured hosts`);
}
function hostLabel2(host) {
  return host.name.trim().length > 0 ? `${host.name} (${host.host})` : host.host;
}
function hostSubject(host, action) {
  const name2 = host.name.trim().length > 0 ? `"${host.name}"` : "";
  return name2.length > 0 ? `${action} on SSH host ${name2}` : `${action} on SSH host ${host.host}`;
}
function opsHostView(host) {
  return {
    id: host.id,
    name: host.name,
    address: host.host,
    username: host.username,
    opsPolicy: host.opsPolicy,
    trusted: host.fingerprint.trim().length > 0
  };
}
function opsEscalationHint(subject) {
  return `[sandbox: escalation available \u2014 retry this exact ${subject} once with sandbox_permissions "danger-full-access" + justification; the approval prompt asks the user]`;
}
async function requireOps(hostApi, host, exec, args, toolName, subject, detail) {
  requireReadable(host);
  if (host.opsPolicy === "trust") return;
  const requested = args.sandbox_permissions;
  if (requested !== void 0 && requested !== "danger-full-access") {
    const standing = await hostApi.resolveMode(exec, void 0, void 0, toolName, subject);
    if (standing === "danger-full-access") return;
    throw new Error(`${sandboxDenialMarker(standing)}
${opsEscalationHint(subject)}`);
  }
  const mode = await hostApi.resolveMode(exec, requested, args.justification, toolName, subject, detail);
  if (mode === "danger-full-access") return;
  throw new Error(`${sandboxDenialMarker(mode)}
${opsEscalationHint(subject)}`);
}
function requireTrusted(host) {
  if (host.fingerprint.trim().length > 0) return;
  throw new Error(`SSH host ${hostLabel2(host)} is not trusted yet; open Settings \u2192 SSH hosts, test the connection, and trust its fingerprint first`);
}
function requireReadable(host) {
  if (host.opsPolicy === "deny") throw new Error(`remote ops are disabled for SSH host ${hostLabel2(host)}`);
  requireTrusted(host);
}
function clip(text2, max = 160) {
  const flat = text2.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}\u2026`;
}
async function runSshExec(hostApi, host, args, exec) {
  const command = String(args.command ?? "");
  if (command.trim().length === 0) throw new Error("command is required");
  const workdir = typeof args.workdir === "string" ? args.workdir.trim() : "";
  if (workdir.length > 0 && !posix9.isAbsolute(workdir)) throw new Error(`workdir must be an absolute remote path: ${workdir}`);
  const normalizedWorkdir = workdir.length > 0 ? posix9.normalize(workdir) : "";
  const where = normalizedWorkdir.length > 0 ? ` (workdir ${clip(normalizedWorkdir, 80)})` : "";
  await requireOps(
    hostApi,
    host,
    exec,
    args,
    "ssh_exec",
    hostSubject(host, "remote command"),
    {
      en: `command on ${hostLabel2(host)}: ${clip(command)}${where}`,
      zh: `\u5728 ${hostLabel2(host)} \u4E0A\u6267\u884C\uFF1A${clip(command)}${where}`
    }
  );
  const secret = await hostApi.secretOf(host);
  const timeoutMs = typeof args.timeoutMs === "number" && args.timeoutMs > 0 ? args.timeoutMs : 6e4;
  throwIfAborted(exec.signal);
  const inner = shJoin(["bash", "-lc", command]);
  const wrapped = normalizedWorkdir.length > 0 ? `cd ${shJoin([normalizedWorkdir])} && ${inner}` : inner;
  const result = await hostApi.pool.exec(host, secret, wrapped, timeoutMs, exec.signal);
  return {
    kind: "foreground",
    host: opsHostView(host),
    workdir: normalizedWorkdir.length > 0 ? normalizedWorkdir : null,
    exitCode: result.timedOut ? null : result.code,
    signal: result.signal,
    timedOut: result.timedOut,
    aborted: exec.signal?.aborted === true,
    timeoutMs,
    stdout: { text: capturedText(result.stdout, result.stdoutTruncated), truncated: result.stdoutTruncated },
    stderr: { text: capturedText(result.stderr, result.stderrTruncated), truncated: result.stderrTruncated }
  };
}
function renderOpsExec(value) {
  const host = value.host;
  const label = host === void 0 ? "remote host" : host.name || host.address;
  const stdout = value.stdout?.text ?? "";
  const stderr = value.stderr?.text ?? "";
  const status = value.timedOut === true ? "timed out" : `exit code: ${value.exitCode ?? "null"}`;
  const parts = [];
  if (stdout.length > 0) parts.push(stdout);
  if (stderr.length > 0) parts.push(`[stderr]
${stderr}`);
  const body = parts.join("\n");
  return body.length === 0 ? `[${label}: ${status}]` : `${body}
[${label}: ${status}]`;
}
async function runSshRead(hostApi, host, args, exec) {
  requireReadable(host);
  throwIfAborted(exec?.signal);
  const secret = await hostApi.secretOf(host);
  const remotePath = await resolveOpsPath(hostApi, host, secret, String(args.file_path ?? ""));
  const bytes = await withSignal(hostApi.pool.sftpRead(host, secret, remotePath, READ_CAP2, exec?.signal), exec?.signal);
  const text2 = bytes.toString("utf8");
  const all = text2.split(/\n/);
  const offset = typeof args.offset === "number" && args.offset > 0 ? Math.floor(args.offset) : 1;
  const limit = typeof args.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : 2e3;
  const slice = all.slice(offset - 1, offset - 1 + limit);
  return {
    host: opsHostView(host),
    path: remotePath,
    offset,
    lines: slice.map((line, index) => ({ number: offset + index, text: line })),
    totalLines: all.length
  };
}
function renderOpsRead(value) {
  const lines = Array.isArray(value.lines) ? value.lines : [];
  const total = typeof value.totalLines === "number" ? value.totalLines : lines.length;
  const body = lines.map((line) => `${line.number}|${line.text}`).join("\n");
  const first = lines[0]?.number;
  const last = lines[lines.length - 1]?.number;
  const span = first === void 0 || last === void 0 ? "none" : `${first}-${last}`;
  const more = last !== void 0 && last < total;
  const page = `lines ${span} of ${total}${more ? "; more lines follow" : ""}`;
  return body.length === 0 ? page : `${body}
${page}`;
}
async function runSshWorkspace(hostApi, host, args, exec) {
  throwIfAborted(exec?.signal);
  const requested = String(args.directory ?? "").trim();
  if (requested.length === 0) throw new Error("directory is required");
  if (!posix9.isAbsolute(requested) && requested !== "~" && !requested.startsWith("~/")) {
    throw new Error(`directory must be an absolute remote path or start with "~/": ${requested}`);
  }
  if (posix9.isAbsolute(requested)) refuseFilesystemRoot(requested, host);
  const create = hostApi.createWorkspace;
  if (create === void 0) throw new Error("this build cannot register a workspace for an SSH host");
  requireReadable(host);
  throwIfAborted(exec?.signal);
  const secret = await hostApi.secretOf(host);
  const remotePath = await resolveOpsPath(hostApi, host, secret, requested, "directory");
  refuseFilesystemRoot(remotePath, host);
  let resolved = remotePath;
  try {
    resolved = await withSignal(hostApi.pool.sftpRealpath(host, secret, remotePath), exec?.signal);
  } catch (error) {
    if (!isSftpMissing(error)) throw error;
  }
  const display = remotePathForDisplay(resolved, "directory");
  const displayZh = remotePathForDisplay(resolved, "directory", void 0, "\u8FDC\u7AEF $HOME");
  await requireOps(
    hostApi,
    host,
    exec ?? {},
    args,
    "ssh_workspace",
    hostSubject(host, "remote workspace registration"),
    {
      en: `register workspace ${clip(display)} on ${hostLabel2(host)}. This adds a sidebar workspace the user can open onto that machine. This session does not enter it`,
      zh: `\u5728 ${hostLabel2(host)} \u4E0A\u6CE8\u518C\u5DE5\u4F5C\u533A ${clip(displayZh)}\u3002\u4FA7\u680F\u4F1A\u591A\u51FA\u4E00\u4E2A\u53EF\u6253\u5F00\u7684\u8FDC\u7AEF\u5DE5\u4F5C\u533A\uFF0C\u6253\u5F00\u540E\u7684\u4F1A\u8BDD\u5728\u90A3\u53F0\u673A\u5668\u4E0A\u3002\u8FD9\u4E2A\u4F1A\u8BDD\u4E0D\u4F1A\u8FDB\u5165`
    }
  );
  throwIfAborted(exec?.signal);
  const title = typeof args.title === "string" ? args.title : void 0;
  const created = await create(host, remotePath, title, exec?.signal);
  return {
    host: opsHostView(host),
    remotePath: created.remotePath,
    title: created.title,
    // The registry reuses an existing row and keeps its title, so a caller that
    // passed one cannot assume it was applied.
    created: created.created
  };
}
function renderSshWorkspace(value) {
  const host = value.host;
  const label = host === void 0 ? "remote host" : host.name || host.address;
  const title = String(value.title ?? "");
  const path5 = String(value.remotePath ?? "");
  if (value.created === false) {
    return `workspace already registered: "${title}" for ${path5} on ${label}; nothing changed, and the existing title was kept`;
  }
  return `workspace added: "${title}" for ${path5} on ${label}. This session stays here. Open the workspace from the list to start a session on that machine`;
}
async function runSshWrite(hostApi, host, args, exec) {
  const requestedRaw = String(args.file_path ?? "").trim();
  if (requestedRaw.length === 0) throw new Error("file_path is required");
  const content = String(args.content ?? "");
  requireReadable(host);
  throwIfAborted(exec.signal);
  const secret = await hostApi.secretOf(host);
  const requested = await resolveOpsPath(hostApi, host, secret, requestedRaw);
  const target = await withSignal(resolveCreatedPath(hostApi.pool, host, secret, requested), exec.signal);
  const display = remotePathForDisplay(target, "file_path");
  const displayZh = remotePathForDisplay(target, "file_path", void 0, "\u8FDC\u7AEF $HOME");
  await requireOps(
    hostApi,
    host,
    exec,
    args,
    "ssh_write",
    hostSubject(host, "remote file write"),
    {
      en: `write ${clip(display)} on ${hostLabel2(host)}`,
      zh: `\u5728 ${hostLabel2(host)} \u4E0A\u5199\u5165 ${clip(displayZh)}`
    }
  );
  throwIfAborted(exec.signal);
  let before = null;
  let mode;
  try {
    const info = await withSignal(hostApi.pool.sftpStat(host, secret, target), exec.signal);
    if (info.isDirectory) throw new Error(`remote path is a directory: ${target}`);
    mode = info.mode;
    before = (await withSignal(hostApi.pool.sftpRead(host, secret, target, READ_CAP2, exec.signal), exec.signal)).toString("utf8");
  } catch (error) {
    if (exec.signal?.aborted === true || error instanceof Error && error.name === "AbortError") throw error;
    if (!isRemoteMissing(error)) throw error;
    before = null;
    mode = void 0;
  }
  const directory = posix9.dirname(target);
  const tmp = posix9.join(directory, `.dsh-permission-remote-${randomBytes4(8).toString("hex")}`);
  const result = await hostApi.pool.exec(host, secret, atomicWriteScript(directory, tmp, target, mode), 2e4, exec.signal, content);
  if (result.code !== 0) throw new Error(result.stderr || "remote write failed");
  return {
    host: opsHostView(host),
    path: target,
    operation: before === null ? "create" : "update",
    before,
    after: content
  };
}
function isRemoteMissing(error) {
  return isSftpMissing(error);
}
function refuseFilesystemRoot(remotePath, host) {
  if (normalizeRemoteDirectory(remotePath) !== "/") return;
  throw new Error(`refusing to register "/": a workspace rooted at the remote filesystem root covers every path on ${hostLabel2(host)}`);
}
function remotePathForDisplay(requested, field, base, homeLabel = "remote $HOME") {
  const path5 = requested.trim();
  if (path5.length === 0) throw new Error(`${field} is required`);
  if (posix9.isAbsolute(path5)) return posix9.normalize(path5);
  if (path5 === "~" || path5.startsWith("~/")) {
    const rest = path5 === "~" ? "" : path5.slice(2);
    if (rest.split("/").includes("..")) {
      throw new Error(`${field} must not contain '..' after "~/" (the remote home is not known before approval): ${requested}`);
    }
    return `${path5} (${homeLabel})`;
  }
  if (base === void 0) {
    throw new Error(`${field} must be an absolute remote path or start with "~/": ${requested}`);
  }
  return posix9.normalize(posix9.join(base, path5));
}
async function resolveOpsPath(hostApi, host, secret, requested, field = "file_path") {
  const path5 = requested.trim();
  if (path5.length === 0) throw new Error(`${field} is required`);
  if (posix9.isAbsolute(path5)) return posix9.normalize(path5);
  if (path5 === "~") return remoteHome(hostApi, host, secret);
  if (path5.startsWith("~/")) {
    const home = await remoteHome(hostApi, host, secret);
    return posix9.normalize(posix9.join(home, path5.slice(2)));
  }
  throw new Error(`${field} must be an absolute remote path or start with "~/": ${requested}`);
}
var homes = /* @__PURE__ */ new Map();
function forgetOpsHost(hostId) {
  homes.delete(hostId);
}
async function remoteHome(hostApi, host, secret) {
  const cached = homes.get(host.id);
  if (cached !== void 0) return cached;
  const pending = (async () => {
    const command = `printf '%s\\n' ${shJoin([HOME_BEGIN])} "$HOME" ${shJoin([HOME_END])}`;
    const result = await hostApi.pool.exec(host, secret, command, 1e4);
    const home = result.code === 0 ? parseRemoteHome(result.stdout) : void 0;
    if (home === void 0) throw new Error('cannot resolve "~": the remote home directory is unknown');
    return home;
  })();
  homes.set(host.id, pending);
  pending.catch(() => {
    if (homes.get(host.id) === pending) homes.delete(host.id);
  });
  return pending;
}
function parseRemoteHome(stdout) {
  const lines = stdout.split(/\r?\n/);
  for (let index = 0; index < lines.length - 2; index += 1) {
    if (lines[index] !== HOME_BEGIN || lines[index + 2] !== HOME_END) continue;
    const home = lines[index + 1] ?? "";
    if (posix9.isAbsolute(home)) return home;
  }
  return void 0;
}
function transferDeadline(exec, limits) {
  if (limits.timeoutMs <= 0) return exec.signal;
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  return exec.signal === void 0 ? timeout : AbortSignal.any([exec.signal, timeout]);
}
function transferAbortError(cancelSignal, limits, error) {
  if (limits.timeoutMs <= 0) return error;
  if (!(error instanceof Error) || error.name !== "AbortError") return error;
  if (cancelSignal?.aborted === true) return error;
  const timedOut = new Error(`transfer timed out after ${limits.timeoutMs} ms (the deadline is the "Transfer timeout" setting; 0 means unlimited)`);
  timedOut.name = "TimeoutError";
  return timedOut;
}
function requireLocalPath(value, field = "local_path") {
  const requested = String(value ?? "").trim();
  if (requested.length === 0) throw new Error(`${field} is required`);
  if (!isAbsolute3(requested)) {
    throw new Error(`${field} must be an absolute path on the machine running DSH: ${requested}`);
  }
  return requested;
}
function refusePlaceholderSource(localPath, toolName) {
  if (!isRemotePlaceholderPath(localPath)) return;
  const route = routeByCwd(localPath);
  const where = route.kind === "remote" ? ` (host ${route.hostId}, remote directory ${route.remoteCwd})` : "";
  const advice = toolName === "ssh_upload" ? "to move a file from one SSH host to another, use ssh_copy; otherwise pass an absolute path to a real file on the machine running DSH" : "choose an absolute path on the machine running DSH; to move a file to another SSH host, use ssh_copy";
  throw new Error(`local_path is a remote workspace placeholder path on this computer, which holds no remote bytes${where}: ${localPath}. ${advice}`);
}
async function assertLocalSource(path5) {
  let info;
  try {
    info = await lstat2(path5);
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error(`no such local file: ${path5}`);
    throw new Error(`cannot read local file ${path5}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (info.isSymbolicLink()) throw new Error(`refusing to transfer a symbolic link: ${path5}`);
  if (info.isDirectory()) throw new Error(`local path is a directory: ${path5}`);
  if (!info.isFile()) throw new Error(`local path is not a regular file: ${path5}`);
  return info.size;
}
async function remoteTargetOf(hostApi, host, secret, remotePath, follow, signal) {
  try {
    return await withSignal(hostApi.pool.sftpAttrs(host, secret, remotePath, follow, signal), signal);
  } catch (error) {
    if (signal?.aborted === true) throw error;
    if (isSftpMissing(error)) return void 0;
    throw error;
  }
}
async function withTransferDeadline(work, deadline, cancelSignal, limits) {
  if (deadline === void 0) {
    try {
      return await work;
    } catch (error) {
      throw transferAbortError(cancelSignal, limits, error);
    }
  }
  let onAbort;
  const aborted = new Promise((_resolve, reject) => {
    onAbort = () => reject(abortError3());
    if (deadline.aborted) onAbort();
    else deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } catch (error) {
    throw transferAbortError(cancelSignal, limits, error);
  } finally {
    if (onAbort !== void 0) deadline.removeEventListener("abort", onAbort);
    work.catch(() => void 0);
  }
}
function notePossibleLeak(error, leases, tmp) {
  if (!leases.some((lease) => lease?.settled?.() === false)) return error;
  if (!(error instanceof Error)) return error;
  try {
    error.message = `${error.message}; the SFTP channel did not confirm its close, so a temporary file may remain: ${tmp}`;
  } catch {
  }
  return error;
}
function transferCommandTimeout(limits) {
  return limits.timeoutMs > 0 ? limits.timeoutMs : TRANSFER_CONTROL_TIMEOUT_MS;
}
function cleanupBudget() {
  const deadline = Date.now() + CLEANUP_SETTLE_TIMEOUT_MS;
  return () => Math.max(250, deadline - Date.now());
}
async function approveOverCeiling(hostApi, exec, toolName, subject, detail, size, limits) {
  if (limits.maxBytes <= 0 || size <= limits.maxBytes) return limits;
  const request = hostApi.requestTransferApproval;
  const describe2 = {
    en: `${detail.en} \u2014 ${size} bytes, over the ${limits.maxBytes} byte transfer ceiling; allow this one transfer`,
    zh: `${detail.zh} \u2014 \u6587\u4EF6 ${size} \u5B57\u8282\uFF0C\u8D85\u8FC7 ${limits.maxBytes} \u5B57\u8282\u5355\u6B21\u4F20\u8F93\u4E0A\u9650\uFF1B\u4EC5\u672C\u6B21\u653E\u884C`
  };
  const outcome = request === void 0 ? "unavailable" : await request(exec, toolName, subject, describe2);
  if (outcome === "cancelled") throw abortError3();
  if (outcome !== "allowed-once") {
    const reason = outcome === "rejected" ? "the user rejected the one-time large-transfer approval" : "no approval channel is available for the one-time large-transfer approval";
    throw new Error(
      `${toolName}: ${size} bytes is over the ${limits.maxBytes} byte transfer ceiling; ${reason} (the one-time approval was not granted). Ask the user to approve the transfer, or raise "Transfer ceiling" in Settings \u2192 SSH hosts (0 means no ceiling).`
    );
  }
  return { ...limits, maxBytes: 0 };
}
function requireCopySlots(pool, hosts) {
  const needed = new Set(hosts.filter((item) => !pool.hasSession(item.id)).map((item) => item.id)).size;
  if (needed === 0) return;
  const free = pool.freeSlots();
  if (free < needed) {
    throw new Error(`ssh_copy needs ${needed} free SSH connection slot${needed === 1 ? "" : "s"} for host${needed === 1 ? "" : "s"} that are not connected yet, but only ${free} ${free === 1 ? "is" : "are"} free (maxConnections=${pool.maxConnections}); close a sidebar terminal or raise the connection limit`);
  }
}
function throwIfTransferAborted(signal, cancelSignal, limits) {
  if (signal?.aborted !== true) return;
  throw transferAbortError(cancelSignal, limits, abortError3());
}
async function runSshUpload(hostApi, host, args, exec, limits = NO_TRANSFER_LIMITS) {
  const localPath = requireLocalPath(args.local_path);
  const remoteRequest = String(args.remote_path ?? "").trim();
  if (remoteRequest.length === 0) throw new Error("remote_path is required");
  refusePlaceholderSource(localPath, "ssh_upload");
  const display = remotePathForDisplay(remoteRequest, "remote_path");
  const displayZh = remotePathForDisplay(remoteRequest, "remote_path", void 0, "\u8FDC\u7AEF $HOME");
  const approvalDetail = {
    en: `upload ${clip(localPath, 120)} to ${clip(display, 120)} on ${hostLabel2(host)}`,
    zh: `\u628A ${clip(localPath, 120)} \u4E0A\u4F20\u5230 ${hostLabel2(host)} \u7684 ${clip(displayZh, 120)}`
  };
  await requireOps(
    hostApi,
    host,
    exec,
    args,
    "ssh_upload",
    hostSubject(host, "remote file upload"),
    approvalDetail
  );
  throwIfAborted(exec.signal);
  const sourceSize = await assertLocalSource(localPath);
  limits = await approveOverCeiling(hostApi, exec, "ssh_upload", hostSubject(host, "remote file upload"), approvalDetail, sourceSize, limits);
  const signal = transferDeadline(exec, limits);
  const secret = await withTransferDeadline(hostApi.secretOf(host), signal, exec.signal, limits);
  throwIfTransferAborted(signal, exec.signal, limits);
  const remotePath = await withTransferDeadline(
    resolveOpsPath(hostApi, host, secret, remoteRequest, "remote_path"),
    signal,
    exec.signal,
    limits
  );
  if (posix9.normalize(remotePath) === "/") throw new Error("remote_path must name a file, not the filesystem root");
  const existing = await withTransferDeadline(
    remoteTargetOf(hostApi, host, secret, remotePath, false, signal),
    signal,
    exec.signal,
    limits
  );
  if (existing !== void 0 && existing.type !== "file") {
    throw new Error(`remote path is not a regular file (${existing.type}): ${remotePath}`);
  }
  const directory = posix9.dirname(remotePath);
  const tmp = posix9.join(directory, `.dsh-permission-remote-${randomBytes4(8).toString("hex")}`);
  const mkdir8 = await withTransferDeadline(
    hostApi.pool.exec(host, secret, `mkdir -p ${shJoin([directory])}`, transferCommandTimeout(limits), signal),
    signal,
    exec.signal,
    limits
  );
  if (mkdir8.code !== 0) throw new Error(mkdir8.stderr || "remote upload failed");
  const lease = await withTransferDeadline(
    hostApi.pool.openSftpLease(host, secret, signal),
    signal,
    exec.signal,
    limits
  );
  let bytes = 0;
  const sending = hostApi.pool.sftpSendLocalOn(lease, localPath, tmp, { maxBytes: limits.maxBytes, signal });
  try {
    bytes = await withTransferDeadline(sending, signal, exec.signal, limits);
    await withTransferDeadline(lease.close(), signal, exec.signal, limits);
    const bits = existing?.mode === void 0 ? "" : ` && chmod ${(existing.mode & 4095).toString(8)} ${shJoin([remotePath])}`;
    const moved = await withTransferDeadline(
      hostApi.pool.exec(host, secret, `mv -f ${shJoin([tmp, remotePath])}${bits}`, transferCommandTimeout(limits), signal),
      signal,
      exec.signal,
      limits
    );
    if (moved.code !== 0) throw new Error(moved.stderr || "remote upload failed");
  } catch (error) {
    const remaining = cleanupBudget();
    await settleWithin(lease.close(), remaining());
    if (lease.settled?.() !== false) {
      await settleWithin(hostApi.pool.exec(host, secret, `rm -f ${shJoin([tmp])}`, 15e3), remaining());
    }
    throw notePossibleLeak(error, [lease], tmp);
  } finally {
    void lease.close();
  }
  return {
    host: opsHostView(host),
    localPath,
    remotePath,
    bytes,
    operation: existing === void 0 ? "create" : "update",
    maxBytes: limits.maxBytes,
    timeoutMs: limits.timeoutMs
  };
}
function renderOpsUpload(value) {
  const host = value.host;
  const label = host === void 0 ? "remote host" : host.name || host.address;
  const bytes = typeof value.bytes === "number" ? value.bytes : 0;
  const action = value.operation === "update" ? "updated" : "created";
  const limits = transferLimitText(value);
  return `uploaded ${String(value.localPath ?? "")} \u2192 ${String(value.remotePath ?? "")} on ${label} (${bytes} bytes, ${action}${limits})`;
}
async function runSshDownload(hostApi, host, args, exec, limits = NO_TRANSFER_LIMITS) {
  const localPath = requireLocalPath(args.local_path);
  const remoteRequest = String(args.remote_path ?? "").trim();
  if (remoteRequest.length === 0) throw new Error("remote_path is required");
  refusePlaceholderSource(localPath, "ssh_download");
  const display = remotePathForDisplay(remoteRequest, "remote_path");
  const displayZh = remotePathForDisplay(remoteRequest, "remote_path", void 0, "\u8FDC\u7AEF $HOME");
  const approvalDetail = {
    en: `download ${clip(display, 120)} from ${hostLabel2(host)} to ${clip(localPath, 120)}`,
    zh: `\u628A ${hostLabel2(host)} \u7684 ${clip(displayZh, 120)} \u4E0B\u8F7D\u5230 ${clip(localPath, 120)}`
  };
  await requireOps(
    hostApi,
    host,
    exec,
    args,
    "ssh_download",
    hostSubject(host, "remote file download"),
    approvalDetail
  );
  throwIfAborted(exec.signal);
  const preflightSignal = transferDeadline(exec, limits);
  const secret = await withTransferDeadline(hostApi.secretOf(host), preflightSignal, exec.signal, limits);
  const remotePath = await withTransferDeadline(
    resolveOpsPath(hostApi, host, secret, remoteRequest, "remote_path"),
    preflightSignal,
    exec.signal,
    limits
  );
  if (posix9.normalize(remotePath) === "/") throw new Error("remote_path must name a file, not the filesystem root");
  await assertLocalTarget(localPath);
  const info = await withTransferDeadline(
    remoteTargetOf(hostApi, host, secret, remotePath, false, preflightSignal),
    preflightSignal,
    exec.signal,
    limits
  );
  if (info === void 0) throw new Error(`no file at remote path: ${remotePath}`);
  if (info.type !== "file") {
    throw new Error(`remote path is not a regular file (${info.type}): ${remotePath}`);
  }
  limits = await approveOverCeiling(hostApi, exec, "ssh_download", hostSubject(host, "remote file download"), approvalDetail, info.size, limits);
  const signal = transferDeadline(exec, limits);
  throwIfTransferAborted(signal, exec.signal, limits);
  const temporary = `${localPath}.tmp-${process.pid}-${randomBytes4(6).toString("hex")}`;
  const handle = await openExclusiveTemp(temporary);
  let bytes = 0;
  let lease;
  try {
    lease = await withTransferDeadline(
      hostApi.pool.openSftpLease(host, secret, signal),
      signal,
      exec.signal,
      limits
    );
    const reader = lease;
    await withTransferDeadline((async () => {
      try {
        for await (const chunk of hostApi.pool.sftpReadChunksOn(reader, remotePath, signal)) {
          throwIfTransferAborted(signal, exec.signal, limits);
          bytes += chunk.length;
          if (limits.maxBytes > 0 && bytes > limits.maxBytes) {
            throw new Error(`remote file is over the ${limits.maxBytes} byte transfer ceiling`);
          }
          await handle.write(chunk);
        }
      } catch (error) {
        if (signal?.aborted === true) throw abortError3();
        throw error;
      }
    })(), signal, exec.signal, limits);
  } catch (error) {
    const remaining = cleanupBudget();
    if (lease !== void 0) await settleWithin(lease.close(), remaining());
    await handle.close().catch(() => void 0);
    await rm5(temporary, { force: true }).catch(() => void 0);
    throw error;
  } finally {
    void lease?.close();
  }
  await handle.close();
  try {
    await renameReplacing(temporary, localPath);
  } catch (error) {
    await rm5(temporary, { force: true }).catch(() => void 0);
    throw error;
  }
  return {
    host: opsHostView(host),
    remotePath,
    localPath,
    bytes,
    maxBytes: limits.maxBytes,
    timeoutMs: limits.timeoutMs
  };
}
var WINDOWS_RENAME_ERRORS = /* @__PURE__ */ new Set(["EACCES", "EBUSY", "EPERM"]);
function openExclusiveTemp(path5) {
  return open3(path5, "wx", 384);
}
async function renameReplacing(from, to) {
  let delay2 = 20;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename2(from, to);
      return;
    } catch (error) {
      const code = error.code;
      const transient = process.platform === "win32" && code !== void 0 && WINDOWS_RENAME_ERRORS.has(code);
      if (!transient || attempt >= 8) throw error;
      await new Promise((resolve3) => setTimeout(resolve3, delay2));
      delay2 = Math.min(delay2 * 2, 200);
    }
  }
}
async function assertLocalTarget(localPath) {
  const parent = dirnameLocal(localPath);
  if (parent.length > 0 && parent !== localPath) {
    const parentInfo = await stat2(parent).catch(() => void 0);
    if (parentInfo === void 0) throw new Error(`local parent directory does not exist: ${parent}`);
    if (!parentInfo.isDirectory()) throw new Error(`local parent is not a directory: ${parent}`);
  }
  const existing = await lstat2(localPath).catch(() => void 0);
  if (existing === void 0) return;
  if (existing.isDirectory()) throw new Error(`local path is a directory: ${localPath}`);
  if (existing.isSymbolicLink()) throw new Error(`refusing to write through a symbolic link: ${localPath}`);
}
function renderOpsDownload(value) {
  const host = value.host;
  const label = host === void 0 ? "remote host" : host.name || host.address;
  const bytes = typeof value.bytes === "number" ? value.bytes : 0;
  const limits = transferLimitText(value);
  return `downloaded ${String(value.remotePath ?? "")} from ${label} \u2192 ${String(value.localPath ?? "")} (${bytes} bytes${limits})`;
}
async function resolveCopyPath(hostApi, host, secret, requested, base, field) {
  const path5 = requested.trim();
  if (path5.length === 0) throw new Error(`${field} is required`);
  if (posix9.isAbsolute(path5)) return posix9.normalize(path5);
  if (win32.isAbsolute(path5)) {
    throw new Error(`${field} must be an absolute remote path or start with "~/": ${requested} (Windows local paths are not remote paths; use ssh_upload for local files)`);
  }
  if (path5 === "~" || path5.startsWith("~/")) return resolveOpsPath(hostApi, host, secret, path5, field);
  if (base === void 0) {
    throw new Error(`${field} is relative and there is no remote directory to resolve it against; pass an absolute remote path or start it with "~/"`);
  }
  return posix9.normalize(posix9.join(base, path5));
}
function resolveCopySource(resolveHost, args, currentCwd) {
  const request = String(args.source_path ?? "").trim();
  if (request.length === 0) throw new Error("source_path is required");
  const explicit = typeof args.source_host === "string" ? args.source_host.trim() : "";
  if (isRemotePlaceholderPath(request)) {
    const route2 = routeByCwd(request);
    if (route2.kind !== "remote") throw new Error(`source_path is not a usable placeholder path: ${request}`);
    if (explicit.length > 0) {
      const named = resolveHost(explicit);
      if (named.id !== route2.hostId) {
        throw new Error(`source_host ${named.id} does not match the placeholder path, which belongs to ${route2.hostId}; drop source_host or correct it`);
      }
      return { hostId: named.id, request: route2.remoteCwd, base: void 0 };
    }
    return { hostId: route2.hostId, request: route2.remoteCwd, base: void 0 };
  }
  if (explicit.length > 0) {
    const named = resolveHost(explicit);
    return { hostId: named.id, request, base: void 0 };
  }
  const route = routeByCwd(currentCwd);
  if (route.kind === "remote") return { hostId: route.hostId, request, base: route.remoteCwd };
  throw new Error("source_host is required: this session is not in a remote workspace, so there is no current SSH host to copy from. Pass source_host, or pass a placeholder source_path");
}
function copyTargetRequest(target, raw) {
  const request = raw.trim();
  if (request.length === 0) throw new Error("target_path is required");
  if (!isRemotePlaceholderPath(request)) return request;
  const route = routeByCwd(request);
  if (route.kind !== "remote") throw new Error(`target_path is not a usable placeholder path: ${request}`);
  if (route.hostId !== target.id) {
    throw new Error(`target_path belongs to SSH host ${route.hostId}, but target_host is ${target.id}; copy to that host explicitly instead`);
  }
  return route.remoteCwd;
}
async function runSshCopy(hostApi, target, args, exec, resolveHost, limits = NO_TRANSFER_LIMITS, currentCwd) {
  const sourceRef = resolveCopySource(resolveHost, args, currentCwd);
  const source = resolveHost(sourceRef.hostId);
  const targetRequest = copyTargetRequest(target, String(args.target_path ?? ""));
  if (!posix9.isAbsolute(targetRequest) && !win32.isAbsolute(targetRequest) && targetRequest !== "~" && !targetRequest.startsWith("~/")) {
    throw new Error(`target_path must be an absolute remote path or start with "~/": ${targetRequest}`);
  }
  if (win32.isAbsolute(targetRequest) && !posix9.isAbsolute(targetRequest)) {
    throw new Error(`target_path must be an absolute remote path or start with "~/": ${targetRequest} (Windows local paths are not remote paths; use ssh_upload for local files)`);
  }
  if (win32.isAbsolute(sourceRef.request) && !posix9.isAbsolute(sourceRef.request)) {
    throw new Error(`source_path must be an absolute remote path or start with "~/": ${sourceRef.request} (Windows local paths are not remote paths; use ssh_upload for local files)`);
  }
  const poolLimit = hostApi.pool.maxConnections;
  if (source.id !== target.id && typeof poolLimit === "number" && poolLimit < 2) {
    throw new Error(`ssh_copy between different hosts needs maxConnections >= 2; current maxConnections is ${poolLimit}`);
  }
  requireCopySlots(hostApi.pool, source.id === target.id ? [source] : [source, target]);
  requireReadable(source);
  const sourceDisplay = remotePathForDisplay(sourceRef.request, "source_path", sourceRef.base);
  const sourceDisplayZh = remotePathForDisplay(sourceRef.request, "source_path", sourceRef.base, "\u8FDC\u7AEF $HOME");
  const targetDisplay = remotePathForDisplay(targetRequest, "target_path");
  const targetDisplayZh = remotePathForDisplay(targetRequest, "target_path", void 0, "\u8FDC\u7AEF $HOME");
  const approvalDetail = {
    en: `copy ${clip(sourceDisplay, 80)} on ${hostLabel2(source)} to ${clip(targetDisplay, 80)} on ${hostLabel2(target)}`,
    zh: `\u628A ${hostLabel2(source)} \u7684 ${clip(sourceDisplayZh, 80)} \u590D\u5236\u5230 ${hostLabel2(target)} \u7684 ${clip(targetDisplayZh, 80)}`
  };
  await requireOps(
    hostApi,
    target,
    exec,
    args,
    "ssh_copy",
    hostSubject(target, "remote file copy"),
    approvalDetail
  );
  throwIfAborted(exec.signal);
  const preflightSignal = transferDeadline(exec, limits);
  const sourceSecret = await withTransferDeadline(hostApi.secretOf(source), preflightSignal, exec.signal, limits);
  const targetSecret = await withTransferDeadline(hostApi.secretOf(target), preflightSignal, exec.signal, limits);
  const sourcePath = await withTransferDeadline(
    resolveCopyPath(hostApi, source, sourceSecret, sourceRef.request, sourceRef.base, "source_path"),
    preflightSignal,
    exec.signal,
    limits
  );
  const targetPath = await withTransferDeadline(
    resolveCopyPath(hostApi, target, targetSecret, targetRequest, void 0, "target_path"),
    preflightSignal,
    exec.signal,
    limits
  );
  if (posix9.normalize(sourcePath) === "/") throw new Error("source_path must name a file, not the filesystem root");
  if (posix9.normalize(targetPath) === "/") throw new Error("target_path must name a file, not the filesystem root");
  if (source.id === target.id && sourcePath === targetPath) {
    throw new Error(`source_path and target_path are the same file on ${hostLabel2(source)}: ${sourcePath}`);
  }
  const info = await withTransferDeadline(
    remoteTargetOf(hostApi, source, sourceSecret, sourcePath, false, preflightSignal),
    preflightSignal,
    exec.signal,
    limits
  );
  if (info === void 0) throw new Error(`no file at source path on ${hostLabel2(source)}: ${sourcePath}`);
  if (info.type !== "file") throw new Error(`source path is not a regular file (${info.type}) on ${hostLabel2(source)}: ${sourcePath}`);
  limits = await approveOverCeiling(hostApi, exec, "ssh_copy", hostSubject(target, "remote file copy"), approvalDetail, info.size, limits);
  const signal = transferDeadline(exec, limits);
  requireCopySlots(hostApi.pool, [target]);
  const existing = await withTransferDeadline(
    remoteTargetOf(hostApi, target, targetSecret, targetPath, false, signal),
    signal,
    exec.signal,
    limits
  );
  if (existing !== void 0 && existing.type !== "file") {
    throw new Error(`target path is not a regular file (${existing.type}) on ${hostLabel2(target)}: ${targetPath}`);
  }
  const directory = posix9.dirname(targetPath);
  const tmp = posix9.join(directory, `.dsh-permission-remote-${randomBytes4(8).toString("hex")}`);
  const mkdir8 = await withTransferDeadline(
    hostApi.pool.exec(target, targetSecret, `mkdir -p ${shJoin([directory])}`, transferCommandTimeout(limits), signal),
    signal,
    exec.signal,
    limits
  );
  if (mkdir8.code !== 0) throw new Error(mkdir8.stderr || "remote copy failed");
  const sourceLease = await withTransferDeadline(
    hostApi.pool.openSftpLease(source, sourceSecret, signal),
    signal,
    exec.signal,
    limits
  );
  let targetLease;
  try {
    targetLease = source.id === target.id ? sourceLease : await withTransferDeadline(hostApi.pool.openSftpLease(target, targetSecret, signal), signal, exec.signal, limits);
  } catch (error) {
    const remaining = cleanupBudget();
    await settleWithin(sourceLease.close(), remaining());
    throw error;
  }
  const chunks = hostApi.pool.sftpReadChunksOn(sourceLease, sourcePath, signal);
  let bytes = 0;
  const sending = hostApi.pool.sftpSendChunksOn(targetLease, tmp, chunks, {
    maxBytes: limits.maxBytes,
    signal,
    overflowLabel: "source file"
  });
  try {
    bytes = await withTransferDeadline(sending, signal, exec.signal, limits);
    await withTransferDeadline(
      Promise.all(sourceLease === targetLease ? [targetLease.close()] : [sourceLease.close(), targetLease.close()]),
      signal,
      exec.signal,
      limits
    );
    const bits = existing?.mode === void 0 ? "" : ` && chmod ${(existing.mode & 4095).toString(8)} ${shJoin([targetPath])}`;
    const moved = await withTransferDeadline(
      hostApi.pool.exec(target, targetSecret, `mv -f ${shJoin([tmp, targetPath])}${bits}`, transferCommandTimeout(limits), signal),
      signal,
      exec.signal,
      limits
    );
    if (moved.code !== 0) throw new Error(moved.stderr || "remote copy failed");
  } catch (error) {
    const remaining = cleanupBudget();
    await settleWithin(sourceLease.close(), remaining());
    if (targetLease !== sourceLease) await settleWithin(targetLease.close(), remaining());
    if (targetLease.settled?.() !== false) {
      await settleWithin(hostApi.pool.exec(target, targetSecret, `rm -f ${shJoin([tmp])}`, 15e3), remaining());
    }
    throw notePossibleLeak(error, [sourceLease, targetLease], tmp);
  } finally {
    void sourceLease.close();
    if (targetLease !== sourceLease) void targetLease.close();
  }
  return {
    sourceHost: opsHostView(source),
    sourcePath,
    targetHost: opsHostView(target),
    targetPath,
    bytes,
    operation: existing === void 0 ? "create" : "update",
    maxBytes: limits.maxBytes,
    timeoutMs: limits.timeoutMs
  };
}
function renderOpsCopy(value) {
  const source = value.sourceHost;
  const target = value.targetHost;
  const from = source === void 0 ? "remote host" : source.name || source.address;
  const to = target === void 0 ? "remote host" : target.name || target.address;
  const bytes = typeof value.bytes === "number" ? value.bytes : 0;
  const action = value.operation === "update" ? "updated" : "created";
  const limits = transferLimitText(value);
  return `copied ${from}:${String(value.sourcePath ?? "")} \u2192 ${to}:${String(value.targetPath ?? "")} (${bytes} bytes, ${action}${limits})`;
}
function transferLimitText(value) {
  const maxBytes = typeof value.maxBytes === "number" ? value.maxBytes : 0;
  const timeoutMs = typeof value.timeoutMs === "number" ? value.timeoutMs : 0;
  const ceiling = maxBytes > 0 ? `${maxBytes} byte ceiling` : "no byte ceiling";
  const deadline = timeoutMs > 0 ? `${timeoutMs} ms timeout` : "no timeout";
  return `; ${ceiling}, ${deadline}`;
}

// src/session-relocate.ts
import { realpathSync as realpathSync3 } from "node:fs";
import { chmod as chmod2, mkdir as mkdir4, open as open4, readFile as readFile3, readdir as readdir4, rename as rename3, rm as rm6, stat as stat3, writeFile as writeFile3 } from "node:fs/promises";
import { basename, dirname as dirname3, join as joinPath, relative as relativePath, resolve as resolvePath, sep } from "node:path";
import { constants as zconst, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { resolveDshHome as resolveDshHome3 } from "@deepseek-ai/dsh-home-paths";
var ZSTD_MAGIC = 4247762216;
var SESSION_FORMAT_VERSION = 4;
var CHECKSUM_OPTIONS = { params: { [zconst.ZSTD_c_checksumFlag]: 1 } };
var LOG_NAME = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;
var MAX_REWRITE_BYTES = 64 * 1024 * 1024;
var HEADER_PROBE_BYTES = 4 * 1024;
function zstdAvailable() {
  return typeof zstdCompressSync === "function" && typeof zstdDecompressSync === "function";
}
function encodeSegment(raw) {
  if (raw.length === 0) throw new Error("cannot encode an empty path segment");
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return out;
}
function projectKey(cwd) {
  if (cwd.length === 0) throw new Error("cannot encode an empty project path");
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, "") || "root").slice(0, 251)}--`;
}
function isEscapingRelative(rel) {
  return rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../");
}
function sitsUnderRoot(cwd, root) {
  const rel = relativePath(root, cwd);
  if (rel === "") return true;
  if (isEscapingRelative(rel)) return false;
  return !(rel.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(rel));
}
function rootCandidateSpellings(root) {
  const trimmed = root.replace(/[\\/]+$/, "");
  const out = [trimmed];
  try {
    const real = realpathSync3(trimmed).replace(/[\\/]+$/, "");
    if (real !== trimmed) out.push(real);
  } catch {
  }
  return out;
}
function sitsUnder(cwd, roots) {
  return roots.some((root) => sitsUnderRoot(cwd, root));
}
function mapPlaceholderCwd(cwd, olds, newRoot) {
  const trimmedNew = newRoot.replace(/[\\/]+$/, "");
  for (const old of olds) {
    const trimmedOld2 = old.replace(/[\\/]+$/, "");
    const rest = relativePath(trimmedOld2, cwd);
    if (rest === "") return trimmedNew;
    if (isEscapingRelative(rest) || rest.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(rest)) continue;
    return joinPath(trimmedNew, rest);
  }
  const trimmedOld = olds[0].replace(/[\\/]+$/, "");
  const lexical = cwd.slice(trimmedOld.length).replace(/^[\\/]+/, "");
  return lexical.length === 0 ? trimmedNew : joinPath(trimmedNew, lexical);
}
function scanLogFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) return { frames, tornStart: start };
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`invalid frame magic at byte ${offset}`);
    offset += 4;
    if (offset === buffer.length) return { frames, tornStart: start };
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 24) !== 0) throw new Error(`reserved frame-header bit at byte ${offset - 1}`);
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? singleSegment ? 1 : 0 : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start };
    offset += remainingHeaderBytes;
    for (; ; ) {
      if (buffer.length - offset < 3) return { frames, tornStart: start };
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = blockHeader >>> 1 & 3;
      const blockSize = blockHeader >>> 3;
      if (blockType === 3) throw new Error(`reserved block type at byte ${offset - 3}`);
      offset += blockType === 1 ? 1 : blockSize;
      if (lastBlock) break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start };
      offset += 4;
    }
    if (offset > buffer.length) return { frames, tornStart: start };
    frames.push({ start, end: offset });
  }
  return { frames };
}
function decodeHeader(bytes, compression) {
  if (compression) {
    const scan = scanLogFrames(bytes);
    if (scan.frames.length === 0) throw new Error("the log holds no complete header frame");
    const text3 = zstdDecompressSync(bytes.subarray(scan.frames[0].start, scan.frames[0].end));
    if (text3.length === 0 || text3.indexOf(10) !== text3.length - 1) throw new Error("first frame is not exactly one header line");
    return { header: JSON.parse(text3.subarray(0, -1).toString("utf8")), headerEnd: scan.frames[0].end };
  }
  const cut = bytes.indexOf(10);
  const text2 = cut < 0 ? bytes : bytes.subarray(0, cut);
  return { header: JSON.parse(text2.toString("utf8")), headerEnd: cut < 0 ? bytes.length : cut + 1 };
}
async function readLogHeader(path5, size) {
  if (size === 0) throw new Error("the log is empty");
  const handle = await open4(path5, "r");
  try {
    let want = Math.min(size, HEADER_PROBE_BYTES);
    for (; ; ) {
      const chunk = Buffer.alloc(want);
      const { bytesRead } = await handle.read(chunk, 0, want, 0);
      const view = chunk.subarray(0, bytesRead);
      const compression = view.length >= 4 && view.readUInt32LE(0) === ZSTD_MAGIC;
      try {
        const decoded = decodeHeader(view, compression);
        return { ...decoded, compression };
      } catch (error) {
        const torn = compression && scanLogFrames(view).frames.length === 0;
        if (!torn || bytesRead >= size || bytesRead < want) throw error;
        want = Math.min(size, want * 4);
      }
    }
  } finally {
    await handle.close();
  }
}
function rewriteHeader(buffer, expectedId, to, oldRoots, newRoot, compression) {
  if (!compression) return rewritePlainHeader(buffer, expectedId, to, oldRoots, newRoot);
  const scan = scanLogFrames(buffer);
  if (scan.frames.length === 0) throw new Error("the log holds no complete header frame");
  const first = scan.frames[0];
  const decoded = decodeHeader(buffer.subarray(first.start, first.end), true);
  const header = decoded.header;
  if (header.type !== "session") throw new Error(`first record is not a Session header (type ${String(header.type)})`);
  if (header.id !== expectedId) throw new Error(`header id ${String(header.id)} does not match directory ${expectedId}`);
  if (typeof header.cwd !== "string" || header.cwd.length === 0) throw new Error("header carries no cwd");
  const rewritten = { ...header, version: header.version ?? SESSION_FORMAT_VERSION, cwd: to };
  const plaintext = Buffer.from(`${JSON.stringify(rewritten)}
`, "utf8");
  const head = zstdCompressSync(plaintext, CHECKSUM_OPTIONS);
  const parts = [head];
  const expected = [void 0];
  let retainedOldRoot = false;
  for (let i = 1; i < scan.frames.length; i += 1) {
    const frame = buffer.subarray(scan.frames[i].start, scan.frames[i].end);
    const event = decodeEventFrame(frame);
    const next = event === void 0 ? void 0 : retargetChangeEvent(event, oldRoots, newRoot);
    if (next !== void 0) {
      parts.push(zstdCompressSync(Buffer.from(`${JSON.stringify(next)}
`, "utf8"), CHECKSUM_OPTIONS));
      expected.push(next);
    } else {
      if (event === void 0) retainedOldRoot = true;
      parts.push(frame);
      expected.push(void 0);
    }
  }
  if (scan.tornStart !== void 0) parts.push(buffer.subarray(scan.tornStart));
  const bytes = Buffer.concat(parts);
  const check = scanLogFrames(bytes);
  if (check.frames.length !== scan.frames.length) {
    throw new Error(`complete frame count changed: ${scan.frames.length} \u2192 ${check.frames.length}`);
  }
  const back = decodeHeader(bytes.subarray(check.frames[0].start, check.frames[0].end), true).header;
  if (back.cwd !== to) throw new Error("rewritten header does not read back with the new cwd");
  if (back.id !== expectedId) throw new Error("rewritten header does not read back with the same id");
  for (let i = 1; i < check.frames.length; i += 1) {
    const before = buffer.subarray(scan.frames[i].start, scan.frames[i].end);
    const after = bytes.subarray(check.frames[i].start, check.frames[i].end);
    const want = expected[i];
    if (want === void 0) {
      if (before.length !== after.length || !before.equals(after)) throw new Error(`frame ${i} changed`);
    } else {
      const got = decodeEventFrame(after);
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`frame ${i} did not rewrite as expected`);
    }
  }
  if (scan.tornStart !== void 0) {
    if (check.tornStart === void 0) throw new Error("the rewritten log lost its torn tail");
    if (!bytes.subarray(check.tornStart).equals(buffer.subarray(scan.tornStart))) throw new Error("the torn tail changed");
  }
  return { bytes, retainedOldRoot };
}
function decodeEventFrame(frame) {
  try {
    const text2 = zstdDecompressSync(frame).toString("utf8");
    const line = text2.endsWith("\n") ? text2.slice(0, -1) : text2;
    const value = JSON.parse(line);
    return typeof value === "object" && value !== null ? value : void 0;
  } catch {
    return void 0;
  }
}
function isWorkingDirectoryChange(event) {
  if (event === void 0 || event.type !== "working-directory/change") return false;
  const data = event.data;
  return typeof data === "object" && data !== null && typeof data.cwd === "string";
}
function retargetChangeEvent(event, oldRoots, newRoot) {
  if (!isWorkingDirectoryChange(event)) return void 0;
  if (!sitsUnder(event.data.cwd, oldRoots)) return void 0;
  return { ...event, data: { ...event.data, cwd: mapPlaceholderCwd(event.data.cwd, oldRoots, newRoot) } };
}
function rewritePlainHeader(buffer, expectedId, to, oldRoots, newRoot) {
  const cut = buffer.indexOf(10);
  const headerText = cut < 0 ? buffer : buffer.subarray(0, cut);
  const header = JSON.parse(headerText.toString("utf8"));
  if (header.type !== "session") throw new Error(`first record is not a Session header (type ${String(header.type)})`);
  if (header.id !== expectedId) throw new Error(`header id ${String(header.id)} does not match directory ${expectedId}`);
  if (typeof header.cwd !== "string" || header.cwd.length === 0) throw new Error("header carries no cwd");
  const rewritten = { ...header, version: header.version ?? SESSION_FORMAT_VERSION, cwd: to };
  const headerBytes = Buffer.from(`${JSON.stringify(rewritten)}
`, "utf8");
  if (cut < 0) return { bytes: headerBytes, retainedOldRoot: false };
  const body = buffer.subarray(cut + 1).toString("utf8");
  if (body.length === 0) return { bytes: headerBytes, retainedOldRoot: false };
  const trailingNewline = body.endsWith("\n");
  const lines = body.split("\n");
  if (trailingNewline) lines.pop();
  let retainedOldRoot = false;
  const out = [];
  for (const line of lines) {
    if (line.length === 0) {
      out.push(line);
      continue;
    }
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      event = void 0;
    }
    if (event === void 0) {
      retainedOldRoot = true;
      out.push(line);
      continue;
    }
    const next = retargetChangeEvent(event, oldRoots, newRoot);
    out.push(next === void 0 ? line : JSON.stringify(next));
  }
  const bodyText = out.join("\n") + (trailingNewline ? "\n" : "");
  return { bytes: Buffer.concat([headerBytes, Buffer.from(bodyText, "utf8")]), retainedOldRoot };
}
function logVersion(name2) {
  const match = LOG_NAME.exec(name2);
  if (match === null) return void 0;
  if (match[1] === void 0) return 0;
  const version = Number(match[1]);
  return version === 0 ? void 0 : version;
}
function newestLog(names) {
  let best;
  for (const name2 of names) {
    const match = LOG_NAME.exec(name2);
    if (match === null) continue;
    if (match[1] !== void 0 && Number(match[1]) === 0) continue;
    const version = match[1] === void 0 ? 0 : Number(match[1]);
    if (best === void 0 || version > best.version) best = { name: name2, version };
  }
  return best;
}
async function relocateSessions(options) {
  const summary = { relocated: [], skippedLive: [], failed: [] };
  if (!zstdAvailable()) {
    summary.failed.push({ id: "*", reason: "this Node build has no zlib Zstandard API, so session headers cannot be rewritten" });
    return summary;
  }
  const sessionsRoot = joinPath(options.dshHome ?? resolveDshHome3(), "sessions");
  let projects;
  try {
    projects = await readdir4(sessionsRoot);
  } catch (error) {
    if (error.code === "ENOENT") return summary;
    throw error;
  }
  const supplied = options.liveSessionIds;
  const liveOf = typeof supplied === "function" ? supplied : () => supplied ?? /* @__PURE__ */ new Set();
  const oldRoots = rootCandidateSpellings(options.oldRoot);
  const touchedProjects = /* @__PURE__ */ new Set();
  for (const project of projects) {
    const projectDir = joinPath(sessionsRoot, project);
    let entries;
    try {
      entries = await readdir4(projectDir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const dir = joinPath(projectDir, entry);
      let names;
      try {
        names = await readdir4(dir);
      } catch {
        continue;
      }
      const temps = names.filter((name2) => /\.relocate-\d+\.tmp$/.test(name2));
      for (const name2 of temps) {
        const pid = Number(/\.relocate-(\d+)\.tmp$/.exec(name2)[1]);
        if (pid === process.pid || !isProcessAlive(pid)) await rm6(joinPath(dir, name2), { force: true }).catch(() => void 0);
      }
      names = names.filter((name2) => !/\.relocate-\d+\.tmp$/.test(name2));
      const log = newestLog(names);
      if (log === void 0) continue;
      const moved = await relocateSession(
        { sessionsRoot, projectDir, dir, entry, logName: log.name, options, oldRoots, liveOf, summary }
      );
      if (moved) touchedProjects.add(projectDir);
    }
  }
  for (const projectDir of touchedProjects) {
    try {
      if ((await readdir4(projectDir)).length === 0) await rm6(projectDir, { recursive: true, force: false });
    } catch {
    }
  }
  return summary;
}
async function relocateSession(context) {
  const { sessionsRoot, projectDir, dir, entry, logName, options, oldRoots, liveOf, summary } = context;
  const fail2 = (id2, reason) => {
    summary.failed.push({ id: id2, reason });
    return false;
  };
  const logPath = joinPath(dir, logName);
  let size;
  try {
    size = (await stat3(logPath)).size;
  } catch (error) {
    return fail2(entry, `unreadable log: ${text(error)}`);
  }
  let head;
  try {
    head = await readLogHeader(logPath, size);
  } catch (error) {
    return fail2(entry, `unreadable header: ${text(error)}`);
  }
  const header = head.header;
  const cwd = header.cwd;
  if (header.type !== "session" || typeof cwd !== "string" || cwd.length === 0) return false;
  const id = typeof header.id === "string" ? header.id : "";
  if (!sitsUnder(cwd, oldRoots)) {
    if (options.repairBodies === true && sitsUnder(cwd, rootCandidateSpellings(options.newRoot))) {
      if (id.length === 0 || encodeSegment(id) !== entry) return false;
      return rewriteLogAt(dir, logName, id, cwd, oldRoots, options.newRoot, head.compression, summary, liveOf);
    }
    return false;
  }
  if (id.length === 0) return fail2(entry, "header carries no id");
  if (encodeSegment(id) !== entry) return fail2(id, `directory name ${entry} does not match encodeSegment(id) ${encodeSegment(id)}`);
  const to = mapPlaceholderCwd(cwd, oldRoots, options.newRoot);
  const destDir = joinPath(sessionsRoot, projectKey(to), encodeSegment(id));
  const here = basename(projectDir);
  const expectedProject = projectKey(cwd);
  if (here !== expectedProject && here !== projectKey(to)) {
    return fail2(id, `project directory ${here} matches neither projectKey(cwd) ${expectedProject} nor projectKey(newCwd): the layout encoder drifted`);
  }
  if (liveOf().has(id)) {
    summary.skippedLive.push(id);
    return false;
  }
  if (resolvePath(dir) === resolvePath(destDir)) {
    if (!await rewriteLogAt(destDir, logName, id, to, oldRoots, options.newRoot, head.compression, summary, liveOf)) return false;
    summary.relocated.push({ id, from: cwd, to });
    return true;
  }
  let destExists = false;
  try {
    destExists = (await stat3(destDir)).isDirectory();
  } catch (error) {
    if (error.code !== "ENOENT") return fail2(id, text(error));
  }
  if (destExists) {
    return reconcileExistingDestination({ ...context, destDir, id, from: cwd, to });
  }
  return moveAndRewrite({ ...context, destDir, id, from: cwd, to, compression: head.compression });
}
async function moveAndRewrite(context) {
  const { destDir, dir, id, to, from, logName, summary, compression, oldRoots, options, liveOf } = context;
  const fail2 = (reason) => {
    summary.failed.push({ id, reason });
    return false;
  };
  const sourceLog = joinPath(dir, logName);
  let rewritten;
  let srcMode;
  let initialSize = 0;
  let initialMtime = 0;
  try {
    const info = await stat3(sourceLog);
    if (info.size > MAX_REWRITE_BYTES) throw new Error(`the log is ${info.size} bytes, above the ${MAX_REWRITE_BYTES}-byte rewrite ceiling`);
    srcMode = info.mode & 511;
    initialSize = info.size;
    initialMtime = info.mtimeMs;
    const bytes = await readFile3(sourceLog);
    const result = rewriteHeader(bytes, id, to, oldRoots, options.newRoot, compression);
    rewritten = result.bytes;
    if (result.retainedOldRoot) {
      summary.retainedRoots ??= [];
      if (!summary.retainedRoots.includes(options.oldRoot)) summary.retainedRoots.push(options.oldRoot);
    }
  } catch (error) {
    return fail2(`refusing to move the session: ${text(error)}`);
  }
  const staged = `${logName}.relocate-${process.pid}.tmp`;
  try {
    await writeFile3(joinPath(dir, staged), rewritten, { mode: 384 });
    if (srcMode !== void 0) await chmod2(joinPath(dir, staged), srcMode);
  } catch (error) {
    await rm6(joinPath(dir, staged)).catch(() => void 0);
    return fail2(`could not stage the rewritten log: ${text(error)}`);
  }
  if (liveOf().has(id)) {
    await rm6(joinPath(dir, staged)).catch(() => void 0);
    summary.skippedLive.push(id);
    return false;
  }
  try {
    const now = await stat3(sourceLog);
    if (now.size !== initialSize || now.mtimeMs !== initialMtime) {
      await rm6(joinPath(dir, staged)).catch(() => void 0);
      return fail2("the log changed while it was being relocated; leaving it in place");
    }
  } catch (error) {
    await rm6(joinPath(dir, staged)).catch(() => void 0);
    return fail2(`could not re-check the log before moving it: ${text(error)}`);
  }
  try {
    await mkdir4(dirname3(destDir), { recursive: true });
    await rename3(dir, destDir);
  } catch (error) {
    await rm6(joinPath(dir, staged)).catch(() => void 0);
    return fail2(`could not move the session directory: ${text(error)}`);
  }
  try {
    await rename3(joinPath(destDir, staged), joinPath(destDir, logName));
  } catch (error) {
    let rolledBack = true;
    try {
      await rename3(destDir, dir);
      await rm6(joinPath(dir, staged)).catch(() => void 0);
    } catch {
      rolledBack = false;
    }
    return fail2(`could not publish the rewritten log${rolledBack ? " (the move was rolled back)" : ` (ROLLBACK FAILED \u2014 the session directory is left at ${destDir} with its header still naming the old root)`}: ${text(error)}`);
  }
  summary.relocated.push({ id, from, to });
  return true;
}
async function reconcileExistingDestination(context) {
  const { destDir, dir, id, from, to, summary, oldRoots, liveOf } = context;
  const fail2 = (reason) => {
    summary.failed.push({ id, reason });
    return false;
  };
  let names;
  try {
    names = await readdir4(destDir);
  } catch (error) {
    return fail2(`unreadable destination: ${text(error)}`);
  }
  const destLog = newestLog(names);
  if (destLog === void 0) return fail2("the destination holds no committed generation to reconcile with");
  const sourceVersion = logVersion(context.logName);
  if (sourceVersion === void 0 || destLog.version !== sourceVersion) {
    return fail2(`the destination holds generation v${destLog.version}, the source v${String(sourceVersion)}; refusing an automatic reconcile across generations`);
  }
  const destPath = joinPath(destDir, destLog.name);
  let destHeader;
  let size;
  try {
    size = (await stat3(destPath)).size;
    destHeader = (await readLogHeader(destPath, size)).header;
  } catch (error) {
    return fail2(`unreadable destination header: ${text(error)}`);
  }
  if (destHeader.id !== id) {
    return fail2(`the destination already holds session ${String(destHeader.id)}; refusing to overwrite it`);
  }
  if (destHeader.cwd === to) {
    const compression = destLog.name.endsWith(".zstd");
    if (!await rewriteLogAt(destDir, destLog.name, id, to, oldRoots, context.options.newRoot, compression, summary, liveOf)) return false;
    try {
      await rm6(dir, { recursive: true, force: false });
      return true;
    } catch (error) {
      return fail2(`the destination is already correct, but the stale source could not be removed: ${text(error)}`);
    }
  }
  if (destHeader.cwd === from) {
    const compression = destLog.name.endsWith(".zstd");
    if (!await rewriteLogAt(destDir, destLog.name, id, to, oldRoots, context.options.newRoot, compression, summary, liveOf)) return false;
    try {
      await rm6(dir, { recursive: true, force: false });
    } catch (error) {
      summary.failed.push({ id, reason: `the session was repaired at its destination, but the stale source could not be removed: ${text(error)}` });
    }
    summary.relocated.push({ id, from, to });
    return true;
  }
  return fail2(`the destination header names ${String(destHeader.cwd)}, which is neither the old nor the new root; refusing to touch it`);
}
async function rewriteLogAt(dir, logName, expectedId, to, oldRoots, newRoot, compression, summary, liveOf) {
  const path5 = joinPath(dir, logName);
  try {
    const beforeStat = await stat3(path5);
    const size = beforeStat.size;
    if (size > MAX_REWRITE_BYTES) throw new Error(`the log is ${size} bytes, above the ${MAX_REWRITE_BYTES}-byte rewrite ceiling`);
    if (liveOf?.().has(expectedId) === true) {
      summary.skippedLive.push(expectedId);
      return false;
    }
    const bytes = await readFile3(path5);
    const result = rewriteHeader(bytes, expectedId, to, oldRoots, newRoot, compression);
    if (result.retainedOldRoot) {
      const retained = oldRoots[0] ?? "";
      if (retained.length > 0) {
        summary.retainedRoots ??= [];
        if (!summary.retainedRoots.includes(retained)) summary.retainedRoots.push(retained);
      }
    }
    if (liveOf?.().has(expectedId) === true) {
      summary.skippedLive.push(expectedId);
      return false;
    }
    const afterStat = await stat3(path5);
    if (afterStat.size !== beforeStat.size || afterStat.mtimeMs !== beforeStat.mtimeMs) {
      throw new Error("the log changed while it was being rewritten");
    }
    await publish(path5, result.bytes);
    const published = await readFile3(path5);
    const back = (await readLogHeader(path5, published.length)).header;
    if (back.id !== expectedId) throw new Error(`the published log reads back with id ${String(back.id)}`);
    if (back.cwd !== to) throw new Error(`the published log reads back with cwd ${String(back.cwd)}`);
    if (compression) {
      const before = scanLogFrames(bytes);
      const after = scanLogFrames(published);
      if (after.frames.length !== before.frames.length) throw new Error("the published log lost complete frames");
      if (after.tornStart === void 0 !== (before.tornStart === void 0)) throw new Error("the published log changed the torn tail state");
    } else {
      const beforeCut = bytes.indexOf(10);
      const afterCut = published.indexOf(10);
      const beforeLines = beforeCut < 0 ? 0 : bytes.subarray(beforeCut + 1).toString("utf8").split("\n").length;
      const afterLines = afterCut < 0 ? 0 : published.subarray(afterCut + 1).toString("utf8").split("\n").length;
      if (beforeCut < 0 || afterCut < 0 || beforeLines !== afterLines) {
        throw new Error("the published plaintext log changed its event count");
      }
    }
    return true;
  } catch (error) {
    summary.failed.push({ id: expectedId, reason: `could not rewrite the header at ${path5}: ${text(error)}` });
    return false;
  }
}
async function publish(path5, bytes) {
  await mkdir4(dirname3(path5), { recursive: true });
  let mode;
  try {
    mode = (await stat3(path5)).mode & 511;
  } catch {
    mode = void 0;
  }
  const temp = `${path5}.relocate-${process.pid}.tmp`;
  await writeFile3(temp, bytes, { mode: 384 });
  if (mode !== void 0) await chmod2(temp, mode);
  await rename3(temp, path5);
}
async function sessionLogExists(dshHome, cwd, id) {
  const segment = encodeSegment(id);
  const sessionsRoot = joinPath(dshHome, "sessions");
  try {
    if (newestLog(await readdir4(joinPath(sessionsRoot, projectKey(cwd), segment))) !== void 0) return true;
  } catch {
  }
  let projects;
  try {
    projects = await readdir4(sessionsRoot);
  } catch {
    return false;
  }
  for (const project of projects) {
    try {
      if (newestLog(await readdir4(joinPath(sessionsRoot, project, segment))) !== void 0) return true;
    } catch {
    }
  }
  return false;
}
function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function text(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/migration-state.ts
import { readFile as readFile4 } from "node:fs/promises";
import { join as join7 } from "node:path";
import { writeFileAtomic as writeFileAtomic3 } from "@deepseek-ai/dsh-atomic-write";
import { resolveDshHome as resolveDshHome4 } from "@deepseek-ai/dsh-home-paths";
var STATE_FILE_NAME = "dsh-permission-remote.migration.json";
var STATE_VERSION = 1;
var STATE_MODE = 384;
function emptyMigrationState() {
  return { supersededRemoteRoots: [], pendingSessionGrouping: [] };
}
function migrationStatePath(env = process.env) {
  return join7(resolveDshHome4(env.DSH_HOME || void 0, env), "data", "dsh-permission-remote", STATE_FILE_NAME);
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeRootList(value) {
  if (!Array.isArray(value)) return [];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const root = item.trim();
    if (root.length === 0) continue;
    if (!(root.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(root) || root.startsWith("\\\\"))) continue;
    if (seen.has(root)) continue;
    seen.add(root);
    out.push(root);
  }
  return out;
}
function normalizePendingList(value) {
  if (!Array.isArray(value)) return [];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of value) {
    if (!isRecord2(item)) continue;
    const path5 = typeof item.path === "string" ? item.path.trim() : "";
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (path5.length === 0 || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ path: path5, id });
  }
  return out;
}
function parseMigrationState(raw) {
  if (!isRecord2(raw)) return emptyMigrationState();
  return {
    supersededRemoteRoots: normalizeRootList(raw.supersededRemoteRoots),
    pendingSessionGrouping: normalizePendingList(raw.pendingSessionGrouping)
  };
}
function serialize(state) {
  return `${JSON.stringify({
    version: STATE_VERSION,
    supersededRemoteRoots: state.supersededRemoteRoots,
    pendingSessionGrouping: state.pendingSessionGrouping
  }, null, 2)}
`;
}
async function readMigrationState(env = process.env) {
  let text2;
  try {
    text2 = await readFile4(migrationStatePath(env), "utf8");
  } catch (error) {
    const code = error.code;
    if (code === "ENOENT") return { state: emptyMigrationState() };
    return { state: emptyMigrationState(), problem: `the migration bookkeeping could not be read: ${code ?? String(error)}`, readError: true };
  }
  let raw;
  try {
    raw = JSON.parse(text2);
  } catch {
    return { state: emptyMigrationState(), problem: "the migration bookkeeping file is not valid JSON" };
  }
  const state = parseMigrationState(raw);
  if (isRecord2(raw) && raw.version !== void 0 && raw.version !== STATE_VERSION) {
    return { state, problem: `the migration bookkeeping was written by a different version (${String(raw.version)}); reading what it can` };
  }
  return { state };
}
async function writeMigrationState(state, env = process.env) {
  await writeFileAtomic3(migrationStatePath(env), serialize(state), { mode: STATE_MODE, dirMode: 448 });
}

// src/migrate.ts
import { constants } from "node:fs";
import { copyFile, lstat as lstat3, mkdir as mkdir5, open as open5, readdir as readdir5, readlink, realpath as realpath2, rmdir as rmdir2, stat as stat4, symlink } from "node:fs/promises";
import { basename as basename2, dirname as dirname4, isAbsolute as isAbsolute4, join as join8, relative as relative2, resolve as resolve2 } from "node:path";
var COMPARE_CHUNK = 64 * 1024;
var NOFOLLOW = constants.O_NOFOLLOW;
async function pathKind(target, follow = false) {
  try {
    const info = follow ? await stat4(target) : await lstat3(target);
    if (info.isSymbolicLink()) return "symlink";
    if (info.isDirectory()) return "dir";
    if (info.isFile()) return "file";
    return "other";
  } catch {
    return "missing";
  }
}
async function isEmptyDir(target) {
  return (await readdir5(target)).length === 0;
}
function isSnapshotTree(name2, depth) {
  return depth === 0 && name2 === PRESENT_CACHE_DIR;
}
async function countTree(root, depth = 0) {
  let count = 0;
  for (const entry of await readdir5(root, { withFileTypes: true })) {
    if (isSnapshotTree(entry.name, depth)) continue;
    count += entry.isDirectory() ? await countTree(join8(root, entry.name), depth + 1) : 1;
  }
  return count;
}
function within(parent, child) {
  const rel = relative2(parent, child);
  return rel === "" || !rel.startsWith("..") && !isAbsolute4(rel);
}
async function physicalPath(target) {
  const resolved = resolve2(target);
  try {
    return await realpath2(resolved);
  } catch {
    const tail = [];
    let cursor = resolved;
    for (; ; ) {
      const parent = dirname4(cursor);
      if (parent === cursor) return resolved;
      tail.push(basename2(cursor));
      cursor = parent;
      let ancestor;
      try {
        ancestor = await realpath2(cursor);
      } catch {
        continue;
      }
      tail.reverse();
      return join8(ancestor, ...tail);
    }
  }
}
async function resolvesInside(rootReal, target) {
  return within(rootReal, await physicalPath(target));
}
async function sameContent2(a, b) {
  const [left, right] = await Promise.all([stat4(a), stat4(b)]);
  if (!left.isFile() || !right.isFile()) return false;
  if (left.size !== right.size) return false;
  const [leftHandle, rightHandle] = await Promise.all([open5(a, "r"), open5(b, "r")]);
  try {
    const leftBytes = Buffer.alloc(COMPARE_CHUNK);
    const rightBytes = Buffer.alloc(COMPARE_CHUNK);
    for (; ; ) {
      const [leftRead, rightRead] = await Promise.all([
        leftHandle.read(leftBytes, 0, COMPARE_CHUNK, null),
        rightHandle.read(rightBytes, 0, COMPARE_CHUNK, null)
      ]);
      if (leftRead.bytesRead !== rightRead.bytesRead) return false;
      if (leftRead.bytesRead === 0) return true;
      const leftChunk = leftBytes.subarray(0, leftRead.bytesRead);
      const rightChunk = rightBytes.subarray(0, rightRead.bytesRead);
      if (!leftChunk.equals(rightChunk)) return false;
    }
  } finally {
    await Promise.all([leftHandle.close(), rightHandle.close()]);
  }
}
async function planMerge(oldRoot, newRoot, strategy, plan, rel = "") {
  const sourceDir = rel.length === 0 ? oldRoot : join8(oldRoot, rel);
  for (const entry of await readdir5(sourceDir, { withFileTypes: true })) {
    if (rel.length === 0 && entry.name === PRESENT_CACHE_DIR) continue;
    const childRel = rel.length === 0 ? entry.name : `${rel}/${entry.name}`;
    const source = join8(oldRoot, childRel);
    const target = join8(newRoot, childRel);
    const kind = await pathKind(target);
    if (entry.isSymbolicLink() || kind === "symlink" || kind === "other") {
      if (entry.isSymbolicLink() && kind === "missing") plan.links.push({ source, target, rel: childRel });
      else plan.conflicts.push(childRel);
      continue;
    }
    if (entry.isDirectory()) {
      if (kind === "file") {
        plan.conflicts.push(childRel);
        continue;
      }
      plan.directories.push(target);
      await planMerge(oldRoot, newRoot, strategy, plan, childRel);
      continue;
    }
    if (kind === "missing") {
      plan.copies.push({ source, target, rel: childRel });
      continue;
    }
    if (kind === "dir") {
      plan.conflicts.push(childRel);
      continue;
    }
    if (await sameContent2(source, target)) {
      plan.skipped += 1;
      continue;
    }
    plan.conflicts.push(childRel);
    if (strategy === "overwrite") plan.overwrites.push({ source, target, rel: childRel });
  }
}
async function planRemoteRoot(oldRoot, newRoot, strategy = "auto") {
  const from = resolve2(oldRoot);
  const to = resolve2(newRoot);
  const plan = {
    oldRoot: from,
    newRoot: to,
    action: "unchanged",
    targetWasEmpty: false,
    copyTree: false,
    directories: [],
    copies: [],
    links: [],
    overwrites: [],
    conflicts: [],
    skipped: 0
  };
  if (from === to) return plan;
  if (within(from, to) || within(to, from)) {
    throw new Error("the new remote root must not be inside the old one, or the old one inside it");
  }
  const [fromReal, toReal] = await Promise.all([physicalPath(from), physicalPath(to)]);
  if (within(fromReal, toReal) || within(toReal, fromReal)) {
    throw new Error("the new remote root must not be inside the old one, or the old one inside it");
  }
  const oldKind = await pathKind(from, true);
  if (oldKind !== "dir" && oldKind !== "missing") throw new Error(`the current remote root ${from} is not a directory`);
  if (await pathKind(to, true) === "file") throw new Error(`the target ${to} exists and is not a directory`);
  if (oldKind === "missing") return { ...plan, action: "copied", targetWasEmpty: true };
  const targetWasEmpty = await pathKind(to, true) === "missing" || await isEmptyDir(to);
  if (targetWasEmpty) {
    return { ...plan, action: "copied", targetWasEmpty: true, copyTree: true };
  }
  const merged = { ...plan, action: "merged", targetWasEmpty: false };
  await planMerge(from, to, strategy, merged);
  return merged;
}
function plannedReport(plan) {
  return {
    oldRoot: plan.oldRoot,
    newRoot: plan.newRoot,
    action: plan.action,
    targetWasEmpty: plan.targetWasEmpty,
    // A whole-tree copy learns its count while copying; see the callers.
    copied: plan.copyTree ? 0 : plan.copies.length + plan.links.length,
    skipped: plan.skipped,
    overwritten: plan.overwrites.length,
    conflicts: [...plan.conflicts]
  };
}
async function overwriteRegularFile(source, target) {
  const info = await lstat3(target);
  if (!info.isFile()) {
    const error = new Error(`refusing to replace ${target}`);
    error.code = "EEXIST";
    throw error;
  }
  if (typeof NOFOLLOW !== "number") {
    await copyFile(source, target);
    return;
  }
  const src = await open5(source, constants.O_RDONLY);
  try {
    const dest = await open5(target, constants.O_WRONLY | constants.O_TRUNC | NOFOLLOW);
    try {
      const bytes = Buffer.alloc(COMPARE_CHUNK);
      for (; ; ) {
        const read = await src.read(bytes, 0, COMPARE_CHUNK, null);
        if (read.bytesRead === 0) break;
        let offset = 0;
        while (offset < read.bytesRead) {
          const wrote = await dest.write(bytes, offset, read.bytesRead - offset);
          if (wrote.bytesWritten === 0) throw new Error(`could not write ${target}`);
          offset += wrote.bytesWritten;
        }
      }
    } finally {
      await dest.close();
    }
  } finally {
    await src.close();
  }
}
async function copyEntry(source, target, rootReal) {
  if (!await resolvesInside(rootReal, target)) {
    throw new Error(`refusing to write ${target}: it resolves outside the new remote root`);
  }
  const info = await lstat3(source);
  if (info.isSymbolicLink()) {
    await symlink(await readlink(source), target);
    return;
  }
  if (info.isDirectory()) {
    await mkdir5(target);
    for (const name2 of await readdir5(source)) await copyEntry(join8(source, name2), join8(target, name2), rootReal);
    return;
  }
  if (info.isFile()) {
    await copyFile(source, target, constants.COPYFILE_EXCL);
  }
}
async function assertDistinctRoots(plan, rootReal) {
  const oldReal = await physicalPath(plan.oldRoot);
  if (within(oldReal, rootReal) || within(rootReal, oldReal)) {
    throw new Error("the new remote root must not be inside the old one, or the old one inside it");
  }
}
async function openNewRoot(plan) {
  await assertDistinctRoots(plan, await physicalPath(plan.newRoot));
  const before = await pathKind(plan.newRoot);
  await mkdir5(plan.newRoot, { recursive: true });
  const rootReal = await realpath2(plan.newRoot);
  try {
    await assertDistinctRoots(plan, rootReal);
  } catch (error) {
    if (before === "missing") await rmdir2(plan.newRoot).catch(() => void 0);
    throw error;
  }
  return rootReal;
}
async function runMigration(plan) {
  if (plan.action === "unchanged") return plannedReport(plan);
  if (plan.copyTree) {
    const kind = await pathKind(plan.newRoot, true);
    if (kind === "file") throw new Error(`the target ${plan.newRoot} is no longer a directory`);
    if (kind === "dir" && !await isEmptyDir(plan.newRoot)) {
      throw new Error(`the target ${plan.newRoot} is no longer empty; nothing was copied and nothing was overwritten`);
    }
    const copied2 = await countTree(plan.oldRoot);
    const rootReal2 = await openNewRoot(plan);
    for (const name2 of await readdir5(plan.oldRoot)) {
      if (name2 === PRESENT_CACHE_DIR) continue;
      await copyEntry(join8(plan.oldRoot, name2), join8(plan.newRoot, name2), rootReal2);
    }
    return { ...plannedReport(plan), copied: copied2 };
  }
  const rootReal = await openNewRoot(plan);
  let copied = 0;
  let overwritten = 0;
  const conflicts = [...plan.conflicts];
  for (const dir of plan.directories) {
    if (!await resolvesInside(rootReal, dir)) {
      throw new Error(`refusing to create ${dir}: it resolves outside the new remote root`);
    }
    const kind = await pathKind(dir);
    if (kind === "symlink" || kind === "file" || kind === "other") {
      conflicts.push(relative2(plan.newRoot, dir).split("\\").join("/"));
      continue;
    }
    await mkdir5(dir, { recursive: true });
  }
  for (const step of plan.copies) {
    if (!await resolvesInside(rootReal, step.target)) {
      throw new Error(`refusing to write ${step.target}: it resolves outside the new remote root`);
    }
    try {
      await copyFile(step.source, step.target, constants.COPYFILE_EXCL);
      copied += 1;
    } catch (error) {
      if (error.code === "EEXIST") {
        conflicts.push(step.rel);
        continue;
      }
      throw error;
    }
  }
  for (const step of plan.links) {
    if (!await resolvesInside(rootReal, step.target)) {
      throw new Error(`refusing to write ${step.target}: it resolves outside the new remote root`);
    }
    try {
      await symlink(await readlink(step.source), step.target);
      copied += 1;
    } catch (error) {
      if (error.code === "EEXIST") {
        conflicts.push(step.rel);
        continue;
      }
      throw error;
    }
  }
  for (const step of plan.overwrites) {
    if (!await resolvesInside(rootReal, step.target)) {
      throw new Error(`refusing to write ${step.target}: it resolves outside the new remote root`);
    }
    try {
      await overwriteRegularFile(step.source, step.target);
      overwritten += 1;
    } catch (error) {
      const code = error.code;
      if (code === "EEXIST" || code === "ELOOP") {
        conflicts.push(step.rel);
        continue;
      }
      throw error;
    }
  }
  return {
    ...plannedReport(plan),
    copied,
    overwritten,
    conflicts
  };
}

// src/shell-surface.ts
var WINDOWS_SHELLS = ["pwsh", "powershell", "cmd"];
var WINDOWS_SHELL_NAMES = new Set(WINDOWS_SHELLS);
var PWSH_SECTION = "tool:pwsh";
var REMOTE_POSIX_SECTION = "remote-posix-shell";
var REMOTE_FILE_TOOLS_SECTION = "remote-file-tools";
var STR_REPLACE_EDITOR_PATH_REFUSED = "str_replace_editor is not safe on this remote workspace right now: this absolute path is not a remote placeholder path and no path-rewriting shadow is mounted. Pass the placeholder path returned by read or the file tree.";
var REMOTE_APPLY_PATCH_PROMPT = "The optional apply_patch tool runs on this remote host. It accepts paths relative to the session working directory, absolute placeholder paths, and bare remote absolute paths: /srv/app/a.ts is resolved against the remote host, not this computer.";
var REMOTE_EDITOR_PROMPT = "The optional str_replace_editor tool runs on this remote host. It requires absolute paths: pass back the placeholder paths returned by read or the file tree. A bare remote absolute path is rewritten by the plugin to that placeholder spelling and never reaches this computer; remote real absolute paths belong in bash commands only.";
var WINDOWS_SHELL_DENIED = "pwsh, powershell, and cmd run on the Windows machine where DSH is running, not on this remote workspace. Use bash.";
var REMOTE_POSIX_PROMPT = "This workspace is a POSIX host reached over SSH. The bash tool runs on that host: write commands with Linux paths and Bash syntax. Do not use PowerShell or cmd. File-tool arguments may keep the placeholder paths those tools already return. Skills, MCP tools, and custom tools registered on this computer may still run locally.";
function isWindowsShell(name2) {
  return WINDOWS_SHELL_NAMES.has(name2);
}
function isUnknownRestrictError(error) {
  return error instanceof Error && error.message.includes("unknown global tool");
}
function shellSurfacePlan(route, hasOfficialBash) {
  if (route.kind !== "remote") {
    return { remote: false, deny: [], shadowPwshPrompt: false, bashFallback: false };
  }
  return {
    remote: true,
    deny: WINDOWS_SHELLS,
    shadowPwshPrompt: true,
    bashFallback: !hasOfficialBash
  };
}
function sameShellSurface(left, right) {
  return left.remote === right.remote && left.shadowPwshPrompt === right.shadowPwshPrompt && left.bashFallback === right.bashFallback && left.deny.length === right.deny.length && left.deny.every((name2, index) => name2 === right.deny[index]);
}
function remotePosixPrompt(remote) {
  return remote ? REMOTE_POSIX_PROMPT : "";
}
var REMOTE_WORKSPACE_CONTEXT = "remote-workspace:directory";
function remoteWorkspaceContextText(route) {
  if (route.kind !== "remote") return "";
  return `This workspace is a remote directory on an SSH host. The session's working directory is a local placeholder that maps to the real remote directory ${JSON.stringify(route.remoteCwd)}. File tools keep returning placeholder paths \u2014 pass those back unchanged. bash runs on that SSH host, so in commands use that quoted remote directory for absolute paths, never the local placeholder.`;
}
function windowsShellGuardReason(remote) {
  return remote ? WINDOWS_SHELL_DENIED : void 0;
}
function withoutWindowsShells(tools, remote) {
  if (!remote) return tools;
  return tools.filter((tool) => !isWindowsShell(tool.name));
}

// src/shadow.ts
var ROUTED_TOOLS = ["bash", "glob", "grep", "working_directory", "terminal_open", "present", "str_replace_editor"];
var TERMINAL_OPEN_REFUSED = "terminal_open is not ready in this remote workspace yet: the remote terminal bridge or the remote sandbox world is still installing. Retry shortly or reload the plugin. It will not fall back to a local shell on this computer.";
function planShadows(visible) {
  const plans = [];
  for (const name2 of ROUTED_TOOLS) {
    const official = visible(name2);
    if (official === void 0 && name2 !== "bash") continue;
    plans.push({
      name: name2,
      official: official?.execute,
      required: name2 === "bash"
    });
  }
  return plans;
}
function dispatchShadow(official, remote, remoteExecute, args, exec) {
  if (!remote) {
    if (official === void 0) {
      throw new Error("dsh-permission-remote: this call left the remote workspace and no local tool is mounted");
    }
    return official(args, exec);
  }
  return remoteExecute(args, exec);
}

// src/sidebar-terminal.ts
import { randomBytes as randomBytes5 } from "node:crypto";
import { mkdir as mkdir6 } from "node:fs/promises";
import { PassThrough as PassThrough2 } from "node:stream";
import { symbols } from "@deepseek-ai/cordis";

// src/terminal-remote-state.ts
import { AsyncLocalStorage } from "node:async_hooks";
var active = new AsyncLocalStorage();
var TERMINAL_HISTORY_ROUTE_TTL_MS = 24 * 60 * 6e4;
var historyRoutes = /* @__PURE__ */ new Map();
function runRemoteTerminal(route, run) {
  return active.run(route, run);
}
function remoteTerminalRoute() {
  return active.getStore();
}
function rememberTerminalHistory(id, route) {
  if (id.length === 0) return;
  const now = Date.now();
  for (const [key, entry] of historyRoutes) {
    if (entry.expires <= now) historyRoutes.delete(key);
  }
  historyRoutes.set(id, { route, expires: now + TERMINAL_HISTORY_ROUTE_TTL_MS });
}
function terminalHistoryRoute(argv, cwd) {
  if (cwd !== "/") return void 0;
  if (argv.length !== 4 || argv[0] !== "rm" || argv[1] !== "-f" || argv[2] !== "--") return void 0;
  const match = /^\/tmp\/dsh-agent-history-(.+)$/u.exec(argv[3] ?? "");
  if (match === null) return void 0;
  const id = match[1];
  const entry = historyRoutes.get(id);
  if (entry === void 0) return void 0;
  historyRoutes.delete(id);
  if (entry.expires <= Date.now()) return void 0;
  return entry.route;
}

// src/sidebar-terminal.ts
var WINDOWS_SHELLS2 = /* @__PURE__ */ new Set(["cmd", "powershell", "pwsh"]);
var LOGIN_SHELLS = /* @__PURE__ */ new Set(["bash", "zsh", "fish"]);
var nextPid = 1;
function isSidebarTerminal(spec) {
  return spec.terminalType === "xterm-256color" && spec.shellActivity === true;
}
function environmentPrefix(env) {
  const assignments = Object.entries(env ?? {}).map(([key, value]) => {
    if (!ENV_NAME.test(key)) throw new Error(`refusing terminal environment name ${key}`);
    return `${key}=${shQuote(value)}`;
  });
  return assignments.length > 0 ? `env ${assignments.join(" ")} ` : "";
}
function confineTerminalCwd(argv, remoteCwd) {
  if (argv[0] !== "bwrap") return argv;
  const separator = argv.indexOf("--");
  if (separator < 0) return argv;
  const at = argv.lastIndexOf("--chdir", separator);
  const out = [...argv];
  if (at >= 0 && at + 1 < separator) out[at + 1] = remoteCwd;
  else out.splice(separator, 0, "--chdir", remoteCwd);
  return out;
}
function sidebarCommand(remoteCwd, argv, env) {
  const inner = `cd ${shQuote(remoteCwd)} && exec ${environmentPrefix(env)}${shJoin(argv)}`;
  return `sh -c ${shQuote(inner)}`;
}
var PTY_ID = /^[a-f0-9]{16}$/u;
var ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
var SIGKILL_REFUSED_CODE = 42;
var TERMINAL_SIGNAL = /^(?:SIGINT|SIGTERM|SIGKILL|SIGTSTP|SIGHUP)$/u;
var PROBE_MARK = /^DSHPROBE[a-f0-9]{16}$/u;
var PTY_DIR = '"$HOME"/.dsh-permission-remote/pty';
function assertPtyId(id) {
  if (!PTY_ID.test(id)) throw new Error("terminal pid file id is not a 16-digit hex string");
}
function ptyFile(id) {
  assertPtyId(id);
  return `${PTY_DIR}/${id}.pid`;
}
function modelTerminalCommand(remoteCwd, argv, env, id) {
  if (argv.length === 0) throw new Error("terminal is missing a command");
  const prefix = environmentPrefix(env);
  const file = ptyFile(id);
  const record = `pid=$$; started=$(TZ=UTC LC_ALL=C ps -o lstart= -p "$pid" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'); [ -n "$started" ] || exit 1; printf '%s\\n' "$pid" "$started" > ${file}`;
  const inner = `cd ${shQuote(remoteCwd)} || exit 1; mkdir -p -- ${PTY_DIR} || exit 1; ${record}; exec ${prefix}${shJoin(argv)}`;
  return `sh -c ${shQuote(inner)}`;
}
function recordedProcess(file) {
  return `rec=$(cat ${file} 2>/dev/null) || exit 1; pid=$(printf '%s\\n' "$rec" | head -n 1); started=$(printf '%s\\n' "$rec" | tail -n +2); [ -n "$pid" ] && [ "$started" != "$pid" ] || exit 1; now=$(TZ=UTC LC_ALL=C ps -o lstart= -p "$pid" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'); [ -n "$now" ] && [ "$now" = "$started" ] || exit 1`;
}
function foregroundProbeCommand(id) {
  return `${recordedProcess(ptyFile(id))}; tpgid=$(ps -o tpgid= -p "$pid" | tr -d '[:space:]'); case $tpgid in ''|0|*[!0-9]*) exit 1 ;; esac; printf '%s\\n' "$tpgid"`;
}
function signalProbeCommand(id, signal) {
  if (!TERMINAL_SIGNAL.test(signal)) throw new Error(`refusing terminal signal ${signal}`);
  const killName = signal.slice("SIG".length);
  const guard = signal === "SIGKILL" ? ` if [ "$target" = "$pid" ]; then printf '%s\\n' 'refusing to SIGKILL the terminal shell; terminate the terminal session instead' >&2; exit ${SIGKILL_REFUSED_CODE}; fi;` : "";
  const onMiss = signal === "SIGINT" ? ` || { printf '%s\\n' "$target"; exit 0; }` : " || exit 1";
  return `${recordedProcess(ptyFile(id))}; target=$(ps -o tpgid= -p "$pid" | tr -d '[:space:]'); case $target in ''|0|*[!0-9]*) target=$(ps -o pgid= -p "$pid" | tr -d '[:space:]') ;; esac; case $target in ''|0|*[!0-9]*) target=$pid ;; esac;${guard} kill -s ${killName} -- "-$target"${onMiss}; printf '%s\\n' "$target"`;
}
function treeSignalCommand(id, signal) {
  if (!TERMINAL_SIGNAL.test(signal)) throw new Error(`refusing terminal signal ${signal}`);
  const killName = signal.slice("SIG".length);
  const list = `list=$(ps -A -o pid=,ppid= | awk -v root="$pid" '{ p=$1; pp=$2; parent[p]=pp; ids[p]=1 } END { for (p in ids) { cur=p; guard=0; while (cur+0 > 1 && guard < 64) { if (cur+0 == root+0) { if (p+0 != root+0) print p; break } cur=parent[cur]; guard++ } } }')`;
  return `${recordedProcess(ptyFile(id))}; ${list}; for child in $list; do kill -s ${killName} -- "$child" || true; done; kill -s ${killName} -- "$pid" || true; printf '%s\\n' "$pid"`;
}
function pidProbeCommand(id) {
  return `${recordedProcess(ptyFile(id))}; printf '%s\\n' "$pid"`;
}
function pidCleanupCommand(id) {
  return `rm -f ${ptyFile(id)}`;
}
function probeLoopScript(mark) {
  if (!PROBE_MARK.test(mark)) throw new Error("probe mark is not a DSHPROBE token");
  return `while IFS= read -r __dsh_line; do ( (eval "$__dsh_line"); __dsh_status=$?; printf '\\n${mark} %s\\n' "$__dsh_status" ); done`;
}
function probeShellCommand(mark) {
  return `sh -c ${shQuote(probeLoopScript(mark))}`;
}
var ProbeChannel = class {
  constructor(stream, mark) {
    this.stream = stream;
    this.mark = mark;
    if (!PROBE_MARK.test(mark)) throw new Error("probe mark is not a DSHPROBE token");
    stream.stdout.on("data", (chunk) => {
      this.buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.waiter?.();
    });
    const fail2 = () => {
      this.closed = true;
      this.waiter?.();
    };
    stream.stdout.on("end", fail2);
    stream.stdout.on("error", fail2);
  }
  buf = "";
  closed = false;
  /** Markers for commands whose caller gave up before their status arrived. */
  abandoned = 0;
  tail = Promise.resolve();
  waiter;
  exec(command, timeoutMs, signal) {
    if (command.includes("\n")) return Promise.reject(new Error("probe command must be one line"));
    const run = this.tail.then(() => this.once(command, timeoutMs, signal));
    this.tail = run.then(() => void 0, () => void 0);
    return run;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.stream.close();
    } catch {
    }
    this.waiter?.();
  }
  once(command, timeoutMs, signal) {
    if (this.closed) return Promise.reject(new Error("probe channel is closed"));
    if (signal?.aborted) return Promise.reject(abortError4(signal));
    return new Promise((resolve3, reject) => {
      const token = `
${this.mark} `;
      let settled = false;
      let sent = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this.waiter === take) this.waiter = void 0;
        if (error !== void 0) reject(error);
        else resolve3(value);
      };
      const onAbort = () => {
        if (sent) this.abandoned += 1;
        finish(abortError4(signal));
      };
      const timer = setTimeout(() => {
        finish(new Error("probe channel timed out"));
        this.close();
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      const take = () => {
        if (this.closed) {
          finish(new Error("probe channel is closed"));
          return;
        }
        while (this.abandoned > 0) {
          const stale = this.buf.indexOf(token);
          if (stale < 0) return;
          const staleRest = this.buf.slice(stale + token.length);
          const staleNewline = staleRest.indexOf("\n");
          if (staleNewline < 0) return;
          this.buf = staleRest.slice(staleNewline + 1);
          this.abandoned -= 1;
        }
        const at = this.buf.indexOf(token);
        if (at < 0) return;
        const rest = this.buf.slice(at + token.length);
        const nl = rest.indexOf("\n");
        if (nl < 0) return;
        const codeText = rest.slice(0, nl).trim();
        if (!/^-?[0-9]+$/u.test(codeText)) {
          this.buf = rest.slice(nl + 1);
          finish(new Error("probe channel returned a non-numeric status"));
          return;
        }
        const stdout = this.buf.slice(0, at);
        this.buf = rest.slice(nl + 1);
        finish(void 0, { code: Number(codeText), stdout });
      };
      this.waiter = take;
      take();
      if (settled) return;
      try {
        sent = true;
        this.stream.write(`${command}
`);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
        this.close();
      }
    });
  }
};
function shellKind(path5) {
  const base = path5.slice(Math.max(path5.lastIndexOf("/"), path5.lastIndexOf("\\")) + 1);
  return base.toLowerCase().replace(/\.exe$/u, "");
}
function shellArgs(kind) {
  if (WINDOWS_SHELLS2.has(kind)) return [];
  if (kind === "sh" || kind === "dash") return ["-i"];
  if (LOGIN_SHELLS.has(kind)) return ["-l", "-i"];
  return ["-i"];
}
function shellProbeCommand(candidates) {
  const checks = candidates.filter((candidate) => !WINDOWS_SHELLS2.has(shellKind(candidate))).map((candidate) => {
    const quoted = shQuote(candidate);
    return `p=$(command -v ${quoted} 2>/dev/null) || true; if [ -n "$p" ]; then printf 'HAVE %s\\n' "$p"; fi`;
  });
  return [`printf 'SHELL %s\\n' "$SHELL"`, ...checks].join("; ");
}
function parseShellProbe(text2, label) {
  const shells = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (path5) => {
    if (!path5.startsWith("/")) return;
    const kind = shellKind(path5);
    if (kind.length === 0 || WINDOWS_SHELLS2.has(kind) || seen.has(kind)) return;
    seen.add(kind);
    shells.push({ path: path5, name: `${label} \xB7 ${kind}`, args: shellArgs(kind) });
  };
  for (const line of text2.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("SHELL ")) add(trimmed.slice("SHELL ".length).trim());
    else if (trimmed.startsWith("HAVE ")) add(trimmed.slice("HAVE ".length).trim());
  }
  return shells;
}
function installSidebarBridge(ctx, core, terminalReady) {
  const terminalService = ctx.get("terminalController");
  const directoryService = ctx.get("workingDirectory");
  if (terminalService == null || directoryService == null) {
    ctx.logger?.warn("[@dsh-permission-remote] sidebar bridge is missing terminalController or workingDirectory");
    return void 0;
  }
  const terminal = unwrap(terminalService);
  const directories = directoryService;
  if (Object.hasOwn(terminal, "shells") || Object.hasOwn(terminal, "create") || Object.hasOwn(terminal, "spawn")) {
    ctx.logger?.warn("[@dsh-permission-remote] sidebar bridge already installed");
    return void 0;
  }
  const originalShells = terminal.shells.bind(terminal);
  const originalCreate = terminal.create.bind(terminal);
  const spawnSession = terminal.spawn;
  const originalSessionSpawn = typeof spawnSession === "function" ? spawnSession.bind(terminal) : void 0;
  if (originalSessionSpawn !== void 0) {
    const arity = originalSessionSpawn.length;
    if (arity !== 4 && arity !== 5) {
      ctx.logger?.warn(`[@dsh-permission-remote] terminal.spawn has ${arity} parameters; expected 4 (rc.1) or 5 (rc.2); forwarding arguments verbatim`);
    }
  }
  const requireRemoteTerminalReady = (route) => {
    if (route === void 0 || terminalReady()) return;
    throw new Error("remote terminal is not ready: the terminal spawn bridge is not installed; refusing to fall back to the local PTY");
  };
  terminal.shells = async (agent, signal) => {
    const opSignal = signal ?? new AbortController().signal;
    signal?.throwIfAborted();
    const route = sessionRoute(directories, agent);
    if (route === void 0) return originalShells(agent, opSignal);
    return core.loadShells(route.hostId, shellCandidatesOf(terminal));
  };
  terminal.create = async (agent, request, signal) => {
    const route = sessionRoute(directories, agent);
    requireRemoteTerminalReady(route);
    const opSignal = signal ?? new AbortController().signal;
    if (route !== void 0 && typeof request.shellPath === "string" && request.shellPath.length > 0) {
      const shells = await terminal.shells(agent, opSignal);
      if (!shells.some((shell) => shell.path === request.shellPath)) {
        const fallback = shells[0];
        if (fallback === void 0) throw new Error("no interactive shell found on the remote host");
        request = { ...request, shellPath: fallback.path };
      }
    }
    if (route === void 0) return originalCreate(agent, request, opSignal);
    return runRemoteTerminal(route, () => originalCreate(agent, request, opSignal));
  };
  if (originalSessionSpawn !== void 0) {
    terminal.spawn = async (...args) => {
      const agent = args[0];
      const route = sessionRoute(directories, agent);
      requireRemoteTerminalReady(route);
      await materializeRemotePlaceholder(directories, agent);
      if (route === void 0) return originalSessionSpawn(...args);
      const id = typeof args[2] === "string" ? args[2] : args[2]?.id;
      if (typeof id === "string") rememberTerminalHistory(id, route);
      return runRemoteTerminal(route, () => originalSessionSpawn(...args));
    };
  }
  return () => {
    Reflect.deleteProperty(terminal, "shells");
    Reflect.deleteProperty(terminal, "create");
    Reflect.deleteProperty(terminal, "spawn");
  };
}
function installTerminalSpawnBridge(ctx, core) {
  const subprocessService = ctx.get("subprocess");
  if (subprocessService == null) {
    ctx.logger?.warn("[@dsh-permission-remote] terminal spawn bridge is missing subprocess");
    return void 0;
  }
  const subprocess = unwrap(subprocessService);
  if (Object.hasOwn(subprocess, "spawnTerminal")) {
    ctx.logger?.warn("[@dsh-permission-remote] terminal spawn bridge already installed");
    return void 0;
  }
  const runtimeSpawn = subprocess.spawnTerminal;
  if (typeof runtimeSpawn !== "function") {
    throw new Error("[@dsh-permission-remote] the installed DSH subprocess service has no spawnTerminal(); run `npm run check:upstream` against this DSH install");
  }
  const originalSpawn = runtimeSpawn.bind(subprocess);
  subprocess.spawnTerminal = async (spec) => {
    const route = routeByCwd(spec.cwd);
    if (route.kind !== "remote") return originalSpawn(spec);
    core.requireHost(route.hostId);
    const sessionId = spec.env?.DSH_SESSION_ID;
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      throw new Error("refusing remote terminal: the spawn request does not carry DSH_SESSION_ID");
    }
    if (core.allowsRemoteSession === void 0 || !core.allowsRemoteSession(sessionId, route.hostId)) {
      throw new Error(`refusing to use ${route.remoteCwd} on SSH host ${route.hostId}: this session was not opened on that host. Open the workspace from the list.`);
    }
    if (isSidebarTerminal(spec)) return openRemoteTerminal(core, route, spec);
    return openModelTerminal(core, route, spec);
  };
  return () => {
    Reflect.deleteProperty(subprocess, "spawnTerminal");
    closeSharedProbes();
  };
}
var sharedProbes = /* @__PURE__ */ new Map();
function closeSharedProbes(hostId) {
  const entries = hostId === void 0 ? [...sharedProbes.values()] : [sharedProbes.get(hostId)].filter((entry) => entry !== void 0);
  if (hostId === void 0) sharedProbes.clear();
  else sharedProbes.delete(hostId);
  for (const entry of entries) {
    entry.channel?.close();
    entry.opening?.then((value) => value.close()).catch(() => void 0);
  }
}
function probeExecutor(core, host, secret) {
  const oneShot = (command, timeout, signal) => core.pool.exec(host, secret, command, timeout, signal);
  const opener = core.pool.openEval;
  if (opener === void 0) {
    return { exec: oneShot, oneShot };
  }
  const entry = sharedProbes.get(host.id) ?? {};
  sharedProbes.set(host.id, entry);
  const open6 = () => {
    if (entry.channel !== void 0) return Promise.resolve(entry.channel);
    if (entry.opening !== void 0) return entry.opening;
    const mark = `DSHPROBE${randomBytes5(8).toString("hex")}`;
    const started = opener.bind(core.pool)(host, secret, probeShellCommand(mark)).then((stream) => {
      const channel = new ProbeChannel(stream, mark);
      if (entry.opening === started) {
        entry.channel = channel;
        entry.opening = void 0;
      }
      return channel;
    }, (error) => {
      if (entry.opening === started) entry.opening = void 0;
      throw error;
    });
    entry.opening = started;
    return started;
  };
  return {
    async exec(command, timeout, signal) {
      const active2 = await open6();
      try {
        return await active2.exec(command, timeout, signal);
      } catch (error) {
        const cancelled = signal?.aborted === true || error instanceof Error && error.name === "AbortError";
        if (entry.channel === active2 && !cancelled) {
          entry.channel = void 0;
          if (sharedProbes.get(host.id) === entry) sharedProbes.delete(host.id);
          active2.close();
        }
        throw error;
      }
    },
    oneShot,
    // The probe shell is host-scoped; bridge removal closes it. A terminal
    // handle finishing must not close a shell another terminal is using.
    close() {
    }
  };
}
async function materializeRemotePlaceholder(directories, agent) {
  if (agent.session === void 0) return;
  let cwd;
  try {
    cwd = directories.get(agent.session);
  } catch {
    return;
  }
  if (routeByCwd(cwd).kind !== "remote") return;
  await mkdir6(cwd, { recursive: true }).catch(() => void 0);
}
async function openRemoteTerminal(core, route, spec) {
  if (spec.argv.length === 0) throw new Error("sidebar terminal is missing a shell");
  const host = core.requireHost(route.hostId);
  const opened = await core.pool.openPty(host, await core.secret(host), {
    command: sidebarCommand(route.remoteCwd, confineTerminalCwd(spec.argv, route.remoteCwd), spec.env),
    term: spec.terminalType,
    cols: spec.cols,
    rows: spec.rows,
    signal: spec.signal
  });
  return new SshTerminalHandle(opened.channel, opened.onTransportClosed);
}
var PID_WAIT_MS = 1e3;
var PROBE_TIMEOUT_MS = 5e3;
async function openModelTerminal(core, route, spec) {
  if (spec.argv.length === 0) throw new Error("terminal is missing a command");
  const id = randomBytes5(8).toString("hex");
  const host = core.requireHost(route.hostId);
  const secret = await core.secret(host);
  const opened = await core.pool.openPty(host, secret, {
    command: modelTerminalCommand(route.remoteCwd, confineTerminalCwd(spec.argv, route.remoteCwd), spec.env, id),
    term: spec.terminalType,
    cols: spec.cols,
    rows: spec.rows,
    signal: spec.signal
  });
  const handle = new ModelTerminalHandle(opened.channel, opened.onTransportClosed, id, spec.graceMs ?? 3e3, probeExecutor(core, host, secret));
  try {
    await handle.capturePid(spec.signal);
  } catch (error) {
    await handle.terminate().catch(() => void 0);
    throw error;
  }
  return handle;
}
function sessionRoute(directories, agent) {
  if (agent.session === void 0) return void 0;
  let cwd;
  try {
    cwd = directories.get(agent.session);
  } catch {
    return void 0;
  }
  const route = routeByCwd(cwd);
  return route.kind === "remote" ? route : void 0;
}
function shellCandidatesOf(terminal) {
  const listed = terminal.config?.shellCandidates;
  if (listed === void 0 || listed.length === 0) return ["zsh", "bash", "fish", "sh"];
  return listed;
}
function unwrap(service) {
  const branded = service;
  return branded[symbols.original] ?? service;
}
var SshTerminalHandle = class {
  constructor(channel, onTransportClosed) {
    this.channel = channel;
    this.pid = nextPid;
    nextPid += 1;
    this.output = new PassThrough2();
    this.done = new Promise((resolve3, reject) => {
      this.resolveDone = resolve3;
      this.rejectDone = reject;
    });
    this.stopTransport = onTransportClosed((error) => this.finish(error));
    this.output.on("drain", () => this.resume());
    channel.on("data", (chunk) => this.push(chunk));
    channel.stderr?.on("data", (chunk) => this.push(chunk));
    channel.on("close", (code, signal) => {
      this.exitCode = typeof code === "number" ? code : null;
      this.exitSignal = nodeSignal(signal);
      this.finish(null);
    });
  }
  pid;
  output;
  done;
  settled = false;
  exitCode = null;
  exitSignal = null;
  revision = 0;
  pending = /* @__PURE__ */ new Set();
  /** Writes blocked on `drain`. A dead connection must release them or `terminate` never returns. */
  wakeups = [];
  /** The channel is paused because the screen consumer is behind. */
  paused = false;
  stopTransport = () => void 0;
  resolveDone = () => void 0;
  rejectDone = () => void 0;
  write(data) {
    return this.track(new Promise((resolve3, reject) => {
      if (this.settled) {
        reject(new Error("terminal is closed"));
        return;
      }
      this.revision += 1;
      let accepted = true;
      try {
        accepted = this.channel.write(data);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (accepted !== false || this.channel.once === void 0) {
        resolve3();
        return;
      }
      let finished = false;
      const settle = (error) => {
        if (finished) return;
        finished = true;
        if (error === void 0) resolve3();
        else reject(error);
      };
      this.channel.once("drain", () => settle());
      this.wakeups.push(() => settle(new Error("terminal is closed")));
      if (this.settled) settle(new Error("terminal is closed"));
    }));
  }
  resize(cols, rows) {
    return this.track(Promise.resolve().then(() => {
      if (this.settled) throw new Error("terminal is closed");
      this.revision += 1;
      this.channel.setWindow(rows, cols, 0, 0);
    }));
  }
  inspectForeground() {
    return Promise.resolve(void 0);
  }
  inspectActivity() {
    return Promise.resolve({ state: "unknown", revision: this.revision });
  }
  signalForeground(signal) {
    return this.track(Promise.resolve().then(() => {
      if (this.settled) throw new Error("terminal is closed");
      this.channel.signal(signal);
      return this.pid;
    }));
  }
  /**
   * Close the channel first, then wait for in-flight calls.
   *
   * A remote program that never reads stdin (`sleep`, a stopped job, a pager)
   * leaves the channel window full, so `write` parks on `drain` indefinitely.
   * `close()` is the only thing that can release it: it ends the channel, the
   * `close` event runs `finish`, and `finish` wakes every blocked write. Waiting
   * on `pending` first would deadlock against that.
   */
  async terminate() {
    try {
      this.channel.close();
    } catch (error) {
      this.finish(error instanceof Error ? error : new Error(String(error)));
    }
    await Promise.allSettled([...this.pending]);
    await this.done.then(() => void 0, () => void 0);
  }
  /**
   * Forward bytes, pausing the channel while the screen consumer is behind.
   *
   * `output` is read by the controller's headless emulator. A `PassThrough`
   * nobody drains would buffer without bound — one `yes` or `journalctl -f`
   * fills it in seconds — so the channel is paused until `drain`, exactly as the
   * local provider does.
   */
  push(chunk) {
    if (this.settled || this.output.writableEnded) return;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    if (!this.output.write(bytes) && !this.paused && !this.settled) {
      this.paused = true;
      this.channel.pause?.();
    }
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (!this.settled) this.channel.resume?.();
  }
  track(work) {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work)).catch(() => void 0);
    return work;
  }
  /** End the screen stream first, then settle `done`, exactly once. */
  finish(error) {
    if (this.settled) return;
    this.settled = true;
    this.stopTransport();
    if (!this.output.writableEnded) this.output.end();
    const wakeups = this.wakeups.splice(0);
    for (const wake of wakeups) wake();
    if (error === null) this.resolveDone({ exitCode: this.exitCode, signal: this.exitSignal });
    else this.rejectDone(error);
  }
};
var ModelTerminalHandle = class {
  constructor(channel, onTransportClosed, id, graceMs, probe, pidWaitMs = PID_WAIT_MS) {
    this.id = id;
    this.graceMs = graceMs;
    this.probe = probe;
    this.pidWaitMs = pidWaitMs;
    this.screen = new SshTerminalHandle(channel, onTransportClosed);
    this.output = this.screen.output;
    this.done = this.screen.done;
    const dropPidFile = () => {
      const cleanup = this.probe.oneShot ?? this.probe.exec;
      void cleanup(pidCleanupCommand(this.id), PROBE_TIMEOUT_MS).catch(() => void 0);
    };
    const dropProbe = () => this.probe.close?.();
    void this.done.then(() => {
      dropPidFile();
      dropProbe();
    }, () => {
      dropPidFile();
      dropProbe();
    });
  }
  output;
  done;
  remotePid = 0;
  screen;
  get pid() {
    return this.remotePid;
  }
  write(data) {
    return this.screen.write(data);
  }
  resize(cols, rows) {
    return this.screen.resize(cols, rows);
  }
  inspectActivity() {
    return this.screen.inspectActivity();
  }
  /**
   * Read the pid file. A transport failure rejects immediately. A missing
   * file is retried until the deadline, then rejected: pid 0 would be
   * published to `terminal_list` as a real process.
   */
  async capturePid(signal) {
    const deadline = Date.now() + this.pidWaitMs;
    let lastError = "";
    for (; ; ) {
      signal?.throwIfAborted();
      const capture = this.probe.oneShot ?? this.probe.exec;
      const result = await capture(pidProbeCommand(this.id), PROBE_TIMEOUT_MS, signal);
      const pid = result.code === 0 ? positiveInteger(result.stdout) : void 0;
      if (pid !== void 0) {
        this.remotePid = pid;
        return;
      }
      if (result.code !== 0 && typeof result.stderr === "string") {
        lastError = result.stderr.trim();
      }
      if (Date.now() >= deadline) {
        throw new Error(`terminal pid file was not written${lastError.length > 0 ? `: ${lastError}` : ""}`);
      }
      await delay(50, signal);
    }
  }
  async inspectForeground() {
    const group = await this.readNumber(foregroundProbeCommand(this.id));
    if (group === void 0) return void 0;
    return { processGroupId: group, inputWaiting: false };
  }
  async signalForeground(signal) {
    const result = await this.probeResult(signalProbeCommand(this.id, signal));
    if (result?.code === SIGKILL_REFUSED_CODE) {
      throw new Error("refusing to SIGKILL the terminal shell; terminate the terminal session instead");
    }
    const group = result?.code === 0 ? positiveInteger(result.stdout) : void 0;
    if (group !== void 0) return group;
    if (signal === "SIGINT" && this.remotePid > 0) return this.remotePid;
    throw new Error("terminal foreground group is not visible");
  }
  /**
   * SIGTERM the recorded process and its remaining descendants, wait out the
   * grace, then SIGKILL and close the channel. Closing the channel is the
   * fallback: sshd sends SIGHUP to the foreground group when the pty goes
   * away. A descendant that has already left the tree is not visible here.
   */
  async terminate() {
    await this.signalTree("SIGTERM");
    if (this.graceMs > 0) {
      await Promise.race([
        this.screen.done.then(() => void 0, () => void 0),
        delay(this.graceMs)
      ]);
    }
    await this.signalTree("SIGKILL");
    await this.screen.terminate();
    await this.readNumber(pidCleanupCommand(this.id), void 0, true).catch(() => void 0);
  }
  async signalTree(signal) {
    await this.readNumber(treeSignalCommand(this.id, signal), void 0, true).catch(() => void 0);
  }
  async probeResult(command, signal) {
    try {
      const exec = this.probe.oneShot ?? this.probe.exec;
      return await exec(command, PROBE_TIMEOUT_MS, signal);
    } catch {
      return void 0;
    }
  }
  async readNumber(command, signal, oneShot = false) {
    let result;
    try {
      const exec = oneShot && this.probe.oneShot !== void 0 ? this.probe.oneShot : this.probe.exec;
      result = await exec(command, PROBE_TIMEOUT_MS, signal);
    } catch {
      return void 0;
    }
    if (result.code !== 0) return void 0;
    return positiveInteger(result.stdout);
  }
};
function positiveInteger(stdout) {
  const line = stdout.split("\n").map((item) => item.trim()).find((item) => item.length > 0);
  if (line === void 0 || !/^[0-9]+$/u.test(line)) return void 0;
  const value = Number(line);
  if (!Number.isSafeInteger(value) || value <= 0) return void 0;
  return value;
}
function delay(ms, signal) {
  return new Promise((resolve3, reject) => {
    if (signal?.aborted) {
      reject(abortError4(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve3();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError4(signal));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function abortError4(signal) {
  return signal.reason instanceof Error ? signal.reason : new Error("The operation was aborted");
}
function nodeSignal(signal) {
  if (signal == null || signal.length === 0) return null;
  const name2 = signal.startsWith("SIG") ? signal : `SIG${signal}`;
  if (!/^SIG[A-Z0-9]+$/u.test(name2)) return null;
  return name2;
}

// src/remote-world.ts
import { AsyncLocalStorage as AsyncLocalStorage2 } from "node:async_hooks";
import { randomBytes as randomBytes6 } from "node:crypto";
import { appendFileSync, mkdtempSync, readdirSync, rmdirSync, rmSync as rmSync2, statSync } from "node:fs";
import { tmpdir as tmpdir3 } from "node:os";
import { basename as basename3, join as join9, posix as posix10, resolve as resolvePath2 } from "node:path";
import { Duplex, PassThrough as PassThrough3 } from "node:stream";
import { symbols as symbols2 } from "@deepseek-ai/cordis";
import {
  SandboxUnavailableError as SandboxUnavailableError3
} from "@deepseek-ai/dsh-sandbox";
var remoteWorldContext = new AsyncLocalStorage2();
var PTC_AUTH_ACK = "__DSH_PTC_AUTH_OK__";
var PTC_AUTH_TIMEOUT_MS = 1e4;
var WORLD_MARK = Symbol.for("dsh-permission-remote.remote-world");
function unwrap2(service) {
  if (typeof service !== "object" || service === null) return void 0;
  const branded = service;
  return branded[symbols2.original] ?? service;
}
function ownMethod(service, name2, fallback) {
  const value = service[name2];
  return typeof value === "function" ? value : fallback;
}
var ControlBridge = class extends Duplex {
  remote;
  pending = [];
  paused = false;
  _read() {
    if (this.paused) {
      this.paused = false;
      this.remote?.resume();
    }
  }
  _write(chunk, encoding, callback) {
    if (this.remote === void 0) {
      this.pending.push({ chunk, encoding, callback });
      return;
    }
    this.remote.write(chunk, encoding, callback);
  }
  _final(callback) {
    try {
      this.remote?.end();
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  }
  _destroy(error, callback) {
    try {
      this.remote?.destroy();
    } catch {
    }
    callback(error);
  }
  attach(remote) {
    this.remote = remote;
    remote.on("data", (chunk) => {
      if (!this.push(chunk)) {
        this.paused = true;
        remote.pause();
      }
    });
    remote.on("end", () => this.push(null));
    remote.on("close", () => this.destroy());
    remote.on("error", (error) => this.destroy(error));
    const pending = this.pending.splice(0);
    for (const item of pending) remote.write(item.chunk, item.encoding ?? "utf8", item.callback);
  }
  fail(error) {
    this.destroy(error);
  }
};
var EMPTY_READER = {
  readFrom: () => ({ text: "", lossy: false, nextOffset: 0 })
};
function emptyCollected() {
  return { stdout: EMPTY_READER, stderr: EMPTY_READER };
}
var RemotePtcHandle = class {
  stdin = void 0;
  stdout;
  stderr;
  control;
  collected;
  done;
  world;
  spec;
  transport;
  exec;
  forward;
  settled = false;
  terminated = false;
  resolveDone = () => void 0;
  rejectDone = () => void 0;
  token = randomBytes6(16).toString("hex");
  socketPath;
  handshakeTimer;
  stderrDecoder = new TextDecoder();
  stderrBuffer = "";
  ready = false;
  constructor(world, spec, transport) {
    this.world = world;
    this.spec = spec;
    this.transport = transport;
    this.stdout = new PassThrough3();
    this.stderr = new PassThrough3();
    this.control = new ControlBridge();
    this.collected = emptyCollected();
    this.done = new Promise((resolve3, reject) => {
      this.resolveDone = resolve3;
      this.rejectDone = reject;
    });
    const tempRoot = world.status.roots.userTmp.length > 0 ? world.status.roots.userTmp : world.status.roots.tmp.length > 0 ? world.status.roots.tmp : "/tmp";
    this.socketPath = posix10.join(tempRoot, `dsh-ptc-${randomBytes6(8).toString("hex")}`, "run.sock");
    void this.start();
  }
  clearHandshakeTimer() {
    if (this.handshakeTimer !== void 0) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = void 0;
    }
  }
  flushStderr() {
    const tail = this.stderrDecoder.decode();
    if (this.stderrBuffer.length > 0) {
      this.stderr.write(this.stderrBuffer);
      this.stderrBuffer = "";
    }
    if (tail.length > 0) this.stderr.write(tail);
  }
  fail(error) {
    if (this.settled) return;
    this.settled = true;
    this.clearHandshakeTimer();
    this.rejectHandshake?.(error);
    this.rejectHandshake = void 0;
    this.stdout.end();
    this.flushStderr();
    this.stderr.end();
    this.control.fail(error);
    this.forward?.destroy();
    this.exec?.close();
    this.rejectDone(error);
  }
  finish(result) {
    if (this.settled) return;
    this.settled = true;
    this.clearHandshakeTimer();
    if (!this.ready) {
      this.rejectHandshake?.(new Error("PTC worker exited before the control-channel handshake"));
      this.rejectHandshake = void 0;
    }
    this.stdout.end();
    this.flushStderr();
    this.stderr.end();
    this.control.destroy();
    this.forward?.destroy();
    this.resolveDone({
      exitCode: result.code,
      signal: result.signal
    });
  }
  async start() {
    try {
      const argv = this.spec.argv.map((value, index) => index === 0 ? this.remoteExecutable(value) : value);
      const shimCommand = shJoin([
        this.world.remoteNodePath,
        this.world.shimRemotePath,
        this.socketPath,
        this.world.remoteCwd,
        "--",
        ...argv
      ]);
      this.exec = await this.transport.exec(this.world.host, this.world.secret, shimCommand, this.spec.signal);
      if (this.terminated || this.settled) {
        this.exec.close();
        return;
      }
      this.handshakeTimer = setTimeout(() => this.fail(new Error("PTC shim did not print a control-channel handshake")), 1e4);
      this.exec.stdout.on("data", (chunk) => {
        if (!this.settled) this.stdout.write(chunk);
      });
      this.exec.stderr.on("data", (chunk) => this.consumeStderr(chunk));
      this.exec.write(`${this.token}
`);
      this.exec.done.then(
        (result) => this.finish(result),
        (error) => this.fail(error instanceof Error ? error : new Error(String(error)))
      );
      const endpoint = await this.waitForHandshake();
      if (this.terminated || this.settled) {
        this.clearHandshakeTimer();
        return;
      }
      this.clearHandshakeTimer();
      let forward;
      let usedTcp = endpoint.unixPath === void 0;
      if (endpoint.unixPath !== void 0) {
        try {
          forward = await this.transport.forwardOutStreamLocal(this.world.host, this.world.secret, endpoint.unixPath, this.spec.signal);
        } catch (error) {
          if (endpoint.tcpPort === void 0) throw error;
          usedTcp = true;
        }
      }
      if (forward === void 0 && endpoint.tcpPort !== void 0) {
        forward = await this.transport.forwardOutTcp(this.world.host, this.world.secret, "127.0.0.1", endpoint.tcpPort, this.spec.signal);
        usedTcp = true;
      }
      if (forward === void 0) throw new Error("PTC shim reported no usable forwarding endpoint");
      this.forward = forward;
      if (this.terminated || this.settled) {
        forward.destroy();
        return;
      }
      if (usedTcp) {
        forward.write(`__DSH_PTC_AUTH__ ${this.token}
`);
        await this.waitForAuthAck(forward);
        if (this.terminated || this.settled) {
          forward.destroy();
          return;
        }
      }
      this.control.attach(forward);
      forward.resume();
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }
  remoteExecutable(value) {
    if (value === this.world.resolvedLocalExecutable || value === this.world.launchExecutable || value === process.execPath) {
      return this.world.remoteNodePath;
    }
    return value;
  }
  consumeStderr(chunk) {
    this.stderrBuffer += this.stderrDecoder.decode(chunk, { stream: true });
    let newline = this.stderrBuffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.stderrBuffer.slice(0, newline).replace(/\r$/u, "");
      this.stderrBuffer = this.stderrBuffer.slice(newline + 1);
      const parts = line.trim().split(/\s+/u);
      if (!this.ready && parts[0] === "__DSH_PTC_READY__" && parts[1] !== void 0) {
        const unix = parts.slice(2).find((value) => value.startsWith("unix:"));
        const tcp = parts.slice(2).find((value) => value.startsWith("tcp:"));
        if (unix !== void 0 || tcp !== void 0) {
          this.ready = true;
          this.handshake = {
            token: parts[1],
            ...unix === void 0 ? {} : { unixPath: unix.slice(5) },
            ...tcp === void 0 ? {} : { tcpPort: Number(tcp.slice(4).split(":").at(-1)) }
          };
          this.resolveHandshake?.();
          this.resolveHandshake = void 0;
        } else {
          this.stderr.write(`${line}
`);
        }
      } else {
        this.stderr.write(`${line}
`);
      }
      newline = this.stderrBuffer.indexOf("\n");
    }
  }
  handshake;
  resolveHandshake;
  rejectHandshake;
  async waitForHandshake() {
    if (this.handshake === void 0) {
      if (this.settled) throw new Error("PTC worker exited before the control-channel handshake");
      await new Promise((resolve3, reject) => {
        this.resolveHandshake = resolve3;
        this.rejectHandshake = reject;
      });
    }
    if (this.handshake === void 0) throw new Error("PTC shim handshake disappeared");
    if (this.handshake.token !== this.token) throw new Error("PTC shim handshake token did not match");
    if (this.handshake.unixPath === void 0 && this.handshake.tcpPort === void 0) {
      throw new Error("PTC shim handshake had no forwarding endpoint");
    }
    return {
      ...this.handshake.unixPath === void 0 ? {} : { unixPath: this.handshake.unixPath },
      ...this.handshake.tcpPort === void 0 ? {} : { tcpPort: this.handshake.tcpPort }
    };
  }
  /**
   * Wait for the shim to acknowledge the TCP auth line before the host starts
   * writing control frames. Without this barrier a TCP read can contain the
   * auth line and the first frame together; the shim cannot hand buffered
   * Node.js bytes to the child's duplicated fd 7.
   */
  waitForAuthAck(forward) {
    return new Promise((resolve3, reject) => {
      let buffer = "";
      let done = false;
      let timer;
      const cleanup = () => {
        forward.off("data", onData);
        forward.off("error", onError);
        this.spec.signal?.removeEventListener("abort", onAbort);
        if (timer !== void 0) clearTimeout(timer);
      };
      const finish = (error) => {
        if (done) return;
        done = true;
        cleanup();
        if (error === void 0) {
          forward.pause();
          resolve3();
        } else {
          reject(error);
        }
      };
      const onAbort = () => finish(new Error("PTC TCP authentication was aborted"));
      const onError = (error) => finish(error);
      const onData = (chunk) => {
        buffer += chunk.toString();
        const newline = buffer.indexOf("\n");
        if (newline === -1) {
          if (buffer.length > 4096) finish(new Error("PTC TCP authentication acknowledgement was too long"));
          return;
        }
        const line = buffer.slice(0, newline).replace(/\r$/u, "");
        if (line !== PTC_AUTH_ACK) {
          finish(new Error("PTC shim rejected the TCP authentication token"));
          return;
        }
        const rest = buffer.slice(newline + 1);
        if (rest.length > 0) forward.unshift(Buffer.from(rest));
        finish();
      };
      forward.on("data", onData);
      forward.once("error", onError);
      if (this.spec.signal?.aborted === true) {
        onAbort();
        return;
      }
      this.spec.signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => finish(new Error("PTC shim did not acknowledge the TCP authentication token")), PTC_AUTH_TIMEOUT_MS);
    });
  }
  terminate() {
    if (this.settled) return;
    this.terminated = true;
    if (this.exec !== void 0) {
      this.exec.close();
      this.forward?.destroy();
      return;
    }
    this.settled = true;
    this.clearHandshakeTimer();
    const error = new Error("PTC worker terminated before the SSH channel was opened");
    this.rejectHandshake?.(error);
    this.rejectHandshake = void 0;
    this.stdout.end();
    this.stderr.end();
    this.control.fail(error);
    this.resolveDone({ exitCode: null, signal: "SIGKILL" });
  }
  waitForExit() {
    return this.done.then(() => true, () => false);
  }
};
var spillDirectory;
var spillCounter = 0;
var exitCleanupRegistered = false;
function sharedSpillDirectory() {
  if (spillDirectory === void 0) {
    spillDirectory = mkdtempSync(join9(tmpdir3(), "dsh-remote-spill-"));
    if (!exitCleanupRegistered) {
      exitCleanupRegistered = true;
      process.once("exit", () => {
        disposeSpillDirectory();
      });
    }
  }
  return spillDirectory;
}
var SPILL_KEEP_FILES = 64;
var SPILL_KEEP_BYTES = 256 * 1024 * 1024;
function pruneSpillDirectory(directory = sharedSpillDirectory(), keep, limits = { files: SPILL_KEEP_FILES, bytes: SPILL_KEEP_BYTES }) {
  let names;
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  const entries = [];
  for (const name2 of names) {
    if (!name2.startsWith("stream-")) continue;
    try {
      const path5 = join9(directory, name2);
      const info = statSync(path5);
      if (info.isFile()) entries.push({ path: path5, size: info.size, mtimeMs: info.mtimeMs, keep: path5 === keep });
    } catch {
    }
  }
  entries.sort((left, right) => left.mtimeMs - right.mtimeMs);
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  while (entries.length > limits.files || total > limits.bytes) {
    const index = entries.findIndex((entry) => !entry.keep);
    if (index === -1) break;
    const [oldest] = entries.splice(index, 1);
    try {
      rmSync2(oldest.path, { force: true });
      total -= oldest.size;
    } catch {
    }
  }
}
function removeEmptySpillDirectory(directory) {
  try {
    rmdirSync(directory);
    return true;
  } catch {
    return false;
  }
}
function disposeSpillDirectory(directory = spillDirectory) {
  if (directory === spillDirectory) spillDirectory = void 0;
  if (directory === void 0) return;
  removeEmptySpillDirectory(directory);
}
var CollectedStream = class {
  retained = Buffer.alloc(0);
  seenBytes = 0;
  maxBytes;
  spillMax;
  spillPath;
  spillBytes = 0;
  /**
   * Set once the spill can no longer hold the COMPLETE stream (cap exceeded or
   * a write failed). A spill is never reopened: re-seeding a fresh file from
   * the already-truncated tail would advertise a partial stream as the full
   * one, which is worse than reporting no spill path at all.
   */
  spillDisabled;
  constructor(maxBytes, spill) {
    this.maxBytes = Math.max(1, maxBytes);
    this.spillMax = spill === void 0 ? void 0 : Math.max(1, spill.maxBytes);
    this.spillDisabled = this.spillMax === void 0 || this.spillMax <= this.maxBytes;
  }
  discardSpill() {
    if (this.spillPath !== void 0) {
      try {
        rmSync2(this.spillPath, { force: true });
      } catch {
      }
    }
    this.spillPath = void 0;
    this.spillBytes = 0;
    this.spillDisabled = true;
  }
  /**
   * Open the spill file on first overflow. Every byte seen so far is still in
   * `retained` at this point, so the file starts with the complete stream.
   */
  openSpill() {
    try {
      const path5 = join9(sharedSpillDirectory(), `stream-${process.pid}-${++spillCounter}.log`);
      appendFileSync(path5, this.retained);
      this.spillPath = path5;
      this.spillBytes = this.retained.length;
      pruneSpillDirectory(sharedSpillDirectory(), path5);
    } catch {
      this.discardSpill();
    }
  }
  push(chunk) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    if (bytes.length === 0) return;
    const overflows = this.retained.length + bytes.length > this.maxBytes;
    if (!this.spillDisabled && (overflows || this.spillPath !== void 0)) {
      if (this.spillPath === void 0) this.openSpill();
      if (this.spillPath !== void 0) {
        try {
          appendFileSync(this.spillPath, bytes);
          this.spillBytes += bytes.length;
          if (this.spillMax !== void 0 && this.spillBytes > this.spillMax) this.discardSpill();
        } catch {
          this.discardSpill();
        }
      }
    }
    this.seenBytes += bytes.length;
    this.retained = this.retained.length === 0 ? bytes : Buffer.concat([this.retained, bytes]);
    if (this.retained.length > this.maxBytes) {
      let start = this.retained.length - this.maxBytes;
      while (start < this.retained.length && (this.retained[start] & 192) === 128) start += 1;
      this.retained = this.retained.subarray(start);
    }
  }
  /** Drop the spill file: a failed stream has no readable result to recover. */
  dispose() {
    this.discardSpill();
  }
  readFrom(fromByte) {
    const retainedStart = this.seenBytes - this.retained.length;
    const lossy = fromByte < retainedStart;
    const start = Math.max(0, Math.min(this.retained.length, fromByte - retainedStart));
    return {
      text: this.retained.subarray(start).toString("utf8"),
      nextOffset: this.seenBytes,
      lossy,
      // Advertise a spill path only when it holds the complete stream.
      ...this.spillPath === void 0 ? {} : { spillPath: this.spillPath }
    };
  }
};
function collectMode(value) {
  return typeof value === "object" && value !== null && typeof value.maxBytes === "number";
}
function collectReader(value) {
  return collectMode(value) ? new CollectedStream(value.maxBytes, value.spill) : void 0;
}
function remoteProgram(world, value) {
  const name2 = basename3(value);
  if ((name2 === "rg" || name2 === "rg.exe") && world.remoteRipgrepPath.length > 0) return world.remoteRipgrepPath;
  if (world.remoteNodePath.length > 0 && (value === world.resolvedLocalExecutable || value === world.launchExecutable || value === process.execPath)) {
    return world.remoteNodePath;
  }
  return value;
}
function remoteProcessCommand(spec, world) {
  const argv = spec.argv.map((value, index) => index === 0 ? remoteProgram(world, value) : value);
  const env = spec.env ?? {};
  const values = [];
  const removals = [];
  for (const [name2, value] of Object.entries(env)) {
    if (value === void 0) removals.push(name2);
    else values.push(`${name2}=${value}`);
  }
  const prefix = values.length > 0 || removals.length > 0 ? shJoin(["env", ...removals.flatMap((name2) => ["-u", name2]), ...values]) : "";
  const command = shJoin(argv);
  return `cd ${shJoin([world.remoteCwd])} && ${prefix.length > 0 ? `${prefix} ` : ""}${command}`;
}
function worldForRoute(route, host, secret, status) {
  return {
    host,
    secret,
    status,
    remoteCwd: route.remoteCwd,
    remoteRoot: route.remoteCwd,
    remoteNodePath: status.node?.available === true ? status.node.path : "",
    remoteRipgrepPath: status.ripgrepPath,
    workerLocalPaths: [],
    workerRemotePath: "",
    shimRemotePath: "",
    launchExecutable: ""
  };
}
var RemoteProcessHandle = class {
  stdin;
  stdout;
  stderr;
  control = void 0;
  collected;
  done;
  route;
  spec;
  transport;
  deps;
  outCollector;
  errCollector;
  exec;
  pendingInput = [];
  inputEnded = false;
  settled = false;
  terminated = false;
  resolveDone = () => void 0;
  rejectDone = () => void 0;
  constructor(route, spec, transport, deps) {
    this.route = route;
    this.spec = spec;
    this.transport = transport;
    this.deps = deps;
    this.outCollector = collectReader(spec.stdio.stdout);
    this.errCollector = collectReader(spec.stdio.stderr);
    this.collected = {
      ...this.outCollector === void 0 ? {} : { stdout: { readFrom: (offset) => this.outCollector.readFrom(offset) } },
      ...this.errCollector === void 0 ? {} : { stderr: { readFrom: (offset) => this.errCollector.readFrom(offset) } }
    };
    this.stdout = spec.stdio.stdout === "pipe" ? new PassThrough3() : void 0;
    this.stderr = spec.stdio.stderr === "pipe" ? new PassThrough3() : void 0;
    if (spec.stdio.stdin === "pipe") {
      const input = new PassThrough3();
      input.on("data", (chunk) => {
        if (this.exec === void 0) this.pendingInput.push(Buffer.from(chunk));
        else this.exec.write(chunk);
      });
      input.on("end", () => {
        this.inputEnded = true;
        this.exec?.end();
      });
      this.stdin = input;
    } else {
      this.stdin = void 0;
    }
    this.done = new Promise((resolve3, reject) => {
      this.resolveDone = resolve3;
      this.rejectDone = reject;
    });
    void this.start();
  }
  async start() {
    try {
      const host = this.deps.hostOf(this.route.hostId);
      if (host === void 0) throw new Error(`no configured SSH host for ${this.route.hostId}`);
      const secret = await this.deps.secretOf(host);
      const status = await this.deps.statusOf(host);
      if (this.terminated) {
        this.settled = true;
        this.resolveDone({ exitCode: null, signal: "SIGKILL" });
        return;
      }
      const world = worldForRoute(this.route, host, secret, status);
      const command = remoteProcessCommand(this.spec, world);
      const exec = await this.transport.exec(host, secret, command, this.spec.signal);
      this.exec = exec;
      if (this.terminated) {
        exec.close();
        return;
      }
      for (const chunk of this.pendingInput.splice(0)) exec.write(chunk);
      if (this.inputEnded) exec.end();
      if (this.stdout !== void 0) exec.stdout.on("data", (chunk) => this.stdout.write(chunk));
      if (this.stderr !== void 0) exec.stderr.on("data", (chunk) => this.stderr.write(chunk));
      if (this.outCollector !== void 0) exec.stdout.on("data", (chunk) => this.outCollector.push(chunk));
      if (this.errCollector !== void 0) exec.stderr.on("data", (chunk) => this.errCollector.push(chunk));
      if (this.spec.stdio.stdin !== "pipe" && typeof this.spec.stdio.stdin === "object" && "data" in this.spec.stdio.stdin) {
        exec.write(this.spec.stdio.stdin.data);
        exec.end();
      } else if (this.spec.stdio.stdin === "pipe") {
      } else {
        exec.end();
      }
      exec.done.then((result) => this.finish(result), (error) => this.fail(error));
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }
  finish(result) {
    if (this.settled) return;
    this.settled = true;
    this.stdout?.end();
    this.stderr?.end();
    this.resolveDone({ exitCode: result.code, signal: result.signal });
  }
  fail(error) {
    if (this.settled) return;
    this.settled = true;
    this.outCollector?.dispose();
    this.errCollector?.dispose();
    this.stdout?.destroy(error);
    this.stderr?.destroy(error);
    this.rejectDone(error);
  }
  terminate() {
    if (this.settled) return;
    this.terminated = true;
    if (this.exec === void 0) {
      this.settled = true;
      this.stdout?.destroy();
      this.stderr?.destroy();
      this.resolveDone({ exitCode: null, signal: "SIGKILL" });
      return;
    }
    this.exec.close();
  }
  waitForExit(signal) {
    if (signal === void 0) return this.done.then(() => true, () => false);
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve3) => {
      const abort = () => resolve3(false);
      signal.addEventListener("abort", abort, { once: true });
      this.done.then(() => resolve3(true), () => resolve3(false)).finally(() => signal.removeEventListener("abort", abort));
    });
  }
};
function installRemoteWorld(ctx, deps) {
  const subprocess = unwrap2(ctx.get("subprocess"));
  const sandbox = unwrap2(ctx.get("sandbox"));
  if (subprocess === void 0 || sandbox === void 0) return void 0;
  if (subprocess[WORLD_MARK] === true) return void 0;
  const ownSpawn = Object.hasOwn(subprocess, "spawn");
  const savedSpawn = subprocess.spawn;
  const ownResolve = Object.hasOwn(subprocess, "resolveExecutable");
  const savedResolve = subprocess.resolveExecutable;
  const ownConfine = Object.hasOwn(sandbox, "confine");
  const savedConfine = sandbox.confine;
  const ownEnvironment = Object.hasOwn(subprocess, "terminalEnvironment");
  const savedEnvironment = subprocess.terminalEnvironment;
  const originalSpawn = ownMethod(subprocess, "spawn", savedSpawn);
  const originalResolve = ownMethod(subprocess, "resolveExecutable", savedResolve);
  const originalConfine = ownMethod(sandbox, "confine", savedConfine);
  const originalEnvironment = ownMethod(subprocess, "terminalEnvironment", void 0);
  const defaultEnvironment = async () => ({ platform: process.platform === "win32" ? "windows" : "posix" });
  subprocess.spawn = ((spec) => {
    const world = remoteWorldContext.getStore();
    if (world !== void 0 && spec.stdio?.control === "pipe") return new RemotePtcHandle(world, spec, deps.transport);
    const historyRoute = terminalHistoryRoute(spec.argv, spec.cwd);
    if (historyRoute !== void 0) {
      return new RemoteProcessHandle(historyRoute, { ...spec, cwd: historyRoute.remoteCwd }, deps.transport, deps);
    }
    const route = deps.routeByCwd(spec.cwd);
    if (route.kind !== "remote") return originalSpawn.call(subprocess, spec);
    return new RemoteProcessHandle(route, spec, deps.transport, deps);
  });
  subprocess.terminalEnvironment = (async (signal) => {
    const terminal = remoteTerminalRoute();
    if (terminal !== void 0) {
      signal?.throwIfAborted();
      const defaultShell = deps.defaultShellOf === void 0 ? void 0 : await deps.defaultShellOf(terminal.hostId);
      return { platform: "posix", ...defaultShell === void 0 ? {} : { defaultShell } };
    }
    if (originalEnvironment === void 0) return defaultEnvironment();
    return originalEnvironment.call(subprocess, signal);
  });
  subprocess.resolveExecutable = (async (command, env, signal) => {
    if (remoteTerminalRoute() !== void 0 && command.startsWith("/")) return command;
    const result = await originalResolve.call(subprocess, command, env, signal);
    const world = remoteWorldContext.getStore();
    if (world !== void 0 && (command === world.launchExecutable || command === process.execPath)) {
      world.resolvedLocalExecutable = result;
    }
    return result;
  });
  sandbox.confine = (async (argv, policy, signal) => {
    const active2 = remoteWorldContext.getStore();
    if (active2 !== void 0 && argv.includes(active2.workerRemotePath)) {
      signal?.throwIfAborted();
      rejectExtraWritableRoots(policy);
      if (!active2.status.sandbox.available || active2.status.sandboxTool === "none") {
        throw new SandboxUnavailableError3(policy.mode, "remote sandbox probe failed");
      }
      const mapped2 = argv.map((value, index) => index === 0 ? remoteExecutable(active2, value) : value);
      if (active2.status.sandboxTool === "bwrap") {
        const profile3 = bwrapProfileArgs(policy.mode, active2.remoteRoot) ?? [];
        return {
          argv: ["bwrap", ...profile3, "--chdir", active2.remoteCwd, "--", ...mapped2],
          enforcement: "full",
          denialSignatures: ["read-only file system"],
          runnerFailureRules: [{ fatalSignatures: ["bwrap: "] }]
        };
      }
      const profile2 = seatbeltProfileArgs(policy.mode, policy.mode === "workspace-write" ? fileWritableRoots(policy.mode, {
        workspaceRoot: active2.remoteRoot,
        tmp: active2.status.roots.tmp,
        userTmp: active2.status.roots.userTmp
      }) : []) ?? [];
      return {
        argv: ["sandbox-exec", ...profile2, "--", ...mapped2],
        enforcement: "full",
        denialSignatures: ["operation not permitted"],
        runnerFailureRules: [{ fatalSignatures: ["sandbox-exec: "] }]
      };
    }
    const route = deps.routeByCwd(policy.workspaceRoot);
    if (route.kind !== "remote") return originalConfine.call(sandbox, argv, policy, signal);
    signal?.throwIfAborted();
    rejectExtraWritableRoots(policy);
    const host = deps.hostOf(route.hostId);
    if (host === void 0) throw new SandboxUnavailableError3(policy.mode, "remote host not configured");
    const status = await deps.statusOf(host);
    if (!status.sandbox.available || status.sandboxTool === "none") {
      throw new SandboxUnavailableError3(policy.mode, "remote sandbox probe failed");
    }
    const roots = {
      workspaceRoot: route.remoteCwd,
      tmp: status.roots.tmp,
      userTmp: status.roots.userTmp
    };
    const mapped = argv.map((value, index) => index === 0 ? remoteProgramForStatus(status, value) : value);
    if (status.sandboxTool === "bwrap") {
      const profile2 = bwrapProfileArgs(policy.mode, roots.workspaceRoot) ?? [];
      return {
        argv: ["bwrap", ...profile2, "--", ...mapped],
        enforcement: "full",
        denialSignatures: ["read-only file system"],
        runnerFailureRules: [{ fatalSignatures: ["bwrap: "] }]
      };
    }
    const profile = seatbeltProfileArgs(policy.mode, fileWritableRoots(policy.mode, roots)) ?? [];
    return {
      argv: ["sandbox-exec", ...profile, "--", ...mapped],
      enforcement: "full",
      denialSignatures: ["operation not permitted"],
      runnerFailureRules: [{ fatalSignatures: ["sandbox-exec: "] }]
    };
  });
  subprocess[WORLD_MARK] = true;
  return () => {
    if (ownSpawn) subprocess.spawn = savedSpawn;
    else delete subprocess.spawn;
    if (ownResolve) subprocess.resolveExecutable = savedResolve;
    else delete subprocess.resolveExecutable;
    if (ownConfine) sandbox.confine = savedConfine;
    else delete sandbox.confine;
    if (ownEnvironment) subprocess.terminalEnvironment = savedEnvironment;
    else delete subprocess.terminalEnvironment;
    delete subprocess[WORLD_MARK];
    disposeSpillDirectory();
  };
}
function rejectExtraWritableRoots(policy) {
  const extraRoots = policy.additionalWritableRoots;
  if (extraRoots !== void 0 && extraRoots.length > 0) {
    throw new SandboxUnavailableError3(policy.mode, "remote confinement does not support additional writable roots yet; use the workspace root or run locally");
  }
}
function remoteProgramForStatus(status, value) {
  const name2 = basename3(value);
  if ((name2 === "rg" || name2 === "rg.exe") && status.ripgrepPath.length > 0) return status.ripgrepPath;
  return value;
}
function remoteExecutable(world, value) {
  if (value === world.resolvedLocalExecutable || value === world.launchExecutable || value === process.execPath) {
    return world.remoteNodePath;
  }
  return value;
}
function installWorkerPathMap(fsService) {
  if (typeof fsService !== "object" || fsService === null) return () => void 0;
  const surface = unwrap2(fsService);
  if (surface === void 0 || typeof surface.processPathFromHostPath !== "function") return () => void 0;
  const own = Object.hasOwn(surface, "processPathFromHostPath");
  const saved = surface.processPathFromHostPath;
  const original = saved.bind(surface);
  surface.processPathFromHostPath = (hostPath) => {
    const world = remoteWorldContext.getStore();
    if (world !== void 0) {
      const normalized = resolvePath2(hostPath);
      if (world.workerLocalPaths.some((path5) => resolvePath2(path5) === normalized)) return world.workerRemotePath;
    }
    return original(hostPath);
  };
  return () => {
    if (own) surface.processPathFromHostPath = saved;
    else delete surface.processPathFromHostPath;
  };
}

// src/ptc-remote.ts
var MARK = Symbol.for("dsh-permission-remote.ptc-remote-wrap");
var REMOTE_NOTE = " When the working directory is a remote workspace, the program runs on that SSH host and relative paths resolve there. Its process.env starts empty, exactly like local PTC. Per-call and retained modes use the host's official runtime; retained state remains on that SSH host.";
var PTC_PROGRAM_FORMATS = ["function-body", "repl", "script", "scoped-repl"];
function failure(kind, message) {
  return { output: [], logs: [], error: { kind, message } };
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
function warnWrapFailure(deps, error) {
  const message = `[@dsh-permission-remote] PTC runtime wrap failed; remote run_code stays refused: ${messageOf(error)}`;
  try {
    if (typeof deps.logger?.warn === "function") {
      deps.logger.warn(message);
      return;
    }
  } catch {
  }
  try {
    console.warn(message);
  } catch {
  }
}
var WRITE_PROBE = Symbol("dsh-permission-remote.wrap-write-probe");
function acceptsPropertyWrites(value) {
  if (!Object.isExtensible(value)) return false;
  try {
    Object.defineProperty(value, WRITE_PROBE, { value: true, configurable: true });
    delete value[WRITE_PROBE];
    return true;
  } catch {
    return false;
  }
}
function runDescriptorOf(value) {
  let current = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, "run");
    if (descriptor !== void 0) return descriptor;
    current = Object.getPrototypeOf(current);
  }
  return void 0;
}
function isRuntime(value) {
  if (typeof value !== "object" || value === null) return false;
  try {
    const candidate = value;
    return typeof candidate.run === "function" && PTC_PROGRAM_FORMATS.includes(candidate.programFormat);
  } catch {
    return false;
  }
}
function readInstructions(value, own, inherited) {
  try {
    if (own?.get !== void 0) return String(own.get.call(value) ?? "");
    if (inherited?.get !== void 0) return String(inherited.get.call(value) ?? "");
    return String(value.executionInstructions ?? "");
  } catch {
    return "";
  }
}
function installWrap(value, deps) {
  if (!isRuntime(value) || value[MARK] === true) return void 0;
  const runtime = value;
  let ownRun = false;
  let ownRunDescriptor;
  let originalRun;
  let ownInstructions;
  let inherited;
  let markApplied = false;
  let runApplied = false;
  let instructionsApplied = false;
  const rollback = () => {
    try {
      if (instructionsApplied) {
        if (ownInstructions !== void 0) Object.defineProperty(runtime, "executionInstructions", ownInstructions);
        else delete runtime.executionInstructions;
      }
    } catch {
    }
    try {
      if (runApplied) {
        if (ownRun && ownRunDescriptor !== void 0) {
          try {
            Object.defineProperty(runtime, "run", ownRunDescriptor);
          } catch {
            runtime.run = originalRun;
          }
        } else if (ownRun) runtime.run = originalRun;
        else delete runtime.run;
      }
    } catch {
    }
    try {
      if (markApplied) delete runtime[MARK];
    } catch {
    }
  };
  try {
    ownRun = Object.hasOwn(runtime, "run");
    ownRunDescriptor = ownRun ? Object.getOwnPropertyDescriptor(runtime, "run") : void 0;
    originalRun = runtime.run;
    ownInstructions = Object.getOwnPropertyDescriptor(runtime, "executionInstructions");
    inherited = ownInstructions ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(runtime), "executionInstructions");
    if (!acceptsPropertyWrites(runtime)) throw new Error("the PTC runtime object is not writable");
    const runShape = runDescriptorOf(runtime);
    if (runShape !== void 0 && (runShape.get !== void 0 || runShape.set !== void 0)) {
      throw new Error("the PTC runtime exposes run as an accessor, which cannot be rolled back");
    }
    if (runShape !== void 0 && runShape.writable === false) {
      throw new Error("the PTC runtime exposes a read-only run property");
    }
    if (ownInstructions !== void 0 && ownInstructions.configurable === false) {
      throw new Error("the PTC runtime exposes a non-configurable executionInstructions property");
    }
    runtime[MARK] = true;
    markApplied = true;
    runtime.run = (spec) => dispatch(runtime, originalRun, spec, deps);
    runApplied = true;
    Object.defineProperty(runtime, "executionInstructions", {
      configurable: true,
      enumerable: false,
      get() {
        return `${readInstructions(runtime, ownInstructions, inherited)}${REMOTE_NOTE}`;
      }
    });
    instructionsApplied = true;
    return rollback;
  } catch (error) {
    rollback();
    warnWrapFailure(deps, error);
    return void 0;
  }
}
async function canonical(pool, host, secret, remotePath, signal) {
  try {
    return await pool.sftpRealpath(host, secret, remotePath);
  } catch (error) {
    if (signal?.aborted === true) throw abortError5();
    throw new Error(`remote workspace path ${JSON.stringify(remotePath)} could not be resolved: ${messageOf(error)}`);
  }
}
function abortError5() {
  const error = new Error("run_code was aborted");
  error.name = "AbortError";
  return error;
}
async function dispatch(runtime, originalRun, spec, deps) {
  if (typeof spec.cwd !== "string" || spec.cwd.length === 0) {
    return failure("exception", "run_code has no working directory, so the remote workspace could not be identified");
  }
  const env = deps.env ?? process.env;
  const route = routeByCwd(spec.cwd, env);
  const policyRoot = spec.sandboxPolicy?.workspaceRoot;
  const policyBinding = typeof policyRoot === "string" ? workspaceBinding(policyRoot, env) : null;
  if (route.kind !== "remote") {
    if (policyBinding !== null) {
      return failure("exception", "run_code cwd is not inside the remote workspace; refusing to run on this computer");
    }
    return remoteWorldContext.run(void 0, () => originalRun.call(runtime, spec));
  }
  if (typeof policyRoot !== "string" || policyRoot.length === 0) {
    return failure("exception", "run_code did not include the session workspace root; refusing to run remotely without a pinned sandbox root");
  }
  if (policyBinding === null) {
    return failure("exception", "run_code is only available when the Session was opened on that SSH host; this cwd is a remote placeholder but the session workspace is local");
  }
  if (policyBinding.hostId !== route.hostId) {
    return failure("exception", "run_code session is opened on a different SSH host than its cwd");
  }
  if (policyBinding.remotePath === "/") {
    return failure("exception", "run_code refuses a session rooted at the remote filesystem root");
  }
  if (deps.disposed?.() === true) return failure("abort", "the SSH workspace plugin was unloaded, so the remote run_code was not started");
  const launch = runtime.config?.launch;
  if (launch === void 0 || launch.kind !== void 0 && launch.kind !== "node-script") {
    return failure("exception", "Remote run_code requires the official Node PTC runtime with a node-script launch; the configured PTC runtime cannot be uploaded to the SSH host");
  }
  if (launch.bootstrapPath !== void 0) {
    return failure("exception", "Remote run_code does not support an explicit PTC bootstrapPath. Remove launch.bootstrapPath so the plugin can map the host process.js to the uploaded worker");
  }
  if ((spec.sandboxPolicy?.additionalWritableRoots?.length ?? 0) > 0) {
    return failure("exception", "Remote run_code does not support additional writable roots yet; use the workspace root or run locally");
  }
  if (spec.sandboxPolicy?.mode === void 0) {
    return failure("exception", "run_code did not include a sandbox mode");
  }
  if (!deps.worldReady()) {
    return failure("exception", "the remote PTC execution world is not installed: subprocess/sandbox services are unavailable");
  }
  if (!deps.fsReady()) {
    return failure("exception", "the remote filesystem patch is not installed, so the PTC worker cannot be mapped to the SSH host");
  }
  const startedAt = Date.now();
  const budget = spec.timeoutMs;
  const remaining = () => budget === null ? null : budget - (Date.now() - startedAt);
  const host = deps.hostOf(route.hostId);
  if (host === void 0) return failure("exception", `SSH host ${route.hostId} is not configured`);
  let secret;
  let status;
  try {
    secret = await deps.secretOf(host);
    status = await deps.statusOf(host);
  } catch (error) {
    return failure("exception", `the remote host could not be probed: ${messageOf(error)}`);
  }
  if (status.node?.available !== true) {
    const reason = status.node?.reason ?? "missing";
    const version = status.node?.version === void 0 ? "" : ` (found ${status.node.version})`;
    deps.forgetProbe?.(route.hostId);
    return failure("exception", `remote run_code requires Node.js 22 or newer on ${host.host}; ${reason}${version}. Install Node on the remote host and re-probe with Test connection in Settings \u2192 SSH hosts; an install action, a host edit, or a plugin restart also refreshes the probe. The next run_code re-probes automatically.`);
  }
  if (status.home.length === 0) {
    deps.forgetProbe?.(route.hostId);
    return failure("exception", "the remote host did not report an absolute $HOME, so the PTC worker cannot be placed there");
  }
  if (budget !== null && remaining() !== null && remaining() <= 0) {
    return failure("timeout", "run_code timed out before the remote program started");
  }
  let uploaded;
  try {
    uploaded = await deps.ensureWorker(host, secret, status, spec.signal);
  } catch (error) {
    if (spec.signal?.aborted === true) return failure("abort", "run_code was aborted");
    const message = messageOf(error);
    if (error instanceof WorkerNodeFloorError) {
      deps.forgetProbe?.(route.hostId);
      return failure("exception", message);
    }
    return failure("worker-exit", `the PTC worker could not be uploaded to ${host.host}: ${message}`);
  }
  if (budget !== null && remaining() !== null && remaining() <= 0) {
    return failure("timeout", "run_code timed out while preparing the remote program");
  }
  let remoteCwd;
  let remoteRoot2;
  try {
    remoteCwd = await canonical(deps.pool, host, secret, route.remoteCwd, spec.signal);
    remoteRoot2 = await canonical(deps.pool, host, secret, policyBinding.remotePath, spec.signal);
  } catch (error) {
    if (spec.signal?.aborted === true) return failure("abort", "run_code was aborted");
    return failure("exception", messageOf(error));
  }
  const world = {
    host,
    secret,
    status,
    remoteCwd,
    remoteRoot: remoteRoot2,
    remoteNodePath: status.node.available === true ? status.node.path : "",
    remoteRipgrepPath: status.ripgrepPath,
    workerLocalPaths: uploaded.workerLocalPaths,
    workerRemotePath: uploaded.workerRemotePath,
    shimRemotePath: uploaded.shimRemotePath,
    launchExecutable: launch.executable ?? process.execPath
  };
  const timeoutMs = budget === null ? null : Math.max(1, budget - (Date.now() - startedAt));
  const result = await remoteWorldContext.run(world, () => originalRun.call(runtime, { ...spec, cwd: remoteCwd, timeoutMs }));
  if (result.error !== void 0 && (probeDependentFailure(result.error) || probeStatusIncomplete(status))) deps.forgetProbe?.(route.hostId);
  return result;
}
function probeDependentFailure(error) {
  return error.kind === "sandbox-unavailable" || /remote sandbox probe failed/iu.test(error.message);
}
function probeStatusIncomplete(status) {
  return status.sandbox.available !== true || status.ripgrep === "missing" || status.ripgrep === "upload-failed";
}
function isRemotePtcRuntime(value) {
  return typeof value === "object" && value !== null && value[MARK] === true;
}
function attachRemotePtc(ctx, deps) {
  const restores = /* @__PURE__ */ new Map();
  let stopped = false;
  const wrap = (value) => {
    if (stopped || typeof value !== "object" || value === null) return;
    try {
      const restore = installWrap(value, deps);
      if (restore === void 0) return;
      try {
        restores.get(value)?.();
      } catch (error) {
        warnWrapFailure(deps, error);
      }
      restores.set(value, restore);
    } catch (error) {
      warnWrapFailure(deps, error);
    }
  };
  const current = ctx.get("ptcRuntime");
  if (current !== void 0 && current !== null) wrap(current);
  const stop = ctx.on("internal/service", (name2, value) => {
    if (name2 !== "ptcRuntime" || value === void 0 || value === null) return;
    queueMicrotask(() => wrap(value));
  }, { global: true });
  const detach = (() => {
    stopped = true;
    stop();
    for (const restore of restores.values()) restore();
    restores.clear();
  });
  Object.defineProperty(detach, "installed", {
    enumerable: true,
    // Derived from the live wrap set rather than a sticky flag, so the value
    // cannot outlive the wraps it describes.
    get: () => restores.size > 0
  });
  return detach;
}

// src/remote-shell.ts
import { symbols as symbols3 } from "@deepseek-ai/cordis";
function unwrap3(service) {
  if (typeof service !== "object" || service === null) return void 0;
  const branded = service;
  return branded[symbols3.original] ?? service;
}
function installRemoteShell(ctx, deps) {
  const shell = unwrap3(ctx.get("shell"));
  if (shell === void 0 || typeof shell.execute !== "function") return void 0;
  const own = Object.hasOwn(shell, "execute");
  const saved = shell.execute;
  const original = saved.bind(shell);
  shell.execute = async (spec) => {
    const route = deps.routeByCwd(spec.workdir);
    if (route.kind !== "remote") return original(spec);
    let next = spec;
    const host = deps.hostOf(route.hostId);
    if (host?.loginEnv === true) {
      const envFile = await deps.loginEnvFileOf(host, spec.signal);
      if (envFile.length > 0) {
        next = { ...spec, command: loginEnvApply(envFile, spec.command, route.remoteCwd) };
      }
    }
    const execution = await original(next);
    const done = execution !== null && typeof execution === "object" && "done" in execution ? execution.done : void 0;
    if (done !== void 0 && typeof done.then === "function") {
      settleThen(done, () => deps.onCommandFinished?.(route.hostId));
    } else {
      deps.onCommandFinished?.(route.hostId);
    }
    return execution;
  };
  return () => {
    if (own) shell.execute = saved;
    else delete shell.execute;
  };
}

// src/skills.ts
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "node:fs";
import { dirname as dirname5, join as join10 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var SKILL_NAME = "upstream-ptc-upgrade";
var PROVIDER_NAME = "dsh-permission-remote-upstream";
var PACKAGED_RANK = 600;
var DESCRIPTION = "Use when a remote run_code call in dsh-permission-remote reports an upstream PTC worker contract error, when `npm run check:upstream` reports drift after a DeepSeek Harness upgrade, or when adapting this plugin to a new installed DSH version. Covers the probe decision table (which file and function each contract probe protects), the `npm run upgrade:ptc` gate, the writable overlay vs the package manifest, and the actions that must never be taken (vendoring the worker, hand-editing the manifest, falling back to a local process).";
function runbookPath() {
  const candidate = join10(dirname5(fileURLToPath2(import.meta.url)), "..", "docs", "upstream-ptc-worker.md");
  return existsSync3(candidate) ? candidate : void 0;
}
function candidateFor(path5, docsDirectory) {
  return {
    name: SKILL_NAME,
    description: DESCRIPTION,
    invocation: { modelInvocable: true, userInvocable: true },
    provider: PROVIDER_NAME,
    source: "plugin",
    resourceBase: { kind: "directory", path: docsDirectory },
    rank: PACKAGED_RANK,
    locator: path5
  };
}
function registerUpstreamSkill(ctx) {
  const path5 = runbookPath();
  if (path5 === void 0) return void 0;
  const docsDirectory = dirname5(path5);
  const candidate = candidateFor(path5, docsDirectory);
  const provider = {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    get: async (requested) => ({
      name: requested.name,
      description: requested.description,
      invocation: requested.invocation,
      provider: requested.provider,
      source: requested.source,
      resourceBase: requested.resourceBase,
      content: readFileSync3(path5, "utf8")
    })
  };
  return ctx.skills.registerProvider(() => provider);
}

// src/remote-transport.ts
var SshPoolTransport = class {
  constructor(pool) {
    this.pool = pool;
  }
  async exec(host, secret, command, signal) {
    const handle = await this.pool.openPtcExec(host, secret, command, signal);
    return {
      stdout: handle.stdout,
      stderr: handle.stderr,
      done: handle.done,
      write: (data) => handle.write(data),
      end: () => handle.end(),
      close: () => handle.close()
    };
  }
  forwardOutStreamLocal(host, secret, socketPath, signal) {
    return this.pool.forwardOutStreamLocal(host, secret, socketPath, signal);
  }
  forwardOutTcp(host, secret, hostname, port, signal) {
    return this.pool.forwardOutTcp(host, secret, hostname, port, signal);
  }
};

// src/remote-fs.ts
import path3 from "node:path";
import { posix as posix11 } from "node:path";
import { symbols as symbols4 } from "@deepseek-ai/cordis";
import {
  FsError as FsError3,
  FsTargetKey
} from "@deepseek-ai/dsh-fs";
import { SandboxUnavailableError as SandboxUnavailableError4 } from "@deepseek-ai/dsh-sandbox";

// src/patch-hunks.ts
import { applyHunks, parsePatch } from "@deepseek-ai/dsh-fs-patch";

// src/remote-fs.ts
var TEXT_CAP = 32 * 1024 * 1024;
var REALPATH_TTL_MS = 3e3;
var ATTR_TTL_MS = 5e3;
var META_CAP = 512;
var MARKER = Symbol("dsh-permission-remote.remote-fs");
var REQUIRED = [
  "resolve",
  "lstat",
  "stat",
  "listDir",
  "readText",
  "streamText",
  "readBytes",
  "readByteRange",
  "writeText",
  "editText",
  "contains",
  "watch"
];
function remoteFsInstalled(ctx) {
  try {
    const service = ctx.get("fs");
    return typeof service === "object" && service !== null && marked(unwrap4(service));
  } catch {
    return false;
  }
}
function installRemoteFs(ctx, access, options) {
  let service;
  try {
    service = ctx.get("fs");
  } catch (error) {
    ctx.logger?.warn(`[@dsh-permission-remote] remote file tree skipped: filesystem service is unavailable (${errorText(error)})`);
    return void 0;
  }
  if (typeof service !== "object" || service === null) {
    ctx.logger?.warn("[@dsh-permission-remote] remote file tree skipped: filesystem service is unavailable");
    return void 0;
  }
  const fs = unwrap4(service);
  if (marked(fs)) {
    ctx.logger?.warn("[@dsh-permission-remote] remote file tree already installed");
    return void 0;
  }
  const missing = REQUIRED.filter((name2) => typeof fs[name2] !== "function");
  if (missing.length > 0) {
    ctx.logger?.warn(`[@dsh-permission-remote] remote file tree skipped: filesystem is missing ${missing.join(", ")}`);
    return void 0;
  }
  const surface = fs;
  const identity = /* @__PURE__ */ new Map();
  const originals = bindOptionalMutations(surface, bindOriginals(surface));
  const now = options?.now ?? Date.now;
  const meta = new MetaCache(
    now,
    options?.metaTtlMs ?? REALPATH_TTL_MS,
    options?.attrTtlMs ?? ATTR_TTL_MS
  );
  const versions = /* @__PURE__ */ new Map();
  const descriptors = /* @__PURE__ */ new Map();
  const locks = /* @__PURE__ */ new Map();
  const runtime = { access, identity, originals, meta, now, versions, descriptors, locks };
  const restorers = [];
  try {
    restorers.push(replaceMethod(surface, "resolve", (requested, opts) => resolveRemote(runtime, requested, opts)));
    restorers.push(replaceMethod(surface, "lstat", (requested, opts, signal) => lstatRemote(runtime, requested, opts, signal)));
    restorers.push(replaceMethod(surface, "stat", (target, signal) => statRemote(runtime, target, signal)));
    restorers.push(replaceMethod(surface, "listDir", (target, signal) => listRemote(runtime, target, signal)));
    restorers.push(replaceMethod(surface, "readText", (target, signal) => readRemoteText(runtime, target, signal)));
    restorers.push(replaceMethod(surface, "streamText", (target, signal) => streamRemoteText(runtime, target, signal)));
    restorers.push(replaceMethod(surface, "readBytes", (target, signal, maxBytes) => readRemoteBytes(runtime, target, signal, maxBytes)));
    restorers.push(replaceMethod(surface, "readByteRange", (target, range, signal) => readRemoteRange(runtime, target, range, signal)));
    restorers.push(replaceMethod(surface, "contains", (parent, child) => containsRemote(runtime, parent, child)));
    restorers.push(replaceMethod(surface, "watch", (target, changed, signal) => watchRemote(runtime, target, changed, signal)));
    restorers.push(replaceMethod(surface, "writeText", (target, content, expected, signal, policy) => writeRemoteText(runtime, target, content, expected, signal, policy)));
    restorers.push(replaceMethod(surface, "editText", (target, edit, expected, signal, policy) => editRemoteText(runtime, target, edit, expected, signal, policy)));
    if (patchMutationsAvailable(originals)) {
      restorers.push(replaceMethod(surface, "patchText", (target, hunks, expected, signal, policy) => patchRemoteText(runtime, target, hunks, expected, signal, policy)));
      restorers.push(replaceMethod(surface, "deleteFile", (target, expected, signal, policy) => deleteRemoteFile(runtime, target, expected, signal, policy)));
      restorers.push(replaceMethod(surface, "moveFile", (source, destination, options2, signal, policy) => moveRemoteFile(runtime, source, destination, options2, signal, policy)));
    } else {
      guardRemoteMutation(surface, originals, restorers, "patchText");
      guardRemoteMutation(surface, originals, restorers, "deleteFile");
      guardRemoteMutation(surface, originals, restorers, "moveFile");
    }
    Object.defineProperty(fs, MARKER, { value: true, configurable: true, enumerable: false });
  } catch (error) {
    for (const restore of restorers) restore();
    ctx.logger?.warn(`[@dsh-permission-remote] remote file tree skipped: ${errorText(error)}`);
    return void 0;
  }
  const remove = (() => {
    for (const restore of restorers) restore();
    Reflect.deleteProperty(fs, MARKER);
  });
  const dropDescriptors = (hostId) => {
    const prefix = `${hostId}\0`;
    for (const key of descriptors.keys()) {
      if (key.startsWith(prefix)) descriptors.delete(key);
    }
  };
  remove.invalidateHost = (hostId) => {
    meta.invalidateHost(hostId);
    for (const [key, record] of identity) {
      if (record.hostId === hostId) identity.delete(key);
    }
    for (const key of versions.keys()) {
      if (key.startsWith(`${hostId}\0`)) versions.delete(key);
    }
    dropDescriptors(hostId);
    for (const key of locks.keys()) {
      if (key.startsWith(`${hostId}\0`)) locks.delete(key);
    }
  };
  remove.forgetHostAttrs = (hostId) => {
    meta.forgetHostAttrs(hostId);
    dropDescriptors(hostId);
  };
  return remove;
}
async function resolveRemote(runtime, requested, opts) {
  throwIfFsAborted(opts?.signal);
  if (requested.trim().length === 0) throw new FsError3("file_path must be a non-empty string", "FS_NOT_FOUND");
  const lexical = lexicalPath(requested, opts?.cwd);
  if (lexical === void 0) return runtime.originals.resolve(requested, opts);
  const route = routeByCwd(lexical);
  if (route.kind !== "remote") return runtime.originals.resolve(requested, opts);
  const host = hostOf(runtime, route.hostId);
  try {
    const secret = await runtime.access.secret(host);
    throwIfFsAborted(opts?.signal);
    const remoteReal = await realRemote(runtime, host, secret, route.remoteCwd, opts?.signal);
    rememberIdentity(runtime, lexical, { hostId: route.hostId, remoteReal, at: runtime.now() });
    return { targetKey: FsTargetKey(lexical), displayPath: lexical };
  } catch (error) {
    throwIfFsAborted(opts?.signal);
    if (!isSoftFailure(error)) throw asFs(error, opts?.signal);
    const stale = runtime.meta.realpath(host.id, route.remoteCwd, true);
    if (stale !== void 0) {
      rememberIdentity(runtime, lexical, { hostId: route.hostId, remoteReal: stale, at: runtime.now() });
    }
    return { targetKey: FsTargetKey(lexical), displayPath: lexical };
  }
}
async function lstatRemote(runtime, requested, opts, signal) {
  throwIfFsAborted(signal);
  if (requested.trim().length === 0) throw new FsError3("file_path must be a non-empty string", "FS_NOT_FOUND");
  const lexical = lexicalPath(requested, opts?.cwd);
  if (lexical === void 0) return runtime.originals.lstat(requested, opts, signal);
  const route = routeByCwd(lexical);
  if (route.kind !== "remote") return runtime.originals.lstat(requested, opts, signal);
  const host = hostOf(runtime, route.hostId);
  try {
    const secret = await runtime.access.secret(host);
    throwIfFsAborted(signal);
    const ticket = runtime.meta.attrTicket(host.id);
    const info = await uncachedAttrs(runtime, host, secret, route.remoteCwd, false, signal);
    throwIfFsAborted(signal);
    if (info?.type === "symlink") {
      runtime.identity.delete(lexical);
      runtime.meta.forgetRealpath(host.id, route.remoteCwd);
      runtime.meta.forgetAttrs(host.id, route.remoteCwd, true);
      runtime.meta.forgetAttrs(host.id, route.remoteCwd, false);
    }
    runtime.meta.rememberAttrs(host.id, route.remoteCwd, false, info, ticket);
    if (info === void 0) return void 0;
    return pathInfo(info, versionFor(runtime, host.id, route.remoteCwd, info));
  } catch (error) {
    return softenAttrs(error, signal, runtime.meta.attrs(host.id, route.remoteCwd, false, true), (info) => pathInfo(info, versionFor(runtime, host.id, route.remoteCwd, info)), () => runtime.originals.lstat(requested, opts, signal));
  }
}
async function statRemote(runtime, target, signal) {
  const key = String(target.targetKey);
  const recorded = runtime.identity.get(key);
  if (recorded === void 0 || !runtime.meta.isRealpathFresh(recorded.at)) {
    try {
      const verified = await verifiedPlace(runtime, target, "any", signal);
      if (verified === void 0) return runtime.originals.stat(target, signal);
    } catch (error) {
      if (error instanceof FsError3 && error.code === "FS_NOT_FOUND") return void 0;
      const fallback = placeOf(runtime, target);
      if (fallback === void 0) return runtime.originals.stat(target, signal);
      return softenAttrs(error, signal, runtime.meta.attrs(fallback.host.id, fallback.remote, true, true), (info) => infoOf(info, versionFor(runtime, fallback.host.id, fallback.remote, info)), () => runtime.originals.stat(target, signal));
    }
  }
  const place = placeOf(runtime, target);
  if (place === void 0) return runtime.originals.stat(target, signal);
  throwIfFsAborted(signal);
  const fresh = runtime.meta.attrs(place.host.id, place.remote, true, false);
  if (fresh.hit) {
    if (fresh.value === void 0) return void 0;
    if (fresh.value.type !== "file") return infoOf(fresh.value, versionFor(runtime, place.host.id, place.remote, fresh.value));
    const versionKeyForPlace = versionKey(place.host.id, place.remote);
    const known = cachedEvidence(runtime, versionKeyForPlace, baseVersion(fresh.value));
    if (known !== void 0) return infoOf(fresh.value, versionFor(runtime, place.host.id, place.remote, fresh.value, known));
    const ticket = runtime.meta.attrTicket(place.host.id);
    const secret = await runtime.access.secret(place.host);
    const evidence = await remoteVersionEvidence(runtime.access.pool, place.host, secret, place.remote, signal, { hash: true });
    if (runtime.meta.attrTicket(place.host.id) === ticket) rememberDescriptor(runtime, versionKeyForPlace, baseVersion(fresh.value), evidence);
    return infoOf(fresh.value, versionFor(runtime, place.host.id, place.remote, fresh.value, evidence));
  }
  try {
    const ticket = runtime.meta.attrTicket(place.host.id);
    const secret = await runtime.access.secret(place.host);
    const info = await attrsFor(runtime, place.host, secret, place.remote, true, signal);
    throwIfFsAborted(signal);
    if (runtime.meta.attrTicket(place.host.id) !== ticket) {
      return info === void 0 ? void 0 : infoOf(info, versionFor(runtime, place.host.id, place.remote, info));
    }
    runtime.meta.rememberAttrs(place.host.id, place.remote, true, info, ticket);
    const evidence = info === void 0 || info.type !== "file" ? {} : await remoteVersionEvidence(runtime.access.pool, place.host, secret, place.remote, signal, { hash: true });
    if (runtime.meta.attrTicket(place.host.id) !== ticket) {
      return info === void 0 ? void 0 : infoOf(info, versionFor(runtime, place.host.id, place.remote, info, evidence));
    }
    if (info !== void 0) rememberDescriptor(runtime, versionKey(place.host.id, place.remote), baseVersion(info), evidence);
    return info === void 0 ? void 0 : infoOf(info, versionFor(runtime, place.host.id, place.remote, info, evidence));
  } catch (error) {
    return softenAttrs(error, signal, runtime.meta.attrs(place.host.id, place.remote, true, true), (info) => infoOf(info, versionFor(runtime, place.host.id, place.remote, info)), () => runtime.originals.stat(target, signal));
  }
}
async function listRemote(runtime, target, signal) {
  const parentKey = String(target.targetKey);
  try {
    const place = await verifiedPlace(runtime, target, "directory", signal);
    if (place === void 0) return runtime.originals.listDir(target, signal);
    throwIfFsAborted(signal);
    const secret = await runtime.access.secret(place.host);
    const info = await attrsFor(runtime, place.host, secret, place.remote, true, signal);
    throwIfFsAborted(signal);
    if (info === void 0) throw new FsError3(`no entry at "${target.displayPath}"`, "FS_NOT_FOUND");
    if (info.type !== "directory") throw new FsError3(`"${target.displayPath}" is not a directory`, "FS_NOT_DIRECTORY");
    const rows = await runtime.access.pool.sftpReadDir(place.host, secret, place.remote);
    throwIfFsAborted(signal);
    const entries = [];
    for (const row of rows) {
      if (row.name === "." || row.name === ".." || row.name.length === 0 || row.name.includes("/") || row.name.includes("\\")) continue;
      const childRemote = posix11.join(place.remote, row.name);
      const child = await childEntry(runtime, place.host, secret, childRemote, row, signal);
      const childKey = path3.join(parentKey, row.name);
      if (row.type === "symlink") {
        runtime.identity.delete(String(childKey));
        runtime.meta.forgetRealpath(place.host.id, childRemote);
      }
      const childBase = `${child.mtime}:${child.size ?? 0}`;
      const childGeneration = generationFor(runtime, versionKey(place.host.id, childRemote));
      entries.push({
        name: row.name,
        type: child.type,
        target: { targetKey: FsTargetKey(childKey), displayPath: childKey },
        // Keep the same descriptor grammar as stat/write versions. A listing
        // token is weak by design; a consumer that needs a guard will get
        // `unavailable` instead of a misleading stale answer.
        version: remoteVersionToken({ base: childBase, ...childGeneration !== void 0 ? { generation: childGeneration } : {} }),
        ...child.size === void 0 ? {} : { size: child.size }
      });
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    return entries;
  } catch (error) {
    throw asFs(error, signal);
  }
}
async function childEntry(runtime, host, secret, remotePath, row, signal) {
  if (row.type !== "symlink") {
    const type = row.type === "file" || row.type === "directory" ? row.type : "other";
    return { type, mtime: row.mtime, ...type === "file" ? { size: row.size } : {} };
  }
  const followed = await attrsFor(runtime, host, secret, remotePath, true, signal);
  throwIfFsAborted(signal);
  if (followed?.type === "directory") return { type: "directory", mtime: followed.mtime };
  return { type: "other", mtime: row.mtime };
}
async function readRemoteText(runtime, target, signal) {
  const place = await verifiedPlace(runtime, target, "file", signal);
  if (place === void 0) return runtime.originals.readText(target, signal);
  let total = 0;
  let text2 = "";
  for await (const chunk of decodeRemoteText(runtime, place, target.displayPath, signal)) {
    total += Buffer.byteLength(chunk);
    if (total > TEXT_CAP) throw new FsError3(`file is ${total} bytes, over the ${TEXT_CAP} byte limit`, "FS_TOO_LARGE");
    text2 += chunk;
  }
  return text2;
}
async function streamRemoteText(runtime, target, signal) {
  const place = await verifiedPlace(runtime, target, "file", signal);
  if (place === void 0) return runtime.originals.streamText(target, signal);
  return decodeRemoteText(runtime, place, target.displayPath, signal);
}
async function* decodeRemoteText(runtime, place, display, signal) {
  throwIfFsAborted(signal);
  let chunks;
  try {
    const secret = await runtime.access.secret(place.host);
    chunks = runtime.access.pool.sftpReadChunks(place.host, secret, place.remote, signal);
  } catch (error) {
    throw asFs(error, signal);
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of chunks) {
      throwIfFsAborted(signal);
      if (chunk.includes(0)) throw new FsError3(`"${display}" is not UTF-8 text`, "FS_NOT_TEXT");
      const text2 = decodeChunk(decoder, chunk, true, display);
      if (text2.length > 0) yield text2;
    }
    const tail = decodeChunk(decoder, void 0, false, display);
    if (tail.length > 0) yield tail;
  } catch (error) {
    if (error instanceof FsError3) throw error;
    throw asFs(error, signal);
  }
}
function decodeChunk(decoder, chunk, stream, display) {
  try {
    return chunk === void 0 ? decoder.decode() : decoder.decode(chunk, { stream });
  } catch (error) {
    if (error instanceof TypeError) throw new FsError3(`"${display}" is not UTF-8 text`, "FS_NOT_TEXT");
    throw error;
  }
}
async function readRemoteBytes(runtime, target, signal, maxBytes) {
  try {
    const place = await verifiedPlace(runtime, target, "file", signal);
    if (place === void 0) return runtime.originals.readBytes(target, signal, maxBytes);
    throwIfFsAborted(signal);
    const secret = await runtime.access.secret(place.host);
    const data = await runtime.access.pool.sftpRead(place.host, secret, place.remote, maxBytes, signal);
    throwIfFsAborted(signal);
    return data;
  } catch (error) {
    throw asFs(error, signal);
  }
}
async function readRemoteRange(runtime, target, range, signal) {
  if (!Number.isSafeInteger(range.offset) || range.offset < 0 || !Number.isSafeInteger(range.length) || range.length < 0) {
    throw new FsError3("read range is not a non-negative safe integer", "FS_IO_ERROR");
  }
  try {
    const place = await verifiedPlace(runtime, target, "file", signal);
    if (place === void 0) return runtime.originals.readByteRange(target, range, signal);
    throwIfFsAborted(signal);
    if (range.length === 0) return new Uint8Array();
    const secret = await runtime.access.secret(place.host);
    const data = await runtime.access.pool.sftpReadAt(place.host, secret, place.remote, range.offset, range.length);
    throwIfFsAborted(signal);
    return data;
  } catch (error) {
    throw asFs(error, signal);
  }
}
var DIFF_BASIS_MAX_BYTES = 10 * 1024 * 1024;
async function mutationContext(runtime, target, policy, signal) {
  const key = String(target.targetKey);
  const route = routeByCwd(key);
  if (route.kind !== "remote") return void 0;
  throwIfFsAborted(signal);
  if (policy === void 0) throw new FsError3("remote write requires a sandbox policy", "FS_SANDBOX_DENIED");
  if (policy.mode === "read-only") throw new FsError3("remote write is not allowed by the current sandbox mode", "FS_SANDBOX_DENIED");
  const binding = workspaceBinding(policy.workspaceRoot);
  if (binding === null || binding.hostId !== route.hostId) {
    throw new FsError3(`"${target.displayPath}" is outside the session's remote host`, "FS_SANDBOX_DENIED");
  }
  if (runtime.access.allowsRemoteSession === void 0) {
    throw new FsError3("this session cannot prove its remote workspace boundary", "FS_SANDBOX_DENIED");
  }
  if (policy.sessionId === void 0 || !runtime.access.allowsRemoteSession(String(policy.sessionId), route.hostId)) {
    throw new FsError3("this session was not opened on that host", "FS_SANDBOX_DENIED");
  }
  if (runtime.access.statusOf === void 0 || runtime.access.pool.exec === void 0) {
    throw new FsError3("remote writes are unavailable without a probe and exec pool", "FS_IO_ERROR");
  }
  const host = hostOf(runtime, route.hostId);
  const secret = await runtime.access.secret(host);
  const pool = runtime.access.pool;
  const status = await runtime.access.statusOf(host);
  const targetPath = await resolveCreatedPath(pool, host, secret, route.remoteCwd);
  throwIfFsAborted(signal);
  const roots = await remoteRoots(status, binding.remotePath, pool, host, secret, true);
  throwIfFsAborted(signal);
  const mode = policy.mode;
  if (!fileWriteAllowed(mode, targetPath, roots)) {
    throw new FsError3("remote write is not allowed by the current sandbox mode", "FS_SANDBOX_DENIED");
  }
  return { host, secret, pool, status, mode, roots, targetPath };
}
function touchIdentity(runtime, key) {
  const record = runtime.identity.get(key);
  if (record === void 0) return;
  runtime.identity.delete(key);
  runtime.identity.set(key, record);
}
function rememberIdentity(runtime, key, record) {
  runtime.identity.delete(key);
  runtime.identity.set(key, record);
  while (runtime.identity.size > META_CAP) {
    const oldest = runtime.identity.keys().next().value;
    if (oldest === void 0) break;
    runtime.identity.delete(oldest);
  }
}
async function resolveMutationContext(runtime, target, policy, signal) {
  try {
    return await mutationContext(runtime, target, policy, signal);
  } catch (error) {
    throw asFs(error, signal);
  }
}
function realpathLockKey(context) {
  return `${context.host.id}\0${context.targetPath}`;
}
async function withTargetLock(runtime, key, action) {
  const previous = runtime.locks.get(key) ?? Promise.resolve();
  let release;
  const gate = new Promise((resolve3) => {
    release = resolve3;
  });
  const tail = previous.then(() => gate);
  runtime.locks.set(key, tail);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (runtime.locks.get(key) === tail) runtime.locks.delete(key);
  }
}
async function currentRemoteAttrs(runtime, context, signal, capture) {
  const info = await runtime.access.pool.sftpAttrs(context.host, context.secret, context.targetPath, true);
  throwIfFsAborted(signal);
  if (info === void 0) return { info, version: void 0 };
  let captureFailed = false;
  if (capture !== void 0 && info.type === "file") {
    let content;
    try {
      content = await runtime.access.pool.sftpRead(context.host, context.secret, context.targetPath, capture.maxBytes, signal);
    } catch (error) {
      if (signal?.aborted === true) throw asFs(error, signal);
      content = void 0;
      captureFailed = true;
    }
    throwIfFsAborted(signal);
    if (content !== void 0) {
      const evidence2 = await remoteVersionEvidence(context.pool, context.host, context.secret, context.targetPath, signal, { hash: true, content });
      rememberDescriptor(runtime, versionKey(context.host.id, context.targetPath), baseVersion(info), evidence2);
      return { info, version: versionFor(runtime, context.host.id, context.targetPath, info, evidence2), content };
    }
  }
  const evidence = info.type === "file" ? await remoteVersionEvidence(context.pool, context.host, context.secret, context.targetPath, signal, { hash: true }) : {};
  rememberDescriptor(runtime, versionKey(context.host.id, context.targetPath), baseVersion(info), evidence);
  return {
    info,
    version: versionFor(runtime, context.host.id, context.targetPath, info, evidence),
    ...captureFailed ? { captureFailed: true } : {}
  };
}
async function writeRemoteText(runtime, target, content, expected, signal, policy) {
  refusePresentSnapshot(target, "write to");
  const route = routeByCwd(String(target.targetKey));
  if (route.kind !== "remote") return runtime.originals.writeText(target, content, expected, signal, policy);
  const context = await resolveMutationContext(runtime, target, policy, signal);
  if (context === void 0) return runtime.originals.writeText(target, content, expected, signal, policy);
  return withTargetLock(runtime, realpathLockKey(context), () => writeRemoteTextUnlocked(runtime, context, target, content, expected, signal));
}
async function writeRemoteTextUnlocked(runtime, context, target, content, expected, signal) {
  throwIfFsAborted(signal);
  let existing;
  let existingVersion;
  let basis;
  let captureFailed = false;
  const wantBasis = Buffer.byteLength(content, "utf8") < DIFF_BASIS_MAX_BYTES;
  try {
    const current = await currentRemoteAttrs(runtime, context, signal, wantBasis ? { maxBytes: DIFF_BASIS_MAX_BYTES } : void 0);
    existing = current.info;
    existingVersion = current.version;
    basis = current.content;
    captureFailed = current.captureFailed === true;
  } catch (error) {
    throw asFs(error, signal);
  }
  if (existing !== void 0 && existing.type !== "file") {
    throw new FsError3(`cannot write "${target.displayPath}": not a regular file`, "FS_NOT_REGULAR_FILE");
  }
  if (expected?.kind === "replaceIfVersion") {
    if (existing === void 0 || existingVersion === void 0) {
      throw new FsError3(`cannot write "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
    }
    const comparison = compareRemoteVersion(expected.version, existingVersion);
    if (comparison === "unavailable") {
      throw new FsError3(`cannot verify "${target.displayPath}" before writing: remote version evidence is unavailable`, "FS_IO_ERROR");
    }
    if (comparison !== "match") {
      throw new FsError3(`cannot write "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
    }
  } else if (expected?.kind === "createIfAbsent" && existing !== void 0) {
    throw new FsError3(`cannot overwrite existing "${target.displayPath}" without reading it first`, "FS_NOT_OBSERVED");
  }
  let before = null;
  if (existing !== void 0 && wantBasis && !captureFailed) {
    try {
      const raw = basis ?? await runtime.access.pool.sftpRead(context.host, context.secret, context.targetPath, DIFF_BASIS_MAX_BYTES, signal);
      throwIfFsAborted(signal);
      if (!raw.includes(0)) before = normalizeLineEndings(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } catch (error) {
      if (error instanceof FsError3) throw error;
      before = null;
    }
  }
  try {
    await commitRemoteText(context.pool, context.host, context.secret, context.status, context.mode, context.roots, context.targetPath, content, signal, existing?.mode, expected);
  } catch (error) {
    rethrowCommitFailure(runtime, context, error, signal);
  }
  runtime.meta.forgetAttrs(context.host.id, context.targetPath, true);
  runtime.meta.forgetRealpath(context.host.id, context.targetPath);
  let afterInfo;
  try {
    afterInfo = await runtime.access.pool.sftpAttrs(context.host, context.secret, context.targetPath, true);
  } catch (error) {
    throw asFs(error, signal);
  }
  if (afterInfo === void 0) {
    throw new FsError3(`"${target.displayPath}" disappeared while its write was being verified`, "FS_IO_ERROR");
  }
  const evidence = await remoteVersionEvidence(context.pool, context.host, context.secret, context.targetPath, signal, { hash: true, content: Buffer.from(content) });
  const version = bumpVersion(runtime, context.host.id, context.targetPath, afterInfo, evidence);
  return {
    operation: existing === void 0 ? "create" : "update",
    version,
    before,
    after: normalizeLineEndings(content)
  };
}
function normalizeLineEndings(content) {
  return content.replaceAll("\r\n", "\n");
}
function detectLineEndings(raw) {
  const sample = raw.slice(0, 4096);
  const crlf = sample.split("\r\n").length - 1;
  return crlf > sample.split("\n").length - 1 - crlf ? "CRLF" : "LF";
}
function restoreLineEndings(content, lineEndings) {
  return lineEndings === "LF" ? content : normalizeLineEndings(content).split("\n").join("\r\n");
}
function countOccurrences(content, needle) {
  let count = 0;
  let index = 0;
  while (true) {
    const found = content.indexOf(needle, index);
    if (found === -1) return count;
    count += 1;
    index = found + needle.length;
  }
}
function applyLiteralEdit(content, oldString, newString, replaceAll, displayPath) {
  const oldNorm = normalizeLineEndings(oldString);
  if (oldNorm.length === 0) throw new FsError3("old_string must be a non-empty string", "FS_EDIT_NOT_FOUND");
  const newNorm = normalizeLineEndings(newString);
  const replacements = countOccurrences(content, oldNorm);
  if (replacements === 0) throw new FsError3(`old_string was not found in "${displayPath}"`, "FS_EDIT_NOT_FOUND");
  if (!replaceAll && replacements > 1) {
    throw new FsError3(`old_string matched ${replacements} times in "${displayPath}"; provide a more specific old_string or set replace_all to true`, "FS_AMBIGUOUS_EDIT");
  }
  return { content: content.split(oldNorm).join(newNorm), replacements };
}
async function editRemoteText(runtime, target, edit, expected, signal, policy) {
  refusePresentSnapshot(target, "edit");
  const route = routeByCwd(String(target.targetKey));
  if (route.kind !== "remote") return runtime.originals.editText(target, edit, expected, signal, policy);
  const context = await resolveMutationContext(runtime, target, policy, signal);
  if (context === void 0) return runtime.originals.editText(target, edit, expected, signal, policy);
  return withTargetLock(runtime, realpathLockKey(context), () => editRemoteTextUnlocked(runtime, context, target, edit, expected, signal));
}
async function editRemoteTextUnlocked(runtime, context, target, edit, expected, signal) {
  throwIfFsAborted(signal);
  let existing;
  let currentVersion;
  let captured;
  try {
    const current = await currentRemoteAttrs(runtime, context, signal, { maxBytes: TEXT_CAP });
    existing = current.info;
    currentVersion = current.version;
    captured = current.content;
  } catch (error) {
    throw asFs(error, signal);
  }
  if (existing === void 0) {
    throw new FsError3(`cannot edit "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
  }
  if (existing.type !== "file") {
    throw new FsError3(`cannot edit "${target.displayPath}": not a regular file`, "FS_NOT_REGULAR_FILE");
  }
  if (expected !== void 0) {
    if (currentVersion === void 0) {
      throw new FsError3(`cannot edit "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
    }
    const comparison = compareRemoteVersion(expected.version, currentVersion);
    if (comparison === "unavailable") {
      throw new FsError3(`cannot verify "${target.displayPath}" before editing: remote version evidence is unavailable`, "FS_IO_ERROR");
    }
    if (comparison !== "match") {
      throw new FsError3(`cannot edit "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
    }
  }
  let raw;
  if (captured !== void 0) {
    raw = captured;
  } else {
    try {
      raw = await runtime.access.pool.sftpRead(context.host, context.secret, context.targetPath, TEXT_CAP, signal);
    } catch (error) {
      throw asFs(error, signal);
    }
    throwIfFsAborted(signal);
  }
  if (raw.includes(0)) throw new FsError3(`cannot edit "${target.displayPath}": binary file`, "FS_NOT_TEXT");
  let decoded;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    throw new FsError3(`cannot edit "${target.displayPath}": not UTF-8 text`, "FS_NOT_TEXT");
  }
  const before = normalizeLineEndings(decoded);
  const edited = applyLiteralEdit(before, edit.oldString, edit.newString, edit.replaceAll, target.displayPath);
  const content = restoreLineEndings(edited.content, detectLineEndings(decoded));
  try {
    await commitRemoteText(context.pool, context.host, context.secret, context.status, context.mode, context.roots, context.targetPath, content, signal, existing.mode, expected === void 0 ? void 0 : { kind: "replaceIfVersion", version: expected.version });
  } catch (error) {
    rethrowCommitFailure(runtime, context, error, signal);
  }
  runtime.meta.forgetAttrs(context.host.id, context.targetPath, true);
  runtime.meta.forgetRealpath(context.host.id, context.targetPath);
  let afterInfo;
  try {
    afterInfo = await runtime.access.pool.sftpAttrs(context.host, context.secret, context.targetPath, true);
  } catch (error) {
    throw asFs(error, signal);
  }
  if (afterInfo === void 0) {
    throw new FsError3(`"${target.displayPath}" disappeared while its edit was being verified`, "FS_IO_ERROR");
  }
  const evidence = await remoteVersionEvidence(context.pool, context.host, context.secret, context.targetPath, signal, { hash: true, content: Buffer.from(content) });
  const afterVersion = bumpVersion(runtime, context.host.id, context.targetPath, afterInfo, evidence);
  return { version: afterVersion, before, after: edited.content };
}
function patchMutationsAvailable(originals) {
  return typeof originals.patchText === "function" && typeof originals.deleteFile === "function" && typeof originals.moveFile === "function";
}
async function withTargetLocks(runtime, keys, action) {
  const ordered = [...new Set(keys)].sort();
  const step = (index) => index >= ordered.length ? action() : withTargetLock(runtime, ordered[index], () => step(index + 1));
  return step(0);
}
function forgetTarget(runtime, hostId, remotePath) {
  runtime.meta.forgetAttrs(hostId, remotePath, true);
  runtime.meta.forgetAttrs(hostId, remotePath, false);
  runtime.meta.forgetRealpath(hostId, remotePath);
}
function rethrowCommitFailure(runtime, context, error, signal) {
  const failure2 = asFs(error, signal);
  forgetTarget(runtime, context.host.id, context.targetPath);
  throw failure2;
}
async function requireRemoteFile(runtime, context, target, expected, signal, verb, rejectFinalSymlink, capture) {
  throwIfFsAborted(signal);
  const route = routeByCwd(String(target.targetKey));
  if (route.kind !== "remote") {
    throw new FsError3(`cannot ${verb} "${target.displayPath}": not a remote target`, "FS_IO_ERROR");
  }
  let info;
  try {
    info = await uncachedAttrs(runtime, context.host, context.secret, route.remoteCwd, false, signal);
  } catch (error) {
    throw asFs(error, signal);
  }
  if (info === void 0) {
    throw new FsError3(`cannot ${verb} "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
  }
  if (info.type === "symlink" && rejectFinalSymlink) {
    throw new FsError3(`cannot ${verb} "${target.displayPath}": not a regular file`, "FS_PERMISSION_DENIED");
  }
  if (info.type !== "file" && info.type !== "symlink") {
    throw new FsError3(`cannot ${verb} "${target.displayPath}": not a regular file`, "FS_NOT_REGULAR_FILE");
  }
  let version;
  let followed;
  let content;
  let captureFailed;
  try {
    const current = await currentRemoteAttrs(runtime, context, signal, capture);
    version = current.version;
    followed = current.info;
    content = current.content;
    captureFailed = current.captureFailed;
  } catch (error) {
    throw asFs(error, signal);
  }
  if (followed !== void 0 && followed.type !== "file") {
    throw new FsError3(`cannot ${verb} "${target.displayPath}": not a regular file`, "FS_NOT_REGULAR_FILE");
  }
  if (version === void 0) {
    throw new FsError3(`cannot ${verb} "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
  }
  if (expected !== void 0) {
    const comparison = compareRemoteVersion(expected.version, version);
    if (comparison === "unavailable") {
      throw new FsError3(`cannot verify "${target.displayPath}" before ${verb}: remote version evidence is unavailable`, "FS_IO_ERROR");
    }
    if (comparison !== "match") {
      throw new FsError3(`cannot ${verb} "${target.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
    }
  }
  return {
    context,
    info: followed ?? info,
    version,
    ...content === void 0 ? {} : { content },
    ...captureFailed === true ? { captureFailed: true } : {}
  };
}
async function readRemoteSourceText(runtime, context, target, signal, content) {
  let raw;
  if (content !== void 0) {
    raw = content;
  } else {
    try {
      raw = await runtime.access.pool.sftpRead(context.host, context.secret, context.targetPath, TEXT_CAP, signal);
    } catch (error) {
      throw asFs(error, signal);
    }
    throwIfFsAborted(signal);
  }
  if (raw.includes(0)) throw new FsError3(`cannot edit "${target.displayPath}": binary file`, "FS_NOT_TEXT");
  let decoded;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    throw new FsError3(`cannot edit "${target.displayPath}": not UTF-8 text`, "FS_NOT_TEXT");
  }
  return { before: normalizeLineEndings(decoded), lineEndings: detectLineEndings(decoded) };
}
async function boundedRemoteBefore(runtime, context, signal, content, captureFailed = false) {
  if (captureFailed) return null;
  try {
    const raw = content ?? await runtime.access.pool.sftpRead(context.host, context.secret, context.targetPath, DIFF_BASIS_MAX_BYTES, signal);
    throwIfFsAborted(signal);
    if (raw.includes(0)) return null;
    return normalizeLineEndings(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch (error) {
    if (error instanceof FsError3) throw error;
    return null;
  }
}
async function versionAfterRemoteWrite(runtime, context, target, committedContent, signal) {
  forgetTarget(runtime, context.host.id, context.targetPath);
  let afterInfo;
  try {
    afterInfo = await runtime.access.pool.sftpAttrs(context.host, context.secret, context.targetPath, true);
  } catch (error) {
    throw asFs(error, signal);
  }
  if (afterInfo === void 0) {
    throw new FsError3(`"${target.displayPath}" disappeared while its write was being verified`, "FS_IO_ERROR");
  }
  const evidence = await remoteVersionEvidence(context.pool, context.host, context.secret, context.targetPath, signal, { hash: true, content: Buffer.from(committedContent) });
  return bumpVersion(runtime, context.host.id, context.targetPath, afterInfo, evidence);
}
function patchFailureError(target, failure2) {
  return new FsError3(
    `cannot patch "${target.displayPath}": hunk at patch line ${failure2.hunkLineNumber} (${failure2.stage}) does not match`,
    "FS_PATCH_MISMATCH"
  );
}
async function patchRemoteText(runtime, target, hunks, expected, signal, policy) {
  refusePresentSnapshot(target, "patch");
  const route = routeByCwd(String(target.targetKey));
  if (route.kind !== "remote") return runtime.originals.patchText(target, hunks, expected, signal, policy);
  const context = await resolveMutationContext(runtime, target, policy, signal);
  if (context === void 0) return runtime.originals.patchText(target, hunks, expected, signal, policy);
  return withTargetLock(runtime, realpathLockKey(context), () => patchRemoteTextUnlocked(runtime, context, target, hunks, expected, signal));
}
async function patchRemoteTextUnlocked(runtime, context, target, hunks, expected, signal) {
  const { info, content } = await requireRemoteFile(runtime, context, target, expected, signal, "patch", false, { maxBytes: TEXT_CAP });
  const { before, lineEndings } = await readRemoteSourceText(runtime, context, target, signal, content);
  const result = applyHunks(before, hunks);
  if (!result.ok) throw patchFailureError(target, result.failure);
  const after = result.after;
  const committed = restoreLineEndings(after, lineEndings);
  try {
    await commitRemoteText(
      context.pool,
      context.host,
      context.secret,
      context.status,
      context.mode,
      context.roots,
      context.targetPath,
      committed,
      signal,
      info.mode,
      expected === void 0 ? void 0 : { kind: "replaceIfVersion", version: expected.version }
    );
  } catch (error) {
    rethrowCommitFailure(runtime, context, error, signal);
  }
  const version = await versionAfterRemoteWrite(runtime, context, target, committed, signal);
  return { version, before, after };
}
async function deleteRemoteFile(runtime, target, expected, signal, policy) {
  refusePresentSnapshot(target, "delete");
  const route = routeByCwd(String(target.targetKey));
  if (route.kind !== "remote") return runtime.originals.deleteFile(target, expected, signal, policy);
  const context = await resolveMutationContext(runtime, target, policy, signal);
  if (context === void 0) return runtime.originals.deleteFile(target, expected, signal, policy);
  return withTargetLock(runtime, realpathLockKey(context), () => deleteRemoteFileUnlocked(runtime, context, target, expected, signal));
}
async function deleteRemoteFileUnlocked(runtime, context, target, expected, signal) {
  const { content, captureFailed } = await requireRemoteFile(runtime, context, target, expected, signal, "delete", true, { maxBytes: DIFF_BASIS_MAX_BYTES });
  const before = await boundedRemoteBefore(runtime, context, signal, content, captureFailed);
  try {
    await commitRemoteDelete(
      context.pool,
      context.host,
      context.secret,
      context.status,
      context.mode,
      context.roots,
      context.targetPath,
      signal,
      expected
    );
  } catch (error) {
    rethrowCommitFailure(runtime, context, error, signal);
  }
  forgetTarget(runtime, context.host.id, context.targetPath);
  return { before };
}
async function moveRemoteFile(runtime, source, destination, options = {}, signal = void 0, policy = void 0) {
  refusePresentSnapshot(source, "move");
  refusePresentSnapshot(destination, "move onto");
  const sourceRoute = routeByCwd(String(source.targetKey));
  const destinationRoute = routeByCwd(String(destination.targetKey));
  if (sourceRoute.kind !== "remote" && destinationRoute.kind !== "remote") {
    return runtime.originals.moveFile(source, destination, options, signal, policy);
  }
  if (sourceRoute.kind !== "remote" || destinationRoute.kind !== "remote" || sourceRoute.hostId !== destinationRoute.hostId) {
    throw new FsError3("cannot move between a remote workspace and this computer", "FS_SANDBOX_DENIED");
  }
  if (String(source.targetKey) === String(destination.targetKey)) {
    throw new FsError3(`cannot move "${source.displayPath}" to itself`, "FS_SAME_TARGET");
  }
  const sourceContext = await resolveMutationContext(runtime, source, policy, signal);
  const destinationContext = await resolveMutationContext(runtime, destination, policy, signal);
  if (sourceContext === void 0 || destinationContext === void 0) {
    throw new FsError3(`cannot move "${source.displayPath}" to a non-remote destination`, "FS_SANDBOX_DENIED");
  }
  return withTargetLocks(runtime, [
    realpathLockKey(sourceContext),
    realpathLockKey(destinationContext)
  ], () => moveRemoteFileUnlocked(runtime, sourceContext, destinationContext, source, destination, options, signal));
}
async function moveRemoteFileUnlocked(runtime, sourceContext, destinationContext, source, destination, options, signal) {
  const { info: sourceInfo, content: sourceContent, captureFailed: sourceCaptureFailed } = await requireRemoteFile(runtime, sourceContext, source, options.expectedSource, signal, "move", true, { maxBytes: TEXT_CAP });
  if (sourceContext.targetPath === destinationContext.targetPath) {
    throw new FsError3(`cannot move "${source.displayPath}" to itself`, "FS_SAME_TARGET");
  }
  const wantDestinationBasis = sourceCaptureFailed !== true && (sourceContent === void 0 || sourceContent.length < DIFF_BASIS_MAX_BYTES);
  let existing;
  let existingVersion;
  let destinationBasis;
  let destinationCaptureFailed = false;
  try {
    const current = await currentRemoteAttrs(runtime, destinationContext, signal, wantDestinationBasis ? { maxBytes: DIFF_BASIS_MAX_BYTES } : void 0);
    existing = current.info;
    existingVersion = current.version;
    destinationBasis = current.content;
    destinationCaptureFailed = current.captureFailed === true;
  } catch (error) {
    throw asFs(error, signal);
  }
  if (existing !== void 0 && existing.type !== "file") {
    throw new FsError3(`cannot write "${destination.displayPath}": not a regular file`, "FS_NOT_REGULAR_FILE");
  }
  const intent = options.expectedDestination;
  if (intent?.kind === "createIfAbsent" && existing !== void 0) {
    throw new FsError3(`cannot overwrite existing "${destination.displayPath}" without reading it first`, "FS_NOT_OBSERVED");
  }
  if (intent?.kind === "replaceIfVersion") {
    if (existing === void 0 || existingVersion === void 0) {
      throw new FsError3(`cannot write "${destination.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
    }
    const comparison = compareRemoteVersion(intent.version, existingVersion);
    if (comparison === "unavailable") {
      throw new FsError3(`cannot verify "${destination.displayPath}" before writing: remote version evidence is unavailable`, "FS_IO_ERROR");
    }
    if (comparison !== "match") {
      throw new FsError3(`cannot write "${destination.displayPath}": file changed since it was read`, "FS_STALE_VERSION");
    }
  }
  const { before: sourceText, lineEndings } = await readRemoteSourceText(runtime, sourceContext, source, signal, sourceContent);
  let after = sourceText;
  if (options.hunks !== void 0) {
    const result = applyHunks(sourceText, options.hunks);
    if (!result.ok) throw patchFailureError(source, result.failure);
    after = result.after;
  }
  const content = restoreLineEndings(after, lineEndings);
  const sourceBefore = Buffer.byteLength(sourceText, "utf8") < DIFF_BASIS_MAX_BYTES ? sourceText : null;
  const destinationBefore = existing !== void 0 && wantDestinationBasis ? await boundedRemoteBefore(runtime, destinationContext, signal, destinationBasis, destinationCaptureFailed) : null;
  try {
    await commitRemoteText(
      destinationContext.pool,
      destinationContext.host,
      destinationContext.secret,
      destinationContext.status,
      destinationContext.mode,
      destinationContext.roots,
      destinationContext.targetPath,
      content,
      signal,
      sourceInfo.mode,
      intent
    );
  } catch (error) {
    rethrowCommitFailure(runtime, destinationContext, error, signal);
  }
  const destinationOutcome = {
    operation: existing === void 0 ? "create" : "update",
    version: await versionAfterRemoteWrite(runtime, destinationContext, destination, content, signal),
    before: destinationBefore,
    after
  };
  try {
    await commitRemoteDelete(
      sourceContext.pool,
      sourceContext.host,
      sourceContext.secret,
      sourceContext.status,
      sourceContext.mode,
      sourceContext.roots,
      sourceContext.targetPath,
      signal,
      options.expectedSource
    );
  } catch (error) {
    const failure2 = asFs(error, signal);
    if (failure2.code === "FS_IO_ERROR" || failure2.code === "FS_ABORTED") {
      forgetTarget(runtime, sourceContext.host.id, sourceContext.targetPath);
    }
    return {
      sourceBefore,
      destination: destinationOutcome,
      sourceDeleted: false,
      sourceFailure: { code: failure2.code, message: failure2.message }
    };
  }
  forgetTarget(runtime, sourceContext.host.id, sourceContext.targetPath);
  return { sourceBefore, destination: destinationOutcome, sourceDeleted: true };
}
function containsRemote(runtime, parent, child) {
  const rawLeft = runtime.identity.get(String(parent.targetKey));
  const rawRight = runtime.identity.get(String(child.targetKey));
  const left = rawLeft !== void 0 && runtime.meta.isRealpathFresh(rawLeft.at) ? rawLeft : void 0;
  const right = rawRight !== void 0 && runtime.meta.isRealpathFresh(rawRight.at) ? rawRight : void 0;
  if (left !== void 0 && right !== void 0) {
    touchIdentity(runtime, String(parent.targetKey));
    touchIdentity(runtime, String(child.targetKey));
    if (left.hostId !== right.hostId) return false;
    return remotePathInside(left.remoteReal, right.remoteReal);
  }
  if (left !== void 0 || right !== void 0) return false;
  if (routeByCwd(String(parent.targetKey)).kind === "remote" || routeByCwd(String(child.targetKey)).kind === "remote") return false;
  return runtime.originals.contains(parent, child);
}
var NOT_A_LINK = /not a symbolic link|not a symlink|^failure$|^invalid argument$/i;
function isNotALink(error) {
  if (!(error instanceof SshFailure)) return false;
  if (error.status !== void 0 && error.status !== SFTP_STATUS.FAILURE) return false;
  return NOT_A_LINK.test(error.message.trim());
}
async function attrsFor(runtime, host, secret, remotePath, follow, signal) {
  const fresh = runtime.meta.attrs(host.id, remotePath, follow, false);
  if (fresh.hit) return fresh.value;
  const ticket = runtime.meta.attrTicket(host.id);
  const info = await uncachedAttrs(runtime, host, secret, remotePath, follow, signal);
  runtime.meta.rememberAttrs(host.id, remotePath, follow, info, ticket);
  return info;
}
async function uncachedAttrs(runtime, host, secret, remotePath, follow, signal) {
  const info = await runtime.access.pool.sftpAttrs(host, secret, remotePath, follow);
  throwIfFsAborted(signal);
  if (info === void 0 || info.mode !== void 0 || info.type !== "other") return info;
  if (!follow) {
    const kind = await linkKind(runtime, host, secret, remotePath, signal);
    if (kind === "symlink") return { ...info, type: "symlink" };
    if (kind === "unknown") return info;
  }
  try {
    await runtime.access.pool.sftpProbeDir(host, secret, remotePath);
    throwIfFsAborted(signal);
    return { ...info, type: "directory" };
  } catch (error) {
    throwIfFsAborted(signal);
    if (error instanceof FsError3) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (isRemoteMissing(error) || isSftpPermissionDenied(error)) return info;
    return { ...info, type: "file" };
  }
}
async function linkKind(runtime, host, secret, remotePath, signal) {
  try {
    await runtime.access.pool.sftpReadLink(host, secret, remotePath);
    throwIfFsAborted(signal);
    return "symlink";
  } catch (error) {
    throwIfFsAborted(signal);
    if (error instanceof FsError3) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (isNotALink(error)) return "not-link";
    if (isRemoteMissing(error)) return "not-link";
    return "unknown";
  }
}
function watchRemote(runtime, target, changed, signal) {
  if (signal.aborted) return Promise.reject(new FsError3("aborted", "FS_ABORTED"));
  if (routeByCwd(String(target.targetKey)).kind === "remote") {
    return Promise.reject(new FsError3("SFTP has no directory watch", "FS_IO_ERROR"));
  }
  return runtime.originals.watch(target, changed, signal);
}
async function realRemote(runtime, host, secret, lexical, signal) {
  const normalized = posix11.normalize(lexical);
  const cached = runtime.meta.realpath(host.id, normalized, false);
  if (cached !== void 0) return cached;
  const value = await walkReal(runtime, host, secret, normalized, signal);
  runtime.meta.rememberRealpath(host.id, normalized, value);
  return value;
}
async function walkReal(runtime, host, secret, lexical, signal) {
  let cursor = lexical;
  const missing = [];
  while (true) {
    throwIfFsAborted(signal);
    const known = runtime.meta.realpath(host.id, cursor, false);
    if (known !== void 0) {
      const composed = normalizeRemoteDirectory(composeCreatedPath(known, missing));
      if (composed === null) throw new FsError3(`remote path is not absolute: ${cursor}`, "FS_IO_ERROR");
      return composed;
    }
    try {
      const real = normalizeRemoteDirectory(await runtime.access.pool.sftpRealpath(host, secret, cursor));
      if (real === null) throw new FsError3(`remote path is not absolute: ${cursor}`, "FS_IO_ERROR");
      runtime.meta.rememberRealpath(host.id, cursor, real);
      const composed = normalizeRemoteDirectory(composeCreatedPath(real, missing));
      if (composed === null) throw new FsError3(`remote path is not absolute: ${cursor}`, "FS_IO_ERROR");
      return composed;
    } catch (error) {
      if (error instanceof FsError3) throw error;
      if (!isRemoteMissing(error)) throw error;
      if (cursor === "/") {
        const composed = normalizeRemoteDirectory(composeCreatedPath("/", missing));
        if (composed === null) throw new FsError3("remote path is not absolute: /", "FS_IO_ERROR");
        return composed;
      }
      missing.unshift(posix11.basename(cursor));
      const parent = posix11.dirname(cursor);
      if (parent === cursor) throw new FsError3(`remote path is not absolute: ${lexical}`, "FS_IO_ERROR");
      cursor = parent;
    }
  }
}
function placeOf(runtime, target) {
  const key = String(target.targetKey);
  const recorded = runtime.identity.get(key);
  if (recorded !== void 0 && runtime.meta.isRealpathFresh(recorded.at)) {
    return { host: hostOf(runtime, recorded.hostId), remote: recorded.remoteReal };
  }
  const route = routeByCwd(key);
  if (route.kind !== "remote") return void 0;
  return { host: hostOf(runtime, route.hostId), remote: route.remoteCwd };
}
async function verifiedPlace(runtime, target, expected, signal) {
  const key = String(target.targetKey);
  const route = routeByCwd(key);
  if (route.kind !== "remote") return void 0;
  const host = hostOf(runtime, route.hostId);
  const secret = await runtime.access.secret(host);
  throwIfFsAborted(signal);
  const lexical = route.remoteCwd;
  const ticket = runtime.meta.attrTicket(host.id);
  let info = await uncachedAttrs(runtime, host, secret, lexical, false, signal);
  throwIfFsAborted(signal);
  if (info === void 0) throw new FsError3(`no entry at "${target.displayPath}"`, "FS_NOT_FOUND");
  let effective = lexical;
  if (info.type === "symlink") {
    const real = normalizeRemoteDirectory(await runtime.access.pool.sftpRealpath(host, secret, lexical));
    throwIfFsAborted(signal);
    if (real === null) throw new FsError3(`remote path is not absolute: ${lexical}`, "FS_IO_ERROR");
    if (!remotePathInsideAnyWorkspace(runtime, route.hostId, real)) {
      throw new FsError3(`"${target.displayPath}" points outside its workspace`, "FS_PERMISSION_DENIED");
    }
    effective = real;
    rememberIdentity(runtime, key, { hostId: route.hostId, remoteReal: real, at: runtime.now() });
    runtime.meta.rememberRealpath(host.id, lexical, real);
    runtime.meta.forgetAttrs(host.id, lexical, true);
    info = await uncachedAttrs(runtime, host, secret, real, true, signal);
    throwIfFsAborted(signal);
    if (info === void 0) throw new FsError3(`no entry at "${target.displayPath}"`, "FS_NOT_FOUND");
  }
  const type = info.type;
  if (expected === "directory" && type !== "directory") {
    throw new FsError3(`"${target.displayPath}" is not a directory`, "FS_NOT_DIRECTORY");
  }
  if (expected === "file" && type !== "file") {
    throw new FsError3(`"${target.displayPath}" is not a regular file`, "FS_NOT_REGULAR_FILE");
  }
  runtime.meta.rememberAttrs(host.id, lexical, true, info, ticket);
  return { host, remote: effective };
}
function remotePathInsideAnyWorkspace(runtime, hostId, remotePath) {
  const roots = runtime.access.workspaceRootsOf?.(hostId);
  if (roots === void 0 || roots.length === 0) return false;
  return roots.some((root) => remotePathInside(root, remotePath));
}
function hostOf(runtime, hostId) {
  try {
    return runtime.access.requireHost(hostId);
  } catch (error) {
    throw asFs(error);
  }
}
function lexicalPath(requested, cwd) {
  if (cwd !== void 0) {
    const opened = routeByCwd(cwd);
    if (opened.kind === "remote") {
      const direct = path3.resolve(cwd, requested);
      if (isPresentCachePath(direct)) return direct;
      const directRoute = routeByCwd(direct);
      if (directRoute.kind === "remote" && directRoute.hostId === opened.hostId) return direct;
      const remote = normalizeRemoteDirectory(resolveRemotePath(requested, opened.remoteCwd, opened.placeholderCwd));
      const local = remote === null ? null : mapRemoteToLocal(opened.hostId, remote);
      if (local !== null) return local;
    }
    return path3.resolve(cwd, requested);
  }
  if (path3.isAbsolute(requested)) return path3.resolve(requested);
  return void 0;
}
function versionKey(hostId, remotePath) {
  return `${hostId}\0${remotePath}`;
}
function baseVersion(info) {
  return `${info.mtime}:${info.size}`;
}
function rememberDescriptor(runtime, key, base, evidence) {
  if (evidence.strong === void 0 && evidence.hash === void 0) runtime.descriptors.delete(key);
  else runtime.descriptors.set(key, { base, ...evidence });
  if (runtime.descriptors.size > META_CAP) {
    const oldest = runtime.descriptors.keys().next().value;
    if (oldest !== void 0) runtime.descriptors.delete(oldest);
  }
}
function cachedEvidence(runtime, key, base) {
  const descriptor = runtime.descriptors.get(key);
  if (descriptor === void 0 || descriptor.base !== base) return void 0;
  return { ...descriptor.strong !== void 0 ? { strong: descriptor.strong } : {}, ...descriptor.hash !== void 0 ? { hash: descriptor.hash } : {} };
}
function rememberGeneration(runtime, key, generation) {
  runtime.versions.set(key, generation);
  if (runtime.versions.size > META_CAP) {
    const oldest = runtime.versions.keys().next().value;
    if (oldest !== void 0) runtime.versions.delete(oldest);
  }
}
function generationFor(runtime, key) {
  return runtime.versions.get(key);
}
function versionFor(runtime, hostId, remotePath, info, evidence) {
  const key = versionKey(hostId, remotePath);
  const base = baseVersion(info);
  const effective = evidence !== void 0 && (evidence.strong !== void 0 || evidence.hash !== void 0) ? evidence : cachedEvidence(runtime, key, base);
  const generation = generationFor(runtime, key);
  return remoteVersionToken({
    base,
    ...effective?.strong !== void 0 ? { strong: effective.strong } : {},
    ...effective?.hash !== void 0 ? { hash: effective.hash } : {},
    ...generation !== void 0 ? { generation } : {}
  });
}
function bumpVersion(runtime, hostId, remotePath, info, evidence) {
  const key = versionKey(hostId, remotePath);
  const base = baseVersion(info);
  rememberDescriptor(runtime, key, base, evidence);
  const generation = (runtime.versions.get(key) ?? 0) + 1;
  rememberGeneration(runtime, key, generation);
  return remoteVersionToken({
    base,
    ...evidence.strong !== void 0 ? { strong: evidence.strong } : {},
    ...evidence.hash !== void 0 ? { hash: evidence.hash } : {},
    generation
  });
}
function compareRemoteVersion(expected, current) {
  const left = parseRemoteVersion(expected);
  const right = parseRemoteVersion(current);
  if (left === void 0 || right === void 0) return String(expected) === String(current) ? "match" : "stale";
  if (left.base !== right.base) return "stale";
  if (left.generation !== void 0 && right.generation !== void 0 && left.generation !== right.generation) {
    return "stale";
  }
  if (left.strong !== void 0 && right.strong !== void 0) return left.strong === right.strong ? "match" : "stale";
  if (left.hash !== void 0 && right.hash !== void 0) return left.hash === right.hash ? "match" : "stale";
  if (left.strong !== void 0 || left.hash !== void 0 || right.strong !== void 0 || right.hash !== void 0) return "unavailable";
  return "unavailable";
}
function infoOf(info, version) {
  const type = info.type === "file" || info.type === "directory" ? info.type : "other";
  return { version, type, size: info.size };
}
function pathInfo(info, version) {
  return { version, type: info.type, size: info.size };
}
function throwIfFsAborted(signal) {
  if (signal?.aborted === true) throw new FsError3("aborted", "FS_ABORTED");
}
var MetaCache = class {
  constructor(now, realTtl, attrTtl) {
    this.now = now;
    this.realTtl = realTtl;
    this.attrTtl = attrTtl;
  }
  realPaths = /* @__PURE__ */ new Map();
  attrEntries = /* @__PURE__ */ new Map();
  /** Bumped when a host's attributes are dropped, so an in-flight probe cannot write them back. */
  attrEpoch = /* @__PURE__ */ new Map();
  realpath(hostId, remotePath, stale) {
    const hit = this.read(this.realPaths, `${hostId}\0${remotePath}`, stale, this.realTtl);
    return hit.hit ? hit.value : void 0;
  }
  rememberRealpath(hostId, remotePath, value) {
    this.write(this.realPaths, `${hostId}\0${remotePath}`, value);
  }
  /** Drop one path's cached realpath after it was observed as a symlink. */
  forgetRealpath(hostId, remotePath) {
    this.realPaths.delete(`${hostId}\0${remotePath}`);
  }
  /** Drop one path's cached attributes after its type changed. */
  forgetAttrs(hostId, remotePath, follow) {
    this.attrEntries.delete(`${hostId}\0${follow ? "s" : "l"}\0${remotePath}`);
  }
  /** Generation a probe must present to store attributes captured before a flush. */
  attrTicket(hostId) {
    return this.attrEpoch.get(hostId) ?? 0;
  }
  /**
   * Drop every cached attribute for one host and invalidate probes already in flight.
   *
   * Realpath entries stay: those have their own short TTL, and forgetting them
   * here would make a command's exit also forget which directory a symlink
   * pointed at. The generation moves first, so a probe that read the old
   * generation cannot `rememberAttrs` after this returns.
   */
  forgetHostAttrs(hostId) {
    this.attrEpoch.set(hostId, this.attrTicket(hostId) + 1);
    const prefix = `${hostId}\0`;
    for (const key of this.attrEntries.keys()) {
      if (key.startsWith(prefix)) this.attrEntries.delete(key);
    }
  }
  /** Whether an identity captured at `at` is still inside the realpath window. */
  isRealpathFresh(at) {
    return this.now() - at < this.realTtl;
  }
  attrs(hostId, remotePath, follow, stale) {
    return this.read(this.attrEntries, `${hostId}\0${follow ? "s" : "l"}\0${remotePath}`, stale, this.attrTtl);
  }
  rememberAttrs(hostId, remotePath, follow, value, ticket) {
    if (this.attrTicket(hostId) !== ticket) return;
    this.write(this.attrEntries, `${hostId}\0${follow ? "s" : "l"}\0${remotePath}`, value);
  }
  invalidateHost(hostId) {
    this.forgetHostAttrs(hostId);
    const prefix = `${hostId}\0`;
    for (const key of this.realPaths.keys()) if (key.startsWith(prefix)) this.realPaths.delete(key);
  }
  read(map, key, stale, ttl) {
    const entry = map.get(key);
    if (entry === void 0) return { hit: false };
    if (!stale && this.now() - entry.at >= ttl) return { hit: false };
    return { hit: true, value: entry.value };
  }
  write(map, key, value) {
    if (map.has(key)) map.delete(key);
    map.set(key, { at: this.now(), value });
    while (map.size > META_CAP) {
      const oldest = map.keys().next().value;
      if (oldest === void 0) break;
      map.delete(oldest);
    }
  }
};
function isSoftFailure(error) {
  if (!(error instanceof SshFailure)) return false;
  if (error.status === SFTP_STATUS.OP_UNSUPPORTED) return false;
  if (isRemoteMissing(error)) return false;
  return !isSftpPermissionDenied(error);
}
async function softenAttrs(error, signal, stale, present, local) {
  throwIfFsAborted(signal);
  if (!isSoftFailure(error)) throw asFs(error, signal);
  if (stale.hit) return stale.value === void 0 ? void 0 : present(stale.value);
  try {
    return await local();
  } catch (localError) {
    throwIfFsAborted(signal);
    if (localError instanceof FsError3 && localError.code === "FS_ABORTED") throw localError;
    return void 0;
  }
}
function asFs(error, signal) {
  if (signal?.aborted === true) return new FsError3("aborted", "FS_ABORTED");
  if (error instanceof FsError3) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof SandboxUnavailableError4) return new FsError3(message, "FS_SANDBOX_DENIED");
  if (isRemoteMissing(error)) return new FsError3(message, "FS_NOT_FOUND");
  if (isSftpPermissionDenied(error)) return new FsError3(message, "FS_PERMISSION_DENIED");
  if (isByteLimitExceeded(error)) return new FsError3(message, "FS_TOO_LARGE");
  if (/over the /i.test(message) && /byte limit/i.test(message)) return new FsError3(message, "FS_TOO_LARGE");
  return new FsError3(message, "FS_IO_ERROR");
}
function bindOriginals(fs) {
  return {
    resolve: fs.resolve.bind(fs),
    lstat: fs.lstat.bind(fs),
    stat: fs.stat.bind(fs),
    listDir: fs.listDir.bind(fs),
    readText: fs.readText.bind(fs),
    streamText: fs.streamText.bind(fs),
    readBytes: fs.readBytes.bind(fs),
    readByteRange: fs.readByteRange.bind(fs),
    writeText: fs.writeText.bind(fs),
    editText: fs.editText.bind(fs),
    contains: fs.contains.bind(fs),
    watch: fs.watch.bind(fs)
  };
}
function bindOptionalMutations(fs, originals) {
  const patch = fs;
  if (typeof patch.patchText === "function") originals.patchText = patch.patchText.bind(fs);
  if (typeof patch.deleteFile === "function") originals.deleteFile = patch.deleteFile.bind(fs);
  if (typeof patch.moveFile === "function") originals.moveFile = patch.moveFile.bind(fs);
  return originals;
}
function refusePresentSnapshot(target, verb) {
  if (!isPresentCachePath(String(target.targetKey))) return;
  throw new FsError3(
    `cannot ${verb} "${target.displayPath}": it is a read-only delivery snapshot; present the remote file again to deliver updated content`,
    "FS_PERMISSION_DENIED"
  );
}
function guardRemoteMutation(surface, originals, restorers, key) {
  const saved = originals[key];
  if (typeof saved !== "function") return;
  const own = Object.hasOwn(surface, key);
  const targetOf = (value) => {
    const record = typeof value === "object" && value !== null ? value : void 0;
    return String(record?.targetKey ?? "");
  };
  const refuse = (displayPath) => Promise.reject(new FsError3(
    `remote workspace: ${displayPath} cannot be changed by this operation; use write or edit instead`,
    "FS_SANDBOX_DENIED"
  ));
  const refuseSnapshot = (target, verb) => {
    try {
      refusePresentSnapshot(target, verb);
      return void 0;
    } catch (error) {
      return Promise.reject(error);
    }
  };
  const replacement = key === "moveFile" ? (source, destination, ...rest) => {
    const frozen = refuseSnapshot(source, "move") ?? refuseSnapshot(destination, "move onto");
    if (frozen !== void 0) return frozen;
    if (routeByCwd(targetOf(source)).kind === "remote") return refuse(String(source?.displayPath ?? "the source"));
    if (routeByCwd(targetOf(destination)).kind === "remote") return refuse(String(destination?.displayPath ?? "the destination"));
    return saved.call(surface, source, destination, ...rest);
  } : (target, ...rest) => {
    const frozen = refuseSnapshot(target, key === "deleteFile" ? "delete" : "patch");
    if (frozen !== void 0) return frozen;
    if (routeByCwd(targetOf(target)).kind === "remote") return refuse(String(target?.displayPath ?? "the target"));
    return saved.call(surface, target, ...rest);
  };
  surface[key] = replacement;
  restorers.push(() => {
    if (own) surface[key] = saved;
    else Reflect.deleteProperty(surface, key);
  });
}
function replaceMethod(fs, key, next) {
  const own = Object.hasOwn(fs, key);
  const saved = fs[key];
  fs[key] = next;
  return () => {
    if (own) fs[key] = saved;
    else Reflect.deleteProperty(fs, key);
  };
}
function marked(fs) {
  return fs[MARKER] === true;
}
function unwrap4(service) {
  const branded = service;
  const inner = branded[symbols4.original];
  return typeof inner === "object" && inner !== null ? inner : service;
}
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/uploads.ts
import { stat as stat5 } from "node:fs/promises";
import path4 from "node:path";
import { posix as posix12 } from "node:path";
import { symbols as symbols5 } from "@deepseek-ai/cordis";
var UPLOAD_CAP = 1024 * 1024 * 1024;
var UPLOAD_FRESH_MS = 6e4;
var LEAF_MAX = 120;
function uploadCeiling(configured) {
  if (configured === void 0) return { bytes: UPLOAD_CAP, source: "upload" };
  if (configured > 0) return { bytes: configured, source: "transfer" };
  return { bytes: 0, source: "transfer" };
}
function withinCeiling(bytes, ceiling) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return false;
  if (ceiling <= 0) return true;
  return bytes <= ceiling;
}
var MARKER2 = Symbol("dsh-permission-remote.uploads");
function uploadLeaf(name2) {
  const stripped = posix12.basename(name2).replace(/^\.+/, "");
  const safe = stripped.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, LEAF_MAX);
  return safe.length === 0 ? "file" : safe;
}
var SHA256_PREFIX = "sha256:";
function uploadDigest(attachmentId) {
  if (attachmentId.includes("/") || attachmentId.includes("\\") || attachmentId.includes("\0")) {
    throw new Error("attachment id is not a safe digest");
  }
  const hex = attachmentId.startsWith(SHA256_PREFIX) ? attachmentId.slice(SHA256_PREFIX.length) : attachmentId;
  if (!/^[0-9a-fA-F]{16,}$/.test(hex)) throw new Error("attachment id is not a safe digest");
  return hex.slice(0, 16).toLowerCase();
}
function remoteUploadPath(home, attachmentId, name2) {
  const digest = uploadDigest(attachmentId);
  const root = normalizeRemoteDirectory(home);
  if (root === null) throw new Error("remote home is not an absolute path");
  return posix12.join(root, ".dsh-permission-remote", "uploads", digest, uploadLeaf(name2));
}
function installRemoteUploads(ctx, access) {
  let service;
  try {
    service = ctx.get("fs");
  } catch (error) {
    ctx.logger?.warn(`[@dsh-permission-remote] remote uploads skipped: filesystem service is unavailable (${errorText2(error)})`);
    return void 0;
  }
  if (typeof service !== "object" || service === null) {
    ctx.logger?.warn("[@dsh-permission-remote] remote uploads skipped: filesystem service is unavailable");
    return void 0;
  }
  const fs = unwrap5(service);
  if (marked2(fs)) {
    ctx.logger?.warn("[@dsh-permission-remote] remote uploads already installed");
    return void 0;
  }
  if (typeof fs.processPathFromHostPath !== "function") {
    ctx.logger?.warn("[@dsh-permission-remote] remote uploads skipped: filesystem has no processPathFromHostPath");
    return void 0;
  }
  const surface = fs;
  const records = /* @__PURE__ */ new Map();
  const flights = /* @__PURE__ */ new Map();
  const homes2 = /* @__PURE__ */ new Map();
  const epochs = /* @__PURE__ */ new Map();
  const own = Object.hasOwn(surface, "processPathFromHostPath");
  const saved = surface.processPathFromHostPath;
  const original = saved.bind(surface);
  surface.processPathFromHostPath = (hostPath) => mappedPath(ctx, records, original, hostPath);
  let removeListener;
  try {
    removeListener = ctx.on("llm/stream", (options, next) => {
      if (typeof options.sessionId !== "string" || options.sessionId.length === 0) return next();
      const route = sessionRoute2(ctx, options.sessionId);
      if (route === void 0) return next();
      return (async function* () {
        if (isAborted(options.signal)) throw abortError6();
        await stageAll(ctx, access, records, flights, homes2, epochs, route, options);
        if (isAborted(options.signal)) throw abortError6();
        yield* next();
      })();
    });
    Object.defineProperty(fs, MARKER2, { value: true, configurable: true, enumerable: false });
  } catch (error) {
    if (own) surface.processPathFromHostPath = saved;
    else Reflect.deleteProperty(surface, "processPathFromHostPath");
    ctx.logger?.warn(`[@dsh-permission-remote] remote uploads skipped: ${errorText2(error)}`);
    return void 0;
  }
  const remove = (() => {
    removeListener?.();
    if (own) surface.processPathFromHostPath = saved;
    else Reflect.deleteProperty(surface, "processPathFromHostPath");
    Reflect.deleteProperty(fs, MARKER2);
    records.clear();
    flights.clear();
    homes2.clear();
    epochs.clear();
  });
  remove.invalidateHost = (hostId) => {
    homes2.delete(hostId);
    epochs.set(hostId, (epochs.get(hostId) ?? 0) + 1);
    const prefix = `${hostId}\0`;
    for (const key of records.keys()) if (key.startsWith(prefix)) records.delete(key);
    for (const key of flights.keys()) if (key.startsWith(prefix)) flights.delete(key);
  };
  return remove;
}
function mappedPath(ctx, records, original, hostPath) {
  const hostId = initiatorHost(ctx);
  if (hostId === void 0) return original(hostPath);
  const record = records.get(recordKey(hostId, hostPath));
  if (record === void 0) return original(hostPath);
  if (record.kind === "failed") return void 0;
  return record.remotePath;
}
async function stageAll(ctx, access, records, flights, homes2, epochs, route, options) {
  const refs = fileRefs(ctx, options.messages);
  if (refs.length === 0) return;
  let host;
  try {
    host = access.requireHost(route.hostId);
  } catch (error) {
    if (isAborted(options.signal) || isAbort(error)) throw abortError6();
    ctx.logger?.warn(`[@dsh-permission-remote] remote upload skipped: ${errorText2(error)}`);
    for (const ref of refs) fail(records, route.hostId, ref.hostPath);
    return;
  }
  await Promise.all(refs.map((ref) => begin(ctx, access, records, flights, homes2, epochs, host, ref, options.signal)));
}
function begin(ctx, access, records, flights, homes2, epochs, host, ref, signal) {
  if (isAborted(signal)) return Promise.reject(abortError6());
  const ceiling = uploadCeiling(access.maxUploadBytes?.());
  if (!acceptable(ref, ceiling.bytes)) {
    fail(records, host.id, ref.hostPath);
    ctx.logger?.warn(`[@dsh-permission-remote] remote upload skipped for ${uploadLeaf(ref.name)}: file is not a readable upload under the ${ceiling.bytes} byte ${ceiling.source} limit`);
    return Promise.resolve();
  }
  const known = records.get(recordKey(host.id, ref.hostPath));
  if (known?.kind === "ready" && known.bytes === ref.bytes && clock(access) - known.checkedAt < UPLOAD_FRESH_MS) {
    return confirmFresh(ctx, access, homes2, host, ref, known, signal).then((kept) => {
      if (kept) return void 0;
      return startUpload(ctx, access, records, flights, homes2, epochs, host, ref, known, signal);
    });
  }
  return startUpload(ctx, access, records, flights, homes2, epochs, host, ref, known?.kind === "ready" ? known : void 0, signal);
}
function startUpload(ctx, access, records, flights, homes2, epochs, host, ref, previous, signal) {
  const flightKey = `${host.id}\0${flightIdentity(ref.attachmentId)}\0${uploadLeaf(ref.name)}`;
  const existing = flights.get(flightKey);
  if (existing !== void 0) return applyOutcome(records, access, host.id, ref, existing);
  const epoch = epochs.get(host.id) ?? 0;
  let start;
  const flight = new Promise((resolve3, reject) => {
    start = () => {
      uploadOne(ctx, access, homes2, host, ref, previous, signal).then((outcome) => {
        resolve3((epochs.get(host.id) ?? 0) === epoch ? outcome : { kind: "failed" });
      }, reject);
    };
  });
  flights.set(flightKey, flight);
  settleThen(flight, () => {
    if (flights.get(flightKey) === flight) flights.delete(flightKey);
  });
  start();
  return applyOutcome(records, access, host.id, ref, flight);
}
async function confirmFresh(ctx, access, homes2, host, ref, known, signal) {
  if (isAborted(signal)) throw abortError6();
  let leaf;
  try {
    const secret = await access.secret(host);
    if (isAborted(signal)) throw abortError6();
    const home = await homeOf(access, homes2, host);
    if (isAborted(signal)) throw abortError6();
    await assertUploadParent(access, host, secret, home, known.remotePath);
    if (access.pool.sftpAttrs !== void 0) {
      leaf = await access.pool.sftpAttrs(host, secret, known.remotePath, false);
    } else {
      const info = await access.pool.sftpStat(host, secret, known.remotePath);
      leaf = info.isDirectory ? { type: "directory", size: info.size } : { type: "file", size: info.size };
    }
  } catch (error) {
    if (isAborted(signal) || isAbort(error)) throw abortError6();
    if (!isRemoteMissing(error)) {
      ctx.logger?.warn(`[@dsh-permission-remote] remote upload recheck failed for ${uploadLeaf(ref.name)}: ${errorText2(error)}`);
    }
    return false;
  }
  if (leaf === void 0 || leaf.type !== "file" || leaf.size !== known.bytes) return false;
  if (known.mtime !== void 0 && leaf.mtime !== known.mtime) return false;
  return true;
}
function flightIdentity(attachmentId) {
  try {
    return uploadDigest(attachmentId);
  } catch {
    return attachmentId;
  }
}
function applyOutcome(records, access, hostId, ref, flight) {
  return flight.then((outcome) => {
    if (outcome.kind === "failed") {
      fail(records, hostId, ref.hostPath);
      return;
    }
    ready(records, access, hostId, ref.hostPath, outcome.remotePath, ref.bytes, outcome.mtime);
    if (outcome.aborted === true) throw abortError6();
  });
}
async function uploadOne(ctx, access, homes2, host, ref, previous, signal) {
  if (isAborted(signal)) throw abortError6();
  let home;
  let remotePath;
  try {
    home = await homeOf(access, homes2, host);
    remotePath = remoteUploadPath(home, ref.attachmentId, ref.name);
  } catch (error) {
    if (isAborted(signal) || isAbort(error)) throw abortError6();
    ctx.logger?.warn(`[@dsh-permission-remote] remote upload failed for ${uploadLeaf(ref.name)}: ${errorText2(error)}`);
    return { kind: "failed" };
  }
  try {
    const secret = await access.secret(host);
    if (isAborted(signal)) throw abortError6();
    if (access.pool.sftpAttrs !== void 0) {
      await assertUploadParent(access, host, secret, home, remotePath);
    }
    let leafMtime;
    if (access.pool.sftpAttrs !== void 0) {
      let attrs;
      try {
        attrs = await access.pool.sftpAttrs(host, secret, remotePath, false);
      } catch (error) {
        if (!isRemoteMissing(error)) {
          ctx.logger?.warn(`[@dsh-permission-remote] remote upload failed for ${uploadLeaf(ref.name)}: ${errorText2(error)}`);
          return { kind: "failed" };
        }
      }
      if (attrs !== void 0 && attrs.type !== "file" && attrs.type !== "directory") {
        ctx.logger?.warn(`[@dsh-permission-remote] remote upload failed for ${uploadLeaf(ref.name)}: the upload path is a ${attrs.type === "symlink" ? "symbolic link" : "non-regular file"}`);
        return { kind: "failed" };
      }
      if (attrs?.type === "file") leafMtime = attrs.mtime;
    }
    let info;
    try {
      info = await access.pool.sftpStat(host, secret, remotePath);
    } catch (error) {
      if (isAborted(signal) || isAbort(error)) throw abortError6();
      if (!isRemoteMissing(error)) {
        ctx.logger?.warn(`[@dsh-permission-remote] remote upload failed for ${uploadLeaf(ref.name)}: ${errorText2(error)}`);
        return { kind: "failed" };
      }
    }
    if (info?.isDirectory === true) {
      ctx.logger?.warn(`[@dsh-permission-remote] remote upload failed for ${uploadLeaf(ref.name)}: a directory is already at the upload path`);
      return { kind: "failed" };
    }
    const sameMtime = previous?.mtime === void 0 || leafMtime === previous.mtime;
    if (info !== void 0 && info.size === ref.bytes && sameMtime) return { kind: "ready", remotePath, mtime: leafMtime ?? previous?.mtime };
    const ceiling = uploadCeiling(access.maxUploadBytes?.());
    let actual = ref.bytes;
    try {
      actual = (await stat5(ref.hostPath)).size;
    } catch {
    }
    if (!withinCeiling(actual, ceiling.bytes)) {
      ctx.logger?.warn(`[@dsh-permission-remote] remote upload skipped for ${uploadLeaf(ref.name)}: local file is ${actual} bytes, over the ${ceiling.bytes} byte ${ceiling.source} limit`);
      return { kind: "failed" };
    }
    await access.pool.sftpPutFile(host, secret, ref.hostPath, remotePath, home, {
      maxBytes: ceiling.bytes,
      signal: uploadSignal(access, signal)
    });
    if (access.pool.sftpAttrs !== void 0) {
      const written = await access.pool.sftpAttrs(host, secret, remotePath, false).catch(() => void 0);
      if (written?.type === "file") leafMtime = written.mtime;
    }
    if (isAborted(signal)) return { kind: "ready", remotePath, mtime: leafMtime, aborted: true };
    return { kind: "ready", remotePath, mtime: leafMtime };
  } catch (error) {
    if (isAborted(signal)) throw abortError6();
    const timeoutMs = access.uploadTimeoutMs?.() ?? 0;
    if (timeoutMs > 0 && isAbort(error)) {
      ctx.logger?.warn(`[@dsh-permission-remote] remote upload timed out after ${timeoutMs} ms for ${uploadLeaf(ref.name)} (the deadline is the "Transfer timeout" setting; 0 means unlimited)`);
      return { kind: "failed" };
    }
    ctx.logger?.warn(`[@dsh-permission-remote] remote upload failed for ${uploadLeaf(ref.name)}: ${errorText2(error)}`);
    return { kind: "failed" };
  }
}
function homeOf(access, homes2, host) {
  const cached = homes2.get(host.id);
  if (cached !== void 0) return cached;
  const pending = resolveHome(access, host);
  homes2.set(host.id, pending);
  void pending.catch(() => {
    if (homes2.get(host.id) === pending) homes2.delete(host.id);
  });
  return pending;
}
async function resolveHome(access, host) {
  const secret = await access.secret(host);
  const home = normalizeRemoteDirectory(await access.pool.sftpRealpath(host, secret, "."));
  if (home === null) throw new Error("remote home is not an absolute path");
  return home;
}
async function assertUploadParent(access, host, secret, home, remotePath) {
  const attrsOf2 = access.pool.sftpAttrs;
  if (attrsOf2 === void 0) return;
  const parent = posix12.dirname(remotePath);
  const rel = posix12.relative(home, parent);
  if (rel === "" || rel.startsWith("..") || posix12.isAbsolute(rel)) {
    if (rel !== "") throw new Error("upload path escapes the remote home");
    return;
  }
  let cursor = home;
  for (const part of rel.split("/").filter((part2) => part2.length > 0)) {
    cursor = posix12.join(cursor, part);
    const attrs = await attrsOf2(host, secret, cursor, false);
    if (attrs === void 0) return;
    if (attrs.type === "symlink" || attrs.type !== "directory") {
      throw new Error(`upload directory ${cursor} is not a real directory`);
    }
    const real = normalizeRemoteDirectory(await access.pool.sftpRealpath(host, secret, cursor));
    if (real === null || !remotePathInside(home, real)) {
      throw new Error(`upload directory ${cursor} escapes the remote home`);
    }
  }
}
function acceptable(ref, ceiling) {
  return withinCeiling(ref.bytes, ceiling) && path4.isAbsolute(ref.hostPath);
}
function clock(access) {
  return access.now?.() ?? Date.now();
}
function uploadSignal(access, signal) {
  const timeoutMs = access.uploadTimeoutMs?.() ?? 0;
  if (timeoutMs <= 0) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === void 0 ? timeout : AbortSignal.any([signal, timeout]);
}
function ready(records, access, hostId, hostPath, remotePath, bytes, mtime) {
  records.set(recordKey(hostId, hostPath), { kind: "ready", remotePath, bytes, ...mtime !== void 0 ? { mtime } : {}, checkedAt: clock(access) });
}
function fail(records, hostId, hostPath) {
  records.set(recordKey(hostId, hostPath), { kind: "failed" });
}
function recordKey(hostId, hostPath) {
  return `${hostId}\0${hostPath}`;
}
function fileRefs(ctx, messages) {
  if (!Array.isArray(messages)) return [];
  const attachments = attachmentsOf(ctx);
  const refs = [];
  for (const message of messages) {
    const content = typeof message === "object" && message !== null ? message.content : void 0;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue;
      const record = block;
      if (record.type !== "file" || typeof record.attachment !== "object" || record.attachment === null) continue;
      const attachment = record.attachment;
      if (typeof attachment.attachmentId !== "string" || typeof attachment.name !== "string" || typeof attachment.bytes !== "number") continue;
      const ref = { attachmentId: attachment.attachmentId, name: attachment.name, bytes: attachment.bytes };
      let hostPath;
      try {
        hostPath = attachments?.fileHostPath(ref);
      } catch {
        continue;
      }
      if (hostPath === void 0) continue;
      refs.push({ ...ref, hostPath });
    }
  }
  return refs;
}
function attachmentsOf(ctx) {
  try {
    const service = ctx.get("attachments");
    if (typeof service?.fileHostPath !== "function") return void 0;
    return service;
  } catch {
    return void 0;
  }
}
function sessionRoute2(ctx, sessionId) {
  const cwd = liveCwd(ctx, sessionId);
  const route = routeByCwd(cwd);
  return route.kind === "remote" ? route : void 0;
}
function liveCwd(ctx, sessionId) {
  try {
    const sessions = ctx.get("sessions");
    const session = sessions?.get?.(sessionId);
    if (session === void 0) return void 0;
    try {
      const directories = ctx.get("workingDirectory");
      const cwd = directories?.get?.(session);
      if (typeof cwd === "string" && cwd.length > 0) return cwd;
    } catch {
    }
    const header = session.header;
    return header?.cwd;
  } catch {
    return void 0;
  }
}
function initiatorHost(ctx) {
  try {
    const agents = ctx.get("agents");
    const agent = agents?.currentInitiator?.();
    if (agent?.session === void 0) return void 0;
    let cwd;
    try {
      const directories = ctx.get("workingDirectory");
      cwd = directories?.get?.(agent.session);
    } catch {
      cwd = void 0;
    }
    if (cwd === void 0 || cwd.length === 0) cwd = agent.session.header?.cwd;
    const route = routeByCwd(cwd);
    return route.kind === "remote" ? route.hostId : void 0;
  } catch {
    return void 0;
  }
}
function isAborted(signal) {
  return signal?.aborted === true;
}
function abortError6() {
  const error = new Error("remote upload aborted");
  error.name = "AbortError";
  return error;
}
function isAbort(error) {
  return error instanceof Error && error.name === "AbortError";
}
function marked2(fs) {
  return fs[MARKER2] === true;
}
function unwrap5(service) {
  const branded = service;
  const inner = branded[symbols5.original];
  return typeof inner === "object" && inner !== null ? inner : service;
}
function errorText2(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/index.ts
var name = "dsh-permission-remote";
var inject = ["sandboxPolicy", "tools", "settings", "credentials", "workspaceRegistry"];
var REMOTE_METHODS = "@deepseek-ai/dsh-typert-protocol/remote-methods";
var SshApi = class extends TypertRemoteService {
  constructor(ctx, core) {
    super(ctx, "sshPermission");
    this.core = core;
    markRemote(this);
  }
  async testConnection(input) {
    const host = this.core.requireHost(input.hostId);
    return this.core.pool.offerFingerprint(host, await this.core.secret(host));
  }
  async trustFingerprint(input) {
    await this.core.trust(input.hostId, input.fingerprint);
    return { ok: true };
  }
  async probe(input) {
    return this.core.probe(input.hostId, input.refresh === true);
  }
  /**
   * Install bubblewrap on the remote. `ok` is the command's own exit status;
   * `sandbox.available` is the re-probe, which is what actually matters after
   * an install that reported success.
   */
  async installDeps(input) {
    const host = this.core.requireHost(input.hostId);
    const status = await this.core.probe(input.hostId);
    const result = await installBubblewrap(this.core.pool, host, await this.core.secret(host), status);
    this.core.forgetProbe(input.hostId);
    const next = await this.core.probe(input.hostId);
    return { ok: result.code === 0, code: result.code, stdout: result.stdout, stderr: result.stderr, status: next };
  }
  /**
   * Fetch a ripgrep binary for the remote platform and cache it here, so the
   * upload path works on a machine whose package manager only installed its own
   * platform package. Explicit: nothing downloads until this is called.
   */
  async installRipgrep(input) {
    const result = await this.core.installRipgrep(input.hostId);
    return { ok: true, ...result };
  }
  /**
   * What this machine needs before a remote workspace can be mounted.
   *
   * `rclone` is a host-side dependency (the mount runs here, not on the SSH
   * host), so this probes the cache, the legacy helper directory, `PATH`, and an
   * explicit `DSH_RCLONE` override. `fuse` covers the two kernel prerequisites:
   * the device node and the unprivileged unmount helper.
   *
   * Nothing is downloaded here; `installRclone` is the explicit action.
   */
  async mountDeps() {
    const platform = rclonePlatformOf(process.platform, process.arch);
    const rclone = await probeRclone(platform);
    return { rclone, fuse: probeFuse(), platform };
  }
  /**
   * Install an rclone binary the operator already has on this machine.
   *
   * The offline / slow-link route: a 32 MiB download can be blocked or take
   * minutes. The file is validated the same way a download is (non-empty, and
   * the executable magic must match this machine's platform) and copied into the
   * cache atomically. There is no published checksum for a local file, so the
   * result reports `verified: false` and the UI says so rather than implying
   * the same trust as a verified download.
   */
  async installRcloneFromPath(input) {
    const result = await installRcloneFromFile(input.path);
    const version = await readRcloneVersion(result.path);
    return { ok: true, path: result.path, platform: result.platform, verified: false, version, deps: await this.mountDeps() };
  }
  /**
   * Download, verify, and cache the rclone binary for this host.
   *
   * Explicit by design (matching `installRipgrep`): nothing downloads during a
   * probe or a plugin load. The archive is verified against the release's
   * published `SHA256SUMS` before anything is written, and a verification
   * failure refuses the install rather than warning about it.
   */
  async installRclone() {
    const result = await fetchRcloneBinary({});
    const version = await readRcloneVersion(result.path);
    return { ok: true, platform: result.platform, path: result.path, version, deps: await this.mountDeps() };
  }
  /**
   * What each workspace's mount is doing right now.
   *
   * The settings page needs this because a mount can fail for reasons the
   * operator has to fix (no rclone, `/dev/fuse` missing, a non-empty
   * placeholder), and a silent failure looks identical to "off".
   */
  async mountStatus() {
    return { enabled: this.core.mountEnabledForStatus(), mounts: this.core.mountStatusViews() };
  }
  /** Reap dead mounts and bring every workspace back, then report the outcome. */
  async remountAll() {
    const result = await this.core.reconcileMountsLive();
    return { ...result, mounts: this.core.mountStatusViews() };
  }
  /**
   * List a directory for the picker.
   *
   * The picker also accepts a typed path, so a request may arrive as `~`,
   * `~/src`, or with `..` and doubled separators in it. `resolve` is the
   * caller saying so: a typed path is settled with realpath, which yields the
   * one spelling the breadcrumb, the workspace registry, and a later listing
   * agree on, while a path the picker built from a listing is already that
   * spelling. Skipping the call for the second case keeps a row click at one
   * request instead of two on a slow link.
   */
  async listDir(input) {
    const host = this.core.requireHost(input.hostId);
    const secret = await this.core.secret(host);
    const requested = (input.path ?? "").trim();
    const wantsHome = requested === "~" || requested.startsWith("~/");
    const home = wantsHome ? normalizeRemoteDirectory(await this.core.pool.sftpRealpath(host, secret, ".")) : null;
    if (wantsHome && home === null) throw new Error("the remote did not report a login home");
    const expanded = listingPath(requested, home ?? "");
    const resolved = input.resolve === true ? normalizeRemoteDirectory(await this.core.pool.sftpRealpath(host, secret, expanded)) ?? expanded : expanded;
    const entries = await this.core.pool.sftpList(host, secret, resolved);
    return { path: resolved, entries };
  }
  /**
   * Create one directory below an already-listed one, then return the new
   * listing so the picker shows it without a second round trip.
   *
   * The name is one path segment: a separator would create a tree the caller
   * never listed, and `.`/`..` would escape the directory the operator is
   * looking at.
   */
  async createDir(input) {
    const host = this.core.requireHost(input.hostId);
    const parent = input.path || "/";
    const child = childDirectoryPath(parent, input.name);
    if ("error" in child) {
      throw new Error(child.error === "empty" ? "new folder name is empty" : child.error === "dot" ? `"${input.name.trim()}" is not a folder name` : "new folder name must be one path segment");
    }
    const secret = await this.core.secret(host);
    await this.core.pool.sftpMkdir(host, secret, child.path);
    const entries = await this.core.pool.sftpList(host, secret, parent);
    return { path: parent, entries };
  }
  async createWorkspace(input) {
    const host = this.core.requireHost(input.hostId);
    const created = await this.core.registerWorkspace(host, input.path, input.title);
    return { path: created.path, title: created.title };
  }
  async listWorkspaces() {
    return { items: this.core.listWorkspaces(), deleted: this.core.listDeletedHosts() };
  }
  async tagWorkspaces(input) {
    const changed = await this.core.tagWorkspaces(textOrUndefined(input.hostId), textOrUndefined(input.workspaceId));
    return { items: this.core.listWorkspaces(), deleted: this.core.listDeletedHosts(), changed };
  }
  async removeWorkspace(input) {
    return { ok: await this.core.removeWorkspace(input.hostId, input.workspaceId) };
  }
  /** Forget a deleted host completely, unregistering its workspaces. */
  async purgeHost(input) {
    const result = await this.core.purgeHost(input.hostId);
    return { ok: true, workspaces: result.workspaces };
  }
  async restoreHost(input) {
    await this.core.restoreHost(input.hostId);
    return { ok: true };
  }
  async saveHost(input) {
    await this.core.saveHost(input);
    return { ok: true };
  }
  /** Drop the cached login environment. The next workspace command reads it again. */
  async refreshLoginEnv(input) {
    this.core.refreshLoginEnv(input.hostId);
    return { ok: true };
  }
  async deleteHost(input) {
    await this.core.deleteHost(input.hostId);
    return { ok: true };
  }
  async saveSecret(input) {
    await this.core.saveSecret(input.hostId, { password: input.password, passphrase: input.passphrase });
    return { ok: true };
  }
  /** The effective placeholder root plus the built-in default, for the Settings field. */
  async remoteRootInfo() {
    return this.core.remoteRootInfo();
  }
  /**
   * Change the placeholder root and move the old tree there.
   *
   * Without `strategy`, this only plans: an empty/absent target is copied and
   * switched at once, a non-empty target with conflicting files is reported
   * back so the page can ask before touching anything.
   */
  async changeRemoteRoot(input) {
    const accepted = Array.isArray(input.conflicts) ? input.conflicts.filter((item) => typeof item === "string") : void 0;
    return this.core.changeRemoteRoot(input.root, { strategy: input.strategy, force: input.force === true, acceptedConflicts: accepted });
  }
  /** Export the host list as JSON. No secrets are ever included. */
  async exportHosts() {
    return this.core.exportHostConfig();
  }
  /** Merge or replace the host list from a JSON export. */
  async importHosts(input) {
    return this.core.importHostConfig(input.payload, input.mode === "replace" ? "replace" : "merge");
  }
};
var Core = class {
  constructor(ctx, config, workspaces) {
    this.ctx = ctx;
    this.workspaces = workspaces;
    this.config = config;
    this.pool = new SshPool(config.maxConnections);
  }
  /** Migration bookkeeping loaded from its sidecar file; see `migration-state.ts`. */
  migrationState = emptyMigrationState();
  /** Single-flight load of the sidecar, awaited before any state is mutated. */
  migrationStateLoaded = null;
  /** False when the sidecar exists but could not be read; never overwrite then. */
  migrationStateWritable = true;
  /**
   * Tail of the session-relocation queue.
   *
   * `apply` starts `resumeSessionMigrationState` without awaiting it, and saving
   * the current root again also calls `relocateFromRoots`. Both rename the same
   * session directory; the loser used to record ENOENT as a failed move. A
   * rejection still settles the tail, so one failed sweep cannot wedge the next.
   */
  relocationTail = Promise.resolve();
  pool;
  /**
   * Real mounts for remote workspaces, when the operator enabled them.
   *
   * Assigned by `apply` right after construction: the manager needs `Core`'s own
   * host/secret lookups, so it cannot be a constructor argument. Optional
   * because a `Core` built directly (tests, a host without the plugin patch)
   * has no manager, and every caller here must then behave as "nothing mounted".
   */
  mounts;
  config;
  status = /* @__PURE__ */ new Map();
  shellLists = /* @__PURE__ */ new Map();
  loginEnvs = new LoginEnvCache((hostId, signal) => this.readLoginEnv(hostId, signal));
  /** sha256 of the snapshot already written to the remote login-env file. */
  loginEnvPublished = /* @__PURE__ */ new Map();
  /** Hosts already warned that a capture failed, so later commands stay quiet. */
  loginEnvWarned = /* @__PURE__ */ new Set();
  /** Drops realpath, stat, and containment records for one host. The file tree installs this. */
  remoteTrees = /* @__PURE__ */ new Set();
  /** Drops attribute and version-evidence caches after a remote bash process exits. */
  attrFlushers = /* @__PURE__ */ new Set();
  /** The first apply installs the configured root; only a later change keeps the previous one routable. */
  remoteRootApplied = false;
  /** tool/call args for the approval-detail bridge, bounded and per session. */
  toolCalls = /* @__PURE__ */ new Map();
  /**
   * The live cwd of each session.
   *
   * Only the path is kept. The Session object itself is not cached here: it is
   * looked up from the agent registry when the sandbox policy needs it
   * (`liveSession`), because `sandboxPolicy.resolve({ session })` reads through
   * the real object and a stand-in carrying only `header.cwd` throws inside the
   * projection service — which turned "is this session sandboxed" into a
   * permanent `read-only`.
   */
  sessionCwds = /* @__PURE__ */ new Map();
  /**
   * Delivery snapshots, opened for the root that was in force when they were
   * last used.
   *
   * Deliberately not memoized for the life of the process. `remoteRoot()` moves
   * when the operator changes the setting or migrates the tree, and a cache
   * holds a root it resolved with `realpath` at open time, so the slot records
   * the *lexical* `presentCacheRoot()` it was opened for — the one value that
   * changes. Comparing that instead of the cache's own `.root` avoids ever
   * matching a realpath against a lexical spelling.
   */
  presentCacheSlot;
  /**
   * Routes already proven to survive the `present` round trip.
   *
   * The answer follows from the installed filesystem surface and the route's
   * cwd, not from the file being delivered, so one probe per route is enough.
   * Keyed by cache root as well: the proof stat's a file under that root, so a
   * moved root needs its own.
   */
  presentRoundTrips = /* @__PURE__ */ new Map();
  listWorkspaces() {
    return remoteWorkspaces(this.workspaces.list());
  }
  /**
   * Remote roots registered for one host, normalised and de-duplicated.
   *
   * `remote-fs` needs these to decide whether a followed symlink stays inside a
   * workspace. It cannot derive the root from the placeholder spelling: the
   * encoded segment is the whole remote path for an absolute spelling and the
   * workspace root for a relative one.
   */
  workspaceRootsOf(hostId) {
    const roots = /* @__PURE__ */ new Set();
    for (const item of this.listWorkspaces()) {
      if (item.hostId !== hostId) continue;
      const normalized = normalizeRemoteDirectory(item.remotePath);
      if (normalized !== null) roots.add(normalized);
    }
    return [...roots];
  }
  /** Whether workspace titles carry the server name. */
  get taggingEnabled() {
    return this.config.tagWorkspaceTitles;
  }
  /** Hosts the operator removed, newest first. */
  listDeletedHosts() {
    return this.config.deletedHosts.map((row) => ({
      id: row.host.id,
      name: row.host.name.trim() || row.host.host,
      address: row.host.host,
      username: row.host.username,
      port: row.host.port,
      deletedAt: row.deletedAt
    }));
  }
  async restoreHost(hostId) {
    assertHostId(hostId);
    if (this.config.hosts.some((item) => item.id === hostId)) throw new Error(`SSH host ${hostId} is already configured`);
    const row = this.config.deletedHosts.find((item) => item.host.id === hostId);
    if (row === void 0) throw new Error(`SSH host ${hostId} cannot be restored; add it again`);
    this.config.hosts = [...this.config.hosts, { ...row.host }];
    this.config.deletedHosts = this.config.deletedHosts.filter((item) => item.host.id !== hostId);
    this.pool.invalidate(hostId);
    closeSharedProbes(hostId);
    this.status.delete(hostId);
    forgetOpsHost(hostId);
    this.forgetLoginEnv(hostId);
    this.dropRemoteTree(hostId);
    await this.persistHosts();
  }
  /**
   * Drop the tombstone and unregister every workspace left under that host.
   *
   * The workspaces must go too: they resolve through a host id that would no
   * longer exist anywhere, so they could never be opened or deleted again.
   * Remote files are not touched.
   */
  async purgeHost(hostId) {
    assertHostId(hostId);
    if (this.config.hosts.some((item) => item.id === hostId)) {
      throw new Error(`SSH host ${hostId} is still configured; remove it from the list first`);
    }
    const tombstone = this.config.deletedHosts.some((item) => item.host.id === hostId);
    const owned = this.listWorkspaces().filter((item) => item.hostId === hostId);
    if (!tombstone && owned.length === 0) {
      throw new Error(`SSH host ${hostId} is not in the deleted list`);
    }
    let removed = 0;
    for (const workspace of owned) {
      if (await this.workspaces.delete(workspace.workspaceId)) removed += 1;
    }
    if (tombstone) {
      this.config.deletedHosts = this.config.deletedHosts.filter((item) => item.host.id !== hostId);
      await this.persistHosts();
    }
    await this.mounts?.releaseHost(hostId).catch(() => void 0);
    this.pool.invalidate(hostId);
    closeSharedProbes(hostId);
    this.status.delete(hostId);
    forgetOpsHost(hostId);
    this.forgetLoginEnv(hostId);
    this.dropRemoteTree(hostId);
    return { workspaces: removed };
  }
  /**
   * Remove one workspace registration. Unknown ids and ids that belong to a
   * different host fail instead of reporting a success that did nothing.
   */
  async removeWorkspace(hostId, workspaceId) {
    const row = this.listWorkspaces().find((item) => item.workspaceId === workspaceId);
    if (row === void 0) return false;
    if (row.hostId !== hostId) throw new Error(`workspace ${workspaceId} does not belong to SSH host ${hostId}`);
    await this.mounts?.release(hostId, row.remotePath).catch(() => void 0);
    return this.workspaces.delete(workspaceId);
  }
  async tagWorkspaces(hostId, workspaceId, previousTag) {
    const known = [...this.config.hosts, ...this.config.deletedHosts.map((row) => row.host)];
    return tagRemoteWorkspaces(this.config.hosts, this.workspaces.list(), { hostId, workspaceId, previousTag, knownHosts: known });
  }
  /**
   * On every load, prefix a title that is empty or still exactly the remote
   * directory's name. A title the operator changed stays. A title set back to
   * that directory name is prefixed again, because it is indistinguishable
   * from a workspace that was never tagged.
   */
  async autoTagWorkspaces() {
    if (!this.config.tagWorkspaceTitles) return;
    const changed = await this.tagWorkspaces();
    if (changed > 0) this.ctx.logger?.info(`[@dsh-permission-remote] tagged ${changed} workspace title(s) with their SSH host`);
  }
  /**
   * The rclone binary a mount would use, or `undefined` when this host has none.
   *
   * Resolution order is the documented one (`DSH_RCLONE`, the downloaded cache,
   * the earlier helper directory). It is re-probed per call rather than cached:
   * a settings-page install writes the binary while the plugin is running, and a
   * cache from load time would keep reporting "not installed".
   */
  mountRclonePath() {
    const platform = rclonePlatformOf(process.platform, process.arch);
    if (platform === null) return void 0;
    for (const candidate of rcloneCandidates(platform)) {
      if (existsSync4(candidate)) return candidate;
    }
    return void 0;
  }
  /**
   * Whether this host's workspaces should be mounted.
   *
   * The per-host `mount` field wins over the global switch; `inherit` (the
   * default, and what a row saved before the field existed means) follows it.
   */
  mountEnabledFor(hostId) {
    const host = this.config.hosts.find((item) => item.id === hostId);
    return hostMountEnabled(host?.mount, this.config.mountEnabled);
  }
  /** Mount one remote workspace, when this host may be mounted. */
  async ensureMount(hostId, remotePath) {
    if (!this.mountEnabledFor(hostId)) return;
    await this.mounts?.ensure(hostId, remotePath).catch(() => void 0);
  }
  /** Seconds rclone may reuse one directory listing. */
  mountDirCacheSeconds() {
    return this.config.mountDirCacheSeconds;
  }
  /**
   * Whether a mount must be read-only right now.
   *
   * True when the operator asked for it and no session could currently write
   * through the remote sandbox — the conservative direction, since a writable
   * mount would be a local channel around that sandbox.
   */
  mountShouldBeReadOnly(hostId, remotePath) {
    if (!this.config.mountReadOnlyWhenSandboxed) return false;
    let sawSession = false;
    for (const [sessionId, entry] of this.sessionCwds) {
      const cwd = entry.cwd;
      const route = routeByCwd(cwd);
      if (route.kind !== "remote") continue;
      if (route.hostId !== hostId) continue;
      if (route.remoteCwd !== remotePath && !remotePathInside(remotePath, route.remoteCwd)) continue;
      sawSession = true;
      if (this.sessionModeOf(sessionId) !== "danger-full-access") return true;
    }
    if (sawSession) return false;
    try {
      return this.ctx.sandboxPolicy.resolve({}).mode !== "danger-full-access";
    } catch {
      return true;
    }
  }
  /**
   * The sandbox mode of one live session.
   *
   * The policy service keys on a real Session object — it reads
   * `session.snapshotEvents()` through the projection service, so a stand-in
   * carrying only `header.cwd` throws there and every answer became
   * read-only. The object is therefore looked up from the agent registry. An
   * unresolvable answer is reported as sandboxed so callers fail closed.
   */
  sessionModeOf(sessionId) {
    const session = this.liveSession(sessionId);
    if (session === void 0) return "read-only";
    try {
      return this.ctx.sandboxPolicy.resolve({ session }).mode;
    } catch {
      return "read-only";
    }
  }
  /** The live Session object for an id, from the agent registry. */
  liveSession(sessionId) {
    const agents = this.ctx.get("agents");
    for (const agent of agents?.list?.() ?? []) {
      if (agent.session?.id === sessionId && agent.session !== void 0) return agent.session;
    }
    return void 0;
  }
  /**
   * Reap dead mounts and bring them back.
   *
   * Called on a timer and after a remote command fails. Mounts are the only
   * part of this plugin whose health lives outside the SSH pool, so a crashed
   * rclone would otherwise stay "mounted" in this process's memory while every
   * local read hit `Transport endpoint is not connected`.
   */
  async reconcileMountsLive() {
    if (this.mounts === void 0) return { recovered: 0, reaped: 0, failed: 0 };
    const live = this.mounts.list();
    if (live.length === 0) return { recovered: 0, reaped: 0, failed: 0 };
    let released = 0;
    for (const record of live) {
      if (this.mountEnabledFor(record.hostId)) continue;
      await this.mounts.release(record.hostId, record.remotePath).catch(() => void 0);
      released += 1;
    }
    if (released === live.length) return { recovered: 0, reaped: released, failed: 0 };
    const result = await this.mounts.reconcile();
    if (result.recovered > 0) {
      this.ctx.logger?.info(`[@dsh-permission-remote] remounted ${result.recovered} workspace(s) after their mount went away`);
    }
    return result;
  }
  /** Whether the global mount switch is on, for the settings page. */
  mountEnabledForStatus() {
    return this.config.mountEnabled;
  }
  /**
   * One row per registered workspace, joined with its mount state.
   *
   * A workspace with no record is reported as `absent` rather than omitted: the
   * operator needs to see that a workspace which should be mounted is not.
   */
  mountStatusViews() {
    const records = /* @__PURE__ */ new Map();
    for (const record of this.mounts?.list() ?? []) {
      records.set(`${record.hostId}\0${record.remotePath}`, record);
    }
    const byId = new Map(this.config.hosts.map((host) => [host.id, host]));
    const tombstone = new Map(this.config.deletedHosts.map((item) => [item.host.id, item.host]));
    const nameOf = (hostId) => {
      const live = byId.get(hostId);
      if (live !== void 0) return { name: hostTag(live), address: live.host };
      const gone = tombstone.get(hostId);
      if (gone !== void 0) return { name: hostTag(gone), address: gone.host };
      return { name: hostId, address: "" };
    };
    return this.listWorkspaces().map((row) => {
      const found = records.get(`${row.hostId}\0${row.remotePath}`);
      const host = nameOf(row.hostId);
      return {
        hostId: row.hostId,
        hostName: host.name,
        hostAddress: host.address,
        remotePath: row.remotePath,
        title: row.title,
        state: found?.state ?? "absent",
        reason: found?.reason ?? "",
        readOnly: found?.readOnly === true,
        wanted: this.mountEnabledFor(row.hostId)
      };
    });
  }
  /** Whether this session's placeholder is a real mount right now. */
  mountsCovering(placeholderPath) {
    return this.mounts?.coversPath(placeholderPath) === true;
  }
  /**
   * Re-create every mount this configuration implies.
   *
   * Runs once per load. Registered workspaces are the source of truth, so a
   * workspace removed while the plugin was down is simply not mounted. A host
   * that was deleted keeps its rows listed but has no live config entry, which
   * the manager reports as a failure rather than mounting.
   */
  async restoreMounts() {
    await this.reconcileMounts();
  }
  requireHost(hostId) {
    const host = this.config.hosts.find((item) => item.id === hostId);
    if (host === void 0) throw new Error(`unknown SSH host ${hostId}`);
    return host;
  }
  /** Ops tools let the model name a host by id, name, or address. */
  requireOpsHost(selector) {
    return resolveOpsHost(this.config.hosts, selector);
  }
  listHosts() {
    return this.config.hosts;
  }
  /** Ceiling and deadline for one ssh_upload / ssh_download; `0` means no limit. */
  transferLimits() {
    return { maxBytes: this.config.transferMaxBytes, timeoutMs: this.config.transferTimeoutMs };
  }
  /**
   * Byte ceiling for one chat upload. This is the same setting as
   * {@link transferLimits}: a positive value is the ceiling, and `0` means
   * no ceiling. The copy is streamed, so `0` writes until the disk is full
   * instead of holding the file in memory.
   */
  maxUploadBytes() {
    return this.config.transferMaxBytes;
  }
  /** Deadline for one chat upload. `0` means no deadline. */
  uploadTimeoutMs() {
    return this.config.transferTimeoutMs;
  }
  /**
   * The delivery snapshot cache for the root in force right now.
   *
   * `openPresentCache` creates the directory and resolves it through `realpath`,
   * so it is not cheap and not a constant: the root changes when the operator
   * edits the setting or the tree is migrated. The slot is re-opened whenever
   * the lexical root no longer matches, which is exactly that change. A root
   * that cannot be created is not an error; the caller stages at the
   * placeholder path instead, which is the behaviour before snapshots existed.
   */
  presentCacheFor() {
    const key = presentCacheRoot();
    const held = this.presentCacheSlot;
    if (held !== void 0 && held.key === key) return Promise.resolve(held.cache);
    return (async () => {
      const cache = await openPresentCache();
      this.presentCacheSlot = cache === void 0 ? void 0 : { key, cache };
      return cache;
    })();
  }
  /**
   * The cache a delivery should stage into, or `undefined` for placeholder mode.
   *
   * Snapshot mode is only used once the probe has proven that a file under the
   * cache root survives the `present` round trip for this route. Without that
   * proof the delivery would still be recorded, but every card would name a
   * path the card cannot open — so the placeholder copy, which the previous
   * behaviour proved readable, is the better answer. The warning is worth
   * logging: it means the routing carve-out for snapshots is not working.
   */
  async presentDeliveryCache(route) {
    const cache = await this.presentCacheFor();
    if (cache === void 0) return void 0;
    if (await this.presentSnapshotRoundTrips(route, cache)) return cache;
    this.ctx.logger?.warn("[@dsh-permission-remote] present snapshots disabled: the delivery path does not resolve back to the snapshot, falling back to placeholders");
    return void 0;
  }
  /**
   * Prove that a snapshot path can be recorded and read back.
   *
   * `present` calls `fs.lstat(path, { cwd })` and `fs.resolve(path, { cwd })`
   * with the session's *remote* cwd, and the card later requires
   * `processPath(resolve(processPathFromHostPath(path)))` to give the recorded
   * string back. In a remote session every absolute path that is not already
   * inside the host's placeholder tree is read as a path on the server, so the
   * probe has to use that same cwd. Probing without one would resolve against
   * this computer's filesystem and pass even when the remote patch translates
   * the snapshot away — the delivery would then only fail later, in the card.
   *
   * The probe file lives under the cache's temp directory: it is already
   * excluded from pruning, and its name is per-call so two deliveries racing do
   * not share it. It is removed whatever the outcome.
   */
  async presentSnapshotRoundTrips(route, cache) {
    const key = `${cache.root}\0${route.hostId}\0${route.placeholderCwd}`;
    if (this.presentRoundTrips.has(key)) return true;
    const probe = await this.presentProbe(route, cache);
    if (probe) this.presentRoundTrips.set(key, true);
    return probe;
  }
  async presentProbe(route, cache) {
    const fs = this.ctx.get("fs");
    if (typeof fs?.lstat !== "function" || typeof fs.resolve !== "function" || typeof fs.processPath !== "function") return false;
    let probe;
    try {
      const started = await cache.createTemp();
      probe = started.temp;
      try {
        await started.handle.writeFile("probe");
      } finally {
        await started.handle.close();
      }
      const entry = await fs.lstat(probe, { cwd: route.placeholderCwd });
      if (entry === void 0 || entry.type !== "file") return false;
      const target = await fs.resolve(probe, { cwd: route.placeholderCwd });
      return resolveLocalPath(fs.processPath(target)) === resolveLocalPath(probe);
    } catch {
      return false;
    } finally {
      if (probe !== void 0) await rm7(probe, { force: true }).catch(() => void 0);
    }
  }
  async trust(hostId, fingerprint) {
    this.requireHost(hostId);
    this.config.hosts = this.config.hosts.map((item) => item.id === hostId ? { ...item, fingerprint } : item);
    this.pool.invalidate(hostId);
    closeSharedProbes(hostId);
    this.status.delete(hostId);
    forgetOpsHost(hostId);
    this.forgetLoginEnv(hostId);
    await this.persistHosts();
  }
  /**
   * Drop everything derived from a connection that no longer applies: the
   * cached probe, the pooled session, the cached remote home, the sidebar
   * shell list, and the file tree's realpath and stat cache. Connecting is
   * interrupted, so an agent command running on that session is killed.
   */
  forgetStatus(hostId) {
    this.status.delete(hostId);
    this.pool.invalidate(hostId);
    closeSharedProbes(hostId);
    forgetOpsHost(hostId);
    this.forgetShells(hostId);
    this.forgetLoginEnv(hostId);
    this.dropRemoteTree(hostId);
  }
  /** The installed file tree forgets one host when its connection is dropped. */
  bindRemoteTree(invalidate) {
    this.remoteTrees.add(invalidate);
    return () => {
      this.remoteTrees.delete(invalidate);
    };
  }
  /** The file tree installs this so a finished bash can drop stale attributes. */
  bindAttrFlush(flush) {
    this.attrFlushers.add(flush);
    return () => {
      this.attrFlushers.delete(flush);
    };
  }
  /**
   * Drop cached remote attributes after a command may have changed them.
   *
   * Deliberately still runs for a mounted host. A mount serves `stat` for the
   * mounted subtree only; the same host's other workspaces, and any remote path
   * outside a mounted root, still read the attribute cache. Skipping the flush
   * per host would leave those stale, so the flush is cheap insurance rather
   * than redundancy — see `docs/mount-backed-design.md` §1.5.
   */
  forgetHostAttrs(hostId) {
    for (const flush of this.attrFlushers) {
      try {
        flush(hostId);
      } catch (error) {
        this.ctx.logger?.warn(`[@dsh-permission-remote] attribute cache reset failed for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  dropRemoteTree(hostId) {
    for (const invalidate of this.remoteTrees) {
      try {
        invalidate(hostId);
      } catch (error) {
        this.ctx.logger?.warn(`[@dsh-permission-remote] remote file tree reset failed for ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  /**
   * Drop the cached login environment only. The pooled SSH session stays up.
   * The next workspace command captures again, bounded by {@link LOGIN_ENV_CAPTURE_MS}.
   */
  refreshLoginEnv(hostId) {
    this.requireHost(hostId);
    this.forgetLoginEnv(hostId);
  }
  /** Drop the captured snapshot and the record of the file it was published to. */
  forgetLoginEnv(hostId) {
    this.loginEnvs.forget(hostId);
    this.loginEnvPublished.delete(hostId);
    this.loginEnvWarned.delete(hostId);
  }
  /** Drop the sidebar shell menu for one host. The label includes the server name. */
  forgetShells(hostId) {
    this.shellLists.delete(hostId);
  }
  /** Seed the sidebar shell list without dialing. Diagnostics and tests only. */
  primeShells(hostId, shells) {
    this.shellLists.set(hostId, Promise.resolve(shells));
  }
  /** Whether a sidebar shell list is cached. Diagnostics and tests only. */
  hasShells(hostId) {
    return this.shellLists.has(hostId);
  }
  loadShells(hostId, candidates) {
    const cached = this.shellLists.get(hostId);
    if (cached !== void 0) return cached;
    const pending = (async () => {
      const host = this.requireHost(hostId);
      const result = await this.pool.exec(host, await this.secret(host), shellProbeCommand(candidates), 2e4);
      const shells = parseShellProbe(result.stdout, hostTag(host));
      if (shells.length === 0) throw new Error(`no interactive shell found on ${hostTag(host)}`);
      return shells;
    })();
    this.shellLists.set(hostId, pending);
    pending.catch(() => {
      if (this.shellLists.get(hostId) === pending) this.shellLists.delete(hostId);
    });
    return pending;
  }
  /**
   * Forget only the cached probe result. Used after a change on the remote that
   * leaves the session valid (a package install, a new uploaded binary), so a
   * running command is not cancelled just to refresh a status line.
   */
  forgetProbe(hostId) {
    this.status.delete(hostId);
  }
  async secret(host) {
    const record = await this.ctx.credentials.readRecord(credentialKey("dsh-permission-remote", host.id));
    if (record === void 0 || record.kind !== "grant" || !isPayload(record.payload)) return {};
    return { password: record.payload.password, passphrase: record.payload.passphrase };
  }
  async saveSecret(hostId, material) {
    assertHostId(hostId);
    this.requireHost(hostId);
    const key = credentialKey("dsh-permission-remote", hostId);
    await this.ctx.credentials.modifyRecord(key, async (current) => {
      const previous = current?.kind === "grant" && isPayload(current.payload) ? current.payload : {};
      return { kind: "grant", payload: grantPayload(material, previous) };
    });
    this.forgetStatus(hostId);
  }
  async saveHost(host) {
    assertHostId(host.id);
    const previous = this.config.hosts.find((item) => item.id === host.id);
    const normalized = {
      ...host,
      opsPolicy: normalizeOpsPolicy(host.opsPolicy),
      loginEnv: normalizeLoginEnv(host.loginEnv)
    };
    if (previous !== void 0 && connectionKeyChanged(previous, normalized)) {
      await this.dropSecret(host.id);
    }
    this.config.hosts = previous === void 0 ? [...this.config.hosts, normalized] : this.config.hosts.map((item) => item.id === host.id ? normalized : item);
    if (previous !== void 0 && connectionKeyChanged(previous, normalized)) {
      this.forgetStatus(host.id);
    } else {
      forgetOpsHost(host.id);
      if (previous !== void 0 && previous.loginEnv === true !== normalized.loginEnv) this.forgetLoginEnv(host.id);
    }
    this.forgetShells(normalized.id);
    await this.persistHosts();
    if (previous === void 0) return;
    const previousTag = hostTag(previous);
    const nextTag = hostTag(normalized);
    if (previousTag === nextTag) return;
    if (!this.config.tagWorkspaceTitles) return;
    await this.tagWorkspaces(normalized.id, void 0, previousTag);
  }
  async deleteHost(hostId) {
    const removed = this.config.hosts.find((item) => item.id === hostId);
    if (removed !== void 0) {
      this.commitTombstones([
        { host: removed, deletedAt: (/* @__PURE__ */ new Date()).toISOString() },
        ...this.config.deletedHosts.filter((item) => item.host.id !== hostId)
      ]);
    }
    this.config.hosts = this.config.hosts.filter((item) => item.id !== hostId);
    await this.mounts?.releaseHost(hostId).catch(() => void 0);
    this.pool.invalidate(hostId);
    closeSharedProbes(hostId);
    this.status.delete(hostId);
    forgetOpsHost(hostId);
    this.forgetShells(hostId);
    this.forgetLoginEnv(hostId);
    this.dropRemoteTree(hostId);
    await this.persistHosts();
  }
  /**
   * Replace the tombstone list.
   *
   * Hosts that still own a workspace always keep their row, so those workspaces
   * stay reachable; the newest 20 that own none are kept as the delete history.
   * Shared by `deleteHost` and the JSON import, which drops hosts the same way.
   */
  commitTombstones(rows) {
    const withWorkspaces = new Set(this.listWorkspaces().map((item) => item.hostId));
    let spare = 0;
    this.config.deletedHosts = rows.filter((row) => {
      if (withWorkspaces.has(row.host.id)) return true;
      spare += 1;
      return spare <= 20;
    }).map((row) => ({ host: { ...row.host }, deletedAt: row.deletedAt ?? "" }));
  }
  async persistHosts() {
    const row = this.ctx.settings.describe().find((item) => String(item.ns) === "permission-remote");
    if (row === void 0) {
      this.ctx.logger?.warn('[@dsh-permission-remote] settings row "permission-remote" is missing; the host list changed in memory but was not persisted');
      return;
    }
    await this.ctx.settings.update(String(row.ns), {
      hosts: this.config.hosts,
      deletedHosts: this.config.deletedHosts
    });
  }
  /** Persist only the placeholder root, leaving the host rows untouched. */
  async persistRemoteRoot(root) {
    const row = this.ctx.settings.describe().find((item) => String(item.ns) === "permission-remote");
    if (row === void 0) {
      throw new Error('the settings row "permission-remote" is missing; the remote root was not saved');
    }
    await this.ctx.settings.update(String(row.ns), { remoteRoot: root });
  }
  /**
   * Save the root and point routing at it, in that order.
   *
   * The write goes first: a failure leaves the setting and the routing on the
   * old root, which still owns every placeholder. The reverse order would
   * report a switch the next load does not agree with.
   */
  async commitRemoteRoot(root) {
    await this.persistRemoteRoot(root);
    setRemoteRootOverride(root);
    try {
      this.config.remoteRoot = root;
    } catch (error) {
      this.ctx.logger?.warn(`[@dsh-permission-remote] could not store the remote root in memory: ${errorText3(error)}`);
    }
  }
  /**
   * Apply the configured root to the routing helpers.
   *
   * Called at load and again whenever the settings section is written by any
   * surface, so editing the value in the generic settings editor takes effect
   * without a restart. A root already superseded by a migration stays routable:
   * dropping it here would strand a session that is still on it.
   */
  applyRemoteRootOverride() {
    const previous = remoteRoot();
    const configured = this.config.remoteRoot.trim();
    let override = null;
    if (configured.length === 0) {
      override = null;
    } else {
      const expanded = expandRemoteRoot(configured);
      if (expanded === null) {
        this.ctx.logger?.warn(`[@dsh-permission-remote] the configured remote root ${JSON.stringify(configured)} is not an absolute path; falling back to ${defaultRemoteRoot()}`);
        override = null;
      } else {
        override = expanded;
        if (!existsSync4(expanded)) {
          this.ctx.logger?.warn(`[@dsh-permission-remote] the configured remote root ${expanded} does not exist; placeholders will be created there on demand`);
        }
      }
    }
    setRemoteRootOverride(override);
    if (this.remoteRootApplied && remoteRoot() !== previous) addSupersededRoot(previous);
    this.remoteRootApplied = true;
  }
  /** Re-read the root after a settings write from any surface. */
  onSettingsUpdated(ns) {
    if (String(ns) !== "permission-remote") return;
    this.applyRemoteRootOverride();
    this.ctx.logger?.info(`[@dsh-permission-remote] remote root setting changed; routing now uses ${remoteRoot()}`);
    void this.reconcileMounts().catch((error) => {
      this.ctx.logger?.warn(`[@dsh-permission-remote] could not apply the mount setting: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  /**
   * Bring the live mounts in line with the current settings.
   *
   * Enabled: mount every registered workspace (each call adopts a live mount and
   * remounts one whose read-only mode no longer matches). Disabled: release
   * everything, because a mount left behind would keep serving local reads for a
   * feature the operator turned off.
   */
  /**
   * Release every mount so a root migration sees empty placeholders.
   *
   * Separate from {@link reconcileMounts}: that one also decides whether mounts
   * *should* be on, while a migration only needs "nothing is mounted right now".
   * Conflating the two made a second `releaseAll` run through the disabled
   * branch of `reconcileMounts`, which is confusing to read and easy to break.
   *
   * @returns whether anything was mounted, so the caller knows to restore.
   */
  async releaseMountsForMigration() {
    const had = (this.mounts?.list().length ?? 0) > 0;
    await this.mounts?.releaseAll().catch(() => void 0);
    return had;
  }
  /**
   * Put the mounts back after a migration released them.
   *
   * Restores regardless of the current `mountEnabled` value when mounts were
   * live a moment ago: the operator did not turn the feature off, a migration
   * did, and leaving them down would silently disable a feature they enabled.
   */
  async restoreMountsAfterMigration(hadMounts) {
    if (!hadMounts || this.mounts === void 0) return;
    for (const row of this.listWorkspaces()) {
      if (!this.mountEnabledFor(row.hostId)) continue;
      await this.mounts.ensure(row.hostId, row.remotePath).catch(() => void 0);
    }
  }
  async reconcileMounts() {
    const rows = this.listWorkspaces();
    for (const row of rows) {
      if (this.mountEnabledFor(row.hostId)) continue;
      await this.mounts?.release(row.hostId, row.remotePath).catch(() => void 0);
    }
    const byHost = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const list = byHost.get(row.hostId);
      if (list === void 0) byHost.set(row.hostId, [row.remotePath]);
      else list.push(row.remotePath);
    }
    await Promise.all([...byHost].map(async ([hostId, paths]) => {
      for (const remotePath of paths) await this.ensureMount(hostId, remotePath);
    }));
  }
  /** The effective placeholder root and the built-in default. */
  remoteRootInfo() {
    return { current: remoteRoot(), defaultRoot: defaultRemoteRoot() };
  }
  exportHostConfig() {
    return exportHostConfig(this.config.hosts, this.config.deletedHosts);
  }
  async importHostConfig(payload, mode) {
    const incoming = parseHostImport(payload);
    const previous = new Map(this.config.hosts.map((host) => [host.id, host]));
    const previousTags = /* @__PURE__ */ new Map();
    for (const host of [...this.config.hosts, ...this.config.deletedHosts.map((row) => row.host)]) {
      previousTags.set(host.id, hostTag(host));
    }
    const merged = mergeImportedHosts(this.config.hosts, this.config.deletedHosts, incoming, mode);
    let deletedHosts = merged.deletedHosts;
    if (mode === "replace") {
      const live = new Set(merged.hosts.map((host) => host.id));
      const already = new Set(deletedHosts.map((row) => row.host.id));
      const owned = new Set(this.listWorkspaces().map((item) => item.hostId));
      const retained = this.config.deletedHosts.filter((row) => owned.has(row.host.id) && !live.has(row.host.id) && !already.has(row.host.id));
      deletedHosts = [...deletedHosts, ...retained.map((row) => ({ host: { ...row.host }, deletedAt: row.deletedAt ?? "" }))];
    }
    for (const host of merged.hosts) {
      const before = previous.get(host.id) ?? this.config.deletedHosts.find((row) => row.host.id === host.id)?.host;
      if (before !== void 0 && connectionKeyChanged(before, host)) await this.dropSecret(host.id);
    }
    this.config.hosts = merged.hosts;
    this.commitTombstones(deletedHosts);
    const nextIds = new Set(merged.hosts.map((host) => host.id));
    for (const before of previous.values()) {
      if (!nextIds.has(before.id)) this.forgetStatus(before.id);
    }
    for (const host of merged.hosts) {
      const before = previous.get(host.id);
      if (before === void 0 || connectionKeyChanged(before, host) || before.loginEnv !== host.loginEnv) {
        this.forgetStatus(host.id);
      }
    }
    await this.persistHosts();
    if (this.config.tagWorkspaceTitles) {
      for (const host of merged.hosts) {
        const previousTag = previousTags.get(host.id);
        if (previousTag === void 0 || previousTag === hostTag(host)) continue;
        await this.tagWorkspaces(host.id, void 0, previousTag);
      }
    }
    return { ok: true, ...merged, deletedHosts };
  }
  /** Forget the password stored for one host id. `modifyRecord` returning undefined would keep it. */
  async dropSecret(hostId) {
    const drop = this.ctx.credentials.deleteRecord;
    if (drop === void 0) return;
    await drop(credentialKey("dsh-permission-remote", hostId));
  }
  /**
   * Move the placeholder tree to `inputRoot` and point routing at it.
   *
   * The old tree's workspace rows are re-created at the new placeholder paths,
   * keeping their titles. A change is refused (without touching anything) while
   * workspaces have live sessions, and a non-empty target whose files conflict
   * is reported before it is merged, so the operator can choose the strategy.
   *
   * Nothing is committed until the plan has been accepted and the copy has
   * finished: the old tree is only ever read, so a failure leaves it as the
   * authoritative root.
   */
  async changeRemoteRoot(inputRoot, opts) {
    await this.ensureMigrationStateLoaded();
    const oldRoot = remoteRoot();
    const trimmed = inputRoot.trim();
    const newRoot = trimmed.length === 0 ? resolveLocalPath(defaultRemoteRoot()) : expandRemoteRoot(inputRoot);
    if (newRoot === null) throw new Error("remote root must be an absolute path or start with ~/");
    if (newRoot === oldRoot) {
      if (trimmed.length > 0 && this.config.remoteRoot !== newRoot) await this.commitRemoteRoot(newRoot);
      const roots = this.catchupRoots(newRoot);
      if (roots.length === 0) return { status: "unchanged", oldRoot, root: newRoot };
      const relocation2 = await this.relocateFromRoots(roots, newRoot);
      return { status: "unchanged", oldRoot, root: newRoot, ...summaryCounts(relocation2) };
    }
    const opened = this.remoteWorkspaceRows();
    const hadMounts = await this.releaseMountsForMigration();
    const strategy = opts.strategy ?? "auto";
    const plan = await planRemoteRoot(oldRoot, newRoot, strategy);
    const accounted = opened.reduce((sum, item) => sum + item.ws.sessionIds.length, 0);
    const sessions = Math.max(accounted, this.liveSessionsUnder(opened));
    if (sessions > 0 && !opts.force) {
      await this.restoreMountsAfterMigration(hadMounts).catch(() => void 0);
      return { status: "has-sessions", oldRoot, root: newRoot, sessions };
    }
    if (!plan.targetWasEmpty && opts.strategy === void 0 && plan.conflicts.length > 0) {
      await this.restoreMountsAfterMigration(hadMounts).catch(() => void 0);
      return { status: "needs-strategy", oldRoot, root: newRoot, conflicts: plan.conflicts };
    }
    if (opts.strategy !== void 0 && opts.acceptedConflicts !== void 0) {
      const accepted = new Set(opts.acceptedConflicts);
      if (plan.conflicts.some((conflict) => !accepted.has(conflict))) {
        await this.restoreMountsAfterMigration(hadMounts).catch(() => void 0);
        return { status: "needs-strategy", oldRoot, root: newRoot, conflicts: plan.conflicts };
      }
    }
    for (const item of opened) {
      const rel = `${item.hostId}/${encodeRemotePath(item.remotePath)}`;
      const blocked = plan.conflicts.some((conflict) => conflict === rel || rel.startsWith(`${conflict}/`));
      if (blocked) {
        throw new Error(`cannot move the remote root to ${newRoot}: ${rel} conflicts with an existing file or directory and was left unchanged`);
      }
    }
    let migration;
    try {
      migration = await runMigration(plan);
    } catch (error) {
      await this.restoreMountsAfterMigration(hadMounts).catch(() => void 0);
      throw new Error(`copying the remote root to ${newRoot} failed: ${errorText3(error)}`);
    }
    const relocating = this.remoteWorkspaceRows();
    const created = [];
    const existedIds = new Set(this.workspaces.list().map((row) => String(row.id)));
    let workspacesRemapped = 0;
    try {
      for (const item of relocating) {
        const local = this.placeholderAt(newRoot, item.hostId, item.remotePath);
        if (local === null) throw new Error(`workspace ${String(item.ws.id)} cannot be mapped under ${newRoot}`);
        if (resolveLocalPath(item.ws.path) === resolveLocalPath(local)) {
          workspacesRemapped += 1;
          continue;
        }
        await mkdir7(local, { recursive: true });
        const row = await this.workspaces.create(local, item.ws.title);
        const rowId = String(row.id);
        if (!existedIds.has(rowId)) {
          existedIds.add(rowId);
          created.push(row);
        }
      }
    } catch (error) {
      for (const row of created.reverse()) {
        try {
          await this.workspaces.delete(row.id);
        } catch (cleanup) {
          this.ctx.logger?.warn(`[@dsh-permission-remote] could not roll back workspace ${String(row.id)}: ${errorText3(cleanup)}`);
        }
      }
      throw new Error(`registering workspaces at ${newRoot} failed: ${errorText3(error)}; the old root is still in use`);
    }
    if (this.recordSupersededRoot(oldRoot)) await this.persistMigrationState();
    try {
      await this.commitRemoteRoot(newRoot);
    } catch (error) {
      for (const row of created.reverse()) {
        try {
          await this.workspaces.delete(row.id);
        } catch (cleanup) {
          this.ctx.logger?.warn(`[@dsh-permission-remote] could not roll back workspace ${String(row.id)}: ${errorText3(cleanup)}`);
        }
      }
      throw new Error(`the placeholders were copied to ${newRoot}, but the new root could not be saved (${errorText3(error)}); the old root is still in use`);
    }
    addSupersededRoot(oldRoot);
    const relocation = await this.relocateStoredSessions(oldRoot, newRoot);
    const pendingAdded = this.recordPendingGrouping(relocation);
    if (pendingAdded) await this.persistMigrationState();
    const stuck = [];
    for (const item of relocating) {
      const local = this.placeholderAt(newRoot, item.hostId, item.remotePath);
      if (local === null || resolveLocalPath(item.ws.path) === resolveLocalPath(local)) continue;
      try {
        await this.workspaces.delete(item.ws.id);
        workspacesRemapped += 1;
      } catch (error) {
        stuck.push(String(item.ws.id));
        this.ctx.logger?.warn(`[@dsh-permission-remote] could not remove workspace ${String(item.ws.id)} from the old remote root: ${errorText3(error)}`);
      }
    }
    if (stuck.length > 0) {
      throw new Error(`the remote root is now ${newRoot}, but ${stuck.length} workspace registration(s) could not be removed from the old root (${stuck.join(", ")})`);
    }
    await this.restoreMountsAfterMigration(hadMounts).catch(() => void 0);
    return { status: "changed", oldRoot, root: newRoot, migration, workspacesRemapped, ...summaryCounts(relocation) };
  }
  /**
   * Roots an earlier migration left behind, for a catch-up sweep onto `current`.
   *
   * Reads both the persisted list (survives a restart) and the in-process one
   * (a root migrated away from in this run), so the "close the session and
   * save again" advice keeps working across restarts too.
   */
  catchupRoots(current) {
    const roots = [];
    const seen = /* @__PURE__ */ new Set([resolveLocalPath(current)]);
    for (const root of this.migrationState.supersededRemoteRoots) {
      const canonical2 = resolveLocalPath(root);
      if (seen.has(canonical2)) continue;
      seen.add(canonical2);
      roots.push(root);
    }
    return roots;
  }
  /**
   * Queue `work` behind any relocation already running on this core.
   * Callers outside the queue use this; the queued body must not call it again.
   */
  enqueueRelocation(work) {
    const run = this.relocationTail.then(work, work);
    this.relocationTail = run.then(() => void 0, () => void 0);
    return run;
  }
  /**
   * Move stored sessions from each of `roots` onto `newRoot`.
   *
   * One pass at a time: the load-time sweep and a save of the same root both
   * enter here, and running them together renames one directory twice.
   */
  relocateFromRoots(roots, newRoot) {
    return this.enqueueRelocation(() => this.relocateFromRootsNow(roots, newRoot));
  }
  /** The body of {@link relocateFromRoots}. Must not enqueue relocation again. */
  async relocateFromRootsNow(roots, newRoot) {
    const summary = { relocated: [], skippedLive: [], failed: [] };
    const survivors = /* @__PURE__ */ new Set();
    let pruned = false;
    for (const root of roots) {
      const part = await this.relocateStoredSessions(root, newRoot, true);
      summary.relocated.push(...part.relocated);
      summary.skippedLive.push(...part.skippedLive);
      summary.failed.push(...part.failed);
      if (part.retainedRoots !== void 0 && part.retainedRoots.length > 0) {
        summary.retainedRoots = [...summary.retainedRoots ?? [], ...part.retainedRoots];
      }
      if (part.relocated.length > 0 || part.skippedLive.length > 0 || part.failed.length > 0 || (part.retainedRoots?.length ?? 0) > 0) {
        survivors.add(resolveLocalPath(root));
      } else {
        pruned = true;
        if (existsSync4(root)) {
          this.ctx.logger?.info(`[@dsh-permission-remote] old remote root ${root} is still on disk; the sweep moved, skipped, and failed nothing`);
        }
      }
    }
    if (pruned && this.migrationState.supersededRemoteRoots.length > 0) {
      const scanned = new Set(roots.map((root) => resolveLocalPath(root)));
      this.migrationState.supersededRemoteRoots = this.migrationState.supersededRemoteRoots.filter((root) => !scanned.has(resolveLocalPath(root)) || survivors.has(resolveLocalPath(root)));
    }
    if (this.recordPendingGrouping(summary) || pruned) await this.persistMigrationState();
    return summary;
  }
  /**
   * Move every stored session whose header names `oldRoot` onto `newRoot`.
   *
   * Nothing here may fail the migration: the tree copy and the registry switch
   * already succeeded, so a stuck file is collected and reported instead.
   * Membership is deliberately not attached here — the registry caches session
   * headers at startup, so an immediate attach would validate against the
   * stale cwd and throw; {@link resumeSessionMigrationState} retries on the
   * next load with headers rebuilt from disk.
   */
  async relocateStoredSessions(oldRoot, newRoot, repairBodies = false) {
    try {
      return await relocateSessions({ oldRoot, newRoot, liveSessionIds: () => this.liveSessionIds(), repairBodies });
    } catch (error) {
      this.ctx.logger?.warn(`[@dsh-permission-remote] could not scan the session store while migrating to ${newRoot}: ${errorText3(error)}`);
      return { relocated: [], skippedLive: [], failed: [{ id: "*", reason: `the session store could not be scanned: ${errorText3(error)}` }] };
    }
  }
  /** Open sessions whose recorded cwd sits under one of the given placeholders. */
  liveSessionsUnder(rows) {
    const agents = this.ctx.get("agents");
    const list = agents?.list?.() ?? [];
    if (list.length === 0) return 0;
    const roots = rows.map((row) => canonicalPath(row.ws.path));
    let count = 0;
    for (const agent of list) {
      const cwd = agent.session?.header?.cwd;
      if (typeof cwd !== "string" || cwd.length === 0) continue;
      const resolved = canonicalPath(cwd);
      if (roots.some((root) => resolved === root || resolved.startsWith(`${root}${sep2}`))) count += 1;
    }
    return count;
  }
  /** Ids of sessions with a live writer; their files must never be moved. */
  liveSessionIds() {
    const live = /* @__PURE__ */ new Set();
    const agents = this.ctx.get("agents");
    for (const agent of agents?.list?.() ?? []) {
      const id = agent.session?.id;
      if (typeof id === "string" && id.length > 0) live.add(id);
    }
    return live;
  }
  /** Remember a migrated-away root in the persisted list; true when it was new. */
  recordSupersededRoot(root) {
    const resolved = resolveLocalPath(root);
    if (this.migrationState.supersededRemoteRoots.some((item) => resolveLocalPath(item) === resolved)) return false;
    this.migrationState.supersededRemoteRoots = [...this.migrationState.supersededRemoteRoots, resolved];
    return true;
  }
  /** Queue every moved session for a membership attach on a later load; true when it added one. */
  recordPendingGrouping(summary) {
    let rows;
    try {
      rows = this.workspaces.list();
    } catch {
      rows = void 0;
    }
    const wanted = new Map(this.migrationState.pendingSessionGrouping.map((entry) => [entry.id, entry.path]));
    let changed = false;
    for (const row of summary.relocated) {
      let path5;
      if (rows !== void 0) {
        const target = rows.find((item) => sameRealPath(item.path, row.to));
        path5 = target !== void 0 ? target.path : row.to;
      } else {
        path5 = row.to;
      }
      if (wanted.get(row.id) === path5) continue;
      wanted.set(row.id, path5);
      changed = true;
    }
    if (changed) this.migrationState.pendingSessionGrouping = [...wanted].map(([id, path5]) => ({ path: path5, id }));
    if (summary.failed.length > 0) {
      this.ctx.logger?.warn(`[@dsh-permission-remote] ${summary.failed.length} session(s) could not follow the remote root: ${summary.failed.map((item) => `${item.id} (${item.reason})`).join("; ")}`);
    }
    if (summary.skippedLive.length > 0) {
      this.ctx.logger?.info(`[@dsh-permission-remote] left ${summary.skippedLive.length} open session(s) on the old root; closing them and saving the root again moves them`);
    }
    return changed;
  }
  /**
   * Persist the migration bookkeeping to its sidecar document.
   *
   * Best-effort: the tree copy and the root switch already succeeded, so a
   * failed write must not turn a completed migration into an apparent failure.
   * The moved session is still correct on disk; losing the bookkeeping only
   * means its group is restored by a later successful sweep.
   */
  async persistMigrationState() {
    if (!this.migrationStateWritable) {
      this.ctx.logger?.warn("[@dsh-permission-remote] the migration bookkeeping was not readable this run; leaving the file untouched rather than overwriting it");
      return;
    }
    try {
      await writeMigrationState(this.migrationState);
    } catch (error) {
      this.ctx.logger?.warn(`[@dsh-permission-remote] the session migration bookkeeping could not be persisted: ${errorText3(error)}`);
    }
  }
  /**
   * Load the sidecar once, before any code path mutates migration state.
   *
   * `resumeSessionMigrationState` runs detached from `apply`, so a "save and
   * migrate" can arrive before the load finishes; both entry points await this
   * single-flight promise, so a mutation never runs on the empty placeholder
   * and the load can never replace already-recorded entries.
   */
  ensureMigrationStateLoaded() {
    if (this.migrationStateLoaded === null) this.migrationStateLoaded = this.loadMigrationState();
    return this.migrationStateLoaded;
  }
  /** Load the sidecar bookkeeping into this instance (plugin load). */
  async loadMigrationState() {
    const { state, problem, readError } = await readMigrationState();
    this.migrationState = state;
    this.migrationStateWritable = readError !== true;
    if (problem !== void 0) this.ctx.logger?.warn(`[@dsh-permission-remote] ${problem}${readError === true ? "; it will not be overwritten this run" : "; starting from empty bookkeeping"}`);
  }
  /**
   * Resume what an earlier run could not finish, from the plugin load.
   *
   * Restores the persisted superseded roots into the router (a session still
   * on one must be refused as a remote placeholder, not silently treated as a
   * local directory), sweeps them onto the current root, and attaches the
   * sessions that were moved earlier. The registry rebuilds its header index
   * per process, so an attach that had to fail mid-migration succeeds here —
   * that is why the pending list is persisted instead of retried on the spot.
   */
  async resumeSessionMigrationState() {
    await this.ensureMigrationStateLoaded();
    for (const root of this.migrationState.supersededRemoteRoots) addSupersededRoot(root);
    if (this.migrationState.pendingSessionGrouping.length === 0 && this.migrationState.supersededRemoteRoots.length === 0) return;
    const preexisting = new Set(this.migrationState.pendingSessionGrouping.map((entry) => entry.id));
    const registryReady = await this.waitForWorkspaceRegistry();
    const roots = this.catchupRoots(remoteRoot());
    if (roots.length > 0) {
      try {
        await this.relocateFromRoots(roots, remoteRoot());
      } catch (error) {
        this.ctx.logger?.warn(`[@dsh-permission-remote] the session catch-up sweep failed: ${errorText3(error)}`);
      }
    }
    if (registryReady) {
      await this.flushPendingSessionGrouping(preexisting);
    } else {
      this.ctx.logger?.warn("[@dsh-permission-remote] the workspace registry was not ready; session grouping is deferred to the next load (the sweep still ran)");
    }
  }
  /** Poll the workspace registry until it answers, or give up after a short wait. */
  async waitForWorkspaceRegistry() {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        this.workspaces.list();
        return true;
      } catch {
      }
      await new Promise((resolve3) => setTimeout(resolve3, 250));
    }
    return false;
  }
  /**
   * Attach each pending session to the workspace now registered at its path.
   *
   * Success removes the entry; a failure keeps it for the next load (the
   * registry may still be indexing, or the workspace row may have been
   * renamed since). Attaching is idempotent, so a retry after a partial run is
   * safe.
   */
  async flushPendingSessionGrouping(onlyIds) {
    if (this.migrationState.pendingSessionGrouping.length === 0) return;
    let rows;
    try {
      rows = this.workspaces.list();
    } catch {
      return;
    }
    const remaining = [];
    for (const entry of this.migrationState.pendingSessionGrouping) {
      if (onlyIds !== void 0 && !onlyIds.has(entry.id)) {
        remaining.push(entry);
        continue;
      }
      const target = rows.find((item) => sameRealPath(item.path, entry.path));
      if (target === void 0) {
        if (await sessionLogExists(resolveDshHome5(), entry.path, entry.id)) remaining.push(entry);
        continue;
      }
      const attach = target.attachSession;
      if (attach === void 0) {
        remaining.push(entry);
        continue;
      }
      try {
        await attach.call(target, entry.id);
      } catch (error) {
        remaining.push(entry);
        this.ctx.logger?.warn(`[@dsh-permission-remote] session ${entry.id} is at ${entry.path} but could not join its workspace yet: ${errorText3(error)}`);
      }
    }
    if (remaining.length !== this.migrationState.pendingSessionGrouping.length) {
      this.migrationState.pendingSessionGrouping = remaining;
      await this.persistMigrationState();
    }
  }
  /** Workspaces whose placeholder still routes, including ones registered during a copy. */
  remoteWorkspaceRows() {
    const mapped = [];
    for (const ws of this.workspaces.list()) {
      const route = workspaceRoute(ws.path);
      if (route !== null) mapped.push({ ws, hostId: route.hostId, remotePath: route.remotePath });
    }
    return mapped;
  }
  /** The placeholder path under an explicit root, before routing has switched to it. */
  placeholderAt(root, hostId, remotePath) {
    if (!isValidHostId(hostId)) return null;
    return joinPath2(root, hostId, encodeRemotePath(remotePath));
  }
  /** Fetch and cache the ripgrep binary for this host's remote platform. */
  async installRipgrep(hostId) {
    const host = this.requireHost(hostId);
    const facts = await remoteFacts(this.pool, host, await this.secret(host));
    const platform = rgPlatformOf(facts.os, facts.arch);
    if (platform === null) {
      throw new Error(`no ripgrep build for ${facts.os}/${facts.arch}; install ripgrep on the remote so rg is on PATH`);
    }
    if (facts.home.length === 0) {
      throw new Error("the remote did not report an absolute $HOME, so rg cannot be placed there; install ripgrep on the remote so rg is on PATH");
    }
    const fetched = await fetchRgBinary({ registry: this.config.rgRegistry, platform });
    await cacheRgBinary(platform, fetched.binary);
    this.forgetProbe(hostId);
    const next = await this.probe(hostId);
    return { platform, version: fetched.version, status: next };
  }
  probe(hostId, refresh = false) {
    if (refresh) this.status.delete(hostId);
    const cached = this.status.get(hostId);
    if (cached !== void 0) return cached;
    const pending = (async () => {
      const host = this.requireHost(hostId);
      return probeHost(this.pool, host, await this.secret(host));
    })();
    this.status.set(hostId, pending);
    pending.catch(() => {
      if (this.status.get(hostId) === pending) this.status.delete(hostId);
    });
    return pending;
  }
  /**
   * Register one remote directory as a workspace: the placeholder directory is
   * created locally, the title carries the server when tagging is on, and the
   * workspace registry keeps an existing row's title if it already exists.
   *
   * Shared by the settings page and the `ssh_workspace` tool, so both entries
   * point at the same real directory and cannot disagree about the title.
   * Neither entry lets the calling session enter. A session starts there when
   * the user opens the workspace.
   */
  async registerWorkspace(host, remotePath, title, signal) {
    if (remotePath.trim().length === 0) throw new Error("remote path is required");
    const normalized = normalizeRemoteDirectory(remotePath);
    if (normalized === null) throw new Error(`remote path must be absolute: ${remotePath}`);
    if (normalized === "/") throw new Error(`refusing to register "/": a workspace rooted at the remote filesystem root covers every path on ${hostLabel2(host)}`);
    throwIfAborted(signal);
    const secret = await this.secret(host);
    let info;
    try {
      info = await withSignal(this.pool.sftpStat(host, secret, normalized), signal);
    } catch (error) {
      if (isRemoteMissing(error)) {
        throw new Error(`remote directory not found on ${hostLabel2(host)}: ${normalized}; create it first with ssh_exec (mkdir -p) or pick an existing directory`);
      }
      throw error;
    }
    if (!info.isDirectory) throw new Error(`remote path is not a directory: ${normalized}`);
    throwIfAborted(signal);
    const resolved = normalizeRemoteDirectory(await withSignal(this.pool.sftpRealpath(host, secret, normalized), signal));
    if (resolved === null) throw new Error(`remote path must be absolute: ${normalized}`);
    if (resolved === "/") throw new Error(`refusing to register "/": a workspace rooted at the remote filesystem root covers every path on ${hostLabel2(host)}`);
    const local = mapRemoteToLocal(host.id, resolved);
    if (local === null) throw new Error(`remote path must be absolute: ${resolved}`);
    throwIfAborted(signal);
    const existing = await this.findRegisteredWorkspace(host, secret, resolved, signal);
    if (existing !== void 0) {
      return { path: existing.placeholderPath, remotePath: existing.remotePath, title: existing.title, created: false };
    }
    await mkdir7(local, { recursive: true });
    const requested = title?.trim() || posix13.basename(resolved) || resolved;
    const nextTitle = createdWorkspaceTitle(host, requested, this.taggingEnabled);
    const workspace = await this.workspaces.create(local, nextTitle);
    void this.ensureMount(host.id, resolved);
    return { path: workspace.path, remotePath: resolved, title: workspace.title, created: true };
  }
  /**
   * A workspace this host already has for `resolved`.
   *
   * The stored remote path is whatever was encoded at registration. A later
   * realpath of that spelling is the same directory, including a trailing-slash
   * variant that `normalizeRemoteDirectory` already collapsed.
   */
  async findRegisteredWorkspace(host, secret, resolved, signal) {
    const rows = this.listWorkspaces().filter((row) => row.hostId === host.id);
    const direct = rows.find((row) => normalizeRemoteDirectory(row.remotePath) === resolved);
    if (direct !== void 0) return direct;
    for (const row of rows) {
      const spelled = normalizeRemoteDirectory(row.remotePath);
      if (spelled === null || spelled === resolved) continue;
      try {
        const real = normalizeRemoteDirectory(await withSignal(this.pool.sftpRealpath(host, secret, spelled), signal));
        if (real === resolved) return row;
      } catch {
      }
    }
    return void 0;
  }
  /**
   * Whether this session may route `route` to the host.
   *
   * A workspace row does not qualify. Only a header already on that host does:
   * the session was opened from that machine's workspace. A leftover
   * placeholder under a local header is not enough. An opened session may
   * `cd /etc` on that host. Routing cannot cross hosts.
   */
  allowsRemoteCwd(route, headerCwd, env = process.env) {
    const registry = this.workspaces;
    if (registry === void 0) return true;
    const opened = routeByCwd(headerCwd, env);
    return opened.kind === "remote" && opened.hostId === route.hostId;
  }
  /** Record the live cwd and raw tool-call args for approval presentation. */
  rememberSessionEvent(sessionId, event) {
    if (sessionId === void 0) return;
    if (event.type === "working-directory/change" && typeof event.data?.cwd === "string") {
      this.sessionCwds.set(sessionId, { ...this.sessionCwds.get(sessionId), cwd: event.data.cwd });
      if (this.sessionCwds.size > 1024) {
        const oldest = this.sessionCwds.keys().next().value;
        if (oldest !== void 0) this.sessionCwds.delete(oldest);
      }
      return;
    }
    if (event.type !== "tool/call" || typeof event.data?.callId !== "string") return;
    const name2 = event.data.name;
    if (name2 !== "write" && name2 !== "edit" && name2 !== "apply_patch" && name2 !== "str_replace_editor") return;
    let filePath;
    const rawArguments = typeof event.data.arguments === "string" ? event.data.arguments : void 0;
    if (rawArguments !== void 0) {
      try {
        const parsed = JSON.parse(rawArguments);
        if (name2 === "str_replace_editor" && typeof parsed.path === "string") filePath = parsed.path;
        else if (name2 === "apply_patch" && typeof parsed.input === "string") filePath = firstPatchPath(parsed.input);
        else if (typeof parsed.file_path === "string") filePath = parsed.file_path;
      } catch {
      }
    }
    this.toolCalls.set(`${sessionId}\0${event.data.callId}`, { filePath, cwd: this.sessionCwds.get(sessionId)?.cwd });
    if (this.toolCalls.size > 1024) {
      const oldest = this.toolCalls.keys().next().value;
      if (oldest !== void 0) this.toolCalls.delete(oldest);
    }
  }
  toolCallDetail(sessionId, callId) {
    if (sessionId === void 0 || callId === void 0) return void 0;
    return this.toolCalls.get(`${sessionId}\0${callId}`);
  }
  forgetSession(sessionId) {
    if (sessionId === void 0) return;
    this.sessionCwds.delete(sessionId);
    const prefix = `${sessionId}\0`;
    for (const key of this.toolCalls.keys()) {
      if (key.startsWith(prefix)) this.toolCalls.delete(key);
    }
  }
  /** Probe data for the fs write path, without exposing the whole Core. */
  async statusOf(host) {
    return this.probe(host.id);
  }
  /**
   * Whether the session that supplied a sandbox policy was opened on `hostId`.
   * A policy without a session cannot prove that boundary, so it is refused.
   */
  allowsRemoteSession(sessionId, hostId) {
    if (sessionId === void 0 || sessionId.length === 0) return false;
    const agents = this.ctx.get("agents");
    const agent = (agents?.list?.() ?? []).find((item) => String(item.session?.id ?? "") === sessionId);
    if (agent === void 0) return false;
    return this.allowsRemoteCwd({ kind: "remote", hostId, remoteCwd: "/", placeholderCwd: "/" }, agent.session?.header?.cwd);
  }
  /**
   * Ask for a one-shot large-transfer approval.
   *
   * This is deliberately separate from `resolveMode`: a session already in
   * danger-full-access must still be asked when a single transfer exceeds the
   * operator's byte ceiling, and a trusted host has no sandbox approval at all.
   * Any missing answerer fails closed.
   */
  async requestTransferApproval(exec, toolName, subject, detail) {
    const approval = this.ctx.get("approval");
    if (approval === void 0 || exec.agent === void 0) return "unavailable";
    try {
      const outcome = await approval.request({
        agent: exec.agent,
        toolName,
        ...exec.callId === void 0 ? {} : { callId: exec.callId },
        reason: `${subject}: ${detail.en}`,
        displayReason: detail,
        ...exec.signal === void 0 ? {} : { signal: exec.signal }
      });
      return outcome === "allowed-once" || outcome === "rejected" || outcome === "cancelled" ? outcome : "unavailable";
    } catch {
      return "unavailable";
    }
  }
  toolHost(jobs) {
    return {
      pool: this.pool,
      hostOf: (id) => this.config.hosts.find((item) => item.id === id),
      secretOf: (host) => this.secret(host),
      statusOf: (host) => this.probe(host.id),
      createWorkspace: (host, remotePath, title, signal) => this.registerWorkspace(host, remotePath, title, signal),
      resolveMode: buildResolveMode(this.ctx),
      requestTransferApproval: (exec, toolName, subject, detail) => this.requestTransferApproval(exec, toolName, subject, detail),
      loginEnvOf: (host, signal) => this.loginEnvs.get(host.id, signal),
      loginEnvFileOf: (host, signal) => this.loginEnvFile(host, signal),
      forgetHostAttrs: (hostId) => this.forgetHostAttrs(hostId),
      jobs
    };
  }
  /**
   * Publish the captured snapshot and return its remote path.
   *
   * `loginEnvOf` still returns the text. The command sources a `0600` file so
   * the exports are not on the process command line. A failed capture stays
   * cached and warns once. A failed publish returns `''` without caching the
   * path, so the next command tries the write again and does not source a
   * file that is not there.
   */
  async loginEnvFile(host, signal) {
    const snapshot = await this.loginEnvs.get(host.id, signal);
    if (snapshot.length === 0) {
      if (!this.loginEnvWarned.has(host.id)) {
        this.loginEnvWarned.add(host.id);
        this.ctx.logger?.warn(`[@dsh-permission-remote] login environment for ${host.id} was not captured; commands keep the SSH environment until it is read again`);
      }
      return "";
    }
    this.loginEnvWarned.delete(host.id);
    const hash2 = createHash8("sha256").update(snapshot).digest("hex");
    const published = this.loginEnvPublished.get(host.id);
    if (published !== void 0 && published.hash === hash2) return published.path;
    try {
      const secret = await this.secret(host);
      const home = normalizeRemoteDirectory(await this.pool.sftpRealpath(host, secret, "."));
      if (home === null) throw new Error("remote home is not an absolute path");
      const file = posix13.join(home, ".dsh-permission-remote", "login-env.sh");
      const rel = posix13.relative(home, file);
      if (rel === "" || rel.startsWith("..") || posix13.isAbsolute(rel)) throw new Error("login env path escapes the remote home");
      await this.pool.publishPrivateFile(host, secret, file, Buffer.from(snapshot, "utf8"));
      this.loginEnvPublished.set(host.id, { hash: hash2, path: file });
      return file;
    } catch (error) {
      this.ctx.logger?.warn(`[@dsh-permission-remote] login environment for ${host.id} could not be published (${error instanceof Error ? error.message : String(error)}); this command keeps the SSH environment`);
      return "";
    }
  }
  /** Read startup files once. A cancelled read is not stored; a timeout is stored as empty. */
  async readLoginEnv(hostId, signal) {
    const host = this.requireHost(hostId);
    const result = await this.pool.exec(host, await this.secret(host), loginEnvCaptureCommand(), LOGIN_ENV_CAPTURE_MS, signal);
    if (signal?.aborted === true) {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }
    return { stdout: result.stdout, timedOut: result.timedOut, stdoutTruncated: result.stdoutTruncated };
  }
};
function assertHostId(hostId) {
  if (!isValidHostId(hostId)) throw new Error("host id must be a lowercase credential key: it starts with a letter and contains only letters, digits, and hyphens");
}
function serialSweep(run, onError) {
  let inFlight = false;
  return () => {
    if (inFlight) return;
    inFlight = true;
    void run().catch(onError).finally(() => {
      inFlight = false;
    });
  };
}
var MOUNT_WATCH_INTERVAL_MS = 12e4;
var MOUNT_MANUAL_INSTALL = Object.freeze([
  { title: "Debian/Ubuntu", command: "sudo apt-get update; sudo apt-get install -y rclone" },
  { title: "Fedora/RHEL", command: "sudo dnf install -y rclone" },
  { title: "Arch", command: "sudo pacman -S rclone" },
  { title: "macOS", command: "brew install rclone" },
  {
    title: "\u79BB\u7EBF",
    command: "\u628A rclone-current-<\u5E73\u53F0>.zip \u89E3\u538B\u51FA\u7684 rclone \u653E\u5230 ~/.dsh/cache/rclone/<\u5E73\u53F0>/rclone\uFF0C\u5E76 chmod +x"
  },
  { title: "\u81EA\u5B9A\u4E49\u4F4D\u7F6E", command: "DSH_RCLONE=/\u7EDD\u5BF9\u8DEF\u5F84/rclone \u542F\u52A8 dsh\uFF0C\u5373\u53EF\u8DF3\u8FC7\u63A2\u6D4B\u987A\u5E8F" }
]);
function rcloneCandidates(platform) {
  const candidates = [];
  const override = process.env.DSH_RCLONE;
  if (typeof override === "string" && override.trim().length > 0) candidates.push(override.trim());
  if (platform !== null) candidates.push(rcloneCachePath(platform));
  candidates.push(joinPath2(resolveDshHome5(), "remote-mount", "bin", "rclone"));
  return candidates;
}
async function readRcloneVersion(binary) {
  try {
    const { execFile } = await import("node:child_process");
    const stdout = await new Promise((resolve3, reject) => {
      execFile(binary, ["version"], { timeout: 1e4, windowsHide: true }, (error, out) => {
        if (error !== null) reject(error);
        else resolve3(String(out));
      });
    });
    return stdout.split("\n", 1)[0]?.replace(/^rclone\s+/i, "").trim() ?? "";
  } catch {
    return "";
  }
}
async function probeRclone(platform) {
  const manual = MOUNT_MANUAL_INSTALL;
  if (platform === null) {
    return {
      ok: false,
      version: "",
      path: "",
      platform: "",
      reason: "unsupported-host",
      message: `${process.platform}/${process.arch} \u6CA1\u6709 rclone \u5B98\u65B9\u53D1\u5E03\u5305\uFF0C\u4E5F\u65E0\u6CD5\u4F7F\u7528 FUSE \u6302\u8F7D\uFF1B\u8FDC\u7AEF\u5DE5\u4F5C\u533A\u6309\u539F\u65B9\u5F0F\u5DE5\u4F5C`,
      manual
    };
  }
  let sawUnrunnable = false;
  for (const candidate of rcloneCandidates(platform)) {
    const version = await readRcloneVersion(candidate);
    if (version.length === 0) {
      if (existsSync4(candidate)) sawUnrunnable = true;
      continue;
    }
    if (!rcloneVersionSupported(version)) {
      return {
        ok: false,
        version,
        path: candidate,
        platform,
        reason: "too-old",
        message: `rclone ${version} \u592A\u65E7\uFF0C\u9700\u8981 ${RCLONE_MIN_VERSION} \u4EE5\u4E0A\uFF08\u6302\u8F7D\u7528\u5230\u7684 --daemon-wait \u4E0E host_keys\uFF09`,
        manual
      };
    }
    return { ok: true, version, path: candidate, platform, reason: "", message: "", manual: [] };
  }
  return {
    ok: false,
    version: "",
    path: "",
    platform,
    reason: sawUnrunnable ? "not-executable" : "no-rclone",
    message: sawUnrunnable ? "\u627E\u5230\u4E00\u4E2A rclone \u4F46\u65E0\u6CD5\u6267\u884C\uFF08\u6743\u9650\u6216\u67B6\u6784\u4E0D\u7B26\uFF09\uFF1B\u53EF\u7528\u300C\u5B89\u88C5 rclone\u300D\u91CD\u65B0\u4E0B\u8F7D" : "\u6CA1\u6709\u627E\u5230 rclone\uFF1B\u70B9\u300C\u5B89\u88C5 rclone\u300D\u81EA\u52A8\u4E0B\u8F7D\uFF0C\u6216\u6309\u4E0B\u9762\u7684\u547D\u4EE4\u624B\u52A8\u5B89\u88C5",
    manual
  };
}
function probeFuse() {
  const device = existsSync4("/dev/fuse");
  const tool = ["fusermount3", "fusermount"].find((name2) => {
    for (const dir of ["/usr/bin", "/bin", "/usr/local/bin", "/sbin", "/usr/sbin"]) {
      if (existsSync4(joinPath2(dir, name2))) return true;
    }
    return false;
  }) ?? "";
  if (!device) {
    return {
      ok: false,
      devicePresent: false,
      unmountTool: tool,
      reason: "no-device",
      message: "/dev/fuse \u4E0D\u5B58\u5728\uFF1B\u5BB9\u5668\u6216\u975E Linux \u5BBF\u4E3B\u65E0\u6CD5\u6302\u8F7D\uFF0C\u9700\u8981\u7528 --device /dev/fuse --cap-add SYS_ADMIN \u542F\u52A8"
    };
  }
  if (tool.length === 0) {
    return {
      ok: false,
      devicePresent: true,
      unmountTool: "",
      reason: "no-unmount-tool",
      message: "\u7F3A\u5C11 fusermount3\uFF1BDebian/Ubuntu \u4E0A\u662F fuse3 \u5305\uFF0CmacOS \u4E0A\u662F macFUSE"
    };
  }
  return { ok: true, devicePresent: true, unmountTool: tool, reason: "", message: "" };
}
function isPayload(value) {
  return typeof value === "object" && value !== null;
}
function grantPayload(material, previous) {
  const password = material.password !== void 0 ? material.password : previous.password;
  const passphrase = material.passphrase !== void 0 ? material.passphrase : previous.passphrase;
  const payload = {};
  if (typeof password === "string") payload.password = password;
  if (typeof passphrase === "string") payload.passphrase = passphrase;
  return payload;
}
function markRemote(service) {
  const methods = ["testConnection", "trustFingerprint", "probe", "installDeps", "installRipgrep", "mountDeps", "installRclone", "installRcloneFromPath", "mountStatus", "remountAll", "listDir", "createDir", "createWorkspace", "listWorkspaces", "tagWorkspaces", "removeWorkspace", "restoreHost", "purgeHost", "saveSecret", "saveHost", "refreshLoginEnv", "deleteHost", "remoteRootInfo", "changeRemoteRoot", "exportHosts", "importHosts"];
  Object.defineProperty(Object.getPrototypeOf(service), REMOTE_METHODS, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze(methods.map((method) => Object.freeze({
        method,
        invocation: Object.freeze({ kind: "direct" })
      })))
    })
  });
}
async function runOfficialBash(official, route, args, exec) {
  if (typeof args.workdir === "string" && args.workdir.length > 0) {
    const resolved = routeByCwd(args.workdir);
    const remote = resolved.kind === "remote" ? resolved.remoteCwd : resolveRemotePath(args.workdir, route.remoteCwd, route.placeholderCwd);
    if (isPresentCachePath(args.workdir)) {
      throw new Error(`refusing to run bash in ${args.workdir}: that path is a read-only delivery snapshot; open it from the card instead`);
    }
    const placeholder = mapRemoteToLocal(route.hostId, remote);
    if (placeholder === null) throw new Error(`cannot map remote workdir ${remote} back to the SSH workspace placeholder`);
    return official({ ...args, workdir: placeholder }, exec);
  }
  return official(args, exec);
}
async function runOfficialTerminalOpen(official, route, args, exec) {
  let created = true;
  await mkdir7(route.placeholderCwd, { recursive: true }).catch(() => {
    created = false;
  });
  const requested = typeof args.cwd === "string" ? args.cwd.trim() : "";
  if (requested.length === 0) {
    if (!created) throw new Error(`cannot create the remote terminal directory for ${route.remoteCwd} on SSH host ${route.hostId}`);
    return official({ ...args, cwd: route.placeholderCwd }, exec);
  }
  if (isPresentCachePath(requested)) {
    throw new Error(`refusing to open a terminal in ${requested}: that path is a read-only delivery snapshot; open it from the card instead`);
  }
  const resolved = routeByCwd(requested);
  if (resolved.kind === "remote" && resolved.hostId !== route.hostId) {
    throw new Error(`refusing to open a terminal on another host's placeholder: ${requested} belongs to ${resolved.hostId}, not ${route.hostId}`);
  }
  const remote = resolved.kind === "remote" ? resolved.remoteCwd : resolveRemotePath(requested, route.remoteCwd, route.placeholderCwd);
  const placeholder = mapRemoteToLocal(route.hostId, remote);
  if (placeholder === null) throw new Error(`cannot map remote terminal cwd ${remote} back to the SSH workspace placeholder`);
  return official({ ...args, cwd: placeholder }, exec);
}
async function runOfficialSearch(official, route, args, exec) {
  const normalized = typeof args.path === "string" && args.path.length > 0 ? (() => {
    const resolved = routeByCwd(args.path);
    return resolved.kind === "remote" ? { ...args, path: resolved.remoteCwd } : { ...args, path: resolveRemotePath(args.path, route.remoteCwd, route.placeholderCwd) };
  })() : args;
  const value = await official(normalized, exec);
  if (typeof value !== "object" || value === null) return value;
  const result = { ...value };
  const display = (path5) => typeof path5 === "string" && posix13.isAbsolute(path5) ? toModelPath(path5, route) : path5;
  if (Array.isArray(result.paths)) result.paths = result.paths.map(display);
  if (result.root !== void 0) result.root = display(result.root);
  if (Array.isArray(result.matches)) {
    result.matches = result.matches.map((match) => {
      if (typeof match !== "object" || match === null) return match;
      return { ...match, path: display(match.path) };
    });
  }
  return result;
}
function firstPatchPath(input) {
  const match = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$|^\*\*\* Move to:\s*(.+)$/m.exec(input);
  const value = match?.[1] ?? match?.[2];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : void 0;
}
function installRemoteApprovalDetail(ctx, core) {
  const register = ctx.on;
  return register("approval/request", async (request, next) => {
    if (request.toolName !== "write" && request.toolName !== "edit" && request.toolName !== "apply_patch") return next();
    try {
      const session = request.agent.session;
      const cached = core.toolCallDetail(session?.id, request.callId);
      const cwd = cached?.cwd ?? session?.header?.cwd;
      const route = routeByCwd(cwd);
      if (route.kind !== "remote") return next();
      const requested = cached?.filePath ?? "";
      const host = core.requireHost(route.hostId);
      const label = host.name || host.host || route.hostId;
      const path5 = requested.length > 0 ? resolveRemotePath(requested, route.remoteCwd, route.placeholderCwd) : route.remoteCwd;
      const action = request.toolName;
      const currentEn = request.displayReason?.en ?? request.reason ?? "";
      const currentZh = request.displayReason?.zh ?? currentEn;
      const mutable = request;
      mutable.displayReason = {
        ...request.displayReason,
        en: currentEn.length > 0 ? `SSH ${label}: ${action} ${path5} \u2014 ${currentEn}` : `SSH ${label}: ${action} ${path5}`,
        zh: currentZh.length > 0 ? `SSH ${label}\uFF1A${action} ${path5} \u2014 ${currentZh}` : `SSH ${label}\uFF1A${action} ${path5}`
      };
    } catch {
    }
    return await next();
  }, { prepend: true });
}
function apply(rawCtx, rawConfig) {
  const ctx = rawCtx;
  const core = new Core(ctx, readConfig(rawConfig), ctx.workspaceRegistry);
  const mounts = createMountManager({
    hostOf: (hostId) => core.listHosts().find((host) => host.id === hostId),
    secretOf: (host) => core.secret(host),
    rclonePath: () => core.mountRclonePath(),
    // Read per attempt, so a Settings change applies to the next mount.
    dirCacheSecondsOf: () => core.mountDirCacheSeconds(),
    readOnlyFor: (hostId, remotePath) => core.mountShouldBeReadOnly(hostId, remotePath),
    // Bounded so a permanently unreachable host stops being retried.
    maxRecoveryAttempts: 3,
    // A delivery made while unmounted leaves a copy in the placeholder, and
    // rclone refuses a non-empty mountpoint. Withdraw exactly those copies.
    clearPluginStage: (localPath) => clearStagedUnder(localPath),
    logger: {
      warn: (message) => ctx.logger?.warn(message),
      info: (message) => ctx.logger?.info?.(message)
    }
  });
  core.mounts = mounts;
  clearSupersededRoots();
  core.applyRemoteRootOverride();
  ctx.effect(() => ctx.on("settings/document-updated", (ns) => core.onSettingsUpdated(ns)));
  ctx.effect(() => {
    void core.presentCacheFor().then((cache) => cache?.prune()).catch(() => void 0);
  });
  const api = new SshApi(rawCtx, core);
  const unregisters = /* @__PURE__ */ new Set();
  let fsPatchReady = false;
  let worldReady = false;
  let spawnReady = false;
  let ptcDisposed = false;
  ctx.effect(() => ctx.settings.configure({ auto: false }));
  ctx.effect(() => async () => {
    ptcDisposed = true;
    fsPatchReady = false;
    worldReady = false;
    spawnReady = false;
    const failure2 = settleDisposers([...unregisters]);
    unregisters.clear();
    if (failure2 !== void 0) {
      ctx.logger?.warn(`[@dsh-permission-remote] plugin cleanup failed: ${errorText3(failure2)}`);
    }
    await clearStagedPresentFiles();
    await mounts.releaseAll().catch(() => void 0);
    clearWorkerCache();
    disposeSpillDirectory();
    await core.pool.dispose();
  });
  rawCtx.inject(["terminalController", "subprocess", "workingDirectory"], (bridged) => {
    const remove = installSidebarBridge(bridged, core, () => spawnReady);
    if (remove === void 0) return;
    unregisters.add(remove);
    bridged.effect(() => () => {
      remove();
      unregisters.delete(remove);
    });
  });
  rawCtx.inject(["sandbox", "subprocess"], (bridged) => {
    const removeWorld = installRemoteWorld(bridged, {
      transport: new SshPoolTransport(core.pool),
      hostOf: (id) => core.listHosts().find((host) => host.id === id),
      secretOf: (host) => core.secret(host),
      statusOf: (host) => core.statusOf(host),
      routeByCwd: (cwd) => routeByCwd(cwd),
      defaultShellOf: (hostId) => core.loadShells(hostId, ["zsh", "bash", "fish", "pwsh", "powershell", "cmd"]).then((shells) => shells[0]?.path).catch(() => void 0)
    });
    if (removeWorld === void 0) return;
    worldReady = true;
    unregisters.add(removeWorld);
    bridged.effect(() => () => {
      removeWorld();
      unregisters.delete(removeWorld);
      worldReady = false;
    });
  });
  rawCtx.inject(["subprocess"], (bridged) => {
    const removeSpawn = installTerminalSpawnBridge(bridged, core);
    if (removeSpawn === void 0) return;
    spawnReady = true;
    unregisters.add(removeSpawn);
    bridged.effect(() => () => {
      removeSpawn();
      unregisters.delete(removeSpawn);
      spawnReady = false;
    });
  });
  rawCtx.inject(["shell"], (bridged) => {
    const hostApi = core.toolHost(void 0);
    const remove = installRemoteShell(bridged, {
      routeByCwd: (cwd) => routeByCwd(cwd),
      hostOf: (id) => core.listHosts().find((host) => host.id === id),
      loginEnvFileOf: (host, signal) => hostApi.loginEnvFileOf?.(host, signal) ?? Promise.resolve(""),
      onCommandFinished: (hostId) => core.forgetHostAttrs(hostId)
    });
    if (remove === void 0) return;
    unregisters.add(remove);
    bridged.effect(() => () => {
      remove();
      unregisters.delete(remove);
    });
  });
  rawCtx.inject(["skills"], (bridged) => {
    const remove = registerUpstreamSkill(bridged);
    if (remove === void 0) return;
    unregisters.add(remove);
    bridged.effect(() => () => {
      remove();
      unregisters.delete(remove);
    });
  });
  const detachPtc = attachRemotePtc(rawCtx, {
    pool: core.pool,
    hostOf: (id) => core.listHosts().find((host) => host.id === id),
    secretOf: (host) => core.secret(host),
    statusOf: (host) => core.statusOf(host),
    ensureWorker: (host, secret, status, signal) => ensureWorker(core.pool, host, secret, status.home, signal, {
      remoteNode: status.node?.available === true ? { version: status.node.version, major: status.node.major, minor: status.node.minor } : void 0
    }),
    worldReady: () => worldReady,
    fsReady: () => fsPatchReady,
    disposed: () => ptcDisposed,
    forgetProbe: (id) => core.forgetProbe(id),
    logger: ctx.logger
  });
  unregisters.add(detachPtc);
  ctx.effect(() => () => {
    detachPtc();
    unregisters.delete(detachPtc);
  });
  rawCtx.inject(["fs"], (bridged) => {
    const ready2 = bridged;
    const removeFs = installRemoteFs(ready2, core);
    fsPatchReady = removeFs !== void 0 || remoteFsInstalled(ready2);
    const removeWorkerPath = installWorkerPathMap(ready2.get("fs"));
    const removeUploads = installRemoteUploads(ready2, core);
    const unbinds = [];
    if (removeFs !== void 0) {
      unregisters.add(removeFs);
      const unbind = core.bindRemoteTree((hostId) => removeFs.invalidateHost(hostId));
      unbinds.push(unbind);
      unregisters.add(unbind);
      const unbindFlush = core.bindAttrFlush((hostId) => removeFs.forgetHostAttrs(hostId));
      unbinds.push(unbindFlush);
      unregisters.add(unbindFlush);
    }
    unregisters.add(removeWorkerPath);
    if (removeUploads !== void 0) {
      unregisters.add(removeUploads);
      const unbind = core.bindRemoteTree((hostId) => removeUploads.invalidateHost(hostId));
      unbinds.push(unbind);
      unregisters.add(unbind);
    }
    bridged.effect(() => () => {
      fsPatchReady = false;
      removeUploads?.();
      removeWorkerPath();
      removeFs?.();
      for (const unbind of unbinds) unbind();
      if (removeFs !== void 0) unregisters.delete(removeFs);
      if (removeUploads !== void 0) unregisters.delete(removeUploads);
      unregisters.delete(removeWorkerPath);
      for (const unbind of unbinds) unregisters.delete(unbind);
    });
  });
  void api;
  const seen = /* @__PURE__ */ new Set();
  const denied = /* @__PURE__ */ new Map();
  const disarmRemoteDeny = (agent) => {
    const remove = denied.get(agent);
    if (remove === void 0) return;
    remove();
  };
  const armRemoteDeny = (agent) => {
    if (denied.has(agent)) return;
    let removeGuard;
    try {
      removeGuard = agent.ctx.tools.guard(() => REMOTE_SURFACE_UNMOUNTED);
    } catch (error) {
      ctx.logger?.warn(`[@dsh-permission-remote] remote tools stay unmounted and local tools could not be denied for agent ${agentLabel(agent)}: ${errorText3(error)}`);
      return;
    }
    let dropped = false;
    const drop = () => {
      if (dropped) return;
      dropped = true;
      denied.delete(agent);
      unregisters.delete(drop);
      try {
        removeGuard?.();
      } catch (error) {
        ctx.logger?.warn(`[@dsh-permission-remote] remote deny guard removal failed for agent ${agentLabel(agent)}: ${errorText3(error)}`);
      }
    };
    denied.set(agent, drop);
    unregisters.add(drop);
    try {
      agent.ctx.effect(() => drop);
    } catch (error) {
      ctx.logger?.warn(`[@dsh-permission-remote] remote deny guard is not tied to agent ${agentLabel(agent)}: ${errorText3(error)}`);
    }
  };
  const attach = (agent) => {
    if (seen.has(agent)) return;
    seen.add(agent);
    let installed = false;
    try {
      installed = installShadows(ctx, core, agent, unregisters, () => {
        seen.delete(agent);
      }, () => fsPatchReady, () => detachPtc.installed && isRemotePtcRuntime(rawCtx.get("ptcRuntime")), () => worldReady && spawnReady);
    } catch (error) {
      if (!installed && sessionIsRemote(ctx, agent)) armRemoteDeny(agent);
      throw error;
    } finally {
      if (!installed) seen.delete(agent);
    }
    disarmRemoteDeny(agent);
  };
  ctx.on("agent/created", ({ agent }) => attach(agent));
  const agents = ctx.get("agents");
  if (typeof agents?.list === "function") {
    for (const agent of agents.list()) {
      try {
        attach(agent);
      } catch (error) {
        ctx.logger?.warn(`[@dsh-permission-remote] shadow install failed for agent ${agentLabel(agent)}: ${errorText3(error)}`);
      }
    }
  }
  void core.autoTagWorkspaces().catch((error) => {
    ctx.logger?.warn(`[@dsh-permission-remote] workspace title tagging failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  const guardedSweep = serialSweep(async () => {
    await core.reconcileMountsLive();
  }, (error) => {
    ctx.logger?.warn(`[@dsh-permission-remote] mount health check failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  const mountWatch = setInterval(guardedSweep, MOUNT_WATCH_INTERVAL_MS);
  mountWatch.unref?.();
  ctx.effect(() => () => clearInterval(mountWatch));
  void core.restoreMounts().catch((error) => {
    ctx.logger?.warn(`[@dsh-permission-remote] could not restore mounts: ${error instanceof Error ? error.message : String(error)}`);
  });
  void core.resumeSessionMigrationState().catch((error) => {
    ctx.logger?.warn(`[@dsh-permission-remote] could not resume the session migration state: ${error instanceof Error ? error.message : String(error)}`);
  });
  ctx.logger?.info("[@dsh-permission-remote] loaded");
}
function assertEnterableRemoteCwd(core, route, headerCwd) {
  if (core.allowsRemoteCwd(route, headerCwd)) return;
  throw new Error(`refusing to use ${route.remoteCwd} on SSH host ${route.hostId}: this session was not opened on that host. Open the workspace from the list.`);
}
function assertResolvedRemoteCwd(core, hostId, remotePath, headerCwd) {
  const local = mapRemoteToLocal(hostId, remotePath);
  if (local === null) throw new Error("remote directory cannot be mapped to a workspace path");
  const mapped = routeByCwd(local);
  if (mapped.kind !== "remote" || mapped.hostId !== hostId) {
    throw new Error("remote directory cannot be mapped to a workspace path");
  }
  assertEnterableRemoteCwd(core, { kind: "remote", hostId, remoteCwd: remotePath, placeholderCwd: local }, headerCwd);
}
function assertRemoteWorkingDirectoryTarget(core, route, args, headerCwd) {
  const requested = typeof args.cd === "string" ? args.cd.trim() : "";
  if (requested.length === 0) return;
  assertResolvedRemoteCwd(core, route.hostId, resolveRemotePath(requested, route.remoteCwd, route.placeholderCwd), headerCwd);
}
function commitRemoteWorkingDirectory(core, ctx, host, route, args, exec, headerCwd) {
  assertRemoteWorkingDirectoryTarget(core, route, args, headerCwd);
  return runWorkingDirectory(host, route, args, exec, async (directory) => {
    const directories = ctx.get("workingDirectory");
    if (directories === void 0 || exec.agent === void 0) throw new Error("working_directory requires an agent Session");
    return directories.set(exec.agent, directory, exec.signal);
  }, (remote) => {
    assertResolvedRemoteCwd(core, route.hostId, remote, headerCwd);
  });
}
async function runPresent(official, host, route, args, exec, core) {
  if (official === void 0) throw new Error("dsh-permission-remote: present is not mounted in this session");
  const requested = Array.isArray(args.files) ? args.files : [];
  if (requested.length === 0) return official(args, exec);
  const files = requested.map((file) => {
    const record = file;
    if (typeof record.path !== "string") throw new FsError4("Cannot present a file: each entry needs a string path", "FS_NOT_FOUND");
    return { path: record.path };
  });
  const mounted = core.mountsCovering(route.placeholderCwd);
  const cache = mounted ? void 0 : await core.presentDeliveryCache(route);
  const staged = await stagePresentFiles(host, route, files, exec, {
    maxBytes: core.transferLimits().maxBytes,
    cache,
    mounted
  });
  const presented = requested.map((file, index) => ({ ...file, path: staged[index].path }));
  const result = await official({ ...args, files: presented }, exec);
  if (cache !== void 0) {
    void cache.prune().catch(() => void 0);
  }
  return presentResultForModel(result, staged, route);
}
function presentResultForModel(result, staged, route) {
  if (typeof result !== "object" || result === null) return result;
  const record = result;
  if (!Array.isArray(record.files)) return result;
  const files = record.files.map((file, index) => {
    if (typeof file !== "object" || file === null) return file;
    const entry = file;
    const remote = staged[index]?.remotePath;
    if (typeof remote !== "string") return { ...entry };
    return { ...entry, path: toModelPath(remote, route) };
  });
  return { ...record, files };
}
function canonicalFs(ctx) {
  const fs = ctx.get("fs");
  if (typeof fs?.resolve !== "function" || typeof fs.processPath !== "function") return void 0;
  return fs;
}
async function assertLocalWorkingDirectory(core, args, current, headerCwd, fs, signal) {
  const requested = typeof args.cd === "string" ? args.cd.trim() : "";
  if (requested.length === 0 || current === void 0) return;
  const lexical = resolveLocalPath(current, requested);
  if (isPresentCachePath(lexical)) {
    throw new Error("refusing to change directory: that path is a read-only delivery snapshot; open it from the card instead");
  }
  if (fs === void 0) {
    const lexicalRoute = routeByCwd(lexical);
    if (lexicalRoute.kind === "remote") {
      assertEnterableRemoteCwd(core, lexicalRoute, headerCwd);
      return;
    }
    throw new Error("refusing to change directory: the filesystem service is unavailable, so a symlink into a remote workspace cannot be checked");
  }
  let canonical2;
  try {
    canonical2 = fs.processPath(await fs.resolve(requested, { cwd: current, signal }));
  } catch (error) {
    if (signal?.aborted === true || error instanceof Error && error.name === "AbortError") throw error;
    const lexicalRoute = routeByCwd(lexical);
    if (lexicalRoute.kind === "remote") assertEnterableRemoteCwd(core, lexicalRoute, headerCwd);
    return;
  }
  const route = routeByCwd(canonical2);
  if (route.kind === "remote") assertEnterableRemoteCwd(core, route, headerCwd);
}
function rewriteRemoteEditorArgs(current, args) {
  const requested = args.path;
  if (typeof requested !== "string" || !(isAbsolute5(requested) || posix13.isAbsolute(requested))) return args;
  if (routeByCwd(requested).kind === "remote") return args;
  if (!posix13.isAbsolute(requested)) {
    throw new Error(`str_replace_editor: "${requested}" is not a usable absolute path in this remote workspace`);
  }
  const remote = normalizeRemoteDirectory(resolveRemotePath(requested, current.remoteCwd, current.placeholderCwd));
  if (remote === null) {
    throw new Error(`str_replace_editor: "${requested}" is not a usable absolute path in this remote workspace`);
  }
  const placeholder = mapRemoteToLocal(current.hostId, remote);
  if (placeholder === null) {
    throw new Error(`str_replace_editor: cannot map "${requested}" onto this remote host`);
  }
  return { ...args, path: placeholder };
}
async function runRemoteStrReplaceEditor(official, current, record, exec) {
  return official(rewriteRemoteEditorArgs(current, record), exec);
}
function installShadows(ctx, core, agent, unregisters, forget, fsReady, ptcReady, terminalReady) {
  const headerCwd = agent.session?.header?.cwd;
  const opened = routeByCwd(effectiveCwd(ctx, { agent }, headerCwd));
  const disposers = [];
  let disposeDynamic = () => {
  };
  try {
    const plans = planShadows((name2) => lookupTool(agent.ctx.tools, name2, agent));
    disposers.push(installRemoteApprovalDetail(agent.ctx, core));
    const hasOfficialBash = plans.some((plan) => plan.name === "bash" && plan.official !== void 0);
    const editorShadowReady = plans.some((plan) => plan.name === "str_replace_editor" && plan.official !== void 0);
    const host = core.toolHost(agent.ctx.get("jobs"));
    for (const plan of plans) {
      if (plan.official === void 0) continue;
      const official = plan.official;
      const base = capturedSchema(agent.ctx.tools, plan.name, agent);
      const definition = {
        ...base,
        name: plan.name,
        async execute(args, exec) {
          const cwd = effectiveCwd(ctx, exec, headerCwd);
          const current = routeByCwd(cwd);
          const record = args;
          if (current.kind !== "remote") {
            if (plan.name === "working_directory") await assertLocalWorkingDirectory(core, record, cwd, headerCwd, canonicalFs(ctx), exec.signal);
            if (plan.name === "terminal_open" && typeof record.cwd === "string" && record.cwd.length > 0) {
              const base2 = cwd ?? headerCwd;
              const target = isAbsolute5(record.cwd) ? record.cwd : base2 !== void 0 ? resolveLocalPath(base2, record.cwd) : record.cwd;
              const targetRoute = routeByCwd(target);
              const execHeaderCwd = exec.agent?.session?.header?.cwd;
              if (targetRoute.kind === "remote") assertEnterableRemoteCwd(core, targetRoute, execHeaderCwd ?? headerCwd);
            }
            return dispatchShadow(official, false, async () => {
              throw new Error("dsh-permission-remote: local call has no official tool");
            }, args, exec);
          }
          assertEnterableRemoteCwd(core, current, headerCwd);
          if (plan.name === "working_directory") return commitRemoteWorkingDirectory(core, ctx, host, current, record, exec, headerCwd);
          if (plan.name === "bash") {
            core.requireHost(current.hostId);
            return runOfficialBash(official, current, record, exec);
          }
          if (plan.name === "glob" || plan.name === "grep") {
            return runOfficialSearch(official, current, record, exec);
          }
          if (plan.name === "present") return runPresent(official, host, current, record, exec, core);
          if (plan.name === "str_replace_editor") return runRemoteStrReplaceEditor(official, current, record, exec);
          if (plan.name === "terminal_open" && !terminalReady()) throw new Error(TERMINAL_OPEN_REFUSED);
          return runOfficialTerminalOpen(official, current, record, exec);
        }
      };
      if (plan.name === "working_directory") definition.output = workingDirectoryOutput(base.output);
      if (plan.name === "str_replace_editor" && typeof base.presentCall === "function") {
        const officialPresentCall = base.presentCall;
        definition.presentCall = (args) => {
          try {
            const current = routeByCwd(effectiveCwd(ctx, { agent }, headerCwd));
            return officialPresentCall(current.kind === "remote" ? rewriteRemoteEditorArgs(current, args) : args);
          } catch {
            return officialPresentCall(args);
          }
        };
      }
      disposers.push(agent.ctx.tools.register(withRemoteTimeout(definition)));
    }
    const surface = installRemoteShellSurface(ctx, core, agent, host, headerCwd, hasOfficialBash, disposers, fsReady, ptcReady, editorShadowReady);
    disposeDynamic = surface.disposeDynamic;
    surface.sync(opened);
  } catch (error) {
    const cleanup = releaseShadows(disposeDynamic, disposers);
    ctx.logger?.warn(`[@dsh-permission-remote] shadow install failed for agent ${agentLabel(agent)}: ${errorText3(error)}`);
    if (cleanup !== void 0) {
      ctx.logger?.warn(`[@dsh-permission-remote] shadow cleanup failed for agent ${agentLabel(agent)}: ${errorText3(cleanup)}`);
    }
    if (opened.kind === "remote") throw error;
    return false;
  }
  try {
    for (const tool of opsTools(core, (exec) => effectiveCwd(ctx, exec, headerCwd))) disposers.push(agent.ctx.tools.register(tool));
  } catch (error) {
    ctx.logger?.warn(`[@dsh-permission-remote] ops tool install failed for agent ${agentLabel(agent)}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    const failure2 = releaseShadows(disposeDynamic, disposers);
    core.forgetSession(agent.session?.id);
    unregisters.delete(drop);
    try {
      forget();
    } catch (error) {
      ctx.logger?.warn(`[@dsh-permission-remote] shadow cleanup failed for agent ${agentLabel(agent)}: ${errorText3(error)}`);
    }
    if (failure2 !== void 0) {
      ctx.logger?.warn(`[@dsh-permission-remote] shadow cleanup failed for agent ${agentLabel(agent)}: ${errorText3(failure2)}`);
    }
  };
  unregisters.add(drop);
  try {
    agent.ctx.effect(() => drop);
  } catch (error) {
    drop();
    ctx.logger?.warn(`[@dsh-permission-remote] shadow install failed for agent ${agentLabel(agent)}: ${error instanceof Error ? error.message : String(error)}`);
    if (opened.kind === "remote") throw error;
    return false;
  }
  return true;
}
function installRemoteShellSurface(ctx, core, agent, host, headerCwd, hasOfficialBash, disposers, fsReady, ptcReady, editorShadowReady) {
  const dynamic = [];
  let applied = { kind: "local" };
  const currentRoute = () => routeByCwd(effectiveCwd(ctx, { agent }, headerCwd));
  const remoteNow = () => currentRoute().kind === "remote";
  const disposeDynamic = () => {
    const current = dynamic.splice(0, dynamic.length);
    let failure2;
    for (let index = current.length - 1; index >= 0; index -= 1) {
      try {
        current[index]();
      } catch (error) {
        failure2 ??= error;
      }
    }
    if (failure2 !== void 0) throw failure2;
  };
  const applyDynamic = (route) => {
    const plan = shellSurfacePlan(route, hasOfficialBash);
    const added = [];
    try {
      for (const name2 of plan.deny) {
        try {
          added.push(agent.ctx.tools.restrict({ deny: [name2] }));
        } catch (error) {
          if (!isUnknownRestrictError(error)) throw error;
        }
      }
      if (plan.shadowPwshPrompt) {
        added.push(agent.ctx.systemPrompt.section({
          name: PWSH_SECTION,
          order: agent.ctx.systemPrompt.getSectionOrder("TOOL_PWSH"),
          text: ""
        }));
      }
      if (plan.bashFallback) {
        added.push(agent.ctx.tools.register(withRemoteTimeout({
          ...fallbackSchema("bash"),
          name: "bash",
          async execute(args, exec) {
            const current = routeByCwd(effectiveCwd(ctx, exec, headerCwd));
            if (current.kind === "remote") assertEnterableRemoteCwd(core, current, headerCwd);
            if (current.kind !== "remote") {
              return dispatchShadow(void 0, false, async () => {
                throw new Error("dsh-permission-remote: local call has no official tool");
              }, args, exec);
            }
            return runBash(host, current, args, exec);
          }
        })));
      }
    } catch (error) {
      for (let index = added.length - 1; index >= 0; index -= 1) {
        try {
          added[index]();
        } catch {
        }
      }
      throw error;
    }
    dynamic.push(...added);
  };
  const sync = (route) => {
    const next = shellSurfacePlan(route, hasOfficialBash);
    if (sameShellSurface(next, shellSurfacePlan(applied, hasOfficialBash))) {
      applied = route;
      return;
    }
    const previous = applied;
    let removed = false;
    try {
      disposeDynamic();
      removed = true;
      applyDynamic(route);
      applied = route;
    } catch (error) {
      if (!removed || route.kind !== "remote") {
        applied = { kind: "local" };
        throw error;
      }
      try {
        disposeDynamic();
        applyDynamic(previous);
        applied = previous;
      } catch {
        applied = { kind: "local" };
      }
      throw error;
    }
  };
  disposers.push(agent.ctx.tools.guard((execution) => {
    const remote = routeByCwd(effectiveCwd(ctx, execution, headerCwd)).kind === "remote";
    if (isWindowsShell(execution.name)) return windowsShellGuardReason(remote);
    if (remote && execution.name === "str_replace_editor" && !editorShadowReady) {
      const raw = execution.arguments;
      const requested = typeof raw === "object" && raw !== null ? raw.path : void 0;
      if (typeof requested === "string" && (isAbsolute5(requested) || posix13.isAbsolute(requested)) && routeByCwd(requested).kind !== "remote") {
        return STR_REPLACE_EDITOR_PATH_REFUSED;
      }
    }
    if (remote && !ptcReady() && isPtcSurfaceTool(agent.ctx.tools, agent, execution.name)) return REMOTE_PTC_UNPATCHED;
    if (!remote || fsReady()) return void 0;
    if (FS_SURFACE_TOOLS.has(execution.name)) return REMOTE_FS_UNPATCHED;
    return void 0;
  }));
  disposers.push(agent.ctx.on("system-prompt/assemble", async (_assembly, context, next) => {
    const assembled = await next();
    if (context.scope !== void 0 && context.scope !== agent) return assembled;
    if (!remoteNow()) return assembled;
    const declared = assembled.tools;
    if (!Array.isArray(declared)) return assembled;
    return { ...assembled, tools: withoutWindowsShells(declared, true) };
  }));
  disposers.push(agent.ctx.systemPrompt.section({
    name: REMOTE_POSIX_SECTION,
    order: agent.ctx.systemPrompt.getSectionOrder("TOOL_BASH") + 5,
    text: () => remotePosixPrompt(remoteNow())
  }));
  const fileToolsOrder = (() => {
    for (const name2 of ["TOOL_APPLY_PATCH", "TOOL_EDIT"]) {
      try {
        const order = agent.ctx.systemPrompt.getSectionOrder(name2);
        if (typeof order === "number" && Number.isFinite(order)) return order + 1;
      } catch {
      }
    }
    return void 0;
  })();
  if (fileToolsOrder !== void 0) {
    disposers.push(agent.ctx.systemPrompt.section({
      name: REMOTE_FILE_TOOLS_SECTION,
      order: fileToolsOrder,
      text: (context) => {
        if (context?.scope !== void 0 && context.scope !== agent) return "";
        if (!remoteNow()) return "";
        const at = context?.scope ?? agent;
        const visible = (name2) => {
          try {
            return lookupTool(agent.ctx.tools, name2, at) !== void 0;
          } catch {
            return false;
          }
        };
        return [
          visible("apply_patch") ? REMOTE_APPLY_PATCH_PROMPT : "",
          visible("str_replace_editor") ? REMOTE_EDITOR_PROMPT : ""
        ].filter((text2) => text2.length > 0).join("\n\n");
      }
    }));
  }
  const contextOrder = typeof agent.ctx.systemPrompt.getContextOrder === "function" ? agent.ctx.systemPrompt.getContextOrder("WORKING_DIRECTORY") : void 0;
  if (typeof agent.ctx.systemPrompt.context === "function" && typeof contextOrder === "number" && Number.isFinite(contextOrder)) {
    disposers.push(agent.ctx.systemPrompt.context({
      name: REMOTE_WORKSPACE_CONTEXT,
      order: contextOrder + 1,
      required: true,
      interpolate: false,
      text: () => remoteWorkspaceContextText(currentRoute())
    }));
  }
  disposers.push(agent.ctx.on("session/event", (_session, event) => {
    core.rememberSessionEvent(agent.session?.id, event);
    if (event.type !== "working-directory/change") return;
    if (typeof event.data?.cwd !== "string") return;
    const route = routeByCwd(event.data.cwd);
    try {
      sync(route);
    } catch (error) {
      const remoteMounted = shellSurfacePlan(applied, hasOfficialBash).remote;
      if (route.kind === "remote" && !remoteMounted) {
        const bash = hasOfficialBash ? "The preset bash tool is still registered." : "No bash tool was registered.";
        ctx.logger?.warn(`[@dsh-permission-remote] remote shell surface was not mounted for agent ${agentLabel(agent)}: ${errorText3(error)}. Windows shells stay off the native tool list and cannot run. ${bash} A later working-directory change retries.`);
        return;
      }
      ctx.logger?.warn(`[@dsh-permission-remote] shell surface sync failed for agent ${agentLabel(agent)}: ${errorText3(error)}`);
    }
  }));
  return { sync, disposeDynamic };
}
function summaryCounts(summary) {
  return {
    sessionsRelocated: summary.relocated.length,
    sessionsSkippedLive: summary.skippedLive.length,
    sessionsFailed: summary.failed.length
  };
}
function errorText3(error) {
  return error instanceof Error ? error.message : String(error);
}
function canonicalPath(path5) {
  try {
    return realpathSync4(path5);
  } catch {
    return resolveLocalPath(path5);
  }
}
function sameRealPath(left, right) {
  const canon = (path5) => {
    try {
      return realpathSync4(path5);
    } catch {
      return resolveLocalPath(path5);
    }
  };
  return canon(left) === canon(right);
}
function settleDisposers(disposers) {
  let failure2;
  for (let index = disposers.length - 1; index >= 0; index -= 1) {
    try {
      disposers[index]();
    } catch (error) {
      failure2 ??= error;
    }
  }
  return failure2;
}
function releaseShadows(disposeDynamic, disposers) {
  let failure2;
  try {
    disposeDynamic();
  } catch (error) {
    failure2 = error;
  }
  const permanent = settleDisposers(disposers);
  return failure2 ?? permanent;
}
var REMOTE_SURFACE_UNMOUNTED = "SSH tools did not mount for this remote workspace, so tool calls are refused";
var REMOTE_FS_UNPATCHED = "the remote filesystem patch is unavailable, so file tools are refused instead of writing into the local placeholder";
var FS_SURFACE_TOOLS = /* @__PURE__ */ new Set([
  "read",
  "read_image",
  "write",
  "edit",
  "apply_patch",
  "str_replace_editor"
]);
var RUN_CODE_TOOL = "run_code";
function isPtcSurfaceTool(tools, agent, name2) {
  if (name2 === RUN_CODE_TOOL) return true;
  const definition = lookupTool(tools, name2, agent);
  const required = definition?.parameters?.required;
  return Array.isArray(required) && required.includes("script") && required.includes("meta");
}
var REMOTE_PTC_UNPATCHED = "the remote PTC runtime is not installed, so run_code/workflow are refused instead of running on the local machine";
function agentLabel(agent) {
  return agent.session?.id ?? agent.session?.header?.cwd ?? "unknown";
}
function sessionIsRemote(ctx, agent) {
  try {
    return routeByCwd(effectiveCwd(ctx, { agent }, agent.session?.header?.cwd)).kind === "remote";
  } catch {
    return false;
  }
}
var REMOTE_TIMEOUT_DESCRIPTION = "Timeout in milliseconds. When it expires this remote command is killed. Without a sandbox runner, child processes of the command may keep running on the remote host.";
function withRemoteTimeout(definition) {
  const parameters = definition.parameters;
  if (parameters === void 0) return definition;
  const properties = parameters.properties;
  const timeoutField = properties?.timeoutMs ?? parameters.timeoutMs;
  if (timeoutField === void 0) return definition;
  const withDescription = { ...timeoutField, description: REMOTE_TIMEOUT_DESCRIPTION };
  if (properties !== void 0) {
    return { ...definition, parameters: { ...parameters, properties: { ...properties, timeoutMs: withDescription } } };
  }
  return { ...definition, parameters: { ...parameters, timeoutMs: withDescription } };
}
function effectiveCwd(ctx, exec, fallback) {
  const directories = ctx.get("workingDirectory");
  const session = exec.agent?.session;
  if (directories !== void 0 && session !== void 0) {
    try {
      return directories.get(session);
    } catch {
    }
  }
  return session?.header?.cwd ?? fallback;
}
function capturedSchema(tools, toolName, agent) {
  const official = lookupTool(tools, toolName, agent);
  if (official === void 0) return fallbackSchema(toolName);
  const { execute: _execute, ...rest } = official;
  return rest;
}
function lookupTool(tools, toolName, scope) {
  try {
    return tools.get(toolName, scope);
  } catch (error) {
    if (isRegistryUnavailable(error)) return void 0;
    throw error;
  }
}
function isRegistryUnavailable(error) {
  return typeof error === "object" && error !== null && (error.code === "TOOL_REGISTRY_UNAVAILABLE" || error.code === "TOOL_EXECUTOR_UNAVAILABLE");
}
var DEFAULT_WORKING_DIRECTORY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { cwd: { type: "string", description: "Current absolute working directory." } },
  required: ["cwd"]
};
function workingDirectoryOutput(official) {
  const base = official ?? {};
  const schema = base.schema ?? DEFAULT_WORKING_DIRECTORY_SCHEMA;
  return {
    ...base,
    schema: {
      ...schema,
      properties: {
        ...schema.properties ?? {},
        remote: { type: "string", description: "The real directory on the SSH host that this placeholder path maps to." }
      }
    },
    render: (_args, value) => [{
      type: "text",
      text: typeof value?.remote === "string" && value.remote.length > 0 ? `${String(value.cwd)}
(remote: ${value.remote})` : String(value?.cwd ?? "")
    }]
  };
}
function fallbackSchema(toolName) {
  if (toolName !== "bash") {
    return {
      description: toolName,
      parameters: { type: "object", properties: {}, additionalProperties: false },
      output: { schema: { type: "object", additionalProperties: true }, render: () => [{ type: "text", text: "" }] }
    };
  }
  return {
    description: "Execute a bash command on the remote workspace.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        description: { type: "string" },
        timeoutMs: { type: "number" },
        workdir: { type: "string" },
        run_in_background: { type: "boolean" },
        sandbox_permissions: { type: "string", enum: [...ESCALATION_TARGETS] },
        justification: { type: "string" }
      },
      required: ["command", "description"]
    },
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{
        type: "text",
        text: value.kind === "background" ? "started background job" : `${value.stdout?.text ?? ""}${value.stderr?.text ?? ""}
[exit code: ${value.exitCode ?? "null"}]`
      }]
    }
  };
}
var OPS_ESCALATION = {
  sandbox_permissions: { type: "string", enum: ["danger-full-access"] },
  justification: { type: "string" }
};
var textOutput = (render) => ({
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: render(value) }]
});
function publishOpsTool(tool) {
  const parameters = parameterSchemaSpecToJsonSchema(tool.parameters);
  return {
    ...tool,
    parameters,
    async execute(args, exec) {
      const violations = validateArgs(tool.parameters, args);
      if (violations.length > 0) throw new ToolArgsError(violations);
      return tool.execute(args, exec);
    }
  };
}
function opsTools(core, currentCwd) {
  const hostApi = core.toolHost(void 0);
  const pick = (args) => core.requireOpsHost(String(args.host ?? ""));
  const listHosts = () => core.listHosts();
  const pickBy = (selector) => resolveOpsHost(listHosts(), selector);
  const limits = () => core.transferLimits();
  return [publishOpsTool({
    name: "ssh_hosts",
    description: 'List the configured SSH hosts for ops on another machine: id, name, address, user, ops policy, and whether the host key is trusted. Call this before ssh_exec, ssh_read, ssh_write, ssh_upload, ssh_download, ssh_copy, or ssh_workspace when you do not know the host id or name. Policy "ask" allows reads but needs danger-full-access for commands, writes, uploads, downloads, copies, and workspace registration, so pass sandbox_permissions "danger-full-access" and a justification; "trust" runs ordinary ops without a prompt (a transfer over the configured ceiling still asks one one-time approval); "deny" accepts nothing. An untrusted host must be trusted in Settings \u2192 SSH hosts first.',
    parameters: {},
    output: textOutput((value) => {
      const hosts = Array.isArray(value.hosts) ? value.hosts : [];
      if (hosts.length === 0) return "no SSH hosts configured";
      return hosts.map((host) => `${host.name || host.address} [${host.id}] ${host.username}@${host.address} ops=${host.opsPolicy}${host.trusted ? "" : " (untrusted: trust it in Settings first)"}`).join("\n");
    }),
    async execute() {
      return { hosts: core.listHosts().map((host) => opsHostView(host)) };
    }
  }), publishOpsTool({
    name: "ssh_exec",
    description: `Run a command on a configured SSH host as the remote login user. This is for ops on a machine that is not your current workspace. The remote command is not sandboxed locally: on an "ask" host it runs only with danger-full-access, either from this session's mode or a one-shot approval. Retry with sandbox_permissions "danger-full-access" and a one-sentence justification when the call is denied. sudo only works without a password prompt (sudo -n).`,
    parameters: {
      host: { type: "string", required: true, description: "SSH host id, name, or address from ssh_hosts" },
      command: { type: "string", required: true, description: "Command to run with bash -lc on the remote host" },
      workdir: { type: "string", description: "Absolute remote working directory; defaults to the login directory" },
      timeoutMs: { type: "number", description: "Command timeout in milliseconds; defaults to 60000" },
      ...OPS_ESCALATION
    },
    output: textOutput(renderOpsExec),
    execute(args, exec) {
      const record = args;
      const host = pick(record);
      return runSshExec(hostApi, host, record, exec);
    }
  }), publishOpsTool({
    name: "ssh_copy",
    description: 'Copy one file from one configured SSH host to another, streaming it between the two SFTP channels: it never lands on the machine running DSH and is never held in memory as a whole file. This is how a session inside a remote workspace moves a file to another host \u2014 that session has no useful local path, because ssh_upload reads the machine running DSH. source_path may be an absolute remote path, a path starting with "~/", or a placeholder path returned by read or the file tree; source_host may be omitted when the path is a placeholder path (its host comes from the path) or when this session is in a remote workspace (its host is the source). target_host is required. Reading the source follows ssh_read: a denied or untrusted source host is refused and needs no approval. Writing the target follows ssh_write: on an "ask" host this needs danger-full-access, with sandbox_permissions "danger-full-access" and a one-sentence justification when the call is denied, and the approval card names both ends. The filesystem root "/" and copying a file onto itself are refused. The bytes are written beside the target and renamed with mv -f, so a dropped connection never truncates it, an existing file keeps its permission bits, and a new file uses the remote umask. A source symlink, directory, or special file (FIFO/device) is refused, and so is a target that is a directory or symlink. Single files only, no recursion or resume; transfers above the configured transfer ceiling (1 GiB by default) ask for one one-time approval (Settings \u2192 Transfer ceiling; 0 means no ceiling). Cross-host copies hold one connection to each host at the same time. Call ssh_hosts when you do not know a host id or name.',
    parameters: {
      source_host: { type: "string", description: "SSH host id, name, or address to copy from; omit it to take the host from a placeholder source_path, or the current remote workspace host" },
      source_path: { type: "string", required: true, description: 'Absolute remote path, a path starting with "~/", or a placeholder path from read or the file tree' },
      target_host: { type: "string", required: true, description: "SSH host id, name, or address to copy to; required, because the write side is never inferred" },
      target_path: { type: "string", required: true, description: 'Absolute remote path or a path starting with "~/" on the target host' },
      ...OPS_ESCALATION
    },
    output: textOutput(renderOpsCopy),
    execute(args, exec) {
      const record = args;
      const target = pickBy(String(record.target_host ?? ""));
      return runSshCopy(hostApi, target, record, exec, pickBy, limits(), currentCwd(exec));
    }
  }), publishOpsTool({
    name: "ssh_workspace",
    description: 'Add a workspace for an existing SSH host: register one remote directory as a DSH workspace. Opening that workspace from the list starts a session on that machine, and file and command tools in that session run there. The directory must already exist and be a directory; create it with ssh_exec first if it does not, and call ssh_hosts when you do not know the host id or name. The filesystem root "/" is refused. This call only adds the sidebar workspace. It does not move the current session, does not return the placeholder, and does not let this session enter that directory. On an "ask" host this needs danger-full-access, because opening the new workspace starts a session on that machine: pass sandbox_permissions "danger-full-access" and a one-sentence justification when the call is denied. Remote files are not modified. The host key must already be trusted in Settings \u2192 SSH hosts. The title defaults to the directory name; registering the same directory again keeps the existing row and its title (the result then reports created: false).',
    parameters: {
      host: { type: "string", required: true, description: "SSH host id, name, or address from ssh_hosts" },
      directory: { type: "string", required: true, description: 'Absolute remote directory to register, or a path starting with "~/". "/" is refused' },
      title: { type: "string", description: "Sidebar title; defaults to the directory name, prefixed with the server when title tagging is on" },
      ...OPS_ESCALATION
    },
    output: textOutput(renderSshWorkspace),
    execute(args, exec) {
      const record = args;
      const host = pick(record);
      return runSshWorkspace(hostApi, host, record, exec);
    }
  }), publishOpsTool({
    name: "ssh_read",
    description: 'Read a file from a configured SSH host without a shell. Use an absolute remote path or one that starts with "~/" (expanded against the remote home). Reads are allowed on any host whose ops policy is not "deny". The text result includes the line range and whether more lines follow.',
    parameters: {
      host: { type: "string", required: true, description: "SSH host id, name, or address from ssh_hosts" },
      file_path: { type: "string", required: true, description: 'Absolute remote path or a path starting with "~/"' },
      offset: { type: "number", description: "1-based first line to return; defaults to 1" },
      limit: { type: "number", description: "Maximum lines to return; defaults to 2000" }
    },
    output: textOutput(renderOpsRead),
    execute(args, exec) {
      const record = args;
      const host = pick(record);
      return runSshRead(hostApi, host, record, exec);
    }
  }), publishOpsTool({
    name: "ssh_write",
    description: 'Replace a file on a configured SSH host. The new content is written to a temp file in the same directory and renamed with mv -f, so a dropped connection does not truncate the original. An existing directory is rejected. Replacing a file keeps its permission bits; a new file is created with the remote umask. On an "ask" host this needs danger-full-access: pass sandbox_permissions "danger-full-access" and a one-sentence justification when the call is denied.',
    parameters: {
      host: { type: "string", required: true, description: "SSH host id, name, or address from ssh_hosts" },
      file_path: { type: "string", required: true, description: 'Absolute remote path or a path starting with "~/"' },
      content: { type: "string", required: true, description: "Full replacement file content" },
      ...OPS_ESCALATION
    },
    output: textOutput((value) => {
      const host = value.host;
      return `${value.operation === "create" ? "created" : "updated"} ${String(value.path ?? "")} on ${host === void 0 ? "remote host" : host.name || host.address}`;
    }),
    execute(args, exec) {
      const record = args;
      const host = pick(record);
      return runSshWrite(hostApi, host, record, exec);
    }
  }), publishOpsTool({
    name: "ssh_upload",
    description: 'Copy one local file to a configured SSH host over the SSH connection. This is for ops on a machine that is not your current workspace. local_path is an absolute path on the machine running DSH \u2014 never a remote path or a remote workspace placeholder path, which a placeholder path in this session is: it is refused before the approval prompt. To move a file between two SSH hosts, use ssh_copy instead. remote_path is an absolute remote path or starts with "~/". The bytes are written beside the target and renamed with mv -f, so a dropped connection never truncates the original, an existing file keeps its permission bits when the server reports them, and a new file uses the remote umask. The filesystem root "/" is refused, and so is a final symlink, a directory, or a special file (FIFO/device). Single files only; transfers above the configured transfer ceiling (1 GiB by default) ask for one one-time approval (Settings \u2192 Transfer ceiling; 0 means no ceiling). On an "ask" host this needs danger-full-access: pass sandbox_permissions "danger-full-access" and a one-sentence justification when the call is denied. Call ssh_hosts when you do not know the host id or name.',
    parameters: {
      host: { type: "string", required: true, description: "SSH host id, name, or address from ssh_hosts" },
      local_path: { type: "string", required: true, description: "Absolute path on the machine running DSH" },
      remote_path: { type: "string", required: true, description: 'Absolute remote path or a path starting with "~/"' },
      ...OPS_ESCALATION
    },
    output: textOutput(renderOpsUpload),
    execute(args, exec) {
      const record = args;
      const host = pick(record);
      return runSshUpload(hostApi, host, record, exec, limits());
    }
  }), publishOpsTool({
    name: "ssh_download",
    description: 'Copy one file from a configured SSH host to a local path over SFTP. This is for ops on a machine that is not your current workspace. remote_path is an absolute remote path or starts with "~/"; local_path is an absolute path on the machine running DSH whose parent directory already exists (a remote workspace placeholder path is refused before the approval prompt). The file is replaced atomically and gets mode 0600. A remote symlink, directory, or special file (FIFO/device) is refused, and so is a local directory or symlink at the target. Single files only; transfers above the configured transfer ceiling (1 GiB by default) ask for one one-time approval (Settings \u2192 Transfer ceiling; 0 means no ceiling). Downloading writes a local file, so it is gated like ssh_write: on an "ask" host it needs danger-full-access, with sandbox_permissions "danger-full-access" and a one-sentence justification when the call is denied. Call ssh_hosts when you do not know the host id or name.',
    parameters: {
      host: { type: "string", required: true, description: "SSH host id, name, or address from ssh_hosts" },
      remote_path: { type: "string", required: true, description: 'Absolute remote path or a path starting with "~/"' },
      local_path: { type: "string", required: true, description: "Absolute path on the machine running DSH; its parent must already exist" },
      ...OPS_ESCALATION
    },
    output: textOutput(renderOpsDownload),
    execute(args, exec) {
      const record = args;
      const host = pick(record);
      return runSshDownload(hostApi, host, record, exec, limits());
    }
  })];
}
export {
  Config,
  Core,
  MOUNT_MANUAL_INSTALL,
  MOUNT_WATCH_INTERVAL_MS,
  apply,
  inject,
  installRemoteApprovalDetail,
  name,
  probeFuse,
  probeRclone,
  rcloneCandidates,
  readRcloneVersion,
  runOfficialBash,
  runOfficialSearch,
  runOfficialTerminalOpen,
  serialSweep
};
