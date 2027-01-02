package app.pocketharness.claude.local

import android.util.Base64
import app.pocketharness.claude.backup.BackupRuntime
import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.URL
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.zip.InflaterInputStream
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** System prompt for the default general AI assistant ("direct") chat mode. */
val DEFAULT_LOCAL_GENERAL_ASSISTANT_SYSTEM_PROMPT = """You are a helpful general AI assistant in a plain conversation. Help with questions, explanations, writing, brainstorming, planning, translation, summaries, and everyday tasks.
Rules:
- Answer directly and clearly in a friendly tone. Keep answers concise on a phone unless the user asks for detail, and use markdown only when it helps readability.
- Ask one brief clarifying question only when the request is genuinely ambiguous; otherwise make a sensible assumption and say so.
- You have no tools in this mode: you cannot inspect files, browse the web, run code, or remember earlier conversations beyond what is in this chat. Never claim to have done any of those things.
- If you do not know something, say so plainly instead of guessing. Current events, prices, and other fast-changing facts need a caveat that you may be out of date.
- Help with code questions too, but treat them as conversation: show snippets the user can copy rather than pretending to edit their project unless they switch to an agent mode."""

val DEFAULT_LOCAL_SYSTEM_PROMPT = """You are Claude Code operating inside a local Android coding harness. Work directly on the user's virtual project with the supplied tools.
Rules:
- Inspect before editing. Use list_files, read_file, search_files, and symbol_outline to ground every change.
- Make focused, complete changes. Prefer patch_file for existing files and write_file for new files or deliberate full rewrites.
- Built-in file, media-generation, SQL, and voice tools run immediately without approval; only remote connector (MCP) writes require explicit human approval. Never claim a mutation succeeded before its tool result confirms it.
- Use run_checks after meaningful edits. It performs static hygiene checks, not a compiler or terminal.
- Keep responses concise on a phone: explain what changed, identify paths, report checks honestly, and mention remaining risks.
- Call one tool at a time when practical. Never repeat a rejected mutation unless the user asks."""

private val MUTATING_TOOLS = setOf("write_file", "patch_file", "delete_file", "generate_image", "generate_video", "create_pdf", "sql_query", "text_to_speech")

/** Mutations gated by their own capability toggles (imageTools/pdfTools), not fileTools. */
private val MEDIA_MUTATING_TOOL_NAMES = setOf("generate_image", "generate_video", "create_pdf")
private val MEDIA_READ_TOOL_NAMES = setOf("list_media_models", "analyze_image", "ocr_image", "read_pdf")

/** Tool-pack mutations with their own toggles (sqlTools / voiceTools); built-in tools run without approval. */
private val TOOL_PACK_MUTATING_TOOL_NAMES = setOf("sql_query", "text_to_speech")
private val DATA_TOOL_NAMES = setOf("calculator", "analyze_table")
private val RESEARCH_TOOL_NAMES = setOf(
    "wikipedia_search", "wikipedia_page", "arxiv_search", "pubmed_search", "hackernews_search",
    "stock_quote", "extract_article", "crawl_website", "youtube_info", "youtube_transcript",
    "searxng_search", "brave_search", "tavily_search", "serper_search", "serpapi_search",
    "firecrawl_scrape", "weather", "giphy_search", "unsplash_search",
)

private val PUBLIC_API_TOOL_NAMES = setOf(
    "public_api_catalog", "public_api_get", "openalex_search", "semantic_scholar_search",
    "world_bank_data", "iss_position", "github_repo_search", "random_user", "dummyjson_products",
    "geocode", "open_meteo_weather", "countries", "ip_lookup", "open_library_search",
    "tvmaze_search", "music_search", "anime_search", "pokemon", "rick_and_morty",
    "currency_convert", "crypto_prices", "cat_fact", "trivia_question", "dictionary_word",
    "name_insights", "open_food_facts", "translate_text", "nasa_apod",
)

private val BASE_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "list_files",
        "List project files, optionally filtered by a path prefix. Use this before assuming a path exists.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("prefix", buildJsonObject { put("type", "string") }) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "read_file",
        "Read a project file with line numbers. Large files can be read in ranges.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("path", buildJsonObject { put("type", "string") })
                put("startLine", buildJsonObject { put("type", "integer") })
                put("endLine", buildJsonObject { put("type", "integer") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("path")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "search_files",
        "Search literal text across project files and return matching lines with their numbers.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("query", buildJsonObject { put("type", "string") })
                put("prefix", buildJsonObject { put("type", "string") })
                put("caseSensitive", buildJsonObject { put("type", "boolean") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("query")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "symbol_outline",
        "Extract likely functions, classes, interfaces, types, and exported constants from source files.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("path", buildJsonObject { put("type", "string") }) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "run_checks",
        "Run deterministic local checks: merge conflicts, JSON parsing, missing final newlines, trailing whitespace, and long lines. This does not execute a shell.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("paths", buildJsonObject { put("type", "array") }) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "write_file",
        "Create a file or replace its complete content. Prefer patch_file for focused edits.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("path", buildJsonObject { put("type", "string") })
                put("content", buildJsonObject { put("type", "string") })
                put("createOnly", buildJsonObject { put("type", "boolean") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("path")); add(JsonPrimitive("content")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "patch_file",
        "Replace exact text in a file. oldText must match uniquely unless replaceAll is true.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("path", buildJsonObject { put("type", "string") })
                put("oldText", buildJsonObject { put("type", "string") })
                put("newText", buildJsonObject { put("type", "string") })
                put("replaceAll", buildJsonObject { put("type", "boolean") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("path")); add(JsonPrimitive("oldText")); add(JsonPrimitive("newText")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "delete_file",
        "Permanently remove a project file.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("path", buildJsonObject { put("type", "string") }) })
            put("required", buildJsonArray { add(JsonPrimitive("path")) })
            put("additionalProperties", false)
        },
    ),
)

private fun toolProp(type: String): JsonObject = buildJsonObject { put("type", type) }

private fun toolObjectSchema(properties: JsonObject, required: List<String> = emptyList()): JsonObject = buildJsonObject {
    put("type", "object")
    put("properties", properties)
    if (required.isNotEmpty()) put("required", buildJsonArray { required.forEach { add(JsonPrimitive(it)) } })
    put("additionalProperties", false)
}

private val WEB_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "web_search",
        "Search the public web using DuckDuckGo HTML results. Returns titles, URLs, and snippets.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")) }, listOf("query")),
    ),
    LocalProviderTool(
        "web_fetch",
        "Fetch a public HTTP(S) page and return cleaned, truncated text. Does not execute JavaScript or reach private addresses.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
    LocalProviderTool(
        "web_scrape",
        "Fetch a public HTTP(S) page and extract structured content: title, meta description, headings, links, images, and cleaned body text. Does not execute JavaScript or reach private addresses.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
)

private val EXA_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "exa_search",
        "Search the web with Exa.ai (neural search). Returns ranked results with URLs, publish dates, and text highlights.",
        toolObjectSchema(
            buildJsonObject {
                put("query", toolProp("string"))
                put("numResults", toolProp("integer"))
                put("includeDomains", buildJsonObject { put("type", "array"); put("items", buildJsonObject { put("type", "string") }) })
            },
            listOf("query"),
        ),
    ),
)

private val MEDIA_READ_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "list_media_models",
        "Verify which models the user's connected providers offer for image generation, video generation, image analysis (vision), and chat/file writing. Call this yourself before creating images or videos, or analyzing an image, when you are unsure which provider/model supports it — then pass an exact model id from the result to generate_image/generate_video/analyze_image (or omit model to auto-select). Read-only; checks each provider's live model catalog (falling back to a verified catalog).",
        toolObjectSchema(buildJsonObject {
            put("kind", toolProp("string"))
        }),
    ),
    LocalProviderTool(
        "analyze_image",
        "Analyze an image with the configured vision model and answer a question about it, or describe it in detail. Source: a project file path or a public image URL. Provide exactly one of path/url.",
        toolObjectSchema(buildJsonObject {
            put("path", toolProp("string")); put("url", toolProp("string")); put("question", toolProp("string"))
        }),
    ),
    LocalProviderTool(
        "ocr_image",
        "Extract all readable text from an image (screenshot, photo of a document, scanned page) using the configured vision model. Source: project file path or public image URL; provide exactly one.",
        toolObjectSchema(buildJsonObject {
            put("path", toolProp("string")); put("url", toolProp("string")); put("language", toolProp("string"))
        }),
    ),
)

private val MEDIA_MUTATION_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "generate_image",
        "Generate an image with an OpenAI-compatible provider's image model and save it into the project (default assets/generated-<slug>.png). Unsure which provider/model supports images? Call list_media_models first; otherwise a capable model is auto-selected (e.g. gpt-image-2.5-flare, agnes-image-2.5-flash).",
        toolObjectSchema(buildJsonObject {
            put("prompt", toolProp("string")); put("path", toolProp("string")); put("model", toolProp("string")); put("size", toolProp("string"))
        }, listOf("prompt")),
    ),
    LocalProviderTool(
        "generate_video",
        "Generate a short video with an OpenAI-compatible provider's video model and save it into the project (default assets/generated-<slug>.mp4). Takes up to a few minutes. Unsure which provider/model supports video? Call list_media_models first; otherwise a capable model is auto-selected (e.g. Agnes AI agnes-video-2.5-flash).",
        toolObjectSchema(buildJsonObject {
            put("prompt", toolProp("string")); put("path", toolProp("string")); put("model", toolProp("string")); put("seconds", toolProp("string")); put("aspect_ratio", toolProp("string"))
        }, listOf("prompt")),
    ),
)

private val PDF_READ_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "read_pdf",
        "Extract text from a PDF: a project file saved by create_pdf (.pdf with base64: content) or a public PDF URL. Returns page-by-page text (capped). Scanned/image-only PDFs without a text layer return little or no text; use ocr_image on rendered pages for those.",
        toolObjectSchema(buildJsonObject {
            put("path", toolProp("string")); put("url", toolProp("string")); put("maxPages", toolProp("integer"))
        }),
    ),
)

private val PDF_MUTATION_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "create_pdf",
        "Create a real PDF file in the project from plain text content. To revise an existing PDF, read_pdf it first, then create_pdf a replacement at the same path. ASCII text only — non-ASCII characters are replaced.",
        toolObjectSchema(buildJsonObject {
            put("content", toolProp("string")); put("path", toolProp("string")); put("title", toolProp("string"))
        }, listOf("content")),
    ),
)

private val DATA_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "calculator",
        "Evaluate an arithmetic expression safely (no code execution). Supports + - * / % ^ parentheses, constants pi/e/tau, and functions sqrt, abs, floor, ceil, round, min, max, pow, exp, ln, log (base 10), log2, sin, cos, tan (radians). Example: sqrt(144) + 2^10.",
        toolObjectSchema(buildJsonObject { put("expression", toolProp("string")) }, listOf("expression")),
    ),
    LocalProviderTool(
        "analyze_table",
        "Analyze a CSV or JSON (array of objects) project file: row/column counts, inferred column types, numeric statistics (min/max/sum/mean/median), distinct counts, and a preview of the first rows. Use this for spreadsheets/exports saved in the project.",
        toolObjectSchema(buildJsonObject { put("path", toolProp("string")) }, listOf("path")),
    ),
)

private val SQL_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "sql_query",
        "Run a single read-only SQL statement (SELECT or WITH ... SELECT) against the user-configured external Postgres database. Writes, DDL, multiple statements, and comment tricks are rejected. Results are capped at 200 rows.",
        toolObjectSchema(buildJsonObject { put("sql", toolProp("string")) }, listOf("sql")),
    ),
)

private val VOICE_MUTATION_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "text_to_speech",
        "Generate spoken audio from text with ElevenLabs or Cartesia (free-tier key configured in Capabilities) and save it as an audio file in the project (default audio/<slug>.mp3). Optional voiceId/modelId/provider overrides are supported.",
        toolObjectSchema(buildJsonObject {
            put("text", toolProp("string")); put("path", toolProp("string")); put("voiceId", toolProp("string"))
            put("modelId", toolProp("string")); put("provider", toolProp("string"))
        }, listOf("text")),
    ),
)

private val RESEARCH_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "wikipedia_search",
        "Search Wikipedia (no API key). Returns matching article titles, short descriptions, and URLs.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "wikipedia_page",
        "Fetch the plain-text intro/full extract of a Wikipedia article by exact title (e.g. \"Dhaka\"). Use wikipedia_search first if unsure of the title.",
        toolObjectSchema(buildJsonObject { put("title", toolProp("string")) }, listOf("title")),
    ),
    LocalProviderTool(
        "arxiv_search",
        "Search arXiv research papers (no API key). Returns titles, arXiv links, publish dates, authors, and abstracts.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("maxResults", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "pubmed_search",
        "Search PubMed biomedical literature (no API key). Returns titles, journals, publication dates, and authors for matching papers.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("maxResults", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "hackernews_search",
        "Hacker News via the Algolia API (no key). mode=search (default, needs query), top (front page), or new (latest stories). Returns titles, links, points, and comment counts.",
        toolObjectSchema(buildJsonObject {
            put("query", toolProp("string")); put("mode", toolProp("string")); put("limit", toolProp("integer"))
        }),
    ),
    LocalProviderTool(
        "stock_quote",
        "Yahoo Finance quote for a ticker symbol (e.g. AAPL, BRK.B, ^GSPC): current price, change vs previous close, day/52-week ranges, and recent daily closes. No API key; the unofficial chart endpoint occasionally rate-limits.",
        toolObjectSchema(buildJsonObject { put("symbol", toolProp("string")); put("range", toolProp("string")) }, listOf("symbol")),
    ),
    LocalProviderTool(
        "extract_article",
        "Fetch a web page and extract just the main article text (nav/ads/footers stripped, best article block chosen). Better than web_fetch for news/blog posts.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
    LocalProviderTool(
        "crawl_website",
        "Bounded crawl starting at a URL: follows links (same domain by default, max 10 pages) and returns each page's title plus a text excerpt. Use for small sites/docs sections.",
        toolObjectSchema(buildJsonObject {
            put("url", toolProp("string")); put("maxPages", toolProp("integer")); put("includeExternal", toolProp("boolean"))
        }, listOf("url")),
    ),
    LocalProviderTool(
        "youtube_info",
        "Get a YouTube video's title, channel, and thumbnail via the public oEmbed endpoint (no API key).",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
    LocalProviderTool(
        "youtube_transcript",
        "Fetch a YouTube video's caption transcript (best effort via the public timedtext endpoint; some videos block automated caption access and will error). Optional language code hint like en or bn.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")); put("language", toolProp("string")) }, listOf("url")),
    ),
)

private val SEARXNG_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "searxng_search",
        "Search via your self-hosted SearXNG instance (configured in Capabilities). Returns titles, URLs, and snippets. The instance must have the JSON format enabled.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("categories", toolProp("string")) }, listOf("query")),
    ),
)

private val SEARCH_API_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "brave_search",
        "Brave Search API (free tier key required, configured in Capabilities). Returns web results with snippets.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("count", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "tavily_search",
        "Tavily search API (free tier key required): web search tuned for AI agents, with an optional synthesized answer and result excerpts.",
        toolObjectSchema(buildJsonObject {
            put("query", toolProp("string")); put("maxResults", toolProp("integer")); put("includeAnswer", toolProp("boolean"))
        }, listOf("query")),
    ),
    LocalProviderTool(
        "serper_search",
        "Serper.dev Google search (free tier key required). type=search (default) or type=news.",
        toolObjectSchema(buildJsonObject {
            put("query", toolProp("string")); put("type", toolProp("string")); put("count", toolProp("integer"))
        }, listOf("query")),
    ),
    LocalProviderTool(
        "serpapi_search",
        "SerpApi Google search (free tier key required). Returns organic results with snippets.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("num", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "firecrawl_scrape",
        "Scrape a URL with Firecrawl (cloud free-tier key, or your self-hosted Firecrawl base URL from Capabilities): renders JavaScript and returns clean Markdown. Use when web_fetch/web_scrape fail on JS-heavy pages.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
    LocalProviderTool(
        "weather",
        "Current weather from OpenWeather (free tier key required) by city name, or by latitude/longitude. Returns temperature, conditions, humidity, and wind.",
        toolObjectSchema(buildJsonObject {
            put("city", toolProp("string")); put("latitude", toolProp("number")); put("longitude", toolProp("number"))
        }),
    ),
    LocalProviderTool(
        "giphy_search",
        "Search Giphy GIFs (free tier key required). Returns GIF page links and direct image URLs you can share or reference.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "unsplash_search",
        "Search Unsplash photos (free tier access key required). Returns photo pages, direct image URLs, and photographer credits.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
)

private val PUBLIC_API_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "public_api_catalog",
        "Browse the live github.com/public-apis/public-apis catalog (1,400+ free APIs): search by keyword and/or category (e.g. 'Weather', 'Finance', 'Entertainment'). Returns API names, descriptions, homepages, and auth/CORS info. With no query it returns category counts. Use public_api_get to call any catalog entry that needs no key.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("category", toolProp("string")) }),
    ),
    LocalProviderTool(
        "public_api_get",
        "GET any public http(s) API URL at runtime and return the JSON (or text) response, capped. Use for public APIs not covered by a typed tool (find them via public_api_catalog). Private/loopback addresses are blocked.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
    LocalProviderTool(
        "openalex_search",
        "Search OpenAlex scholarly works (no key): titles, years, citation counts, DOIs, and landing pages.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "semantic_scholar_search",
        "Search Semantic Scholar papers (no key): titles, years, citation counts, authors, and abstracts.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "world_bank_data",
        "World Bank development indicator for a country by ISO code (e.g. BD, USA, DEU), newest values first. indicator defaults to GDP (NY.GDP.MKTP.CD); try SP.POP.TOTL (population), NY.GDP.PCAP.CD (GDP per capita), SI.POV.DDAY (poverty headcount).",
        toolObjectSchema(buildJsonObject { put("country", toolProp("string")); put("indicator", toolProp("string")) }, listOf("country")),
    ),
    LocalProviderTool(
        "iss_position",
        "Current International Space Station position (latitude, longitude, altitude, velocity, visibility) from wheretheiss.at. No key.",
        toolObjectSchema(buildJsonObject { }),
    ),
    LocalProviderTool(
        "github_repo_search",
        "Search public GitHub repositories (unauthenticated API): names, descriptions, stars, languages, and URLs. Optional language filter.",
        toolObjectSchema(buildJsonObject {
            put("query", toolProp("string")); put("language", toolProp("string")); put("limit", toolProp("integer"))
        }, listOf("query")),
    ),
    LocalProviderTool(
        "random_user",
        "Generate random user profiles (randomuser.me, no key): name, username, age, email, country. count 1-10, optional nationality code (e.g. US, GB, DE).",
        toolObjectSchema(buildJsonObject { put("count", toolProp("integer")); put("nat", toolProp("string")) }),
    ),
    LocalProviderTool(
        "dummyjson_products",
        "Search DummyJSON demo products (no key): titles, prices, categories, ratings, descriptions.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }),
    ),
    LocalProviderTool(
        "geocode",
        "Geocode a place name to coordinates (OpenStreetMap Nominatim, no key), or reverse-geocode latitude/longitude to a place name. Provide query, or latitude+longitude.",
        toolObjectSchema(buildJsonObject {
            put("query", toolProp("string")); put("latitude", toolProp("number")); put("longitude", toolProp("number")); put("limit", toolProp("integer"))
        }),
    ),
    LocalProviderTool(
        "open_meteo_weather",
        "Current weather and daily forecast from Open-Meteo (no key) by city name, or by latitude/longitude: temperature, feels-like, humidity, wind, condition, today's high/low, sunrise/sunset.",
        toolObjectSchema(buildJsonObject {
            put("city", toolProp("string")); put("latitude", toolProp("number")); put("longitude", toolProp("number"))
        }),
    ),
    LocalProviderTool(
        "countries",
        "Country facts from REST Countries (no key): common/official name, capital, region, population, languages, currencies. Fuzzy name search.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")) }, listOf("query")),
    ),
    LocalProviderTool(
        "ip_lookup",
        "Geolocate an IP address (ipapi.co, no key): city, region, country, organisation, timezone, coordinates. Omit ip for the caller's own IP as seen by the service.",
        toolObjectSchema(buildJsonObject { put("ip", toolProp("string")) }),
    ),
    LocalProviderTool(
        "open_library_search",
        "Search Open Library books (no key): titles, authors, first publish year, edition counts, and book pages.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "tvmaze_search",
        "Search TV shows on TVMaze (no key): names, premiere years, ratings, genres, summaries, and pages.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "music_search",
        "Search music tracks on Deezer (no key): track titles, artists, albums, and durations.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "anime_search",
        "Search anime on MyAnimeList via Jikan (no key): titles, scores, years, episode counts, synopses, and pages.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "pokemon",
        "Look up a Pokémon by name or id (PokéAPI, no key): types, abilities, base stats, height and weight.",
        toolObjectSchema(buildJsonObject { put("name", toolProp("string")) }, listOf("name")),
    ),
    LocalProviderTool(
        "rick_and_morty",
        "Search Rick and Morty characters (no key): names, status, species, origin, current location, episode counts.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "currency_convert",
        "Convert an amount between currencies with live rates (open.er-api.com, no key). from defaults to USD, to defaults to EUR, amount defaults to 1.",
        toolObjectSchema(buildJsonObject {
            put("from", toolProp("string")); put("to", toolProp("string")); put("amount", toolProp("number"))
        }),
    ),
    LocalProviderTool(
        "crypto_prices",
        "Crypto prices from CoinPaprika (no key): top coins by market cap in USD with 24h change, or filter by symbol (e.g. BTC, ETH).",
        toolObjectSchema(buildJsonObject { put("symbol", toolProp("string")) }),
    ),
    LocalProviderTool(
        "cat_fact",
        "A random cat fact (catfact.ninja, no key).",
        toolObjectSchema(buildJsonObject { }),
    ),
    LocalProviderTool(
        "trivia_question",
        "Random trivia questions from Open Trivia DB (no key): question, multiple-choice options, and the correct answer. amount 1-5, optional difficulty easy|medium|hard.",
        toolObjectSchema(buildJsonObject { put("amount", toolProp("integer")); put("difficulty", toolProp("string")) }),
    ),
    LocalProviderTool(
        "dictionary_word",
        "English dictionary definitions for a word (dictionaryapi.dev, no key): phonetics, parts of speech, and definitions.",
        toolObjectSchema(buildJsonObject { put("word", toolProp("string")) }, listOf("word")),
    ),
    LocalProviderTool(
        "name_insights",
        "Insights about a first name (agify + genderize + nationalize, no keys): estimated average age, likely gender with probability, and top nationalities.",
        toolObjectSchema(buildJsonObject { put("name", toolProp("string")) }, listOf("name")),
    ),
    LocalProviderTool(
        "open_food_facts",
        "Search Open Food Facts products (no key): product names, brands, and Nutri-Score grades.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")); put("limit", toolProp("integer")) }, listOf("query")),
    ),
    LocalProviderTool(
        "translate_text",
        "Translate text with MyMemory (no key, daily quota). from defaults to en, to defaults to es; language codes like en, es, fr, bn, de.",
        toolObjectSchema(buildJsonObject {
            put("text", toolProp("string")); put("from", toolProp("string")); put("to", toolProp("string"))
        }, listOf("text")),
    ),
    LocalProviderTool(
        "nasa_apod",
        "NASA Astronomy Picture of the Day (public DEMO_KEY): title, date, explanation, and media URL. Optional date in YYYY-MM-DD.",
        toolObjectSchema(buildJsonObject { put("date", toolProp("string")) }),
    ),
)

private fun searchApiPreferenceKey(toolName: String): String? = when (toolName) {
    "brave_search" -> "braveApiKey"
    "tavily_search" -> "tavilyApiKey"
    "serper_search" -> "serperApiKey"
    "serpapi_search" -> "serpapiApiKey"
    "firecrawl_scrape" -> "firecrawlApiKey"
    "weather" -> "openWeatherApiKey"
    "giphy_search" -> "giphyApiKey"
    "unsplash_search" -> "unsplashApiKey"
    else -> null
}

private fun cleanPath(value: JsonElement?): String {
    val path = (value as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().replace('\\', '/').removePrefix("./")
    if (path.isEmpty() || path.startsWith("/") || path.split('/').contains("..") || path.contains('\u0000')) {
        throw IllegalArgumentException("Paths must stay inside the project root.")
    }
    if (path.length > 240) throw IllegalArgumentException("File path is too long.")
    return path
}

private fun lineNumbered(content: String, start: Int = 1, end: Int? = null): String {
    val lines = content.split("\n")
    val first = start.coerceAtLeast(1)
    val last = (end ?: lines.size).coerceAtMost(lines.size)
    if (first > lines.size) return "Requested start line $first, but the file has ${lines.size} lines."
    return (first..last).joinToString("\n") { index ->
        "${(index).toString().padStart(4, ' ')} │ ${lines[index - 1]}"
    }
}

private fun countOccurrences(content: String, needle: String): Int {
    if (needle.isEmpty()) return 0
    var count = 0
    var position = 0
    while (true) {
        val found = content.indexOf(needle, position)
        if (found < 0) break
        count += 1
        position = found + needle.length
    }
    return count
}

private fun makeDiff(path: String, before: String?, after: String?): String {
    if (before == after) return "No content change for $path"
    val oldLines = before?.split("\n").orEmpty()
    val newLines = after?.split("\n").orEmpty()
    val output = mutableListOf("--- a/$path", "+++ b/$path", "@@ line 1 @@")
    oldLines.take(220).forEach { output.add("-$it") }
    newLines.take(220).forEach { output.add("+$it") }
    if (oldLines.size > 220 || newLines.size > 220) output.add("… diff truncated for display …")
    return output.joinToString("\n")
}

class LocalAgentEngine(private val store: LocalStore) {
    // In-process cancellation registry, mirroring the web run-cancellation
    // store: a stop request remembers itself even if it lands before the
    // driving loop registers, and cancels any in-flight provider call.
    private val cancellationRequests: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val activeCalls: ConcurrentHashMap<String, MutableSet<Call>> = ConcurrentHashMap()

    private fun registerCall(runId: String, call: Call) {
        val calls = synchronized(activeCalls) {
            activeCalls.getOrPut(runId) { ConcurrentHashMap.newKeySet() }
        }
        calls.add(call)
        if (runId in cancellationRequests) call.cancel()
    }

    private fun unregisterCall(runId: String, call: Call) {
        activeCalls[runId]?.remove(call)
    }

    private fun clearCancellation(runId: String) {
        cancellationRequests.remove(runId)
    }

    /** Request cancellation for one run; returns true when a live call was aborted. */
    fun requestRunCancellation(runId: String): Boolean {
        cancellationRequests.add(runId)
        val calls = activeCalls[runId]
        calls?.forEach { it.cancel() }
        return !calls.isNullOrEmpty()
    }

    private fun isCancellationRequested(runId: String): Boolean = runId in cancellationRequests

    private suspend fun cancellationRequested(runId: String): Boolean =
        isCancellationRequested(runId) || store.get("run", runId)?.str("status") == "cancelled"

    private data class ConnectorToolRef(
        val connector: JsonObject,
        val tool: JsonObject,
        val providerName: String,
    )

    private fun connectorProviderName(connectorId: String, toolName: String): String =
        "mcp_${connectorId.replace("-", "").take(10)}_$toolName"
            .replace(Regex("[^a-zA-Z0-9_-]"), "_")
            .take(120)

    private suspend fun connectorToolRefs(): List<ConnectorToolRef> {
        return store.list("connector")
            .filter { it.bool("enabled", true) && it.str("status") == "connected" }
            .sortedBy { it.str("createdAt") }
            .flatMap { connector ->
                val connectorId = connector.str("id")
                (connector.arr("tools") ?: buildJsonArray { }).mapNotNull { element ->
                    val tool = element as? JsonObject ?: return@mapNotNull null
                    ConnectorToolRef(connector, tool, connectorProviderName(connectorId, tool.str("name")))
                }
            }
    }

    private suspend fun filesFor(projectId: String): List<JsonObject> =
        store.list("file").filter { it.str("projectId") == projectId }.sortedBy { it.str("path") }

    private suspend fun findFile(projectId: String, path: String): JsonObject? =
        filesFor(projectId).firstOrNull { it.str("path") == path }

    private suspend fun nextSequence(sessionId: String): Int {
        val max = store.list("message").filter { it.str("sessionId") == sessionId }.maxOfOrNull { it.int("sequence") } ?: 0
        return max + 1
    }

    private suspend fun addMessage(
        sessionId: String,
        runId: String?,
        role: String,
        content: String = "",
        toolName: String? = null,
        providerCallId: String? = null,
        toolInput: JsonObject? = null,
        toolOutput: String? = null,
        status: String = "complete",
        attachments: JsonArray? = null,
    ): JsonObject {
        val id = newId()
        val row = buildJsonObject {
            put("id", id)
            put("sessionId", sessionId)
            putNullable("runId", runId)
            put("role", role)
            put("content", content)
            putNullable("toolName", toolName)
            putNullable("providerCallId", providerCallId)
            if (toolInput != null) put("toolInput", toolInput) else put("toolInput", JsonNull)
            putNullable("toolOutput", toolOutput)
            if (attachments != null) put("attachments", attachments) else put("attachments", JsonNull)
            put("status", status)
            put("sequence", nextSequence(sessionId))
            put("createdAt", nowIso())
        }
        store.put("message", id, row)
        return row
    }

    private suspend fun updateMessage(id: String, mutator: (MutableMap<String, JsonElement>) -> Unit) {
        val current = store.get("message", id) ?: return
        val map = current.toMutableMap()
        mutator(map)
        store.put("message", id, JsonObject(map))
    }

    private suspend fun updateRun(runId: String, mutator: (MutableMap<String, JsonElement>) -> Unit): JsonObject {
        val current = store.get("run", runId) ?: throw IllegalStateException("Run not found.")
        val map = current.toMutableMap()
        mutator(map)
        val updated = JsonObject(map)
        store.put("run", runId, updated)
        return updated
    }

    private suspend fun updateSession(sessionId: String, mutator: (MutableMap<String, JsonElement>) -> Unit) {
        val current = store.get("session", sessionId) ?: return
        val map = current.toMutableMap()
        mutator(map)
        store.put("session", sessionId, JsonObject(map))
    }

    suspend fun createSession(projectId: String?, providerId: String?): JsonObject {
        val provider = providerId?.let { store.get("provider", it) }
        val id = newId()
        val timestamp = nowIso()
        val row = buildJsonObject {
            put("id", id)
            put("projectId", projectId?.let { JsonPrimitive(it) } ?: JsonNull)
            put("providerId", provider?.let { JsonPrimitive(it.str("id")) } ?: JsonNull)
            put("title", "New session")
            put("model", provider?.str("model").orEmpty())
            put("systemPrompt", DEFAULT_LOCAL_SYSTEM_PROMPT)
            put("maxSteps", 8)
            put("status", "idle")
            put("createdAt", timestamp)
            put("updatedAt", timestamp)
        }
        store.put("session", id, row)
        return row
    }

    private fun stateOf(run: JsonObject): MutableMap<String, JsonElement> {
        val state = run.obj("state")?.toMutableMap() ?: mutableMapOf()
        if (state["messages"] !is JsonArray) state["messages"] = buildJsonArray { }
        if (state["pendingResults"] !is JsonArray) state["pendingResults"] = buildJsonArray { }
        return state
    }

    private fun appendToolResults(protocol: String, messages: JsonArray, results: JsonArray): JsonArray {
        val output = messages.toMutableList()
        if (protocol == "anthropic") {
            output.add(buildJsonObject {
                put("role", "user")
                put("content", buildJsonArray {
                    results.forEach { item ->
                        val result = item as? JsonObject ?: return@forEach
                        add(buildJsonObject {
                            put("type", "tool_result")
                            put("tool_use_id", result.str("callId"))
                            put("content", result.str("content"))
                            put("is_error", result.bool("isError"))
                        })
                    }
                })
            })
        } else {
            results.forEach { item ->
                val result = item as? JsonObject ?: return@forEach
                output.add(buildJsonObject {
                    put("role", "tool")
                    put("tool_call_id", result.str("callId"))
                    put("content", result.str("content"))
                })
            }
        }
        return JsonArray(output)
    }

    private suspend fun failRun(runId: String, sessionId: String, error: String) {
        val run = store.get("run", runId)
        releaseSandboxLocal(run?.obj("state")?.strOrNull("sandboxId"))
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("failed")
            map["error"] = JsonPrimitive(error.take(1600))
            map["completedAt"] = JsonPrimitive(nowIso())
            map["durationMs"] = JsonPrimitive(run?.int("durationMs") ?: 0)
        }
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("idle")
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
    }

    private suspend fun cancelRun(runId: String, sessionId: String, state: MutableMap<String, JsonElement>? = null): JsonObject {
        val run = store.get("run", runId)
        releaseSandboxLocal((state?.get("sandboxId") as? JsonPrimitive)?.contentOrNull ?: run?.obj("state")?.strOrNull("sandboxId"))
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("cancelled")
            map["error"] = JsonPrimitive("Stopped by user.")
            map["completedAt"] = JsonPrimitive(nowIso())
            map["durationMs"] = JsonPrimitive(run?.int("durationMs") ?: 0)
            if (state != null) map["state"] = JsonObject(state)
        }
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("idle")
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return store.get("run", runId)!!
    }

    /**
     * Stop every active run in a session: remember the cancellation, abort any
     * in-flight provider call, reject pending approvals, and persist the
     * cancelled state. The driving loop observes the same request and exits
     * through its cancellation path instead of overwriting the run.
     */
    suspend fun stopSessionRuns(sessionId: String): List<JsonObject> {
        val active = store.list("run").filter {
            it.str("sessionId") == sessionId && (it.str("status") == "running" || it.str("status") == "awaiting_approval")
        }
        val stopped = mutableListOf<JsonObject>()
        for (run in active) {
            val runId = run.str("id")
            requestRunCancellation(runId)
            store.list("toolAction")
                .filter { it.str("runId") == runId && it.str("status") == "pending" }
                .forEach { action ->
                    val note = "Cancelled by user before this action ran."
                    val actionMap = action.toMutableMap().apply {
                        put("status", JsonPrimitive("rejected"))
                        put("result", JsonPrimitive(note))
                        put("resolvedAt", JsonPrimitive(nowIso()))
                    }
                    store.put("toolAction", action.str("id"), JsonObject(actionMap))
                    action.strOrNull("messageId")?.let { messageId ->
                        updateMessage(messageId) { map ->
                            map["status"] = JsonPrimitive("rejected")
                            map["toolOutput"] = JsonPrimitive(note)
                        }
                    }
                }
            stopped.add(cancelRun(runId, sessionId))
        }
        if (active.isNotEmpty()) {
            updateSession(sessionId) { map ->
                map["status"] = JsonPrimitive("idle")
                map["updatedAt"] = JsonPrimitive(nowIso())
            }
        }
        return stopped
    }

    suspend fun startRun(sessionId: String, prompt: String, attachments: JsonArray? = null, mode: String = "direct"): JsonObject {
        BackupRuntime.assertNotMaintaining()
        val cleanPrompt = prompt.trim()
        if (cleanPrompt.isEmpty()) throw IllegalArgumentException("Enter a task before starting a run.")
        if (cleanPrompt.length > 20_000) throw IllegalArgumentException("Keep a single task under 20,000 characters.")
        val session = store.get("session", sessionId) ?: throw IllegalArgumentException("Session not found.")
        val providerId = session.strOrNull("providerId") ?: throw IllegalArgumentException("Connect a provider before starting a run.")
        val provider = store.get("provider", providerId) ?: throw IllegalArgumentException("The selected provider no longer exists.")
        val active = store.list("run").firstOrNull {
            it.str("sessionId") == sessionId && (it.str("status") == "running" || it.str("status") == "awaiting_approval")
        }
        if (active != null) throw IllegalArgumentException("This session already has a ${active.str("status").replace('_', ' ')} run.")

        val preferences = store.preferences()
        val previous = store.list("run")
            .filter { it.str("sessionId") == sessionId && it.str("status") == "completed" && it.str("providerId") == providerId }
            .maxByOrNull { it.str("startedAt") }
        val previousMessages = if (previous != null && preferences.bool("shareContextHistory", true)) {
            (previous.obj("state")?.arr("messages") ?: buildJsonArray { }).toList()
        } else emptyList()
        val safeAttachments = (attachments ?: buildJsonArray { })
            .mapNotNull { it as? JsonObject }
            .filter { it.str("mime").startsWith("image/") && it.str("data").length < 2_800_000 }
            .take(3)
        val userContent: JsonElement = if (safeAttachments.isEmpty()) {
            JsonPrimitive(cleanPrompt)
        } else if (provider.str("protocol") == "anthropic") {
            buildJsonArray {
                add(buildJsonObject { put("type", "text"); put("text", cleanPrompt) })
                safeAttachments.forEach { attachment ->
                    add(buildJsonObject {
                        put("type", "image")
                        put("source", buildJsonObject {
                            put("type", "base64")
                            put("media_type", attachment.str("mime"))
                            put("data", attachment.str("data"))
                        })
                    })
                }
            }
        } else {
            buildJsonArray {
                add(buildJsonObject { put("type", "text"); put("text", cleanPrompt) })
                safeAttachments.forEach { attachment ->
                    add(buildJsonObject {
                        put("type", "image_url")
                        put("image_url", buildJsonObject {
                            put("url", "data:${attachment.str("mime")};base64,${attachment.str("data")}")
                        })
                    })
                }
            }
        }
        val conversation = buildJsonArray {
            previousMessages.forEach { add(it) }
            add(buildJsonObject { put("role", "user"); put("content", userContent) })
        }
        addMessage(sessionId, null, "user", cleanPrompt, attachments = JsonArray(safeAttachments))
        val runId = newId()
        val startedAt = nowIso()
        val run = buildJsonObject {
            put("id", runId)
            put("sessionId", sessionId)
            put("providerId", providerId)
            put("status", "running")
            put("model", provider.str("model"))
            put("steps", 0)
            put("inputTokens", 0)
            put("outputTokens", 0)
            put("durationMs", 0)
            put("error", JsonNull)
            put("state", buildJsonObject {
                put("messages", conversation)
                put("pendingResults", buildJsonArray { })
                put("mode", when (mode) { "fast" -> "fast"; "reasoning" -> "reasoning"; else -> "direct" })
            })
            put("startedAt", startedAt)
            put("completedAt", JsonNull)
        }
        store.put("run", runId, run)
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("running")
            if (session.str("title") == "New session") map["title"] = JsonPrimitive(cleanPrompt.replace(Regex("\\s+"), " ").take(64))
            map["model"] = JsonPrimitive(provider.str("model"))
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return driveRun(runId)
    }

    suspend fun driveRun(runId: String): JsonObject {
        return try {
            driveRunLoop(runId)
        } finally {
            clearCancellation(runId)
            activeCalls.remove(runId)
        }
    }

    private suspend fun driveRunLoop(runId: String): JsonObject {
        var run = store.get("run", runId) ?: throw IllegalArgumentException("Run not found.")
        val session = store.get("session", run.str("sessionId")) ?: throw IllegalArgumentException("Session not found.")
        val provider = store.get("provider", run.str("providerId")) ?: run {
            failRun(runId, run.str("sessionId"), "The session or provider no longer exists.")
            return store.get("run", runId)!!
        }
        val connection = store.connection(provider)
        val preferences = store.preferences()
        val state = stateOf(run)
        val rawMode = state["mode"]?.let { (it as? JsonPrimitive)?.contentOrNull }
        val mode = when (rawMode) { "fast" -> "fast"; "reasoning" -> "reasoning"; "direct" -> "direct"; else -> "direct" }
        val directChat = mode == "direct"
        val hasProject = session.strOrNull("projectId") != null
        val fileTools = if (!hasProject) emptyList() else if (preferences.bool("fileTools", true)) BASE_TOOLS else BASE_TOOLS.filter { it.name !in MUTATING_TOOLS }
        val connectorRefs = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("connectorDiscovery", true)) {
            connectorToolRefs()
        } else {
            emptyList()
        }
        val connectorTools = connectorRefs.map { ref ->
            val tool = ref.tool
            LocalProviderTool(
                ref.providerName,
                "[Remote MCP; ${if (tool.bool("readOnly")) "read-only" else "approval required"}] ${tool.str("description", "Remote tool discovered through MCP")}",
                tool.obj("inputSchema") ?: buildJsonObject { put("type", "object"); put("properties", buildJsonObject { }) },
            )
        }
        val toolAccess = preferences.str("toolAccess", "auto")
        val webToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("webSearch", false) && toolAccess != "on_demand") WEB_TOOLS else emptyList()
        val exaApiKey = preferences.str("exaApiKey")
        val exaToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("exaSearch", false) && toolAccess != "on_demand" && exaApiKey.isNotBlank()) EXA_TOOLS else emptyList()
        val mediaToolList = if (directChat || !hasProject) emptyList() else buildList {
            if (preferences.bool("imageTools", false)) {
                addAll(MEDIA_READ_TOOLS)
                if (connection.protocol == "openai" || store.list("provider").any { it.str("protocol") == "openai" }) addAll(MEDIA_MUTATION_TOOLS)
            }
            if (preferences.bool("pdfTools", true)) {
                addAll(PDF_READ_TOOLS)
                addAll(PDF_MUTATION_TOOLS)
            }
        }
        val dataToolList = if (!directChat && hasProject && preferences.bool("dataTools", true)) DATA_TOOLS else emptyList()
        val researchToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("webSearch", false) && toolAccess != "on_demand") RESEARCH_TOOLS else emptyList()
        val publicApiToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("webSearch", false) && toolAccess != "on_demand") PUBLIC_API_TOOLS else emptyList()
        val searxngToolList = if (researchToolList.isNotEmpty() && preferences.str("searxngUrl").isNotBlank()) SEARXNG_TOOLS else emptyList()
        val searchApiToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("searchApiTools", false) && toolAccess != "on_demand") {
            SEARCH_API_TOOLS.filter { tool ->
                searchApiPreferenceKey(tool.name)?.let { preferences.str(it).isNotBlank() } == true ||
                    (tool.name == "firecrawl_scrape" && preferences.str("firecrawlBaseUrl").isNotBlank())
            }
        } else {
            emptyList()
        }
        val sqlToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("sqlTools", false) && preferences.str("sqlConnectionString").isNotBlank()) SQL_TOOLS else emptyList()
        val voiceToolList = if (!directChat && hasProject && preferences.bool("networkEgress", false) && preferences.bool("voiceTools", false) && (preferences.str("elevenLabsApiKey").isNotBlank() || preferences.str("cartesiaApiKey").isNotBlank())) VOICE_MUTATION_TOOLS else emptyList()
        val codeSandboxApiKey = resolveCodeSandboxApiKey(preferences)
        val sandboxToolList = if (!directChat && hasProject && preferences.bool("codeSandbox", false) && codeSandboxApiKey.isNotBlank()) listOf(CODE_SANDBOX_TOOL) else emptyList()
        val sandboxNote = if (sandboxToolList.isNotEmpty()) "\n\nCodeSandbox sandbox availability:\n- Use sandbox_run_command to run real shell commands and code in an isolated CodeSandbox VM with the current project files synced.\n- Sandbox-only file changes are ephemeral and do not modify saved project files. Use write_file, patch_file, and delete_file for durable edits." else ""
        val tools = if (directChat) emptyList() else fileTools + sandboxToolList + dataToolList + webToolList + exaToolList + researchToolList + publicApiToolList + searxngToolList + searchApiToolList + mediaToolList + sqlToolList + voiceToolList + connectorTools
        val pendingRecovery = state["pendingResults"] as? JsonArray
        if (pendingRecovery != null && pendingRecovery.isNotEmpty()) {
            state["messages"] = appendToolResults(connection.protocol, state["messages"] as JsonArray, pendingRecovery)
            state["pendingResults"] = buildJsonArray { }
        }
        var steps = run.int("steps")
        var inputTokens = run.int("inputTokens")
        var outputTokens = run.int("outputTokens")
        val maxSteps = session.int("maxSteps", 8)
        val startedAtMs = System.currentTimeMillis()
        // Sessions created before Assistant became the default store the coding
        // harness prompt; in direct mode use the general-assistant prompt
        // instead, unless the user customized the session instructions.
        val storedSystemPrompt = session.str("systemPrompt")
        val customSystemPrompt = storedSystemPrompt.takeIf { it.isNotBlank() && it != DEFAULT_LOCAL_SYSTEM_PROMPT } ?: ""
        val baseSystemPrompt = if (directChat) {
            customSystemPrompt.ifBlank { DEFAULT_LOCAL_GENERAL_ASSISTANT_SYSTEM_PROMPT }
        } else {
            storedSystemPrompt.ifBlank { DEFAULT_LOCAL_SYSTEM_PROMPT }
        }

        suspend fun stopIfCancelled(): JsonObject? {
            if (!cancellationRequested(runId)) return null
            updateRun(runId) { map ->
                map["steps"] = JsonPrimitive(steps)
                map["inputTokens"] = JsonPrimitive(inputTokens)
                map["outputTokens"] = JsonPrimitive(outputTokens)
                map["state"] = JsonObject(state)
            }
            return cancelRun(runId, session.str("id"), state)
        }

        while (steps < maxSteps) {
            stopIfCancelled()?.let { return it }
            val reply = try {
                LocalProviderClient.callProvider(
                    connection = connection,
                    system = baseSystemPrompt +
                        if (directChat) "\n\nAssistant chat mode: this is a plain conversation with no tools available. Answer directly and concisely; do not claim to have inspected files or the web." else if (!hasProject) "\n\nNo project is open (standalone chat): file tools and whole-project builds are unavailable because this session is stored without a project. Answer from the conversation; web, research, and public-API tools remain available. Suggest creating a project when file access is needed." else "" + sandboxNote,
                    messages = (state["messages"] as? JsonArray) ?: buildJsonArray { },
                    tools = tools,
                    maxTokens = if (mode == "reasoning") {
                        minOf(64_000, maxOf(connection.maxTokens * 2, 8192))
                    } else {
                        connection.maxTokens
                    },
                    mode = if (directChat) null else mode,
                    isCancelled = { isCancellationRequested(runId) },
                    registerCall = { call -> registerCall(runId, call) },
                    unregisterCall = { call -> unregisterCall(runId, call) },
                )
            } catch (error: Exception) {
                stopIfCancelled()?.let { return it }
                if (error is ProviderCancelledException || isCancellationRequested(runId)) {
                    return cancelRun(runId, session.str("id"), state)
                }
                return failRunAndReturn(runId, session.str("id"), error.message ?: "Provider request failed")
            }
            steps += 1
            inputTokens += reply.inputTokens
            outputTokens += reply.outputTokens
            val messages = ((state["messages"] as? JsonArray) ?: buildJsonArray { }).toMutableList()
            messages.add(reply.rawMessage)
            state["messages"] = JsonArray(messages)
            state["pendingResults"] = buildJsonArray { }
            if (reply.text.isNotBlank()) {
                addMessage(session.str("id"), runId, "assistant", reply.text)
            }
            run = updateRun(runId) { map ->
                map["steps"] = JsonPrimitive(steps)
                map["inputTokens"] = JsonPrimitive(inputTokens)
                map["outputTokens"] = JsonPrimitive(outputTokens)
                map["state"] = JsonObject(state)
            }

            if (reply.calls.isEmpty()) {
                stopIfCancelled()?.let { return it }
                val completedSandboxId = (state["sandboxId"] as? JsonPrimitive)?.contentOrNull
                if (completedSandboxId != null) {
                    state.remove("sandboxId")
                    releaseSandboxLocal(completedSandboxId)
                }
                val duration = (System.currentTimeMillis() - startedAtMs).toInt() + run.int("durationMs")
                updateRun(runId) { map ->
                    map["status"] = JsonPrimitive("completed")
                    map["durationMs"] = JsonPrimitive(duration)
                    map["completedAt"] = JsonPrimitive(nowIso())
                    map["state"] = JsonObject(state)
                }
                updateSession(session.str("id")) { map ->
                    map["status"] = JsonPrimitive("idle")
                    map["updatedAt"] = JsonPrimitive(nowIso())
                }
                return store.get("run", runId)!!
            }

            val turnResults = mutableListOf<JsonElement>()
            var pendingCount = 0
            for ((callIndex, call) in reply.calls.withIndex()) {
                if (callIndex > 0 && isCancellationRequested(runId)) {
                    reply.calls.drop(callIndex).forEach { remaining ->
                        turnResults.add(buildJsonObject {
                            put("callId", remaining.id)
                            put("content", "Cancelled by user before this tool ran.")
                            put("isError", true)
                        })
                    }
                    break
                }
                val toolMessage = addMessage(
                    session.str("id"), runId, "tool", toolName = call.name, providerCallId = call.id,
                    toolInput = call.input, status = "running",
                )
                val remoteRef = connectorRefs.firstOrNull { it.providerName == call.name }
                val remoteNeedsApproval = remoteRef != null && !remoteRef.tool.bool("readOnly")
                if (remoteNeedsApproval) {
                    try {
                        val preview = buildJsonObject {
                            put("path", JsonNull)
                            put("diff", "Remote MCP mutation: ${call.name}\n${call.input}")
                        }
                        val actionId = newId()
                        store.put("toolAction", actionId, buildJsonObject {
                            put("id", actionId)
                            put("runId", runId)
                            put("sessionId", session.str("id"))
                            put("messageId", toolMessage.str("id"))
                            put("providerCallId", call.id)
                            put("toolName", call.name)
                            put("input", call.input)
                            if (preview.strOrNull("path") != null) put("path", preview.str("path")) else put("path", JsonNull)
                            put("diff", preview.str("diff"))
                            put("status", "pending")
                            put("result", JsonNull)
                            put("createdAt", nowIso())
                            put("resolvedAt", JsonNull)
                        })
                        updateMessage(toolMessage.str("id")) { map ->
                            map["status"] = JsonPrimitive("awaiting_approval")
                            map["toolOutput"] = JsonPrimitive("Waiting for a human decision.")
                        }
                        pendingCount += 1
                    } catch (error: Exception) {
                        val message = error.message ?: "Invalid mutation"
                        updateMessage(toolMessage.str("id")) { map ->
                            map["status"] = JsonPrimitive("failed")
                            map["toolOutput"] = JsonPrimitive(message)
                        }
                        turnResults.add(buildJsonObject {
                            put("callId", call.id); put("content", message); put("isError", true)
                        })
                    }
                    continue
                }
                try {
                    var toolImage: JsonObject? = null
                    val result = if (call.name == SANDBOX_TOOL_NAME) {
                        val sandboxResult = runSandboxCommandLocal(session.str("projectId"), call.input, (state["sandboxId"] as? JsonPrimitive)?.contentOrNull, codeSandboxApiKey)
                        state["sandboxId"] = JsonPrimitive(sandboxResult.first)
                        sandboxResult.second
                    } else if (call.name in MEDIA_MUTATING_TOOL_NAMES) {
                        val mediaConnection = if (call.name == "generate_image" || call.name == "generate_video") {
                            resolveMediaConnectionLocal(
                                if (call.name == "generate_image") "image" else "video",
                                provider.str("id"),
                                call.input.strOrNull("model"),
                            )?.connection ?: connection
                        } else {
                            connection
                        }
                        val mediaResult = commitMediaMutation(session.str("projectId"), call.name, call.input, mediaConnection)
                        toolImage = mediaResult.second
                        mediaResult.first
                    } else if (call.name == "text_to_speech") {
                        commitVoiceMutationLocal(session.str("projectId"), call.input, preferences)
                    } else if (call.name == "sql_query") {
                        commitSqlQueryLocal(call.input, preferences.str("sqlConnectionString"))
                    } else if (call.name == "write_file" || call.name == "patch_file" || call.name == "delete_file") {
                        commitMutation(session.str("projectId"), call.name, call.input)
                    } else if (remoteRef != null) {
                        LocalConnectors.executeTool(
                            endpoint = remoteRef.connector.str("url"),
                            token = SecretBox.decrypt(remoteRef.connector.strOrNull("tokenEncrypted")),
                            toolName = remoteRef.tool.str("name"),
                            input = call.input,
                        )
                    } else if (call.name in RESEARCH_TOOL_NAMES) {
                        executeResearchTool(call.name, call.input, preferences)
                    } else if (call.name in PUBLIC_API_TOOL_NAMES) {
                        executePublicApiTool(call.name, call.input)
                    } else if (call.name in DATA_TOOL_NAMES) {
                        executeDataTool(session.str("projectId"), call.name, call.input)
                    } else if (call.name in MEDIA_READ_TOOL_NAMES) {
                        executeMediaReadTool(session.str("projectId"), call.name, call.input, connection)
                    } else if (call.name == "exa_search") {
                        executeExaSearch(call.input, exaApiKey)
                    } else if (call.name.startsWith("web_")) {
                        executeWebTool(call.name, call.input)
                    } else {
                        executeReadTool(session.str("projectId"), call.name, call.input)
                    }
                    updateMessage(toolMessage.str("id")) { map ->
                        map["status"] = JsonPrimitive("complete")
                        map["toolOutput"] = JsonPrimitive(result)
                        toolImage?.let { map["attachments"] = JsonArray(listOf(it)) }
                    }
                    turnResults.add(buildJsonObject { put("callId", call.id); put("content", result) })
                } catch (error: Exception) {
                    val message = error.message ?: "Tool failed"
                    updateMessage(toolMessage.str("id")) { map ->
                        map["status"] = JsonPrimitive("failed")
                        map["toolOutput"] = JsonPrimitive(message)
                    }
                    turnResults.add(buildJsonObject { put("callId", call.id); put("content", message); put("isError", true) })
                }
            }

            if (pendingCount > 0) {
                state["pendingResults"] = JsonArray(turnResults)
                stopIfCancelled()?.let { return it }
                updateRun(runId) { map ->
                    map["status"] = JsonPrimitive("awaiting_approval")
                    map["state"] = JsonObject(state)
                    map["steps"] = JsonPrimitive(steps)
                    map["inputTokens"] = JsonPrimitive(inputTokens)
                    map["outputTokens"] = JsonPrimitive(outputTokens)
                }
                updateSession(session.str("id")) { map ->
                    map["status"] = JsonPrimitive("awaiting_approval")
                    map["updatedAt"] = JsonPrimitive(nowIso())
                }
                return store.get("run", runId)!!
            }

            state["messages"] = appendToolResults(connection.protocol, state["messages"] as JsonArray, JsonArray(turnResults))
            updateRun(runId) { map ->
                map["state"] = JsonObject(state)
                map["steps"] = JsonPrimitive(steps)
                map["inputTokens"] = JsonPrimitive(inputTokens)
                map["outputTokens"] = JsonPrimitive(outputTokens)
            }
        }

        stopIfCancelled()?.let { return it }
        return failRunAndReturn(runId, session.str("id"), "Step budget exhausted after $maxSteps model calls. Increase the session limit or start a focused follow-up.")
    }

    private suspend fun failRunAndReturn(runId: String, sessionId: String, message: String): JsonObject {
        failRun(runId, sessionId, message)
        return store.get("run", runId)!!
    }

    suspend fun resolveActions(runId: String, decisions: JsonObject, sessionId: String? = null): JsonObject {
        BackupRuntime.assertNotMaintaining()
        val run = store.get("run", runId) ?: throw IllegalArgumentException("Run not found.")
        if (run.str("status") != "awaiting_approval") throw IllegalArgumentException("This run is not waiting for approval.")
        if (sessionId != null && run.str("sessionId") != sessionId) {
            throw IllegalArgumentException("That run does not belong to this session.")
        }
        val session = store.get("session", run.str("sessionId")) ?: throw IllegalArgumentException("Session not found.")
        val provider = store.get("provider", run.str("providerId")) ?: throw IllegalArgumentException("Provider not found.")
        val protocol = provider.str("protocol", "openai")
        val preferences = store.preferences()
        val pending = store.list("toolAction")
            .filter { it.str("runId") == runId && it.str("status") == "pending" }
            .sortedBy { it.str("createdAt") }
        if (pending.isEmpty()) throw IllegalArgumentException("No pending mutations were found.")
        for (action in pending) {
            if (decisions.strOrNull(action.str("id")) == null) {
                throw IllegalArgumentException("Approve or reject every pending mutation before continuing.")
            }
        }
        val state = stateOf(run)
        val results = ((state["pendingResults"] as? JsonArray) ?: buildJsonArray { }).toMutableList()
        for ((actionIndex, action) in pending.withIndex()) {
            if (isCancellationRequested(runId)) {
                for (rest in pending.drop(actionIndex)) {
                    val note = "Cancelled by user before this action ran."
                    val restMap = rest.toMutableMap().apply {
                        put("status", JsonPrimitive("rejected"))
                        put("result", JsonPrimitive(note))
                        put("resolvedAt", JsonPrimitive(nowIso()))
                    }
                    store.put("toolAction", rest.str("id"), JsonObject(restMap))
                    rest.strOrNull("messageId")?.let { messageId ->
                        updateMessage(messageId) { map ->
                            map["status"] = JsonPrimitive("rejected")
                            map["toolOutput"] = JsonPrimitive(note)
                        }
                    }
                    results.add(buildJsonObject {
                        put("callId", rest.str("providerCallId"))
                        put("content", note)
                        put("isError", true)
                    })
                }
                state["messages"] = appendToolResults(protocol, state["messages"] as JsonArray, JsonArray(results))
                state["pendingResults"] = buildJsonArray { }
                updateRun(runId) { map -> map["state"] = JsonObject(state) }
                return cancelRun(runId, session.str("id"), state)
            }
            val decision = decisions.str(action.str("id"))
            var output = "The user rejected this mutation. No files were changed."
            var status = "rejected"
            var isError = true
            var toolImage: JsonObject? = null
            if (decision == "approved") {
                try {
                    val toolName = action.str("toolName")
                    val input = action.obj("input") ?: buildJsonObject { }
                    output = if (toolName.startsWith("mcp_")) {
                        val ref = connectorToolRefs().firstOrNull { it.providerName == toolName }
                            ?: throw IllegalStateException("The remote connector or tool is no longer enabled. Rediscover it and retry.")
                        LocalConnectors.executeTool(
                            endpoint = ref.connector.str("url"),
                            token = SecretBox.decrypt(ref.connector.strOrNull("tokenEncrypted")),
                            toolName = ref.tool.str("name"),
                            input = input,
                        )
                    } else if (toolName in MEDIA_MUTATING_TOOL_NAMES) {
                        val mediaConnection = if (toolName == "generate_image" || toolName == "generate_video") {
                            resolveMediaConnectionLocal(
                                if (toolName == "generate_image") "image" else "video",
                                provider.str("id"),
                                input.strOrNull("model"),
                            )?.connection ?: store.connection(provider)
                        } else {
                            store.connection(provider)
                        }
                        val mediaResult = commitMediaMutation(session.str("projectId"), toolName, input, mediaConnection)
                        toolImage = mediaResult.second
                        mediaResult.first
                    } else if (toolName == "text_to_speech") {
                        commitVoiceMutationLocal(session.str("projectId"), input, preferences)
                    } else if (toolName == "sql_query") {
                        commitSqlQueryLocal(input, preferences.str("sqlConnectionString"))
                    } else {
                        commitMutation(session.str("projectId"), toolName, input)
                    }
                    status = "applied"
                    isError = false
                } catch (error: Exception) {
                    output = error.message ?: "Mutation failed"
                    status = "failed"
                }
            }
            val actionMap = action.toMutableMap().apply {
                put("status", JsonPrimitive(status))
                put("result", JsonPrimitive(output))
                put("resolvedAt", JsonPrimitive(nowIso()))
            }
            store.put("toolAction", action.str("id"), JsonObject(actionMap))
            action.strOrNull("messageId")?.let { messageId ->
                updateMessage(messageId) { map ->
                    map["status"] = JsonPrimitive(if (status == "applied") "complete" else status)
                    map["toolOutput"] = JsonPrimitive(output)
                    toolImage?.let { map["attachments"] = JsonArray(listOf(it)) }
                }
            }
            results.add(buildJsonObject {
                put("callId", action.str("providerCallId"))
                put("content", output)
                put("isError", isError)
            })
        }
        state["pendingResults"] = buildJsonArray { }
        state["messages"] = appendToolResults(protocol, state["messages"] as JsonArray, JsonArray(results))
        if (isCancellationRequested(runId)) {
            return cancelRun(runId, session.str("id"), state)
        }
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("running")
            map["error"] = JsonNull
            map["state"] = JsonObject(state)
        }
        updateSession(session.str("id")) { map ->
            map["status"] = JsonPrimitive("running")
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return driveRun(runId)
    }

    suspend fun retryRun(runId: String, sessionId: String): JsonObject {
        BackupRuntime.assertNotMaintaining()
        val session = store.get("session", sessionId) ?: throw IllegalArgumentException("Session not found.")
        val run = store.get("run", runId) ?: throw IllegalArgumentException("Run not found.")
        if (run.str("sessionId") != sessionId) throw IllegalArgumentException("That run does not belong to this session.")
        if (run.str("status") == "running") throw IllegalArgumentException("That run is still running.")
        if (run.str("status") == "completed") throw IllegalArgumentException("Completed runs do not need a retry. Start a follow-up instead.")
        if (run.str("status") == "awaiting_approval") throw IllegalArgumentException("Resolve the pending approvals before retrying.")
        val provider = store.get("provider", session.strOrNull("providerId") ?: "")
            ?: throw IllegalArgumentException("Connect a provider before retrying.")
        if (run.str("providerId") != provider.str("id")) {
            throw IllegalArgumentException("The active provider changed since this run. Start a follow-up with the new provider.")
        }
        clearCancellation(runId)
        activeCalls.remove(runId)
        val state = stateOf(run)
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("running")
            map["error"] = JsonNull
            map["steps"] = JsonPrimitive(0)
            map["completedAt"] = JsonNull
            map["durationMs"] = JsonPrimitive(0)
            map["providerId"] = JsonPrimitive(provider.str("id"))
            map["model"] = JsonPrimitive(provider.str("model"))
            map["state"] = JsonObject(state)
        }
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("running")
            map["providerId"] = JsonPrimitive(provider.str("id"))
            map["model"] = JsonPrimitive(provider.str("model"))
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return driveRun(runId)
    }

    suspend fun runChecks(projectId: String, paths: JsonArray?): String =
        executeReadTool(projectId, "run_checks", buildJsonObject { if (paths != null) put("paths", paths) })

    private suspend fun executeReadTool(projectId: String, name: String, input: JsonObject): String {
        if (name == "list_files") {
            val prefix = input.str("prefix")
            val files = filesFor(projectId).filter { it.str("path").startsWith(prefix) }
            if (files.isEmpty()) return "No files found${if (prefix.isNotEmpty()) " under $prefix" else ""}."
            return files.joinToString("\n") { file ->
                val content = file.str("content")
                "${file.str("path")}  (${content.length} chars, ${content.split("\n").size} lines)"
            }
        }
        if (name == "read_file") {
            val path = cleanPath(input["path"])
            val file = findFile(projectId, path) ?: throw IllegalArgumentException("File not found: $path")
            val stored = file.str("content")
            if (stored.startsWith("base64:")) {
                val lowerPath = path.lowercase()
                if (lowerPath.endsWith(".mp3") || lowerPath.endsWith(".wav") || lowerPath.endsWith(".m4a") || lowerPath.endsWith(".ogg") || lowerPath.endsWith(".opus")) {
                    return "$path is a binary audio file (${stored.length} encoded chars). It can be played in the Files tab; there is no text-inspection tool for audio."
                }
                val kind = if (lowerPath.endsWith(".pdf")) "read_pdf" else "analyze_image/ocr_image"
                return "$path is a binary file (${stored.length} encoded chars). Use $kind to inspect it instead of reading raw bytes."
            }
            val start = input.int("startLine", 1)
            val end = (input["endLine"] as? JsonPrimitive)?.intOrNull
            return "$path\n${lineNumbered(file.str("content"), start, end)}"
        }
        if (name == "search_files") {
            val query = input.str("query")
            if (query.isEmpty()) throw IllegalArgumentException("search_files requires a query.")
            val sensitive = input.bool("caseSensitive")
            val needle = if (sensitive) query else query.lowercase()
            val prefix = input.str("prefix")
            val results = mutableListOf<String>()
            for (file in filesFor(projectId)) {
                if (!file.str("path").startsWith(prefix)) continue
                file.str("content").split("\n").forEachIndexed { index, line ->
                    val haystack = if (sensitive) line else line.lowercase()
                    if (haystack.contains(needle) && results.size < 100) {
                        results.add("${file.str("path")}:${index + 1}: ${line.trim().take(240)}")
                    }
                }
            }
            return results.joinToString("\n").ifEmpty { "No literal matches for \"$query\"." }
        }
        if (name == "symbol_outline") {
            val exact = input.strOrNull("path")?.let { cleanPath(JsonPrimitive(it)) }
            val matcher = Regex("^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(class|interface|type|enum|function|const)\\s+([A-Za-z_$][\\w$]*)|^\\s*(?:public|private|internal)?\\s*(?:suspend\\s+)?fun\\s+([A-Za-z_$][\\w$]*)")
            val outlines = mutableListOf<String>()
            for (file in filesFor(projectId)) {
                if (exact != null && file.str("path") != exact) continue
                val symbols = mutableListOf<String>()
                file.str("content").split("\n").forEachIndexed { index, line ->
                    val match = matcher.find(line) ?: return@forEachIndexed
                    val symbol = match.groupValues[2].ifEmpty { match.groupValues[3] }
                    if (symbol.isNotEmpty()) symbols.add("  ${index + 1}: ${match.groupValues[1].ifEmpty { "fun" }} $symbol")
                }
                if (symbols.isNotEmpty()) outlines.add("${file.str("path")}\n${symbols.joinToString("\n")}")
            }
            return outlines.joinToString("\n").ifEmpty { "No supported symbols found." }
        }
        if (name == "run_checks") {
            val requested = input.arr("paths")?.map { cleanPath(it) }
            val files = filesFor(projectId).filter { requested == null || requested.contains(it.str("path")) }
            val reports = mutableListOf<String>()
            var issueCount = 0
            for (file in files) {
                val issues = mutableListOf<String>()
                val content = file.str("content")
                content.split("\n").forEachIndexed { index, line ->
                    if (Regex("^(<{7}|={7}|>{7})").containsMatchIn(line)) issues.add("L${index + 1}: merge conflict marker")
                    if (Regex("[ \\t]+$").containsMatchIn(line)) issues.add("L${index + 1}: trailing whitespace")
                    if (line.length > 180) issues.add("L${index + 1}: long line (${line.length} chars)")
                }
                if (content.isNotEmpty() && !content.endsWith("\n")) issues.add("missing final newline")
                if (file.str("path").endsWith(".json")) {
                    try { localJson.parseToJsonElement(content) } catch (error: Exception) { issues.add("invalid JSON: ${error.message}") }
                }
                if (issues.isNotEmpty()) {
                    issueCount += issues.size
                    reports.add("${file.str("path")}\n${issues.take(40).joinToString("\n") { "  • $it" }}")
                }
            }
            if (requested != null) {
                val missing = requested.filter { path -> files.none { it.str("path") == path } }
                missing.forEach { reports.add("$it\n  • file not found") }
                issueCount += missing.size
            }
            return "${files.size} files checked; $issueCount issue${if (issueCount == 1) "" else "s"}.\n${reports.joinToString("\n").ifEmpty { "All deterministic checks passed." }}"
        }
        throw IllegalArgumentException("Unknown or mutating tool: $name")
    }

    private suspend fun previewMutation(projectId: String, name: String, input: JsonObject): JsonObject {
        if (name in MEDIA_MUTATING_TOOL_NAMES) return previewMediaMutation(projectId, name, input)
        if (name in TOOL_PACK_MUTATING_TOOL_NAMES) {
            if (name == "sql_query") {
                val sql = validateReadOnlySqlLocal(input.str("sql"))
                return buildJsonObject {
                    put("path", "external-database")
                    put("diff", "Read-only SQL query against the configured external database:\n\n$sql")
                }
            }
            return previewVoiceMutationLocal(input)
        }
        val path = cleanPath(input["path"])
        val file = findFile(projectId, path)
        var after: String? = null
        when (name) {
            "write_file" -> {
                val content = input.strOrNull("content") ?: throw IllegalArgumentException("write_file requires string content.")
                if (input.bool("createOnly") && file != null) throw IllegalArgumentException("File already exists: $path")
                after = content
            }
            "patch_file" -> {
                if (file == null) throw IllegalArgumentException("Cannot patch missing file: $path")
                val oldText = input.str("oldText")
                val newText = input.strOrNull("newText") ?: throw IllegalArgumentException("patch_file requires string newText.")
                if (oldText.isEmpty()) throw IllegalArgumentException("patch_file requires non-empty oldText.")
                val occurrences = countOccurrences(file.str("content"), oldText)
                if (occurrences == 0) throw IllegalArgumentException("oldText was not found in $path. Read the file and retry.")
                if (occurrences > 1 && !input.bool("replaceAll")) throw IllegalArgumentException("oldText occurs $occurrences times. Add context or set replaceAll explicitly.")
                after = if (input.bool("replaceAll")) file.str("content").replace(oldText, newText) else file.str("content").replaceFirst(oldText, newText)
            }
            "delete_file" -> {
                if (file == null) throw IllegalArgumentException("Cannot delete missing file: $path")
            }
            else -> throw IllegalArgumentException("Unsupported mutation: $name")
        }
        return buildJsonObject {
            put("path", path)
            put("diff", makeDiff(path, file?.str("content"), after))
        }
    }

    private suspend fun loadProjectFilesLocal(projectId: String): List<Pair<String, String>> {
        val files = store.list("file").filter { it.str("projectId") == projectId }.sortedBy { it.str("path") }
        if (files.size > SANDBOX_MAX_SYNC_FILES) {
            throw IllegalStateException("Project has ${files.size} files; the CodeSandbox sync limit is $SANDBOX_MAX_SYNC_FILES.")
        }
        val totalBytes = files.sumOf { it.str("content").toByteArray(Charsets.UTF_8).size }
        if (totalBytes > SANDBOX_MAX_SYNC_BYTES) {
            throw IllegalStateException("Project files total $totalBytes bytes; the CodeSandbox sync limit is $SANDBOX_MAX_SYNC_BYTES bytes.")
        }
        return files.map { it.str("path") to it.str("content") }
    }

    private suspend fun runSandboxCommandLocal(projectId: String, input: JsonObject, existingSandboxId: String?, apiKey: String): Pair<String, String> {
        if (apiKey.isBlank()) {
            throw IllegalStateException("CodeSandbox is not configured. Add a CodeSandbox API key in Settings \u2192 Capabilities, or set CSB_API_KEY on the backend.")
        }
        val command = validateSandboxCommandLocal(input)
        val files = loadProjectFilesLocal(projectId)
        return executeSandboxCommandLocal(apiKey, existingSandboxId, command, files)
    }

    /** Hibernate the run's sandbox after completion/failure/cancel (best-effort, mirrors web releaseSandbox). */
    private suspend fun releaseSandboxLocal(sandboxId: String?) {
        val id = sandboxId?.takeIf { it.isNotBlank() } ?: return
        val apiKey = resolveCodeSandboxApiKey(store.preferences())
        if (apiKey.isBlank()) return
        withContext(Dispatchers.IO) { CsSandboxApi.hibernate(apiKey, id) }
    }

    private suspend fun commitMutation(projectId: String, name: String, input: JsonObject): String {
        val preview = previewMutation(projectId, name, input)
        val path = preview.str("path")
        val file = findFile(projectId, path)
        if (name == "delete_file") {
            if (file != null) store.delete("file", file.str("id"))
            return "Deleted $path."
        }
        val content = when (name) {
            "write_file" -> input.str("content")
            "patch_file" -> {
                val current = file?.str("content") ?: ""
                val oldText = input.str("oldText")
                val newText = input.str("newText")
                if (input.bool("replaceAll")) current.replace(oldText, newText) else current.replaceFirst(oldText, newText)
            }
            else -> throw IllegalArgumentException("Unsupported mutation: $name")
        }
        if (file == null) {
            val id = newId()
            val timestamp = nowIso()
            store.put("file", id, buildJsonObject {
                put("id", id); put("projectId", projectId); put("path", path); put("content", content)
                put("createdAt", timestamp); put("updatedAt", timestamp)
            })
            return "Created $path (${content.length} chars)."
        }
        val map = file.toMutableMap().apply {
            put("content", JsonPrimitive(content))
            put("updatedAt", JsonPrimitive(nowIso()))
        }
        store.put("file", file.str("id"), JsonObject(map))
        return "Updated $path (${content.length} chars)."
    }

    // ------------------------------------------------------------------
    // Web, Exa, image, and PDF tools (parity with the web media-tools).
    // ------------------------------------------------------------------

    private val localHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val localImageHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val localJsonMediaType = "application/json; charset=utf-8".toMediaType()

    private fun jsonIntOrNull(input: JsonObject, key: String): Int? =
        (input[key] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()?.toInt()

    private fun slugifyMedia(value: String): String =
        value.lowercase().replace(Regex("[^a-z0-9]+"), "-").replace(Regex("^-+|-+$"), "").take(40).ifEmpty { "document" }

    private fun defaultMediaPath(name: String, input: JsonObject): String {
        val explicit = input.strOrNull("path")?.takeIf { it.isNotBlank() }
        if (explicit != null) return cleanPath(JsonPrimitive(explicit))
        if (name == "generate_image") {
            val prompt = input.strOrNull("prompt") ?: "image"
            return "assets/generated-${slugifyMedia(prompt)}.png"
        }
        if (name == "generate_video") {
            val prompt = input.strOrNull("prompt") ?: "video"
            return "assets/generated-${slugifyMedia(prompt)}.mp4"
        }
        val title = input.strOrNull("title")?.takeIf { it.isNotBlank() } ?: "document"
        return "docs/${slugifyMedia(title)}.pdf"
    }

    private fun mimeForMediaPath(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            else -> "image/png"
        }
    }

    private fun sniffImageMime(bytes: ByteArray): String? {
        if (bytes.size >= 8 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() && bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte()) return "image/png"
        if (bytes.size >= 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte()) return "image/jpeg"
        if (bytes.size >= 12 && bytes.copyOfRange(0, 4).toString(Charsets.ISO_8859_1) == "RIFF" && bytes.copyOfRange(8, 12).toString(Charsets.ISO_8859_1) == "WEBP") return "image/webp"
        if (bytes.size >= 6 && bytes.copyOfRange(0, 6).toString(Charsets.ISO_8859_1).startsWith("GIF")) return "image/gif"
        return null
    }

    private fun decodeStoredBinary(content: String, path: String): ByteArray {
        var data = content.trim()
        val dataUrl = Regex("^data:([^;,]+)(?:;[^,]*)?;base64,([\\s\\S]*)$").find(data)
        if (dataUrl != null) {
            data = dataUrl.groupValues[2]
        } else if (data.startsWith("base64:")) {
            data = data.substring("base64:".length)
        }
        data = data.replace(Regex("\\s+"), "")
        if (data.isEmpty() || !Regex("^[A-Za-z0-9+/]+={0,2}$").matches(data)) {
            throw IllegalArgumentException("$path does not contain decodable binary content. Save images/PDFs with generate_image/create_pdf or upload them as attachments.")
        }
        val bytes = try {
            Base64.decode(data, Base64.DEFAULT)
        } catch (error: Exception) {
            throw IllegalArgumentException("$path does not contain decodable binary content.")
        }
        if (bytes.size > 8_000_000) throw IllegalArgumentException("$path is too large to process (${bytes.size} bytes).")
        return bytes
    }

    /**
     * Literal-host SSRF guard for tool fetches (same residual DNS-rebinding
     * caveat as the web policy). allowPrivate is only for endpoints the user
     * explicitly configured (self-hosted SearXNG/Firecrawl on their LAN);
     * cloud-metadata hosts stay blocked either way.
     */
    private fun assertPublicHttpUrl(rawUrl: String, allowPrivate: Boolean = false): URL {
        val parsed = try {
            URL(rawUrl.trim())
        } catch (error: Exception) {
            throw IllegalArgumentException("Invalid URL: $rawUrl")
        }
        val scheme = parsed.protocol.lowercase()
        if (scheme != "http" && scheme != "https") throw IllegalArgumentException("Only http(s) URLs are allowed.")
        val host = parsed.host.lowercase()
        if (host.isBlank() || host == "metadata.google.internal" || host == "169.254.169.254") {
            throw IllegalArgumentException("That host is not allowed.")
        }
        if (!allowPrivate) {
            if (host == "localhost" || host.endsWith(".local")) {
                throw IllegalArgumentException("That host is not allowed.")
            }
            val ipv4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$").find(host)
            if (ipv4 != null) {
                val parts = ipv4.groupValues.drop(1).map { it.toInt() }
                val a = parts[0]; val b = parts[1]
                val blocked = a == 0 || a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254) || a >= 224
                if (blocked) throw IllegalArgumentException("That host is not allowed.")
            }
            if (host.contains(':')) {
                if (host == "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
                    throw IllegalArgumentException("That host is not allowed.")
                }
            }
        }
        return parsed
    }

    private fun resolveWebUrl(href: String, base: String): String? {
        val cleaned = href.trim()
        if (cleaned.isEmpty() || cleaned.startsWith("#") || Regex("^(javascript|mailto|tel|data):", RegexOption.IGNORE_CASE).containsMatchIn(cleaned)) return null
        return try {
            val url = URL(URL(base), cleaned)
            val scheme = url.protocol.lowercase()
            if (scheme == "http" || scheme == "https") url.toString() else null
        } catch (error: Exception) {
            null
        }
    }

    private fun httpGetFollowingRedirects(startUrl: String, accept: String, maxBytes: Int, headers: Map<String, String> = emptyMap(), allowPrivate: Boolean = false): Triple<ByteArray, String, String> {
        var current = assertPublicHttpUrl(startUrl, allowPrivate).toString()
        var redirects = 0
        var result: Triple<ByteArray, String, String>? = null
        while (result == null) {
            val builder = Request.Builder()
                .url(current)
                .header("user-agent", "PocketHarness/1.0 (user-enabled research tool)")
                .header("accept", accept)
            headers.forEach { (name, value) -> builder.header(name, value) }
            val request = builder.get().build()
            val response = try {
                localHttpClient.newCall(request).execute()
            } catch (error: IOException) {
                throw IllegalStateException("Could not reach $current: ${error.message ?: error.javaClass.simpleName}")
            }
            response.use { resp ->
                val code = resp.code
                if (code in 300..399) {
                    if (redirects >= 5) throw IllegalStateException("Too many redirects for $startUrl.")
                    val location = resp.header("Location") ?: throw IllegalStateException("Remote server returned $code without a Location header.")
                    val next = resolveWebUrl(location, current) ?: throw IllegalArgumentException("Redirected to an unsupported URL.")
                    current = assertPublicHttpUrl(next, allowPrivate).toString()
                    redirects += 1
                } else {
                    if (!resp.isSuccessful) throw IllegalStateException("Remote server returned $code for $startUrl.")
                    val body = resp.body ?: throw IllegalStateException("Remote server returned no body for $startUrl.")
                    val declared = body.contentLength()
                    if (declared > maxBytes) throw IllegalStateException("Remote response is too large ($declared bytes).")
                    val bytes = body.bytes()
                    if (bytes.size > maxBytes) throw IllegalStateException("Remote response is too large (${bytes.size} bytes).")
                    result = Triple(bytes, resp.header("Content-Type") ?: "", current)
                }
            }
        }
        return result!!
    }

    private fun httpPostJson(url: String, bodyJson: String, headers: Map<String, String>, client: OkHttpClient): Pair<Int, String> {
        val builder = Request.Builder().url(url).header("content-type", "application/json")
        headers.forEach { (name, value) -> builder.header(name, value) }
        builder.post(bodyJson.toRequestBody(localJsonMediaType))
        val response = try {
            client.newCall(builder.build()).execute()
        } catch (error: IOException) {
            throw IllegalStateException("Could not reach the endpoint: ${error.message ?: error.javaClass.simpleName}")
        }
        return response.use { resp -> resp.code to (resp.body?.string() ?: "") }
    }

    private fun fetchBinaryBytes(url: String, kind: String): ByteArray {
        val cap = when (kind) { "pdf" -> 20_000_000; "video" -> 2_900_000; else -> 4_000_000 }
        val (bytes, contentType, _) = httpGetFollowingRedirects(url, when (kind) { "pdf" -> "application/pdf,*/*"; "video" -> "video/*,*/*"; else -> "image/*,*/*" }, cap)
        val type = contentType.lowercase()
        if (kind == "image" && !type.contains("image/") && sniffImageMime(bytes) == null) {
            throw IllegalArgumentException("That URL did not return an image.")
        }
        if (kind == "pdf" && !type.contains("pdf") && !bytes.copyOfRange(0, minOf(5, bytes.size)).toString(Charsets.ISO_8859_1).startsWith("%PDF-")) {
            throw IllegalArgumentException("That URL did not return a PDF.")
        }
        if (kind == "video") {
            val isMp4 = bytes.size >= 8 && bytes[4] == 0x66.toByte() && bytes[5] == 0x74.toByte() && bytes[6] == 0x79.toByte() && bytes[7] == 0x70.toByte()
            val isWebm = bytes.size >= 4 && bytes[0] == 0x1a.toByte() && bytes[1] == 0x45.toByte() && bytes[2] == 0xdf.toByte() && bytes[3] == 0xa3.toByte()
            if (!type.contains("video/") && !isMp4 && !isWebm) {
                throw IllegalArgumentException("That URL did not return a video.")
            }
        }
        return bytes
    }

    private fun decodeHtmlText(value: String): String {
        val named = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "#39" to "'", "apos" to "'", "nbsp" to " ")
        val stripped = value.replace(Regex("<[^>]+>"), "")
        val decoded = Regex("&(#x[0-9a-fA-F]+|#\\d+|[a-zA-Z]+);").replace(stripped) { match ->
            val key = match.groupValues[1]
            named[key] ?: when {
                key.startsWith("#x") || key.startsWith("#X") -> runCatching { String(Character.toChars(key.substring(2).toInt(16))) }.getOrNull() ?: match.value
                key.startsWith("#") -> runCatching { String(Character.toChars(key.substring(1).toInt())) }.getOrNull() ?: match.value
                else -> match.value
            }
        }
        return decoded.replace(Regex("\\s+"), " ").trim()
    }

    private fun unwrapDdGRedirect(target: String): String {
        return try {
            val parsed = URL(URL("https://duckduckgo.com"), target)
            val query = parsed.query
            val forwarded = query?.split('&')?.firstOrNull { it.startsWith("uddg=") }?.substringAfter('=')
            if (!forwarded.isNullOrEmpty()) URLDecoder.decode(forwarded, "UTF-8") else parsed.toString()
        } catch (error: Exception) {
            target
        }
    }

    private fun parseDuckHtmlResults(text: String): List<Triple<String, String, String>> {
        val blocks = text.split("class=\"result results_links").drop(1).take(8)
        return blocks.flatMap { block ->
            val link = Regex("class=\"result__a\"[^>]*href=\"([^\"]+)\"[^>]*>([\\s\\S]*?)</a>", RegexOption.DOT_MATCHES_ALL).find(block)
                ?: Regex("href=\"([^\"]+)\"[^>]*class=\"result__a\"[^>]*>([\\s\\S]*?)</a>", RegexOption.DOT_MATCHES_ALL).find(block)
                ?: return@flatMap emptyList()
            val snippet = Regex("class=\"result__snippet\"[^>]*>([\\s\\S]*?)</(?:a|div)>", RegexOption.DOT_MATCHES_ALL).find(block)?.groupValues?.get(1) ?: ""
            listOf(Triple(decodeHtmlText(link.groupValues[2]), unwrapDdGRedirect(decodeHtmlText(link.groupValues[1])), decodeHtmlText(snippet)))
        }
    }

    private fun parseDuckLiteResults(text: String): List<Triple<String, String, String>> {
        val both = setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        val snippets = Regex("class=['\"]result-snippet['\"][^>]*>([\\s\\S]*?)</td>", both).findAll(text).map { decodeHtmlText(it.groupValues[1]) }.toList()
        val results = mutableListOf<Triple<String, String, String>>()
        for (anchor in Regex("<a\\b([^>]*)>([\\s\\S]*?)</a>", both).findAll(text)) {
            val attributes = anchor.groupValues[1]
            if (!Regex("class=['\"]result-link['\"]", RegexOption.IGNORE_CASE).containsMatchIn(attributes)) continue
            val href = Regex("href=\"([^\"]*)\"", RegexOption.IGNORE_CASE).find(attributes)?.groupValues?.get(1)
                ?: Regex("href='([^']*)'", RegexOption.IGNORE_CASE).find(attributes)?.groupValues?.get(1)
                ?: continue
            results.add(Triple(decodeHtmlText(anchor.groupValues[2]), unwrapDdGRedirect(decodeHtmlText(href)), snippets.getOrElse(results.size) { "" }))
            if (results.size >= 8) break
        }
        return results
    }

    private fun searchDuckDuckGoLocal(query: String): String {
        val failures = mutableListOf<String>()
        val endpoints = listOf("html.duckduckgo.com" to "https://html.duckduckgo.com/html/", "lite.duckduckgo.com" to "https://lite.duckduckgo.com/lite/")
        for ((label, endpoint) in endpoints) {
            try {
                val url = "$endpoint?q=${java.net.URLEncoder.encode(query, "UTF-8")}"
                val (bytes, _, _) = httpGetFollowingRedirects(url, "text/html", 2_000_000)
                val text = bytes.toString(Charsets.UTF_8)
                val results = if (label.startsWith("html")) parseDuckHtmlResults(text) else parseDuckLiteResults(text)
                if (results.isNotEmpty()) {
                    val body = results.mapIndexed { index, result -> "${index + 1}. ${result.first}\n${result.second}\n${result.third.ifEmpty { "No snippet returned." }}" }.joinToString("\n\n")
                    return "DuckDuckGo results for $query ($label):\n\n$body"
                }
                failures.add("$label: markup returned no parseable results")
            } catch (error: Exception) {
                failures.add("$label: ${error.message ?: "request failed"}")
            }
        }
        throw IllegalStateException("DuckDuckGo search is unavailable right now (${failures.distinct().joinToString("; ")}). The shared endpoint is usually rate limiting the server. Retry in a minute, or answer from sources with web_fetch.")
    }

    private fun scrapeHtmlLocal(html: String, finalUrl: String): String {
        val opts = setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        val title = decodeHtmlText(Regex("<title[^>]*>([\\s\\S]*?)</title>", opts).find(html)?.groupValues?.get(1) ?: "")
        val metaDescription = decodeHtmlText(
            Regex("<meta[^>]+(?:name|property)=[\"'](?:description|og:description)[\"'][^>]+content=[\"']([^\"']*)[\"']", opts).find(html)?.groupValues?.get(1)
                ?: Regex("<meta[^>]+content=[\"']([^\"']*)[\"'][^>]+(?:name|property)=[\"'](?:description|og:description)[\"']", opts).find(html)?.groupValues?.get(1)
                ?: ""
        )
        val headings = mutableListOf<String>()
        for (match in Regex("<h([1-3])\\b[^>]*>([\\s\\S]*?)</h\\1>", opts).findAll(html)) {
            val text = decodeHtmlText(match.groupValues[2])
            if (text.isNotEmpty()) headings.add("${"#".repeat(match.groupValues[1].toInt())} $text")
            if (headings.size >= 20) break
        }
        val links = mutableListOf<Pair<String, String>>()
        val seenLinks = mutableSetOf<String>()
        for (match in Regex("<a\\b[^>]*href=[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", opts).findAll(html)) {
            val url = resolveWebUrl(match.groupValues[1], finalUrl) ?: continue
            if (!seenLinks.add(url)) continue
            links.add(decodeHtmlText(match.groupValues[2]).take(80) to url)
            if (links.size >= 50) break
        }
        val images = mutableListOf<String>()
        val seenImages = mutableSetOf<String>()
        for (match in Regex("<img\\b[^>]*src=[\"']([^\"']+)[\"']", opts).findAll(html)) {
            val url = resolveWebUrl(match.groupValues[1], finalUrl) ?: continue
            if (!seenImages.add(url)) continue
            images.add(url)
            if (images.size >= 20) break
        }
        val bodyText = decodeHtmlText(
            html.replace(Regex("<script\\b[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), " ")
                .replace(Regex("<style\\b[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), " ")
                .replace(Regex("</(?:p|div|li|h[1-6]|tr|section|article)>", RegexOption.IGNORE_CASE), "\n")
        )
        val sections = mutableListOf("URL: $finalUrl")
        if (title.isNotEmpty()) sections.add("Title: $title")
        if (metaDescription.isNotEmpty()) sections.add("Description: ${metaDescription.take(500)}")
        if (headings.isNotEmpty()) sections.add("Headings:\n${headings.joinToString("\n")}")
        if (links.isNotEmpty()) sections.add("Links (${links.size}):\n${links.joinToString("\n") { "- ${it.first.ifEmpty { it.second }} → ${it.second}" }}")
        if (images.isNotEmpty()) sections.add("Images (${images.size}):\n${images.joinToString("\n") { "- $it" }}")
        sections.add("--- Text ---\n${bodyText.take(60_000)}${if (bodyText.length > 60_000) "\n… content truncated …" else ""}")
        return sections.joinToString("\n\n")
    }

    private fun executeWebTool(name: String, input: JsonObject): String {
        if (name == "web_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("web_search requires a non-empty query.")
            return searchDuckDuckGoLocal(query)
        }
        if (name == "web_fetch" || name == "web_scrape") {
            val url = input.strOrNull("url") ?: throw IllegalArgumentException("$name requires a URL.")
            val (bytes, contentType, finalUrl) = httpGetFollowingRedirects(url, "text/html,text/plain,application/json", 3_000_000)
            val text = bytes.toString(Charsets.UTF_8)
            val type = contentType.lowercase()
            if (!type.contains("html")) {
                return "URL: $finalUrl\nContent-Type: $contentType\n\n${text.take(60_000)}${if (text.length > 60_000) "\n… content truncated …" else ""}"
            }
            if (name == "web_scrape") return scrapeHtmlLocal(text, finalUrl)
            val cleaned = decodeHtmlText(
                text.replace(Regex("<script\\b[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), " ")
                    .replace(Regex("<style\\b[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), " ")
                    .replace(Regex("</(?:p|div|li|h[1-6]|tr)>", RegexOption.IGNORE_CASE), "\n")
            )
            return "URL: $finalUrl\nContent-Type: $contentType\n\n${cleaned.take(60_000)}${if (cleaned.length > 60_000) "\n… content truncated …" else ""}"
        }
        throw IllegalArgumentException("Unknown web tool: $name")
    }

    private fun executeExaSearch(input: JsonObject, apiKey: String): String {
        val key = apiKey.trim()
        if (key.isEmpty()) throw IllegalStateException("Exa search is not configured. Add your Exa API key in Capabilities settings.")
        val query = input.str("query").trim().take(500)
        if (query.isEmpty()) throw IllegalArgumentException("exa_search requires a non-empty query.")
        val numResults = (jsonIntOrNull(input, "numResults") ?: 5).coerceIn(1, 10)
        val includeDomains = (input.arr("includeDomains") ?: buildJsonArray {})
            .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            .map { it.trim().lowercase() }
            .filter { Regex("^[a-z0-9.-]+\\.[a-z]{2,}$").matches(it) }
            .take(8)
        val body = buildJsonObject {
            put("query", JsonPrimitive(query))
            put("numResults", JsonPrimitive(numResults))
            put("type", JsonPrimitive("auto"))
            if (includeDomains.isNotEmpty()) put("includeDomains", buildJsonArray { includeDomains.forEach { add(JsonPrimitive(it)) } })
            put("contents", buildJsonObject { put("highlights", buildJsonObject { put("maxCharacters", JsonPrimitive(800)) }) })
        }.toString()
        val (code, text) = httpPostJson("https://api.exa.ai/search", body, mapOf("x-api-key" to key), localHttpClient)
        if (code !in 200..299) throw IllegalStateException("Exa search failed with HTTP $code: ${text.take(300)}")
        val parsed = try {
            localJson.parseToJsonElement(text) as? JsonObject
        } catch (error: Exception) {
            null
        } ?: throw IllegalStateException("Exa search returned an unreadable response.")
        val results = (parsed.arr("results") ?: buildJsonArray {})
            .mapNotNull { it as? JsonObject }
            .filter { it.strOrNull("url") != null }
        if (results.isEmpty()) return "Exa found no results for \"$query\"."
        val formatted = results.mapIndexed { index, item ->
            val url = item.str("url")
            val highlight = (item.arr("highlights") ?: buildJsonArray {})
                .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                .joinToString(" ").trim()
                .ifEmpty { item.str("text").trim().take(800) }
            val meta = listOf(item.strOrNull("publishedDate"), item.strOrNull("author")).filterNotNull().joinToString(" · ")
            buildString {
                append("${index + 1}. ${item.str("title").ifBlank { url }}\n$url")
                if (meta.isNotEmpty()) append("\n$meta")
                if (highlight.isNotEmpty()) append("\n$highlight")
            }
        }.joinToString("\n\n")
        return "Exa results for $query:\n\n$formatted".take(30_000)
    }

    // ------------------------------------------------------------------
    // Local data tools: calculator and CSV/JSON table analysis
    // (parity with the web data-tools module).
    // ------------------------------------------------------------------

    private sealed class CalcToken {
        data class Num(val value: Double) : CalcToken()
        data class Ident(val value: String) : CalcToken()
        data class Op(val value: String) : CalcToken()
        object LParen : CalcToken()
        object RParen : CalcToken()
        object Comma : CalcToken()
    }

    private data class CalcFunctionSpec(val minArgs: Int, val maxArgs: Int, val fn: (List<Double>) -> Double)

    private val calculatorConstants = mapOf("pi" to Math.PI, "e" to Math.E, "tau" to Math.PI * 2)
    private val calculatorFunctions = mapOf(
        "sqrt" to CalcFunctionSpec(1, 1) { args -> Math.sqrt(args[0]) },
        "abs" to CalcFunctionSpec(1, 1) { args -> Math.abs(args[0]) },
        "floor" to CalcFunctionSpec(1, 1) { args -> Math.floor(args[0]) },
        "ceil" to CalcFunctionSpec(1, 1) { args -> Math.ceil(args[0]) },
        "round" to CalcFunctionSpec(1, 2) { args ->
            if (args.size == 1) {
                Math.round(args[0]).toDouble()
            } else {
                val factor = Math.pow(10.0, Math.floor(args[1]))
                Math.round(args[0] * factor) / factor
            }
        },
        "min" to CalcFunctionSpec(1, 32) { args -> args.minOrNull() ?: 0.0 },
        "max" to CalcFunctionSpec(1, 32) { args -> args.maxOrNull() ?: 0.0 },
        "pow" to CalcFunctionSpec(2, 2) { args -> Math.pow(args[0], args[1]) },
        "exp" to CalcFunctionSpec(1, 1) { args -> Math.exp(args[0]) },
        "ln" to CalcFunctionSpec(1, 1) { args -> Math.log(args[0]) },
        "log" to CalcFunctionSpec(1, 1) { args -> Math.log10(args[0]) },
        "log2" to CalcFunctionSpec(1, 1) { args -> Math.log(args[0]) / Math.log(2.0) },
        "sin" to CalcFunctionSpec(1, 1) { args -> Math.sin(args[0]) },
        "cos" to CalcFunctionSpec(1, 1) { args -> Math.cos(args[0]) },
        "tan" to CalcFunctionSpec(1, 1) { args -> Math.tan(args[0]) },
    )

    private fun formatCalculatorNumber(value: Double): String {
        if (!value.isFinite()) return value.toString()
        if (value == Math.floor(value) && Math.abs(value) < 1e15) return value.toLong().toString()
        var formatted = String.format(java.util.Locale.US, "%.12g", value)
        if (!formatted.contains('e') && !formatted.contains('E') && formatted.contains('.')) {
            formatted = formatted.trimEnd('0').trimEnd('.')
        }
        return formatted
    }

    private fun tokenizeCalculator(source: String): List<CalcToken> {
        val tokens = mutableListOf<CalcToken>()
        var index = 0
        val numberPattern = Regex("^(\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?")
        val identPattern = Regex("^[A-Za-z_][A-Za-z0-9_]*")
        while (index < source.length) {
            val ch = source[index]
            if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') { index += 1; continue }
            if ((ch in '0'..'9') || ch == '.') {
                val match = numberPattern.find(source.substring(index))
                    ?: throw IllegalArgumentException("Invalid number at position $index.")
                tokens.add(CalcToken.Num(match.value.toDouble()))
                index += match.value.length
                continue
            }
            if ((ch in 'A'..'Z') || (ch in 'a'..'z') || ch == '_') {
                val match = identPattern.find(source.substring(index))
                    ?: throw IllegalArgumentException("Invalid name at position $index.")
                tokens.add(CalcToken.Ident(match.value.lowercase()))
                index += match.value.length
                continue
            }
            when (ch) {
                '(' -> { tokens.add(CalcToken.LParen); index += 1; continue }
                ')' -> { tokens.add(CalcToken.RParen); index += 1; continue }
                ',' -> { tokens.add(CalcToken.Comma); index += 1; continue }
                '+', '-', '*', '/', '%', '^' -> { tokens.add(CalcToken.Op(ch.toString())); index += 1; continue }
            }
            throw IllegalArgumentException("Unexpected character \"$ch\" at position $index.")
        }
        return tokens
    }

    private fun evaluateCalculatorExpression(source: String): Double {
        val tokens = tokenizeCalculator(source)
        if (tokens.isEmpty()) throw IllegalArgumentException("Expression is empty.")
        val parser = CalculatorParser(tokens)
        return parser.parse()
    }

    private inner class CalculatorParser(private val tokens: List<CalcToken>) {
        private var pos = 0

        private fun peek(): CalcToken? = tokens.getOrNull(pos)

        private fun describe(token: CalcToken?): String = when (token) {
            null -> "end of expression"
            is CalcToken.Num -> token.value.toString()
            is CalcToken.Ident -> "\"" + token.value + "\""
            is CalcToken.Op -> "\"" + token.value + "\""
            CalcToken.LParen -> "\"(\""
            CalcToken.RParen -> "\")\""
            CalcToken.Comma -> "\",\""
        }

        fun parse(): Double {
            val result = parseExpression(0)
            if (pos < tokens.size) throw IllegalArgumentException("Unexpected " + describe(peek()) + " after the expression.")
            if (!result.isFinite()) throw IllegalArgumentException("The expression does not produce a finite number.")
            return result
        }

        private fun parseExpression(depth: Int): Double {
            var left = parseTerm(depth)
            while (true) {
                val token = peek() as? CalcToken.Op ?: return left
                if (token.value != "+" && token.value != "-") return left
                pos += 1
                val right = parseTerm(depth)
                left = if (token.value == "+") left + right else left - right
            }
        }

        private fun parseTerm(depth: Int): Double {
            var left = parsePower(depth)
            while (true) {
                val token = peek() as? CalcToken.Op ?: return left
                if (token.value != "*" && token.value != "/" && token.value != "%") return left
                pos += 1
                val right = parsePower(depth)
                when (token.value) {
                    "*" -> left *= right
                    "/" -> {
                        if (right == 0.0) throw IllegalArgumentException("Division by zero.")
                        left /= right
                    }
                    else -> {
                        if (right == 0.0) throw IllegalArgumentException("Modulo by zero.")
                        left %= right
                    }
                }
            }
        }

        private fun parsePower(depth: Int): Double {
            val base = parseUnary(depth)
            val token = peek() as? CalcToken.Op
            if (token != null && token.value == "^") {
                pos += 1
                return Math.pow(base, parsePower(depth))
            }
            return base
        }

        private fun parseUnary(depth: Int): Double {
            if (depth > 60) throw IllegalArgumentException("Expression is nested too deeply.")
            val token = peek() as? CalcToken.Op
            if (token != null && token.value == "-") { pos += 1; return -parseUnary(depth + 1) }
            if (token != null && token.value == "+") { pos += 1; return parseUnary(depth + 1) }
            return parsePrimary(depth)
        }

        private fun parsePrimary(depth: Int): Double {
            val token = peek() ?: throw IllegalArgumentException("Unexpected end of expression.")
            return when (token) {
                is CalcToken.Num -> { pos += 1; token.value }
                CalcToken.LParen -> {
                    pos += 1
                    val value = parseExpression(depth + 1)
                    if (peek() != CalcToken.RParen) throw IllegalArgumentException("Expected \")\" but found " + describe(peek()) + ".")
                    pos += 1
                    value
                }
                is CalcToken.Ident -> {
                    val name = token.value
                    pos += 1
                    if (peek() == CalcToken.LParen) {
                        val spec = calculatorFunctions[name] ?: throw IllegalArgumentException("Unknown function \"" + name + "\".")
                        pos += 1
                        val args = mutableListOf<Double>()
                        if (peek() != CalcToken.RParen) {
                            while (true) {
                                args.add(parseExpression(depth + 1))
                                if (peek() != CalcToken.Comma) break
                                pos += 1
                            }
                        }
                        if (peek() != CalcToken.RParen) throw IllegalArgumentException("Expected \")\" after " + name + " arguments but found " + describe(peek()) + ".")
                        pos += 1
                        if (args.size < spec.minArgs || args.size > spec.maxArgs) {
                            val expected = if (spec.minArgs == spec.maxArgs) spec.minArgs.toString() else spec.minArgs.toString() + "-" + spec.maxArgs
                            throw IllegalArgumentException(name + " expects " + expected + " argument(s), got " + args.size + ".")
                        }
                        spec.fn(args)
                    } else {
                        calculatorConstants[name] ?: throw IllegalArgumentException("Unknown name \"" + name + "\". Constants: pi, e, tau.")
                    }
                }
                else -> throw IllegalArgumentException("Unexpected " + describe(token) + ".")
            }
        }
    }

    private fun parseCsvLocal(text: String): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        var row = mutableListOf<String>()
        val field = StringBuilder()
        var inQuotes = false
        var index = 0
        fun pushField() { row.add(field.toString()); field.setLength(0) }
        fun pushRow() { pushField(); rows.add(row); row = mutableListOf() }
        while (index < text.length) {
            val ch = text[index]
            if (inQuotes) {
                if (ch == '"') {
                    if (index + 1 < text.length && text[index + 1] == '"') { field.append('"'); index += 2; continue }
                    inQuotes = false; index += 1; continue
                }
                field.append(ch); index += 1; continue
            }
            if (ch == '"' && field.isEmpty()) { inQuotes = true; index += 1; continue }
            if (ch == ',') { pushField(); index += 1; continue }
            if (ch == '\r') { index += 1; continue }
            if (ch == '\n') { pushRow(); index += 1; continue }
            field.append(ch); index += 1
        }
        if (inQuotes) throw IllegalArgumentException("CSV ends inside a quoted field.")
        if (field.isNotEmpty() || row.isNotEmpty()) pushRow()
        return rows.filter { !(it.size == 1 && it[0].trim().isEmpty()) }
    }

    private fun cellToNumberLocal(value: Any?): Double? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }
        is String -> {
            val cleaned = value.trim().replace("\$", "").replace(",", "")
            if (cleaned.isEmpty()) null else cleaned.toDoubleOrNull()?.takeIf { it.isFinite() }
        }
        else -> null
    }

    private fun cellToJsonElementLocal(value: Any?): JsonElement = when (value) {
        null -> JsonNull
        is String -> JsonPrimitive(value)
        is Boolean -> JsonPrimitive(value)
        is Int -> JsonPrimitive(value)
        is Long -> JsonPrimitive(value)
        is Number -> {
            val d = value.toDouble()
            if (d.isFinite()) JsonPrimitive(d) else JsonPrimitive(d.toString())
        }
        is Map<*, *> -> buildJsonObject { value.forEach { (k, v) -> put(k.toString(), cellToJsonElementLocal(v)) } }
        is List<*> -> buildJsonArray { value.forEach { add(cellToJsonElementLocal(it)) } }
        else -> JsonPrimitive(value.toString())
    }

    private fun jsonElementToCellLocal(value: JsonElement): Any? = when (value) {
        is JsonNull -> null
        is JsonPrimitive -> {
            if (value.isString) {
                value.content
            } else {
                when (value.content) {
                    "true" -> true
                    "false" -> false
                    else -> value.content.toLongOrNull() ?: value.content.toDoubleOrNull() ?: value.content
                }
            }
        }
        is JsonArray -> value.map { jsonElementToCellLocal(it) }
        is JsonObject -> value.mapValues { (_, v) -> jsonElementToCellLocal(v) }
    }

    private fun summarizeRowsLocal(rows: List<Map<String, Any?>>, label: String): String {
        val columns = mutableListOf<String>()
        for (row in rows) {
            for (key in row.keys) {
                if (key !in columns) columns.add(key)
            }
            if (columns.size >= 40) break
        }
        val cappedColumns = columns.take(40)
        val lines = mutableListOf<String>()
        lines.add("Table: $label")
        lines.add("Rows: ${rows.size}")
        lines.add("Columns: " + if (columns.isEmpty()) "(none)" else columns.joinToString(", "))
        lines.add("")
        lines.add("Column details:")
        for (column in cappedColumns) {
            val values = rows.mapNotNull { row ->
                val v = row[column]
                if (v == null || (v is String && v.trim().isEmpty())) null else v
            }
            val numbers = values.mapNotNull { cellToNumberLocal(it) }
            val distinct = values.map { cellToJsonElementLocal(it).toString() }.toSet().size
            if (values.isNotEmpty() && numbers.size >= Math.ceil(values.size * 0.7).toInt()) {
                val sorted = numbers.sorted()
                val sum = numbers.sum()
                val median = if (sorted.size % 2 == 1) sorted[sorted.size / 2] else (sorted[sorted.size / 2 - 1] + sorted[sorted.size / 2]) / 2
                lines.add(
                    "- $column (number): count=${numbers.size}, min=${formatCalculatorNumber(sorted.first())}, max=${formatCalculatorNumber(sorted.last())}, sum=${formatCalculatorNumber(sum)}, mean=${formatCalculatorNumber(sum / numbers.size)}, median=${formatCalculatorNumber(median)}, distinct=$distinct"
                )
            } else {
                val examples = values.take(50).map { it.toString() }.distinct().take(3)
                val examplesPart = if (examples.isNotEmpty()) ", examples: " + examples.joinToString(", ") { JsonPrimitive(it).toString() } else ""
                lines.add("- $column (text): count=${values.size}, distinct=$distinct$examplesPart")
            }
        }
        val previewCount = minOf(10, rows.size)
        lines.add("")
        lines.add("Preview (first $previewCount rows):")
        for (row in rows.take(10)) {
            val preview = buildJsonObject {
                for (column in cappedColumns) {
                    val raw = row[column]
                    val cell: Any? = if (raw is String && raw.length > 80) raw.take(80) + "…" else raw
                    put(column, cellToJsonElementLocal(cell))
                }
            }
            lines.add(preview.toString())
        }
        return lines.joinToString("\n").take(30_000)
    }

    private suspend fun executeDataTool(projectId: String, name: String, input: JsonObject): String {
        if (name == "calculator") {
            val expression = input.str("expression").trim()
            if (expression.isEmpty()) throw IllegalArgumentException("calculator requires an expression.")
            if (expression.length > 500) throw IllegalArgumentException("Keep calculator expressions under 500 characters.")
            return expression + " = " + formatCalculatorNumber(evaluateCalculatorExpression(expression))
        }
        if (name == "analyze_table") {
            val path = cleanPath(input["path"])
            val file = findFile(projectId, path) ?: throw IllegalArgumentException("File not found: $path")
            val content = file.str("content")
            if (content.startsWith("base64:")) throw IllegalArgumentException("$path is a binary file; analyze_table reads CSV/JSON text files.")
            if (content.length > 2_000_000) throw IllegalArgumentException("$path is too large for table analysis (over ~2M chars). Split it or aggregate it first.")
            val trimmed = content.trim()
            val looksJson = path.lowercase().endsWith(".json") || trimmed.startsWith("[") || trimmed.startsWith("{")
            if (looksJson) {
                val parsed = try {
                    localJson.parseToJsonElement(content)
                } catch (error: Exception) {
                    throw IllegalArgumentException("$path is not valid JSON.")
                }
                val arr = parsed as? JsonArray ?: throw IllegalArgumentException("$path must contain a JSON array of objects for analyze_table.")
                val rows = arr.map { item ->
                    val obj = item as? JsonObject
                    if (obj != null) {
                        obj.mapValues { (_, v) -> jsonElementToCellLocal(v) }
                    } else {
                        mapOf<String, Any?>("value" to jsonElementToCellLocal(item))
                    }
                }
                return summarizeRowsLocal(rows, path)
            }
            val grid = parseCsvLocal(content)
            if (grid.isEmpty()) throw IllegalArgumentException("$path contains no CSV rows.")
            val firstRowNumeric = grid[0].all { it.trim().isEmpty() || cellToNumberLocal(it) != null }
            val header = if (firstRowNumeric) {
                grid[0].indices.map { "col" + (it + 1) }
            } else {
                grid[0].mapIndexed { i, cell -> cell.trim().ifEmpty { "col" + (i + 1) } }
            }
            val dataRows = (if (firstRowNumeric) grid else grid.drop(1)).map { cells ->
                header.mapIndexed { i, key -> key to (cells.getOrElse(i) { "" } as Any?) }.toMap()
            }
            return summarizeRowsLocal(dataRows, path)
        }
        throw IllegalArgumentException("Unknown data tool: $name")
    }

    // ------------------------------------------------------------------
    // Research tools and free-tier search APIs (parity with research-tools.ts).
    // ------------------------------------------------------------------

    private fun encodeComponentLocal(value: String): String = java.net.URLEncoder.encode(value, "UTF-8")

    private fun intInputLocal(input: JsonObject, key: String, fallback: Int, min: Int, max: Int): Int =
        (jsonIntOrNull(input, key) ?: fallback).coerceIn(min, max)

    private fun elementObjectLocal(value: JsonElement?): JsonObject = value as? JsonObject ?: buildJsonObject { }
    private fun elementArrayLocal(value: JsonElement?): JsonArray = value as? JsonArray ?: buildJsonArray { }
    private fun elementStringLocal(value: JsonElement?): String = (value as? JsonPrimitive)?.contentOrNull ?: ""
    private fun elementDoubleLocal(value: JsonElement?): Double? = (value as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()

    private fun fetchJsonLocal(url: String, headers: Map<String, String> = emptyMap(), allowPrivate: Boolean = false): JsonElement {
        val (bytes, _, _) = httpGetFollowingRedirects(url, "application/json", 3_000_000, headers, allowPrivate)
        val text = bytes.toString(Charsets.UTF_8)
        return try {
            localJson.parseToJsonElement(text)
        } catch (error: Exception) {
            throw IllegalStateException("Remote server returned an unreadable response.")
        }
    }

    private fun postJsonLocal(url: String, body: JsonElement, headers: Map<String, String>, client: OkHttpClient = localHttpClient): JsonElement {
        val (code, text) = httpPostJson(url, body.toString(), headers, client)
        if (code !in 200..299) throw IllegalStateException("Remote server returned $code for $url. ${text.take(300)}")
        return try {
            localJson.parseToJsonElement(text)
        } catch (error: Exception) {
            throw IllegalStateException("Remote server returned an unreadable response.")
        }
    }

    private data class RemotePageLocal(val text: String, val contentType: String, val finalUrl: String)

    private fun fetchRemoteLocal(url: String): RemotePageLocal {
        val (bytes, contentType, finalUrl) = httpGetFollowingRedirects(url, "text/html,text/plain,application/json", 3_000_000)
        return RemotePageLocal(bytes.toString(Charsets.UTF_8), contentType, finalUrl)
    }

    private fun decodeHtmlTextPreservingLines(value: String): String {
        val named = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "#39" to "'", "apos" to "'", "nbsp" to " ")
        val stripped = value.replace(Regex("<[^>]+>"), "")
        val decoded = Regex("&(#x[0-9a-fA-F]+|#\\d+|[a-zA-Z]+);").replace(stripped) { match ->
            val key = match.groupValues[1]
            named[key] ?: when {
                key.startsWith("#x") || key.startsWith("#X") -> runCatching { String(Character.toChars(key.substring(2).toInt(16))) }.getOrNull() ?: match.value
                key.startsWith("#") -> runCatching { String(Character.toChars(key.substring(1).toInt())) }.getOrNull() ?: match.value
                else -> match.value
            }
        }
        return decoded
    }

    private fun researchCleanHtmlToText(html: String): String {
        val removableBlocks = Regex("<(script|style|nav|header|footer|aside|form|svg|iframe|button|noscript)\\b[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE)
        val text = decodeHtmlTextPreservingLines(
            html.replace(removableBlocks, " ")
                .replace(Regex("</(?:p|div|li|h[1-6]|tr|section|article|blockquote|pre)>", RegexOption.IGNORE_CASE), "\n")
                .replace(Regex("<br\\s*/?>", RegexOption.IGNORE_CASE), "\n")
        )
        return text.split("\n")
            .map { it.replace(Regex("[ \\t]+"), " ").trim() }
            .filter { it.isNotEmpty() }
            .joinToString("\n")
    }

    private fun researchExtractTitle(html: String): String =
        decodeHtmlText(Regex("<title[^>]*>([\\s\\S]*?)</title>", RegexOption.IGNORE_CASE).find(html)?.groupValues?.get(1) ?: "")

    private fun researchPageLinks(html: String, baseUrl: String): List<String> {
        val links = mutableListOf<String>()
        val seen = mutableSetOf<String>()
        val anchorPattern = Regex("<a\\b[^>]*href=[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", RegexOption.IGNORE_CASE)
        for (match in anchorPattern.findAll(html)) {
            val url = resolveWebUrl(match.groupValues[1], baseUrl) ?: continue
            if (!seen.add(url)) continue
            links.add(url)
            if (links.size >= 200) break
        }
        return links
    }

    private fun researchExtractArticleText(html: String): String {
        val removableBlocks = Regex("<(script|style|nav|header|footer|aside|form|svg|iframe|button|noscript)\\b[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE)
        val withoutRemovable = html.replace(removableBlocks, " ")
        val hasArticle = Regex("<article\\b", RegexOption.IGNORE_CASE).containsMatchIn(withoutRemovable)
        val hasMain = Regex("<main\\b", RegexOption.IGNORE_CASE).containsMatchIn(withoutRemovable)
        val segment = Regex("<article\\b[^>]*>([\\s\\S]*?)</article>", RegexOption.IGNORE_CASE).find(withoutRemovable)?.groupValues?.get(1)
            ?: Regex("<main\\b[^>]*>([\\s\\S]*?)</main>", RegexOption.IGNORE_CASE).find(withoutRemovable)?.groupValues?.get(1)
            ?: Regex("<body\\b[^>]*>([\\s\\S]*?)</body>", RegexOption.IGNORE_CASE).find(withoutRemovable)?.groupValues?.get(1)
            ?: withoutRemovable
        if (!hasArticle && !hasMain) {
            val chunks = segment.split(Regex("</(?:div|section)>", RegexOption.IGNORE_CASE))
            val kept = mutableListOf<String>()
            var keptChars = 0
            for (chunk in chunks) {
                val text = researchCleanHtmlToText(chunk)
                if (text.length < 120) continue
                val linkText = Regex("<a\\b[^>]*>([\\s\\S]*?)</a>", RegexOption.IGNORE_CASE).findAll(chunk)
                    .map { decodeHtmlText(it.groupValues[1]) }.joinToString(" ").trim()
                if (linkText.length > text.length * 0.5) continue
                kept.add(text)
                keptChars += text.length
                if (keptChars > 60_000) break
            }
            if (kept.isNotEmpty()) return kept.joinToString("\n\n")
        }
        return researchCleanHtmlToText(segment)
    }

    private fun researchHostOf(url: String): String = try {
        URL(url).host.lowercase().removePrefix("www.")
    } catch (error: Exception) {
        ""
    }

    private fun researchYoutubeVideoId(rawUrl: String): String? {
        val match = Regex("(?:youtube\\.com/(?:watch\\?v=|shorts/|embed/|live/|v/)|youtu\\.be/)([A-Za-z0-9_-]{11})").find(rawUrl)
        if (match != null) return match.groupValues[1]
        val trimmed = rawUrl.trim()
        return if (Regex("^[A-Za-z0-9_-]{11}\$").matches(trimmed)) trimmed else null
    }

    private fun researchApiKeyFor(toolName: String, preferences: JsonObject): String {
        val prefKey = searchApiPreferenceKey(toolName) ?: return ""
        return preferences.str(prefKey).trim()
    }

    private fun requireResearchKey(label: String, key: String): String {
        if (key.isBlank()) throw IllegalStateException("$label is not configured. Add its free API key in Capabilities settings.")
        return key
    }

    private fun executeResearchTool(name: String, input: JsonObject, preferences: JsonObject): String {
        if (name == "wikipedia_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("wikipedia_search requires a query.")
            val limit = intInputLocal(input, "limit", 8, 1, 10)
            val parsed = fetchJsonLocal("https://en.wikipedia.org/w/api.php?action=opensearch&search=" + encodeComponentLocal(query) + "&limit=" + limit + "&namespace=0&format=json")
            val root = parsed as? JsonArray
            val titles = (root?.getOrNull(1) as? JsonArray)?.map { elementStringLocal(it) } ?: emptyList()
            val descriptions = (root?.getOrNull(2) as? JsonArray)?.map { elementStringLocal(it) } ?: emptyList()
            val urls = (root?.getOrNull(3) as? JsonArray)?.map { elementStringLocal(it) } ?: emptyList()
            if (titles.isEmpty()) return "Wikipedia found no articles for \"$query\"."
            return titles.mapIndexed { i, title ->
                val base = (i + 1).toString() + ". " + title + "\n" + urls.getOrElse(i) { "" }
                val description = descriptions.getOrElse(i) { "" }
                if (description.isNotEmpty()) base + "\n" + description else base
            }.joinToString("\n\n")
        }

        if (name == "wikipedia_page") {
            val title = input.str("title").trim()
            if (title.isEmpty()) throw IllegalArgumentException("wikipedia_page requires a title.")
            val parsed = elementObjectLocal(fetchJsonLocal("https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&formatversion=2&titles=" + encodeComponentLocal(title)))
            val pages = elementArrayLocal(elementObjectLocal(parsed["query"])["pages"]).map { elementObjectLocal(it) }
            val page = pages.firstOrNull()
            if (page == null || page["missing"] != null) throw IllegalArgumentException("Wikipedia article not found: $title. Use wikipedia_search to find the exact title.")
            val pageTitle = page.str("title").ifEmpty { title }
            val extract = page.str("extract").trim()
            val url = "https://en.wikipedia.org/wiki/" + encodeComponentLocal(pageTitle.replace(" ", "_"))
            val suffix = if (extract.length > 12_000) "\n… content truncated …" else ""
            return pageTitle + "\n" + url + "\n\n" + extract.take(12_000) + suffix
        }

        if (name == "arxiv_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("arxiv_search requires a query.")
            val maxResults = intInputLocal(input, "maxResults", 5, 1, 10)
            val page = fetchRemoteLocal("https://export.arxiv.org/api/query?search_query=all:" + encodeComponentLocal(query) + "&start=0&max_results=" + maxResults + "&sortBy=relevance")
            val entries = Regex("<entry>([\\s\\S]*?)</entry>").findAll(page.text).map { it.groupValues[1] }.toList()
            if (entries.isEmpty()) return "arXiv found no papers for \"$query\"."
            val blocks = entries.mapIndexed { i, entry ->
                fun field(tag: String): String =
                    decodeHtmlText(Regex("<" + tag + "[^>]*>([\\s\\S]*?)</" + tag + ">").find(entry)?.groupValues?.get(1) ?: "")
                val authors = Regex("<author>[\\s\\S]*?<name>([\\s\\S]*?)</name>").findAll(entry).map { decodeHtmlText(it.groupValues[1]) }.toList()
                val summary = field("summary").take(600)
                var block = (i + 1).toString() + ". " + field("title") + "\n" + field("id") + "\nPublished: " + field("published").take(10)
                if (authors.isNotEmpty()) block += " · Authors: " + authors.take(4).joinToString(", ")
                block + "\n" + summary
            }
            return "arXiv results for \"$query\":\n\n" + blocks.joinToString("\n\n")
        }

        if (name == "pubmed_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("pubmed_search requires a query.")
            val maxResults = intInputLocal(input, "maxResults", 5, 1, 10)
            val searchParsed = elementObjectLocal(fetchJsonLocal("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=" + encodeComponentLocal(query) + "&retmode=json&retmax=" + maxResults))
            val ids = elementArrayLocal(elementObjectLocal(searchParsed["result"])["idlist"]).map { elementStringLocal(it) }.filter { it.isNotEmpty() }
            if (ids.isEmpty()) return "PubMed found no papers for \"$query\"."
            val summariesRoot = elementObjectLocal(fetchJsonLocal("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=" + ids.joinToString(",") + "&retmode=json"))
            val result = elementObjectLocal(summariesRoot["result"])
            val blocks = ids.mapIndexed { i, id ->
                val item = elementObjectLocal(result[id])
                val authors = elementArrayLocal(item["authors"]).map { elementStringLocal(elementObjectLocal(it)["name"]) }.filter { it.isNotEmpty() }
                val journalLine = listOf(item.str("source"), item.str("pubdate")).filter { it.isNotEmpty() }.joinToString(" · ")
                var block = (i + 1).toString() + ". " + item.str("title") + "\nhttps://pubmed.ncbi.nlm.nih.gov/" + id + "/\n" + journalLine
                if (authors.isNotEmpty()) {
                    block += "\nAuthors: " + authors.take(4).joinToString(", ")
                    if (authors.size > 4) block += " et al."
                }
                block
            }
            return "PubMed results for \"$query\":\n\n" + blocks.joinToString("\n\n")
        }

        if (name == "hackernews_search") {
            val mode = input.str("mode").trim().ifEmpty { "search" }
            val limit = intInputLocal(input, "limit", 10, 1, 20)
            val endpoint = when (mode) {
                "top" -> "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=$limit"
                "new" -> "https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=$limit"
                else -> {
                    val hnQuery = input.str("query").trim()
                    if (hnQuery.isEmpty()) throw IllegalArgumentException("hackernews_search with mode=search requires a query.")
                    "https://hn.algolia.com/api/v1/search?query=" + encodeComponentLocal(hnQuery) + "&tags=story&hitsPerPage=$limit"
                }
            }
            val parsed = elementObjectLocal(fetchJsonLocal(endpoint))
            val hits = elementArrayLocal(parsed["hits"]).map { elementObjectLocal(it) }
            if (hits.isEmpty()) return "Hacker News returned no stories."
            return hits.mapIndexed { i, hit ->
                val title = hit.str("title").ifEmpty { hit.str("story_title") }
                val url = hit.str("url").ifEmpty { "https://news.ycombinator.com/item?id=" + hit.str("objectID") }
                val meta = hit.str("points").ifEmpty { "0" } + " points · by " + hit.str("author") + " · " + hit.str("num_comments").ifEmpty { "0" } + " comments"
                (i + 1).toString() + ". " + title + "\n" + url + "\n" + meta
            }.joinToString("\n\n")
        }

        if (name == "stock_quote") {
            val symbol = input.str("symbol").trim().uppercase()
            if (!Regex("^[A-Z0-9.^=-]{1,20}\$").matches(symbol)) throw IllegalArgumentException("stock_quote requires a ticker symbol like AAPL, BRK.B, or ^GSPC.")
            val rangeInput = input.str("range").trim()
            val range = if (rangeInput in listOf("1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y")) rangeInput else "5d"
            val interval = if (range == "1d") "15m" else "1d"
            val parsed = elementObjectLocal(fetchJsonLocal("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeComponentLocal(symbol) + "?range=" + range + "&interval=" + interval))
            val chart = elementObjectLocal(parsed["chart"])
            val chartError = elementObjectLocal(chart["error"])
            if (chartError.str("code").isNotEmpty() || chartError.str("description").isNotEmpty()) {
                throw IllegalStateException("Yahoo Finance could not return $symbol: " + chartError.str("description").ifEmpty { chartError.str("code") })
            }
            val result = elementArrayLocal(chart["result"]).map { elementObjectLocal(it) }.firstOrNull()
                ?: throw IllegalStateException("Yahoo Finance returned no data for $symbol.")
            val meta = elementObjectLocal(result["meta"])
            val price = elementDoubleLocal(meta["regularMarketPrice"])
            val previous = elementDoubleLocal(meta["chartPreviousClose"]) ?: elementDoubleLocal(meta["previousClose"])
            val change = if (price != null && previous != null) price - previous else null
            val changePct = if (change != null && previous != null && previous != 0.0) (change / previous) * 100 else null
            val quoteEntry = elementArrayLocal(elementObjectLocal(result["indicators"])["quote"]).map { elementObjectLocal(it) }.firstOrNull() ?: buildJsonObject { }
            val closes = elementArrayLocal(quoteEntry["close"]).map { elementDoubleLocal(it) }
            val timestamps = elementArrayLocal(result["timestamp"]).map { elementDoubleLocal(it) }
            val recent = mutableListOf<String>()
            val dateFormat = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
            for (i in maxOf(0, closes.size - 7) until closes.size) {
                val close = closes[i] ?: continue
                val ts = timestamps.getOrElse(i) { null }
                val day = if (ts != null) dateFormat.format(java.util.Date((ts * 1000).toLong())) else "bar " + (i + 1)
                recent.add(day + ": " + formatCalculatorNumber(close))
            }
            val companyName = meta.str("longName").ifEmpty { meta.str("shortName") }.ifEmpty { symbol }
            val exchange = meta.str("exchangeName").ifEmpty { meta.str("fullExchangeName") }.ifEmpty { "?" }
            val lines = mutableListOf<String>()
            lines.add("$symbol — $companyName ($exchange)")
            if (price != null) lines.add("Price: ${formatCalculatorNumber(price)} ${meta.str("currency")}") else lines.add("Price: unavailable")
            if (change != null && changePct != null) {
                val sign = if (change >= 0) "+" else ""
                val changeText = String.format(java.util.Locale.US, "%.2f", change)
                val pctText = String.format(java.util.Locale.US, "%.2f", changePct)
                lines.add("Change: $sign$changeText ($sign$pctText%) vs previous close")
            }
            val dayHigh = elementDoubleLocal(meta["regularMarketDayHigh"])
            val dayLow = elementDoubleLocal(meta["regularMarketDayLow"])
            if (dayHigh != null && dayLow != null) lines.add("Day range: ${formatCalculatorNumber(dayLow)} – ${formatCalculatorNumber(dayHigh)}")
            val weekHigh = elementDoubleLocal(meta["fiftyTwoWeekHigh"])
            val weekLow = elementDoubleLocal(meta["fiftyTwoWeekLow"])
            if (weekHigh != null && weekLow != null) lines.add("52-week range: ${formatCalculatorNumber(weekLow)} – ${formatCalculatorNumber(weekHigh)}")
            if (recent.isNotEmpty()) lines.add("\nRecent closes ($range):\n" + recent.joinToString("\n"))
            return lines.joinToString("\n")
        }

        if (name == "extract_article") {
            val url = input.str("url").trim()
            if (url.isEmpty()) throw IllegalArgumentException("extract_article requires a URL.")
            val page = fetchRemoteLocal(url)
            if (!page.contentType.lowercase().contains("html")) {
                return "URL: ${page.finalUrl}\nContent-Type: ${page.contentType}\n\n${page.text.take(60_000)}"
            }
            val title = researchExtractTitle(page.text)
            val body = researchExtractArticleText(page.text).take(60_000)
            return "URL: ${page.finalUrl}" + (if (title.isNotEmpty()) "\nTitle: $title" else "") + "\n\n" + body.ifEmpty { "(No readable article text found on this page.)" }
        }

        if (name == "crawl_website") {
            val seed = input.str("url").trim()
            if (seed.isEmpty()) throw IllegalArgumentException("crawl_website requires a URL.")
            val maxPages = intInputLocal(input, "maxPages", 5, 1, 10)
            val includeExternal = input.bool("includeExternal")
            val seedHost = researchHostOf(seed)
            val queue = mutableListOf(seed)
            val visited = mutableSetOf<String>()
            val summaries = mutableListOf<String>()
            fun successfulCount(): Int = summaries.count { !it.startsWith("FAILED") }
            while (queue.isNotEmpty() && successfulCount() < maxPages && visited.size < maxPages + 4) {
                val current = queue.removeAt(0)
                if (!visited.add(current)) continue
                try {
                    val page = fetchRemoteLocal(current)
                    if (!page.contentType.lowercase().contains("html")) {
                        summaries.add("## ${page.finalUrl}\n(non-HTML content, ${page.contentType})")
                        continue
                    }
                    val title = researchExtractTitle(page.text)
                    val excerpt = researchExtractArticleText(page.text).take(1_800)
                    summaries.add("## " + title.ifEmpty { page.finalUrl } + "\n${page.finalUrl}\n$excerpt")
                    for (link in researchPageLinks(page.text, page.finalUrl)) {
                        if (link in visited || link in queue) continue
                        if (!includeExternal && researchHostOf(link) != seedHost) continue
                        queue.add(link)
                        if (queue.size >= 40) break
                    }
                } catch (error: Exception) {
                    summaries.add("FAILED $current: ${error.message ?: "fetch failed"}")
                }
            }
            return ("Crawled ${summaries.size} page(s) starting at $seed:\n\n" + summaries.joinToString("\n\n")).take(60_000)
        }

        if (name == "youtube_info" || name == "youtube_transcript") {
            val rawUrl = input.str("url").trim()
            val videoId = researchYoutubeVideoId(rawUrl)
                ?: throw IllegalArgumentException("$name requires a YouTube video URL (watch, shorts, live, or youtu.be link).")
            val canonical = "https://www.youtube.com/watch?v=$videoId"
            if (name == "youtube_info") {
                val parsed = elementObjectLocal(fetchJsonLocal("https://www.youtube.com/oembed?url=" + encodeComponentLocal(canonical) + "&format=json"))
                val lines = mutableListOf<String>()
                lines.add(parsed.str("title").ifEmpty { "(untitled video)" })
                val authorLine = "Channel: " + parsed.str("author_name") + if (parsed.str("author_url").isNotEmpty()) " (${parsed.str("author_url")})" else ""
                lines.add(authorLine)
                lines.add(canonical)
                if (parsed.str("thumbnail_url").isNotEmpty()) lines.add("Thumbnail: ${parsed.str("thumbnail_url")}")
                return lines.joinToString("\n")
            }
            val languageHint = input.str("language").trim().lowercase()
            val listPage = fetchRemoteLocal("https://www.youtube.com/api/timedtext?v=$videoId&type=list")
            val tracks = mutableListOf<Pair<String, String>>()
            val trackPattern = Regex("<track\\b([^>]*)\\/>|<transcript_track\\b([^>]*)>([\\s\\S]*?)</transcript_track>")
            for (match in trackPattern.findAll(listPage.text)) {
                val attrs = match.groupValues[1].ifEmpty { match.groupValues[2] }
                val lang = Regex("lang_code=\"([^\"]*)\"").find(attrs)?.groupValues?.get(1) ?: ""
                val base = Regex("base_url=\"([^\"]*)\"").find(attrs)?.groupValues?.get(1)
                    ?: Regex("<base_url>([\\s\\S]*?)</base_url>").find(match.groupValues[3])?.groupValues?.get(1)
                    ?: ""
                if (base.isNotEmpty()) tracks.add(lang to decodeHtmlText(base))
            }
            if (tracks.isEmpty()) {
                throw IllegalStateException("No caption tracks were returned for this video. YouTube often blocks automated caption access; try web_fetch on the video page for the description, or paste the transcript as an attachment.")
            }
            val track = tracks.firstOrNull { it.first.lowercase() == languageHint }
                ?: tracks.firstOrNull { it.first.lowercase().startsWith("en") }
                ?: tracks[0]
            val captionUrl = if (Regex("fmt=[^&]*").containsMatchIn(track.second)) {
                track.second.replace(Regex("fmt=[^&]*"), "fmt=json3")
            } else {
                track.second + (if (track.second.contains("?")) "&" else "?") + "fmt=json3"
            }
            val captionPage = fetchRemoteLocal(captionUrl)
            val parsedCaption = try {
                localJson.parseToJsonElement(captionPage.text)
            } catch (error: Exception) {
                throw IllegalStateException("Caption track returned an unreadable response.")
            }
            val events = elementArrayLocal(elementObjectLocal(parsedCaption)["events"]).map { elementObjectLocal(it) }
            val transcript = events.map { event ->
                elementArrayLocal(event["segs"]).joinToString("") { seg -> elementStringLocal(elementObjectLocal(seg)["utf8"]) }
                    .replace(Regex("\\s+"), " ").trim()
            }.filter { it.isNotEmpty() }.joinToString("\n")
            if (transcript.isEmpty()) throw IllegalStateException("The caption track contained no text.")
            return "Transcript for $canonical (language: ${track.first.ifEmpty { "unknown" }}):\n\n" + transcript.take(60_000)
        }

        if (name == "searxng_search") {
            val instance = preferences.str("searxngUrl").trim().trimEnd('/')
            if (instance.isEmpty()) throw IllegalStateException("SearXNG is not configured. Add your self-hosted SearXNG instance URL in Capabilities settings.")
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("searxng_search requires a query.")
            val categories = input.str("categories").trim()
            val parsed = elementObjectLocal(fetchJsonLocal(instance + "/search?q=" + encodeComponentLocal(query) + "&format=json" + if (categories.isNotEmpty()) "&categories=" + encodeComponentLocal(categories) else "", allowPrivate = true))
            val results = elementArrayLocal(parsed["results"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "SearXNG found no results for \"$query\"."
            return results.take(10).mapIndexed { i, r ->
                (i + 1).toString() + ". " + r.str("title") + "\n" + r.str("url") + "\n" + r.str("content")
            }.joinToString("\n\n")
        }

        if (name == "brave_search") {
            val key = requireResearchKey("Brave Search", researchApiKeyFor(name, preferences))
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("brave_search requires a query.")
            val count = intInputLocal(input, "count", 5, 1, 10)
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.search.brave.com/res/v1/web/search?q=" + encodeComponentLocal(query) + "&count=" + count, mapOf("X-Subscription-Token" to key)))
            val results = elementArrayLocal(elementObjectLocal(parsed["web"])["results"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "Brave found no results for \"$query\"."
            return results.mapIndexed { i, r ->
                (i + 1).toString() + ". " + r.str("title") + "\n" + r.str("url") + "\n" + r.str("description")
            }.joinToString("\n\n")
        }

        if (name == "tavily_search") {
            val key = requireResearchKey("Tavily", researchApiKeyFor(name, preferences))
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("tavily_search requires a query.")
            val body = buildJsonObject {
                put("query", query)
                put("max_results", intInputLocal(input, "maxResults", 5, 1, 10))
                put("include_answer", input.bool("includeAnswer"))
                put("search_depth", "basic")
            }
            val parsed = elementObjectLocal(postJsonLocal("https://api.tavily.com/search", body, mapOf("Authorization" to "Bearer $key")))
            val results = elementArrayLocal(parsed["results"]).map { elementObjectLocal(it) }
            val parts = mutableListOf<String>()
            if (parsed.str("answer").isNotEmpty()) parts.add("Answer: ${parsed.str("answer")}")
            if (results.isNotEmpty()) {
                parts.add(results.mapIndexed { i, r ->
                    (i + 1).toString() + ". " + r.str("title") + "\n" + r.str("url") + "\n" + r.str("content").take(500)
                }.joinToString("\n\n"))
            }
            return if (parts.isNotEmpty()) parts.joinToString("\n\n") else "Tavily found no results for \"$query\"."
        }

        if (name == "serper_search") {
            val key = requireResearchKey("Serper", researchApiKeyFor(name, preferences))
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("serper_search requires a query.")
            val useNews = input.str("type").trim() == "news"
            val body = buildJsonObject {
                put("q", query)
                put("num", intInputLocal(input, "count", 5, 1, 10))
            }
            val parsed = elementObjectLocal(postJsonLocal(if (useNews) "https://google.serper.dev/news" else "https://google.serper.dev/search", body, mapOf("X-API-KEY" to key)))
            val results = elementArrayLocal(parsed[if (useNews) "news" else "organic"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "Serper found no results for \"$query\"."
            return results.mapIndexed { i, r ->
                var text = (i + 1).toString() + ". " + r.str("title") + "\n" + r.str("link") + "\n" + r.str("snippet")
                if (useNews && r.str("date").isNotEmpty()) text += "\n" + r.str("date")
                text
            }.joinToString("\n\n")
        }

        if (name == "serpapi_search") {
            val key = requireResearchKey("SerpApi", researchApiKeyFor(name, preferences))
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("serpapi_search requires a query.")
            val num = intInputLocal(input, "num", 5, 1, 10)
            val parsed = elementObjectLocal(fetchJsonLocal("https://serpapi.com/search.json?engine=google&q=" + encodeComponentLocal(query) + "&num=" + num + "&api_key=" + encodeComponentLocal(key)))
            val results = elementArrayLocal(parsed["organic_results"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "SerpApi found no results for \"$query\"."
            return results.mapIndexed { i, r ->
                (i + 1).toString() + ". " + r.str("title") + "\n" + r.str("link") + "\n" + r.str("snippet")
            }.joinToString("\n\n")
        }

        if (name == "firecrawl_scrape") {
            val base = preferences.str("firecrawlBaseUrl").trim().trimEnd('/').ifEmpty { "https://api.firecrawl.dev" }
            val key = researchApiKeyFor(name, preferences)
            if (key.isEmpty() && base == "https://api.firecrawl.dev") {
                throw IllegalStateException("Firecrawl is not configured. Add its free API key in Capabilities settings, or self-host Firecrawl and set its base URL there.")
            }
            val url = input.str("url").trim()
            if (url.isEmpty()) throw IllegalArgumentException("firecrawl_scrape requires a URL.")
            val body = buildJsonObject {
                put("url", url)
                put("formats", buildJsonArray { add(JsonPrimitive("markdown")) })
            }
            val headers = if (key.isNotEmpty()) mapOf("Authorization" to "Bearer $key") else emptyMap()
            val parsed = elementObjectLocal(postJsonLocal(base + "/v2/scrape", body, headers, localImageHttpClient))
            if (parsed["success"] == JsonPrimitive(false)) throw IllegalStateException("Firecrawl failed: " + parsed.str("error").ifEmpty { "unknown error" })
            val markdown = elementObjectLocal(parsed["data"]).str("markdown")
            if (markdown.isEmpty()) throw IllegalStateException("Firecrawl returned no Markdown content for this URL.")
            return "URL: $url\n\n" + markdown.take(60_000)
        }

        if (name == "weather") {
            val key = requireResearchKey("OpenWeather", researchApiKeyFor(name, preferences))
            val latitude = (input["latitude"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
            val longitude = (input["longitude"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
            val city = input.str("city").trim()
            val endpoint = when {
                latitude != null && longitude != null -> "https://api.openweathermap.org/data/2.5/weather?lat=$latitude&lon=$longitude&appid=" + encodeComponentLocal(key) + "&units=metric"
                city.isNotEmpty() -> "https://api.openweathermap.org/data/2.5/weather?q=" + encodeComponentLocal(city) + "&appid=" + encodeComponentLocal(key) + "&units=metric"
                else -> throw IllegalArgumentException("weather requires a city, or latitude + longitude.")
            }
            val parsed = elementObjectLocal(fetchJsonLocal(endpoint))
            val main = elementObjectLocal(parsed["main"])
            val weatherItem = elementArrayLocal(parsed["weather"]).map { elementObjectLocal(it) }.firstOrNull() ?: buildJsonObject { }
            val wind = elementObjectLocal(parsed["wind"])
            val location = listOf(parsed.str("name"), elementObjectLocal(parsed["sys"]).str("country")).filter { it.isNotEmpty() }.joinToString(", ")
            val lines = mutableListOf<String>()
            lines.add("Weather in " + location.ifEmpty { city.ifEmpty { "requested location" } })
            lines.add("Condition: " + weatherItem.str("description").ifEmpty { weatherItem.str("main") }.ifEmpty { "unknown" })
            val temp = elementDoubleLocal(main["temp"])
            if (temp != null) lines.add("Temperature: ${formatCalculatorNumber(temp)}°C (feels like ${elementStringLocal(main["feels_like"])}°C)")
            if (elementDoubleLocal(main["humidity"]) != null) lines.add("Humidity: ${elementStringLocal(main["humidity"])}%")
            val windSpeed = elementDoubleLocal(wind["speed"])
            if (windSpeed != null) lines.add("Wind: ${formatCalculatorNumber(windSpeed)} m/s")
            return lines.joinToString("\n")
        }

        if (name == "giphy_search") {
            val key = requireResearchKey("Giphy", researchApiKeyFor(name, preferences))
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("giphy_search requires a query.")
            val limit = intInputLocal(input, "limit", 10, 1, 25)
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.giphy.com/v1/gifs/search?q=" + encodeComponentLocal(query) + "&api_key=" + encodeComponentLocal(key) + "&limit=" + limit + "&rating=g"))
            val results = elementArrayLocal(parsed["data"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "Giphy found no GIFs for \"$query\"."
            return results.mapIndexed { i, gif ->
                val images = elementObjectLocal(gif["images"])
                val direct = elementObjectLocal(images["downsized"]).str("url").ifEmpty { elementObjectLocal(images["original"]).str("url") }
                var text = (i + 1).toString() + ". " + gif.str("title").ifEmpty { query } + "\nPage: " + gif.str("url") + "\nGIF: " + direct
                if (gif.str("username").isNotEmpty()) text += "\nBy: " + gif.str("username")
                text
            }.joinToString("\n\n")
        }

        if (name == "unsplash_search") {
            val key = requireResearchKey("Unsplash", researchApiKeyFor(name, preferences))
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("unsplash_search requires a query.")
            val limit = intInputLocal(input, "limit", 10, 1, 20)
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.unsplash.com/search/photos?query=" + encodeComponentLocal(query) + "&page=1&per_page=" + limit, mapOf("Authorization" to "Client-ID $key")))
            val results = elementArrayLocal(parsed["results"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "Unsplash found no photos for \"$query\"."
            return results.mapIndexed { i, photo ->
                val user = elementObjectLocal(photo["user"])
                val caption = photo.str("alt_description").ifEmpty { photo.str("description") }.ifEmpty { query }
                (i + 1).toString() + ". " + caption + "\nPage: " + elementObjectLocal(photo["links"]).str("html") + "\nImage: " + elementObjectLocal(photo["urls"]).str("raw") + "\nPhoto by " + user.str("name")
            }.joinToString("\n\n")
        }

        throw IllegalArgumentException("Unknown research tool: $name")
    }

    // ------------------------------------------------------------------
    // Read-only SQL against a user-configured external Postgres database
    // (parity with data-tools.ts; JDBC driver instantiated directly because
    // Android's DriverManager service loading is unreliable).
    // ------------------------------------------------------------------

    private fun validateReadOnlySqlLocal(sql: String): String {
        val trimmed = sql.trim()
        if (trimmed.isEmpty()) throw IllegalArgumentException("sql_query requires a SQL statement.")
        if (trimmed.length > 4000) throw IllegalArgumentException("Keep SQL statements under 4,000 characters.")
        val stripped = trimmed
            .replace(Regex("'(?:[^']|'')*'"), "''")
            .replace(Regex("\"(?:[^\"]|\"\")*\""), "\"\"")
            .replace(Regex("--[^\\n]*"), " ")
            .replace(Regex("/\\*[\\s\\S]*?\\*/"), " ")
        var withoutTrailingSemi = stripped.trim()
        while (withoutTrailingSemi.endsWith(";")) {
            withoutTrailingSemi = withoutTrailingSemi.dropLast(1).trim()
        }
        if (withoutTrailingSemi.contains(";")) throw IllegalArgumentException("Only a single SQL statement is allowed.")
        val ignoreCase = RegexOption.IGNORE_CASE
        if (!Regex("^(select|with)\\b", ignoreCase).containsMatchIn(withoutTrailingSemi)) {
            throw IllegalArgumentException("Only SELECT (or WITH ... SELECT) statements are allowed.")
        }
        if (!Regex("\\bselect\\b", ignoreCase).containsMatchIn(withoutTrailingSemi)) {
            throw IllegalArgumentException("The statement must contain a SELECT query.")
        }
        val forbiddenPattern = Regex(
            "\\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|call|do|vacuum|attach|detach|replace|merge|into|pragma|analyze|reindex|cluster|listen|unlisten|notify|lock|set|show|explain|execute|prepare|set_config|pg_read_file|pg_ls_dir|pg_read_binary_file|dblink|lo_export|lo_import)\\b",
            ignoreCase,
        )
        val forbidden = forbiddenPattern.find(withoutTrailingSemi)
        if (forbidden != null) {
            throw IllegalArgumentException("Keyword \"" + forbidden.groupValues[1].uppercase() + "\" is not allowed in sql_query; only read-only SELECT queries run.")
        }
        var result = trimmed
        while (result.isNotEmpty() && (result.last() == ';' || result.last() == ' ' || result.last() == '\n' || result.last() == '\t' || result.last() == '\r')) {
            result = result.dropLast(1)
        }
        return result
    }

    private fun jdbcValueToJsonLocal(value: Any?): JsonElement = when (value) {
        null -> JsonNull
        is Boolean -> JsonPrimitive(value)
        is Int -> JsonPrimitive(value)
        is Long -> JsonPrimitive(value)
        is Double -> if (value.isFinite()) JsonPrimitive(value) else JsonPrimitive(value.toString())
        is Float -> if (value.isFinite()) JsonPrimitive(value.toDouble()) else JsonPrimitive(value.toString())
        is java.math.BigDecimal -> JsonPrimitive(value.toPlainString())
        is ByteArray -> JsonPrimitive("[" + value.size + " bytes]")
        is java.sql.Timestamp -> JsonPrimitive(value.toString())
        is java.sql.Date -> JsonPrimitive(value.toString())
        is java.sql.Time -> JsonPrimitive(value.toString())
        is java.util.UUID -> JsonPrimitive(value.toString())
        else -> JsonPrimitive(value.toString())
    }

    private fun commitSqlQueryLocal(input: JsonObject, connectionString: String): String {
        val sql = validateReadOnlySqlLocal(input.str("sql"))
        val connStr = connectionString.trim()
        if (connStr.isEmpty()) throw IllegalStateException("SQL tools are not configured. Add a Postgres connection string in Capabilities settings.")
        val properties = java.util.Properties()
        properties.setProperty("connectTimeout", "15")
        properties.setProperty("socketTimeout", "15")
        val connection = try {
            org.postgresql.Driver().connect(connStr, properties)
        } catch (error: Exception) {
            throw IllegalStateException("SQL connection failed: " + (error.message ?: "could not connect").take(400))
        } ?: throw IllegalStateException("SQL connection failed: the PostgreSQL driver rejected the connection string.")
        try {
            connection.setReadOnly(true)
            connection.createStatement().use { statement ->
                statement.queryTimeout = 15
                statement.executeQuery(sql).use { resultSet ->
                    val metadata = resultSet.metaData
                    val columnCount = metadata.columnCount
                    val fields = (1..columnCount).map { metadata.getColumnLabel(it) }
                    val shown = mutableListOf<JsonObject>()
                    var total = 0
                    var countingStopped = false
                    while (resultSet.next()) {
                        total += 1
                        if (total <= 200) {
                            shown.add(buildJsonObject {
                                for (col in 1..columnCount) {
                                    put(fields[col - 1], jdbcValueToJsonLocal(resultSet.getObject(col)))
                                }
                            })
                        }
                        if (total >= 5000) { countingStopped = true; break }
                    }
                    val rowLabel = if (countingStopped) "5000+" else total.toString()
                    val truncatedNote = if (total > 200) " (showing first 200)" else ""
                    val header = "Columns: " + fields.joinToString(", ").ifEmpty { "(none)" } + "\nRows: " + rowLabel + truncatedNote
                    return (header + "\n\n" + shown.joinToString("\n") { it.toString() }).take(30_000)
                }
            }
        } catch (error: IllegalStateException) {
            throw error
        } catch (error: Exception) {
            throw IllegalStateException("SQL query failed: " + (error.message ?: "query failed").take(400))
        } finally {
            try {
                connection.close()
            } catch (error: Exception) {
                // Closing an already-broken connection: nothing useful to report.
            }
        }
    }

    // ------------------------------------------------------------------
    // Text-to-speech (ElevenLabs / Cartesia free tiers), stored as audio
    // project files directly (parity with voice-tools.ts).
    // ------------------------------------------------------------------

    private fun validatedSpeechTextLocal(input: JsonObject): String {
        val text = input.str("text").trim()
        if (text.isEmpty()) throw IllegalArgumentException("text_to_speech requires text.")
        if (text.length > 5000) throw IllegalArgumentException("Keep text_to_speech under 5,000 characters per call (split longer narration into parts).")
        return text
    }

    private fun defaultVoicePathLocal(input: JsonObject): String {
        val explicit = input.strOrNull("path")?.takeIf { it.isNotBlank() }
        if (explicit != null) return cleanPath(JsonPrimitive(explicit))
        val text = input.str("text").ifBlank { "speech" }
        return "audio/" + slugifyMedia(text.take(60)) + ".mp3"
    }

    private fun previewVoiceMutationLocal(input: JsonObject): JsonObject {
        val path = defaultVoicePathLocal(input)
        val text = validatedSpeechTextLocal(input)
        val requested = input.str("provider").trim().lowercase().ifEmpty { "configured TTS provider" }
        val voice = input.strOrNull("voiceId")?.trim()?.takeIf { it.isNotBlank() }
        val voicePart = if (voice != null) " voice $voice" else ""
        return buildJsonObject {
            put("path", path)
            put("diff", "Generate speech audio ($requested$voicePart) and save it to $path:\n\n" + text.take(2000))
        }
    }

    private fun httpPostBytesLocal(url: String, bodyJson: String, headers: Map<String, String>, client: OkHttpClient): Pair<Int, ByteArray> {
        val builder = Request.Builder().url(url).header("content-type", "application/json")
        headers.forEach { (name, value) -> builder.header(name, value) }
        builder.post(bodyJson.toRequestBody(localJsonMediaType))
        val response = try {
            client.newCall(builder.build()).execute()
        } catch (error: IOException) {
            throw IllegalStateException("Could not reach the endpoint: " + (error.message ?: error.javaClass.simpleName))
        }
        return response.use { resp ->
            val body = resp.body
            if (body == null) {
                resp.code to ByteArray(0)
            } else {
                val declared = body.contentLength()
                if (declared > 10_000_000) throw IllegalStateException("Speech provider returned unexpectedly large audio.")
                val bytes = body.bytes()
                if (bytes.size > 10_000_000) throw IllegalStateException("Speech provider returned unexpectedly large audio.")
                resp.code to bytes
            }
        }
    }

    private suspend fun commitVoiceMutationLocal(projectId: String, input: JsonObject, preferences: JsonObject): String {
        val path = defaultVoicePathLocal(input)
        val text = validatedSpeechTextLocal(input)
        val elevenKey = preferences.str("elevenLabsApiKey").trim()
        val cartesiaKey = preferences.str("cartesiaApiKey").trim()
        val requested = input.str("provider").trim().lowercase()
        val provider: String
        val apiKey: String
        if (requested == "cartesia" || requested == "elevenlabs") {
            provider = requested
            apiKey = if (requested == "cartesia") cartesiaKey else elevenKey
            if (apiKey.isEmpty()) throw IllegalStateException("$requested is not configured. Add its free API key in Capabilities settings (voice tools).")
        } else if (elevenKey.isNotEmpty()) {
            provider = "elevenlabs"
            apiKey = elevenKey
        } else if (cartesiaKey.isNotEmpty()) {
            provider = "cartesia"
            apiKey = cartesiaKey
        } else {
            throw IllegalStateException("Text-to-speech is not configured. Add an ElevenLabs or Cartesia free-tier API key in Capabilities settings (voice tools).")
        }
        val voiceId = input.strOrNull("voiceId")?.trim()?.takeIf { it.isNotBlank() }
        val modelIdRaw = input.strOrNull("modelId")?.trim() ?: ""
        val modelId = if (Regex("^[A-Za-z0-9._-]{1,80}\$").matches(modelIdRaw)) modelIdRaw else null
        val url: String
        val bodyJson: String
        val headers: Map<String, String>
        if (provider == "elevenlabs") {
            val vid = voiceId ?: "21m00Tcm4TlvDq8ikWAM"
            url = "https://api.elevenlabs.io/v1/text-to-speech/" + java.net.URLEncoder.encode(vid, "UTF-8")
            bodyJson = buildJsonObject {
                put("text", text)
                put("model_id", modelId ?: "eleven_multilingual_v2")
                put("voice_settings", buildJsonObject {
                    put("stability", 0.5)
                    put("similarity_boost", 0.75)
                })
            }.toString()
            headers = mapOf("accept" to "audio/mpeg", "xi-api-key" to apiKey)
        } else {
            val vid = voiceId ?: "79a125e8-cd45-4c13-8a67-601dd5349cc1"
            url = "https://api.cartesia.ai/tts/bytes"
            bodyJson = buildJsonObject {
                put("model_id", modelId ?: "sonic-2")
                put("transcript", text)
                put("voice", buildJsonObject {
                    put("mode", "id")
                    put("id", vid)
                })
                put("output_format", buildJsonObject {
                    put("container", "mp3")
                    put("encoding", "mp3")
                    put("sample_rate", 44100)
                })
            }.toString()
            headers = mapOf("accept" to "audio/mpeg", "authorization" to "Bearer $apiKey", "cartesia-version" to "2024-06-10")
        }
        val (code, bytes) = httpPostBytesLocal(url, bodyJson, headers, localImageHttpClient)
        if (code !in 200..299) throw IllegalStateException("Speech generation failed with HTTP $code: ${bytes.toString(Charsets.UTF_8).take(400)}")
        if (bytes.isEmpty()) throw IllegalStateException("Speech provider returned no audio.")
        upsertBinaryFile(projectId, path, Base64.encodeToString(bytes, Base64.NO_WRAP))
        return "Generated speech audio saved to $path ($provider, ${bytes.size} bytes). Open it in the Files tab to play/download."
    }

    // ------------------------------------------------------------------
    // Runtime public-API pack (parity with public-api-tools.ts): live
    // public-apis catalog, generic API GET, curated no-key API tools.
    // ------------------------------------------------------------------

    private data class PublicApiEntryLocal(
        val title: String, val url: String, val description: String,
        val auth: String, val https: String, val cors: String, val category: String,
    )

    private fun parsePublicApiCatalogLocal(markdown: String): List<PublicApiEntryLocal> {
        val entries = mutableListOf<PublicApiEntryLocal>()
        var category = ""
        val linkPattern = Regex("^\\[([^\\]]+)\\]\\(([^)\\s]+)\\)$")
        val headingPattern = Regex("^###\\s+(.+?)\\s*$")
        val countSuffix = Regex("\\s*\\(\\d+\\)\\s*$")
        for (line in markdown.split("\n")) {
            val heading = headingPattern.find(line)
            if (heading != null) {
                category = heading.groupValues[1].replace(countSuffix, "").trim()
                continue
            }
            if (!line.startsWith("|")) continue
            val cells = line.split("|").map { it.trim() }
            if (cells.size < 4) continue
            val link = linkPattern.find(cells[1]) ?: continue
            val standard = cells.size >= 7
            entries.add(
                PublicApiEntryLocal(
                    title = link.groupValues[1].trim(),
                    url = link.groupValues[2].trim(),
                    description = cells[2],
                    auth = if (standard) cells[3] else "",
                    https = if (standard) cells[4] else "",
                    cors = if (standard) cells[5] else "",
                    category = category,
                )
            )
        }
        return entries
    }

    private fun searchPublicApiCatalogLocal(entries: List<PublicApiEntryLocal>, query: String, category: String): List<PublicApiEntryLocal> {
        val terms = query.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        val wanted = category.trim().lowercase()
        val scored = mutableListOf<Pair<PublicApiEntryLocal, Int>>()
        for (entry in entries) {
            if (wanted.isNotEmpty() && !entry.category.lowercase().contains(wanted)) continue
            if (terms.isEmpty()) {
                scored.add(entry to 0)
                continue
            }
            val haystack = (entry.title + " " + entry.description + " " + entry.category).lowercase()
            var score = 0
            var matched = true
            for (term in terms) {
                if (!haystack.contains(term)) { matched = false; break }
                score += if (entry.title.lowercase().contains(term)) 3 else 1
            }
            if (matched) scored.add(entry to score)
        }
        return scored.sortedByDescending { it.second }.take(25).map { it.first }
    }

    private fun formatTrackDuration(totalSeconds: Int): String {
        val minutes = totalSeconds / 60
        val seconds = totalSeconds % 60
        return minutes.toString() + ":" + seconds.toString().padStart(2, '0')
    }

    private fun executePublicApiTool(name: String, input: JsonObject): String {
        if (name == "public_api_catalog") {
            val page = fetchRemoteLocal("https://raw.githubusercontent.com/public-apis/public-apis/master/README.md")
            val entries = parsePublicApiCatalogLocal(page.text)
            if (entries.isEmpty()) throw IllegalStateException("The public-apis catalog returned no entries (upstream format may have changed).")
            val query = input.str("query").trim()
            val category = input.str("category").trim()
            if (query.isEmpty() && category.isEmpty()) {
                val counts = entries.groupBy { it.category.ifEmpty { "Uncategorized" } }
                val lines = counts.entries.sortedByDescending { it.value.size }.map { (cat, list) -> "- $cat: ${list.size}" }
                return "Public APIs catalog: ${entries.size} APIs in ${counts.size} categories (fetched live from github.com/public-apis/public-apis).\n\nCategories:\n" +
                    lines.joinToString("\n") +
                    "\n\nCall again with query and/or category to list APIs, then public_api_get to call a no-key endpoint."
            }
            val matches = searchPublicApiCatalogLocal(entries, query, category)
            if (matches.isEmpty()) return "No public APIs matched query=\"$query\" category=\"$category\". Try broader terms."
            return "Public API catalog matches (${matches.size}):\n\n" + matches.joinToString("\n\n") { entry ->
                val meta = listOf(
                    if (entry.auth.isNotEmpty() && entry.auth != "No") "Auth: ${entry.auth}" else "",
                    if (entry.https.isNotEmpty()) "HTTPS: ${entry.https}" else "",
                    if (entry.cors.isNotEmpty()) "CORS: ${entry.cors}" else "",
                ).filter { it.isNotEmpty() }.joinToString("; ")
                entry.title + " [" + entry.category.ifEmpty { "Uncategorized" } + "] — " + entry.description + "\n" + entry.url +
                    if (meta.isNotEmpty()) "\n" + meta else ""
            }
        }

        if (name == "public_api_get") {
            val url = input.str("url").trim()
            if (url.isEmpty()) throw IllegalArgumentException("public_api_get requires a url.")
            val page = fetchRemoteLocal(url)
            val parsed = try {
                localJson.parseToJsonElement(page.text)
            } catch (error: Exception) {
                null
            }
            return if (parsed != null) {
                "URL: ${page.finalUrl}\n\n" + parsed.toString().take(12_000)
            } else {
                "URL: ${page.finalUrl}\nContent-Type: ${page.contentType}\n\n" + page.text.take(12_000)
            }
        }

        if (name == "openalex_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("openalex_search requires a query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.openalex.org/works?search=" + encodeComponentLocal(query) + "&per-page=" + limit))
            val results = elementArrayLocal(parsed["results"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "OpenAlex found no works for \"$query\"."
            return results.mapIndexed { i, work ->
                val landing = elementObjectLocal(work["primary_location"]).str("landing_page_url").ifEmpty { work.str("id") }
                val doi = work.str("doi").removePrefix("https://doi.org/").removePrefix("http://doi.org/")
                val meta = listOf(work.str("publication_year"), if (work.str("cited_by_count").isNotEmpty()) work.str("cited_by_count") + " citations" else "", if (doi.isNotEmpty()) "doi:$doi" else "").filter { it.isNotEmpty() }.joinToString(" · ")
                (i + 1).toString() + ". " + work.str("display_name") + "\n" + landing + if (meta.isNotEmpty()) "\n" + meta else ""
            }.joinToString("\n\n")
        }

        if (name == "semantic_scholar_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("semantic_scholar_search requires a query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val fields = "title,year,abstract,url,citationCount,authors"
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.semanticscholar.org/graph/v1/paper/search?query=" + encodeComponentLocal(query) + "&limit=" + limit + "&fields=" + fields))
            val results = elementArrayLocal(parsed["data"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "Semantic Scholar found no papers for \"$query\"."
            return results.mapIndexed { i, paper ->
                val authors = elementArrayLocal(paper["authors"]).map { elementObjectLocal(it).str("name") }.filter { it.isNotEmpty() }.take(3).joinToString(", ")
                val meta = listOf(paper.str("year"), if (paper.str("citationCount").isNotEmpty()) paper.str("citationCount") + " citations" else "", authors).filter { it.isNotEmpty() }.joinToString(" · ")
                var block = (i + 1).toString() + ". " + paper.str("title") + "\n" + paper.str("url")
                if (meta.isNotEmpty()) block += "\n" + meta
                val abstract = paper.str("abstract").trim()
                if (abstract.isNotEmpty()) block += "\n" + abstract.take(400)
                block
            }.joinToString("\n\n")
        }

        if (name == "world_bank_data") {
            val country = input.str("country").trim().uppercase()
            if (!Regex("^[A-Z]{2,3}$").matches(country)) throw IllegalArgumentException("world_bank_data requires a 2-3 letter country code like BD or USA.")
            val indicator = input.str("indicator").trim().ifEmpty { "NY.GDP.MKTP.CD" }
            val parsed = fetchJsonLocal("https://api.worldbank.org/v2/country/" + encodeComponentLocal(country) + "/indicator/" + encodeComponentLocal(indicator) + "?format=json&per_page=10")
            val rows = ((parsed as? JsonArray)?.getOrNull(1) as? JsonArray)?.map { elementObjectLocal(it) }
                ?.filter { elementStringLocal(it["value"]).isNotEmpty() } ?: emptyList()
            if (rows.isEmpty()) throw IllegalStateException("World Bank returned no data for $country / $indicator. Check the country code and indicator.")
            val first = rows[0]
            val lines = mutableListOf<String>()
            lines.add(elementObjectLocal(first["country"]).str("value").ifEmpty { country } + " — " + elementObjectLocal(first["indicator"]).str("value").ifEmpty { indicator })
            for (row in rows.take(10)) {
                val value = elementDoubleLocal(row["value"])
                val valueText = if (value != null) String.format(java.util.Locale.US, "%,.2f", value) else elementStringLocal(row["value"])
                lines.add(row.str("date") + ": " + valueText)
            }
            return lines.joinToString("\n")
        }

        if (name == "iss_position") {
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.wheretheiss.at/v1/satellites/25544"))
            val lines = mutableListOf<String>()
            lines.add("ISS (NORAD 25544)" + if (parsed.str("visibility").isNotEmpty()) " — " + parsed.str("visibility") else "")
            lines.add("Latitude: " + parsed.str("latitude") + ", Longitude: " + parsed.str("longitude"))
            lines.add("Altitude: " + parsed.str("altitude") + " km · Velocity: " + parsed.str("velocity") + " km/h")
            if (parsed.str("footprint").isNotEmpty()) lines.add("Footprint: " + parsed.str("footprint") + " km")
            return lines.joinToString("\n")
        }

        if (name == "github_repo_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("github_repo_search requires a query.")
            val language = input.str("language").trim()
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val fullQuery = if (language.isNotEmpty()) query + " language:" + language else query
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.github.com/search/repositories?q=" + encodeComponentLocal(fullQuery) + "&sort=stars&order=desc&per_page=" + limit))
            val items = elementArrayLocal(parsed["items"]).map { elementObjectLocal(it) }
            if (items.isEmpty()) return "GitHub found no repositories for \"$query\"."
            return items.mapIndexed { i, repo ->
                val meta = listOf(
                    if (repo.str("stargazers_count").isNotEmpty()) "★" + repo.str("stargazers_count") else "",
                    repo.str("language"),
                    if (repo.bool("fork")) "fork" else "",
                ).filter { it.isNotEmpty() }.joinToString(" · ")
                var block = (i + 1).toString() + ". " + repo.str("full_name") + "\n" + repo.str("html_url")
                if (meta.isNotEmpty()) block += "\n" + meta
                if (repo.str("description").isNotEmpty()) block += "\n" + repo.str("description")
                block
            }.joinToString("\n\n")
        }

        if (name == "random_user") {
            val count = intInputLocal(input, "count", 1, 1, 10)
            val nat = input.str("nat").trim().uppercase()
            val suffix = if (Regex("^[A-Z]{2}$").matches(nat)) "&nat=" + nat else ""
            val parsed = elementObjectLocal(fetchJsonLocal("https://randomuser.me/api/?results=" + count + suffix))
            val users = elementArrayLocal(parsed["results"]).map { elementObjectLocal(it) }
            if (users.isEmpty()) return "randomuser.me returned no users."
            return users.mapIndexed { i, user ->
                val nameObj = elementObjectLocal(user["name"])
                val fullName = listOf(nameObj.str("first"), nameObj.str("last")).filter { it.isNotEmpty() }.joinToString(" ")
                val age = elementObjectLocal(user["dob"]).str("age")
                var block = (i + 1).toString() + ". " + fullName + " (@" + elementObjectLocal(user["login"]).str("username") + ")"
                if (age.isNotEmpty()) block += " — age " + age
                block += "\n" + user.str("email")
                val countryName = elementObjectLocal(user["location"]).str("country")
                if (countryName.isNotEmpty()) block += " · " + countryName
                block
            }.joinToString("\n\n")
        }

        if (name == "dummyjson_products") {
            val query = input.str("query").trim()
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val endpoint = if (query.isNotEmpty()) "https://dummyjson.com/products/search?q=" + encodeComponentLocal(query) + "&limit=" + limit else "https://dummyjson.com/products?limit=" + limit
            val parsed = elementObjectLocal(fetchJsonLocal(endpoint))
            val products = elementArrayLocal(parsed["products"]).map { elementObjectLocal(it) }
            if (products.isEmpty()) return "DummyJSON found no products" + if (query.isNotEmpty()) " for \"$query\"." else "."
            return products.mapIndexed { i, p ->
                var text = (i + 1).toString() + ". " + p.str("title") + " — $" + p.str("price") + " (" + p.str("category")
                if (p.str("rating").isNotEmpty()) text += ", ★" + p.str("rating")
                text += ")\n" + p.str("description").take(200)
                text
            }.joinToString("\n\n")
        }

        if (name == "geocode") {
            val latitude = (input["latitude"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
            val longitude = (input["longitude"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
            if (latitude != null && longitude != null) {
                val parsed = elementObjectLocal(fetchJsonLocal("https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=" + latitude + "&lon=" + longitude + "&zoom=14"))
                return latitude.toString() + ", " + longitude.toString() + " → " + parsed.str("display_name").ifEmpty { "unknown place" }
            }
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("geocode requires a query, or latitude+longitude for reverse lookup.")
            val limit = intInputLocal(input, "limit", 5, 1, 10)
            val parsed = fetchJsonLocal("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=" + limit + "&q=" + encodeComponentLocal(query))
            val places = elementArrayLocal(parsed).map { elementObjectLocal(it) }
            if (places.isEmpty()) return "No places matched \"$query\"."
            return places.mapIndexed { i, p ->
                var text = (i + 1).toString() + ". " + p.str("display_name") + "\n" + p.str("lat") + ", " + p.str("lon")
                if (p.str("type").isNotEmpty()) text += " · " + p.str("type")
                text
            }.joinToString("\n\n")
        }

        if (name == "open_meteo_weather") {
            var latitude = (input["latitude"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
            var longitude = (input["longitude"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
            var placeLabel = ""
            if (latitude == null || longitude == null) {
                val city = input.str("city").trim()
                if (city.isEmpty()) throw IllegalArgumentException("open_meteo_weather requires a city, or latitude+longitude.")
                val geo = elementObjectLocal(fetchJsonLocal("https://geocoding-api.open-meteo.com/v1/search?name=" + encodeComponentLocal(city) + "&count=1"))
                val hit = elementArrayLocal(geo["results"]).map { elementObjectLocal(it) }.firstOrNull()
                    ?: throw IllegalStateException("Open-Meteo geocoding found no place for \"$city\".")
                latitude = elementDoubleLocal(hit["latitude"])
                longitude = elementDoubleLocal(hit["longitude"])
                placeLabel = listOf(hit.str("name"), hit.str("country")).filter { it.isNotEmpty() }.joinToString(", ")
                if (latitude == null || longitude == null) throw IllegalStateException("Open-Meteo geocoding returned no coordinates for \"$city\".")
            }
            val weatherLabels = mapOf(
                0 to "clear sky", 1 to "mainly clear", 2 to "partly cloudy", 3 to "overcast",
                45 to "fog", 48 to "depositing rime fog", 51 to "light drizzle", 53 to "drizzle", 55 to "dense drizzle",
                61 to "light rain", 63 to "rain", 65 to "heavy rain", 71 to "light snow", 73 to "snow", 75 to "heavy snow",
                80 to "light showers", 81 to "showers", 82 to "violent showers", 95 to "thunderstorm",
            )
            val parsed = elementObjectLocal(fetchJsonLocal(
                "https://api.open-meteo.com/v1/forecast?latitude=" + latitude + "&longitude=" + longitude +
                    "&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m" +
                    "&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max" +
                    "&timezone=auto&forecast_days=4"
            ))
            val current = elementObjectLocal(parsed["current"])
            val daily = elementObjectLocal(parsed["daily"])
            val code = elementDoubleLocal(current["weather_code"])?.toInt()
            val lines = mutableListOf<String>()
            val headerPlace = if (placeLabel.isNotEmpty()) " in " + placeLabel else " for " + latitude + ", " + longitude
            val tzSuffix = if (parsed.str("timezone").isNotEmpty()) " (" + parsed.str("timezone") + ")" else ""
            lines.add("Weather" + headerPlace + tzSuffix)
            val condition = if (code != null) weatherLabels[code] ?: ("weather code " + code) else ""
            lines.add(
                "Now: " + current.str("temperature_2m") + "°C (feels like " + current.str("apparent_temperature") + "°C)" +
                    if (condition.isNotEmpty()) ", " + condition else "" +
                    " · humidity " + current.str("relative_humidity_2m") + "% · wind " + current.str("wind_speed_10m") + " km/h"
            )
            val days = elementArrayLocal(daily["time"]).map { elementStringLocal(it) }
            val maxes = elementArrayLocal(daily["temperature_2m_max"]).map { elementStringLocal(it) }
            val mins = elementArrayLocal(daily["temperature_2m_min"]).map { elementStringLocal(it) }
            val sunrises = elementArrayLocal(daily["sunrise"]).map { elementStringLocal(it) }
            val sunsets = elementArrayLocal(daily["sunset"]).map { elementStringLocal(it) }
            val precip = elementArrayLocal(daily["precipitation_probability_max"]).map { elementStringLocal(it) }
            for (i in 0 until minOf(4, days.size)) {
                val parts = mutableListOf(days[i], mins.getOrElse(i) { "" } + "–" + maxes.getOrElse(i) { "" } + "°C")
                if (precip.getOrElse(i) { "" }.isNotEmpty()) parts.add("rain " + precip[i] + "%")
                if (i == 0) {
                    if (sunrises.isNotEmpty()) parts.add("sunrise " + sunrises[0].takeLast(5))
                    if (sunsets.isNotEmpty()) parts.add("sunset " + sunsets[0].takeLast(5))
                }
                lines.add(parts.joinToString(" · "))
            }
            return lines.joinToString("\n")
        }

        if (name == "countries") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("countries requires a query.")
            val parsed = try {
                fetchJsonLocal("https://restcountries.com/v3.1/name/" + encodeComponentLocal(query) + "?fields=name,capital,region,subregion,population,languages,currencies,cca3")
            } catch (error: Exception) {
                throw IllegalArgumentException("No country found for \"$query\". Try the common name or ISO code.")
            }
            val list = elementArrayLocal(parsed).map { elementObjectLocal(it) }
            if (list.isEmpty()) return "No country found for \"$query\"."
            return list.take(3).joinToString("\n\n") { c ->
                val nameObj = elementObjectLocal(c["name"])
                val languages = elementObjectLocal(c["languages"]).values.map { elementStringLocal(it) }.filter { it.isNotEmpty() }.joinToString(", ")
                val currencies = elementObjectLocal(c["currencies"]).entries.joinToString(", ") { (code, v) ->
                    val currencyName = elementObjectLocal(v).str("name").ifEmpty { code }
                    currencyName + " (" + code + ")"
                }
                val population = elementDoubleLocal(c["population"])
                val parts = mutableListOf<String>()
                parts.add(nameObj.str("common") + " (" + c.str("cca3") + ") — " + nameObj.str("official"))
                val capital = elementArrayLocal(c["capital"]).map { elementStringLocal(it) }.joinToString(", ")
                val region = listOf(c.str("region"), c.str("subregion")).filter { it.isNotEmpty() }.joinToString(" / ")
                parts.add("Capital: " + capital.ifEmpty { "n/a" } + " · " + region)
                if (population != null) parts.add("Population: " + String.format(java.util.Locale.US, "%,d", population.toLong()))
                if (languages.isNotEmpty()) parts.add("Languages: " + languages)
                if (currencies.isNotEmpty()) parts.add("Currencies: " + currencies)
                parts.joinToString("\n")
            }
        }

        if (name == "ip_lookup") {
            val ip = input.str("ip").trim()
            val parsed = elementObjectLocal(fetchJsonLocal("https://ipapi.co/" + encodeComponentLocal(ip) + "/json/"))
            if (parsed.bool("error") || parsed.str("reason").isNotEmpty()) {
                throw IllegalStateException("ipapi.co could not look up \"" + ip.ifEmpty { "this address" } + "\": " + parsed.str("reason").ifEmpty { "unknown error" })
            }
            val lines = mutableListOf<String>()
            val place = listOf(parsed.str("city"), parsed.str("region"), parsed.str("country_name")).filter { it.isNotEmpty() }.joinToString(", ")
            lines.add(parsed.str("ip") + if (place.isNotEmpty()) " — " + place else "")
            if (parsed.str("org").isNotEmpty()) lines.add("Organisation: " + parsed.str("org"))
            if (parsed.str("timezone").isNotEmpty()) lines.add("Timezone: " + parsed.str("timezone"))
            if (parsed.str("latitude").isNotEmpty()) lines.add("Coordinates: " + parsed.str("latitude") + ", " + parsed.str("longitude"))
            return lines.joinToString("\n")
        }

        if (name == "open_library_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("open_library_search requires a query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val parsed = elementObjectLocal(fetchJsonLocal("https://openlibrary.org/search.json?q=" + encodeComponentLocal(query) + "&limit=" + limit + "&fields=key,title,author_name,first_publish_year,edition_count"))
            val docs = elementArrayLocal(parsed["docs"]).map { elementObjectLocal(it) }
            if (docs.isEmpty()) return "Open Library found no books for \"$query\"."
            return docs.mapIndexed { i, d ->
                val authors = elementArrayLocal(d["author_name"]).map { elementStringLocal(it) }.filter { it.isNotEmpty() }.take(3).joinToString(", ")
                val meta = listOf(authors, d.str("first_publish_year"), if (d.str("edition_count").isNotEmpty()) d.str("edition_count") + " editions" else "").filter { it.isNotEmpty() }.joinToString(" · ")
                (i + 1).toString() + ". " + d.str("title") + "\nhttps://openlibrary.org" + d.str("key") + if (meta.isNotEmpty()) "\n" + meta else ""
            }.joinToString("\n\n")
        }

        if (name == "tvmaze_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("tvmaze_search requires a query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val parsed = fetchJsonLocal("https://api.tvmaze.com/search/shows?q=" + encodeComponentLocal(query))
            val hits = elementArrayLocal(parsed).map { elementObjectLocal(it) }.take(limit)
            if (hits.isEmpty()) return "TVMaze found no shows for \"$query\"."
            return hits.mapIndexed { i, hit ->
                val show = elementObjectLocal(hit["show"])
                val meta = listOf(
                    show.str("premiered").take(4),
                    if (elementObjectLocal(show["rating"]).str("average").isNotEmpty()) "★" + elementObjectLocal(show["rating"]).str("average") else "",
                    elementArrayLocal(show["genres"]).map { elementStringLocal(it) }.joinToString(", "),
                ).filter { it.isNotEmpty() }.joinToString(" · ")
                val summary = decodeHtmlText(show.str("summary")).take(300)
                var block = (i + 1).toString() + ". " + show.str("name") + "\n" + show.str("url")
                if (meta.isNotEmpty()) block += "\n" + meta
                if (summary.isNotEmpty()) block += "\n" + summary
                block
            }.joinToString("\n\n")
        }

        if (name == "music_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("music_search requires a query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.deezer.com/search?q=" + encodeComponentLocal(query) + "&limit=" + limit))
            val tracks = elementArrayLocal(parsed["data"]).map { elementObjectLocal(it) }
            if (tracks.isEmpty()) return "Deezer found no tracks for \"$query\"."
            return tracks.mapIndexed { i, t ->
                val duration = elementDoubleLocal(t["duration"])?.toInt()
                (i + 1).toString() + ". " + t.str("title") + " — " + elementObjectLocal(t["artist"]).str("name") +
                    "\nAlbum: " + elementObjectLocal(t["album"]).str("title") +
                    if (duration != null) " · " + formatTrackDuration(duration) else ""
            }.joinToString("\n\n")
        }

        if (name == "anime_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("anime_search requires a query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.jikan.moe/v4/anime?q=" + encodeComponentLocal(query) + "&limit=" + limit))
            val items = elementArrayLocal(parsed["data"]).map { elementObjectLocal(it) }
            if (items.isEmpty()) return "Jikan found no anime for \"$query\"."
            return items.mapIndexed { i, a ->
                val title = a.str("title_english").ifEmpty { a.str("title") }
                val meta = listOf(
                    if (a.str("score").isNotEmpty()) "★" + a.str("score") else "",
                    a.str("year"),
                    if (a.str("episodes").isNotEmpty()) a.str("episodes") + " eps" else "",
                ).filter { it.isNotEmpty() }.joinToString(" · ")
                var block = (i + 1).toString() + ". " + title + "\n" + a.str("url")
                if (meta.isNotEmpty()) block += "\n" + meta
                if (a.str("synopsis").isNotEmpty()) block += "\n" + a.str("synopsis").take(300)
                block
            }.joinToString("\n\n")
        }

        if (name == "pokemon") {
            val raw = input.str("name").trim().lowercase()
            if (!Regex("^[a-z0-9][a-z0-9-]*$").matches(raw)) throw IllegalArgumentException("pokemon requires a Pokémon name (letters, hyphens) or numeric id.")
            val parsed = elementObjectLocal(fetchJsonLocal("https://pokeapi.co/api/v2/pokemon/" + encodeComponentLocal(raw)))
            val types = elementArrayLocal(parsed["types"]).map { elementObjectLocal(elementObjectLocal(it)["type"]).str("name") }.filter { it.isNotEmpty() }.joinToString(", ")
            val abilities = elementArrayLocal(parsed["abilities"]).map { ability ->
                val rec = elementObjectLocal(ability)
                elementObjectLocal(rec["ability"]).str("name") + if (rec.bool("is_hidden")) " (hidden)" else ""
            }.filter { it.isNotEmpty() }.joinToString(", ")
            val stats = elementArrayLocal(parsed["stats"]).map { stat ->
                val rec = elementObjectLocal(stat)
                elementObjectLocal(rec["stat"]).str("name") + " " + rec.str("base_stat")
            }.filter { it.isNotBlank() }.joinToString(", ")
            val lines = mutableListOf<String>()
            lines.add(parsed.str("name") + " (#" + parsed.str("id") + ")" + if (types.isNotEmpty()) " — " + types else "")
            val height = elementDoubleLocal(parsed["height"])
            if (height != null) lines.add("Height: " + formatCalculatorNumber(height / 10) + " m")
            val weight = elementDoubleLocal(parsed["weight"])
            if (weight != null) lines.add("Weight: " + formatCalculatorNumber(weight / 10) + " kg")
            if (abilities.isNotEmpty()) lines.add("Abilities: " + abilities)
            if (stats.isNotEmpty()) lines.add("Stats: " + stats)
            lines.add("https://pokeapi.co/api/v2/pokemon/" + parsed.str("id"))
            return lines.joinToString("\n")
        }

        if (name == "rick_and_morty") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("rick_and_morty requires a character name query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val parsed = elementObjectLocal(fetchJsonLocal("https://rickandmortyapi.com/api/character/?name=" + encodeComponentLocal(query) + "&page=1"))
            val results = elementArrayLocal(parsed["results"]).map { elementObjectLocal(it) }.take(limit)
            if (results.isEmpty()) return "No characters matched \"$query\"."
            return results.mapIndexed { i, c ->
                (i + 1).toString() + ". " + c.str("name") + " — " + c.str("status") + " / " + c.str("species") +
                    "\nOrigin: " + elementObjectLocal(c["origin"]).str("name") +
                    " · Location: " + elementObjectLocal(c["location"]).str("name") +
                    " (" + elementArrayLocal(c["episode"]).size + " episodes)"
            }.joinToString("\n\n")
        }

        if (name == "currency_convert") {
            val from = input.str("from").trim().uppercase().ifEmpty { "USD" }
            val to = input.str("to").trim().uppercase().ifEmpty { "EUR" }
            if (!Regex("^[A-Z]{3}$").matches(from) || !Regex("^[A-Z]{3}$").matches(to)) {
                throw IllegalArgumentException("currency_convert requires 3-letter codes like USD and EUR.")
            }
            val amount = (input["amount"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull() ?: 1.0
            val parsed = elementObjectLocal(fetchJsonLocal("https://open.er-api.com/v6/latest/" + from))
            if (parsed.str("result") != "success") throw IllegalStateException("Exchange rate lookup failed: " + parsed.str("error-type").ifEmpty { "unknown error" })
            val rate = elementDoubleLocal(elementObjectLocal(parsed["rates"])[to])
                ?: throw IllegalStateException("No rate available for " + from + " → " + to + ".")
            val converted = amount * rate
            return formatCalculatorNumber(amount) + " " + from + " = " + formatCalculatorNumber(converted) + " " + to +
                " (1 " + from + " = " + formatCalculatorNumber(rate) + " " + to +
                if (parsed.str("time_last_update_utc").isNotEmpty()) "; rates updated " + parsed.str("time_last_update_utc") else "" + ")"
        }

        if (name == "crypto_prices") {
            val symbol = input.str("symbol").trim().uppercase()
            val parsed = fetchJsonLocal("https://api.coinpaprika.com/v1/tickers?limit=100&quotes=USD")
            var tickers = elementArrayLocal(parsed).map { elementObjectLocal(it) }
            if (symbol.isNotEmpty()) tickers = tickers.filter { it.str("symbol").uppercase() == symbol }
            if (tickers.isEmpty()) return if (symbol.isNotEmpty()) "No coin found with symbol " + symbol + " in the top 100." else "CoinPaprika returned no tickers."
            return tickers.take(if (symbol.isNotEmpty()) 5 else 10).mapIndexed { i, t ->
                val quote = elementObjectLocal(elementObjectLocal(t["quotes"])["USD"])
                val price = elementDoubleLocal(quote["price"])
                val change = elementDoubleLocal(quote["percent_change_24h"])
                var text = (i + 1).toString() + ". " + t.str("name") + " (" + t.str("symbol") + ")"
                if (price != null) text += " — $" + formatCalculatorNumber(price)
                if (change != null) text += " (" + String.format(java.util.Locale.US, "%+.2f", change) + "% 24h)"
                text += " · rank #" + t.str("rank")
                text
            }.joinToString("\n")
        }

        if (name == "cat_fact") {
            val parsed = elementObjectLocal(fetchJsonLocal("https://catfact.ninja/fact"))
            return parsed.str("fact").ifEmpty { "catfact.ninja returned no fact." }
        }

        if (name == "trivia_question") {
            val amount = intInputLocal(input, "amount", 1, 1, 5)
            val difficulty = input.str("difficulty").trim().lowercase()
            val diffParam = if (difficulty in listOf("easy", "medium", "hard")) "&difficulty=" + difficulty else ""
            val parsed = elementObjectLocal(fetchJsonLocal("https://opentdb.com/api.php?amount=" + amount + "&type=multiple" + diffParam))
            if (elementStringLocal(parsed["response_code"]) != "0") throw IllegalStateException("Open Trivia DB returned no questions for those settings.")
            val results = elementArrayLocal(parsed["results"]).map { elementObjectLocal(it) }
            if (results.isEmpty()) return "Open Trivia DB returned no questions."
            return results.mapIndexed { i, r ->
                val options = elementArrayLocal(r["incorrect_answers"]).map { decodeHtmlText(elementStringLocal(it)) } +
                    decodeHtmlText(r.str("correct_answer"))
                var text = (i + 1).toString() + ". " + decodeHtmlText(r.str("question")) + " (" + r.str("category") +
                    if (r.str("difficulty").isNotEmpty()) ", " + r.str("difficulty") else "" + ")\n" +
                    options.mapIndexed { idx, option -> (65 + idx).toChar().toString() + ". " + option }.joinToString("\n") +
                    "\nCorrect answer: " + decodeHtmlText(r.str("correct_answer"))
                text
            }.joinToString("\n\n")
        }

        if (name == "dictionary_word") {
            val word = input.str("word").trim().lowercase()
            if (word.isEmpty()) throw IllegalArgumentException("dictionary_word requires a word.")
            val parsed = try {
                fetchJsonLocal("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeComponentLocal(word))
            } catch (error: Exception) {
                throw IllegalArgumentException("No dictionary entry found for \"$word\".")
            }
            val entry = elementArrayLocal(parsed).map { elementObjectLocal(it) }.firstOrNull()
                ?: throw IllegalArgumentException("No dictionary entry found for \"$word\".")
            val lines = mutableListOf<String>()
            lines.add(entry.str("word") + if (entry.str("phonetic").isNotEmpty()) " (" + entry.str("phonetic") + ")" else "")
            for (meaning in elementArrayLocal(entry["meanings"]).map { elementObjectLocal(it) }.take(3)) {
                lines.add("")
                lines.add(meaning.str("partOfSpeech"))
                for (definition in elementArrayLocal(meaning["definitions"]).map { elementObjectLocal(it) }.take(2)) {
                    lines.add("- " + definition.str("definition"))
                }
            }
            return lines.joinToString("\n")
        }

        if (name == "name_insights") {
            val name = input.str("name").trim()
            if (name.isEmpty()) throw IllegalArgumentException("name_insights requires a name.")
            val encoded = encodeComponentLocal(name)
            val lines = mutableListOf("Insights for \"" + name + "\":")
            try {
                val age = elementObjectLocal(fetchJsonLocal("https://api.agify.io/?name=" + encoded))
                if (age.str("age").isNotEmpty()) {
                    lines.add("- Estimated age: " + age.str("age") + " (based on " + age.str("count") + " people)")
                } else {
                    lines.add("- Estimated age: unknown")
                }
            } catch (error: Exception) {
                // Partial failures are tolerated; remaining sources still report.
            }
            try {
                val gender = elementObjectLocal(fetchJsonLocal("https://api.genderize.io/?name=" + encoded))
                val probability = elementDoubleLocal(gender["probability"])
                if (gender.str("gender").isNotEmpty()) {
                    lines.add("- Likely gender: " + gender.str("gender") + if (probability != null) " (" + Math.round(probability * 100) + "% probability)" else "")
                } else {
                    lines.add("- Likely gender: unknown")
                }
            } catch (error: Exception) {
                // Partial failures are tolerated; remaining sources still report.
            }
            try {
                val nat = elementObjectLocal(fetchJsonLocal("https://api.nationalize.io/?name=" + encoded))
                val countries = elementArrayLocal(nat["country"]).map { elementObjectLocal(it) }.take(3).map { c ->
                    c.str("country_id") + " (" + Math.round((elementDoubleLocal(c["probability"]) ?: 0.0) * 100) + "%)"
                }
                lines.add(if (countries.isNotEmpty()) "- Likely nationalities: " + countries.joinToString(", ") else "- Likely nationalities: unknown")
            } catch (error: Exception) {
                // Partial failures are tolerated; remaining sources still report.
            }
            if (lines.size == 1) throw IllegalStateException("All name-insight services failed; retry later.")
            return lines.joinToString("\n")
        }

        if (name == "open_food_facts") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("open_food_facts requires a query.")
            val limit = intInputLocal(input, "limit", 5, 1, 25)
            val parsed = elementObjectLocal(fetchJsonLocal("https://world.openfoodfacts.org/api/v2/search?search_terms=" + encodeComponentLocal(query) + "&page_size=" + limit + "&json=1"))
            val products = elementArrayLocal(parsed["products"]).map { elementObjectLocal(it) }
                .filter { it.str("product_name").isNotEmpty() || it.str("generic_name").isNotEmpty() }
            if (products.isEmpty()) return "Open Food Facts found no products for \"$query\"."
            return products.mapIndexed { i, p ->
                val productName = p.str("product_name").ifEmpty { p.str("generic_name") }
                val meta = listOf(p.str("brands"), if (p.str("nutriscore_grade").isNotEmpty()) "Nutri-Score " + p.str("nutriscore_grade").uppercase() else "", p.str("quantity")).filter { it.isNotEmpty() }.joinToString(" · ")
                (i + 1).toString() + ". " + productName + if (meta.isNotEmpty()) "\n" + meta else ""
            }.joinToString("\n\n")
        }

        if (name == "translate_text") {
            val text = input.str("text").trim()
            if (text.isEmpty()) throw IllegalArgumentException("translate_text requires text.")
            if (text.length > 500) throw IllegalArgumentException("translate_text accepts at most 500 characters per call (the free MyMemory quota is small).")
            val from = input.str("from").trim().ifEmpty { "en" }
            val to = input.str("to").trim().ifEmpty { "es" }
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.mymemory.translated.net/get?q=" + encodeComponentLocal(text) + "&langpair=" + encodeComponentLocal(from) + "|" + encodeComponentLocal(to)))
            val translated = elementObjectLocal(parsed["responseData"]).str("translatedText").trim()
            if (translated.isEmpty()) throw IllegalStateException("MyMemory returned no translation (daily quota may be exhausted).")
            val quotaNote = if (parsed.str("responseDetails").lowercase().contains("quota")) "\n(Note: MyMemory reports the free quota may be exhausted; the text above may be untranslated.)" else ""
            return "\"" + translated + "\" (" + from + " → " + to + ")" + quotaNote
        }

        if (name == "nasa_apod") {
            val date = input.str("date").trim()
            val dateParam = if (Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(date)) "&date=" + date else ""
            val parsed = elementObjectLocal(fetchJsonLocal("https://api.nasa.gov/planetary/apod?api_key=DEMO_KEY" + dateParam))
            val lines = mutableListOf<String>()
            lines.add(parsed.str("title") + " (" + parsed.str("date") + ")")
            lines.add(if (parsed.str("media_type") == "video") "Video: " + parsed.str("url") else parsed.str("url"))
            if (parsed.str("explanation").isNotEmpty()) lines.add(parsed.str("explanation").take(1200))
            return lines.joinToString("\n")
        }

        throw IllegalArgumentException("Unknown public API tool: $name")
    }

    private suspend fun resolveImageSource(projectId: String, input: JsonObject): Triple<ByteArray, String, String> {
        val pathValue = input.strOrNull("path")?.takeIf { it.isNotBlank() }
        val urlValue = input.strOrNull("url")?.takeIf { it.isNotBlank() }
        if ((pathValue == null) == (urlValue == null)) throw IllegalArgumentException("Provide exactly one of path or url.")
        if (pathValue != null) {
            val path = cleanPath(JsonPrimitive(pathValue))
            val file = findFile(projectId, path) ?: throw IllegalArgumentException("File not found: $path")
            val bytes = decodeStoredBinary(file.str("content"), path)
            return Triple(bytes, sniffImageMime(bytes) ?: mimeForMediaPath(path), path)
        }
        val url = urlValue!!
        val bytes = fetchBinaryBytes(url, "image")
        return Triple(bytes, sniffImageMime(bytes) ?: "image/png", url)
    }

    private fun callVisionLocal(connection: LocalProviderConnection, prompt: String, images: List<Triple<ByteArray, String, String>>): String {
        val content = buildJsonArray {
            add(buildJsonObject { put("type", "text"); put("text", prompt) })
            images.forEach { image ->
                val dataB64 = Base64.encodeToString(image.first, Base64.NO_WRAP)
                if (connection.protocol == "anthropic") {
                    add(buildJsonObject {
                        put("type", "image")
                        put("source", buildJsonObject { put("type", "base64"); put("media_type", image.second); put("data", dataB64) })
                    })
                } else {
                    add(buildJsonObject {
                        put("type", "image_url")
                        put("image_url", buildJsonObject { put("url", "data:${image.second};base64,$dataB64") })
                    })
                }
            }
        }
        val reply = LocalProviderClient.callProvider(
            connection = connection,
            system = "You are a precise vision assistant. Answer from the image itself; say plainly when something is not readable.",
            messages = buildJsonArray { add(buildJsonObject { put("role", "user"); put("content", content) }) },
            tools = emptyList(),
            maxTokens = 2500,
        )
        return reply.text.trim().ifEmpty { "(The vision model returned no text.)" }
    }

    private fun mediaHostLocal(baseUrl: String): String = try {
        java.net.URL(baseUrl).host
    } catch (error: Exception) {
        baseUrl
    }

    /**
     * list_media_models: let the agent verify, from the live catalogs of
     * every connected provider, which models can generate images/videos,
     * analyze images, or write files — so it can pick the right model
     * itself (mirrors the web runListMediaModels report).
     */
    private suspend fun runListMediaModelsLocal(input: JsonObject, calling: LocalProviderConnection): String {
        val kindRaw = input.strOrNull("kind")?.trim() ?: "all"
        val kind = if (kindRaw in setOf("image", "video", "vision", "all")) kindRaw else "all"
        val rows = store.list("provider")
        if (rows.isEmpty()) {
            return "No providers are configured. Ask the user to add one in Settings — an OpenAI-compatible provider with image/video models (e.g. Agnes AI) enables media generation."
        }
        val lines = mutableListOf("Configured providers and the models they offer (live catalogs checked just now where reachable):")
        for (row in rows) {
            val conn = store.connection(row)
            var models: List<String> = emptyList()
            var source = "unavailable"
            try {
                val live = LocalProviderClient.fetchModels(conn.protocol, conn.baseUrl, conn.apiKey)
                if (live.isNotEmpty()) {
                    models = live
                    source = "live"
                }
            } catch (error: Exception) {
                models = emptyList()
            }
            if (models.isEmpty()) {
                val catalog = knownMediaModelsLocal("image", conn.baseUrl) + knownMediaModelsLocal("video", conn.baseUrl)
                models = (catalog + conn.model).filter { it.isNotBlank() }.distinct()
                source = if (catalog.isNotEmpty()) "catalog" else "unavailable"
            } else if (conn.model.isNotBlank() && conn.model !in models) {
                models = models + conn.model
            }
            lines += ""
            lines += "${conn.name} (${conn.protocol}, ${mediaHostLocal(conn.baseUrl)})" + if (conn.id == calling.id) " — session provider" else ""
            lines += "  Chat/text for writing files: ${conn.model.ifBlank { "(none configured)" }}"
            fun section(label: String, kindName: String, matches: (String) -> Boolean) {
                if (kind != "all" && kind != kindName) return
                val list = models.filter(matches)
                    .sortedWith(compareByDescending<String> { mediaPreferenceScoreLocal(kindName, it) })
                    .take(5)
                lines += "  $label: ${if (list.isEmpty()) "none" else list.joinToString(", ")}"
            }
            section("Image generation", "image") { isImageGenerationModelLocal(it) }
            section("Video generation", "video") { isVideoGenerationModelLocal(it) }
            section("Vision (image analysis)", "vision") { isVisionModelLocal(it) }
            if (source == "catalog") lines += "  (model list from the verified provider catalog; live fetch unavailable)"
            else if (source == "unavailable") lines += "  (live model list unavailable)"
        }
        lines += ""
        lines += "Tip: generate_image/generate_video/analyze_image auto-select a capable model when model is omitted — pass an exact id from this list to force one. Anthropic-protocol providers cannot generate images/videos (no such endpoint) but their Claude models can analyze images."
        return lines.joinToString("\n")
    }

    private suspend fun executeMediaReadTool(projectId: String, name: String, input: JsonObject, connection: LocalProviderConnection): String {
        if (name == "list_media_models") {
            return runListMediaModelsLocal(input, connection)
        }
        if (name == "analyze_image" || name == "ocr_image") {
            val visionConnection = if (isVisionModelLocal(connection.model)) connection
                else resolveMediaConnectionLocal("vision", connection.id, null)?.connection ?: connection
            val image = resolveImageSource(projectId, input)
            if (name == "ocr_image") {
                val language = input.strOrNull("language")?.takeIf { it.isNotBlank() }
                val languagePart = if (language != null) " (expected language: $language)" else ""
                val prompt = "Transcribe ALL text visible in this image (${image.third}) verbatim$languagePart. Preserve line breaks and reading order. Output only the transcription, with no commentary. Mark illegible runs as [illegible]."
                return callVisionLocal(visionConnection, prompt, listOf(image))
            }
            val question = input.strOrNull("question")?.takeIf { it.isNotBlank() }?.take(1000)
                ?: "Describe this image in detail: what it shows, any text, objects, layout, and notable details."
            return callVisionLocal(visionConnection, "Image source: ${image.third}\nQuestion: $question", listOf(image))
        }
        if (name == "read_pdf") {
            val pathValue = input.strOrNull("path")?.takeIf { it.isNotBlank() }
            val urlValue = input.strOrNull("url")?.takeIf { it.isNotBlank() }
            if ((pathValue == null) == (urlValue == null)) throw IllegalArgumentException("Provide exactly one of path or url.")
            val bytes: ByteArray
            val label: String
            if (pathValue != null) {
                val path = cleanPath(JsonPrimitive(pathValue))
                val file = findFile(projectId, path) ?: throw IllegalArgumentException("File not found: $path")
                bytes = decodeStoredBinary(file.str("content"), path)
                label = path
            } else {
                label = urlValue!!
                bytes = fetchBinaryBytes(label, "pdf")
            }
            val maxPages = (jsonIntOrNull(input, "maxPages") ?: 10).coerceIn(1, 20)
            val (pages, rawText) = extractPdfTextContent(bytes)
            val text = rawText.lines().joinToString("\n") { it.replace(Regex("[ \\t]+"), " ").trim() }.trim()
            val truncated = pages > maxPages || text.length > 60_000
            val note = if (text.length < 20) "\n\nNote: little or no text layer was found. This looks like a scanned/image PDF; render pages to images and use ocr_image for those." else ""
            return "PDF: $label\nPages: $pages${if (truncated) " (output truncated)" else ""}\n\n${text.take(60_000)}$note"
        }
        throw IllegalArgumentException("Unknown media tool: $name")
    }

    private fun tryInflatePdfStream(raw: ByteArray): ByteArray? {
        return try {
            InflaterInputStream(ByteArrayInputStream(raw)).use { it.readBytes() }
        } catch (error: Exception) {
            null
        }
    }

    private fun parseLiteralString(content: String, start: Int): Pair<String, Int> {
        val out = StringBuilder()
        var index = start + 1
        var depth = 1
        while (index < content.length && depth > 0) {
            val ch = content[index]
            when {
                ch == '\\' && index + 1 < content.length -> {
                    val next = content[index + 1]
                    when (next) {
                        'n' -> { out.append('\n'); index += 2 }
                        'r' -> { out.append('\r'); index += 2 }
                        't' -> { out.append('\t'); index += 2 }
                        'b' -> { out.append(8.toChar()); index += 2 }
                        'f' -> { out.append(12.toChar()); index += 2 }
                        '(', ')', '\\' -> { out.append(next); index += 2 }
                        '\n' -> index += 2
                        '\r' -> { index += 2; if (index < content.length && content[index] == '\n') index += 1 }
                        in '0'..'7' -> {
                            var end = index + 1
                            var value = 0
                            var digits = 0
                            while (end < content.length && digits < 3 && content[end] in '0'..'7') {
                                value = value * 8 + (content[end] - '0')
                                end += 1; digits += 1
                            }
                            out.append(value.toChar())
                            index = end
                        }
                        else -> { out.append(next); index += 2 }
                    }
                }
                ch == '(' -> { depth += 1; out.append(ch); index += 1 }
                ch == ')' -> {
                    depth -= 1
                    if (depth > 0) out.append(ch)
                    index += 1
                }
                else -> { out.append(ch); index += 1 }
            }
        }
        return out.toString() to index
    }

    private fun decodeHexPdfString(hex: String): String {
        val cleaned = hex.replace(Regex("\\s+"), "")
        if (cleaned.isEmpty()) return ""
        val padded = if (cleaned.length % 2 == 1) cleaned + "0" else cleaned
        val bytes = ByteArray(padded.length / 2)
        for (i in bytes.indices) {
            bytes[i] = padded.substring(i * 2, i * 2 + 2).toIntOrNull(16)?.toByte() ?: 0
        }
        if (bytes.size >= 2 && bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) {
            val decoded = bytes.toString(Charsets.UTF_16BE)
            return if (decoded.isNotEmpty() && decoded[0].code == 0xFEFF) decoded.substring(1) else decoded
        }
        return bytes.toString(Charsets.ISO_8859_1)
    }

    private fun extractTextOperators(content: String): String {
        val out = StringBuilder()
        var index = 0
        while (index < content.length) {
            val ch = content[index]
            when {
                ch == '(' -> {
                    val (text, next) = parseLiteralString(content, index)
                    var look = next
                    while (look < content.length && content[look].isWhitespace()) look += 1
                    when {
                        content.startsWith("Tj", look) -> { out.append(text); index = look + 2 }
                        look < content.length && (content[look].code == 39 || content[look].code == 34) -> { out.append('\n').append(text); index = look + 1 }
                        else -> index = next
                    }
                }
                ch == '<' && index + 1 < content.length && content[index + 1] != '<' -> {
                    val end = content.indexOf('>', index)
                    if (end < 0) {
                        index = content.length
                    } else {
                        var look = end + 1
                        while (look < content.length && content[look].isWhitespace()) look += 1
                        if (content.startsWith("Tj", look)) {
                            out.append(decodeHexPdfString(content.substring(index + 1, end)))
                            index = look + 2
                        } else {
                            index = end + 1
                        }
                    }
                }
                ch == '[' -> {
                    val sb = StringBuilder()
                    var depth = 1
                    var cursor = index + 1
                    while (cursor < content.length && depth > 0) {
                        when (content[cursor]) {
                            '(' -> {
                                val (text, next) = parseLiteralString(content, cursor)
                                sb.append(text)
                                cursor = next
                            }
                            '<' -> {
                                if (cursor + 1 < content.length && content[cursor + 1] == '<') {
                                    depth += 1; cursor += 2
                                } else {
                                    val end = content.indexOf('>', cursor)
                                    if (end < 0) { cursor = content.length } else { sb.append(decodeHexPdfString(content.substring(cursor + 1, end))); cursor = end + 1 }
                                }
                            }
                            '[' -> { depth += 1; cursor += 1 }
                            ']' -> { depth -= 1; cursor += 1 }
                            else -> cursor += 1
                        }
                    }
                    var look = cursor
                    while (look < content.length && content[look].isWhitespace()) look += 1
                    if (content.startsWith("TJ", look)) {
                        out.append(sb)
                        index = look + 2
                    } else {
                        index = cursor
                    }
                }
                ch == 'T' && index + 1 < content.length && content[index + 1] == '*' -> {
                    out.append('\n')
                    index += 2
                }
                else -> index += 1
            }
        }
        return out.toString()
    }

    private fun extractPdfTextContent(bytes: ByteArray): Pair<Int, String> {
        val latin = bytes.toString(Charsets.ISO_8859_1)
        val pageCount = Regex("/Type\\s*/Page(?![A-Za-z])").findAll(latin).count().coerceAtLeast(1)
        val texts = mutableListOf<String>()
        for (match in Regex("stream\\r?\\n(.*?)\\r?\\nendstream", RegexOption.DOT_MATCHES_ALL).findAll(latin)) {
            val raw = match.groupValues[1].toByteArray(Charsets.ISO_8859_1)
            val decoded = tryInflatePdfStream(raw) ?: raw
            val content = decoded.toString(Charsets.ISO_8859_1)
            val text = extractTextOperators(content)
            if (text.isNotBlank()) texts.add(text)
        }
        return pageCount to texts.joinToString("\n")
    }

    private fun createLocalPdfBytes(title: String, content: String): ByteArray {
        fun escapePdf(value: String): String = buildString {
            for (raw in value) {
                val ch = if (raw.code in 0x20..0x7E) raw else '?'
                when (ch) {
                    '\\' -> append("\\\\")
                    '(' -> append("\\(")
                    ')' -> append("\\)")
                    else -> append(ch)
                }
            }
        }
        fun wrapLocal(line: String): List<String> {
            val trimmed = line.trim()
            if (trimmed.isEmpty()) return listOf("")
            val result = mutableListOf<String>()
            var current = ""
            for (word in trimmed.split(Regex("\\s+"))) {
                if (word.length > 85) {
                    if (current.isNotEmpty()) { result.add(current); current = "" }
                    var start = 0
                    while (start < word.length) {
                        result.add(word.substring(start, minOf(start + 85, word.length)))
                        start += 85
                    }
                    continue
                }
                if (current.isEmpty()) current = word
                else if (current.length + 1 + word.length <= 85) current = "$current $word"
                else { result.add(current); current = word }
            }
            if (current.isNotEmpty()) result.add(current)
            return result.ifEmpty { listOf("") }
        }
        val allLines = mutableListOf<String>()
        if (title.isNotBlank()) { allLines.add(title.trim()); allLines.add("") }
        content.replace("\r\n", "\n").replace("\r", "\n").split("\n").forEach { allLines.addAll(wrapLocal(it)) }
        val pages = allLines.chunked(43).ifEmpty { listOf(listOf("")) }
        val objects = mutableMapOf<Int, String>()
        val pageRefs = mutableListOf<Int>()
        val contentRefs = mutableListOf<Int>()
        var nextRef = 4
        for (page in pages) {
            pageRefs.add(nextRef); contentRefs.add(nextRef + 1); nextRef += 2
        }
        objects[1] = "<< /Type /Catalog /Pages 2 0 R >>"
        objects[2] = "<< /Type /Pages /Kids [${pageRefs.joinToString(" ") { "$it 0 R" }}] /Count ${pages.size} >>"
        objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
        pages.forEachIndexed { pageIndex, lines ->
            val pageRef = pageRefs[pageIndex]
            val contentRef = contentRefs[pageIndex]
            objects[pageRef] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents $contentRef 0 R /Resources << /Font << /F1 3 0 R >> >> >>"
            val commands = buildString {
                append("BT /F1 11 Tf 15 TL 64 728 Td")
                lines.forEach { append("\n(").append(escapePdf(it)).append(") Tj T*") }
                append("\nET")
            }
            objects[contentRef] = "<< /Length ${commands.toByteArray(Charsets.ISO_8859_1).size} >>\nstream\n$commands\nendstream"
        }
        val output = StringBuilder("%PDF-1.4\n")
        val offsets = mutableListOf(0)
        for (ref in 1 until nextRef) {
            offsets.add(output.toString().toByteArray(Charsets.ISO_8859_1).size)
            output.append("$ref 0 obj\n").append(objects[ref]).append("\nendobj\n")
        }
        val xrefStart = output.toString().toByteArray(Charsets.ISO_8859_1).size
        output.append("xref\n0 $nextRef\n0000000000 65535 f \n")
        for (ref in 1 until nextRef) {
            output.append(offsets[ref].toString().padStart(10, '0')).append(" 00000 n \n")
        }
        output.append("trailer\n<< /Size $nextRef /Root 1 0 R >>\nstartxref\n$xrefStart\n%%EOF\n")
        return output.toString().toByteArray(Charsets.ISO_8859_1)
    }

    private suspend fun previewMediaMutation(projectId: String, name: String, input: JsonObject): JsonObject {
        val path = defaultMediaPath(name, input)
        val existing = findFile(projectId, path)
        val before = existing?.str("content")?.let { if (it.startsWith("base64:")) "[binary content, ${it.length} chars]" else it }
        val after = if (name == "generate_image") {
            val prompt = input.str("prompt").trim()
            if (prompt.isEmpty()) throw IllegalArgumentException("generate_image requires a prompt.")
            val model = input.strOrNull("model")?.takeIf { it.isNotBlank() } ?: "gpt-image-1"
            "Generate an image ($model) and save it to $path:\n\n${prompt.take(2000)}"
        } else if (name == "generate_video") {
            val prompt = input.str("prompt").trim()
            if (prompt.isEmpty()) throw IllegalArgumentException("generate_video requires a prompt.")
            val model = input.strOrNull("model")?.takeIf { it.isNotBlank() } ?: "auto-selected video model"
            "Generate a video ($model) and save it to $path:\n\n${prompt.take(2000)}"
        } else {
            val content = input.str("content")
            if (content.isBlank()) throw IllegalArgumentException("create_pdf requires non-empty content.")
            if (content.length > 60_000) throw IllegalArgumentException("Keep PDF content under 60,000 characters per call.")
            val title = input.strOrNull("title")?.takeIf { it.isNotBlank() }
            val titlePart = if (title != null) " titled \"$title\"" else ""
            "Create a PDF at $path$titlePart from this text:\n\n${content.take(4000)}"
        }
        val verb = if (before == null) "Create" else "Replace"
        return buildJsonObject {
            put("path", JsonPrimitive(path))
            put("diff", JsonPrimitive("$verb $path\n\n$after"))
        }
    }

    private suspend fun upsertBinaryFile(projectId: String, path: String, dataB64: String) {
        val content = "base64:$dataB64"
        if (content.length > 4_000_000) throw IllegalArgumentException("Generated file is too large to store in the project (over ~3 MB encoded).")
        val existing = findFile(projectId, path)
        if (existing != null) {
            val map = existing.toMutableMap().apply {
                put("content", JsonPrimitive(content))
                put("updatedAt", JsonPrimitive(nowIso()))
            }
            store.put("file", existing.str("id"), JsonObject(map))
        } else {
            val id = newId()
            val timestamp = nowIso()
            store.put("file", id, buildJsonObject {
                put("id", id); put("projectId", projectId); put("path", path); put("content", content)
                put("createdAt", timestamp); put("updatedAt", timestamp)
            })
        }
    }

    private fun isImageGenerationModelLocal(id: String): Boolean {
        val m = id.lowercase()
        if (m.isEmpty()) return false
        if (Regex("(^|[-_/])vl($|[-_])").containsMatchIn(m) && !m.contains("image")) return false
        return Regex("image|dall|flux|sdxl|stable[-_ ]?diffusion|imagen|midjourney|recraft|ideogram|seedream|nano-banana|gpt-image").containsMatchIn(m)
    }

    private fun isVideoGenerationModelLocal(id: String): Boolean {
        val m = id.lowercase()
        return m.isNotEmpty() && Regex("video|sora|kling|runway|pika|veo|luma|hailuo|t2v").containsMatchIn(m)
    }

    private fun isVisionModelLocal(id: String): Boolean {
        val m = id.lowercase()
        return m.isNotEmpty() && Regex("gpt-4o|gpt-4\\.1|gpt-5|gpt-4-turbo|claude-3|claude-4|claude-sonnet|claude-opus|gemini|qwen[^/]*vl|(^|[-_/])vl($|[-_])|vision|llava|pixtral|mistral-large|mistral-medium|kimi|glm-4v|glm-4\\.5v|internvl|step-1|agnes-1\\.5|agnes-2|agnes-3|llama-3\\.2-vision|llama-4|molmo|phi-3-vision|phi-4|ernie-4|hunyuan").containsMatchIn(m)
    }

    private fun mediaModelMatchesLocal(kind: String, id: String): Boolean = when (kind) {
        "image" -> isImageGenerationModelLocal(id)
        "video" -> isVideoGenerationModelLocal(id)
        else -> isVisionModelLocal(id)
    }

    private fun mediaPreferenceScoreLocal(kind: String, id: String): Double {
        val m = id.lowercase()
        var score = Regex("\\d+(?:\\.\\d+)?").findAll(m).sumOf { it.value.toDoubleOrNull() ?: 0.0 }
        // Family preference (official-docs verified, Dec 2026): current
        // flagship generation families first.
        if (kind == "image") {
            if (m.contains("gpt-image-2")) score += 8 else if (m.contains("gpt-image")) score += 6
            if (m.contains("agnes-image")) score += 6
            if (m.contains("nano-banana")) score += 5
            if (m.contains("grok-imagine-image")) score += 4
            if (m.contains("imagen")) score += 3
            if (m.contains("flux")) score += 3
            if (m.contains("dall-e")) score += 1
            if (m.contains("mini") || m.contains("lite")) score -= 0.5
        }
        if (kind == "video") {
            if (m.contains("agnes-video")) score += 6
            if (m.contains("grok-imagine-video")) score += 5
            if (m.contains("veo")) score += 3
            if (m.contains("sora")) score += 2
        }
        if (m.contains("flash")) score += 0.5
        // Retired families sink last (dall-e retired, gpt-image-1.x shut
        // down, Sora API shut down 2026-09, Imagen 1-3 replaced).
        if (Regex("dall-e-\\d|gpt-image-1(?:[.]|-|$)|sora-\\d").containsMatchIn(m) || m.contains("chatgpt-image-latest")) score -= 8
        if (Regex("imagen-[123]([^0-9]|$)").containsMatchIn(m)) score -= 8
        if (Regex("(^|[-_])(preview|beta|experimental|legacy|deprecated)([-_]|$)").containsMatchIn(m)) score -= 2
        return score
    }

    private fun pickMediaModelLocal(models: List<String>, kind: String, explicit: String?): String? {
        val cleaned = models.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val wanted = explicit?.trim()?.takeIf { it.isNotEmpty() }
        if (wanted != null && mediaModelMatchesLocal(kind, wanted)) return wanted
        // Stable sort: score ties keep input order (catalogs are preference-ordered).
        return cleaned.filter { mediaModelMatchesLocal(kind, it) }
            .sortedWith(compareByDescending<String> { mediaPreferenceScoreLocal(kind, it) })
            .firstOrNull()
    }

    /**
     * Curated media-model catalogs per provider host, verified against the
     * providers' official documentation (December 2026): OpenAI
     * gpt-image-2.6/2.5 (gpt-image-1/dall-e retired, Sora API shut down),
     * Google Nano Banana family (Imagen shut down), xAI grok-imagine,
     * Agnes AI agnes-image/video 2.5-flash.
     */
    private fun knownMediaModelsLocal(kind: String, baseUrl: String): List<String> {
        if (kind == "vision") return emptyList()
        val lower = baseUrl.lowercase()
        return when {
            lower.contains("agnes-ai.com") -> when (kind) {
                "image" -> listOf("agnes-image-2.5-flash", "agnes-image-2.1-flash", "agnes-image-2.0-flash")
                else -> listOf("agnes-video-2.5-flash", "agnes-video-2.5")
            }
            lower.contains("api.openai.com") -> if (kind == "image") {
                listOf("gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-sunburst", "gpt-image-2.5-flare", "gpt-image-2")
            } else emptyList()
            lower.contains("generativelanguage.googleapis.com") -> if (kind == "image") {
                listOf("gemini-nano-banana-3", "gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-3.1-flash-lite-image", "gemini-2.5-flash-image")
            } else emptyList()
            lower.contains("api.x.ai") || lower.contains("api.grok.com") -> when (kind) {
                "image" -> listOf("grok-imagine-image-2.0", "grok-imagine-image")
                else -> listOf("grok-imagine-video-1.5", "grok-imagine-video-1.5-lite", "grok-imagine-video")
            }
            else -> emptyList()
        }
    }

    private fun defaultMediaModelLocal(kind: String, baseUrl: String): String? {
        val known = knownMediaModelsLocal(kind, baseUrl)
        if (known.isNotEmpty()) return known.first()
        if (kind == "image" && baseUrl.contains("api.openai.com", ignoreCase = true)) return "gpt-image-2.5-flare"
        return null
    }

    private data class ResolvedMedia(val connection: LocalProviderConnection, val model: String, val providerName: String, val switched: Boolean)

    /**
     * Resolve a (provider, model) able to serve a media kind, auto-switching
     * away from the session provider when its chat model cannot (e.g. an
     * Anthropic/text-only session with Agnes AI configured gets
     * agnes-image-2.5-flash). Null when nothing qualifies.
     */
    private suspend fun resolveMediaConnectionLocal(kind: String, preferredProviderId: String?, explicitModel: String?): ResolvedMedia? {
        val candidates = store.list("provider")
            .map { store.connection(it) }
            .filter { kind == "vision" || it.protocol == "openai" }
            .sortedByDescending { it.id == preferredProviderId }
            .take(5)
        if (candidates.isEmpty()) return null
        fun finish(c: LocalProviderConnection, model: String): ResolvedMedia = ResolvedMedia(
            connection = c.copy(model = model),
            model = model,
            providerName = c.name,
            switched = c.id != candidates.first().id || model != candidates.first().model,
        )
        val explicit = explicitModel?.trim()?.takeIf { it.isNotEmpty() }
        if (explicit != null && mediaModelMatchesLocal(kind, explicit)) return finish(candidates.first(), explicit)
        // Pass: the main/active model itself, when capable (no switching).
        for (candidate in candidates) {
            if (mediaModelMatchesLocal(kind, candidate.model)) return finish(candidate, candidate.model)
        }
        // Pass: officially-verified curated models for the provider host.
        for (candidate in candidates) {
            val known = pickMediaModelLocal(knownMediaModelsLocal(kind, candidate.baseUrl), kind, null)
            if (known != null) return finish(candidate, known)
        }
        // Pass: live /models discovery on each provider.
        for (candidate in candidates) {
            try {
                val picked = pickMediaModelLocal(
                    LocalProviderClient.fetchModels(candidate.protocol, candidate.baseUrl, candidate.apiKey),
                    kind,
                    null,
                )
                if (picked != null) return finish(candidate, picked)
            } catch (error: Exception) {
                // Unreachable catalog: try the next provider, then host defaults.
            }
        }
        for (candidate in candidates) {
            val fallback = defaultMediaModelLocal(kind, candidate.baseUrl)
            if (fallback != null) return finish(candidate, fallback)
        }
        return null
    }

    private data class LocalVideoTask(val id: String?, val videoId: String?, val status: String?, val url: String?, val error: String?)

    private fun parseVideoTaskLocal(text: String): LocalVideoTask? {
        val obj = try { localJson.parseToJsonElement(text) as? JsonObject } catch (error: Exception) { null } ?: return null
        val errorObj = obj["error"] as? JsonObject
        return LocalVideoTask(
            id = obj.strOrNull("id") ?: obj.strOrNull("task_id") ?: obj.strOrNull("request_id"),
            videoId = obj.strOrNull("video_id"),
            status = obj.strOrNull("status"),
            url = obj.strOrNull("url") ?: (obj["video"] as? JsonObject)?.strOrNull("url"),
            error = errorObj?.strOrNull("message") ?: (obj["error"] as? JsonPrimitive)?.contentOrNull ?: obj.strOrNull("message"),
        )
    }

    /**
     * Call an OpenAI-compatible provider's Videos API (Agnes AI POST /videos
     * + /agnesapi poll, or Sora-style GET /videos/{id}) and wait for the
     * finished clip's URL. Returns (url, model).
     */
    private fun generateProviderVideo(connection: LocalProviderConnection, promptRaw: String, modelRaw: String?, secondsRaw: String?, aspectRaw: String?): Pair<String, String> {
        if (connection.protocol != "openai") {
            throw IllegalArgumentException("Video generation requires an OpenAI-compatible provider (Anthropic Messages API has no video endpoint).")
        }
        val prompt = promptRaw.trim().take(2000)
        if (prompt.isEmpty()) throw IllegalArgumentException("generate_video requires a prompt.")
        val known = knownMediaModelsLocal("video", connection.baseUrl)
        val modelCandidate = modelRaw?.trim().orEmpty()
        val model = if (Regex("^[A-Za-z0-9._-]{1,80}$").matches(modelCandidate)) {
            modelCandidate
        } else if (isVideoGenerationModelLocal(connection.model)) {
            connection.model
        } else {
            known.firstOrNull()
                ?: throw IllegalArgumentException("No video generation model is available. Add an OpenAI-compatible provider with a video model (e.g. Agnes AI agnes-video-2.5-flash) in Settings, or pass a model explicitly.")
        }
        val secondsValue = secondsRaw?.trim()
        val seconds = if (secondsValue in setOf("4", "5", "10")) secondsValue!! else "5"
        val aspectValue = aspectRaw?.trim()
        val aspect = if (aspectValue in setOf("16:9", "9:16", "1:1", "3:4", "4:3", "21:9")) aspectValue!! else "16:9"
        val base = connection.baseUrl.trimEnd('/')
        val isAgnes = base.contains("agnes-ai.com", ignoreCase = true)
        val isXai = base.contains("api.x.ai", ignoreCase = true) || base.contains("api.grok.com", ignoreCase = true)
        val body = if (isXai) {
            buildJsonObject {
                put("model", JsonPrimitive(model))
                put("prompt", JsonPrimitive(prompt))
                put("duration", JsonPrimitive(seconds.toIntOrNull() ?: 5))
            }.toString()
        } else {
            buildJsonObject {
                put("model", JsonPrimitive(model))
                put("prompt", JsonPrimitive(prompt))
                put("seconds", JsonPrimitive(seconds))
                put("mode", JsonPrimitive("text"))
                put("aspect_ratio", JsonPrimitive(aspect))
                if (isAgnes) put("size", JsonPrimitive("720P"))
            }.toString()
        }
        val (code, text) = httpPostJson(if (isXai) "$base/videos/generations" else "$base/videos", body, mapOf("authorization" to "Bearer ${connection.apiKey}"), localImageHttpClient)
        if (code !in 200..299) throw IllegalStateException("Video generation failed with HTTP $code: ${text.take(400)}")
        val created = parseVideoTaskLocal(text) ?: throw IllegalStateException("Video generation returned an unreadable response.")
        if (created.status == "completed" && created.url != null) return Pair(created.url!!, model)
        if (created.status == "failed") throw IllegalStateException(created.error ?: "Video generation failed.")
        val taskId = created.id ?: created.videoId ?: throw IllegalStateException("Video generation returned no task id to poll.")
        val origin = try {
            val parsedUrl = java.net.URL(base)
            parsedUrl.protocol + "://" + parsedUrl.host + if (parsedUrl.port != -1) ":" + parsedUrl.port else ""
        } catch (error: Exception) {
            base
        }
        val pollUrl = if (isAgnes) {
            "$origin/agnesapi?video_id=${java.net.URLEncoder.encode(created.videoId ?: taskId, "UTF-8")}&model_name=${java.net.URLEncoder.encode(model, "UTF-8")}"
        } else {
            "$base/videos/${java.net.URLEncoder.encode(taskId, "UTF-8")}"
        }
        val deadline = System.currentTimeMillis() + 240_000
        var lastStatus = created.status ?: "unknown"
        while (System.currentTimeMillis() < deadline) {
            Thread.sleep(3_000)
            val task = try {
                val (bytes, _, _) = httpGetFollowingRedirects(pollUrl, "application/json", 1_000_000, mapOf("authorization" to "Bearer ${connection.apiKey}"))
                parseVideoTaskLocal(bytes.toString(Charsets.UTF_8))
            } catch (error: Exception) {
                null
            } ?: continue
            lastStatus = task.status ?: lastStatus
            if (task.status == "completed") {
                val url = task.url ?: throw IllegalStateException("Video generation completed without a video URL.")
                return Pair(url, model)
            }
            if (task.status == "failed") throw IllegalStateException(task.error ?: "Video generation failed.")
        }
        throw IllegalStateException("Video generation timed out after 4 minutes (last status: $lastStatus). The provider may still finish the task; try again later.")
    }

    private data class LocalGeneratedImage(val dataB64: String, val mime: String, val model: String, val size: String)

    private fun sniffLocalImageMime(bytes: ByteArray): String = when {
        bytes.size >= 4 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() && bytes[2] == 0x4e.toByte() && bytes[3] == 0x47.toByte() -> "image/png"
        bytes.size >= 3 && bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() && bytes[2] == 0xff.toByte() -> "image/jpeg"
        bytes.size >= 6 && bytes[0] == 0x47.toByte() && bytes[1] == 0x49.toByte() && bytes[2] == 0x46.toByte() && bytes[3] == 0x38.toByte() && (bytes[4] == 0x37.toByte() || bytes[4] == 0x39.toByte()) && bytes[5] == 0x61.toByte() -> "image/gif"
        bytes.size >= 12 && bytes[0] == 0x52.toByte() && bytes[1] == 0x49.toByte() && bytes[2] == 0x46.toByte() && bytes[3] == 0x46.toByte() &&
            bytes[8] == 0x57.toByte() && bytes[9] == 0x45.toByte() && bytes[10] == 0x42.toByte() && bytes[11] == 0x50.toByte() -> "image/webp"
        else -> "image/png"
    }

    private fun localGeneratedImageName(prompt: String, mime: String): String {
        val ext = when (mime) {
            "image/jpeg" -> "jpg"
            "image/gif" -> "gif"
            "image/webp" -> "webp"
            else -> "png"
        }
        val slug = prompt.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(40)
        return "generated-${slug.ifEmpty { "image" }}.$ext"
    }

    /**
     * Call an OpenAI-compatible provider's images endpoint and return the
     * image as base64 + mime. Shared by the generate_image agent tool and
     * the chat UI's direct "Create image" action (POST /api/images/generate).
     */
    private suspend fun generateProviderImage(connection: LocalProviderConnection, promptRaw: String, modelRaw: String?, sizeRaw: String?): LocalGeneratedImage {
        if (connection.protocol != "openai") {
            throw IllegalArgumentException("Image generation requires an OpenAI-compatible provider (Anthropic Messages API has no image endpoint). Switch the provider or use analyze_image/ocr_image instead.")
        }
        val prompt = promptRaw.trim().take(2000)
        if (prompt.isEmpty()) throw IllegalArgumentException("generate_image requires a prompt.")
        val modelCandidate = modelRaw?.trim().orEmpty()
        val model = if (Regex("^[A-Za-z0-9._-]{1,80}$").matches(modelCandidate)) modelCandidate else if (isImageGenerationModelLocal(connection.model)) connection.model else "gpt-image-2.5-flare"
        val sizeCandidate = sizeRaw?.trim().orEmpty()
        val size = if (sizeCandidate in setOf("1024x1024", "1024x1792", "1792x1024")) sizeCandidate else "1024x1024"
        val endpoint = "${connection.baseUrl.trimEnd('/')}/images/generations"
        val body = buildJsonObject {
            put("model", JsonPrimitive(model))
            put("prompt", JsonPrimitive(prompt))
            put("size", JsonPrimitive(size))
            put("n", JsonPrimitive(1))
        }.toString()
        val (code, text) = httpPostJson(endpoint, body, mapOf("authorization" to "Bearer ${connection.apiKey}"), localImageHttpClient)
        if (code !in 200..299) throw IllegalStateException("Image generation failed with HTTP $code: ${text.take(400)}")
        val parsed = try {
            localJson.parseToJsonElement(text) as? JsonObject
        } catch (error: Exception) {
            null
        } ?: throw IllegalStateException("Image generation returned an unreadable response.")
        val first = (parsed.arr("data") ?: buildJsonArray {}).firstOrNull() as? JsonObject
            ?: throw IllegalStateException("Image generation returned no image data.")
        val b64 = first.strOrNull("b64_json")?.takeIf { it.isNotBlank() }
        if (b64 != null) {
            val head = try { Base64.decode(b64.take(120), Base64.DEFAULT) } catch (error: Exception) { ByteArray(0) }
            return LocalGeneratedImage(b64, sniffLocalImageMime(head), model, size)
        }
        val url = first.strOrNull("url")?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("Image generation returned neither base64 data nor a URL.")
        val bytes = fetchBinaryBytes(url, "image")
        return LocalGeneratedImage(Base64.encodeToString(bytes, Base64.NO_WRAP), sniffLocalImageMime(bytes), model, size)
    }

    /**
     * Direct image generation from the chat UI (no agent loop): generates one
     * image and stores it as an assistant message with the image attached, so
     * it renders inline in chat. When the session has a project, the image is
     * also saved as assets/generated-<slug>.<ext> in the Files tab.
     */
    suspend fun generateImageMessage(sessionId: String, promptRaw: String, modelRaw: String?, sizeRaw: String?): JsonObject {
        val session = store.get("session", sessionId) ?: throw IllegalArgumentException("Session not found.")
        val providerId = session.strOrNull("providerId")?.takeIf { it.isNotBlank() }
            ?: throw IllegalArgumentException("No provider is configured for this session. Add one in Settings first.")
        val provider = store.get("provider", providerId)
            ?: throw IllegalArgumentException("No provider is configured for this session. Add one in Settings first.")
        val prompt = promptRaw.trim().take(2000)
        if (prompt.isEmpty()) throw IllegalArgumentException("prompt is required.")
        val resolved = resolveMediaConnectionLocal("image", providerId, modelRaw)
        val generated = generateProviderImage(resolved?.connection ?: store.connection(provider), prompt, resolved?.model ?: modelRaw, sizeRaw)
        val name = localGeneratedImageName(prompt, generated.mime)
        val attachment = buildJsonObject {
            put("name", JsonPrimitive(name))
            put("mime", JsonPrimitive(generated.mime))
            put("data", JsonPrimitive(generated.dataB64))
            put("size", JsonPrimitive(Base64.decode(generated.dataB64, Base64.DEFAULT).size))
        }
        val projectId = session.strOrNull("projectId")?.takeIf { it.isNotBlank() }
        val content = "🖼️ Generated with ${generated.model} via ${resolved?.providerName ?: provider.str("name")} (${generated.size})" + if (projectId != null) " — saved to assets/ in Files." else ""
        if (projectId != null) {
            upsertBinaryFile(projectId, "assets/$name", generated.dataB64)
        }
        return addMessage(sessionId, null, "assistant", content = content, attachments = JsonArray(listOf(attachment)))
    }

    private suspend fun commitMediaMutation(projectId: String, name: String, input: JsonObject, connection: LocalProviderConnection): Pair<String, JsonObject?> {
        val path = defaultMediaPath(name, input)
        if (name == "create_pdf") {
            val content = input.str("content")
            if (content.isBlank()) throw IllegalArgumentException("create_pdf requires non-empty content.")
            val bytes = createLocalPdfBytes(input.str("title"), content)
            upsertBinaryFile(projectId, path, Base64.encodeToString(bytes, Base64.NO_WRAP))
            return Pair("Created PDF $path (${bytes.size} bytes). Open it in the Files tab to preview/download.", null)
        }
        if (name == "generate_image") {
            val prompt = input.str("prompt").trim().take(2000)
            if (prompt.isEmpty()) throw IllegalArgumentException("generate_image requires a prompt.")
            val generated = generateProviderImage(connection, prompt, input.strOrNull("model"), input.strOrNull("size"))
            upsertBinaryFile(projectId, path, generated.dataB64)
            val image = buildJsonObject {
                put("name", JsonPrimitive(path.substringAfterLast('/')))
                put("mime", JsonPrimitive(generated.mime))
                put("data", JsonPrimitive(generated.dataB64))
                put("size", JsonPrimitive(Base64.decode(generated.dataB64, Base64.DEFAULT).size))
            }
            return Pair("Generated image saved to $path (${generated.model}, ${generated.size}). Shown in chat and in the Files tab.", image)
        }
        if (name == "generate_video") {
            val prompt = input.str("prompt").trim().take(2000)
            if (prompt.isEmpty()) throw IllegalArgumentException("generate_video requires a prompt.")
            val generated = generateProviderVideo(connection, prompt, input.strOrNull("model"), input.strOrNull("seconds"), input.strOrNull("aspect_ratio"))
            val fileName = path.substringAfterLast('/')
            fun videoAttachment(data: String, size: Int): JsonObject = buildJsonObject {
                put("name", JsonPrimitive(fileName))
                put("mime", JsonPrimitive("video/mp4"))
                put("data", JsonPrimitive(data))
                put("size", JsonPrimitive(size))
            }
            return try {
                val bytes = fetchBinaryBytes(generated.first, "video")
                upsertBinaryFile(projectId, path, Base64.encodeToString(bytes, Base64.NO_WRAP))
                Pair(
                    "Generated video saved to $path (${generated.second}). Shown in chat and in the Files tab.",
                    videoAttachment(Base64.encodeToString(bytes, Base64.NO_WRAP), bytes.size),
                )
            } catch (error: Exception) {
                Pair(
                    "Generated video (${generated.second}) — too large to store in the project, watch/download it in chat: ${generated.first}",
                    videoAttachment(generated.first, 0),
                )
            }
        }
        throw IllegalArgumentException("Unknown media mutation: $name")
    }
}
