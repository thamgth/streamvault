package app.streamvault.mobile

import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.regex.Pattern

enum class TrackCategory(val label: String) {
    MUXED("Vidéo + Audio"),
    AUDIO("Audio"),
    VIDEO("Vidéo brute"),
    STREAM("Flux"),
    SUBTITLE("Sous-titres")
}

data class MediaTrack(
    val id: String,
    val url: String,
    val pageUrl: String,
    val qualityLabel: String,
    val ext: String,
    val category: TrackCategory,
    val protocol: String,
    val source: String,
    val formatId: String? = null,
    val codecLabel: String? = null,
    val width: Int = 0,
    val height: Int = 0,
    val fps: Int = 0,
    val bitrateKbps: Int = 0,
    val filesizeBytes: Long = 0L,
    val drmProtected: Boolean = false,
    val isRecommended: Boolean = false,
    val isPreset: Boolean = false,
    val audioOnly: Boolean = false,
    val useYtdlp: Boolean = false,
    val canMergeAudio: Boolean = false
)

data class ExtractionResult(
    val title: String,
    val finalUrl: String,
    val domain: String,
    val uploader: String,
    val thumbnailUrl: String?,
    val durationFormatted: String?,
    val method: String,
    val tracks: List<MediaTrack>,
    val warnings: List<String>
)

object MediaExtractor {

    private const val USER_AGENT =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private val KNOWN_PLATFORMS = Pattern.compile(
        """(?:youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv|tiktok\.com|twitter\.com|x\.com|reddit\.com|instagram\.com|facebook\.com|fb\.watch|rumble\.com|streamable\.com|loom\.com|bilibili\.com|soundcloud\.com)""",
        Pattern.CASE_INSENSITIVE
    )

    private val MEDIA_URL_REGEX = Pattern.compile(
        """https?://[^\s"'<>\\),;]+?\.(?:mp4|webm|mov|m4v|mkv|mp3|m4a|m3u8|mpd|vtt|srt)(?:\?[^\s"'<>\\),;]*)?""",
        Pattern.CASE_INSENSITIVE
    )

    private val TITLE_REGEX = Pattern.compile("""<title[^>]*>([\s\S]*?)</title>""", Pattern.CASE_INSENSITIVE)
    private val META_TAG_REGEX = Pattern.compile("""<meta\b([^>]*)>""", Pattern.CASE_INSENSITIVE)
    private val VIDEO_TAG_REGEX = Pattern.compile("""<(?:video|source|track)\b([^>]*)>""", Pattern.CASE_INSENSITIVE)
    private val LINK_TAG_REGEX = Pattern.compile("""<a\b([^>]*)>""", Pattern.CASE_INSENSITIVE)
    private val ATTR_REGEX = Pattern.compile("""([a-zA-Z0-9_:@.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))""")
    private val JSON_LD_REGEX = Pattern.compile("""<script\b[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>([\s\S]*?)</script>""", Pattern.CASE_INSENSITIVE)
    private val DRM_MARKER_REGEX = Pattern.compile(
        """edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|9a04f079-9840-4286-ab92-e65be0885f95|com\.apple\.streamingkeydelivery|SAMPLE-AES|widevine|playready|fairplay""",
        Pattern.CASE_INSENSITIVE
    )
    private val ANTI_BOT_REGEX = Pattern.compile(
        """Just a moment\.\.\.|cf-browser-verification|challenge-platform|g-recaptcha|hcaptcha""",
        Pattern.CASE_INSENSITIVE
    )

    suspend fun analyze(rawUrl: String, mode: String = "auto"): ExtractionResult {
        val startUrl = rawUrl.trim()
        require(startUrl.startsWith("http://") || startUrl.startsWith("https://")) {
            "L’URL doit commencer par http:// ou https://"
        }

        val host = try { URL(startUrl).host.lowercase(Locale.ROOT) } catch (_: Exception) { "" }
        val isKnown = KNOWN_PLATFORMS.matcher(host).find()

        // Ensure yt-dlp initialization finished if we might use it
        if (mode != "direct") {
            StreamVaultApp.initResult.await()
        }

        val ytdlpAvailable = StreamVaultApp.ytdlpReady
        val shouldTryYtdlpFirst = ytdlpAvailable && (mode == "ytdlp" || (mode == "auto" && isKnown)) &&
            !startUrl.contains(".m3u8", true) && !startUrl.contains(".mpd", true)

        if (shouldTryYtdlpFirst) {
            try {
                return extractWithYtdlp(startUrl)
            } catch (e: Exception) {
                if (mode == "ytdlp") throw e
                val htmlRes = try { extractDirectOrHtml(startUrl) } catch (_: Exception) { null }
                if (htmlRes != null && htmlRes.tracks.isNotEmpty()) {
                    return htmlRes.copy(warnings = htmlRes.warnings + "${e.message ?: "yt-dlp indisponible"} — Bascule vers HTML5.")
                }
                throw e
            }
        }

        val htmlRes = extractDirectOrHtml(startUrl)
        if (htmlRes.tracks.isEmpty() && mode == "auto" && ytdlpAvailable && htmlRes.warnings.none { it.contains("anti-bot", true) || it.contains("DRM", true) }) {
            return try {
                extractWithYtdlp(startUrl)
            } catch (e: Exception) {
                val msg = e.message ?: ""
                if (msg.contains("Unsupported URL", true)) htmlRes
                else htmlRes.copy(warnings = htmlRes.warnings + msg)
            }
        }

        return htmlRes
    }

    private fun extractWithYtdlp(targetUrl: String): ExtractionResult {
        val request = YoutubeDLRequest(targetUrl).apply {
            addOption("--dump-single-json")
            addOption("--no-playlist")
            addOption("--no-warnings")
            addOption("--skip-download")
            addOption("--socket-timeout", "15")
        }

        val response = try {
            YoutubeDL.getInstance().execute(request)
        } catch (e: Exception) {
            val msg = e.message ?: "Échec de l’analyse yt-dlp."
            if (msg.contains("DRM", true)) throw IllegalStateException("Contenu protégé par DRM : StreamVault ne contourne pas les DRM.")
            if (msg.contains("Sign in", true) || msg.contains("Private video", true)) {
                throw IllegalStateException("Vidéo privée ou nécessitant une connexion.")
            }
            throw IllegalStateException(msg.lines().firstOrNull()?.take(240) ?: "Erreur yt-dlp.")
        }

        val rawJson = response.out.trim()
        if (!rawJson.startsWith("{")) {
            throw IllegalStateException("Réponse yt-dlp invalide.")
        }

        val info = JSONObject(rawJson)
        val title = info.optString("title").ifBlank { info.optString("fulltitle").ifBlank { URL(targetUrl).host } }
        val webpageUrl = info.optString("webpage_url").ifBlank { targetUrl }
        val uploader = info.optString("uploader").ifBlank { info.optString("channel").ifBlank { info.optString("extractor_key") } }
        val extractor = info.optString("extractor_key").ifBlank { "yt-dlp" }
        val thumbnail = info.optString("thumbnail").takeIf { it.startsWith("http") }
        val durationSec = info.optDouble("duration", 0.0)
        val durationFormatted = if (durationSec > 0) formatDuration(durationSec.toLong()) else null
        val hasDrm = info.optBoolean("has_drm", false)

        val warnings = mutableListOf<String>()
        if (hasDrm) {
            warnings.add("Cette vidéo est protégée par un système DRM. StreamVault refuse de contourner les DRM.")
        }

        val formatsArr = info.optJSONArray("formats") ?: JSONArray()
        val tracks = mutableListOf<MediaTrack>()

        data class VideoCand(
            val formatId: String,
            val ext: String,
            val hasAudio: Boolean,
            val height: Int,
            val width: Int,
            val fps: Int,
            val tbr: Int,
            val filesize: Long,
            val vLabel: String,
            val aLabel: String
        )

        data class AudioCand(
            val formatId: String,
            val ext: String,
            val abr: Int,
            val tbr: Int,
            val filesize: Long,
            val aLabel: String
        )

        val videoCands = mutableListOf<VideoCand>()
        val audioCands = mutableListOf<AudioCand>()

        for (i in 0 until formatsArr.length()) {
            val fmt = formatsArr.optJSONObject(i) ?: continue
            val fmtId = fmt.optString("format_id")
            val fmtUrl = fmt.optString("url").ifBlank { webpageUrl }
            val ext = fmt.optString("ext").ifBlank { "mp4" }
            if (fmtId.isBlank() || ext == "mhtml") continue

            val vcodec = fmt.optString("vcodec", "none")
            val acodec = fmt.optString("acodec", "none")
            val hasVideo = vcodec.isNotBlank() && vcodec != "none"
            val hasAudio = acodec.isNotBlank() && acodec != "none"
            if (!hasVideo && !hasAudio) continue

            val category = when {
                hasVideo && hasAudio -> TrackCategory.MUXED
                hasVideo -> TrackCategory.VIDEO
                else -> TrackCategory.AUDIO
            }

            val fmtDrm = fmt.optBoolean("has_drm", false) || hasDrm
            val height = fmt.optInt("height", 0)
            val width = fmt.optInt("width", 0)
            val fps = fmt.optDouble("fps", 0.0).toInt()
            val tbr = fmt.optDouble("tbr", 0.0).toInt()
            val abr = fmt.optDouble("abr", 0.0).toInt()
            val filesize = fmt.optLong("filesize", 0L).let { if (it > 0) it else fmt.optLong("filesize_approx", 0L) }
            val vLabel = shortCodec(vcodec)
            val aLabel = shortCodec(acodec)
            val codecLabel = listOfNotNull(vLabel.takeIf { it.isNotBlank() }, aLabel.takeIf { it.isNotBlank() }).joinToString(" + ").ifBlank { null }

            if (!fmtDrm && hasVideo && height > 0) {
                videoCands.add(VideoCand(fmtId, ext, hasAudio, height, width, fps, tbr, filesize, vLabel, aLabel))
            }
            if (!fmtDrm && hasAudio && !hasVideo) {
                audioCands.add(AudioCand(fmtId, ext, abr, tbr, filesize, aLabel))
            }

            val protoRaw = fmt.optString("protocol", "https").lowercase(Locale.ROOT)
            val protocol = when {
                protoRaw.contains("m3u8") -> "hls"
                protoRaw.contains("dash") -> "dash"
                else -> "direct"
            }

            val label = when {
                category == TrackCategory.AUDIO -> "Audio" + (if (abr > 0) " · $abr kbps" else if (tbr > 0) " · $tbr kbps" else "")
                height > 0 -> formatQualityHeading(height, fps)
                else -> fmt.optString("format_note").ifBlank { ext.uppercase(Locale.ROOT) }
            }

            tracks.add(
                MediaTrack(
                    id = "ytdlp-$fmtId",
                    url = fmtUrl,
                    pageUrl = webpageUrl,
                    qualityLabel = label,
                    ext = ext,
                    category = category,
                    protocol = protocol,
                    source = "yt-dlp ($extractor)",
                    formatId = fmtId,
                    codecLabel = codecLabel,
                    width = width,
                    height = height,
                    fps = fps,
                    bitrateKbps = if (tbr > 0) tbr else abr,
                    filesizeBytes = filesize,
                    drmProtected = fmtDrm,
                    useYtdlp = true,
                    canMergeAudio = category == TrackCategory.VIDEO && !fmtDrm
                )
            )
        }

        val bestAudio = audioCands.sortedWith(
            compareByDescending<AudioCand> { if (it.ext == "m4a") 1 else 0 }
                .thenByDescending { if (it.abr > 0) it.abr else it.tbr }
        ).firstOrNull()

        val hasAnyAudio = audioCands.isNotEmpty() || videoCands.any { it.hasAudio }

        // Build merged "Vidéo + Audio" presets for every resolution!
        val presets = mutableListOf<MediaTrack>()
        if (!hasDrm && videoCands.isNotEmpty() && hasAnyAudio) {
            val byHeight = linkedMapOf<Int, VideoCand>()
            for (c in videoCands) {
                val cur = byHeight[c.height]
                val score = fun(x: VideoCand): Int {
                    val cBonus = when (x.vLabel) {
                        "H.264" -> 4
                        "VP9" -> 2
                        "AV1" -> 1
                        else -> 0
                    }
                    val mp4Bonus = if (x.ext == "mp4") 3 else 0
                    val fpsBonus = if (x.fps > 35) 2 else 0
                    return cBonus * 10000 + mp4Bonus * 1000 + fpsBonus * 100 + x.tbr
                }
                if (cur == null || score(c) > score(cur)) {
                    byHeight[c.height] = c
                }
            }

            val sortedHeights = byHeight.keys.sortedDescending()
            sortedHeights.forEachIndexed { idx, h ->
                val chosen = byHeight[h]!!
                val mergedSize = when {
                    chosen.hasAudio -> chosen.filesize
                    chosen.filesize > 0 && (bestAudio?.filesize ?: 0L) > 0 -> chosen.filesize + bestAudio!!.filesize
                    else -> chosen.filesize
                }
                val formatExpr = if (chosen.hasAudio) {
                    chosen.formatId
                } else {
                    "${chosen.formatId}+bestaudio[ext=m4a]/${chosen.formatId}+bestaudio/best[height<=$h]"
                }
                val audioLabel = if (chosen.hasAudio) chosen.aLabel.ifBlank { "Audio" } else (bestAudio?.aLabel?.ifBlank { "Audio" } ?: "Audio")
                presets.add(
                    MediaTrack(
                        id = "preset-${h}p",
                        url = webpageUrl,
                        pageUrl = webpageUrl,
                        qualityLabel = "${formatQualityHeading(h, chosen.fps)} · Vidéo + Audio",
                        ext = "mp4",
                        category = TrackCategory.MUXED,
                        protocol = "ytdlp",
                        source = "yt-dlp ($extractor)",
                        formatId = formatExpr,
                        codecLabel = "${chosen.vLabel.ifBlank { "Vidéo" }} + $audioLabel · Fusion auto",
                        width = chosen.width,
                        height = h,
                        fps = chosen.fps,
                        bitrateKbps = chosen.tbr + (if (chosen.hasAudio) 0 else (bestAudio?.abr ?: 0)),
                        filesizeBytes = mergedSize,
                        isRecommended = idx == 0,
                        isPreset = true,
                        useYtdlp = true
                    )
                )
            }
        }

        if (!hasDrm && hasAnyAudio) {
            presets.add(
                MediaTrack(
                    id = "preset-audio-mp3",
                    url = webpageUrl,
                    pageUrl = webpageUrl,
                    qualityLabel = "Audio seul · MP3 (haute qualité)",
                    ext = "mp3",
                    category = TrackCategory.AUDIO,
                    protocol = "ytdlp",
                    source = "yt-dlp ($extractor)",
                    formatId = "bestaudio/best",
                    codecLabel = "MP3 (meilleure piste audio)",
                    bitrateKbps = bestAudio?.abr ?: bestAudio?.tbr ?: 0,
                    filesizeBytes = bestAudio?.filesize ?: 0L,
                    isPreset = true,
                    audioOnly = true,
                    useYtdlp = true
                )
            )
        }

        val allTracks = presets + tracks.sortedWith(
            compareByDescending<MediaTrack> { it.category == TrackCategory.MUXED }
                .thenByDescending { it.height }
                .thenByDescending { it.bitrateKbps }
        )

        return ExtractionResult(
            title = title,
            finalUrl = webpageUrl,
            domain = try { URL(webpageUrl).host.removePrefix("www.") } catch (_: Exception) { "" },
            uploader = uploader,
            thumbnailUrl = thumbnail,
            durationFormatted = durationFormatted,
            method = "yt-dlp ($extractor)",
            tracks = allTracks,
            warnings = warnings
        )
    }

    private fun extractDirectOrHtml(startUrl: String): ExtractionResult {
        var currentUrl = startUrl
        var conn: HttpURLConnection? = null
        var statusCode = 0
        for (hop in 0..5) {
            val c = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15000
                readTimeout = 20000
                setRequestProperty("User-Agent", USER_AGENT)
                setRequestProperty("Accept-Language", "fr-FR,fr;q=0.9,en;q=0.8")
            }
            statusCode = c.responseCode
            if (statusCode in 300..399) {
                val loc = c.getHeaderField("Location")
                c.disconnect()
                if (loc.isNullOrBlank()) break
                currentUrl = URL(URL(currentUrl), loc).toString()
                continue
            }
            conn = c
            break
        }

        val activeConn = conn ?: throw IllegalStateException("Trop de redirections ou serveur inaccessible.")
        try {
            if (statusCode == 401 || statusCode == 403) {
                return ExtractionResult(
                    title = URL(currentUrl).host,
                    finalUrl = currentUrl,
                    domain = URL(currentUrl).host,
                    uploader = "",
                    thumbnailUrl = null,
                    durationFormatted = null,
                    method = "HTTP bloqué",
                    tracks = emptyList(),
                    warnings = listOf("Accès refusé (HTTP $statusCode) — page privée ou protégée anti-bot. StreamVault ne contourne pas ces protections.")
                )
            }
            if (statusCode !in 200..299) {
                throw IllegalStateException("Le serveur distant a répondu HTTP $statusCode.")
            }

            val contentType = (activeConn.contentType ?: "").lowercase(Locale.ROOT)
            val contentLength = activeConn.contentLengthLong.coerceAtLeast(0L)
            if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
                val isAudio = contentType.startsWith("audio/")
                val ext = guessExt(currentUrl, contentType)
                val name = URL(currentUrl).path.substringAfterLast('/').ifBlank { "video.$ext" }
                return ExtractionResult(
                    title = name,
                    finalUrl = currentUrl,
                    domain = URL(currentUrl).host.removePrefix("www."),
                    uploader = "",
                    thumbnailUrl = null,
                    durationFormatted = null,
                    method = "Lien direct",
                    tracks = listOf(
                        MediaTrack(
                            id = "direct-1",
                            url = currentUrl,
                            pageUrl = currentUrl,
                            qualityLabel = if (isAudio) "Audio direct (${ext.uppercase()})" else "Vidéo directe (${ext.uppercase()})",
                            ext = ext,
                            category = if (isAudio) TrackCategory.AUDIO else TrackCategory.MUXED,
                            protocol = "direct",
                            source = "Fichier direct",
                            filesizeBytes = contentLength,
                            isRecommended = true
                        )
                    ),
                    warnings = emptyList()
                )
            }

            val text = readTextLimited(activeConn, 3 * 1024 * 1024)

            if (contentType.contains("mpegurl") || currentUrl.contains(".m3u8", true) || text.trimStart().startsWith("#EXTM3U")) {
                return parseHls(text, currentUrl)
            }

            if (contentType.contains("dash+xml") || currentUrl.contains(".mpd", true) || text.contains("<MPD", true)) {
                val drm = DRM_MARKER_REGEX.matcher(text).find() || text.contains("<ContentProtection", true)
                return ExtractionResult(
                    title = URL(currentUrl).path.substringAfterLast('/').ifBlank { "Flux DASH" },
                    finalUrl = currentUrl,
                    domain = URL(currentUrl).host.removePrefix("www."),
                    uploader = "",
                    thumbnailUrl = null,
                    durationFormatted = null,
                    method = "Manifeste DASH",
                    tracks = listOf(
                        MediaTrack(
                            id = "dash-1",
                            url = currentUrl,
                            pageUrl = currentUrl,
                            qualityLabel = if (drm) "Flux DASH (DRM)" else "Flux DASH (.mpd)",
                            ext = "mp4",
                            category = TrackCategory.STREAM,
                            protocol = "dash",
                            source = "Manifeste DASH",
                            drmProtected = drm,
                            useYtdlp = !drm && StreamVaultApp.ytdlpReady
                        )
                    ),
                    warnings = if (drm) listOf("Flux DASH protégé par DRM : StreamVault refuse de le contourner.") else emptyList()
                )
            }

            val warnings = mutableListOf<String>()
            if (text.length < 30000 && ANTI_BOT_REGEX.matcher(text).find()) {
                warnings.add("Protection anti-bot / CAPTCHA détectée. StreamVault ne la contourne pas.")
            }

            val title = TITLE_REGEX.matcher(text).let {
                if (it.find()) it.group(1)?.replace(Regex("\\s+"), " ")?.trim().orEmpty() else ""
            }.ifBlank { URL(currentUrl).host.removePrefix("www.") }

            var thumbnail: String? = null
            val found = linkedMapOf<String, MediaTrack>()
            val manifestsToExpand = mutableListOf<String>()

            fun addCandidate(candidate: String, source: String, explicitMime: String = "") {
                val resolved = resolveUrl(candidate, currentUrl) ?: return
                if (found.containsKey(resolved)) return
                val ext = guessExt(resolved, explicitMime)
                val proto = when {
                    resolved.contains(".m3u8", true) || explicitMime.contains("mpegurl", true) -> "hls"
                    resolved.contains(".mpd", true) || explicitMime.contains("dash+xml", true) -> "dash"
                    else -> "direct"
                }
                if (proto == "hls") manifestsToExpand.add(resolved)
                val cat = when {
                    proto != "direct" -> TrackCategory.STREAM
                    ext in setOf("vtt", "srt") -> TrackCategory.SUBTITLE
                    ext in setOf("mp3", "m4a", "aac", "opus", "ogg", "flac", "wav") -> TrackCategory.AUDIO
                    else -> TrackCategory.MUXED
                }
                found[resolved] = MediaTrack(
                    id = "html-${found.size + 1}",
                    url = resolved,
                    pageUrl = currentUrl,
                    qualityLabel = when (proto) {
                        "hls" -> "Flux HLS (.m3u8)"
                        "dash" -> "Flux DASH (.mpd)"
                        else -> "${cat.label} (${ext.uppercase()})"
                    },
                    ext = if (proto == "hls") "mp4" else ext,
                    category = cat,
                    protocol = proto,
                    source = source,
                    useYtdlp = proto != "direct" && StreamVaultApp.ytdlpReady
                )
            }

            // Attribute-order independent <meta> parsing
            val metaMatcher = META_TAG_REGEX.matcher(text)
            while (metaMatcher.find()) {
                val attrs = parseAttrs(metaMatcher.group(1).orEmpty())
                val prop = (attrs["property"] ?: attrs["name"] ?: "").lowercase(Locale.ROOT)
                val content = attrs["content"] ?: continue
                if (prop in setOf("og:image", "og:image:secure_url", "twitter:image") && thumbnail == null) {
                    thumbnail = resolveUrl(content, currentUrl)
                }
                if (prop in setOf("og:video", "og:video:url", "og:video:secure_url", "twitter:player:stream")) {
                    addCandidate(content, "OpenGraph")
                }
            }

            // Attribute-order independent <video>, <source>, <track>
            val vMatcher = VIDEO_TAG_REGEX.matcher(text)
            while (vMatcher.find()) {
                val attrs = parseAttrs(vMatcher.group(1).orEmpty())
                val src = attrs["src"] ?: attrs["data-src"] ?: attrs["data-video-src"] ?: continue
                addCandidate(src, "HTML5", attrs["type"].orEmpty())
            }

            // <a href="...mp4">
            val aMatcher = LINK_TAG_REGEX.matcher(text)
            while (aMatcher.find()) {
                val attrs = parseAttrs(aMatcher.group(1).orEmpty())
                val href = attrs["href"] ?: continue
                if (Regex("""\.(mp4|webm|mov|mkv|m3u8|mpd|mp3|m4a)(\?|#|$)""", RegexOption.IGNORE_CASE).containsMatchIn(href)) {
                    addCandidate(href, "Lien <a>")
                }
            }

            // JSON-LD VideoObject
            val ldMatcher = JSON_LD_REGEX.matcher(text)
            while (ldMatcher.find()) {
                val rawJson = ldMatcher.group(1)?.trim().orEmpty()
                if (rawJson.isNotEmpty()) {
                    try {
                        collectJsonLdUrls(rawJson) { addCandidate(it, "JSON-LD") }
                    } catch (_: Exception) {}
                }
            }

            // Inline scripts with full escape decoding
            val unescaped = text
                .replace("\\u002F", "/", true)
                .replace("\\u003A", ":", true)
                .replace("\\u003F", "?", true)
                .replace("\\u003D", "=", true)
                .replace("\\u0026", "&", true)
                .replace("\\/", "/")
                .replace("&amp;", "&")
            val uMatcher = MEDIA_URL_REGEX.matcher(unescaped)
            while (uMatcher.find()) {
                uMatcher.group()?.let { addCandidate(it, "Script") }
            }

            // Expand up to 2 HLS manifests to expose exact resolutions (1080p, 720p, ...)
            for (mUrl in manifestsToExpand.take(2)) {
                try {
                    val mConn = (URL(mUrl).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 8000
                        readTimeout = 10000
                        setRequestProperty("User-Agent", USER_AGENT)
                        setRequestProperty("Referer", currentUrl)
                    }
                    if (mConn.responseCode in 200..299) {
                        val mText = readTextLimited(mConn, 512 * 1024)
                        val expanded = parseHls(mText, mUrl)
                        if (expanded.tracks.isNotEmpty()) {
                            found.remove(mUrl)
                            for (t in expanded.tracks) {
                                found[t.url] = t.copy(pageUrl = currentUrl)
                            }
                            warnings.addAll(expanded.warnings)
                        }
                    }
                    mConn.disconnect()
                } catch (_: Exception) {}
            }

            if (found.isEmpty()) {
                warnings.add("Aucune piste vidéo trouvée sur cette page. Vérifiez le lien ou essayez de partager la page directe.")
            }

            return ExtractionResult(
                title = title,
                finalUrl = currentUrl,
                domain = URL(currentUrl).host.removePrefix("www."),
                uploader = "",
                thumbnailUrl = thumbnail,
                durationFormatted = null,
                method = "HTML5 / Flux",
                tracks = found.values.toList(),
                warnings = warnings.distinct()
            )
        } finally {
            activeConn.disconnect()
        }
    }

    private fun parseHls(text: String, manifestUrl: String): ExtractionResult {
        val drm = DRM_MARKER_REGEX.matcher(text).find() ||
            (text.contains("#EXT-X-KEY:", true) && !text.contains("METHOD=NONE", true))
        val warnings = mutableListOf<String>()
        if (drm) {
            warnings.add("Flux HLS chiffré ou protégé par DRM : StreamVault ne contourne pas le chiffrement ni les DRM.")
        }

        val tracks = mutableListOf<MediaTrack>()
        val lines = text.lines().map { it.trim() }
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.startsWith("#EXT-X-STREAM-INF:")) {
                val resMatch = Regex("""RESOLUTION=(\d+)x(\d+)""", RegexOption.IGNORE_CASE).find(line)
                val width = resMatch?.groupValues?.get(1)?.toIntOrNull() ?: 0
                val height = resMatch?.groupValues?.get(2)?.toIntOrNull() ?: 0
                val bwMatch = Regex("""BANDWIDTH=(\d+)""", RegexOption.IGNORE_CASE).find(line)
                val kbps = bwMatch?.groupValues?.get(1)?.toIntOrNull()?.div(1000) ?: 0
                var nextIdx = i + 1
                while (nextIdx < lines.size && (lines[nextIdx].isEmpty() || lines[nextIdx].startsWith("#"))) {
                    nextIdx++
                }
                if (nextIdx < lines.size) {
                    val vUrl = resolveUrl(lines[nextIdx], manifestUrl)
                    if (vUrl != null) {
                        tracks.add(
                            MediaTrack(
                                id = "hls-${tracks.size + 1}",
                                url = vUrl,
                                pageUrl = manifestUrl,
                                qualityLabel = when {
                                    height > 0 -> "${formatQualityHeading(height, 0)} · HLS"
                                    kbps > 0 -> "$kbps kbps · HLS"
                                    else -> "Flux HLS"
                                },
                                ext = "mp4",
                                category = TrackCategory.STREAM,
                                protocol = "hls",
                                source = "HLS Master",
                                width = width,
                                height = height,
                                bitrateKbps = kbps,
                                drmProtected = drm,
                                useYtdlp = !drm && StreamVaultApp.ytdlpReady
                            )
                        )
                    }
                    i = nextIdx
                }
            }
            i++
        }

        if (tracks.isEmpty()) {
            tracks.add(
                MediaTrack(
                    id = "hls-media-1",
                    url = manifestUrl,
                    pageUrl = manifestUrl,
                    qualityLabel = if (drm) "Flux HLS (Protégé)" else "Flux HLS (.m3u8)",
                    ext = "mp4",
                    category = TrackCategory.STREAM,
                    protocol = "hls",
                    source = "HLS Media",
                    drmProtected = drm,
                    useYtdlp = !drm && StreamVaultApp.ytdlpReady
                )
            )
        } else {
            tracks.sortByDescending { it.height }
        }

        return ExtractionResult(
            title = URL(manifestUrl).path.substringAfterLast('/').ifBlank { "Flux HLS" },
            finalUrl = manifestUrl,
            domain = URL(manifestUrl).host.removePrefix("www."),
            uploader = "",
            thumbnailUrl = null,
            durationFormatted = null,
            method = "Manifeste HLS",
            tracks = tracks,
            warnings = warnings
        )
    }

    private fun parseAttrs(attrText: String): Map<String, String> {
        val map = mutableMapOf<String, String>()
        val m = ATTR_REGEX.matcher(attrText)
        while (m.find()) {
            val k = m.group(1)?.lowercase(Locale.ROOT) ?: continue
            val v = m.group(2) ?: m.group(3) ?: m.group(4) ?: ""
            map[k] = v.replace("&amp;", "&")
        }
        return map
    }

    private fun readTextLimited(conn: HttpURLConnection, maxBytes: Int): String {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(16384)
        conn.inputStream.use { input ->
            var total = 0
            while (total < maxBytes) {
                val n = input.read(buf, 0, minOf(buf.size, maxBytes - total))
                if (n <= 0) break
                out.write(buf, 0, n)
                total += n
            }
        }
        return out.toString("UTF-8")
    }

    private fun collectJsonLdUrls(rawJson: String, onUrl: (String) -> Unit) {
        if (rawJson.startsWith("[")) {
            val arr = JSONArray(rawJson)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                obj.optString("contentUrl").takeIf { it.isNotBlank() }?.let(onUrl)
            }
        } else if (rawJson.startsWith("{")) {
            val obj = JSONObject(rawJson)
            obj.optString("contentUrl").takeIf { it.isNotBlank() }?.let(onUrl)
            obj.optJSONArray("@graph")?.let { graph ->
                for (i in 0 until graph.length()) {
                    val item = graph.optJSONObject(i) ?: continue
                    item.optString("contentUrl").takeIf { it.isNotBlank() }?.let(onUrl)
                }
            }
        }
    }

    private fun resolveUrl(candidate: String, baseUrl: String): String? {
        val clean = candidate.trim().replace("&amp;", "&")
        if (clean.isEmpty() || clean.startsWith("data:") || clean.startsWith("blob:") || clean.startsWith("javascript:")) {
            return null
        }
        return try {
            val resolved = URL(URL(baseUrl), clean)
            if (resolved.protocol == "http" || resolved.protocol == "https") resolved.toString() else null
        } catch (_: Exception) {
            null
        }
    }

    private fun guessExt(url: String, mime: String): String {
        val m = mime.lowercase(Locale.ROOT)
        return when {
            m.contains("webm") -> "webm"
            m.contains("quicktime") -> "mov"
            m.contains("mpegurl") -> "m3u8"
            m.contains("dash+xml") -> "mpd"
            m.contains("audio/mpeg") -> "mp3"
            m.contains("audio/mp4") -> "m4a"
            m.contains("vtt") -> "vtt"
            else -> {
                val path = try { URL(url).path } catch (_: Exception) { url }
                val ext = path.substringAfterLast('.', "").lowercase(Locale.ROOT)
                if (ext in setOf("mp4", "webm", "mov", "mkv", "m4v", "mp3", "m4a", "m3u8", "mpd", "vtt", "srt")) ext else "mp4"
            }
        }
    }

    private fun shortCodec(codec: String): String {
        val low = codec.lowercase(Locale.ROOT)
        return when {
            low.isBlank() || low == "none" -> ""
            low.startsWith("avc1") || low.startsWith("h264") -> "H.264"
            low.startsWith("hev1") || low.startsWith("hvc1") || low.startsWith("h265") -> "H.265"
            low.startsWith("av01") || low.startsWith("av1") -> "AV1"
            low.startsWith("vp09") || low.startsWith("vp9") -> "VP9"
            low.startsWith("mp4a") -> "AAC"
            low.startsWith("opus") -> "Opus"
            low.startsWith("mp3") -> "MP3"
            low.startsWith("vorbis") -> "Vorbis"
            else -> codec.substringBefore('.')
        }
    }

    private fun formatQualityHeading(height: Int, fps: Int): String {
        val fpsSuffix = if (fps > 35) "$fps" else ""
        return when {
            height >= 2160 -> "4K · 2160p$fpsSuffix"
            height >= 1440 -> "2K · 1440p$fpsSuffix"
            else -> "${height}p$fpsSuffix"
        }
    }

    private fun formatDuration(totalSec: Long): String {
        val h = totalSec / 3600
        val m = (totalSec % 3600) / 60
        val s = totalSec % 60
        return if (h > 0) String.format(Locale.ROOT, "%d:%02d:%02d", h, m, s)
        else String.format(Locale.ROOT, "%d:%02d", m, s)
    }

    fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return ""
        val units = arrayOf("o", "Ko", "Mo", "Go")
        var v = bytes.toDouble()
        var idx = 0
        while (v >= 1024 && idx < units.lastIndex) {
            v /= 1024
            idx++
        }
        return if (v >= 10 || idx == 0) String.format(Locale.ROOT, "%.0f %s", v, units[idx])
        else String.format(Locale.ROOT, "%.1f %s", v, units[idx])
    }
}
