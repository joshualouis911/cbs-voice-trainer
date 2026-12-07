"""Summarise a volume-test run: client results + server [TIMING] logs + GPU samples, per config and step."""
import json, re, sys, datetime as dt, statistics as S
res = [json.loads(l) for l in open(sys.argv[1])]
logs = open(sys.argv[2], errors="replace").read().splitlines()
def _num(x):
    return float(re.sub(r"[^0-9.]", "", x) or 0)

def _when(x):
    """GPU sample time: epoch seconds, or nvidia-smi's 'YYYY/MM/DD HH:MM:SS.mmm' (UTC)."""
    x = x.strip()
    try:
        return float(x)
    except ValueError:
        return dt.datetime.strptime(x, "%Y/%m/%d %H:%M:%S.%f").replace(tzinfo=dt.timezone.utc).timestamp()

# GPU samples, one per line: time, utilisation %, memory MiB (e.g. nvidia-smi --query-gpu=timestamp,
# utilization.gpu,memory.used --format=csv,noheader -l 2). Pass an empty file to skip GPU figures.
gpu = [(_when(p[0]), _num(p[1]), _num(p[2])) for p in (l.split(",") for l in open(sys.argv[3]) if l.strip())]

def ts(s):
    return dt.datetime.strptime(s, "%Y-%m-%d %H:%M:%S,%f").replace(tzinfo=dt.timezone.utc).timestamp()

srv = []
for l in logs:
    m = re.match(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d+) \[voice-server\] \[TIMING\] (.*)", l)
    if not m:
        continue
    t, body = ts(m.group(1)), m.group(2)
    for key, rx in (("srv_ttfa", r"time-to-first-audio: (\d+)ms"), ("stt", r"^STT (\d+)ms"),
                    ("llm1", r"LLM first sentence: (\d+)ms"), ("stall", r"mid-sentence stall ~(\d+)ms"),
                    ("gap", r"silence before it ~(\d+)ms")):
        mm = re.search(rx, body)
        if mm:
            srv.append((t, key, int(mm.group(1)) / 1000))

def pct(v, p):
    v = sorted(v)
    return v[min(len(v) - 1, int(round(p / 100 * (len(v) - 1))))] if v else None

def f(x):
    return "-" if x is None else f"{x:.2f}"

windows = {}
for r in res:
    k = (r["cfg"], r["step"])
    if r["kind"] == "step_start": windows.setdefault(k, [0, 0])[0] = r["t"]
    if r["kind"] == "step_end": windows.setdefault(k, [0, 0])[1] = r["t"]
rows = []
for (cfg, step), (a, b) in windows.items():
    turns = [r for r in res if r["cfg"] == cfg and r["step"] == step and r["kind"] == "turn"]
    errs = [r for r in res if r["cfg"] == cfg and r["step"] == step and r["kind"] == "error"]
    ok = [r["ttfa"] for r in turns if r["ok"] and r["ttfa"] is not None]
    fails = sum(1 for r in turns if not r["ok"] or r["ttfa"] is None) + len(errs)
    w = [(k, v) for t, k, v in srv if a <= t <= b]
    get = lambda key: [v for k, v in w if k == key]
    stalls = get("stall") + get("gap")
    g = [x for x in gpu if a <= x[0] <= b]
    util = [x[1] for x in g]; mem = [x[2] for x in g]
    rows.append(dict(cfg=cfg, calls=step, turns=len(turns), fails=fails,
                     ttfa_p50=pct(ok, 50), ttfa_p95=pct(ok, 95), ttfa_max=max(ok) if ok else None,
                     srv_p50=pct(get("srv_ttfa"), 50), srv_p95=pct(get("srv_ttfa"), 95),
                     stt_p50=pct(get("stt"), 50), stt_p95=pct(get("stt"), 95), llm_p50=pct(get("llm1"), 50),
                     stalls_over_05=sum(1 for s in stalls if s > 0.5), stall_max=max(stalls) if stalls else 0,
                     gpu_util_avg=S.mean(util) if util else None, gpu_util_max=max(util) if util else None,
                     gpu_mem_max_gb=max(mem) / 1024 if mem else None))
rows.sort(key=lambda r: (r["cfg"], r["calls"]))
print(json.dumps(rows))
