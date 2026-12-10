import { createCodemodeExtension, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { SLATE_TOOL_NAMES } from "./worker-extensions.ts";
import { WORKER_CODEMODE_DEADLINES } from "./worker.ts";

export const WORKER_CODEMODE_COMPONENT_NAME = "slate-worker-codemode";
const OWNED_SOURCE = `<inline:${WORKER_CODEMODE_COMPONENT_NAME}>`;

const OPTIONS_PREFIX = "// @options:";
const MAXIMUM_TIMEOUT_MS = WORKER_CODEMODE_DEADLINES.maximumHours * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = WORKER_CODEMODE_DEADLINES.defaultMinutes * 60 * 1000;

/** Internal rewrite. Pi validates all remaining script options before execution. */
export function boundWorkerCodemodeSource(input: string, defaultTimeoutMs = DEFAULT_TIMEOUT_MS): string {
	const newline = input.indexOf("\n");
	const first = (newline < 0 ? input : input.slice(0, newline)).trimStart();
	let options: Record<string, unknown> = {};
	let body = `\n${input}`;
	if (first.startsWith(OPTIONS_PREFIX)) {
		const parsed: unknown = JSON.parse(first.slice(OPTIONS_PREFIX.length));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("Codemode options must be a JSON object.");
		}
		options = parsed as Record<string, unknown>;
		body = newline < 0 ? "" : input.slice(newline);
	}
	const declared = options.timeout_ms;
	if (declared !== undefined && (typeof declared !== "number" || !Number.isSafeInteger(declared)
		|| declared <= 0 || declared > 2_147_483_647)) {
		throw new Error("Codemode timeout_ms must be a positive integer up to 2147483647.");
	}
	options.timeout_ms = Math.min((declared as number | undefined) ?? defaultTimeoutMs, MAXIMUM_TIMEOUT_MS);
	return `${OPTIONS_PREFIX} ${JSON.stringify(options)}${body}`;
}

/** Internal worker component. The optional short default is a test seam. */
export function createWorkerCodemodeComponent(warn: (message: string) => void, testOnlyDefaultTimeoutMs = DEFAULT_TIMEOUT_MS): ExtensionFactory {
	return (pi) => {
		// Keep call identifiers for retained script call functions throughout this session.
		const codemodeCalls = new Set<string>();
		createCodemodeExtension({ mode: "on", models: false })(pi);
		pi.on("tool_call", (event) => {
			const nested = event.parentToolCallId !== undefined || event.toolCallId.startsWith("/");
			if (event.toolName === "codemode") {
				if (nested) return { block: true, reason: "Slate blocks nested codemode calls. Call tools from the current script." };
				const source = pi.getAllTools().find((tool) => tool.name === "codemode")?.sourceInfo.path;
				if (source !== OWNED_SOURCE) {
					const reason = "Slate blocked codemode because its registered tool is not owned by the worker component.";
					warn(`slate: ${reason}`);
					return { block: true, reason };
				}
				try {
					if (typeof event.input.code !== "string") throw new Error("Codemode code must be a string.");
					event.input.code = boundWorkerCodemodeSource(event.input.code, testOnlyDefaultTimeoutMs);
				} catch (error) {
					return { block: true, reason: `Slate could not set the codemode deadline: ${String(error)}` };
				}
				codemodeCalls.add(event.toolCallId);
			}
			if (!nested) return;
			if (SLATE_TOOL_NAMES.includes(event.toolName)) {
				return { block: true, reason: `Slate scripts cannot call the Slate tool "${event.toolName}".` };
			}
			const scriptCall = !event.parentToolCallId || codemodeCalls.has(event.parentToolCallId);
			if (scriptCall && !pi.getActiveTools().includes(event.toolName)) {
				return { block: true, reason: `Slate scripts cannot call inactive tool "${event.toolName}".` };
			}
			return undefined;
		});
	};
}
