"""Build the viewer's price basis from a Scriptor job model (evaluates its own formulas; adds no number).
Usage: python build_price_basis.py <model.json> <out.json>"""
import json, sys

m = json.load(open(sys.argv[1])); n = m["nodes"]; C = m["citations"]
memo = {}
def ev(k):
    if k in memo: return memo[k]
    x = n[k]
    if x["value"] is not None and not x["op"]: v = x["value"]
    else:
        a = [ev(y) for y in x["args"]]
        v = {"add": lambda: sum(a), "mul": lambda: a[0]*a[1], "div": lambda: a[0]/a[1]}[x["op"]]()
    memo[k] = v; return v
def cites(k, seen=None):
    seen = set() if seen is None else seen
    out = []
    for c in n[k]["cites"]:
        if c not in seen: seen.add(c); out.append(C[c])
    for y in n[k]["args"]: out += cites(y, seen)
    return out
def short(c):
    return {k: c.get(k) for k in ("cid", "record_id", "file_name", "file_version", "locator", "quote", "link")}
rates = []
# The four rate nodes of the storey-height recipe: facade (r.cw), wall face (r.dw, r.pt), column concrete (r.cc).
# The cost code and line name come from the model's own labels.
for rk in ("r.cw", "r.dw", "r.pt", "r.cc"):
    x = n[rk]
    num = n[x["args"][0]]
    code, line = num["label"].split(" ", 1)[0], x["label"].split(" cost per ")[0]
    rates.append({"code": code, "line": line, "node": rk, "label": x["label"], "value": ev(rk),
                  "unit": "USD/" + "".join(k for k in x["unit"] if k != "USD").replace("ft", "sf"),
                  "how": f"{n[x['args'][0]]['label']} / {n[x['args'][1]]['label']}",
                  "cites": [short(c) for c in cites(rk)]})
storeys = []
for k in sorted(n):
    if not k.startswith("k.edge."): continue
    s = k.split(".")[2]; num = int(s[1:])
    storeys.append({"storey": s, "level": f"LEVEL_{num:02d}", "above": f"LEVEL_{num+1:02d}",
                    "edge_ft": ev(k), "wall_len_ft": ev(f"k.wl.{s}.interior"), "col_cy_per_ft": ev(f"k.cvph.{s}"),
                    "cites": [short(c) for c in cites(k) + cites(f"k.wl.{s}.interior") + cites(f"k.cvph.{s}")]})
out = {"format": "proto-viewer-price-basis/0",
       "source": {"app": "Scriptor", "doc_id": m["doc_id"], "job": sys.argv[1].replace("\\", "/").split("/jobs/")[-1].split("/")[0], "version": m["version"],
                  "state": m["state"], "title": m["title"],
                  "note": f"Scriptor workbook in state {m['state']}. Rates are the project's own cost records divided by "
                          "model quantities, as the workbook derives them: a basis for comparing options, not an estimate."},
       "model_root": next((c["file_version"] for c in C.values() if c.get("file_name") == "package"), ""),
       "rates": rates, "storeys": storeys,
       "gaps": [{"id": g, "need": m["gaps"][g]["need"].split(":")[0]} for g in m["gaps"]],
       "check": {"what": "the workbook's own change", "expected_total": ev("t.delta"), "cell": "Budget total of priced lines"}}
json.dump(out, open(sys.argv[2], "w"), indent=1)
r = {x["node"]: x["value"] for x in rates}
tot = sum(0.5 * (s["edge_ft"] * r["r.cw"] + s["wall_len_ft"] * (r["r.dw"] + r["r.pt"]) + s["col_cy_per_ft"] * r["r.cc"]) for s in storeys)
print("rates", r); print("storeys", len(storeys), "B3 recomputed", round(tot, 2), "workbook", round(ev("t.delta"), 2))
