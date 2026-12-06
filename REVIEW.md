# Review instructions

RetireRunway is a retirement planner whose engine computes every number. A
wrong figure is a wrong answer about someone's life savings, so correctness
outranks style.

## What Important means here

Reserve Important for a finding that would produce a wrong dollar figure, age
or rule, move or imply moving money, or expose financial data. Style, naming
and refactor suggestions are Nit at most.

## Always check

**Money math**

- Sign and unit errors: withdrawals vs contributions, percent vs decimal
  (0.04 vs 4), monthly vs annual, cents vs dollars.
- Double counting: Social Security, pensions, the mortgage payment inside
  `annualExpenses` and again as a separate line, home sale proceeds counted
  twice, tax paid and also grossed up.
- Today's dollars vs nominal: every new figure says which it is; inflation
  compounds through a running `cumulativeInflation *= (1 + draw)`, never
  `Math.pow(1 + draw, yearIndex)`.
- Off-by-one on ages: withdrawals start at `age >= target`, projections start
  at `currentAge + 1`; a one-year slip moves success rates.
- Any change to an engine output, a default, or a seeded Monte Carlo result:
  is it intended, explained in the PR, and covered by a value assertion, not
  only a structure assertion?

**Tax and law tables**

- A changed bracket, threshold, deduction, IRMAA tier, Social Security rule,
  or location figure needs a sourced, dated reference in the code and the PR.
  Flag one with none. Flag a table whose `year` was not updated with its
  values, or a figure copied from a model answer or a blog.
- Filing status and thresholds for single, joint and survivor are not mixed.

**RMD, penalty and eligibility ages**

- RMD start age (73 or 75 by birth year), the 10% early-withdrawal penalty
  before 59½, Rule of 55 (separated in or after the year of turning 55, that
  employer's plan only), 72(t), Medicare at 65, IRMAA's two-year lookback,
  catch-up contributions, Social Security earliest age 62 and full retirement
  age by birth year. Check boundaries (`>=` vs `>`) and birth-year cutoffs.

**Never trades or moves money**

- No code, tool, prompt or skill text may place orders, transfer, rebalance an
  account or call a brokerage or bank write API. `trade_plan` and similar
  tools only describe what the owner could do. Treat any new write path to an
  external financial system as Important.

**Privacy of financial data**

- No balances, account numbers, SSNs, tokens or the owner's profile in logs,
  error messages, analytics, test fixtures, comments or PR text.
- The notes filter that refuses account, card, ID numbers and passwords must
  still cover every path that stores free text.
- Data sent to an outside model (`cross_check`, narration) carries plan facts
  only, never identifiers.

**Determinism**

- No `Math.random()` or wall-clock reads on paths that feed output or
  provenance; hashes canonicalize recursively; same input and seed give
  byte-identical output. The LLM narrates; it never calculates.

## Cap the nits

Report at most five Nits per review.

## Do not report

- Anything CI already enforces: lint, formatting, type errors
- `package-lock.json`, generated `docs/TRACEABILITY.md`, and
  `skills/retire-runway/fixtures/`
- Test-only code that intentionally breaks production rules to test a guard
