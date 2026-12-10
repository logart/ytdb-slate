import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { boundWorkerCodemodeSource, createWorkerCodemodeComponent } from "../extension/worker-codemode.ts";
import { WORKER_CODEMODE_DEADLINES, WORKER_CODEMODE_DEADLINE_GUIDANCE, WORKER_PREAMBLE } from "../extension/worker.ts";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";

const options = (code: string) => JSON.parse(code.split("\n")[0]!.slice("// @options:".length));
test("worker deadline rewrite keeps JSON semantics and all other options", () => {
  for (const prefix of ["", "// ordinary comment\n", "//@options: {}\n"]) {
    const source = `${prefix}text(1);`;
    const rewritten = boundWorkerCodemodeSource(source);
    assert.deepEqual(options(rewritten), { timeout_ms: 600000 });
    assert.equal(rewritten.slice(rewritten.indexOf("\n") + 1), source);
  }
  for (const whitespace of ["", " \t", "\uFEFF", "\u00A0"]) {
    for (const [declared, expected] of [["", 600000], [', "timeout_ms": 1', 1],
      [', "timeout_ms": 10800000', 10800000], [', "timeout_ms": 2147483647', 10800000],
      [', "timeout_ms": 1, "timeout_ms": 20000000', 10800000],
      [', "timeout_ms": 20000000, "timeout_ms": 1000', 1000], [', "timeout_ms": 1e4', 10000]] as const) {
      const rewritten = boundWorkerCodemodeSource(`${whitespace}// @options: {"max_output_tokens": 0${declared}}\r\ntext(1);`);
      assert.deepEqual(options(rewritten), { max_output_tokens: 0, timeout_ms: expected });
      assert.equal(rewritten.slice(rewritten.indexOf("\n")), "\ntext(1);");
    }
  }
  assert.deepEqual(options(boundWorkerCodemodeSource('// @options: {"unknown": true}\ntext(1);')), { unknown: true, timeout_ms: 600000 });
  assert.equal(boundWorkerCodemodeSource('// @options: {}'), '// @options: {"timeout_ms":600000}');
});

test("worker deadline rewrite rejects unreadable options and Pi-invalid timeouts", () => {
  for (const value of ['null', '[]', '1', '"x"', '{', '']) {
    assert.throws(() => boundWorkerCodemodeSource(`// @options: ${value}\ntext(1);`));
  }
  for (const timeout of [0, -1, 0.5, 2147483648, null, "600000", true, {}]) {
    assert.throws(() => boundWorkerCodemodeSource(`// @options: ${JSON.stringify({ timeout_ms: timeout })}\ntext(1);`), /positive integer/);
  }
});

test("worker hook blocks an unreadable deadline before execution", { timeout: 5000 }, async () => {
  let hook: ((event: ToolCallEvent) => unknown) | undefined;
  const pi = { registerTool() {}, on(name: string, handler: typeof hook) { if (name === 'tool_call') hook = handler; },
    getAllTools: () => [{ name: 'codemode', sourceInfo: { path: '<inline:slate-worker-codemode>' } }] } as unknown as ExtensionAPI;
  await createWorkerCodemodeComponent(() => {})(pi);
  for (const code of [42, '// @options: {\ntext(1);']) {
    const result = hook!({ toolName: 'codemode', toolCallId: 'test', input: { code } } as unknown as ToolCallEvent);
    assert.match(String((result as { reason: string }).reason), /could not set the codemode deadline/);
    assert.equal((result as { block: boolean }).block, true);
  }
});

test("worker deadline guidance and safety document use the owned constants", () => {
  const { defaultMinutes, maximumHours, suiteMinutes } = WORKER_CODEMODE_DEADLINES;
  assert.deepEqual(WORKER_CODEMODE_DEADLINES, { defaultMinutes: 10, maximumHours: 3, suiteMinutes: 60 });
  assert.ok(WORKER_PREAMBLE.includes(WORKER_CODEMODE_DEADLINE_GUIDANCE));
  assert.ok(WORKER_CODEMODE_DEADLINE_GUIDANCE.includes(`${defaultMinutes} minutes`));
  assert.ok(WORKER_CODEMODE_DEADLINE_GUIDANCE.includes(`${maximumHours} hour maximum`));
  assert.ok(WORKER_CODEMODE_DEADLINE_GUIDANCE.includes(`${suiteMinutes} minutes for a whole test suite`));
  const safety = readFileSync(new URL('../docs/safety-and-trust.md', import.meta.url), 'utf8');
  assert.ok(safety.includes(`The default is ${defaultMinutes} minutes and the maximum is ${maximumHours} hours.`));
  for (const text of [WORKER_CODEMODE_DEADLINE_GUIDANCE, safety]) assert.ok(text.includes('// @options: {"timeout_ms": N}'));
});
