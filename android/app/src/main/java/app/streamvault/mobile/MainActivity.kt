package app.streamvault.mobile

import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    private val scope = CoroutineScope(Dispatchers.Main + SupervisorJob())
    private val prefs by lazy { getSharedPreferences("streamvault_prefs", Context.MODE_PRIVATE) }

    private lateinit var urlInput: EditText
    private lateinit var loadingBar: ProgressBar
    private lateinit var statusBox: TextView
    private lateinit var destSummary: TextView
    private lateinit var resultsContainer: LinearLayout

    private var currentTitle: String = "video"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        urlInput = findViewById(R.id.urlInput)
        loadingBar = findViewById(R.id.loadingBar)
        statusBox = findViewById(R.id.statusBox)
        destSummary = findViewById(R.id.destSummary)
        resultsContainer = findViewById(R.id.resultsContainer)

        updateDestLabel()

        findViewById<Button>(R.id.pasteBtn).setOnClickListener {
            val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val text = cb.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()?.trim()
            if (!text.isNullOrEmpty()) {
                urlInput.setText(text)
            } else {
                Toast.makeText(this, "Presse-papiers vide.", Toast.LENGTH_SHORT).show()
            }
        }

        findViewById<Button>(R.id.analyzeBtn).setOnClickListener {
            runAnalyze(urlInput.text.toString())
        }

        urlInput.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO) {
                runAnalyze(urlInput.text.toString())
                true
            } else {
                false
            }
        }

        findViewById<Button>(R.id.destDownloadsBtn).setOnClickListener {
            saveDestination(Environment.DIRECTORY_DOWNLOADS, "StreamVault")
        }

        findViewById<Button>(R.id.destMoviesBtn).setOnClickListener {
            saveDestination(Environment.DIRECTORY_MOVIES, "StreamVault")
        }

        findViewById<Button>(R.id.destCustomBtn).setOnClickListener {
            promptCustomSubfolder()
        }

        handleShareIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val shared = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim() ?: return
            val urlMatch = Regex("""https?://\S+""").find(shared)?.value ?: shared
            urlInput.setText(urlMatch)
            runAnalyze(urlMatch)
        }
    }

    private fun getDestBase(): String =
        prefs.getString("dest_base", Environment.DIRECTORY_DOWNLOADS) ?: Environment.DIRECTORY_DOWNLOADS

    private fun getDestSub(): String =
        prefs.getString("dest_sub", "StreamVault") ?: "StreamVault"

    private fun saveDestination(base: String, sub: String) {
        val cleanSub = sub.replace(Regex("""[<>:"/\\|?*]+"""), " ").trim().ifBlank { "StreamVault" }
        prefs.edit().putString("dest_base", base).putString("dest_sub", cleanSub).apply()
        updateDestLabel()
        Toast.makeText(this, "Dossier enregistré : $base/$cleanSub", Toast.LENGTH_SHORT).show()
    }

    private fun updateDestLabel() {
        destSummary.text = "Actuel : ${getDestBase()}/${getDestSub()}"
    }

    private fun promptCustomSubfolder() {
        val input = EditText(this).apply {
            setText(getDestSub())
            hint = "Nom du sous-dossier"
        }
        AlertDialog.Builder(this)
            .setTitle("Sous-dossier personnalisé")
            .setMessage("Créé dans ${getDestBase()}/")
            .setView(input)
            .setPositiveButton("Enregistrer") { _, _ ->
                saveDestination(getDestBase(), input.text.toString())
            }
            .setNegativeButton("Annuler", null)
            .show()
    }

    private fun runAnalyze(rawUrl: String) {
        val url = rawUrl.trim()
        if (url.isEmpty()) {
            showStatus("Veuillez coller une URL commençant par http:// ou https://.", isError = true)
            return
        }

        loadingBar.visibility = View.VISIBLE
        statusBox.visibility = View.GONE
        resultsContainer.removeAllViews()

        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { MediaExtractor.analyze(url) }
                loadingBar.visibility = View.GONE
                currentTitle = result.title
                renderResult(result)
            } catch (e: Exception) {
                loadingBar.visibility = View.GONE
                showStatus(e.message ?: "Impossible d’analyser cette page.", isError = true)
            }
        }
    }

    private fun showStatus(msg: String, isError: Boolean) {
        statusBox.visibility = View.VISIBLE
        statusBox.text = msg
        statusBox.setTextColor(
            ContextCompat.getColor(this, if (isError) R.color.sv_berry else R.color.sv_espresso)
        )
    }

    private fun renderResult(result: ExtractionResult) {
        if (result.warnings.isNotEmpty()) {
            showStatus(result.warnings.joinToString("\n\n"), isError = true)
        }

        val titleView = TextView(this).apply {
            text = result.title
            textSize = 18f
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
            setPadding(4, 0, 4, 10)
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        }
        resultsContainer.addView(titleView)

        for (track in result.tracks) {
            resultsContainer.addView(createTrackCard(track))
        }
    }

    private fun createTrackCard(track: MediaTrack): View {
        val pad = (14 * resources.displayMetrics.density).toInt()
        val marginBottom = (10 * resources.displayMetrics.density).toInt()

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
            setPadding(pad, pad, pad, pad)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                bottomMargin = marginBottom
            }
        }

        val label = TextView(this).apply {
            text = if (track.drmProtected) "${track.qualityLabel} · DRM" else track.qualityLabel
            textSize = 16f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(
                ContextCompat.getColor(
                    this@MainActivity,
                    if (track.drmProtected) R.color.sv_berry else R.color.sv_espresso
                )
            )
        }

        val meta = TextView(this).apply {
            text = "${track.ext.uppercase()} · ${track.source}"
            textSize = 12f
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_cocoa))
            setPadding(0, 4, 0, 12)
        }

        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        if (!track.drmProtected && track.protocol == "direct") {
            val dlBtn = Button(this).apply {
                text = "Télécharger"
                isAllCaps = false
                textSize = 13f
                setTypeface(typeface, android.graphics.Typeface.BOLD)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_btn_mango)
                layoutParams = LinearLayout.LayoutParams(0, (42 * resources.displayMetrics.density).toInt(), 1f).apply {
                    marginEnd = (8 * resources.displayMetrics.density).toInt()
                }
                setOnClickListener { enqueueDownload(track) }
            }
            actions.addView(dlBtn)
        }

        val copyBtn = Button(this).apply {
            text = "Copier le lien"
            isAllCaps = false
            textSize = 13f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
            background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_input)
            layoutParams = LinearLayout.LayoutParams(
                if (!track.drmProtected && track.protocol == "direct") LinearLayout.LayoutParams.WRAP_CONTENT else 0,
                (42 * resources.displayMetrics.density).toInt(),
                if (!track.drmProtected && track.protocol == "direct") 0f else 1f
            )
            setPadding((14 * resources.displayMetrics.density).toInt(), 0, (14 * resources.displayMetrics.density).toInt(), 0)
            setOnClickListener {
                val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cb.setPrimaryClip(ClipData.newPlainText("StreamVault", track.url))
                Toast.makeText(this@MainActivity, "Lien copié !", Toast.LENGTH_SHORT).show()
            }
        }
        actions.addView(copyBtn)

        card.addView(label)
        card.addView(meta)
        card.addView(actions)
        return card
    }

    private fun enqueueDownload(track: MediaTrack) {
        try {
            val safeName = currentTitle
                .replace(Regex("""[<>:"/\\|?*\x00-\x1f]+"""), " ")
                .trim()
                .take(70)
                .ifBlank { "video" }
            val fileName = if (safeName.endsWith(".${track.ext}", true)) safeName else "$safeName.${track.ext}"
            val subPath = "${getDestSub()}/$fileName"

            val request = DownloadManager.Request(Uri.parse(track.url))
                .setTitle(fileName)
                .setDescription("Téléchargement StreamVault → ${getDestBase()}/${getDestSub()}")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(getDestBase(), subPath)
                .setAllowedOverMetered(true)
                .setAllowedOverRoaming(true)

            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(request)
            Toast.makeText(this, "Téléchargement lancé dans ${getDestBase()}/${getDestSub()}", Toast.LENGTH_LONG).show()
        } catch (e: Exception) {
            Toast.makeText(this, "Erreur : ${e.message}", Toast.LENGTH_LONG).show()
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
