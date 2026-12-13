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
	/(?:color|^(?:fill|stroke|background|border|outline|shadow)$)/i;
const colorLiteral =
	/(?:^|[\s,(])#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})(?=$|[\s,;)]|\s*!important)|\b(?:rgba?|hsla?|hwb|(?:ok)?(?:lab|lch)|color)\([^()]+\)/i;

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

function syntaxName(value: unknown): string | undefined {
	if (!isSyntaxNode(value)) return;
	if (value.type === "Identifier" && typeof value.name === "string")
		return value.name;
	if (value.type === "Literal" && typeof value.value === "string")
		return value.value;
}

export async function checkSceneSource(
	absolutePath: string,
	relativePath: string,
) {
	const { BundlerInternals, webpack } = await import("@remotion/bundler");
	const source = await readFile(absolutePath, "utf8");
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

	function visit(value: unknown, parent?: SyntaxNode): void {
		if (Array.isArray(value)) {
			for (const child of value) visit(child, parent);
			return;
		}
		if (!isSyntaxNode(value)) return;
		let message: string | undefined;
		if (value.type === "Identifier" && value.name === "Date") {
			message = "Use the frame clock instead of Date.";
		}
		if (value.type === "MemberExpression") {
			const name = syntaxName(value.property);
			const receiver = value.object;
			if (name === "Date" && syntaxName(receiver) === "globalThis") {
				message = "Use the frame clock instead of Date.";
			}
			if (
				name === "random" &&
				(syntaxName(receiver) === "Math" ||
					(isSyntaxNode(receiver) &&
						receiver.type === "MemberExpression" &&
						syntaxName(receiver.object) === "globalThis" &&
						syntaxName(receiver.property) === "Math"))
			) {
				message = "Use seeded randomness instead of Math.random.";
			}
		}
		if (value.type === "Literal") {
			const key =
				parent?.type === "Property" && parent.value === value
					? parent.key
					: parent?.type === "VariableDeclarator"
						? parent.id
						: undefined;
			const colorContext = colorProperty.test(syntaxName(key) ?? "");
			if (
				(typeof value.value === "string" &&
					(colorLiteral.test(value.value.replace(/\burl\([^)]*\)/gi, "")) ||
						(colorContext &&
							colorNames.has(value.value.trim().toLowerCase())))) ||
				(typeof value.value === "number" && colorContext)
			) {
				message = "Use a theme token for colors.";
			}
		}
		if (message) {
			const start = value.loc?.start;
			const origin = start && sourceMap.findEntry(start.line - 1, start.column);
			const line =
				origin && "originalLine" in origin ? `:${origin.originalLine + 1}` : "";
			throw new RenderError(
				"check-failed",
				`${relativePath}${line} ${message}`,
			);
		}
		for (const child of Object.values(value)) visit(child, value);
	}
}
