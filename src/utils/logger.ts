import { config } from "./config";

type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

class Logger {
  private level: number;
  private module: string;

  constructor(module: string) {
    this.module = module;
    this.level = LOG_LEVELS[config.logLevel as LogLevel] || 1;
  }

  private format(level: string, msg: string, data?: unknown): string {
    const ts = new Date().toISOString();
    const base = `[${ts}] [${level.toUpperCase()}] [${this.module}] ${msg}`;
    if (data !== undefined) {
      return `${base} ${JSON.stringify(data)}`;
    }
    return base;
  }

  debug(msg: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.debug) {
      console.log(this.format("debug", msg, data));
    }
  }

  info(msg: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.info) {
      console.log(this.format("info", msg, data));
    }
  }

  warn(msg: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.warn) {
      console.warn(this.format("warn", msg, data));
    }
  }

  error(msg: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.error) {
      console.error(this.format("error", msg, data));
    }
  }
}

export function createLogger(module: string): Logger {
  return new Logger(module);
}
