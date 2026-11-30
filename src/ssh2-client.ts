import type { Client as SshClient, ConnectConfig } from 'ssh2'
import ssh2 from 'ssh2'

/**
 * ssh2 stays a real registry dependency, imported statically so the host bundle
 * leaves it external (`scripts/build.mjs` sets `packages: 'external'`). A patched
 * or upgraded ssh2 in the profile is then picked up without rebuilding this
 * plugin.
 *
 * Its published package declares an `install` script, and a package manager that
 * gates build scripts (pnpm 12's `strictDepBuilds`, npm's `allowScripts`) refuses
 * the install until the operator approves it.
 *
 * That script is `node install.js`, which tries to compile an OPTIONAL native
 * crypto binding and exits 0 even when the compile fails — a machine without a
 * C++ toolchain still connects, on the pure-JavaScript and WASM paths. It is
 * therefore safe to approve, exactly like `oracledb`'s banner-only script, and
 * `tests/no-build-scripts.spec.ts` pins that promise by running the script.
 *
 * The approval is a one-time step in the plugin install UI ("Allow these scripts
 * and retry"); it persists in the profile's `pnpm-workspace.yaml`, so later
 * upgrades do not ask again. Do not vendor a copy of ssh2 to dodge that step:
 * the install script is what the operator is being asked about, and a vendored
 * copy silently freezes a security-sensitive crypto library forever.
 */

export type { ConnectConfig }
export type Client = SshClient
export const Client: typeof ssh2.Client = ssh2.Client