"""Régénère plan.json à partir de tools/plan.v1.json : sorties longues lissées, départ 35 min, pic 2h45 (21 mars), semaines 19-20 très légères."""
import json, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
plan = json.loads((root / "tools/plan.v1.json").read_text())
LONG = [35, 38, 42, 32, 46, 51, 56, 43, 62, 68, 75, 56, 83, 92, 101, 76, 111, 122, 90, 0, 120, 135, 150, 165, 85]

# Séances faciles de semaine (n° de semaine -> minutes). Les séances soutenues du mercredi (sem. 13 à 23) et le dernier mois ne changent pas.
WED = {**{n: 30 for n in (1, 2, 3)}, 4: 25, **{n: 35 for n in (5, 6, 7)}, 8: 30, **{n: 40 for n in (9, 10, 11)}, 12: 30}
FRI = {**{n: 25 for n in (1, 2, 3)}, 4: 20, 5: 25, **{n: 30 for n in (6, 7)}, 8: 25, **{n: 35 for n in (9, 10, 11)}, 12: 30}

def fmt(m):
    return f"{m} min" if m < 60 else f"{m//60}h{m%60:02d}"

for w, minutes in zip(plan["weeks"], LONG):
    for s in w["sessions"]:
        if s["day"] == "dim" and s["type"] == "run_long":
            s["minutes"] = minutes
            s["title"] = f"Sortie longue {fmt(minutes)}"
for w in plan["weeks"]:
    for s in w["sessions"]:
        table = {"mer": WED, "ven": FRI}.get(s["day"])
        if table and s["type"] == "run_easy" and w["n"] in table:
            s["minutes"] = table[w["n"]]
            s["title"] = f"{table[w['n']]} min facile"

# Semaines 18 à 25 : sortie longue avancée au jeudi 4 février, deux semaines très légères sans salle, reprise, pic à 2h45 le 21 mars.
W = {w["n"]: w for w in plan["weeks"]}
def get(n, day):
    return next(s for s in W[n]["sessions"] if s["day"] == day)
def renfo_pdc(s, date=None):
    s.update(type="renfo", minutes=20, place="sans matériel", title="Renfo au poids du corps · 2 séries", hour=[12, 0])
    s.pop("extra", None)
    if date: s["date"] = date
def easy(s, m, place):
    s.update(type="run_easy", minutes=m, place=place, title=f"{m} min facile")

get(18, "lun").update(minutes=20, title="Renfo A · 2 séries")
easy(get(18, "mer"), 30, "tapis"); get(18, "mer")["extra"] = "+ 10 min de renfo B après la course"
get(18, "dim")["date"] = "2027-02-04"
W[18]["sessions"] = [s for s in W[18]["sessions"] if s["day"] != "ven"]
W[18]["tag"] = "sortie longue avancée au jeudi"

W[19].update(allegee=True, tag="allégée")
renfo_pdc(get(19, "lun")); easy(get(19, "mer"), 35, "extérieur"); renfo_pdc(get(19, "ven"))
renfo_pdc(get(20, "lun")); easy(get(20, "mer"), 40, "extérieur"); renfo_pdc(get(20, "ven"), "2027-02-18")
for s in (get(19, "mer"), get(20, "mer"), get(19, "dim")): s["hour"] = [12, 0]
get(20, "dim").update(type="rest", minutes=0, title="Repos")

get(21, "lun").update(minutes=20, title="Renfo A · 2 séries")
get(21, "mer")["title"] = "1h dont 15 min allure marathon"
W[21]["tag"] = "reprise"
W[22]["tag"] = None
W[23]["tag"] = "point de décision pour le pic"
W[24].update(phase="Spécifique", tag="pic")
get(25, "mer").update(type="run_quality", minutes=40, title="40 min dont 15 min allure marathon")

plan["meta"]["sessions_to_validate"] = sum(s["type"] != "rest" for w in plan["weeks"] for s in w["sessions"])
plan["meta"]["version"] = 4
plan["meta"]["note"] = "Sorties longues : 35 min -> 2h45 (environ +10 % entre deux vraies sorties, un peu plus en mars). Séances de semaine : plancher 30 min le mercredi, 25 min le vendredi"
(root / "plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=1))
print("ok", [s["minutes"] for w in plan["weeks"] for s in w["sessions"] if s["day"] == "dim"][:25])
