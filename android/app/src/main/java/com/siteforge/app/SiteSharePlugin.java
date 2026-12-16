package com.siteforge.app;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebView;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * SITE-FORGE native share bridge.
 *
 * JavaScript calls {@code SiteShare.shareExport({ filename, mimeType, base64 })}
 * after producing a ZIP export (static site, project pack, or revision snapshot).
 * The plugin validates the filename and payload size, writes the bytes into the
 * app cache directory, exposes them through AndroidX FileProvider and launches
 * {@link Intent#ACTION_SEND} with a temporary read permission grant.
 *
 * The plugin never requests broad storage permissions: everything is staged in
 * the app-private cache and shared through a content:// URI.
 */
@CapacitorPlugin(name = "SiteShare")
public class SiteSharePlugin extends Plugin {

    /** Hard ceiling for a single shared export (decoded bytes). */
    private static final long MAX_DECODED_BYTES = 64L * 1024L * 1024L; // 64 MiB
    private static final String EXPORT_DIR = "siteforge-exports";
    private static final String ALLOWED_NAME = "^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$";

    @PluginMethod
    public void shareExport(PluginCall call) {
        String filename = call.getString("filename");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String base64 = call.getString("base64");
        String title = call.getString("title", "SITE-FORGE export");

        if (filename == null || filename.trim().isEmpty()) {
            call.reject("shareExport requires a filename", "INVALID_FILENAME");
            return;
        }
        filename = filename.trim();
        // Strict filename validation: no separators, no traversal, bounded length.
        if (filename.contains("/") || filename.contains("\\") || filename.contains("..")
                || !filename.matches(ALLOWED_NAME)) {
            call.reject("Filename must match " + ALLOWED_NAME, "INVALID_FILENAME");
            return;
        }
        if (base64 == null || base64.isEmpty()) {
            call.reject("shareExport requires base64 payload bytes", "EMPTY_PAYLOAD");
            return;
        }

        byte[] bytes;
        try {
            bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
        } catch (IllegalArgumentException err) {
            call.reject("Payload is not valid base64: " + err.getMessage(), "INVALID_PAYLOAD");
            return;
        }
        if (bytes == null || bytes.length == 0) {
            call.reject("Decoded payload is empty", "EMPTY_PAYLOAD");
            return;
        }
        if (bytes.length > MAX_DECODED_BYTES) {
            call.reject(
                    "Payload exceeds the 64 MiB share limit (" + bytes.length + " bytes)",
                    "PAYLOAD_TOO_LARGE"
            );
            return;
        }
        if (mimeType == null || mimeType.trim().isEmpty() || !mimeType.matches("^[A-Za-z0-9.+/-]+$")) {
            mimeType = "application/octet-stream";
        }

        Context context = getContext();
        File exportDir = new File(context.getCacheDir(), EXPORT_DIR);
        if (!exportDir.exists() && !exportDir.mkdirs()) {
            call.reject("Could not create export staging directory", "IO_ERROR");
            return;
        }

        File target = new File(exportDir, filename);
        try (FileOutputStream out = new FileOutputStream(target)) {
            out.write(bytes);
            out.flush();
        } catch (IOException err) {
            call.reject("Could not write export file: " + err.getMessage(), "IO_ERROR");
            return;
        }

        Uri uri;
        try {
            uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", target);
        } catch (IllegalArgumentException err) {
            call.reject("FileProvider rejected the export path: " + err.getMessage(), "FILE_PROVIDER_ERROR");
            return;
        }

        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType(mimeType);
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.putExtra(Intent.EXTRA_SUBJECT, title);
        send.setClipData(ClipData.newRawUri(filename, uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

        try {
            Intent chooser = Intent.createChooser(send, title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(chooser);
        } catch (android.content.ActivityNotFoundException err) {
            // No share target installed: the file is still safely written in the cache.
            call.reject("No application on this device can receive the share", "NO_SHARE_TARGET");
            return;
        } catch (RuntimeException err) {
            call.reject("Could not open share sheet: " + err.getMessage(), "SHARE_FAILED");
            return;
        }

        JSObject result = new JSObject();
        result.put("ok", true);
        result.put("filename", filename);
        result.put("bytes", (long) bytes.length);
        result.put("mimeType", mimeType);
        result.put("uri", uri.toString());
        result.put("location", "cache/" + EXPORT_DIR + "/" + filename);
        call.resolve(result);
    }

    /** Write a UTF-8 text export into the cache (small helper used by diagnostics). */
    @PluginMethod
    public void writeTextExport(PluginCall call) {
        String filename = call.getString("filename");
        String text = call.getString("text", "");
        if (filename == null || !filename.matches(ALLOWED_NAME)) {
            call.reject("Filename must match " + ALLOWED_NAME, "INVALID_FILENAME");
            return;
        }
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_DECODED_BYTES) {
            call.reject("Text exceeds the 64 MiB limit", "PAYLOAD_TOO_LARGE");
            return;
        }
        Context context = getContext();
        File exportDir = new File(context.getCacheDir(), EXPORT_DIR);
        if (!exportDir.exists() && !exportDir.mkdirs()) {
            call.reject("Could not create export staging directory", "IO_ERROR");
            return;
        }
        File target = new File(exportDir, filename.toLowerCase(Locale.ROOT));
        try (FileOutputStream out = new FileOutputStream(target)) {
            out.write(bytes);
        } catch (IOException err) {
            call.reject("Could not write file: " + err.getMessage(), "IO_ERROR");
            return;
        }
        JSObject result = new JSObject();
        result.put("ok", true);
        result.put("filename", target.getName());
        result.put("bytes", (long) bytes.length);
        result.put("location", "cache/" + EXPORT_DIR + "/" + target.getName());
        call.resolve(result);
    }

    /** Report whether the native layer is available and which limits apply. */
    @PluginMethod
    public void capabilities(PluginCall call) {
        JSObject result = new JSObject();
        result.put("native", true);
        result.put("platform", "android");
        result.put("maxDecodedBytes", MAX_DECODED_BYTES);
        result.put("mimeTypes", "application/zip, application/json, text/plain");
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        result.put("webViewAttached", webView != null);
        call.resolve(result);
    }
}
