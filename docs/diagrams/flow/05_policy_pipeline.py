"""Policy decision pipeline: eight ordered checks."""
from diagrams_as_code import Diagram, Shape


def diagram() -> Diagram:
    with Diagram("Policy decision pipeline", theme="cyber_slate") as d:
        req = d.add(Shape("req", "request", icon="message", width=160)).at(40, 60)
        c1 = d.add(Shape("c1", "1 service allow/deny", icon="firewall", width=170)).at(260, 60)
        c2 = d.add(Shape("c2", "2 depth (loop guard)", icon="gate", width=170)).at(480, 60)
        c3 = d.add(Shape("c3", "3 mode supported + allowed", icon="gate", width=170)).at(700, 60)
        c4 = d.add(Shape("c4", "4 risk class", icon="shield", width=170)).at(920, 60)
        c5 = d.add(Shape("c5", "5 surface (http/mcp)", icon="shield", width=170)).at(920, 220)
        c6 = d.add(Shape("c6", "6 path confinement", icon="lock", width=170)).at(700, 220)
        c7 = d.add(Shape("c7", "7 approval", icon="approval", width=170)).at(480, 220)
        c8 = d.add(Shape("c8", "8 cost cap + budgets", icon="budget", width=170)).at(260, 220)
        ok = d.add(Shape("ok", "allow: spawn", icon="server", width=170)).at(40, 160)
        no = d.add(Shape("no", "deny: failedChecks, exit 1/2", icon="shield_check", width=170)).at(40, 300)
        req >> d.edge() >> c1
        c1 >> d.edge() >> c2
        c2 >> d.edge() >> c3
        c3 >> d.edge() >> c4
        c4 >> d.edge() >> c5
        c5 >> d.edge() >> c6
        c6 >> d.edge() >> c7
        c7 >> d.edge() >> c8
        c8 >> d.edge("all pass") >> ok
        c8 >> d.edge("any fail") >> no
        d.caption("**Figure 5:** checks run in order; all failures are collected, the first decides the error code")
    return d
