import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_PREFERENCES, sanitizePreferences } from "@/lib/app-preferences";
import { evaluateExpression, formatCalculatorNumber, parseCsv, summarizeRows, validateReadOnlySql } from "@/lib/data-tools";
import { availableSearchApiTools, isFirecrawlBaseConfigured, resolveFirecrawlBaseUrl } from "@/lib/research-tools";

// data-tools imports the DB module for project-file lookup; the pure helpers
// exercised here do not need it.
vi.mock("@/db", () => ({ db: {} }));

describe("calculator", () => {
  it("honors operator precedence and parentheses", () => {
    expect(evaluateExpression("2 + 3 * 4")).toBe(14);
    expect(evaluateExpression("(2 + 3) * 4")).toBe(20);
    expect(evaluateExpression("10 / 4")).toBe(2.5);
    expect(evaluateExpression("10 % 3")).toBe(1);
  });

  it("evaluates powers right-associatively and unary signs", () => {
    expect(evaluateExpression("2 ^ 3 ^ 2")).toBe(512);
    expect(evaluateExpression("-5 + 2")).toBe(-3);
    expect(evaluateExpression("2 * -3")).toBe(-6);
  });

  it("supports functions and constants", () => {
    expect(evaluateExpression("sqrt(144)")).toBe(12);
    expect(evaluateExpression("min(3, 1, 2)")).toBe(1);
    expect(evaluateExpression("max(3, 1, 2)")).toBe(3);
    expect(evaluateExpression("abs(-7)")).toBe(7);
    expect(evaluateExpression("round(2.567, 2)")).toBe(2.57);
    expect(evaluateExpression("floor(2.9) + ceil(2.1)")).toBe(5);
    expect(evaluateExpression("pow(2, 10)")).toBe(1024);
    expect(formatCalculatorNumber(evaluateExpression("pi"))).toBe("3.14159265359");
    expect(evaluateExpression("e")).toBeCloseTo(Math.E);
  });

  it("rejects division/modulo by zero and malformed input", () => {
    expect(() => evaluateExpression("1 / 0")).toThrow(/Division by zero/);
    expect(() => evaluateExpression("1 % 0")).toThrow(/Modulo by zero/);
    expect(() => evaluateExpression("foo(1)")).toThrow(/Unknown function/);
    expect(() => evaluateExpression("bar")).toThrow(/Unknown name/);
    expect(() => evaluateExpression("2 +")).toThrow();
    expect(() => evaluateExpression("2 2")).toThrow(/Unexpected/);
    expect(() => evaluateExpression("sqrt()")).toThrow(/sqrt expects/);
    expect(() => evaluateExpression("1; 2")).toThrow(/Unexpected character/);
    expect(() => evaluateExpression("")).toThrow(/empty/);
  });

  it("formats numbers without float noise", () => {
    expect(formatCalculatorNumber(evaluateExpression("0.1 + 0.2"))).toBe("0.3");
    expect(formatCalculatorNumber(42)).toBe("42");
  });
});

describe("CSV parsing", () => {
  it("parses simple rows and CRLF", () => {
    expect(parseCsv("a,b,c\r\n1,2,3\r\n")).toEqual([["a", "b", "c"], ["1", "2", "3"]]);
  });

  it("handles quoted commas, escaped quotes, and embedded newlines", () => {
    const text = 'name,note\n"Ana, B","say ""hi""\nthen bye"\nBob,plain';
    expect(parseCsv(text)).toEqual([
      ["name", "note"],
      ["Ana, B", 'say "hi"\nthen bye'],
      ["Bob", "plain"],
    ]);
  });

  it("rejects unterminated quoted fields", () => {
    expect(() => parseCsv('a,b\n"unterminated')).toThrow(/quoted field/);
  });
});

describe("table summarization", () => {
  it("reports numeric stats, distinct counts, and a preview", () => {
    const report = summarizeRows([
      { city: "Dhaka", temp: 30 },
      { city: "Sylhet", temp: 26 },
      { city: "Dhaka", temp: 34 },
    ], "weather.csv");
    expect(report).toContain("Table: weather.csv");
    expect(report).toContain("Rows: 3");
    expect(report).toContain("temp (number): count=3, min=26, max=34, sum=90, mean=30, median=30, distinct=3");
    expect(report).toContain("city (text): count=3, distinct=2");
    expect(report).toContain('"city":"Dhaka"');
  });

  it("infers numbers from numeric strings with currency/commas", () => {
    const report = summarizeRows([{ price: "$1,200" }, { price: "800" }], "sales.csv");
    expect(report).toContain("price (number): count=2, min=800, max=1200, sum=2000, mean=1000, median=1000");
  });
});

describe("read-only SQL validation", () => {
  it("accepts plain SELECT and WITH ... SELECT, stripping a trailing semicolon", () => {
    expect(validateReadOnlySql("SELECT * FROM users;")).toBe("SELECT * FROM users");
    expect(validateReadOnlySql("with t as (select 1 as x) select * from t")).toContain("select * from t");
    expect(validateReadOnlySql("SELECT * FROM t WHERE note = 'delete me; drop it'")).toContain("delete me");
  });

  it("rejects writes, DDL, multiple statements, and INTO", () => {
    expect(() => validateReadOnlySql("DELETE FROM users")).toThrow(/Only SELECT/);
    expect(() => validateReadOnlySql("UPDATE users SET admin = true")).toThrow(/Only SELECT/);
    expect(() => validateReadOnlySql("SELECT 1; DROP TABLE users")).toThrow(/single SQL statement/);
    expect(() => validateReadOnlySql("SELECT * INTO backup FROM users")).toThrow(/INTO/);
    expect(() => validateReadOnlySql("WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x")).toThrow(/DELETE/);
    expect(() => validateReadOnlySql("".trim())).toThrow(/requires/);
  });

  it("rejects dangerous keywords hidden after comments", () => {
    expect(() => validateReadOnlySql("SELECT 1 -- harmless\n; DELETE FROM t")).toThrow(/single SQL statement/);
    expect(() => validateReadOnlySql("SELECT set_config('x','y',false)")).toThrow(/SET/);
  });
});

describe("new capability preferences", () => {
  it("defaults data tools on and SQL/voice/search-API tools off", () => {
    expect(DEFAULT_APP_PREFERENCES.dataTools).toBe(true);
    expect(DEFAULT_APP_PREFERENCES.searchApiTools).toBe(false);
    expect(DEFAULT_APP_PREFERENCES.voiceTools).toBe(false);
    expect(DEFAULT_APP_PREFERENCES.sqlTools).toBe(false);
    expect(DEFAULT_APP_PREFERENCES.braveApiKey).toBe("");
    expect(DEFAULT_APP_PREFERENCES.searxngUrl).toBe("");
  });

  it("sanitizes the new API keys like the Exa key", () => {
    const next = sanitizePreferences(
      { braveApiKey: "  abc123  ", tavilyApiKey: "has space", elevenLabsApiKey: "key-1" },
      DEFAULT_APP_PREFERENCES,
    );
    expect(next.braveApiKey).toBe("abc123");
    expect(next.tavilyApiKey).toBe("");
    expect(next.elevenLabsApiKey).toBe("key-1");
  });

  it("validates the SearXNG URL and SQL connection string shapes", () => {
    const ok = sanitizePreferences(
      { searxngUrl: "https://search.example.com/", sqlConnectionString: "postgresql://u:p@db.local:5432/app" },
      DEFAULT_APP_PREFERENCES,
    );
    expect(ok.searxngUrl).toBe("https://search.example.com");
    expect(ok.sqlConnectionString).toBe("postgresql://u:p@db.local:5432/app");
    const bad = sanitizePreferences(
      { searxngUrl: "not a url", sqlConnectionString: "mysql://u:p@host/db" },
      DEFAULT_APP_PREFERENCES,
    );
    expect(bad.searxngUrl).toBe("");
    expect(bad.sqlConnectionString).toBe("");
  });

  it("round-trips the new boolean toggles", () => {
    const next = sanitizePreferences({ dataTools: false, searchApiTools: true, voiceTools: true, sqlTools: true }, DEFAULT_APP_PREFERENCES);
    expect(next.dataTools).toBe(false);
    expect(next.searchApiTools).toBe(true);
    expect(next.voiceTools).toBe(true);
    expect(next.sqlTools).toBe(true);
  });
});

describe("self-hosted Firecrawl base URL", () => {
  const savedEnv = process.env.FIRECRAWL_BASE_URL;
  const withEnv = (value: string | undefined, run: () => void) => {
    if (value === undefined) delete process.env.FIRECRAWL_BASE_URL;
    else process.env.FIRECRAWL_BASE_URL = value;
    try {
      run();
    } finally {
      if (savedEnv === undefined) delete process.env.FIRECRAWL_BASE_URL;
      else process.env.FIRECRAWL_BASE_URL = savedEnv;
    }
  };

  it("sanitizes the base URL (trailing slash stripped, bad scheme dropped, empty clears)", () => {
    const ok = sanitizePreferences({ firecrawlBaseUrl: "http://localhost:3002/" }, DEFAULT_APP_PREFERENCES);
    expect(ok.firecrawlBaseUrl).toBe("http://localhost:3002");
    const bad = sanitizePreferences({ firecrawlBaseUrl: "ftp://example.com" }, DEFAULT_APP_PREFERENCES);
    expect(bad.firecrawlBaseUrl).toBe("");
    const cleared = sanitizePreferences({ firecrawlBaseUrl: "" }, { ...DEFAULT_APP_PREFERENCES, firecrawlBaseUrl: "http://localhost:3002" });
    expect(cleared.firecrawlBaseUrl).toBe("");
  });

  it("resolves cloud by default, then preference, then env", () => {
    const base = { ...DEFAULT_APP_PREFERENCES };
    withEnv(undefined, () => {
      expect(resolveFirecrawlBaseUrl(base)).toBe("https://api.firecrawl.dev");
      expect(isFirecrawlBaseConfigured(base)).toBe(false);
      const withPref = { ...base, firecrawlBaseUrl: "http://localhost:3002/" };
      expect(resolveFirecrawlBaseUrl(withPref)).toBe("http://localhost:3002");
      expect(isFirecrawlBaseConfigured(withPref)).toBe(true);
    });
    withEnv("https://firecrawl.internal.example/", () => {
      const withPref = { ...base, firecrawlBaseUrl: "http://localhost:3002" };
      expect(resolveFirecrawlBaseUrl(withPref)).toBe("https://firecrawl.internal.example");
    });
  });

  it("offers firecrawl_scrape with only a self-hosted base (no key)", () => {
    withEnv(undefined, () => {
      const prefs = { ...DEFAULT_APP_PREFERENCES, firecrawlBaseUrl: "http://localhost:3002" };
      expect(availableSearchApiTools(prefs).map((t) => t.name)).toContain("firecrawl_scrape");
      expect(availableSearchApiTools({ ...DEFAULT_APP_PREFERENCES }).map((t) => t.name)).not.toContain("firecrawl_scrape");
    });
  });
});
