package com.wymas.playbook

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Persists incoming ACTION_SEND links (from Instagram, X, TikTok, etc.)
 * until the web app confirms ingestion via { type: "categorizedIngested", urls }.
 * Mirrors iOS ShareInbox.swift.
 */
class ShareQueueStore(context: Context) {
    private val prefs = context.getSharedPreferences("playsave_shell", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_PENDING_SHARES = "pending_categorized_json"
        private const val KEY_SESSION_JSON = "persisted_session_json"
        private const val KEY_HAS_SIGNED_IN = "persisted_has_signed_in"
        private const val KEY_AUTH_TOKEN = "auth_token"
        private val URL_REGEX = Regex("https?://[^\\s<>\\\"']+[^\\s<>\\\"'.,;:!?)]")
    }

    fun extractUrl(sharedText: String?): String? {
        if (sharedText.isNullOrBlank()) return null
        return URL_REGEX.find(sharedText.trim())?.value
    }

    @Synchronized
    fun enqueueUrl(url: String): String {
        val arr = readPendingArray()
        var exists = false
        for (i in 0 until arr.length()) {
            if (arr.optJSONObject(i)?.optString("url") == url) {
                exists = true
                break
            }
        }
        if (!exists) {
            val item = JSONObject().apply {
                put("url", url)
                put("categoryId", "inbox")
                put("categoryName", "")
            }
            arr.put(item)
            prefs.edit().putString(KEY_PENDING_SHARES, arr.toString()).apply()
        }
        return arr.toString()
    }

    @Synchronized
    fun getPendingJson(): String = readPendingArray().toString()

    @Synchronized
    fun markIngested(urls: Set<String>): String {
        val arr = readPendingArray()
        val next = JSONArray()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val u = obj.optString("url")
            if (u.isNotEmpty() && !urls.contains(u)) {
                next.put(obj)
            }
        }
        prefs.edit().putString(KEY_PENDING_SHARES, next.toString()).apply()
        return next.toString()
    }

    @Synchronized
    fun persistSession(sessionJson: String?, hasSignedIn: Boolean) {
        val editor = prefs.edit()
        if (sessionJson.isNullOrEmpty()) {
            editor.remove(KEY_SESSION_JSON)
        } else {
            editor.putString(KEY_SESSION_JSON, sessionJson)
        }
        editor.putBoolean(KEY_HAS_SIGNED_IN, hasSignedIn)
        editor.apply()
    }

    @Synchronized
    fun getPersistedSession(): Pair<String?, Boolean> {
        return prefs.getString(KEY_SESSION_JSON, null) to prefs.getBoolean(KEY_HAS_SIGNED_IN, false)
    }

    @Synchronized
    fun setAuthToken(token: String?) {
        val editor = prefs.edit()
        if (token.isNullOrEmpty()) editor.remove(KEY_AUTH_TOKEN)
        else editor.putString(KEY_AUTH_TOKEN, token)
        editor.apply()
    }

    @Synchronized
    fun clearAccount(reason: String) {
        val keepHasSignedIn = reason == "signOut"
        prefs.edit()
            .remove(KEY_SESSION_JSON)
            .remove(KEY_AUTH_TOKEN)
            .remove(KEY_PENDING_SHARES)
            .putBoolean(KEY_HAS_SIGNED_IN, keepHasSignedIn)
            .apply()
    }

    private fun readPendingArray(): JSONArray {
        val raw = prefs.getString(KEY_PENDING_SHARES, null) ?: return JSONArray()
        return try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
    }
}
