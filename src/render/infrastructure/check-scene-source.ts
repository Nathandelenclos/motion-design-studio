import { readFile } from "node:fs/promises";
import { SourceMap } from "node:module";
import { RenderError } from "../application/ports/video-renderer.js";

const colorNames = new Set(
	`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet
  brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan
  darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen
  darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey
  darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite
  forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue
  lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon
  lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen
  linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
  mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream
  mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod
  palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple
  rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna
  silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato
  turquoise violet wheat white whitesmoke yellow yellowgreen`.split(/\s+/),
);
const colorProperty =
	/(?:colou?rs?$|^(?:palette|fill|stroke|background(?:-?image)?|border(?:-?image|top|right|bottom|left)?|outline|(?:box|text)?shadow)$)/i;
const colorLiteral =
	/(?:^|[\s,(])#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})(?=$|[\s,;)]|!important)|\b(?:rgba?|hsla?|hwb|(?:ok)?(?:lab|lch))\(\s*[-+.\d]|\bcolor\(\s*[a-z-]+\s+[-+.\d]/i;
const globalObjects = new Set(["globalThis", "window", "self"]);

type SyntaxNode = {
	type: string;
	loc?: { start: { line: number; column: number } };
	[key: string]: unknown;
};

function isSyntaxNode(value: unknown): value is SyntaxNode {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string"
	);
}

function literalText(node: SyntaxNode): string | undefined {
	if (node.type === "Literal" && typeof node.value === "string")
		return node.value;
	if (
		node.type === "TemplateElement" &&
		typeof node.value === "object" &&
		node.value !== null &&
		"cooked" in node.value &&
		typeof node.value.cooked === "string"
	) {
		return node.value.cooked;
	}
}

function syntaxName(value: unknown): string | undefined {
	if (!isSyntaxNode(value)) return;
	if (value.type === "Identifier" && typeof value.name === "string")
		return value.name;
	if (
		value.type === "TemplateLiteral" &&
		Array.isArray(value.quasis) &&
		value.quasis.length === 1
	) {
		const [part] = value.quasis;
		if (isSyntaxNode(part)) return literalText(part);
	}
	return literalText(value);
}

function propertyName(
	property: unknown,
	computed: unknown,
): string | undefined {
	if (computed && isSyntaxNode(property) && property.type === "Identifier")
		return;
	return syntaxName(property);
}

function hasHardCodedColor(text: string) {
	const value = text
		.toLowerCase()
		.replace(/\burl\([^)]*\)|\bvar\(\s*--[\w-]+/g, "");
	return (
		colorLiteral.test(value) ||
		(value.match(/[a-z]+/g) ?? []).some((word) => colorNames.has(word))
	);
}

export async function checkSceneSource(
	absolutePath: string,
	relativePath: string,
) {
	const { BundlerInternals, webpack } = await import("@remotion/bundler");
	const source = await readFile(absolutePath, "utf8");
	const lines = source.split(/\r\n|[\r\n\u2028\u2029]/);
	const { code, map } = await BundlerInternals.esbuild
		.transform(source, {
			loader: "tsx",
			sourcefile: relativePath,
			sourcemap: "external",
			sourcesContent: false,
		})
		.catch((error: { errors?: { location?: { line: number } }[] }) => {
			const line = error.errors?.[0]?.location?.line;
			throw new RenderError(
				"check-failed",
				`${relativePath}${line ? `:${line}` : ""} Could not parse the scene source.`,
			);
		});

	const sourceMap = new SourceMap(JSON.parse(map));
	const parser = new webpack.javascript.JavascriptParser("module");
	parser.hooks.program.tap("MotionDesignStudioCheck", (program) => {
		index(program, { names: new Map() });
		inspect(program);
		return true; // Stop after parsing, before webpack expects a module and compilation.
	});

	const scopes = new WeakMap<SyntaxNode, Scope>();
	const declared = new WeakMap<SyntaxNode, Binding>();
	parser.parse(code, { source: code } as Parameters<typeof parser.parse>[1]);

	function originOf(value: SyntaxNode) {
		const start = value.loc?.start;
		const origin = start && sourceMap.findEntry(start.line - 1, start.column);
		return origin && "originalLine" in origin ? origin : undefined;
	}

	function report(value: SyntaxNode, message: string): never {
		const origin = originOf(value);
		const line = origin ? `:${origin.originalLine + 1}` : "";
		throw new RenderError("check-failed", `${relativePath}${line} ${message}`);
	}

	function bind(
		pattern: unknown,
		scope: Scope,
		initial?: SyntaxNode,
		members: readonly string[] = [],
	) {
		if (!isSyntaxNode(pattern)) return;
		if (pattern.type === "Identifier" && typeof pattern.name === "string") {
			const binding = { initial, members };
			scope.names.set(pattern.name, binding);
			declared.set(pattern, binding);
		} else if (
			pattern.type === "ObjectPattern" &&
			Array.isArray(pattern.properties)
		) {
			for (const property of pattern.properties) {
				if (!isSyntaxNode(property)) continue;
				const key = propertyName(property.key, property.computed);
				if (property.type === "Property")
					bind(property.value, scope, key === undefined ? undefined : initial, [
						...members,
						key ?? "",
					]);
				if (property.type === "RestElement") bind(property.argument, scope);
			}
		} else if (
			pattern.type === "ArrayPattern" &&
			Array.isArray(pattern.elements)
		) {
			for (const [index, element] of pattern.elements.entries())
				bind(element, scope, initial, [...members, String(index)]);
		} else if (pattern.type === "AssignmentPattern") {
			bind(pattern.left, scope);
		} else if (pattern.type === "RestElement") {
			bind(pattern.argument, scope);
		}
	}

	function index(
		value: unknown,
		parent: Scope,
		varScope = parent,
		declarationKind?: unknown,
	) {
		if (!isSyntaxNode(value)) return;
		if (
			value.type === "FunctionDeclaration" ||
			value.type === "ClassDeclaration"
		)
			bind(value.id, parent);
		const isFunction =
			value.type === "FunctionDeclaration" ||
			value.type === "FunctionExpression" ||
			value.type === "ArrowFunctionExpression";
		const scope =
			isFunction || blockScopes.has(value.type)
				? { names: new Map<string, Binding>(), parent }
				: parent;
		if (isFunction) {
			varScope = scope;
			if (value.type === "FunctionExpression") bind(value.id, scope);
			if (Array.isArray(value.params))
				for (const param of value.params) bind(param, scope);
		}
		if (value.type === "CatchClause") bind(value.param, scope);
		if (value.type === "ClassExpression") bind(value.id, scope);
		if (value.type.startsWith("Import") && "local" in value)
			bind(value.local, scope);
		if (value.type === "VariableDeclarator") {
			bind(
				value.id,
				declarationKind === "var" ? varScope : scope,
				declarationKind === "const" && isSyntaxNode(value.init)
					? value.init
					: undefined,
			);
		}
		scopes.set(value, scope);
		for (const [, child] of children(value))
			index(child, scope, varScope, value.kind);
	}

	function bindingOf(value: SyntaxNode): Binding | undefined {
		if (value.type !== "Identifier" || typeof value.name !== "string") return;
		for (let scope = scopes.get(value); scope; scope = scope.parent) {
			const binding = scope.names.get(value.name);
			if (binding) return binding;
		}
	}

	function globalValue(
		value: unknown,
		seen = new Set<Binding>(),
	): GlobalValue | undefined {
		if (!isSyntaxNode(value)) return;
		if (value.type === "MemberExpression") {
			return globalMember(
				globalValue(value.object, seen),
				propertyName(value.property, value.computed),
			);
		}
		if (value.type !== "Identifier" || typeof value.name !== "string") return;
		const binding = bindingOf(value);
		if (binding) {
			if (!binding.initial || seen.has(binding)) return;
			seen.add(binding);
			return binding.members.reduce<GlobalValue | undefined>(
				globalMember,
				globalValue(binding.initial, seen),
			);
		}
		if (globalObjects.has(value.name)) return "global";
		if (value.name === "Math") return "math";
		if (value.name === "Date") return "date";
	}

	function colorAt(
		value: SyntaxNode,
		seen = new Set<Binding>(),
	): SyntaxNode | undefined {
		const binding = bindingOf(value);
		if (
			binding?.initial &&
			binding.members.length === 0 &&
			!seen.has(binding)
		) {
			seen.add(binding);
			return colorAt(binding.initial, seen);
		}
		const literal = literalText(value);
		if (literal !== undefined && hasHardCodedColor(literal)) return value;
		if (value.type === "Literal" && typeof value.value === "number") {
			const origin = originOf(value);
			if (
				origin &&
				/^0x[\da-f]{1,6}\b/i.test(
					lines[origin.originalLine]?.slice(origin.originalColumn) ?? "",
				)
			)
				return value;
		}
		for (const [field, child] of children(value)) {
			const container =
				value.type === "ArrayExpression" ||
				value.type === "LogicalExpression" ||
				(value.type === "ConditionalExpression" && field !== "test") ||
				(value.type === "TemplateLiteral" && field === "quasis");
			if (!container) continue;
			const color = colorAt(child, seen);
			if (color) return color;
		}
	}

	function inspect(value: unknown, parent?: SyntaxNode, field?: string) {
		if (!isSyntaxNode(value)) return;
		const binding = declared.get(value);
		const isName =
			parent &&
			((field === "key" && !parent.computed) ||
				(parent.type === "MemberExpression" &&
					field === "property" &&
					!parent.computed) ||
				field === "label" ||
				parent.type.endsWith("Specifier"));
		if (
			!isName &&
			(!binding || binding.members.length > 0) &&
			parent?.type !== "ObjectPattern"
		) {
			const global = globalValue(value);
			if (global === "date")
				report(value, "Use the frame clock instead of Date.");
			if (global === "random")
				report(value, "Use seeded randomness instead of Math.random.");
		}
		const colorName =
			parent?.type === "Property" && field === "value"
				? parent.key
				: parent?.type === "VariableDeclarator" && field === "init"
					? parent.id
					: parent?.type === "AssignmentPattern" && field === "right"
						? parent.left
						: undefined;
		if (colorProperty.test(syntaxName(colorName) ?? "")) {
			const color = colorAt(value);
			if (color) report(color, "Use a theme token for colors.");
		}
		for (const [key, child] of children(value)) inspect(child, value, key);
	}
}

type Binding = { initial?: SyntaxNode; members: readonly string[] };
type Scope = { names: Map<string, Binding>; parent?: Scope };
type GlobalValue = "global" | "math" | "date" | "random";
const blockScopes = new Set([
	"BlockStatement",
	"CatchClause",
	"ClassExpression",
	"ForStatement",
	"ForInStatement",
	"ForOfStatement",
	"SwitchStatement",
]);

function globalMember(
	receiver: GlobalValue | undefined,
	member: string | undefined,
): GlobalValue | undefined {
	if (receiver === "math" && member === "random") return "random";
	if (receiver === "global" && member === "Math") return "math";
	if (receiver === "global" && member === "Date") return "date";
}

function* children(node: SyntaxNode): Iterable<[string, SyntaxNode]> {
	for (const [key, value] of Object.entries(node)) {
		if (Array.isArray(value)) {
			for (const child of value) if (isSyntaxNode(child)) yield [key, child];
		} else if (isSyntaxNode(value)) yield [key, value];
	}
}
