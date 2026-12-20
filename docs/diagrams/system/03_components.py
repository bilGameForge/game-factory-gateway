"""Component architecture of the gateway process (src/ modules)."""
from diagrams_as_code import Diagram, Shape


def diagram() -> Diagram:
    with Diagram("Gateway components (src/)", theme="cyber_slate", layout="auto", direction="LR") as d:
        with d.group("Surface") as surf:
            cli = d.add(Shape("cli", "cli.mjs", icon="terminal"))
            plan = d.add(Shape("plan", "plan.mjs (gw plan)", icon="workflow"))
        with d.group("Core") as core:
            gwm = d.add(Shape("gwm", "gateway.mjs", icon="api_gateway"))
            reg = d.add(Shape("reg", "registry.mjs + schema.mjs", icon="database"))
            con = d.add(Shape("con", "concepts.mjs (gm)", icon="brain"))
            pol = d.add(Shape("pol", "policy.mjs (pure)", icon="policy"))
        with d.group("Execution") as ex:
            argv = d.add(Shape("argv", "argv.mjs", icon="lock"))
            run = d.add(Shape("run", "run.mjs (spawn)", icon="server"))
            dia = d.add(Shape("dia", "dialects/ gf gp ab aa bare", icon="gateway"))
        with d.group("Output") as out:
            env = d.add(Shape("env", "envelope.mjs + redact.mjs", icon="document"))
            emit = d.add(Shape("emit", "flx-emit.mjs", icon="message"))
        cli >> d.edge() >> gwm
        cli >> d.edge("mechanics") >> con
        cli >> d.edge("plan") >> plan
        plan >> d.edge("verdicts") >> gwm
        gwm >> d.edge("lookup") >> reg
        gwm >> d.edge("decide") >> pol
        gwm >> d.edge("render") >> argv
        argv >> d.edge() >> run
        run >> d.edge("raw result") >> dia
        dia >> d.edge("normalised") >> env
        gwm >> d.edge("events") >> emit
        d.caption("**Figure 3:** components; policy.mjs never spawns, writes or reads the network")
    return d
