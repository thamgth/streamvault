package app.streamvault.mobile

import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.MediaController
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import android.widget.VideoView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {

    private val scope = CoroutineScope(Dispatchers.Main + SupervisorJob())
    private val prefs by lazy { getSharedPreferences("streamvault_v2", Context.MODE_PRIVATE) }

    private val jobs = mutableListOf<DownloadJob>()
    private val cancelledJobIds = ConcurrentHashMap.newKeySet<String>()

    private var analyzeMode = "auto"
    private var currentResult: ExtractionResult? = null
    private var currentFilter = "ALL"

    // Views
    private lateinit var engineStatusBadge: TextView
    private lateinit var tabExtractor: View
    private lateinit var tabDownloads: View
    private lateinit var tabHistory: View
    private lateinit var tabEngines: View
    private lateinit var navExtractor: Button
    private lateinit var navDownloads: Button
    private lateinit var navHistory: Button
    private lateinit var navEngines: Button

    private lateinit var urlInput: EditText
    private lateinit var modeAutoBtn: Button
    private lateinit var modeDirectBtn: Button
    private lateinit var modeYtdlpBtn: Button
    private lateinit var loadingCard: View
    private lateinit var loadingLabel: TextView
    private lateinit var errorBox: TextView
    private lateinit var summaryCard: View
    private lateinit var summaryMeta: TextView
    private lateinit var summaryTitle: TextView
    private lateinit var summarySub: TextView
    private lateinit var quickBestBtn: Button
    private lateinit var filterScroll: HorizontalScrollView
    private lateinit var filterRow: LinearLayout
    private lateinit var tracksContainer: LinearLayout

    private lateinit var destSummary: TextView
    private lateinit var askEachTimeCheck: CheckBox
    private lateinit var downloadsEmpty: View
    private lateinit var downloadsList: LinearLayout
    private lateinit var historyList: LinearLayout
    private lateinit var enginesDetailText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        bindViews()
        jobs.addAll(DownloadJob.deserializeList(prefs.getString("jobs_json", null)))
        askEachTimeCheck.isChecked = prefs.getBoolean("ask_each_time", false)
        updateDestLabel()
        renderDownloads()
        renderHistory()
        wireEvents()
        watchEngineInit()
        handleShareIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShareIntent(intent)
    }

    private fun bindViews() {
        engineStatusBadge = findViewById(R.id.engineStatusBadge)
        tabExtractor = findViewById(R.id.tabExtractor)
        tabDownloads = findViewById(R.id.tabDownloads)
        tabHistory = findViewById(R.id.tabHistory)
        tabEngines = findViewById(R.id.tabEngines)
        navExtractor = findViewById(R.id.navExtractor)
        navDownloads = findViewById(R.id.navDownloads)
        navHistory = findViewById(R.id.navHistory)
        navEngines = findViewById(R.id.navEngines)

        urlInput = findViewById(R.id.urlInput)
        modeAutoBtn = findViewById(R.id.modeAutoBtn)
        modeDirectBtn = findViewById(R.id.modeDirectBtn)
        modeYtdlpBtn = findViewById(R.id.modeYtdlpBtn)
        loadingCard = findViewById(R.id.loadingCard)
        loadingLabel = findViewById(R.id.loadingLabel)
        errorBox = findViewById(R.id.errorBox)
        summaryCard = findViewById(R.id.summaryCard)
        summaryMeta = findViewById(R.id.summaryMeta)
        summaryTitle = findViewById(R.id.summaryTitle)
        summarySub = findViewById(R.id.summarySub)
        quickBestBtn = findViewById(R.id.quickBestBtn)
        filterScroll = findViewById(R.id.filterScroll)
        filterRow = findViewById(R.id.filterRow)
        tracksContainer = findViewById(R.id.tracksContainer)

        destSummary = findViewById(R.id.destSummary)
        askEachTimeCheck = findViewById(R.id.askEachTimeCheck)
        downloadsEmpty = findViewById(R.id.downloadsEmpty)
        downloadsList = findViewById(R.id.downloadsList)
        historyList = findViewById(R.id.historyList)
        enginesDetailText = findViewById(R.id.enginesDetailText)
    }

    private fun watchEngineInit() {
        scope.launch {
            StreamVaultApp.initResult.await()
            refreshEnginesStatus()
        }
    }

    private fun refreshEnginesStatus() {
        val ytOk = StreamVaultApp.ytdlpReady
        val ffOk = StreamVaultApp.ffmpegReady
        engineStatusBadge.text = if (ytOk && ffOk) "yt-dlp ✓" else if (ytOk) "yt-dlp ok" else "HTML5 seul"
        engineStatusBadge.background = ContextCompat.getDrawable(
            this,
            if (ytOk) R.drawable.bg_pill_ok else R.drawable.bg_pill
        )
        engineStatusBadge.setTextColor(
            ContextCompat.getColor(this, if (ytOk) R.color.sv_matcha else R.color.sv_espresso)
        )

        val errInfo = StreamVaultApp.initError?.let { "\nDétail : $it" } ?: ""
        enginesDetailText.text = buildString {
            append("• Extracteur HTML5 / HLS / DASH : ✓ Prêt\n")
            append("• yt-dlp intégré (1 000+ sites) : ")
            append(if (ytOk) "✓ Prêt" else "✗ Non initialisé$errInfo")
            append("\n• ffmpeg intégré (fusion MP4 & MP3) : ")
            append(if (ffOk) "✓ Prêt" else "✗ Non disponible")
        }
    }

    private fun wireEvents() {
        navExtractor.setOnClickListener { switchTab("extractor") }
        navDownloads.setOnClickListener { switchTab("downloads") }
        navHistory.setOnClickListener {
            renderHistory()
            switchTab("history")
        }
        navEngines.setOnClickListener {
            refreshEnginesStatus()
            switchTab("engines")
        }

        findViewById<Button>(R.id.pasteBtn).setOnClickListener {
            val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val text = cb.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()?.trim()
            if (!text.isNullOrEmpty()) urlInput.setText(text)
            else Toast.makeText(this, "Presse-papiers vide.", Toast.LENGTH_SHORT).show()
        }

        findViewById<Button>(R.id.analyzeBtn).setOnClickListener { runAnalyze(urlInput.text.toString()) }
        urlInput.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO) {
                runAnalyze(urlInput.text.toString())
                true
            } else false
        }

        modeAutoBtn.setOnClickListener { setMode("auto") }
        modeDirectBtn.setOnClickListener { setMode("direct") }
        modeYtdlpBtn.setOnClickListener { setMode("ytdlp") }

        findViewById<Button>(R.id.destDownloadsBtn).setOnClickListener { saveDestination(Environment.DIRECTORY_DOWNLOADS, "StreamVault") }
        findViewById<Button>(R.id.destMoviesBtn).setOnClickListener { saveDestination(Environment.DIRECTORY_MOVIES, "StreamVault") }
        findViewById<Button>(R.id.destMusicBtn).setOnClickListener { saveDestination(Environment.DIRECTORY_MUSIC, "StreamVault") }
        findViewById<Button>(R.id.destCustomBtn).setOnClickListener { promptCustomSubfolder() }

        askEachTimeCheck.setOnCheckedChangeListener { _, checked ->
            prefs.edit().putBoolean("ask_each_time", checked).apply()
        }

        findViewById<Button>(R.id.clearHistoryBtn).setOnClickListener {
            prefs.edit().remove("history_json").apply()
            renderHistory()
            Toast.makeText(this, "Historique effacé.", Toast.LENGTH_SHORT).show()
        }

        findViewById<Button>(R.id.updateYtdlpBtn).setOnClickListener { updateYtdlpEngine() }
    }

    private fun setMode(mode: String) {
        analyzeMode = mode
        val map = mapOf("auto" to modeAutoBtn, "direct" to modeDirectBtn, "ytdlp" to modeYtdlpBtn)
        map.forEach { (key, btn) ->
            val active = key == mode
            btn.background = ContextCompat.getDrawable(this, if (active) R.drawable.bg_pill else R.drawable.bg_input)
            btn.setTextColor(ContextCompat.getColor(this, if (active) R.color.sv_espresso else R.color.sv_cocoa))
        }
    }

    private fun switchTab(tab: String) {
        tabExtractor.visibility = if (tab == "extractor") View.VISIBLE else View.GONE
        tabDownloads.visibility = if (tab == "downloads") View.VISIBLE else View.GONE
        tabHistory.visibility = if (tab == "history") View.VISIBLE else View.GONE
        tabEngines.visibility = if (tab == "engines") View.VISIBLE else View.GONE

        val buttons = mapOf("extractor" to navExtractor, "downloads" to navDownloads, "history" to navHistory, "engines" to navEngines)
        buttons.forEach { (key, btn) ->
            if (key == tab) {
                btn.background = ContextCompat.getDrawable(this, R.drawable.bg_btn_mango)
                btn.setTextColor(ContextCompat.getColor(this, R.color.sv_espresso))
            } else {
                btn.setBackgroundColor(android.graphics.Color.TRANSPARENT)
                btn.setTextColor(ContextCompat.getColor(this, R.color.sv_cocoa))
            }
        }
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val shared = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim() ?: return
            val urlMatch = Regex("""https?://\S+""").find(shared)?.value ?: shared
            urlInput.setText(urlMatch)
            switchTab("extractor")
            runAnalyze(urlMatch)
        }
    }

    private fun getDestBase(): String =
        prefs.getString("dest_base", Environment.DIRECTORY_DOWNLOADS) ?: Environment.DIRECTORY_DOWNLOADS

    private fun getDestSub(): String =
        prefs.getString("dest_sub", "StreamVault") ?: "StreamVault"

    private fun saveDestination(base: String, sub: String) {
        val clean = sub.replace(Regex("""[<>:"/\\|?*]+"""), " ").trim().ifBlank { "StreamVault" }
        prefs.edit().putString("dest_base", base).putString("dest_sub", clean).apply()
        updateDestLabel()
        Toast.makeText(this, "Dossier : $base/$clean", Toast.LENGTH_SHORT).show()
    }

    private fun updateDestLabel() {
        destSummary.text = "Actuel : ${getDestBase()}/${getDestSub()}"
    }

    private fun promptCustomSubfolder() {
        val input = EditText(this).apply {
            setText(getDestSub())
            hint = "Sous-dossier"
        }
        AlertDialog.Builder(this)
            .setTitle("Dossier personnalisé")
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
            showError("Veuillez coller une URL commençant par http:// ou https://.")
            return
        }

        loadingCard.visibility = View.VISIBLE
        loadingLabel.text = if (!StreamVaultApp.ytdlpReady && analyzeMode != "direct") {
            "Initialisation de yt-dlp et analyse des pistes…"
        } else {
            "Analyse des pistes vidéo et audio en cours…"
        }
        errorBox.visibility = View.GONE
        summaryCard.visibility = View.GONE
        filterScroll.visibility = View.GONE
        tracksContainer.removeAllViews()

        scope.launch {
            try {
                val res = withContext(Dispatchers.IO) { MediaExtractor.analyze(url, analyzeMode) }
                loadingCard.visibility = View.GONE
                currentResult = res
                currentFilter = "ALL"
                saveHistoryEntry(res)
                renderExtractionResult(res)
            } catch (e: Exception) {
                loadingCard.visibility = View.GONE
                showError(e.message ?: "Impossible d’analyser ce lien.")
            }
        }
    }

    private fun showError(msg: String) {
        errorBox.visibility = View.VISIBLE
        errorBox.text = msg
    }

    private fun renderExtractionResult(res: ExtractionResult) {
        if (res.warnings.isNotEmpty()) {
            showError(res.warnings.joinToString("\n\n"))
        }

        summaryCard.visibility = View.VISIBLE
        val metaParts = mutableListOf(res.method, "${res.tracks.size} piste(s)")
        res.durationFormatted?.let { metaParts.add(it) }
        summaryMeta.text = metaParts.joinToString(" · ")
        summaryTitle.text = res.title
        summarySub.text = listOfNotNull(res.uploader.takeIf { it.isNotBlank() }, res.domain.takeIf { it.isNotBlank() }).joinToString(" · ")

        val best = res.tracks.firstOrNull { !it.drmProtected }
        if (best != null) {
            quickBestBtn.visibility = View.VISIBLE
            quickBestBtn.setOnClickListener { promptOrStartDownload(best) }
        } else {
            quickBestBtn.visibility = View.GONE
        }

        renderFilterChips()
        renderTracks()
    }

    private fun renderFilterChips() {
        filterScroll.visibility = View.VISIBLE
        filterRow.removeAllViews()
        val chips = listOf(
            "ALL" to "Toutes",
            "MUXED" to "Vidéo + Audio",
            "AUDIO" to "Audio",
            "VIDEO" to "Vidéo brute",
            "STREAM" to "Flux",
            "SUBTITLE" to "Sous-titres"
        )
        for ((key, label) in chips) {
            val active = key == currentFilter
            val btn = Button(this).apply {
                text = label
                isAllCaps = false
                textSize = 12f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ContextCompat.getColor(this@MainActivity, if (active) R.color.sv_espresso else R.color.sv_cocoa))
                background = ContextCompat.getDrawable(this@MainActivity, if (active) R.drawable.bg_btn_mango else R.drawable.bg_input)
                minWidth = 0
                minimumWidth = 0
                val padH = dp(12)
                setPadding(padH, 0, padH, 0)
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(36)).apply {
                    marginEnd = dp(6)
                }
                setOnClickListener {
                    currentFilter = key
                    renderFilterChips()
                    renderTracks()
                }
            }
            filterRow.addView(btn)
        }
    }

    private fun renderTracks() {
        tracksContainer.removeAllViews()
        val res = currentResult ?: return
        val filtered = if (currentFilter == "ALL") res.tracks else res.tracks.filter { it.category.name == currentFilter }

        if (filtered.isEmpty()) {
            val empty = TextView(this).apply {
                text = "Aucune piste dans cette catégorie."
                textSize = 13f
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_cocoa))
                gravity = Gravity.CENTER
                setPadding(dp(16), dp(22), dp(16), dp(22))
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
            }
            tracksContainer.addView(empty)
            return
        }

        for (track in filtered) {
            tracksContainer.addView(buildTrackCard(track))
        }
    }

    private fun buildTrackCard(track: MediaTrack): View {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(
                this@MainActivity,
                if (track.isRecommended) R.drawable.bg_card_recommended else R.drawable.bg_card
            )
            val p = dp(14)
            setPadding(p, p, p, p)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(10) }
        }

        val title = TextView(this).apply {
            val star = if (track.isRecommended) "★ " else ""
            val drm = if (track.drmProtected) " · DRM" else ""
            text = "$star${track.qualityLabel}$drm"
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ContextCompat.getColor(this@MainActivity, if (track.drmProtected) R.color.sv_berry else R.color.sv_espresso))
        }

        val metaParts = mutableListOf(track.ext.uppercase(Locale.ROOT), track.category.label)
        if (!track.codecLabel.isNullOrBlank()) metaParts.add(track.codecLabel)
        if (track.filesizeBytes > 0L) metaParts.add(MediaExtractor.formatBytes(track.filesizeBytes))
        if (track.bitrateKbps > 0) metaParts.add("${track.bitrateKbps} kbps")
        metaParts.add(track.source)

        val meta = TextView(this).apply {
            text = metaParts.joinToString(" · ")
            textSize = 12f
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_cocoa))
            setPadding(0, dp(3), 0, dp(10))
        }

        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        if (!track.drmProtected) {
            val dlLabel = if (track.canMergeAudio) "Télécharger (+ audio)" else "Télécharger"
            val dlBtn = Button(this).apply {
                text = dlLabel
                isAllCaps = false
                textSize = 13f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_btn_mango)
                layoutParams = LinearLayout.LayoutParams(0, dp(42), 1f).apply { marginEnd = dp(6) }
                setOnClickListener { promptOrStartDownload(track) }
            }
            actions.addView(dlBtn)

            if (track.protocol == "direct" && !track.useYtdlp) {
                val previewBtn = Button(this).apply {
                    text = "Lire"
                    isAllCaps = false
                    textSize = 12f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
                    background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_input)
                    setPadding(dp(12), 0, dp(12), 0)
                    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(42)).apply {
                        marginEnd = dp(6)
                    }
                    setOnClickListener { openVideoPlayer(Uri.parse(track.url), currentResult?.title ?: "Aperçu") }
                }
                actions.addView(previewBtn)
            }
        }

        val copyBtn = Button(this).apply {
            text = "Lien"
            isAllCaps = false
            textSize = 12f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
            background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_input)
            setPadding(dp(12), 0, dp(12), 0)
            layoutParams = LinearLayout.LayoutParams(
                if (track.drmProtected) 0 else LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(42),
                if (track.drmProtected) 1f else 0f
            )
            setOnClickListener {
                val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cb.setPrimaryClip(ClipData.newPlainText("StreamVault", track.url))
                Toast.makeText(this@MainActivity, "Lien copié !", Toast.LENGTH_SHORT).show()
            }
        }
        actions.addView(copyBtn)

        card.addView(title)
        card.addView(meta)
        card.addView(actions)
        return card
    }

    private fun promptOrStartDownload(track: MediaTrack) {
        val baseTitle = sanitizeName(currentResult?.title ?: "video")
        val suffix = if (track.height > 0) " - ${track.height}p" else ""
        val defaultFilename = "$baseTitle$suffix.${track.ext}"

        if (!askEachTimeCheck.isChecked) {
            startDownload(track, defaultFilename, getDestBase(), getDestSub())
            return
        }

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val p = dp(18)
            setPadding(p, dp(8), p, dp(8))
        }
        val nameInput = EditText(this).apply {
            setText(defaultFilename)
            hint = "Nom du fichier"
        }
        val subInput = EditText(this).apply {
            setText(getDestSub())
            hint = "Sous-dossier dans ${getDestBase()}/"
        }
        layout.addView(TextView(this).apply { text = "Nom du fichier :" })
        layout.addView(nameInput)
        layout.addView(TextView(this).apply { text = "Sous-dossier (${getDestBase()}/) :"; setPadding(0, dp(10), 0, 0) })
        layout.addView(subInput)

        AlertDialog.Builder(this)
            .setTitle("Enregistrer sous…")
            .setView(layout)
            .setPositiveButton("Télécharger ici") { _, _ ->
                val chosenSub = subInput.text.toString().trim().ifBlank { getDestSub() }
                saveDestination(getDestBase(), chosenSub)
                val chosenName = sanitizeName(nameInput.text.toString().ifBlank { defaultFilename })
                startDownload(track, chosenName, getDestBase(), chosenSub)
            }
            .setNegativeButton("Annuler", null)
            .show()
    }

    private fun startDownload(track: MediaTrack, filename: String, destBase: String, destSub: String) {
        val jobId = UUID.randomUUID().toString()
        val mime = when {
            track.audioOnly || track.ext == "mp3" -> "audio/mpeg"
            track.ext == "m4a" -> "audio/mp4"
            track.ext == "webm" -> "video/webm"
            track.ext == "vtt" -> "text/vtt"
            else -> "video/mp4"
        }

        val job = DownloadJob(
            id = jobId,
            title = filename,
            filename = filename,
            folderLabel = "$destBase/$destSub",
            status = "downloading",
            progress = 0,
            statusLine = "Préparation du téléchargement…",
            mimeType = mime
        )
        jobs.add(0, job)
        persistJobs()
        switchTab("downloads")
        renderDownloads()

        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    if (track.useYtdlp && StreamVaultApp.ytdlpReady) {
                        runYtdlpDownload(job, track, destBase, destSub)
                    } else {
                        runDirectDownload(job, track, destBase, destSub)
                    }
                }
                if (!cancelledJobIds.contains(job.id) && job.status != "cancelled") {
                    job.status = "completed"
                    job.progress = 100
                    job.statusLine = "Enregistré dans ${job.folderLabel}"
                    persistJobs()
                    renderDownloads()
                    Toast.makeText(this@MainActivity, "Terminé : ${job.filename}", Toast.LENGTH_LONG).show()
                }
            } catch (e: Exception) {
                if (cancelledJobIds.remove(job.id) || job.status == "cancelled") {
                    job.status = "cancelled"
                    job.statusLine = "Annulé"
                } else {
                    job.status = "error"
                    job.error = e.message ?: "Erreur pendant le téléchargement."
                    job.statusLine = ""
                }
                persistJobs()
                renderDownloads()
            }
        }
    }

    private fun runYtdlpDownload(job: DownloadJob, track: MediaTrack, destBase: String, destSub: String) {
        val tempDir = File(cacheDir, "streamvault/${job.id.take(8)}").apply { mkdirs() }
        val template = File(tempDir, "%(title).75s.%(ext)s").absolutePath

        val req = YoutubeDLRequest(track.pageUrl.ifBlank { track.url }).apply {
            addOption("--no-playlist")
            addOption("--no-mtime")
            addOption("--newline")
            addOption("-o", template)
            if (track.audioOnly) {
                if (StreamVaultApp.ffmpegReady) {
                    addOption("-f", "bestaudio/best")
                    addOption("-x")
                    addOption("--audio-format", "mp3")
                } else {
                    addOption("-f", "bestaudio[ext=m4a]/bestaudio/best")
                }
            } else {
                val fmt = when {
                    track.isPreset && !track.formatId.isNullOrBlank() -> track.formatId
                    track.canMergeAudio && !track.formatId.isNullOrBlank() -> "${track.formatId}+bestaudio[ext=m4a]/${track.formatId}+bestaudio/best"
                    !track.formatId.isNullOrBlank() -> track.formatId
                    else -> "bestvideo+bestaudio/best"
                }
                addOption("-f", fmt)
                if (StreamVaultApp.ffmpegReady && track.ext == "mp4") {
                    addOption("--merge-output-format", "mp4")
                }
            }
        }

        YoutubeDL.getInstance().execute(req, job.id) { progress, eta, line ->
            if (cancelledJobIds.contains(job.id)) return@execute
            val isMerging = line.contains("[Merger]", true) || line.contains("[ExtractAudio]", true)
            scope.launch(Dispatchers.Main) {
                if (job.status == "cancelled") return@launch
                if (isMerging) job.status = "merging"
                if (progress >= 0f) job.progress = progress.toInt().coerceIn(0, 100)
                job.etaSeconds = eta
                job.statusLine = if (isMerging) "Fusion audio + vidéo…" else line.take(70)
                renderDownloads()
            }
        }

        if (cancelledJobIds.contains(job.id)) {
            tempDir.deleteRecursively()
            return
        }

        val produced = tempDir.listFiles()
            ?.filter { it.isFile && !it.name.endsWith(".part") && !it.name.endsWith(".ytdl") }
            ?.maxByOrNull { it.length() }
            ?: throw IllegalStateException("Aucun fichier final généré par yt-dlp.")

        val finalExt = produced.extension.ifBlank { track.ext }
        val finalName = sanitizeName(job.filename.substringBeforeLast('.') + ".$finalExt")
        job.filename = finalName
        job.filesizeBytes = produced.length()
        saveFileToPublicFolder(job, produced, destBase, destSub)
        tempDir.deleteRecursively()
    }

    private fun runDirectDownload(job: DownloadJob, track: MediaTrack, destBase: String, destSub: String) {
        val tempDir = File(cacheDir, "streamvault/${job.id.take(8)}").apply { mkdirs() }
        val outFile = File(tempDir, sanitizeName(job.filename))

        val conn = (URL(track.url).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 15000
            readTimeout = 30000
            setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36")
            if (track.pageUrl.startsWith("http")) setRequestProperty("Referer", track.pageUrl)
        }

        try {
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("HTTP ${conn.responseCode} lors du téléchargement.")
            }
            val total = conn.contentLengthLong
            var done = 0L
            var lastUi = 0L
            conn.inputStream.use { input ->
                FileOutputStream(outFile).use { output ->
                    val buf = ByteArray(16384)
                    while (true) {
                        if (cancelledJobIds.contains(job.id)) return
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        done += n
                        val now = System.currentTimeMillis()
                        if (now - lastUi > 220L) {
                            lastUi = now
                            val pct = if (total > 0) ((done * 100) / total).toInt().coerceIn(0, 99) else 0
                            scope.launch(Dispatchers.Main) {
                                if (job.status == "cancelled") return@launch
                                job.progress = pct
                                job.filesizeBytes = done
                                job.statusLine = if (total > 0) "${MediaExtractor.formatBytes(done)} / ${MediaExtractor.formatBytes(total)}" else MediaExtractor.formatBytes(done)
                                renderDownloads()
                            }
                        }
                    }
                }
            }
            job.filesizeBytes = outFile.length()
            saveFileToPublicFolder(job, outFile, destBase, destSub)
        } finally {
            conn.disconnect()
            tempDir.deleteRecursively()
        }
    }

    private fun saveFileToPublicFolder(job: DownloadJob, sourceFile: File, destBase: String, destSub: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val collection = when (destBase) {
                Environment.DIRECTORY_MOVIES -> MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                Environment.DIRECTORY_MUSIC -> MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                else -> MediaStore.Downloads.EXTERNAL_CONTENT_URI
            }
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, job.filename)
                put(MediaStore.MediaColumns.MIME_TYPE, job.mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, "$destBase/$destSub")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(collection, values)
                ?: throw IllegalStateException("Impossible de créer le fichier dans $destBase/$destSub.")

            contentResolver.openOutputStream(uri)?.use { out ->
                FileInputStream(sourceFile).use { input -> input.copyTo(out) }
            } ?: throw IllegalStateException("Impossible d’écrire dans $destBase/$destSub.")

            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            contentResolver.update(uri, values, null, null)
            job.savedUriString = uri.toString()
        } else {
            val pubDir = File(Environment.getExternalStoragePublicDirectory(destBase), destSub).apply { mkdirs() }
            val destFile = File(pubDir, job.filename)
            sourceFile.copyTo(destFile, overwrite = true)
            MediaScannerConnection.scanFile(this, arrayOf(destFile.absolutePath), arrayOf(job.mimeType), null)
            job.savedFilePath = destFile.absolutePath
            job.savedUriString = FileProvider.getUriForFile(this, "$packageName.fileprovider", destFile).toString()
        }
    }

    private fun cancelDownload(job: DownloadJob) {
        cancelledJobIds.add(job.id)
        job.status = "cancelled"
        job.statusLine = "Annulation…"
        renderDownloads()
        persistJobs()
        scope.launch(Dispatchers.IO) {
            try { YoutubeDL.getInstance().destroyProcessById(job.id) } catch (_: Exception) {}
            File(cacheDir, "streamvault/${job.id.take(8)}").deleteRecursively()
        }
        Toast.makeText(this, "Téléchargement annulé.", Toast.LENGTH_SHORT).show()
    }

    private fun renderDownloads() {
        val activeCount = jobs.count { it.status == "downloading" || it.status == "merging" }
        navDownloads.text = if (activeCount > 0) "Téléch. ($activeCount)" else "Télécharg."

        downloadsEmpty.visibility = if (jobs.isEmpty()) View.VISIBLE else View.GONE
        downloadsList.removeAllViews()

        for (job in jobs) {
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
                val p = dp(14)
                setPadding(p, p, p, p)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(10) }
            }

            val title = TextView(this).apply {
                text = job.filename
                textSize = 14f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
            }

            val badgeTxt = when (job.status) {
                "completed" -> "Terminé"
                "merging" -> "Fusion…"
                "cancelled" -> "Annulé"
                "error" -> "Erreur"
                else -> "Téléchargement…"
            }
            val metaParts = mutableListOf(badgeTxt, "${job.progress}%")
            if (job.filesizeBytes > 0) metaParts.add(MediaExtractor.formatBytes(job.filesizeBytes))
            if (job.etaSeconds > 0 && job.status == "downloading") metaParts.add("ETA ${job.etaSeconds}s")
            metaParts.add(job.folderLabel)

            val meta = TextView(this).apply {
                text = metaParts.joinToString(" · ")
                textSize = 12f
                setTextColor(
                    ContextCompat.getColor(
                        this@MainActivity,
                        when (job.status) {
                            "completed" -> R.color.sv_matcha
                            "error", "cancelled" -> R.color.sv_berry
                            else -> R.color.sv_cocoa
                        }
                    )
                )
                setPadding(0, dp(4), 0, dp(6))
            }

            val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
                max = 100
                progress = job.progress
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(10))
            }

            card.addView(title)
            card.addView(meta)
            card.addView(bar)

            if (job.statusLine.isNotBlank() && job.status != "completed") {
                card.addView(TextView(this).apply {
                    text = job.statusLine
                    textSize = 11f
                    setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_cocoa))
                    setPadding(0, dp(4), 0, 0)
                })
            }
            if (!job.error.isNullOrBlank()) {
                card.addView(TextView(this).apply {
                    text = job.error
                    textSize = 12f
                    setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_berry))
                    setPadding(0, dp(4), 0, 0)
                })
            }

            val actions = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, dp(10), 0, 0)
            }

            if (job.status == "downloading" || job.status == "merging") {
                actions.addView(Button(this).apply {
                    text = "Annuler"
                    isAllCaps = false
                    textSize = 12f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_card))
                    background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_btn_berry)
                    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(38))
                    setPadding(dp(16), 0, dp(16), 0)
                    setOnClickListener { cancelDownload(job) }
                })
            } else {
                if (job.status == "completed" && !job.savedUriString.isNullOrBlank()) {
                    val uri = Uri.parse(job.savedUriString)
                    actions.addView(Button(this).apply {
                        text = "Lire"
                        isAllCaps = false
                        textSize = 12f
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
                        background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_btn_mango)
                        layoutParams = LinearLayout.LayoutParams(0, dp(38), 1f).apply { marginEnd = dp(6) }
                        setOnClickListener { openVideoPlayer(uri, job.filename) }
                    })
                    actions.addView(Button(this).apply {
                        text = "Ouvrir"
                        isAllCaps = false
                        textSize = 12f
                        setTypeface(typeface, Typeface.BOLD)
                        setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
                        background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_input)
                        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(38)).apply { marginEnd = dp(6) }
                        setPadding(dp(12), 0, dp(12), 0)
                        setOnClickListener { openExternally(uri, job.mimeType) }
                    })
                }
                actions.addView(Button(this).apply {
                    text = "Retirer"
                    isAllCaps = false
                    textSize = 12f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_cocoa))
                    background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_input)
                    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(38))
                    setPadding(dp(12), 0, dp(12), 0)
                    setOnClickListener {
                        jobs.removeAll { it.id == job.id }
                        persistJobs()
                        renderDownloads()
                    }
                })
            }

            card.addView(actions)
            downloadsList.addView(card)
        }
    }

    private fun openVideoPlayer(uri: Uri, title: String) {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(android.graphics.Color.BLACK)
        }
        val videoView = VideoView(this).apply {
            setVideoURI(uri)
            val mc = MediaController(this@MainActivity)
            mc.setAnchorView(this)
            setMediaController(mc)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(260))
            setOnPreparedListener { start() }
            setOnErrorListener { _, _, _ ->
                Toast.makeText(this@MainActivity, "Format non lisible en aperçu : essayez « Ouvrir ».", Toast.LENGTH_SHORT).show()
                true
            }
        }
        box.addView(videoView)

        AlertDialog.Builder(this)
            .setTitle(title)
            .setView(box)
            .setPositiveButton("Ouvrir externe") { _, _ -> openExternally(uri, "video/*") }
            .setNegativeButton("Fermer") { d, _ ->
                videoView.stopPlayback()
                d.dismiss()
            }
            .setOnDismissListener { videoView.stopPlayback() }
            .show()
    }

    private fun openExternally(uri: Uri, mimeType: String) {
        try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(intent, "Ouvrir avec…"))
        } catch (_: Exception) {
            Toast.makeText(this, "Aucune application trouvée pour lire ce fichier.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun updateYtdlpEngine() {
        val btn = findViewById<Button>(R.id.updateYtdlpBtn)
        btn.isEnabled = false
        btn.text = "Mise à jour en cours…"
        scope.launch {
            try {
                val status = withContext(Dispatchers.IO) {
                    YoutubeDL.getInstance().updateYoutubeDL(applicationContext, YoutubeDL.UpdateChannel.STABLE)
                }
                Toast.makeText(this@MainActivity, "yt-dlp : ${status?.name ?: "à jour"}", Toast.LENGTH_LONG).show()
            } catch (e: Exception) {
                Toast.makeText(this@MainActivity, "Erreur mise à jour : ${e.message}", Toast.LENGTH_LONG).show()
            } finally {
                btn.isEnabled = true
                btn.text = "Mettre à jour yt-dlp"
                refreshEnginesStatus()
            }
        }
    }

    private fun saveHistoryEntry(res: ExtractionResult) {
        val arr = JSONArray(prefs.getString("history_json", "[]") ?: "[]")
        val next = JSONArray()
        next.put(JSONObject().apply {
            put("url", res.finalUrl)
            put("title", res.title)
            put("method", res.method)
            put("count", res.tracks.size)
        })
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            if (item.optString("url") != res.finalUrl && next.length() < 30) {
                next.put(item)
            }
        }
        prefs.edit().putString("history_json", next.toString()).apply()
    }

    private fun renderHistory() {
        historyList.removeAllViews()
        val arr = try { JSONArray(prefs.getString("history_json", "[]") ?: "[]") } catch (_: Exception) { JSONArray() }
        if (arr.length() == 0) {
            historyList.addView(TextView(this).apply {
                text = "Historique vide."
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_cocoa))
                gravity = Gravity.CENTER
                setPadding(dp(16), dp(28), dp(16), dp(28))
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
            })
            return
        }
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val url = item.optString("url")
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = ContextCompat.getDrawable(this@MainActivity, R.drawable.bg_card)
                val p = dp(14)
                setPadding(p, p, p, p)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(10) }
                setOnClickListener {
                    urlInput.setText(url)
                    switchTab("extractor")
                    runAnalyze(url)
                }
            }
            card.addView(TextView(this).apply {
                text = item.optString("title", url)
                textSize = 14f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_espresso))
            })
            card.addView(TextView(this).apply {
                text = "${item.optString("method")} · ${item.optInt("count")} piste(s)"
                textSize = 12f
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.sv_cocoa))
            })
            historyList.addView(card)
        }
    }

    private fun persistJobs() {
        prefs.edit().putString("jobs_json", DownloadJob.serializeList(jobs)).apply()
    }

    private fun sanitizeName(raw: String): String =
        raw.replace(Regex("""[<>:"/\\|?*\x00-\x1f]+"""), " ").trim().take(80).ifBlank { "video" }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
