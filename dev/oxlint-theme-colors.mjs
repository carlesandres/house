/**
 * Lint rule `theme/no-hard-coded-color`: every colour in the terminal interface comes from the
 * active theme (DESIGN.md §7.5), so this fails on one written in the code. `.oxlintrc.json` says
 * which folders it covers.
 */

const HEX = /(?:^|[^\w&])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])/i
const CSS_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]/i
/** Terminal escape codes that set a colour; resets and bold or italic are fine. */
const ESCAPE = /\u001b\[(?:\d*;)*(?:3[0-8]|4[0-8]|9[0-7]|10[0-7])[;m]/
/** A prop, key or variable that holds a colour: `fg`, `bg`, `selectionBg`, `borderColor`, `color`. */
const COLOR_NAME = /^(?:fg|bg|foreground|background)$|(?:Fg|Bg|colou?r)$/i
/** Lets whatever is underneath show through, so it is not a colour. */
const NO_COLOR = new Set(["transparent", ""])
const COLOR_FUNCTIONS = new Set(["parseColor", "hexToRgb", "hsvToRgb"])
/** OpenTUI's styled-text helpers, such as `red("x")` and `bgBlue("x")`. */
const COLOR_HELPER =
	/^(?:bg)?(?:bright)?(?:black|red|green|yellow|blue|magenta|cyan|white|gray|grey)$/i

const nameOf = (node) => {
	if (node?.type === "Identifier" || node?.type === "JSXIdentifier") return node.name
	if (node?.type === "Literal") return String(node.value)
	if (node?.type === "MemberExpression" && !node.computed) return nameOf(node.property)
	return ""
}

const isNumber = (node) =>
	node?.type === "Literal"
		? typeof node.value === "number"
		: node?.type === "UnaryExpression" || node?.type === "BinaryExpression"
			? isNumber(node.argument ?? node.left) && isNumber(node.argument ?? node.right)
			: false

const isLiteral = (node) =>
	isNumber(node) ||
	(node?.type === "Literal" && typeof node.value === "string") ||
	(node?.type === "TemplateLiteral" && node.expressions.length === 0)

/** The literals an expression can evaluate to, looking through `a ? b : c`, `a ?? b` and casts. */
const literalsIn = (node) => {
	switch (node?.type) {
		case "JSXExpressionContainer":
		case "TSAsExpression":
		case "TSSatisfiesExpression":
		case "TSNonNullExpression":
		case "ParenthesizedExpression":
			return literalsIn(node.expression)
		case "ConditionalExpression":
			return [...literalsIn(node.consequent), ...literalsIn(node.alternate)]
		case "LogicalExpression":
			return [...literalsIn(node.left), ...literalsIn(node.right)]
		default:
			return isLiteral(node) ? [node] : []
	}
}

const textOf = (node) =>
	node.type === "TemplateLiteral" ? node.quasis[0].value.cooked : node.value

const noHardCodedColor = {
	meta: {
		type: "problem",
		docs: { description: "Colours in the terminal interface come from the active theme." },
		schema: [],
	},
	create(context) {
		const reported = new Set()
		const report = (node) => {
			const key = node.range?.join() ?? `${node.start}`
			if (reported.has(key)) return
			reported.add(key)
			context.report({
				node,
				message:
					"Hard-coded colour. Read a token of the active theme instead: see `colors` in apps/house/src/theme/colors.ts and DESIGN.md §7.5.",
			})
		}
		const checkText = (node, text) => {
			if (HEX.test(text) || CSS_FUNCTION.test(text) || ESCAPE.test(text)) report(node)
		}
		/** `value` is given to something whose name says it holds a colour. */
		const checkNamed = (name, value) => {
			if (!COLOR_NAME.test(name)) return
			for (const node of literalsIn(value)) if (!NO_COLOR.has(textOf(node))) report(node)
		}
		return {
			Literal: (node) => {
				if (typeof node.value === "string") checkText(node, node.value)
			},
			TemplateElement: (node) => checkText(node, node.value.cooked ?? node.value.raw),
			Property: (node) => checkNamed(nameOf(node.key), node.value),
			PropertyDefinition: (node) => checkNamed(nameOf(node.key), node.value),
			JSXAttribute: (node) => checkNamed(nameOf(node.name), node.value),
			VariableDeclarator: (node) => checkNamed(nameOf(node.id), node.init),
			AssignmentPattern: (node) => checkNamed(nameOf(node.left), node.right),
			AssignmentExpression: (node) => checkNamed(nameOf(node.left), node.right),
			CallExpression: (node) => {
				const { callee } = node
				// OpenTUI's styled-text helpers, as in `fg("red")("x")`.
				const helper = nameOf(callee)
				if (helper === "fg" || helper === "bg") return checkNamed(helper, node.arguments[0])
				const onRgba = callee.type === "MemberExpression" && nameOf(callee.object) === "RGBA"
				if (!onRgba && !COLOR_FUNCTIONS.has(nameOf(callee))) return
				const color = node.arguments.slice(0, 3)
				if (color.length > 0 && color.every(isLiteral)) report(node)
			},
			ImportSpecifier: (node) => {
				const from = node.parent?.source?.value ?? ""
				if (from.startsWith("@opentui/") && COLOR_HELPER.test(nameOf(node.imported))) report(node)
			},
		}
	},
}

export default {
	meta: { name: "theme" },
	rules: { "no-hard-coded-color": noHardCodedColor },
}
