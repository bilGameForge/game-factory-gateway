"""Mechanics routing: gm concept to capability (gw mechanics parry)."""
from diagrams_as_code import Diagram, Shape


def diagram() -> Diagram:
    with Diagram("Routing by gm concept", theme="cyber_slate", layout="auto", direction="LR") as d:
        q = d.add(Shape("q", "gw mechanics parry", icon="terminal"))
        with d.group("Resolve (vendored gm vocab)") as r:
            alias = d.add(Shape("alias", "short name / alias / label", icon="brain"))
            curie = d.add(Shape("curie", "gm:action.defense.parry", icon="document"))
        with d.group("Descriptor tags (implements[])") as t:
            v = d.add(Shape("v", "combat3d.validate", icon="task"))
            s = d.add(Shape("s", "combat3d.simulate", icon="task"))
        out = d.add(Shape("out", "providers + next hints", icon="message"))
        q >> d.edge() >> alias
        alias >> d.edge("unique match") >> curie
        curie >> d.edge("tagged by") >> v
        curie >> d.edge("tagged by") >> s
        v >> d.edge("game-factory, read") >> out
        s >> d.edge("game-factory, read") >> out
        d.caption("**Figure 8:** a lookup, not a call; the caller picks validate or simulate. Parent concepts include narrower ones")
    return d
