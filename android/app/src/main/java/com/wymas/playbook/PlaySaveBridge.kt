package com.wymas.playbook

import android.webkit.JavascriptInterface
import org.json.JSONObject

/**
 * Android JavascriptInterface backing the injected
 * window.webkit.messageHandlers.playbook.postMessage(...) shim.
 */
class PlaySaveBridge(
    private val onMessage: (type: String, payload: JSONObject) -> Unit
) {
    @JavascriptInterface
    fun postMessage(jsonString: String) {
        try {
            val obj = JSONObject(jsonString)
            val type = obj.optString("type", "")
            if (type.isNotEmpty()) {
                onMessage(type, obj)
            }
        } catch (_: Exception) {
        }
    }
}
