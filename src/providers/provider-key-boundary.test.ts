import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("keeps credential revelation inside the provider transports", () => {
	const source = resolve(import.meta.dirname, "..");
	const allowed = new Set([
		"providers/infrastructure/guarded-elevenlabs-transport.ts",
		"providers/infrastructure/guarded-openai-realtime.ts",
	]);
	const revealAccess: string[] = [];
	for (const entry of readdirSync(source, {
		withFileTypes: true,
		recursive: true,
	})) {
		if (
			!entry.isFile() ||
			!/\.[cm]?tsx?$/.test(entry.name) ||
			entry.name.endsWith(".test.ts")
		)
			continue;
		const path = resolve(entry.parentPath, entry.name);
		const location = relative(source, path).replaceAll("\\", "/");
		const parsed = ts.createSourceFile(
			location,
			readFileSync(path, "utf8"),
			ts.ScriptTarget.Latest,
			true,
		);
		function visit(node: ts.Node) {
			if (
				(ts.isPropertyAccessExpression(node) && node.name.text === "reveal") ||
				(ts.isElementAccessExpression(node) &&
					ts.isStringLiteral(node.argumentExpression) &&
					node.argumentExpression.text === "reveal")
			) {
				revealAccess.push(location);
			}
			ts.forEachChild(node, visit);
		}
		visit(parsed);
	}
	expect(new Set(revealAccess)).toEqual(allowed);
});

it("refuses direct global network access under Vitest", () => {
	expect(() => fetch("https://example.invalid")).toThrow("synthetic fetch");
	expect(() => new WebSocket("wss://example.invalid")).toThrow(
		"synthetic WebSocket",
	);
});
