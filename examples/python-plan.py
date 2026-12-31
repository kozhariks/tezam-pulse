"""Portable JSON adapter smoke test. Python supplies the graph; Node Pulse
generates schedules without Python source changes, HTTP or any AI model."""
import json
import subprocess
from pathlib import Path

cli = Path(__file__).resolve().parents[1] / "bin" / "pulse.mjs"
graph = {
    "journeyId": "python-shop",
    "buildId": "python-fixture",
    "contractId": "catalog-v1",
    "checkpoints": ["catalog", "cart"],
    "nodes": [
        {"id": "auth", "effect": "read", "deferable": False, "baselineStage": 0, "latestStage": 0, "encodedBytes": 100, "deps": []},
        {"id": "catalog", "effect": "read", "deferable": False, "baselineStage": 0, "latestStage": 0, "encodedBytes": 8000, "deps": ["auth"]},
        {"id": "recommendations", "effect": "asset", "deferable": True, "baselineStage": 0, "latestStage": 1, "encodedBytes": 64000, "deps": ["catalog"]},
    ],
}
def pulse():
    p = subprocess.run(["node", str(cli), "plan"], input=json.dumps(graph), text=True,
                       capture_output=True, check=True, timeout=10)
    return json.loads(p.stdout)

a, b = pulse(), pulse()
assert a == b
assert a["candidates"]
candidate = a["candidates"][0]
assert candidate["stages"][0]["taskIds"] == ["auth", "catalog"]
assert candidate["stages"][1]["taskIds"] == ["recommendations"]
assert candidate["totalEncodedBytes"] == a["baseline"]["totalEncodedBytes"]
print(json.dumps({"adapter": "Python subprocess / JSON", "deterministic": True,
                  "candidate": candidate["id"], "earlyBytes": candidate["stages"][0]["encodedBytes"],
                  "totalDeclaredBytes": candidate["totalEncodedBytes"], "scope": "planning only, not a speed benchmark"}))
