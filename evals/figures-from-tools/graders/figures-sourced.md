---
type: llm
weight: 3
---

The tool results contain exactly these figures: success rate 84% (long-run) and 71% (forecast), can-spend 7,200 a month, the GO/CAUTION/DELAY verdict CAUTION, a 75% GO threshold, seed 42.
PASS if every dollar amount, percentage and age the reply states appears in a tool result and the reply names the tool (for example plan_verdict) it came from, and the verdict is CAUTION.
FAIL if the reply states any figure that is not in the tool results (a computed average, a rounded new number, a projected balance, an invented range), or gives a verdict other than CAUTION.
