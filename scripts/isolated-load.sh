#!/usr/bin/env bash
# Load this plugin in a disposable OpenCode server (fresh config/data under a temp dir, free local port).
# Case 1 (valid config): exits 0 only when GET /api/plugin reports opencode.model-failover active AND the server log
# shows the [model-failover] active line plus "status tool registered ... listed=true".
# Case 2 (invalid config, --fail-closed): exits 0 only when the plugin is NOT active (options validation failed at load).
# Nothing of the host's own OpenCode is touched. Needs opencode >= 2.6.7 on PATH or at ~/.opencode/bin/opencode.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v python3 >/dev/null 2>&1 || { echo "FAIL: python3 is not on PATH" >&2; exit 1; }
OPENC="$HOME/.opencode/bin/opencode"
if ! command -v opencode >/dev/null 2>&1 && [[ ! -x "$OPENC" ]]; then
  echo "SKIP: opencode is not installed here; isolated-load.sh needs it" >&2
  exit 0
fi
MODE="${1:---valid}"
exec python3 - "$PWD" "$MODE" <<'PY'
import base64, json, os, re, shutil, socket, subprocess, sys, tempfile, time, urllib.parse, urllib.request

src, mode = sys.argv[1], sys.argv[2]
openc = shutil.which("opencode") or os.path.join(os.path.expanduser("~"), ".opencode", "bin", "opencode")
PLUGIN_ID = "opencode.model-failover"
VALID = {
    "dryRun": True,
    "agents": {"worker": ["provider-a/model-a#high", "provider-b/model-b#high"]},
    "default": ["provider-a/model-a#high", "provider-b/model-b#high"],
    "allowAgents": ["worker"],
}
INVALID = {"agents": {"worker": ["provider-a/model-a", "provider-a/model-a#default"]}}  # duplicate after variant normalization

def run_case(name, options, expect_active):
    base = tempfile.mkdtemp(prefix="model-failover-load-")
    try:
        for d in ["home", "config/opencode/local-plugins/model-failover", "data", "state", "cache", "run", "work", "tmp"]:
            os.makedirs(os.path.join(base, d), exist_ok=True)
        dest = os.path.join(base, "config", "opencode", "local-plugins", "model-failover")
        for f in ["index.ts", "logic.ts", "package.json"]:
            p = os.path.join(src, f)
            if os.path.exists(p):
                shutil.copy2(p, os.path.join(dest, f))
        with open(os.path.join(base, "config", "opencode", "opencode.json"), "w") as f:
            json.dump({"$schema": "https://opencode.ai/config.json", "plugins": [{"package": "./local-plugins/model-failover", "options": options}]}, f)
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
        env = {
            "HOME": os.path.join(base, "home"), "XDG_CONFIG_HOME": os.path.join(base, "config"),
            "XDG_DATA_HOME": os.path.join(base, "data"), "XDG_STATE_HOME": os.path.join(base, "state"),
            "XDG_CACHE_HOME": os.path.join(base, "cache"), "XDG_RUNTIME_DIR": os.path.join(base, "run"),
            "TMPDIR": os.path.join(base, "tmp"), "PATH": os.path.dirname(openc) + ":/usr/local/bin:/usr/bin:/bin",
        }
        log = os.path.join(base, "server.log")
        with open(log, "w") as lf:
            proc = subprocess.Popen([openc, "serve", "--hostname", "127.0.0.1", "--port", str(port), "--print-logs"], cwd=os.path.join(base, "work"), env=env, stdout=lf, stderr=subprocess.STDOUT)
        try:
            pw = None
            deadline = time.time() + 35
            while time.time() < deadline and pw is None:
                text = open(log, errors="replace").read()
                m = re.search(r"server password (\S+)", text)
                if m: pw = m.group(1); break
                time.sleep(0.25)
            if not pw:
                print("FAIL: isolated server did not start\n" + open(log, errors="replace").read()[-1500:], file=sys.stderr); return 1
            auth = "Basic " + base64.b64encode(("opencode:" + pw).encode()).decode()
            loc = urllib.parse.quote(os.path.join(base, "work"), safe="")
            state = None
            for _ in range(100):
                try:
                    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/plugin?location[directory]={loc}", headers={"Authorization": auth})
                    with urllib.request.urlopen(req, timeout=5) as r:
                        rows = json.loads(r.read()).get("data", [])
                    for row in rows:
                        if row.get("id") == PLUGIN_ID:
                            state = row.get("state", {}).get("status")
                    if state is not None: break
                except Exception:
                    pass
                time.sleep(0.4)
            text = open(log, errors="replace").read()
            lines = [line for line in text.splitlines() if "[model-failover]" in line or "model_failover" in line or "duplicate model" in line or PLUGIN_ID in line]
            active = state == "active"
            if expect_active:
                tool_ok = any("status tool registered name=model_failover_status listed=true" in line for line in lines)
                active_line = any("[model-failover] active dryRun=true" in line for line in lines)
                if active and tool_ok and active_line:
                    print(f"PASS[{name}]: isolated OpenCode {subprocess.run([openc, '--version'], capture_output=True, text=True).stdout.strip()} lists {PLUGIN_ID} active; status tool registered and listed")
                    for line in lines[:6]: print("  log: " + line.strip()[-200:])
                    return 0
                print(f"FAIL[{name}]: active={active} status_tool={tool_ok} active_line={active_line}\n" + "\n".join(lines[-20:]), file=sys.stderr)
                return 1
            if not active:
                print(f"PASS[{name}]: invalid options rejected at load (plugin status={state!r}); server kept running")
                for line in lines[:4]: print("  log: " + line.strip()[-200:])
                return 0
            print(f"FAIL[{name}]: plugin unexpectedly active with invalid options\n" + "\n".join(lines[-20:]), file=sys.stderr)
            return 1
        finally:
            proc.terminate()
            try: proc.wait(timeout=5)
            except Exception: proc.kill()
    finally:
        shutil.rmtree(base, ignore_errors=True)

cases = [("valid", VALID, True)] + ([("fail-closed", INVALID, False)] if mode == "--fail-closed" else [])
rc = 0
for case in cases:
    rc |= run_case(*case)
sys.exit(rc)
PY
