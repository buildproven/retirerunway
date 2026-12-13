// Test budget for plan reviews (BUI-2515, REQ-MCP-69). A plan review is about
// 150 projections (rank_levers, withdrawal orders, the policy tests and the
// stresses), so a review at the default 1,000 paths takes 17-26 s on a loaded
// Mac and times out at the 15 s test limit. Tests check rules and wording, not
// Monte Carlo precision, so each must pass a reduced trial count.
// reviewTrialProblems reads one test file's source and names every review in
// it that runs above the budget. Static analysis only: nothing here runs a
// projection, and it is not on any product path.
import ts from 'typescript'

/** Most paths a test may run a review at. */
export const REVIEW_TRIAL_BUDGET = 100

/** MCP tools that run a review-sized batch and take no path count. */
export const REVIEW_TOOLS: ReadonlySet<string> = new Set([
  'review_plan',
  'plan_verdict',
])

type Paths = number | 'missing' | 'unknown'

function numberOf(
  node: ts.Expression,
  consts: ReadonlyMap<string, readonly ts.Expression[]>,
  seen: ReadonlySet<string>
): Paths {
  if (ts.isNumericLiteral(node)) return Number(node.text.replace(/_/g, ''))
  if (
    ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.PlusToken ||
      node.operator === ts.SyntaxKind.MinusToken)
  ) {
    const value = numberOf(node.operand, consts, seen)
    if (typeof value !== 'number') return value
    return node.operator === ts.SyntaxKind.MinusToken ? -value : value
  }
  if (ts.isParenthesizedExpression(node))
    return numberOf(node.expression, consts, seen)
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
    return numberOf(node.expression, consts, seen)
  if (ts.isIdentifier(node)) return worst(node.text, consts, seen, numberOf)
  return 'unknown'
}

/** The worst (largest) value over every declaration of `name`. */
function worst(
  name: string,
  consts: ReadonlyMap<string, readonly ts.Expression[]>,
  seen: ReadonlySet<string>,
  read: (
    node: ts.Expression,
    consts: ReadonlyMap<string, readonly ts.Expression[]>,
    seen: ReadonlySet<string>
  ) => Paths
): Paths {
  const declared = consts.get(name)
  if (declared === undefined || seen.has(name)) return 'unknown'
  const next = new Set(seen).add(name)
  let result = 0
  for (const init of declared) {
    const value = read(init, consts, next)
    if (value === 'unknown') return 'unknown'
    if (value === 'missing') return 'missing'
    if (value > result) result = value
  }
  return result
}

function numberPropertyOf(
  node: ts.Expression,
  property: 'paths' | 'seed',
  consts: ReadonlyMap<string, readonly ts.Expression[]>,
  seen: ReadonlySet<string>
): Paths {
  if (ts.isParenthesizedExpression(node))
    return numberPropertyOf(node.expression, property, consts, seen)
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
    return numberPropertyOf(node.expression, property, consts, seen)
  if (ts.isIdentifier(node))
    return worst(node.text, consts, seen, (value, declarations, visited) =>
      numberPropertyOf(value, property, declarations, visited)
    )
  if (!ts.isObjectLiteralExpression(node)) return 'unknown'
  let value: Paths = 'missing'
  for (const prop of node.properties) {
    if (ts.isSpreadAssignment(prop)) {
      const spread = numberPropertyOf(prop.expression, property, consts, seen)
      if (spread !== 'missing') value = spread
    } else if (
      (ts.isPropertyAssignment(prop) ||
        ts.isShorthandPropertyAssignment(prop)) &&
      prop.name.getText() === property
    ) {
      value = ts.isShorthandPropertyAssignment(prop)
        ? worst(prop.name.text, consts, seen, numberOf)
        : numberOf(prop.initializer, consts, seen)
    }
  }
  return value
}

/** What is wrong with the reviews in one test file's source; empty when fine. */
export function reviewTrialProblems(source: string, file: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const consts = new Map<string, ts.Expression[]>()
  const reviews: ts.CallExpression[] = []
  const toolCalls: {
    call: ts.Node
    tool: string
    args: ts.Expression | undefined
  }[] = []
  const trialMocks: Paths[] = []
  const isToolCaller = (expression: ts.Expression): boolean =>
    /^(?:\w+\.)*(?:call|callTool)$/.test(expression.getText())

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const list = consts.get(node.name.text) ?? []
      list.push(node.initializer)
      consts.set(node.name.text, list)
    }
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText() === 'name' &&
      ts.isStringLiteralLike(node.initializer) &&
      REVIEW_TOOLS.has(node.initializer.text)
    ) {
      const object = ts.isObjectLiteralExpression(node.parent)
        ? node.parent
        : undefined
      const parentCall =
        object !== undefined && ts.isCallExpression(object.parent)
          ? object.parent
          : undefined
      if (parentCall === undefined || !isToolCaller(parentCall.expression)) {
        ts.forEachChild(node, visit)
        return
      }
      const argsProperty = object?.properties.find(
        property =>
          ts.isPropertyAssignment(property) &&
          property.name.getText() === 'arguments'
      )
      toolCalls.push({
        call: node,
        tool: node.initializer.text,
        args:
          argsProperty !== undefined && ts.isPropertyAssignment(argsProperty)
            ? argsProperty.initializer
            : undefined,
      })
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText()
      const first = node.arguments[0]
      if (callee === 'reviewPlan') reviews.push(node)
      else if (
        callee === 'vi.mock' &&
        first !== undefined &&
        ts.isStringLiteralLike(first) &&
        /engine\/config$/.test(first.text)
      ) {
        const find = (inner: ts.Node): void => {
          if (
            ts.isPropertyAssignment(inner) &&
            inner.name.getText() === 'NUM_PATHS'
          )
            trialMocks.push(numberOf(inner.initializer, consts, new Set()))
          ts.forEachChild(inner, find)
        }
        find(node)
      } else if (
        first !== undefined &&
        ts.isStringLiteralLike(first) &&
        REVIEW_TOOLS.has(first.text) &&
        isToolCaller(node.expression)
      )
        toolCalls.push({
          call: node,
          tool: first.text,
          args: node.arguments[1],
        })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)

  const where = (node: ts.Node) =>
    `${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
  const problems: string[] = []
  for (const call of reviews) {
    const options = call.arguments[3]
    const paths: Paths =
      options === undefined
        ? 'missing'
        : numberPropertyOf(options, 'paths', consts, new Set())
    if (paths === 'missing') {
      problems.push(
        `${where(call)}: reviewPlan runs at the default 1,000 paths; pass { seed, paths } of at most ${REVIEW_TRIAL_BUDGET}`
      )
      continue
    }
    if (paths === 'unknown') {
      problems.push(
        `${where(call)}: reviewPlan options must be an object with a literal paths (or a const that holds one) so the budget can be checked`
      )
      continue
    }
    if (paths > REVIEW_TRIAL_BUDGET) {
      problems.push(
        `${where(call)}: reviewPlan runs ${paths} paths, over the budget of ${REVIEW_TRIAL_BUDGET}`
      )
      continue
    }
    const seed = numberPropertyOf(options!, 'seed', consts, new Set())
    if (typeof seed !== 'number')
      problems.push(
        `${where(call)}: reviewPlan must pass a literal seed (or a const that holds one) with its reduced paths`
      )
  }
  const mocked = trialMocks.length > 0 ? trialMocks : (['missing'] as Paths[])
  const mockOk = mocked.every(
    m => typeof m === 'number' && m <= REVIEW_TRIAL_BUDGET
  )
  for (const { call, tool, args } of toolCalls) {
    if (!mockOk) {
      problems.push(
        `${where(call)}: the ${tool} tool takes no path count and runs at 1,000 paths; mock '@/engine/config' with MONTE_CARLO_DEFAULTS.NUM_PATHS of at most ${REVIEW_TRIAL_BUDGET}`
      )
      continue
    }
    const seed =
      args === undefined
        ? 'missing'
        : numberPropertyOf(args, 'seed', consts, new Set())
    if (typeof seed !== 'number')
      problems.push(
        `${where(call)}: the ${tool} tool review must pass a literal seed (or a const that holds one)`
      )
  }
  return problems
}
