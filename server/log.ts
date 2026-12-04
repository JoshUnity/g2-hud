type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
/** False in the store build, where the code runs in a WebView: no process, so warnings and errors go to the console. */
const node = typeof process !== "undefined" && typeof process.stderr?.write === "function";
const threshold = order[(node ? (process.env.LOG_LEVEL as Level | undefined) : undefined) ?? "info"] ?? order.info;

function write(level: Level, message: string, fields?: Record<string, unknown>): void {
  if (order[level] < threshold) return;
  if (!node) {
    if (level === "warn" || level === "error") console[level](message, fields ?? "");
    return;
  }
  const suffix = fields ? " " + JSON.stringify(fields) : "";
  process.stderr.write(`${new Date().toISOString()} ${level.toUpperCase()} ${message}${suffix}\n`);
}

export const log = {
  debug: (message: string, fields?: Record<string, unknown>) => write("debug", message, fields),
  info: (message: string, fields?: Record<string, unknown>) => write("info", message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => write("warn", message, fields),
  error: (message: string, fields?: Record<string, unknown>) => write("error", message, fields),
};
