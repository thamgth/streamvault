package app.streamvault.mobile

import org.json.JSONArray
import org.json.JSONObject

data class DownloadJob(
    val id: String,
    var title: String,
    var filename: String,
    var folderLabel: String,
    var status: String, // "downloading", "merging", "completed", "cancelled", "error"
    var progress: Int = 0,
    var etaSeconds: Long = -1L,
    var statusLine: String = "",
    var savedUriString: String? = null,
    var savedFilePath: String? = null,
    var mimeType: String = "video/mp4",
    var filesizeBytes: Long = 0L,
    var error: String? = null,
    val createdAt: Long = System.currentTimeMillis()
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("title", title)
        put("filename", filename)
        put("folderLabel", folderLabel)
        put("status", status)
        put("progress", progress)
        put("etaSeconds", etaSeconds)
        put("statusLine", statusLine)
        put("savedUriString", savedUriString ?: JSONObject.NULL)
        put("savedFilePath", savedFilePath ?: JSONObject.NULL)
        put("mimeType", mimeType)
        put("filesizeBytes", filesizeBytes)
        put("error", error ?: JSONObject.NULL)
        put("createdAt", createdAt)
    }

    companion object {
        fun fromJson(obj: JSONObject): DownloadJob = DownloadJob(
            id = obj.getString("id"),
            title = obj.optString("title", "Vidéo"),
            filename = obj.optString("filename", "video.mp4"),
            folderLabel = obj.optString("folderLabel", "Downloads/StreamVault"),
            status = obj.optString("status", "cancelled").let {
                if (it == "downloading" || it == "merging") "cancelled" else it
            },
            progress = obj.optInt("progress", 0),
            etaSeconds = obj.optLong("etaSeconds", -1L),
            statusLine = obj.optString("statusLine", ""),
            savedUriString = obj.optString("savedUriString").takeIf { it.isNotBlank() && it != "null" },
            savedFilePath = obj.optString("savedFilePath").takeIf { it.isNotBlank() && it != "null" },
            mimeType = obj.optString("mimeType", "video/mp4"),
            filesizeBytes = obj.optLong("filesizeBytes", 0L),
            error = obj.optString("error").takeIf { it.isNotBlank() && it != "null" },
            createdAt = obj.optLong("createdAt", System.currentTimeMillis())
        )

        fun serializeList(list: List<DownloadJob>): String {
            val arr = JSONArray()
            list.take(60).forEach { arr.put(it.toJson()) }
            return arr.toString()
        }

        fun deserializeList(raw: String?): MutableList<DownloadJob> {
            val out = mutableListOf<DownloadJob>()
            if (raw.isNullOrBlank()) return out
            try {
                val arr = JSONArray(raw)
                for (i in 0 until arr.length()) {
                    out.add(DownloadJob.fromJson(arr.getJSONObject(i)))
                }
            } catch (_: Exception) {}
            return out
        }
    }
}
