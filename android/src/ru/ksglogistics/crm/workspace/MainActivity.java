package ru.ksglogistics.crm.workspace;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.pm.PackageManager;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessaging;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.view.View;
import android.view.autofill.AutofillManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JsPromptResult;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    private static final String HOST = "kozlovsergey1983-arch-ksg-logistics-5ab5.twc1.net";
    private static final String HOME = "https://" + HOST + "/";
    private static final int PICK_FILE = 1;
    private static final int PUSH_PERMISSION = 2;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String mobileScript;
    private String pendingPartnerCall;
    private boolean leftForDialer;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) {
            pendingPartnerCall = state.getString("pendingPartnerCall");
            leftForDialer = state.getBoolean("leftForDialer");
        }
        getWindow().setStatusBarColor(Color.rgb(20, 38, 55));
        getWindow().setNavigationBarColor(Color.rgb(20, 38, 55));

        WebView.setWebContentsDebuggingEnabled(false);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(245, 248, 250));
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
        setContentView(web);
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(
                "crm_updates", "Сообщения и напоминания CRM", NotificationManager.IMPORTANCE_DEFAULT));

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setSafeBrowsingEnabled(true);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        try {
            String css = readAsset("mobile.css");
            mobileScript = readAsset("mobile.js") + "\n" +
                    "(function(){if(document.getElementById('ksg-mobile-style'))return;" +
                    "const style=document.createElement('style');style.id='ksg-mobile-style';" +
                    "style.textContent=" + JSONObject.quote(css) + ";document.head.append(style);})();";
        } catch (IOException error) {
            Toast.makeText(this, "Не удалось загрузить оформление", Toast.LENGTH_LONG).show();
        }

        web.setWebViewClient(new WebViewClient() {
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame() || isCrm(request.getUrl())) return false;
                openExternal(request.getUrl());
                return true;
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (isCrm(Uri.parse(url))) {
                    view.evaluateJavascript((mobileScript == null ? "" : mobileScript) +
                            "\nwindow.ksgNativePartnerCalls=true;window.resumeNativePartnerCall?.();", null);
                }
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request,
                        WebResourceError error) {
                if (request.isForMainFrame()) {
                    Toast.makeText(MainActivity.this, "Нет соединения с CRM", Toast.LENGTH_LONG).show();
                }
            }
        });
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener(new DownloadListener() {
            @Override public void onDownloadStart(String url, String agent, String disposition, String mime, long length) {
                download(url, agent, disposition, mime);
            }
        });
        if (state == null && openCrmIntent(getIntent())) return;
        if (state == null || web.restoreState(state) == null) web.loadUrl(HOME);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openCrmIntent(intent);
    }

    private boolean openCrmIntent(Intent intent) {
        if (intent == null) return false;
        String id = intent.getStringExtra("dealId");
        String parameter = "deal";
        String extra = "dealId";
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,100}")) {
            id = intent.getStringExtra("leadId");
            if (id == null || !id.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) return false;
            parameter = "lead";
            extra = "leadId";
        }
        intent.removeExtra(extra);
        web.loadUrl(Uri.parse(HOME).buildUpon().appendQueryParameter(parameter, id).build().toString());
        return true;
    }

    private static boolean isCrm(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && HOST.equals(uri.getHost()) &&
                uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private void openExternal(Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme) &&
                !"mailto".equals(scheme) && !"tel".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "Нет приложения для этой ссылки", Toast.LENGTH_SHORT).show();
        }
    }

    private boolean dialPartner(String value) {
        try {
            JSONObject call = new JSONObject(value);
            String number = call.getString("number");
            String partnerId = call.getString("partnerId");
            String userId = call.getString("userId");
            if (!number.matches("\\+?[0-9]{3,15}") ||
                    !partnerId.matches("[A-Za-z0-9_-]{1,100}") ||
                    !userId.matches("[A-Za-z0-9_-]{1,100}")) return false;
            JSONObject pending = new JSONObject();
            pending.put("partnerId", partnerId);
            pending.put("userId", userId);
            startActivity(new Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)));
            pendingPartnerCall = pending.toString();
            leftForDialer = false;
            return true;
        } catch (ActivityNotFoundException | JSONException | SecurityException error) {
            return false;
        }
    }

    private void download(String url, String agent, String disposition, String mime) {
        Uri uri = Uri.parse(url);
        if (!isCrm(uri)) {
            openExternal(uri);
            return;
        }
        try {
            String filename = URLUtil.guessFileName(url, disposition, mime).replaceAll("[/\\\\]", "_");
            DownloadManager.Request request = new DownloadManager.Request(uri)
                    .setTitle(filename)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
            if (mime != null) request.setMimeType(mime);
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null) request.addRequestHeader("Cookie", cookies);
            if (agent != null) request.addRequestHeader("User-Agent", agent);
            getSystemService(DownloadManager.class).enqueue(request);
        } catch (RuntimeException error) {
            Toast.makeText(this, "Не удалось начать загрузку", Toast.LENGTH_LONG).show();
        }
    }

    private String readAsset(String name) throws IOException {
        try (InputStream input = getAssets().open(name); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            for (int count; (count = input.read(buffer)) != -1;) bytes.write(buffer, 0, count);
            return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override public boolean onJsPrompt(WebView view, String url, String message,
                        String defaultValue, JsPromptResult result) {
            if (!isCrm(Uri.parse(url)) || !isCrm(Uri.parse(view.getUrl() == null ? "" : view.getUrl()))) return false;
            if ("ksg-android:dial-partner".equals(message)) {
                result.confirm(dialPartner(defaultValue) ? "ok" : "");
                return true;
            }
            if ("ksg-android:take-partner-call".equals(message)) {
                String pending = leftForDialer ? pendingPartnerCall : null;
                if (pending != null) {
                    pendingPartnerCall = null;
                    leftForDialer = false;
                }
                result.confirm(pending == null ? "" : pending);
                return true;
            }
            if ("ksg-android:push-sync".equals(message) || "ksg-android:push-enable".equals(message)) {
                result.confirm("");
                registerPush("ksg-android:push-enable".equals(message));
                return true;
            }
            if ("ksg-android:open-pdf".equals(message)) {
                result.confirm("");
                try {
                    JSONObject document = new JSONObject(defaultValue);
                    String id = document.getString("id");
                    if (!id.matches("[0-9a-fA-F-]{36}")) throw new JSONException("Invalid document ID");
                    String pdfUrl = HOME + "api/documents/" + id + "/preview";
                    String cookies = CookieManager.getInstance().getCookie(pdfUrl);
                    new PdfViewer(MainActivity.this, document.getString("name")).open(pdfUrl, cookies);
                } catch (JSONException error) {
                    Toast.makeText(MainActivity.this, "Не удалось открыть PDF", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
            if (!"ksg-android:autofill-ok".equals(message)) return false;
            AutofillManager manager = getSystemService(AutofillManager.class);
            if (manager != null && manager.isEnabled()) manager.commit();
            result.confirm("");
            return true;
        }

        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                        FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                startActivityForResult(params.createIntent(), PICK_FILE);
            } catch (ActivityNotFoundException error) {
                fileCallback = null;
                callback.onReceiveValue(null);
            }
            return true;
        }

        @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean userGesture,
                        Message result) {
            if (!userGesture) return false;
            WebView popup = new WebView(MainActivity.this);
            WebSettings popupSettings = popup.getSettings();
            popupSettings.setJavaScriptEnabled(false);
            popupSettings.setAllowFileAccess(false);
            popupSettings.setAllowContentAccess(false);
            popupSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            popupSettings.setSafeBrowsingEnabled(true);
            popup.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView window, WebResourceRequest request) {
                    if (isCrm(request.getUrl())) web.loadUrl(request.getUrl().toString());
                    else openExternal(request.getUrl());
                    window.destroy();
                    return true;
                }
            });
            ((WebView.WebViewTransport) result.obj).setWebView(popup);
            result.sendToTarget();
            return true;
        }
    }

    private void registerPush(boolean interactive) {
        NotificationManager notifications = getSystemService(NotificationManager.class);
        if (!notifications.areNotificationsEnabled()) {
            if (interactive && Build.VERSION.SDK_INT >= 33 &&
                    checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PUSH_PERMISSION);
            } else if (interactive) {
                Toast.makeText(this, "Разрешите уведомления в настройках Android", Toast.LENGTH_LONG).show();
            }
            return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(this, task -> {
            if (!task.isSuccessful() || task.getResult() == null) {
                if (interactive) Toast.makeText(this, "Не удалось подключить Firebase", Toast.LENGTH_LONG).show();
                return;
            }
            if (!isCrm(Uri.parse(web.getUrl() == null ? "" : web.getUrl()))) return;
            web.evaluateJavascript("window.ksgRegisterPush?.(" + JSONObject.quote(task.getResult()) +
                    "," + interactive + ")", null);
        });
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == PUSH_PERMISSION && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            registerPush(true);
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        }
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        web.saveState(state);
        state.putString("pendingPartnerCall", pendingPartnerCall);
        state.putBoolean("leftForDialer", leftForDialer);
    }

    @Override protected void onPause() {
        if (pendingPartnerCall != null) leftForDialer = true;
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (leftForDialer && pendingPartnerCall != null && isCrm(Uri.parse(
                web.getUrl() == null ? "" : web.getUrl()))) {
            web.evaluateJavascript("window.resumeNativePartnerCall?.();", null);
        }
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("(function(){const dialog=[...document.querySelectorAll('dialog[open]')].pop();" +
                "if(!dialog)return false;dialog.close();return true;})()", new ValueCallback<String>() {
            @Override public void onReceiveValue(String handled) {
                if ("true".equals(handled)) return;
                if (web.canGoBack()) web.goBack();
                else MainActivity.super.onBackPressed();
            }
        });
    }
}
