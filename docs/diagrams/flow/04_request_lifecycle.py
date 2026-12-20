"""Request lifecycle of `gw call`: client, gateway, policy, dialect adapter, service, FLX event log."""
from diagrams_as_code import Diagram
from diagrams_as_code.sequence import SequenceDiagram


def diagram() -> Diagram:
    seq = SequenceDiagram("gw call lifecycle", theme="cyber_slate")
    client = seq.actor("Client")
    gw = seq.participant("gw (gateway)")
    pol = seq.participant("policy")
    dia = seq.participant("dialect adapter")
    svc = seq.participant("service CLI")
    log = seq.participant("FLX log", kind="database")
    seq.message(client, gw, "gw call svc.cap --input ...", activate=True)
    seq.message(gw, gw, "resolve + validate input")
    seq.message(gw, pol, "evaluate(request)")
    with seq.alt("policy denies") as outcome:
        seq.reply(pol, gw, "deny + failedChecks")
        seq.message(gw, log, "gw:policy.denied / budget.exceeded / approval.requested", style="async")
        seq.reply(gw, client, "{ok:false, error} exit 1 or 2")
        outcome.branch("policy allows")
        seq.reply(pol, gw, "allow + effective")
        seq.message(gw, log, "gw:job.dispatched", style="async")
        seq.message(gw, svc, "spawn argv, scrubbed env", activate=True)
        seq.reply(svc, dia, "exit, stdout, stderr")
        seq.message(dia, dia, "map code + exit, redact")
        seq.reply(dia, gw, "envelope, exit 0..4, state, cost")
        seq.message(gw, log, "gw:job.completed, cost.incurred", style="async")
        seq.reply(gw, client, "{ok,data,error,next}")
    d = seq.build()
    d.caption("**Figure 4:** request lifecycle; nothing is spawned unless policy allows, and every outcome is an FLX event", small_caps=True)
    return d
