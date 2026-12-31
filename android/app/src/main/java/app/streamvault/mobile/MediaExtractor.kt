package app.streamvault.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.regex.Pattern

data class MediaTrack(
    val url: String,
    val qualityLabel: String,
    val ext: String,
    val protocol: String,
    val source: String,
    val drmProtected: Boolean = false,
    val height: Int = 0
)

data class ExtractionResult(
    val title: String,
    val finalUrl: String,
    val tracks: List<MediaTrack>,
    val warnings: List<String>
)

object MediaExtractor {

    private const val USER_AGENT =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private val MEDIA_URL_REGEX = Pattern.compile(
        """https?://[^\s"'<>\\),;]+?\.(?:mp4|webm|mov|m4v|mp3|m4a|m3u8|mpd)(?:\?[^\s"'<>\\),;]*)?""",
        Pattern.CASE_INSENSITIVE
    )

    private val VIDEO_TAG_SRC_REGEX = Pattern.compile(
        """<(?:video|source)\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']""",
        Pattern.CASE_INSENSITIVE
    )

    private val OG_VIDEO_REGEX = Pattern.compile(
        """<meta\b[^>]*?\b(?:property|name)\s*=\s*["'](?:og:video|og:video:url|og:video:secure_url|twitter:player:stream)["'][^>]*?\bcontent\s*=\s*["']([^"']+)["']""",
        Pattern.CASE_INSENSITIVE
    )

    private val TITLE_REGEX = Pattern.compile(
        """<title[^>]*>([\s\S]*?)</title>""",
        Pattern.CASE_INSENSITIVE
    )

    private val JSON_LD_REGEX = Pattern.compile(
        """<script\b[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>([\s\S]*?)</script>""",
        Pattern.CASE_INSENSITIVE
    )

    private val DRM_MARKER_REGEX = Pattern.compile(
        """edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|9a04f079-9840-4286-ab92-e65be0885f95|com\.apple\.streamingkeydelivery|SAMPLE-AES|widevine|playready|fairplay""",
        Pattern.CASE_INSENSITIVE
    )

    private val ANTI_BOT_REGEX = Pattern.compile(
        """Just a moment\.\.\.|cf-browser-verification|challenge-platform|g-recaptcha|hcaptcha""",
        Pattern.CASE_INSENSITIVE
    )

    fun analyze(rawUrl: String): ExtractionResult {
        val startUrl = rawUrl.trim()
        require(startUrl.startsWith("http://") || startUrl.startsWith("https://")) {
            "L’URL doit commencer par http:// ou https://"
        }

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
                    tracks = emptyList(),
                    warnings = listOf("Accès refusé (HTTP $statusCode) — page privée ou protégée anti-bot. StreamVault ne contourne pas ces protections.")
                )
            }
            if (statusCode !in 200..299) {
                throw IllegalStateException("Le serveur distant a répondu HTTP $statusCode.")
            }

            val contentType = (activeConn.contentType ?: "").lowercase()
            if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
                val ext = guessExt(currentUrl, contentType)
                val name = URL(currentUrl).path.substringAfterLast('/').ifBlank { "video.$ext" }
                return ExtractionResult(
                    title = name,
                    finalUrl = currentUrl,
                    tracks = listOf(
                        MediaTrack(
                            url = currentUrl,
                            qualityLabel = if (contentType.startsWith("audio/")) "Audio direct (${ext.uppercase()})" else "Vidéo directe (${ext.uppercase()})",
                            ext = ext,
                            protocol = "direct",
                            source = "Lien direct"
                        )
                    ),
                    warnings = emptyList()
                )
            }

            val bytes = activeConn.inputStream.use { input ->
                val buffer = ByteArray(1024 * 1024 * 3)
                var total = 0
                while (total < buffer.size) {
                    val read = input.read(buffer, total, buffer.size - total)
                    if (read <= 0) break
                    total += read
                }
                buffer.copyOf(total)
            }
            val text = String(bytes, Charsets.UTF_8)

            // HLS manifest
            if (contentType.contains("mpegurl") || currentUrl.contains(".m3u8", true) || text.trimStart().startsWith("#EXTM3U")) {
                return parseHls(text, currentUrl)
            }

            // DASH manifest
            if (contentType.contains("dash+xml") || currentUrl.contains(".mpd", true) || text.contains("<MPD", true)) {
                val drm = DRM_MARKER_REGEX.matcher(text).find() || text.contains("<ContentProtection", true)
                val warnings = if (drm) listOf("Flux DASH protégé par DRM : StreamVault ne contourne pas les DRM.") else emptyList()
                return ExtractionResult(
                    title = URL(currentUrl).path.substringAfterLast('/').ifBlank { "Flux DASH" },
                    finalUrl = currentUrl,
                    tracks = listOf(
                        MediaTrack(
                            url = currentUrl,
                            qualityLabel = if (drm) "Flux DASH (DRM)" else "Flux DASH (.mpd)",
                            ext = "mpd",
                            protocol = "dash",
                            source = "Manifeste DASH",
                            drmProtected = drm
                        )
                    ),
                    warnings = warnings
                )
            }

            // HTML extraction
            val warnings = mutableListOf<String>()
            if (text.length < 30000 && ANTI_BOT_REGEX.matcher(text).find()) {
                warnings.add("Protection anti-bot / CAPTCHA détectée. StreamVault ne la contourne pas.")
            }

            val titleMatcher = TITLE_REGEX.matcher(text)
            val title = if (titleMatcher.find()) {
                titleMatcher.group(1)?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
            } else {
                URL(currentUrl).host
            }.ifBlank { URL(currentUrl).host }

            val found = linkedMapOf<String, MediaTrack>()
            fun addCandidate(candidate: String, source: String) {
                val resolved = resolveUrl(candidate, currentUrl) ?: return
                if (found.containsKey(resolved)) return
                val proto = when {
                    resolved.contains(".m3u8", true) -> "hls"
                    resolved.contains(".mpd", true) -> "dash"
                    else -> "direct"
                }
                val ext = guessExt(resolved, "")
                val label = when (proto) {
                    "hls" -> "Flux HLS (.m3u8)"
                    "dash" -> "Flux DASH (.mpd)"
                    else -> "Média (${ext.uppercase()})"
                }
                found[resolved] = MediaTrack(
                    url = resolved,
                    qualityLabel = label,
                    ext = ext,
                    protocol = proto,
                    source = source
                )
            }

            val ogMatcher = OG_VIDEO_REGEX.matcher(text)
            while (ogMatcher.find()) {
                ogMatcher.group(1)?.let { addCandidate(it, "OpenGraph") }
            }

            val vMatcher = VIDEO_TAG_SRC_REGEX.matcher(text)
            while (vMatcher.find()) {
                vMatcher.group(1)?.let { addCandidate(it, "HTML5 <video>") }
            }

            val ldMatcher = JSON_LD_REGEX.matcher(text)
            while (ldMatcher.find()) {
                val rawJson = ldMatcher.group(1)?.trim().orEmpty()
                if (rawJson.isNotEmpty()) {
                    try {
                        collectJsonLdUrls(rawJson) { addCandidate(it, "JSON-LD") }
                    } catch (_: Exception) {
                    }
                }
            }

            val unescaped = text.replace("\\/", "/").replace("\\u002F", "/", true)
            val urlMatcher = MEDIA_URL_REGEX.matcher(unescaped)
            while (urlMatcher.find()) {
                urlMatcher.group()?.let { addCandidate(it, "Script") }
            }

            if (found.isEmpty()) {
                warnings.add("Aucune piste directe trouvée. Pour YouTube ou les sites JS complexes, utilisez l’application Windows StreamVault (avec yt-dlp).")
            }

            return ExtractionResult(
                title = title,
                finalUrl = currentUrl,
                tracks = found.values.toList(),
                warnings = warnings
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
                val height = resMatch?.groupValues?.get(2)?.toIntOrNull() ?: 0
                val bwMatch = Regex("""BANDWIDTH=(\d+)""", RegexOption.IGNORE_CASE).find(line)
                val kbps = bwMatch?.groupValues?.get(1)?.toIntOrNull()?.div(1000)
                var nextIdx = i + 1
                while (nextIdx < lines.size && (lines[nextIdx].isEmpty() || lines[nextIdx].startsWith("#"))) {
                    nextIdx++
                }
                if (nextIdx < lines.size) {
                    val vUrl = resolveUrl(lines[nextIdx], manifestUrl)
                    if (vUrl != null) {
                        val label = when {
                            height > 0 && kbps != null -> "${height}p · $kbps kbps"
                            height > 0 -> "${height}p"
                            kbps != null -> "$kbps kbps"
                            else -> "Flux HLS"
                        }
                        tracks.add(
                            MediaTrack(
                                url = vUrl,
                                qualityLabel = label,
                                ext = "m3u8",
                                protocol = "hls",
                                source = "HLS Master",
                                drmProtected = drm,
                                height = height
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
                    url = manifestUrl,
                    qualityLabel = if (drm) "Flux HLS (Protégé)" else "Flux HLS (.m3u8)",
                    ext = "m3u8",
                    protocol = "hls",
                    source = "HLS Media",
                    drmProtected = drm
                )
            )
        } else {
            tracks.sortByDescending { it.height }
        }

        return ExtractionResult(
            title = URL(manifestUrl).path.substringAfterLast('/').ifBlank { "Flux HLS" },
            finalUrl = manifestUrl,
            tracks = tracks,
            warnings = warnings
        )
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
        val m = mime.lowercase()
        return when {
            m.contains("webm") -> "webm"
            m.contains("quicktime") -> "mov"
            m.contains("mpegurl") -> "m3u8"
            m.contains("dash+xml") -> "mpd"
            m.contains("audio/mpeg") -> "mp3"
            m.contains("audio/mp4") -> "m4a"
            else -> {
                val path = try { URL(url).path } catch (_: Exception) { url }
                val ext = path.substringAfterLast('.', "").lowercase()
                if (ext in setOf("mp4", "webm", "mov", "mkv", "m4v", "mp3", "m4a", "m3u8", "mpd", "vtt", "srt")) ext else "mp4"
            }
        }
    }
}
