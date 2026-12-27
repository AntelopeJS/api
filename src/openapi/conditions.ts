import ts from "typescript";

import { bareExpression } from "./source-code";
import { truthOf, type Value } from "./values";

type Evaluate = (expression: ts.Expression) => Value | undefined;

/** Whether a condition is true or false for every request, or undefined when it depends on one. */
export function truthOfCondition(
  condition: ts.Expression,
  evaluate: Evaluate,
): boolean | undefined {
  const bare = bareExpression(condition);
  if (
    ts.isPrefixUnaryExpression(bare) &&
    bare.operator === ts.SyntaxKind.ExclamationToken
  ) {
    const inner = truthOfCondition(bare.operand, evaluate);
    return inner === undefined ? undefined : !inner;
  }
  const operator = ts.isBinaryExpression(bare)
    ? bare.operatorToken.kind
    : undefined;
  if (
    ts.isBinaryExpression(bare) &&
    (operator === ts.SyntaxKind.AmpersandAmpersandToken ||
      operator === ts.SyntaxKind.BarBarToken)
  ) {
    const decisive = operator === ts.SyntaxKind.BarBarToken;
    const sides = [bare.left, bare.right].map((side) =>
      truthOfCondition(side, evaluate),
    );
    if (sides.includes(decisive)) {
      return decisive;
    }
    return sides.includes(undefined) ? undefined : !decisive;
  }
  return truthOf(evaluate(bare));
}

/** What `left ?? right` or `left || right` gives. */
export function valueOfFallback(
  { left, operatorToken, right }: ts.BinaryExpression,
  evaluate: Evaluate,
): Array<Value | undefined> {
  const first = evaluate(left);
  if (first?.kind === "absent") {
    return [evaluate(right)];
  }
  const isKept =
    first?.kind === "literals" &&
    (operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      truthOf(first) === true);
  return isKept ? [first] : [first, evaluate(right)];
}

/** The text, number or boolean a literal writes. */
export function literalOf(expression: ts.Expression): Value | undefined {
  if (ts.isStringLiteralLike(expression)) {
    return { kind: "literals", values: [expression.text] };
  }
  if (ts.isNumericLiteral(expression)) {
    return { kind: "literals", values: [Number(expression.text)] };
  }
  const isTrue = expression.kind === ts.SyntaxKind.TrueKeyword;
  return isTrue || expression.kind === ts.SyntaxKind.FalseKeyword
    ? { kind: "literals", values: [isTrue] }
    : undefined;
}

/** A text made of parts that are each known. */
export function textOfTemplate(
  template: ts.TemplateExpression,
  evaluate: Evaluate,
): Value | undefined {
  let texts = [template.head.text];
  for (const { expression, literal } of template.templateSpans) {
    const part = evaluate(expression);
    if (part?.kind !== "literals") {
      return undefined;
    }
    texts = texts.flatMap((text) =>
      part.values.map((value) => `${text}${value}${literal.text}`),
    );
  }
  return { kind: "literals", values: texts };
}

/** Every expression a function body returns, `undefined` for a bare `return` or an end the code can reach. */
export function returnedBy(body: ts.Block): Array<ts.Expression | undefined> {
  const returned: Array<ts.Expression | undefined> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) {
      returned.push(node.expression);
    } else if (!ts.isFunctionLike(node)) {
      ts.forEachChild(node, visit);
    }
  };
  visit(body);
  const last = body.statements[body.statements.length - 1];
  const isEnded =
    last && (ts.isReturnStatement(last) || ts.isThrowStatement(last));
  return isEnded ? returned : [...returned, undefined];
}
