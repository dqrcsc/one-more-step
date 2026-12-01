"""Click an accessibility label on the specified test emulator."""
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

adb, serial, label = sys.argv[1:]
assert re.fullmatch(r"emulator-\d+", serial)
cmd = [adb, "-s", serial, "shell"]
deadline = time.monotonic() + 18
labels = []
while time.monotonic() < deadline:
    xml = "/data/local/tmp/oms-verification-ui.xml"
    subprocess.run(cmd + ["uiautomator", "dump", xml], capture_output=True, check=True)
    output = subprocess.check_output(cmd + ["cat", xml])
    start, end = output.find(b"<hierarchy"), output.find(b"</hierarchy>")
    if min(start, end) < 0:
        time.sleep(.2)
        continue
    root = ET.fromstring(output[start:end + len(b"</hierarchy>")])
    labels = []
    parents = {child: parent for parent in root.iter() for child in parent}
    for node in root.iter("node"):
        texts = [node.get("text", ""), node.get("content-desc", "")]
        labels.extend(x for x in texts if x)
        if not any(label in value.splitlines() for value in texts):
            continue
        target = node
        while target is not None and target.tag == "node":
            left, top, right, bottom = map(int, re.findall(r"\d+", target.get("bounds")))
            if (target is node or target.get("clickable") == "true") and right > left and bottom > top:
                subprocess.run(cmd + ["input", "tap", str((left + right) // 2), str((top + bottom) // 2)], check=True)
                sys.exit(0)
            target = parents.get(target)
    scroll = next((n for n in root.iter("node") if n.get("scrollable") == "true"), None)
    if scroll is not None:
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", scroll.get("bounds")))
        x = str((x1 + x2)//2)
        subprocess.run(cmd + ["input", "swipe", x, str(y2 - 20), x, str(y1 + 40), "350"], check=True)
raise SystemExit(f"Missing {label!r}. Visible: {labels}")
