"""Plan waves for the example factory in docs/examples/pawfall.factory.json."""
from diagrams_as_code import Diagram, Shape


def diagram() -> Diagram:
    with Diagram("gw plan: waves for the pawfall factory", theme="cyber_slate", direction="LR") as d:
        with d.group("wave 0") as w0:
            a = d.add(Shape("a", "bgm_plan", icon="task", cap="audio-build.plan")).at(40, 60)
            b = d.add(Shape("b", "sfx_plan", icon="task", cap="audio-build.plan")).at(40, 180)
        with d.group("wave 1") as w1:
            c = d.add(Shape("c", "bgm_build", icon="task", cap="audio-build.build")).at(300, 120)
        with d.group("wave 2") as w2:
            e = d.add(Shape("e", "art_run", icon="task", cap="game-pipeline.run")).at(540, 120)
        with d.group("wave 3") as w3:
            f = d.add(Shape("f", "playtest", icon="user", cap="manual")).at(780, 120)
        a >> d.edge("flx:dataflow") >> c
        b >> d.edge("flx:dataflow") >> c
        c >> d.edge("flx:feeds") >> e
        e >> d.edge("flx:dependsOn") >> f
        d.caption("**Figure 7:** every edge type runs from before to; stations in one wave are independent")
    return d
