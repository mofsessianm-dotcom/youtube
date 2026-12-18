import { spawn } from "node:child_process";
import { FatalError, RetryableError, type LlmProvider, type LlmRequest, type LlmResponse } from "@tbbe/core";

/**
 * Experimental, for supervised runs only: uses the locally installed Claude Code in
 * headless mode on your own login instead of the metered API. Web search is left to
 * Claude Code's own tools. Verify the output format on your machine before relying on it.
 */
export class ClaudeCliProvider implements LlmProvider {
  readonly name = "claude-cli";

  constructor(private readonly binary = "claude") {}

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const prompt = [
      request.system ? `<instructions>\n${request.system}\n</instructions>` : "",
      ...request.messages.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`),
    ]
      .filter(Boolean)
      .join("\n\n");

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(this.binary, ["-p", prompt, "--output-format", "json", "--model", request.model], {
        stdio: ["ignore", "pipe", "pipe"],
        signal: request.signal,
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) =>
        reject((e as NodeJS.ErrnoException).code === "ENOENT" ? new FatalError("Claude Code is not installed") : e),
      );
      child.on("close", (code) =>
        code === 0 ? resolve(out) : reject(new RetryableError(`Claude Code exited with ${code}: ${err.slice(0, 500)}`)),
      );
    });

    let parsed: { result?: string; text?: string; usage?: { input_tokens?: number; output_tokens?: number } };
    try {
      parsed = JSON.parse(stdout);
    } catch {
      throw new FatalError("Claude Code did not return JSON output");
    }
    return {
      text: parsed.result ?? parsed.text ?? "",
      model: request.model,
      usage: {
        inputTokens: parsed.usage?.input_tokens ?? 0,
        outputTokens: parsed.usage?.output_tokens ?? 0,
        webSearchRequests: 0,
        webFetchRequests: 0,
      },
    };
  }
}
