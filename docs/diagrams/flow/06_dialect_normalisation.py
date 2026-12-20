"""Dialect normalisation: four native conventions, one envelope."""
from diagrams_as_code import Diagram, Shape


def diagram() -> Diagram:
    with Diagram("Dialect normalisation", theme="cyber_slate", layout="auto", direction="LR") as d:
        with d.group("Native output") as nat:
            gf = d.add(Shape("gf", "gf: envelope on stdout", icon="document"))
            gp = d.add(Shape("gp", "gp: envelope + BUDGET, LOCKED", icon="document"))
            ab = d.add(Shape("ab", "ab: bare JSON, code wins", icon="document"))
            aa = d.add(Shape("aa", "aa: error JSON on stderr", icon="document"))
        with d.group("Adapter (src/dialects)") as ad:
            tab = d.add(Shape("tab", "code table + exit table", icon="database"))
            pre = d.add(Shape("pre", "pre-checks: ENOENT, timeout, signal", icon="gate"))
            red = d.add(Shape("red", "redact secrets", icon="lock"))
        with d.group("Canonical result") as can:
            env = d.add(Shape("env", "{ok, data, error, next}", icon="message"))
            ex = d.add(Shape("ex", "exit 0 1 2 3 4", icon="gate"))
            nv = d.add(Shape("nv", "error.details.native", icon="document"))
        gf >> d.edge() >> pre
        gp >> d.edge() >> pre
        ab >> d.edge() >> pre
        aa >> d.edge() >> pre
        pre >> d.edge() >> tab
        tab >> d.edge() >> red
        red >> d.edge() >> env
        red >> d.edge() >> ex
        red >> d.edge("kept") >> nv
        d.caption("**Figure 6:** native exit 3 and 4 of ab/aa are not canonical not-found/conflict; they map through the code tables")
    return d
