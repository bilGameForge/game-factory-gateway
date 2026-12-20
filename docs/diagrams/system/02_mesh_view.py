"""Mesh view: the gateway as hub in front of the four services (hub with spokes)."""
from diagrams_as_code import Diagram, Shape


def diagram() -> Diagram:
    with Diagram("Mesh view: one hub, four services", theme="cyber_slate") as d:
        gw = d.add(Shape("gw", "gateway hub", icon="api_gateway", width=200, height=80, route="route / policy / normalise")).at(380, 230)
        cli = d.add(Shape("cli", "gw CLI", icon="terminal")).at(415, 40)
        reg = d.add(Shape("reg", "registry", icon="database", desc="service descriptors")).at(40, 245)
        ev = d.add(Shape("ev", "FLX events", icon="message", file="gateway.jsonl")).at(760, 245)
        gf = d.add(Shape("gf", "game-factory [gf]", icon="server", caps="25 capabilities", width=170)).at(60, 440)
        gp = d.add(Shape("gp", "game-pipeline [gp]", icon="workflow", caps="5 capabilities", width=170)).at(300, 440)
        ab = d.add(Shape("ab", "audio-build [ab]", icon="server", caps="7 capabilities", width=170)).at(540, 440)
        aa = d.add(Shape("aa", "ai-audio [aa]", icon="server", caps="3 capabilities", width=170)).at(780, 440)
        cli >> d.edge("call / plan / mechanics") >> gw
        reg >> d.edge("describes") >> gw
        gw >> d.edge("gw:job.*") >> ev
        gw >> d.edge("argv") >> gf
        gw >> d.edge("argv") >> gp
        gw >> d.edge("argv") >> ab
        gw >> d.edge("argv") >> aa
        d.caption("**Figure 2:** mesh view; each spoke speaks its own dialect, the hub returns one envelope. HTTP and MCP front doors are planned, not built")
    return d
