"""Exercise the registered qingjian-verify tool with Codex's local app-server, without a model turn."""
import json
import os
import signal
import subprocess
import sys

name = "qingjian-verify"
test_home = os.environ.get("OMS_TEST_AGENT_HOME")
command = ["codex", "app-server", "--listen", "stdio://"]
if test_home:
    command += ["-c", "mcp_servers.qingjian-verify.env.OMS_HOME=" + json.dumps(test_home)]
p = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=sys.stderr, text=True)
seq = 0

def stop(_number, _frame):
    raise SystemExit(1)

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGALRM, stop)


def send(message):
    p.stdin.write(json.dumps(message) + "\n")
    p.stdin.flush()

def call(method, params):
    global seq
    seq += 1
    send(dict(id=seq, method=method, params=params))
    signal.alarm(60)
    try:
        for line in p.stdout:
            reply = json.loads(line)
            if reply.get("id") == seq and "method" not in reply:
                if "error" in reply:
                    raise RuntimeError((method, reply["error"]))
                return reply["result"]
        raise RuntimeError("Codex exited")
    finally:
        signal.alarm(0)

try:
    call("initialize", {"clientInfo":{"name":"oms_verify_acceptance","version":"1"},"capabilities":{"experimentalApi":True}})
    send({"method":"initialized"})
    th = call("thread/start", {"ephemeral": True, "cwd":os.getcwd()})["thread"]["id"]
    inventory = call("mcpServerStatus/list", {"threadId": th, "serverName": name, "detail": "toolsAndAuthOnly"})
    server = next(s for s in inventory["data"] if s["name"] == name)
    assert list(server["tools"]) == ["phone_browser_verify"], list(server["tools"])
    print("Codex discovered phone_browser_verify", file=sys.stderr)
    def verify(args):
        return call("mcpServer/tool/call", {"threadId":th,"server":name,"tool":"phone_browser_verify","arguments":args})
    if test_home:
        for line in sys.stdin:
            req = json.loads(line)
            assert req["method"] == "tools/call" and req["params"]["name"] == "phone_browser_verify"
            result = verify(req["params"]["arguments"])
            print(json.dumps({"id":req["id"],"result":result}), flush=True)
    else:
        # Valid MCP shape, intentionally above the daemon's 4 KiB input limit. No phone call is dispatched.
        result = verify({"operation":"request","requestId":"x"*4200,"question":"Local deployment probe"})
        value = json.loads(result["content"][0]["text"])
        assert value.get("code") == "INVALID_ARGUMENT", value
        print("Codex -> configured MCP -> daily omsd: local validation PASS")
finally:
    p.stdin.close()
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.terminate()
        p.wait(timeout=5)
