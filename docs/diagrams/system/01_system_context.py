"""System context: the gateway among its sibling repositories and the four subsystems."""
from diagrams_as_code import Diagram, Shape


def diagram() -> Diagram:
    with Diagram("game-factory-gateway in the game-factory family", theme="cyber_slate", layout="auto", direction="LR") as d:
        with d.group("Callers") as callers:
            human = d.add(Shape("human", "Developer / agent", icon="user"))
            foreman = d.add(Shape("foreman", "game-factory-foreman", icon="manager"))
        with d.group("Pipeline manager") as mgr:
            gw = d.add(Shape("gw", "gw (gateway)", icon="api_gateway"))
        with d.group("Subsystems (own CLIs)") as subs:
            gf = d.add(Shape("gf", "game-factory", icon="server"))
            gp = d.add(Shape("gp", "game-pipeline", icon="workflow"))
            ab = d.add(Shape("ab", "audio-build", icon="server"))
            aa = d.add(Shape("aa", "ai-audio", icon="server"))
        with d.group("FLX owner") as flx:
            lines = d.add(Shape("lines", "game-factory-lines", icon="document"))
        human >> d.edge("gw <cmd>") >> gw
        gw >> d.edge("denials, budget events") >> foreman
        gw >> d.edge("argv, no shell") >> gf
        gw >> d.edge("argv") >> gp
        gw >> d.edge("argv") >> ab
        gw >> d.edge("argv") >> aa
        lines >> d.edge("vendored schemas + vocab") >> gw
        d.caption("**Figure 1:** gw sits between callers and four subsystems; FLX schemas are vendored from game-factory-lines")
    return d
