/** Trusted initialiser: install a per-network-namespace firewall, then replace
 * this process after irrevocably dropping every capability and root identity. */
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
const int = (value, min, max) => {
  if (!/^\d+$/.test(value ?? "")) throw Error();
  const n = Number(value);
  if (n < min || n > max) throw Error();
  return n;
};
try {
  if (
    process.getuid() !== 0 ||
    process.version !== "v24.22.1" ||
    typeof process.execve !== "function"
  )
    throw Error();
  const uid = int(process.env.STUDYC_RUNTIME_UID, 1, 65534),
    gid = int(process.env.STUDYC_RUNTIME_GID, 1, 65534),
    port = int(process.env.STUDYC_INFERENCE_PORT, 1024, 65535);
  const gateway = (await lookup("host.docker.internal", { family: 4 })).address;
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(gateway)) throw Error();
  const rule = (bin, args) =>
    execFileSync(bin, args, { stdio: "ignore", timeout: 3000 });
  for (const bin of ["/usr/sbin/iptables", "/usr/sbin/ip6tables"]) {
    for (const chain of ["INPUT", "OUTPUT", "FORWARD"])
      rule(bin, ["-P", chain, "DROP"]);
    rule(bin, ["-A", "INPUT", "-i", "lo", "-j", "ACCEPT"]);
    rule(bin, ["-A", "OUTPUT", "-o", "lo", "-j", "ACCEPT"]);
    rule(bin, [
      "-A",
      "INPUT",
      "-m",
      "conntrack",
      "--ctstate",
      "ESTABLISHED,RELATED",
      "-j",
      "ACCEPT",
    ]);
    rule(bin, [
      "-A",
      "OUTPUT",
      "-m",
      "conntrack",
      "--ctstate",
      "ESTABLISHED,RELATED",
      "-j",
      "ACCEPT",
    ]);
  }
  rule("/usr/sbin/iptables", [
    "-A",
    "OUTPUT",
    "-p",
    "tcp",
    "-d",
    gateway,
    "--dport",
    String(port),
    "-j",
    "ACCEPT",
  ]);
  rule("/usr/sbin/iptables", [
    "-A",
    "INPUT",
    "-p",
    "tcp",
    "--dport",
    "4500",
    "-j",
    "ACCEPT",
  ]);
  const env = {
    PATH: "/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    LANG: "en_US.UTF-8",
    LETTA_CONFIG_DIR: "/state",
    LETTA_LOCAL_BACKEND_DIR: "/state/backend",
    LETTA_LOCAL_BACKEND_EXPERIMENTAL: "1",
    LETTA_CODE_TELEM: "0",
    DO_NOT_TRACK: "1",
    XDG_CACHE_HOME: "/state/cache",
    STUDYC_INFERENCE_URL: `http://${gateway}:${port}/v1`,
  };
  process.execve(
    "/usr/bin/setpriv",
    [
      "setpriv",
      `--reuid=${uid}`,
      `--regid=${gid}`,
      "--clear-groups",
      "--bounding-set=-all",
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--no-new-privs",
      process.execPath,
      "/opt/studyc-runtime/bootstrap.mjs",
    ],
    env,
  );
} catch {
  console.error(JSON.stringify({ event: "runtime_isolation_failed" }));
  process.exit(1);
}
