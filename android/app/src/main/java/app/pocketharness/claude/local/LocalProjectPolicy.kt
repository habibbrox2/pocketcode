package app.pocketharness.claude.local

const val NO_PROJECT_TOOL_ERROR = "No project is selected. Create or open a project before using file tools."

const val NO_PROJECT_SYSTEM_PROMPT_NOTE =
    "No project is selected. You can chat normally, but project file tools are unavailable until the user creates or opens a project."

fun toolNamesForSession(
    projectId: String,
    fileToolsEnabled: Boolean,
    allToolNames: List<String>,
    mutatingToolNames: Set<String>,
): List<String> {
    if (projectId.isBlank()) return emptyList()
    return if (fileToolsEnabled) allToolNames else allToolNames.filter { it !in mutatingToolNames }
}

fun systemPromptForSession(projectId: String, sessionPrompt: String, defaultPrompt: String): String {
    val base = sessionPrompt.ifBlank { defaultPrompt }
    if (projectId.isNotBlank()) return base
    return "$base\n\n$NO_PROJECT_SYSTEM_PROMPT_NOTE"
}
