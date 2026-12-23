package ai.allrounder.companion.files

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import ai.allrounder.companion.security.SafetyPolicy
import java.text.DateFormat
import java.util.Date

class DownloadsHandoffActivity : AppCompatActivity() {
    private lateinit var promptInput: EditText
    private lateinit var targetPicker: Spinner
    private lateinit var fileChoices: RadioGroup
    private lateinit var folderStatus: TextView
    private var selectedFile: FileEntry? = null
    private var files: List<FileEntry> = emptyList()

    private val targets = listOf(
        Target("Claude", "com.anthropic.claude"),
        Target("ChatGPT", "com.openai.chatgpt"),
        Target("Gemini", "com.google.android.apps.bard"),
        Target("Grok", "ai.x.grok"),
        Target("System share sheet", null)
    )

    private val folderPicker = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) saveDownloadsFolder(uri)
    }

    private val customFilePicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) selectCustomFile(uri)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val savedPrompt = intent.getStringExtra(EXTRA_PROMPT)?.take(MAX_PROMPT_CHARS).orEmpty()
        val clipboardPrompt = if (savedPrompt.isBlank()) clipboardText() else ""
        val initialPrompt = savedPrompt.ifBlank { clipboardPrompt }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(20, 16, 20, 20)
            setBackgroundColor(Color.rgb(16, 17, 22))
        }
        root.addView(TextView(this).apply {
            text = "Send a prompt and one Downloads file"
            textSize = 20f
            setTextColor(Color.WHITE)
        })
        root.addView(TextView(this).apply {
            text = "Only files you select are shared. Nothing is auto-sent or uploaded by this app."
            setTextColor(Color.LTGRAY)
            setPadding(0, 6, 0, 12)
        })
        folderStatus = TextView(this).apply { setTextColor(Color.LTGRAY) }
        root.addView(folderStatus)
        root.addView(Button(this).apply {
            text = "Choose Downloads folder (read-only)"
            setOnClickListener {
                val old = getPreferences(MODE_PRIVATE).getString(KEY_TREE_URI, null)?.let(Uri::parse)
                folderPicker.launch(old)
            }
        }, buttonParams())
        root.addView(Button(this).apply {
            text = "Pick any custom file"
            setOnClickListener { customFilePicker.launch(arrayOf("*/*")) }
        }, buttonParams())

        promptInput = EditText(this).apply {
            setText(initialPrompt)
            hint = "Prompt for the selected AI app"
            setHintTextColor(Color.LTGRAY)
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(34, 36, 44))
            minLines = 4
            maxLines = 8
            setPadding(12, 10, 12, 10)
        }
        root.addView(promptInput, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = 12 })

        targetPicker = Spinner(this).apply {
            adapter = ArrayAdapter(
                this@DownloadsHandoffActivity,
                android.R.layout.simple_spinner_dropdown_item,
                targets.map { it.label }
            )
        }
        root.addView(targetPicker, buttonParams())
        fileChoices = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        val scroll = ScrollView(this).apply { addView(fileChoices) }
        root.addView(scroll, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        root.addView(Button(this).apply {
            text = "1-Tap Send Prompt + File"
            setOnClickListener { sendHandoff() }
        }, buttonParams())

        setContentView(root)
        if (SafetyPolicy.isSensitiveText(initialPrompt)) {
            promptInput.setText("")
            Toast.makeText(this, "Secret-like prompt text was not loaded.", Toast.LENGTH_LONG).show()
        }
        loadSavedFolder()
    }

    private fun saveDownloadsFolder(uri: Uri) {
        val documentId = runCatching { DocumentsContract.getTreeDocumentId(uri) }.getOrNull().orEmpty()
        if (documentId.isBlank()) {
            Toast.makeText(this, "Select a valid folder to continue.", Toast.LENGTH_LONG).show()
            return
        }
        try {
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: SecurityException) {
            Toast.makeText(this, "Read-only folder permission could not be saved.", Toast.LENGTH_LONG).show()
            return
        }
        getPreferences(MODE_PRIVATE).edit().putString(KEY_TREE_URI, uri.toString()).apply()
        loadFiles(uri)
    }

    private fun loadSavedFolder() {
        val uri = getPreferences(MODE_PRIVATE).getString(KEY_TREE_URI, null)?.let(Uri::parse)
        if (uri == null) {
            folderStatus.text = "Choose the Downloads folder once to list recent files."
            return
        }
        val hasReadGrant = contentResolver.persistedUriPermissions.any {
            it.uri == uri && it.isReadPermission
        }
        if (!hasReadGrant) {
            folderStatus.text = "Downloads permission expired. Choose the folder again."
            return
        }
        loadFiles(uri)
    }

    private fun loadFiles(treeUri: Uri) {
        val documentId = runCatching { DocumentsContract.getTreeDocumentId(treeUri) }.getOrNull()
        if (documentId == null) {
            folderStatus.text = "Downloads folder could not be read."
            return
        }
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, documentId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        )
        val found = ArrayList<FileEntry>()
        try {
            contentResolver.query(
                childrenUri,
                projection,
                null,
                null,
                "${DocumentsContract.Document.COLUMN_LAST_MODIFIED} DESC"
            )?.use { cursor ->
                val idColumn = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameColumn = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val sizeColumn = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                val timeColumn = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
                val typeColumn = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                while (cursor.moveToNext() && found.size < 1000) {
                    val name = cursor.getString(nameColumn).orEmpty()
                    val mime = if (typeColumn >= 0) cursor.getString(typeColumn).orEmpty() else ""
                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR || !DownloadsHandoffPolicy.isSafeFilename(name)) continue
                    val id = cursor.getString(idColumn) ?: continue
                    found.add(FileEntry(
                        name = name,
                        size = if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) cursor.getLong(sizeColumn) else 0L,
                        modified = if (timeColumn >= 0 && !cursor.isNull(timeColumn)) cursor.getLong(timeColumn) else 0L,
                        uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, id)
                    ))
                }
            }
        } catch (_: Exception) {
            folderStatus.text = "Downloads files could not be listed."
            return
        }
        files = found.sortedByDescending { it.modified }.take(10)
        selectedFile = null
        folderStatus.text = if (files.isEmpty()) "No safe files found in Downloads." else "Showing ${files.size} newest safe file(s)."
        fileChoices.removeAllViews()
        files.forEachIndexed { index, file ->
            val modified = if (file.modified > 0) DateFormat.getDateTimeInstance().format(Date(file.modified)) else "Modified time unavailable"
            val size = if (file.size > 0) android.text.format.Formatter.formatShortFileSize(this, file.size) else "Size unavailable"
            fileChoices.addView(RadioButton(this).apply {
                id = index + 1
                text = "${file.name} · $size · $modified"
                setTextColor(Color.WHITE)
                setOnClickListener { selectedFile = file }
            })
        }
    }

    private fun selectCustomFile(uri: Uri) {
        var name = uri.lastPathSegment?.substringAfterLast('/')?.trim().orEmpty()
        var size = 0L
        runCatching {
            contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val n = c.getString(0)?.trim().orEmpty()
                    if (n.isNotBlank()) name = n
                    if (!c.isNull(1)) size = c.getLong(1)
                }
            }
        }
        if (name.isBlank() || !DownloadsHandoffPolicy.isSafeFilename(name)) {
            Toast.makeText(this, "That file is blocked by local safety policy.", Toast.LENGTH_LONG).show()
            return
        }
        val entry = FileEntry(name = name, size = size, modified = System.currentTimeMillis(), uri = uri)
        files = listOf(entry) + files.filterNot { it.uri == uri }.take(9)
        selectedFile = entry
        folderStatus.text = "Selected custom file: $name"
        fileChoices.removeAllViews()
        files.forEachIndexed { index, file ->
            val sz = if (file.size > 0) android.text.format.Formatter.formatShortFileSize(this, file.size) else "Size unavailable"
            val rb = RadioButton(this).apply {
                id = index + 1
                text = "${file.name} · $sz"
                setTextColor(Color.WHITE)
                setOnClickListener { selectedFile = file }
            }
            fileChoices.addView(rb)
            if (index == 0) rb.isChecked = true
        }
    }

    private fun sendHandoff() {
        val prompt = promptInput.text.toString().trim()
        val file = selectedFile
        if (prompt.isBlank() || prompt.length > MAX_PROMPT_CHARS) {
            Toast.makeText(this, "Enter a prompt of 1–6000 characters.", Toast.LENGTH_LONG).show()
            return
        }
        if (SafetyPolicy.isSensitiveText(prompt)) {
            Toast.makeText(this, "Secret-like or OTP content cannot be handed off.", Toast.LENGTH_LONG).show()
            return
        }
        if (file == null || !DownloadsHandoffPolicy.isSafeFilename(file.name)) {
            Toast.makeText(this, "Select a safe file from Downloads.", Toast.LENGTH_LONG).show()
            return
        }

        getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("ALLROUNDER prompt", prompt))
        val target = targets[targetPicker.selectedItemPosition.coerceIn(targets.indices)]
        val send = Intent(Intent.ACTION_SEND).apply {
            type = contentResolver.getType(file.uri) ?: "*/*"
            putExtra(Intent.EXTRA_TEXT, prompt)
            putExtra(Intent.EXTRA_STREAM, file.uri)
            clipData = ClipData.newUri(contentResolver, file.name, file.uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (target.packageName != null) setPackage(target.packageName)
        }
        try {
            if (target.packageName == null || packageManager.resolveActivity(send, 0) != null) {
                startActivity(send)
            } else {
                send.setPackage(null)
                startActivity(Intent.createChooser(send, "Share with ${target.label}"))
            }
        } catch (_: Exception) {
            send.setPackage(null)
            startActivity(Intent.createChooser(send, "Share with ${target.label}"))
        }
    }

    private fun clipboardText(): String = runCatching {
        getSystemService(ClipboardManager::class.java).primaryClip
            ?.getItemAt(0)?.coerceToText(this)?.toString()?.take(MAX_PROMPT_CHARS).orEmpty()
    }.getOrDefault("")

    private fun buttonParams() = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
    )

    private data class FileEntry(val name: String, val size: Long, val modified: Long, val uri: Uri)
    private data class Target(val label: String, val packageName: String?)

    companion object {
        const val EXTRA_PROMPT = "ai.allrounder.companion.files.PROMPT"
        private const val KEY_TREE_URI = "downloads_tree_uri"
        private const val MAX_PROMPT_CHARS = 6000
    }
}
