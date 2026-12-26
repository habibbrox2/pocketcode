package app.pocketharness.claude.local

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalProjectPolicyTest {
    private val allTools = listOf("list_files", "read_file", "write_file", "delete_file")
    private val mutating = setOf("write_file", "delete_file")

    @Test
    fun blankProjectReturnsNoTools() {
        assertEquals(emptyList<String>(), toolNamesForSession("", true, allTools, mutating))
        assertEquals(emptyList<String>(), toolNamesForSession("   ", true, allTools, mutating))
    }

    @Test
    fun projectWithFileToolsReturnsAllTools() {
        assertEquals(allTools, toolNamesForSession("p1", true, allTools, mutating))
    }

    @Test
    fun projectWithoutFileToolsExcludesMutatingTools() {
        assertEquals(
            listOf("list_files", "read_file"),
            toolNamesForSession("p1", false, allTools, mutating),
        )
    }

    @Test
    fun blankProjectPromptAppendsNoProjectNote() {
        val prompt = systemPromptForSession("", "", DEFAULT_LOCAL_SYSTEM_PROMPT)
        assertTrue(prompt.startsWith(DEFAULT_LOCAL_SYSTEM_PROMPT))
        assertTrue(prompt.contains(NO_PROJECT_SYSTEM_PROMPT_NOTE))
    }

    @Test
    fun projectPromptIsUnchanged() {
        val prompt = systemPromptForSession("p1", "custom", DEFAULT_LOCAL_SYSTEM_PROMPT)
        assertEquals("custom", prompt)
        assertFalse(prompt.contains(NO_PROJECT_SYSTEM_PROMPT_NOTE))

        val fallback = systemPromptForSession("p1", "   ", DEFAULT_LOCAL_SYSTEM_PROMPT)
        assertEquals(DEFAULT_LOCAL_SYSTEM_PROMPT, fallback)
    }
}
