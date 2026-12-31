package app.streamvault.mobile

import android.app.Application
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class StreamVaultApp : Application() {
    companion object {
        val initResult = CompletableDeferred<Boolean>()
        @Volatile var ytdlpReady: Boolean = false
        @Volatile var ffmpegReady: Boolean = false
        @Volatile var initError: String? = null
    }

    private val appScope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    override fun onCreate() {
        super.onCreate()
        appScope.launch {
            try {
                YoutubeDL.getInstance().init(this@StreamVaultApp)
                ytdlpReady = true
            } catch (e: Exception) {
                initError = e.message ?: "Erreur d'initialisation yt-dlp"
            }

            try {
                FFmpeg.getInstance().init(this@StreamVaultApp)
                ffmpegReady = true
            } catch (_: Exception) {
                // Non-fatal: single-stream formats still work
            }

            initResult.complete(ytdlpReady)
        }
    }
}
