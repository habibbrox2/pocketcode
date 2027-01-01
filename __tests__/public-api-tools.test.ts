import { describe, expect, it } from "vitest";
import {
  PUBLIC_API_TOOLS,
  executePublicApiTool,
  parsePublicApiCatalog,
  searchPublicApiCatalog,
} from "@/lib/public-api-tools";

const SAMPLE_CATALOG = `# Public APIs

### Animals
| API | Description | Auth | HTTPS | CORS |
|:---|:---|:---|:---|:---|
| [Cat Facts](https://catfact.ninja/) | Daily cat facts |  | Yes | Yes |
| [Dog CEO](https://dog.ceo/dog-api/) | Dogs pictures |  | Yes | Yes |

### Development
| API | Description | Auth | HTTPS | CORS |
|:---|:---|:---|:---|:---|
| [GitHub](https://docs.github.com/en/rest) | APIs for GitHub REST API | OAuth | Yes | Yes |
| [JSONPlaceholder](https://jsonplaceholder.typicode.com/) | Fake REST API for testing |  | Yes | Yes |

### Weather (10)
| API | Description | Auth | HTTPS | CORS |
|:---|:---|:---|:---|:---|
| [Open-Meteo](https://open-meteo.com/) | Weather forecast API |  | Yes | Yes |
`;

describe("public-apis catalog parsing", () => {
  it("parses entries with categories and metadata", () => {
    const entries = parsePublicApiCatalog(SAMPLE_CATALOG);
    expect(entries).toHaveLength(5);
    const cat = entries.find((e) => e.title === "Cat Facts");
    expect(cat).toMatchObject({ category: "Animals", url: "https://catfact.ninja/", https: "Yes", cors: "Yes" });
    const github = entries.find((e) => e.title === "GitHub");
    expect(github?.auth).toBe("OAuth");
    const weather = entries.find((e) => e.title === "Open-Meteo");
    expect(weather?.category).toBe("Weather");
  });

  it("searches by keyword with title weighting", () => {
    const entries = parsePublicApiCatalog(SAMPLE_CATALOG);
    expect(searchPublicApiCatalog(entries, "cat", "").map((e) => e.title)).toEqual(["Cat Facts"]);
    expect(searchPublicApiCatalog(entries, "weather", "").map((e) => e.title)).toEqual(["Open-Meteo"]);
    expect(searchPublicApiCatalog(entries, "fake rest", "").map((e) => e.title)).toEqual(["JSONPlaceholder"]);
  });

  it("filters by category substring", () => {
    const entries = parsePublicApiCatalog(SAMPLE_CATALOG);
    expect(searchPublicApiCatalog(entries, "", "animals").map((e) => e.title)).toEqual(["Cat Facts", "Dog CEO"]);
    expect(searchPublicApiCatalog(entries, "", "nope")).toEqual([]);
  });
});

describe("public API tool definitions", () => {
  it("registers unique names including catalog + generic tools", () => {
    const names = PUBLIC_API_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("public_api_catalog");
    expect(names).toContain("public_api_get");
    expect(PUBLIC_API_TOOLS.length).toBeGreaterThanOrEqual(28);
  });

  it("rejects private addresses in the generic GET tool before fetching", async () => {
    await expect(executePublicApiTool("public_api_get", { url: "http://127.0.0.1:4317/admin" })).rejects.toThrow();
    await expect(executePublicApiTool("public_api_get", { url: "http://localhost:3002/v2/scrape" })).rejects.toThrow();
  });

  it("validates required inputs without network", async () => {
    await expect(executePublicApiTool("currency_convert", { from: "US" })).rejects.toThrow(/3-letter/);
    await expect(executePublicApiTool("pokemon", { name: "../etc/passwd" })).rejects.toThrow(/name or id|Pokémon/);
    await expect(executePublicApiTool("translate_text", { text: "x".repeat(501) })).rejects.toThrow(/500/);
    await expect(executePublicApiTool("world_bank_data", { country: "Bangladesh" })).rejects.toThrow(/country code/);
  });
});
