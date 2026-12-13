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
	/(?:colou?rs?$|^(?:palette|fill|stroke|background|border(?:top|right|bottom|left)?|outline|(?:box|text)?shadow)$)/i;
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

function isGlobal(value: unknown, name: string) {
	if (!isSyntaxNode(value)) return false;
	return (
		(value.type === "Identifier" && value.name === name) ||
		(value.type === "MemberExpression" &&
			propertyName(value.property, value.computed) === name &&
			globalObjects.has(syntaxName(value.object) ?? ""))
	);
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
		visit(program);
		return true; // Stop after parsing, before webpack expects a module and compilation.
	});
	parser.parse(code, { source: code } as Parameters<typeof parser.parse>[1]);

	function visit(
		value: unknown,
		parent?: SyntaxNode,
		colorValue = false,
	): void {
		if (Array.isArray(value)) {
			for (const child of value) visit(child, parent, colorValue);
			return;
		}
		if (!isSyntaxNode(value)) return;
		let message: string | undefined;
		if (
			isGlobal(value, "Date") &&
			!(parent?.type === "MemberExpression" && parent.property === value) &&
			!(parent?.type === "Property" && parent.key === value)
		) {
			message = "Use the frame clock instead of Date.";
		}
		if (
			value.type === "MemberExpression" &&
			isGlobal(value.object, "Math") &&
			propertyName(value.property, value.computed) === "random"
		) {
			message = "Use seeded randomness instead of Math.random.";
		}
		if (
			value.type === "VariableDeclarator" &&
			isGlobal(value.init, "Math") &&
			isSyntaxNode(value.id) &&
			value.id.type === "ObjectPattern" &&
			Array.isArray(value.id.properties) &&
			value.id.properties.some(
				(property: unknown) =>
					isSyntaxNode(property) &&
					property.type === "Property" &&
					propertyName(property.key, property.computed) === "random",
			)
		) {
			message = "Use seeded randomness instead of Math.random.";
		}
		const start = value.loc?.start;
		const origin = start && sourceMap.findEntry(start.line - 1, start.column);
		if (colorValue) {
			const text = literalText(value);
			if (
				(text !== undefined && hasHardCodedColor(text)) ||
				(value.type === "Literal" &&
					typeof value.value === "number" &&
					origin &&
					"originalLine" in origin &&
					/^0x[\da-f]{1,6}\b/i.test(
						lines[origin.originalLine]?.slice(origin.originalColumn) ?? "",
					))
			) {
				message = "Use a theme token for colors.";
			}
		}
		if (message) {
			const line =
				origin && "originalLine" in origin ? `:${origin.originalLine + 1}` : "";
			throw new RenderError(
				"check-failed",
				`${relativePath}${line} ${message}`,
			);
		}

		for (const [field, child] of Object.entries(value)) {
			const key =
				value.type === "Property" && field === "value"
					? value.key
					: value.type === "VariableDeclarator" && field === "init"
						? value.id
						: value.type === "AssignmentPattern" && field === "right"
							? value.left
							: undefined;
			const isColor =
				colorProperty.test(syntaxName(key) ?? "") ||
				(colorValue &&
					((value.type === "ConditionalExpression" &&
						(field === "consequent" || field === "alternate")) ||
						value.type === "LogicalExpression" ||
						value.type === "ArrayExpression" ||
						(value.type === "TemplateLiteral" && field === "quasis")));
			visit(child, value, isColor);
		}
	}
}
