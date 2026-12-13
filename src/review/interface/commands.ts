import type { z } from "zod";
import { CommandError } from "../../catalog/command.js";
import {
  addInput,
  listInput,
  listResult,
  resolveInput,
  type ReviewComments,
  writeResult,
} from "../application/comments.js";

type Scope = Parameters<ReviewComments["list"]>[1];

function parseInput<Input extends z.ZodType>(
  schema: Input,
  value: unknown,
): z.output<Input> {
  const input = schema.safeParse(value);
  if (!input.success)
    throw new CommandError("invalid-input", "Invalid comment input.");
  return input.data;
}

function command<
  Name extends string,
  Input extends z.ZodType,
  Result extends z.ZodType,
>(
  name: Name,
  description: string,
  effects: readonly ("read" | "write-project-files")[],
  inputSchema: Input,
  outputSchema: Result,
  execute: (input: z.output<Input>, scope: Scope) => Promise<z.input<Result>>,
) {
  return {
    name,
    description,
    effects,
    inputSchema,
    outputSchema,
    cli: {
      usage: `${name} --input-json <object|-> [--json]`,
      flags: { "input-json": { type: "string" as const } },
      json: true,
    },
    async run(value: unknown, scope: Scope) {
      return outputSchema.parse(
        await execute(parseInput(inputSchema, value), scope),
      );
    },
  };
}

function writeCommand<
  Name extends string,
  Input extends z.ZodType<Parameters<ReviewComments["prepare"]>[0]>,
>(name: Name, description: string, inputSchema: Input, review: ReviewComments) {
  return {
    ...command(
      name,
      description,
      ["write-project-files"],
      inputSchema,
      writeResult,
      review.write.bind(review),
    ),
    async prepare(value: unknown, scope: Scope) {
      return review.prepare(parseInput(inputSchema, value), scope);
    },
  };
}

export function reviewCommands(review: ReviewComments) {
  return {
    comments: command(
      "comments",
      "List frame comments",
      ["read"],
      listInput,
      listResult,
      review.list.bind(review),
    ),
    "comments-add": writeCommand(
      "comments-add",
      "Add a frame comment",
      addInput,
      review,
    ),
    "comments-resolve": writeCommand(
      "comments-resolve",
      "Resolve a frame comment with a note",
      resolveInput,
      review,
    ),
  };
}
